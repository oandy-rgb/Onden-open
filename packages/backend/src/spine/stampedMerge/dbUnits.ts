// The database end of the merge core, at the level of ONE unit: read what the database holds of a unit as the core's input, and write
// the core's answer back. Contract and design: ./README.md "Between the core and the database".
//
// A unit here is a field of a row in a table that the stamp triggers watch (UNIT_SOURCES), or the row itself (`*`, existing or gone for good).
// What the database holds of a unit, and where:
//   the heads        what sync_stamps shows (the head with the largest stamp, saw and meta included) and sync_stamp_heads (the others, each with its value);
//   the value        the winner's value is the column of the row; a loser's is in its sync_stamp_heads row;
//   a field with no stamp of its own follows its row's creation: its cell is the creation stamp with an empty saw.
// Every value the core is given is TEXT (the column as text, `sync_logged_value` in migration 194) or null, so that what a database names a
// genesis value by (sha-256 of the text, migration 205) is what unit.ts names it by. A `*` unit holds `{}` (the row is there) or a tombstone: a row's
// creation values are not stored, so two nodes can never disagree about what a creation stamp "said".
//
// Writing back goes through ONE entry, `mergeUnitsIntoWorkspace` (spine/stampedImport.ts, which calls `storeMergedUnits` below): inside the workspace's event
// transaction, the stamp triggers stand aside the way they do for a snapshot import (stamps.ts, reason "merge": the same switch, counted in sync_clock.merge_batches),
// the column and the stamp rows are written as the core decided, and nothing makes a stamp of its own. A person's write to the same unit goes
// through the ordinary path and is stamped by the triggers (migration 205 works its `saw` out from what is stored here).
// Not done here, on purpose: the domain effects of a changed note (search index, links, body anchors), a row that has to be created or removed,
// JSON units (`key:…`), and any decision on who may write; the caller (the changes pack, later) owns those.

import { deferredColumnsOf, snapshotRows, type RowMatch } from "../snapshotSql.js";
import { DERIVED_HOWS, DERIVED_PER_NODE_COLUMNS, RETIRED_STAMP_LABELS, type DerivedColumns } from "../snapshotTables.js";
import { type Cell, type ConflictRule, type Json, type MergeResult, type SkewGate, type Stamp, type TableConflicts, type Unit, DEFAULT_MAX_SKEW_MS, GENESIS_STAMP_ORIGIN, canonical, cellGeneration, conflictsByField, genesisName, inWinnerOrder, isGenesis, keepsEveryHead, keptHeads, maximalHeads, mergeUnit, ruleOfField, sameGeneration, settleHeads, stampKey } from "./unit.js";
import { type StoreMerge, type UnitAddress, DISMISSED, STAR } from "./store.js";
import { heldOnlyByCreation } from "./rows.js";
import { generationOf } from "./life.js";
import { chooseAnchorHead, parseAnchorUnit } from "./anchorUnit.js";
import { BLOCK_ID, NODE_MARKDOWN_MAX, RESERVED_TAGS, TAG_NAME_MAX, hasLoneSurrogate, isUuid } from "@onden/markdown";
import { stickerReceiveProblem } from "@onden/markdown/ink";
import { isValidOrderKey } from "@onden/markdown/contract";
import { sha256Hex } from "../../utils.js";
import { TEXT_ATTRIBUTE_SOURCES, STAMPED_ATTRIBUTE_SOURCES, stampedAttributeSourceSql } from "../attributeSource.js";
import { writeSource } from "./dbAttributeSource.js";
import { LATE_TEST_LABEL, lateTestLabelOn } from "../lateTestLabel.js";

/** A column that names the note a row hangs on, or a row of another hanging table whose note it is (RowSource `hangsOn`). */
type NoteRef = string | { of: "block_nodes" | "ai_edit_suggestions"; column: string };
/** One column of a row key, in the order `sync_key` (migration 194) joins them with '/'. Every part but the last is a uuid (36 characters), so a key is split without guessing. */
type KeyPart = { column: string; type: "uuid" | "text" };
/** How a row names its workspace, the same three forms as the stamp trigger's `sync_workspace` argument (migration 199): a column, the note one of its columns names, or the space one names. */
type WorkspaceOf = { column: string } | { viaNode: string } | { viaSpace: string };

/** A stamped table whose rows are units (`*` and the fields of the trigger's watch list), as the stamp trigger of the table files them. */
export type RowSource = {
  /** The stamp table name (`sync_stamps.table_name`). Also the scope of `sync_origins.have` (one per label). */
  label: string;
  table: string;
  /** The columns of the row key (`sync_stamps.row_key`). The key is compared as the column's type, never as text (a cast on the column keeps the index from being used: the apply cost was quadratic). */
  key: readonly KeyPart[];
  workspace: WorkspaceOf;
  /** stamp field → column; `a+b` is a composite (`sync_composite`: the JSON object of those columns). The field `deleted` is the row's deleted state, not the timestamp: `'true'` / `'false'`. */
  fields: Readonly<Record<string, string>>;
  /** SQL over `t`: the rows of the table that are units (the rest is derived and never travels). */
  where?: string;
  /** A bundle makes and removes rows of this table. False for `workspaces`: the row is the workspace itself, made by its install or its snapshot. */
  rows: boolean;
  /** The table's unique keys other than its row key, each by its index's name and columns (SQL over `{t}`, as the index is written) and the index's WHERE. Two nodes can make two rows
   *  with one natural key under two ids: the row made first (creation stamp, then key) stays on every node, the other is not made, and the bundle's report names both (`duplicateRows`,
   *  dbRows.ts). A unique key a source does not declare refuses the bundle (`bundle_unique_clash`): a clash nothing was told how to settle never leaves a row out quietly. */
  naturalKeys?: readonly NaturalKey[];
  /** What a received row of this table must satisfy before anything of the bundle is written (dbRows.ts `checkReceived`; the trust line, docs/decisions/sync-trust-line.md:
   *  what is received is checked, all of it). EVERY source declares one: the one mechanism for every carried table, so a new table cannot forget it (tsc). Two parts run for
   *  every value a unit may take — the winner, and each other head of each unit in its unit's place (review of PR #1853, round 7, point 2: a head reaches the column when it
   *  wins) — so a check reads `texts` alone and cannot forget the heads:
   *   - by checkReceived itself, for every table alike: the value is one its column can hold, as this database says (its type, NOT NULL, and each CHECK of the table over
   *     that column alone: `columnProblems`); a new row's carried values give the unit texts the bundle says (sync_logged_value); a JSON key's value is JSON;
   *   - `row`, the table's own rules that the database does not hold but every writer of the table keeps (a note's size caps, an order key keyBetween accepts, an anchor id).
   *  Given the row's unit texts, its carried values when it travels whole, and the bodies the bundle and this node know by their sha-256 (to bound positions). A row that fails
   *  refuses the whole bundle (`bundle_malformed`). `bodiesOf: "row"`: the row's key is a note, whose body (as this node holds it) bounds the positions too.
   *  A rule here must hold for everything an honest node of any version wrote: a refusal between two honest nodes is for ever (so no time-zone name list: two nodes' zone
   *  data can differ). */
  check: { row: (r: ReceivedRow) => string | null; bodiesOf?: "row" };
  /** What a row of this source is written into once every table of the bundle is in (dbRows.ts storeMergedRows), for every row of it the bundle bears on: its own rows and
   *  those other sources name (`bearsOn`). The source's key is a note: each row comes with its unit (every head) and the note's stored body. A function of replicated state
   *  only, so every node writes the same thing whatever bundle came first. The anchors unit of a note writes the note's anchor rows (`expandAnchorUnits`). */
  expand?: (workspaceId: string, rows: readonly ExpandRow[]) => Promise<void>;
  /** The rows of another source (`on`, which has `expand`) a row of this one bears on: the one keyed by this row's key, or by the value of this row's unit `field`. A note's
   *  body and its anchor rows bear on the note's anchors unit (review of PR #1853, round 3, point 1: a bundle that brings only a body still writes the rows). */
  bearsOn?: { on: string; field?: string };
  /** The column naming the note a row of this source goes with when that note is permanently deleted (the foreign key's cascade). Its stamp triggers file the row under
   *  that note (`via:<column>`, as for every source filed under a note by `viaNode`), so a row gone with its note, and what the cascade does to it on the way, writes no
   *  stamp of its own: the note's tombstone says so. `workspace` (a column) is what every read uses: the same workspace whenever the note is there (guard:
   *  stampedBundleSources.integration.test.ts). Review of PR #1853, round 5, point 1. */
  goesWithNote?: string;
  /**
   * What the table keeps of two writes to one unit that had not seen each other (unit.ts `settleHeads`). Unset: every head stays, a conflict a person resolves (a system
   * write to the unit waits, 409 `sync_unit_in_conflict`). `"later-wins"`: only the winner (the larger stamp) stays, on every node and in every arrival order; nothing is
   * stored in sync_stamp_heads for the table, so no system write waits. The price: the losing write is gone, nobody can be shown it. Only for a table whose state no
   * person has to judge (README 「矛盾時較晚的贏」); the tables that may use it are a list that only shrinks (guards/conflictRule.guard.test.ts).
   * `{ furthest }`: every head stays as when unset, and the one shown is the furthest forward (unit.ts `FurthestShown`): a value that only moves forward.
   * `{ <field>: "later-wins" }`: the named units show only the winner, never a conflict, and no system write waits on them; every other unit (and `*`) keeps every
   * head (unit.ts ruleOfField; a note's `touched`). Unlike a whole table, such a unit still STORES the loser beside the winner (unit.ts keptHeads), as the core's
   * store does: its row is a note deleted for good with a rescue list, which a loser the delete had not held belongs on.
   */
  conflicts?: TableConflicts;
  /** Carried columns of a row that are this node's own: when the same row was made twice and the other creation wins, its carried values replace the row's creation
   *  columns but never these (spine/snapshotSql.ts overwriteCarriedColumns `keep`; the units' columns are kept anyway, their own merge decides them). */
  ownColumns?: readonly string[];
  /** The notes a row of this source hangs on (a foreign key to content_nodes that cascades, directly or through another hanging table), in the order migration
   *  262's sync_hung_notes gives them: per note, the columns that may name it (the first that is set), each a note column or a column naming a row of another
   *  hanging table whose note it is. Its writes carry those notes' generations, not one of its own (the owner's Q10; README 「刪除之後再建立」). Unset: a row of its
   *  own, whose `*` is its life. stampGenerations.integration.test.ts compares how many with sync_hangs_on_notes in the database. */
  hangsOn?: readonly (readonly NoteRef[])[];
};
/**
 * Whether a stamp of label `label`'s unit `field` may say its write's value itself (`sync_stamps.kept_value`), where no row of this node holds it: every unit of a row
 * of a table (not a key of a JSON column). A row of its own deleted for good keeps the writes its delete had not held, a row made again those of its earlier
 * generations (migration 264), and a row that hangs on a note deleted for good what that delete had not held (migration 273: the note's rescue, permanent-delete
 * redesign §2.1, §2.4); a row that goes with its note as before. A column that names another row keeps no id beside its stamp (migration 265), so the rule does
 * not depend on the field; `field` stays because the database function and its CHECK take it. A key of a JSON column (a label of JSON_SOURCES) never does, of any
 * row: its stamps are kept without values (dbRows.ts storeMergedRows). Migration 273's sync_stamp_may_keep_value is the same rule (stampedBundleSources.integration.test.ts
 * compares them on every carried label, JSON ones too); the door refuses a value kept anywhere else (stampedImport.ts keptProblem) and the merge reads none from
 * there (dbRows.ts incomingOf).
 */
export const mayKeepValue = (label: string, _field: string): boolean => UNIT_SOURCES.some((x) => x.label === label);
/** A row of a source with `expand`, as the merge core hands it over: its units (undefined when this node holds none) and its note's body (null: no such note here). */
type ExpandRow = { row: string; units: ReadonlyMap<string, Unit> | undefined; body: string | null };
/** A received row as `RowSource.check` sees it. */
type ReceivedRow = { texts: Readonly<Record<string, string | null>>; values: Readonly<Record<string, unknown>> | undefined; bodyLength: (hash: string) => number | undefined };
/** One unique index of a table besides its row key (see RowSource.naturalKeys). */
type NaturalKey = { name: string; columns: readonly string[]; where?: string };
/** A JSON column whose keys are units of their own (`key:…` fields, `sync_stamp_json_diff`, migration 199), carried with the row of `of` that holds the column. */
type JsonSource = { label: string; of: string; column: string; shape: "object" | "set"; prefix: string };

const ws = (column = "workspace_id"): WorkspaceOf => ({ column });

/** The longest paragraph text a writer stores in a paragraph row (services/blockNodes.ts TEXT_CACHE_MAX); a label is shorter (60 characters, @onden/markdown blocks.ts), bounded here by the same number. */
const PARAGRAPH_TEXT_MAX = 4000;
/** The anchor rows of every note a bundle bears on, from each note's anchors unit (anchorUnit.ts chooseAnchorHead: the head measured on the stored body, the words of the
 *  anchors it does not name, the body the rows are measured on), in one statement for the whole bundle (note_anchor_places_expand_all, migration 215). A note this node
 *  does not hold, or that has no unit: nothing (its rows, if any, are the same on every node: made before 215, or by a write that wrote no unit). */
async function expandAnchorUnits(workspaceId: string, rows: readonly ExpandRow[]): Promise<void> {
  const items: Array<{ n: string; p: Json | null; h: string; w: Record<string, [string, string, string]> }> = [];
  for (const r of rows) {
    const unit = r.units?.get("places");
    if (!unit || r.body === null) continue;
    const head = chooseAnchorHead(unit, sha256Hex(r.body), r.body.length);
    if (head.hash === null) continue;
    items.push({ n: r.row, p: head.text === null ? null : (JSON.parse(head.text) as Json), h: head.hash, w: head.words });
  }
  if (items.length) await snapshotRows(`SELECT note_anchor_places_expand_all($1::uuid, $2::jsonb)`, [workspaceId, JSON.stringify(items)]);
}
/** An anchor row: its note is a note id (its place is not the row's unit: it is the expansion of the note's unit, checked below). */
function checkAnchor(r: ReceivedRow): string | null {
  const note = r.texts.note;
  if (note !== undefined && (note === null || !isUuid(note))) return "an anchor's note is not a note id";
  return null;
}
/** A note's anchors unit (each head of it in turn, checkReceived): usable (parseAnchorUnit), and inside the body it names when that body is known here. */
function checkAnchorUnit(r: ReceivedRow): string | null {
  for (const text of [r.texts.places]) {
    if (text === undefined) continue;
    const p = parseAnchorUnit(text);
    if (!p.ok) return `a note's anchors are not usable (${p.reason})`;
    for (const f of p.unit.anchors) {
      // (no cap on a quote's length of its own: a quote is a slice of a body this node may hold, and a body is not capped by the database; review of PR #1940, round 1, point 2)
      const length = r.bodyLength(f.ownHash ?? p.unit.hash);
      if (length !== undefined && (f.to > length || (f.candidate !== null && f.candidate.to > length))) return "an anchor stands past the end of the body it names";
    }
  }
  return null;
}
/** A paragraph row standing for the child note it was turned into (blockChildNote.ts markDetached): the child's id and the tags the paragraph had, as the composite unit's
 *  text (sync_logged_value: a JSON object of the two columns). A tag is a tag's name; a paragraph holds at most one per three characters of a note (`{x}`). */
const DETACHED_TAGS_MAX = Math.floor(NODE_MARKDOWN_MAX / 3);
function detachedProblem(text: string): string | null {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return "not JSON"; }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "not an object";
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "detached_note_id" && k !== "detached_tags")) return "a key it does not have";
  if (o.detached_note_id !== undefined && o.detached_note_id !== null && !(typeof o.detached_note_id === "string" && isUuid(o.detached_note_id))) return "a child that is not a note id";
  const tags = o.detached_tags;
  if (tags !== undefined && tags !== null) {
    if (!Array.isArray(tags) || tags.length > DETACHED_TAGS_MAX) return "tags that are not a list a paragraph can hold";
    if (tags.some((t) => typeof t !== "string" || t.length === 0 || t.length > TAG_NAME_MAX)) return `a tag that is not a name of 1 to ${TAG_NAME_MAX} characters`;
  }
  return null;
}
function checkParagraph(r: ReceivedRow): string | null {
  for (const f of ["note", "task"] as const) { const v = r.texts[f]; if (v !== undefined && v !== null && !isUuid(v)) return `a paragraph row's ${f} is not an id`; }
  if (r.texts.detached !== undefined && r.texts.detached !== null) { const why = detachedProblem(r.texts.detached); if (why) return `a paragraph row's detached state is ${why}`; }
  if (r.texts.note === null) return "a paragraph row has no note";
  for (const f of ["anchor", "ref"] as const) { const v = r.texts[f]; if (v !== undefined && v !== null && !BLOCK_ID.test(v)) return `a paragraph row's ${f} is not an anchor id`; }
  const v = r.values;
  if (v) for (const c of ["label", "text_cache"]) if (v[c] !== undefined && (typeof v[c] !== "string" || (v[c] as string).length > PARAGRAPH_TEXT_MAX)) return `a paragraph row's ${c} is not a text of at most ${PARAGRAPH_TEXT_MAX} characters`;
  return null;
}
/** An attribute row is a unit only when its source is one that travels (spine/attributeSource.ts STAMPED_ATTRIBUTE_SOURCES; since migration 223 also the values a
 *  note's text gives it, `markdown` and `frontmatter`): a row of another source (`derived`) carried in would plant a value no stamp watches, here only. */
function checkAttribute(r: ReceivedRow): string | null {
  const source = r.values?.source;
  if (source !== undefined && !(STAMPED_ATTRIBUTE_SOURCES as readonly unknown[]).includes(source)) return "an attribute row's source is not one that travels";
  // the importer's source names only the importer's keys (modules/importers/shared/identity.ts): a row of it under another key would be an identity no import wrote
  const key = r.values?.key;
  if (source === "import" && typeof key === "string" && !key.startsWith("_import_")) return "an import's value under a key the importer does not write";
  return null;
}
/** A table whose values the database's own type, NOT NULL and CHECK hold (checkReceived checks those for every table): no writer rule beyond them. */
const NO_RULES_OF_ITS_OWN: RowSource["check"] = { row: () => null };
/** A note's title and body, and a space's name: text a database can keep (no NUL, no lone surrogate: PostgreSQL text holds neither, so no honest node holds one).
 *  NOT the writers' caps (a title of 500, a body of 2,000,000: @onden/markdown noteSizeProblem), nor the form of a time zone: the database does not hold those, and a
 *  node holds every value its database took, from before a cap reached every write path (2026-10-17) too. A received check is never stricter than what an honest node
 *  may hold, or a bundle that carries that row is refused for ever (review of PR #1940, round 1, point 2; the read-only preview of how many such values the server
 *  holds is in migration 221's header). Clamping them, with a CHECK, is a change of data the owner decides. An order key is checked (checkOrderKey below). */
function textsAreText(...fields: string[]): (r: ReceivedRow) => string | null {
  return (r) => {
    for (const f of fields) {
      const t = r.texts[f];
      if (typeof t === "string" && (t.includes("\u0000") || hasLoneSurrogate(t))) return `a ${f} that is not text a database can keep`;
    }
    return null;
  };
}
/**
 * The units that name another row hold its id or nothing (`field`, or `field.column` for a column of a composite). The column's type says so for a value written into
 * it; a value kept on a stamp where no row holds it (a rescue of a row of its own, migration 264) is checked here, at the door (stampedImport.ts keptProblem): no
 * foreign key empties these columns since migration 265, so this, not the key, is what keeps a kept id an id. An honest node holds no other value.
 */
function idsAreIds(...units: string[]): (r: ReceivedRow) => string | null {
  return (r) => {
    for (const u of units) {
      const [f, column] = u.split(".") as [string, string | undefined];
      const t = r.texts[f];
      if (t === null || t === undefined) continue;
      let id: unknown = t;
      if (column) { try { id = (JSON.parse(t) as Record<string, unknown> | null)?.[column] ?? null; } catch { return `a ${f} that is not its columns`; } }
      if (id !== null && !(typeof id === "string" && isUuid(id))) return `a ${f} that is not an id`;
    }
    return null;
  };
}
/** An order key (notes and pointers): one keyBetween accepts, the rule every writer of the column keeps (assertOrderKey, isValidOrderKey). Unlike a title's cap, an
 *  honest node holds no other: the column exists since migration 200, which filled it with valid keys, and every write path validates it. A key keyBetween refuses,
 *  taken, breaks the receiver for good: the next note put after it under that parent throws in keyBetween (services/orderKeys.ts appendOrderKey), every create, copy,
 *  move and pointer there fails until someone moves that note (review of PR #1940, round 2, point 2). */
function checkOrderKey(r: ReceivedRow): string | null {
  const key = r.texts.sort;
  return key !== undefined && key !== null && !isValidOrderKey(key) ? "an order key that is not one keyBetween accepts" : null;
}
/** The longest slug a received write may name: slugify cuts at SLUG_MAX (@onden/markdown slug.ts), but a slug stored before that cap is as long as its title was, and a
 *  title had no cap before 2026-10-17; so far past any honest one, and still a bound on what one unit makes a node hold. */
const SLUG_UNIT_MAX = 100_000;
/** A slug the write path chose: text a database can keep (noteRules), a slug at all (a note's written slug is never NULL: migration 235 fills it and every write
 *  sets it; NULL would leave the note on the `~<id>` it holds while slugs are given), not longer than SLUG_UNIT_MAX, and never the name a note holds while a merge
 *  or a move gives slugs (`~` and its id, spine/noteSlugs.ts): no writer's slug starts with `~` (slugify drops it). A slug that starts with `_` names a system row
 *  (the Site Config note) and is NOT refused: the full row of that note travels with its creation's texts, and refusing it would refuse every full resend. */
function checkSlug(r: ReceivedRow): string | null {
  if (!("slug" in r.texts)) return null;
  const s = r.texts.slug;
  if (s === null) return "a note without a slug";
  if (s.length > SLUG_UNIT_MAX) return "a slug longer than any a writer stores";
  return s.startsWith("~") ? "a slug that is the name a note holds only while slugs are given" : null;
}
const noteRules = textsAreText("title", "body", "slug");
/** A tag's claim of a reserved role (`reserved`, migration 292) is one of the roles a writer gives (@onden/markdown RESERVED_TAGS), or none: no honest node holds
 *  another (migrations 114 and 135 cleared the retired ones; 292's read-only preview counts them). Whether the row is a root tag is NOT held to: an honest node keeps
 *  the claim on a tag moved or renamed after it was claimed, and on a config tag a past bug turned into a note (services/siteConfig.ts ensureConfigNodeId), so
 *  that check would refuse honest nodes for ever. */
const KNOWN_RESERVED_ROLES: ReadonlySet<string> = new Set(Object.values(RESERVED_TAGS));
function checkReservedKey(r: ReceivedRow): string | null {
  const t = r.texts.reserved;
  return t === null || t === undefined || KNOWN_RESERVED_ROLES.has(t) ? null : "a reserved tag role no writer gives";
}
const noteIds = idsAreIds("parent", "space");
/** A received person or AI operator: never a temporary session (its row never leaves the node it was opened on: syncClasses.json neverLeaves), and a name a database keeps. */
function checkActor(r: ReceivedRow): string | null {
  const type = r.values?.type;
  if (type !== undefined && type !== "human" && type !== "agent") return "an actor that is not a person or an AI operator";
  return textsAreText("name")(r);
}
/** The longest preference value a writer stores, as the text of its unit (value, forward order and edit time): every key's shape is small (services/actorPrefs.ts
 *  parsePref; the longest is a list of pinned places), so a million characters is far past any honest value and still bounds what one row may make a node hold. */
const PREF_UNIT_MAX = 1_000_000;
/** How far forward a preference's write is: the `order_key` of its unit's value (the composite's JSON text), null when the key has none (it does not move forward). */
function prefOrderKey(c: Cell): number | null {
  if (typeof c.value !== "string") return null;
  try {
    const order = (JSON.parse(c.value) as { order_key?: unknown } | null)?.order_key;
    return typeof order === "number" && Number.isFinite(order) ? order : null;
  } catch { return null; }
}
function checkPref(r: ReceivedRow): string | null {
  const t = r.texts.value;
  return typeof t === "string" && t.length > PREF_UNIT_MAX ? "a preference longer than any a writer stores" : null;
}
/** The shown decision of the suggestion items a bundle bears on, from their units (migration 236 ai_edit_suggestion_items_settle: accepted whenever accepted). */
async function settleDecisions(workspaceId: string, rows: readonly { row: string }[]): Promise<void> {
  if (rows.length) await snapshotRows(`SELECT ai_edit_suggestion_items_settle($1::uuid, $2::uuid[])`, [workspaceId, rows.map((r) => r.row)]);
}
/** The longest copy of a note a suggestion keeps (the text and title it was proposed against): bounded as an anchors unit is (anchorUnit.ts), far past any honest
 *  note, so one row cannot make a node hold an unbounded text. A body has no writer cap a received check may hold to (above). */
const SUGGESTION_BASE_MAX = 16_000_000;
/** A row whose texts (carried with its creation) are each at most SUGGESTION_BASE_MAX long; else the refusal of the first column that is not. */
const textsUnderSuggestionMax = (refusals: Readonly<Record<string, string>>) => (r: ReceivedRow): string | null => {
  for (const [c, refusal] of Object.entries(refusals)) { const v = r.values?.[c]; if (typeof v === "string" && v.length > SUGGESTION_BASE_MAX) return refusal; }
  return null;
};
const NOTE_COPY = "a suggestion's copy of its note longer than any note";
const checkSuggestion = textsUnderSuggestionMax({ base_markdown: NOTE_COPY, base_title: NOTE_COPY });
/** An item's text it would replace and its new text: bounded as the suggestion's copy of the note is. */
const checkSuggestionItem = textsUnderSuggestionMax({ base_text: "a suggestion's text to replace longer than any note", new_text: "a suggestion's new text longer than any note" });
/** A person's progress on a card: the text of its three columns, the state a text. NOT the form of a state (today modules/review/state.ts writes empty or a JSON object;
 *  rows of an older version hold a word, as test worlds do), nor a range of its numbers: a check stricter than what an honest node may hold refuses for ever. */
function checkReview(r: ReceivedRow): string | null {
  const t = r.texts.progress;
  if (typeof t !== "string") return null;
  let unit: { state?: unknown; previous_state?: unknown };
  try { unit = JSON.parse(t) as typeof unit; } catch { return "a review's progress that is not the text of its columns"; }
  if (typeof unit.state !== "string") return "a review state that is not text";
  return unit.previous_state === null || unit.previous_state === undefined || typeof unit.previous_state === "string" ? null : "a review's step before that is not text";
}
/** A person's "seen" mark on a feed article: the text of its two columns, `seen` a boolean and `seen_at` a time (the database checks the time's form when it is written;
 *  no bound on it: two honest nodes' clocks differ, and the stamp's own clock is bounded already, unit.ts DEFAULT_MAX_SKEW_MS). */
function checkSeenMark(r: ReceivedRow): string | null {
  const t = r.texts.seen;
  if (typeof t !== "string") return null;
  let unit: { seen?: unknown; seen_at?: unknown };
  try { unit = JSON.parse(t) as typeof unit; } catch { return "a seen mark that is not the text of its columns"; }
  if (typeof unit.seen !== "boolean") return "a seen mark that is neither seen nor unseen";
  return typeof unit.seen_at === "string" && !Number.isNaN(Date.parse(unit.seen_at)) ? null : "a seen mark without the time it was made";
}
/** A received sticker (migration 259): its content, carried with its creation, has the shape every honest version wrote (@onden/markdown stickerReceiveProblem:
 *  never the size, stroke or name limits of a save, which a later version may raise); its source and licence are text. An unknown source is not refused (a later
 *  version's: shown as "other"). The units (name, set, favourite, deleted) are held by the column types alone. */
function checkSticker(r: ReceivedRow): string | null {
  if (!r.values) return null;
  let content = r.values.content;
  if (typeof content === "string") {
    try { content = JSON.parse(content) as unknown; } catch { return "a sticker's content is not JSON"; }
  }
  const problem = stickerReceiveProblem(content);
  if (problem) return problem;
  for (const column of ["source", "licence", "author"]) {
    const v = r.values[column];
    if (v !== undefined && v !== null && typeof v !== "string") return `a sticker's ${column} is not text`;
  }
  return null;
}
const uuidKey = (column = "id"): KeyPart[] => [{ column, type: "uuid" }];
/**
 * The tables whose units this file reads and writes, in the order a bundle writes them (a row's parents first: a space before its members, a note before what hangs on it).
 * A guard test (stampedBundleSources.integration.test.ts) compares each with the arguments of its stamp trigger in the database, so it cannot drift, and fails for a
 * `stamped` table of spine/syncClasses.json that is wired and has no entry here unless its NOT_CARRIED_YET names it with the reason.
 */
const PRODUCT_UNIT_SOURCES: readonly RowSource[] = [
  // `home` (migration 293): the home note keeps the id its writer wrote; a reader takes a note that is not here as none (services/syncProjection.ts workspaceColumnsSql).
  // The owner is each node's own (test/carriedColumns.integration.test.ts PER_NODE, with its reason and guard).
  { label: "workspaces", table: "workspaces", key: uuidKey(), workspace: ws("id"), fields: { time_zone: "time_zone", day_start: "day_start_hour", home: "home_node_id" }, rows: false,
    check: { row: idsAreIds("home") } },
  // the people and AI operators, written on the main server only (migration 237); a temporary session's row never leaves its node (`where`; syncClasses.json neverLeaves).
  // Before every table that names an actor (a space's owner, a member, a suggestion's AI).
  // A person's sign-in link (external_id) is this node's own: a snapshot sends a person's as NULL (snapshotTables.json override), so a carried creation never empties
  // it (`ownColumns`). Its unique keys besides the row key, none of them a natural key a bundle settles: a bundle never makes a
  // person, never sets a sign-in link and carries no invitation (spine/actorsInBundles.ts refuses the first two, the invitation columns are `exclude`d), so
  //   actors_workspace_id_external_id_key   (workspace, sign-in link): only a link this node set, never one a bundle carried
  //   actors_pending_invite_email_uq        (an invitation's email): an invitation is this node's own, never carried
  //   actors_invite_token_hash_uq           (an invitation's token): the same
  { label: "actors", table: "actors", key: uuidKey(), workspace: ws(), fields: { name: "name", write: "write_mode" }, where: "t.type <> 'session'", rows: true, check: { row: checkActor },
    ownColumns: ["external_id"] },
  // `deleted` is the deletion a person WROTE (migration 218); deleted_at, what every read uses, is derived after the write-back (spaces_show_deleted) and is no unit.
  // `sealing` is fixed by the creation and only `none` today (migration 256): a receiver refuses any other value, and a write of it that is not the creation, before
  // anything is written (spine/spaceSealing.ts spaceSealingProblem, called by the import's form checks)
  { label: "spaces", table: "spaces", key: uuidKey(), workspace: ws(), fields: { name: "name", kind: "kind", owner: "owner_actor_id", deleted: "written_deleted_at", sealing: "sealing" }, rows: true,
    check: { row: (r) => textsAreText("name")(r) ?? idsAreIds("owner")(r) } },
  { label: "space_members", table: "space_members", key: [{ column: "space_id", type: "uuid" }, { column: "actor_id", type: "uuid" }], workspace: { viaSpace: "space_id" }, fields: { permission: "permission" }, rows: true, check: NO_RULES_OF_ITS_OWN },
  { label: "content_nodes", table: "content_nodes", key: uuidKey(), workspace: ws(),
    // `space` is the space a person WROTE (migration 218); space_id, the space the note is in, is derived after the write-back (dbRows.ts deriveNoteSpaces) and is no unit
    // `slug` is the slug the write chose (migration 235); slug, the one the note has, is settled after the write-back (spine/noteSlugs.ts settleReceivedSlugs) and is no unit
    // `color`, `type` and `presentation` (migration 254): a write after the creation travels too. `source_type` is written only by the creation, which carries it.
    // `parent` is the parent a write NAMED (written_parent_id, migration 297); parent_id, the parent the note shows (none once the generation of it the write
    // named has ended: README 「指向別列的欄位」), is derived after the write-back (dbRows.ts storeMergedRows, content_nodes_show_parents) and is no unit
    // `reserved` is the reserved role a write claimed for a tag (migration 292); reserved_key, the role the tag has, is settled after the write-back (dbRows.ts
    // settleReservedRoles: among the live claimants of a role, the smallest claim stamp) and is no unit
    // `touched` (migration 295, issue #2554): the time a write that changed no other unit that counts gave the note's `updated_at` (a board's card moved, a canvas
    // saved with no title, a function reference changed on its tag). It counts, and when it is the newest counting write the note's `updated_at` is its value, on the
    // node that writes and on the node that takes it (sync_touch_row_updated_at). Nobody judges two touches: the later wins.
    fields: { title: "title", body: "markdown", parent: "written_parent_id", sort: "order_key", hidden: "hidden", space: "written_space_id", deleted: "deleted_at", slug: "written_slug",
      color: "tag_color", type: "node_type", presentation: "presentation", reserved: "written_reserved_key", touched: "touched_at" }, rows: true,
      conflicts: { touched: "later-wins" },
    bearsOn: { on: "note_anchor_places" }, check: { row: (r) => noteRules(r) ?? noteIds(r) ?? checkOrderKey(r) ?? checkSlug(r) ?? checkReservedKey(r) },
    // the slug and the reserved role a node shows are settled after the write-back (above); order_stamp follows the `sort` unit (the clock of the write that set
    // the order key), not the creation; the parent a node shows is derived after the write-back (above)
    ownColumns: ["order_stamp", "slug", "reserved_key", "parent_id"] },
  { label: "node_attributes", table: "node_attributes", key: [{ column: "node_id", type: "uuid" }, { column: "key", type: "text" }], workspace: ws(),
    hangsOn: [["node_id"]], fields: { value: "value", type: "value_type", inheritable: "is_inheritable" }, where: stampedAttributeSourceSql("t"), rows: true, check: { row: checkAttribute } },
  { label: "node_tags", table: "node_tags", key: [{ column: "node_id", type: "uuid" }, { column: "tag_id", type: "uuid" }], workspace: { viaNode: "node_id" }, hangsOn: [["node_id"], ["tag_id"]], fields: {}, rows: true, check: NO_RULES_OF_ITS_OWN },
  { label: "node_edges", table: "node_edges", key: [{ column: "source_node_id", type: "uuid" }, { column: "target_node_id", type: "uuid" }, { column: "edge_type", type: "text" }], workspace: ws(),
    hangsOn: [["source_node_id"], ["target_node_id"]], fields: { status: "status" }, where: "t.origin = 'manual'", rows: true, check: NO_RULES_OF_ITS_OWN },
  { label: "note_pointers", table: "note_pointers", key: uuidKey(), workspace: ws(), hangsOn: [["parent_id"], ["target_id"]], fields: { sort: "order_key", prefix: "display_prefix" }, rows: true, check: { row: checkOrderKey } },
  { label: "node_positions", table: "node_positions", key: [{ column: "node_id", type: "uuid" }, { column: "surface", type: "text" }], workspace: ws(),
    hangsOn: [["node_id"]], fields: { position: "x+y", look: "width+height+color+folded", sub_canvas: "sub_canvas_id" }, rows: true, check: NO_RULES_OF_ITS_OWN },
  // A body write's anchors and paragraph rows (migration 215): ids minted once by the writer, carried, adopted by the receiver. The places of a note's anchors are ONE
  // unit (note_anchor_places), written by the same transaction as the body, so a head of it is the whole set of anchors of one body; an anchor row's place is its
  // expansion (expandAnchorUnits below, for every note a bundle bears on: `bearsOn`). Before function_refs (a card names its paragraph row) and the paragraph tags.
  { label: "note_anchor_places", table: "note_anchor_places", key: uuidKey("note_id"), workspace: ws(), goesWithNote: "note_id", hangsOn: [["note_id"]], fields: { places: "places" }, rows: true,
    check: { row: checkAnchorUnit, bodiesOf: "row" }, expand: expandAnchorUnits },
  { label: "block_anchors", table: "block_anchors", key: [{ column: "anchor_id", type: "text" }], workspace: ws(), goesWithNote: "note_id", hangsOn: [["note_id"]], fields: { note: "note_id" }, rows: true,
    check: { row: checkAnchor }, bearsOn: { on: "note_anchor_places", field: "note" } },
  { label: "block_nodes", table: "block_nodes", key: uuidKey(), workspace: ws(), goesWithNote: "note_id",
    hangsOn: [["note_id"]], fields: { note: "note_id", anchor: "anchor_id", ref: "block_ref", task: "task_id", detached: "detached_note_id+detached_tags" }, rows: true,
   
    // a row made for the same anchor on two nodes has the same id (derivedIdName.blockNode), so these clash only after a rename or for rows made before that rule
    naturalKeys: [
      { name: "block_nodes_anchor_uq", columns: ["{t}.workspace_id", "{t}.anchor_id"], where: "{t}.anchor_id IS NOT NULL" },
      { name: "block_nodes_note_ref_uq", columns: ["{t}.note_id", "{t}.block_ref"] },
      { name: "block_nodes_task_uq", columns: ["{t}.task_id"], where: "{t}.task_id IS NOT NULL" },
      { name: "block_nodes_detached_uq", columns: ["{t}.detached_note_id"], where: "{t}.detached_note_id IS NOT NULL" },
    ], check: { row: checkParagraph } },
  { label: "block_node_tags", table: "block_node_tags", key: [{ column: "block_node_id", type: "uuid" }, { column: "tag_id", type: "uuid" }], workspace: ws(), hangsOn: [[{ of: "block_nodes", column: "block_node_id" }], ["tag_id"]], fields: {}, rows: true,
    check: NO_RULES_OF_ITS_OWN },
  { label: "function_refs", table: "function_refs", key: uuidKey(), workspace: ws(),
    hangsOn: [["holder_node_id", { of: "block_nodes", column: "holder_block_id" }]], fields: { function: "function_id", instance: "instance", holder: "holder_node_id", space: "holder_space_id" }, rows: true,
    naturalKeys: [
      { name: "function_refs_holder_unique", columns: ["COALESCE({t}.holder_node_id, {t}.holder_space_id, {t}.holder_block_id)", "{t}.function_id", "{t}.instance"] },
      { name: "function_refs_view_instance_unique", columns: ["{t}.holder_node_id", "{t}.instance"], where: "{t}.instance <> '' AND {t}.holder_node_id IS NOT NULL" },
    ], check: NO_RULES_OF_ITS_OWN },
  { label: "rss_subscriptions", table: "rss_subscriptions", key: uuidKey(), workspace: ws(),
    fields: { title: "title", url: "url", space: "space_id", interval: "fetch_interval_minutes", auto_tag: "auto_tag_id", embed: "embed", dismiss: "auto_dismiss_days", default_tags: "default_tag_ids",
      default_parent: "default_parent_id", fulltext: "always_fulltext", voice: "voice", display: "display_mode" }, rows: true,
    check: { row: idsAreIds("space", "auto_tag", "default_parent") } },
  { label: "rss_mutes", table: "rss_mutes", key: uuidKey(), workspace: ws(), fields: { keyword: "keyword", source: "subscription_id", expires: "expires_at" }, rows: true, check: NO_RULES_OF_ITS_OWN },
  // A person's "seen" mark on a feed article (migration 253), keyed by (feed, person, guid): what the fetch calls the same article, the same on every node whatever id
  // the article row has there (rss_staging is derived: each node fetches its own). No article row is needed: a mark that arrives first is made, and the article shows
  // it when this node fetches it. One unit, `seen` (the mark and its time are one write). Two nodes that contradict each other: the later wins and nothing else is
  // kept (`conflicts`; the owner's decision of 2026-12-03: nobody has to judge which of two marks of one person on one article is right).
  { label: "rss_seen", table: "rss_seen", key: [{ column: "subscription_id", type: "uuid" }, { column: "actor_id", type: "text" }, { column: "guid", type: "text" }], workspace: ws(),
    fields: { seen: "seen+seen_at" }, rows: true, conflicts: "later-wins", check: { row: checkSeenMark } },
  { label: "external_calendars", table: "external_calendars", key: uuidKey(), workspace: ws(), fields: { name: "name", color: "color", enabled: "enabled" }, rows: true, check: NO_RULES_OF_ITS_OWN },
  { label: "actor_module_settings", table: "actor_module_settings", key: [{ column: "actor_id", type: "text" }, { column: "tag_id", type: "uuid" }], workspace: { viaNode: "tag_id" },
    hangsOn: [["tag_id"]], fields: { settings: "settings" }, rows: true, check: NO_RULES_OF_ITS_OWN },
  // The tables a snapshot carried with genesis stamps only (migration 236; own-node transport §2.11). Each unit is ONE write of the product: merging its parts would
  // make a state nobody wrote (a review half from each node, a decision without who made it).
  { label: "ai_edit_suggestions", table: "ai_edit_suggestions", key: uuidKey(), workspace: ws(), hangsOn: [["node_id"]], fields: {}, rows: true, check: { row: checkSuggestion } },
  // the decision a write made, and the acceptance on its own (written once): the shown status is accepted whenever an acceptance is there (the owner's decision of
  // 2026-11-23), worked out after every table is in (`expand`: migration 236 ai_edit_suggestion_items_settle)
  { label: "ai_edit_suggestion_items", table: "ai_edit_suggestion_items", key: uuidKey(), workspace: ws(),
    hangsOn: [[{ of: "ai_edit_suggestions", column: "suggestion_id" }]], fields: { decision: "written_status+written_decided_by+written_decided_at", accepted: "accepted+accepted_at+accepted_by" }, rows: true,
    naturalKeys: [{ name: "ai_edit_suggestion_items_suggestion_id_seq_key", columns: ["{t}.suggestion_id", "{t}.seq"] }], check: { row: checkSuggestionItem },
    expand: settleDecisions },
  // A preference that only moves forward (services/actorPrefs.ts FORWARD_ORDER) carries how far forward it is (`order_key`) in its unit: of two devices' moves that
  // had not seen each other the further one is shown, whichever was written later (A59); every other key has no order_key and shows the later write as before.
  { label: "actor_prefs", table: "actor_prefs", key: [{ column: "actor_id", type: "uuid" }, { column: "key", type: "text" }], workspace: ws(), fields: { value: "value+order_key+edited_at+updated_at" }, rows: true,
    conflicts: { furthest: prefOrderKey }, check: { row: checkPref } },
  // keyed by an id derived from (card, person) (migration 236 review_state_id), so two nodes that each grade a card first make one row; rows made before that rule by
  // two nodes for one card and person are settled by the natural keys
  { label: "review_states", table: "review_states", key: uuidKey(), workspace: ws(), hangsOn: [["node_id", { of: "block_nodes", column: "block_id" }]], fields: { progress: "state+previous_state+updated_at" }, rows: true,
    naturalKeys: [{ name: "review_states_node_actor", columns: ["{t}.node_id", "{t}.actor_id"] }, { name: "review_states_block_actor", columns: ["{t}.block_id", "{t}.actor_id"] }],
    check: { row: checkReview } },
  { label: "focus_sessions", table: "focus_sessions", key: uuidKey(), workspace: ws(), fields: { session: "task_id+started_at+ended_at+note+updated_at" }, rows: true,
    check: { row: idsAreIds("session.task_id") } },
  { label: "block_link_bindings", table: "block_link_bindings", key: [{ column: "note_id", type: "uuid" }, { column: "link_text", type: "text" }], workspace: ws(), hangsOn: [["note_id"]], fields: { anchor: "anchor_id" },
    rows: true, check: NO_RULES_OF_ITS_OWN },
  // A person's stickers (migration 259; proposal stickers-2026-12-06.md §2.2): the content is written once with the row and travels with its creation; name, set,
  // favourite and deleted state are units of their own, so a rename on one device and a favourite on the other both stay. Two writes of one unit: the later wins and
  // nothing else is kept (the owner's decision 6 of 2026-12-06: nobody has to judge which of two names of one person's sticker is right). A written value beats one
  // that only came with a create (unit.ts `written-wins`).
  { label: "stickers", table: "stickers", key: uuidKey(), workspace: ws(), fields: { name: "name", set: "set_name", fav: "favourite", deleted: "deleted_at" }, rows: true,
    conflicts: "written-wins", check: { row: checkSticker } },
];
/** The test-only label of a label carried later (spine/lateTestLabel.ts): after every table of the product, only where its exact variable is set. */
export const UNIT_SOURCES: readonly RowSource[] = lateTestLabelOn()
  ? [...PRODUCT_UNIT_SOURCES, { label: LATE_TEST_LABEL, table: LATE_TEST_LABEL, key: uuidKey(), workspace: ws(), fields: { name: "name", n: "n" }, rows: true, check: NO_RULES_OF_ITS_OWN }]
  : PRODUCT_UNIT_SOURCES;

/** A `later-wins` or `written-wins` table keeps one head per unit, so nothing of it may depend on the heads beside the winner: no row that goes with its note (`goesWithNote`: which
 *  note it went with is read from its `note` unit's heads, dbRows.ts rowsThatGo) and no expansion that chooses among heads (`expand`, `bearsOn`). Checked when this
 *  module loads. */
{
  const odd = UNIT_SOURCES.filter((src) => (src.conflicts === "later-wins" || src.conflicts === "written-wins") && (src.goesWithNote || src.expand || src.bearsOn)).map((src) => src.label);
  if (odd.length) throw new Error(`a one-head table cannot go with a note or expand its heads: ${odd.join(", ")}`);
  // a unit named later-wins on its own is a field of its table that no row going with a note and no expansion reads (`goesWithNote` reads `note`, `bearsOn` its `field`)
  const read = new Set(UNIT_SOURCES.flatMap((src) => [...(src.goesWithNote ? [`${src.label}/note`] : []), ...(src.bearsOn?.field ? [`${src.label}/${src.bearsOn.field}`] : [])]));
  const oddFields = UNIT_SOURCES.flatMap((src) => Object.keys(conflictsByField(src.conflicts) ?? {})
    .filter((f) => !Object.hasOwn(src.fields, f) || read.has(`${src.label}/${f}`)).map((f) => `${src.label}.${f}`));
  if (oddFields.length) throw new Error(`a later-wins unit must be a field of its table that nothing reads beside its winner: ${oddFields.join(", ")}`);
}

/** The JSON columns whose keys travel one by one with their row: an object (a unit per key, its value the key's value) or a set (an array of strings: a unit per element,
 *  there or not; the column is kept sorted, by its BEFORE trigger for a local write (migration 209) and here for a merged one, so the same units are the same bytes). */
const JSON_SOURCES: readonly JsonSource[] = [
  { label: "content_nodes.tag_schema", of: "content_nodes", column: "tag_schema", shape: "object", prefix: "key:" },
  { label: "spaces.capabilities", of: "spaces", column: "capabilities", shape: "object", prefix: "switch:" },
  { label: "function_refs.config", of: "function_refs", column: "config", shape: "object", prefix: "key:" },
  { label: "workspaces.modules_off", of: "workspaces", column: "modules_off", shape: "set", prefix: "off:" },
  { label: "workspaces.modules_confirmed", of: "workspaces", column: "modules_confirmed", shape: "set", prefix: "confirmed:" },
];


/** The units of a note whose stamps do NOT count for its `updated_at` (migration 232 sync_updated_at_wall, the one place: 235 adds the slug; a stamp with `meta.quiet` does not count either). Today's write path (services/nodeUpdate.ts applyNodeColumns) keeps `updated_at` for a position among siblings only, and a slug moves with a rename (counted by the title) or a move (counted by the place); a creation's value is carried as a column. A test compares this list with the function in the database. */
export const NOT_AN_EDIT_FIELDS: readonly string[] = ["*", "sort", "slug"];
/** The stamped tables whose `updated_at` is a function of the row's counting stamps (migration 232 sync_updated_at_wall; notes since 206), with the JSON column whose keys count
 *  too. The node that writes sets it by the stamp triggers; a merge sets it after it wrote a counting unit of a row that was here (dbRows.ts). */
export const UPDATED_AT_OF_STAMPS: Readonly<Record<string, string | null>> = {
  content_nodes: "content_nodes.tag_schema", node_attributes: null, node_positions: null, block_nodes: null, function_refs: "function_refs.config", actor_module_settings: null,
};

/** The columns of a row of `src` its stamps replicate: every unit's column, the row key, the workspace and the JSON columns whose keys travel. What a merge
 *  never takes from another creation of the row (dbRows.ts storeTable: their own merge decides them) and what the list of columns derived on each node may
 *  not name (derivedColumnProblems). */
export const replicatedColumnsOf = (src: RowSource): ReadonlySet<string> => new Set([...Object.values(src.fields).flatMap((c) => c.split("+")),
  ...src.key.map((k) => k.column), "workspace_id", ...jsonSourcesOf(src).map((j) => j.column)]);

/** What is wrong with a list of columns declared derived on each node (spine/snapshotTables.ts DERIVED_PER_NODE_COLUMNS, or a list a check is handed): a table that
 *  does not travel, a column that is replicated — a unit's column, the row key, the workspace, a JSON column whose keys travel —, or a way of comparing it that is
 *  not one of DERIVED_HOWS. Empty = every listed column may be compared as it says. Run on the one list when this module loads: a replicated column put on it
 *  stops the backend (and every test) from starting, it never makes a check quiet (test/derivedColumnsRefused.test.ts). */
function derivedColumnProblems(list: DerivedColumns): string[] {
  const out: string[] = [];
  for (const [table, how] of Object.entries(list)) {
    const cols = Object.keys(how);
    for (const [c, h] of Object.entries(how)) if (!DERIVED_HOWS.includes(h)) out.push(`${table}.${c}: "${String(h)}" is not a way a derived column is compared`);
    const src = UNIT_SOURCES.find((s) => s.table === table);
    if (!src) { out.push(`${table} is not a table whose rows travel`); continue; }
    const replicated = replicatedColumnsOf(src);
    for (const c of cols) if (replicated.has(c)) out.push(`${table}.${c} is replicated (a unit's column, the key or a JSON column whose keys travel)`);
  }
  return out;
}

export const sourceOf = (label: string): RowSource => {
  const s = UNIT_SOURCES.find((u) => u.label === label);
  if (!s) throw new Error(`units of ${label} are not read from the database here`);
  return s;
};
export const jsonSourceOf = (label: string): JsonSource | undefined => JSON_SOURCES.find((j) => j.label === label);
/** How many notes a row of a label (a table's, or a JSON column's: its row's) hangs on: 0 for a row of its own (RowSource `hangsOn`). */
export const notesHungOn = (label: string): number => UNIT_SOURCES.find((u) => u.label === (jsonSourceOf(label)?.of ?? label))?.hangsOn?.length ?? 0;
/** The conflict rule of a unit, by its label and field (a JSON column's keys keep every head): what the pure core is given as its `rules` (store.ts ConflictRules)
 *  and what storeUnit keeps by. */
const conflictsOfLabel = (label: string): TableConflicts | undefined => UNIT_SOURCES.find((u) => u.label === label)?.conflicts;
const conflictRuleOf = (label: string, field: string): ConflictRule => ruleOfField(conflictsOfLabel(label), field);
/** What a unit as stored (`readUnit`) shows: its rule settles its heads (a unit that stores every head, unit.ts keptHeads, shows only the winner, no conflict). */
export const shownHeads = (a: UnitAddress, unit: Unit): Unit => settleHeads(unit, conflictRuleOf(a.table, a.field));
/** Every label a bundle carries: the scopes of `sync_origins.have`. */
export const CARRIED_LABELS: readonly string[] = [...UNIT_SOURCES.map((s) => s.label), ...JSON_SOURCES.map((j) => j.label)];
// a retired label (made before 2026-11, no longer made: snapshotTables.ts) is never carried, as no snapshot lists it either
for (const l of CARRIED_LABELS) if (RETIRED_STAMP_LABELS.includes(l)) throw new Error(`dbUnits.ts: ${l} is a retired stamp label and cannot be carried`);

/** The parts of a row key, column by column (`sync_key` joins them with '/'; every part but the last is 36 characters). */
function splitRowKey(src: RowSource, row: string): string[] {
  const parts: string[] = [];
  let rest = row;
  for (let i = 0; i < src.key.length - 1; i++) {
    const m = /^([^/]{36})\/([\s\S]*)$/.exec(rest);
    // a key the table cannot hold: as a value the database refuses (22P02), so a bundle that brings one is refused with its code (round 9, point 5 a)
    if (!m) throw Object.assign(new Error(`${row} is not a row key of ${src.label}`), { code: "22P02" });
    parts.push(m[1]!); rest = m[2]!;
  }
  parts.push(rest);
  return parts;
}
/** `t.<key> = <param>` for one row, with the parameters pushed onto `params` (typed as the columns are, so the index is used). */
function rowWhere(src: RowSource, alias: string, row: string, params: unknown[]): string {
  return splitRowKey(src, row).map((v, i) => `${alias}.${quote(src.key[i]!.column)} = $${params.push(v)}::${src.key[i]!.type}`).join(" AND ");
}
/** The rows of `src` whose key is among `rows`: one parameter per key column (arrays), joined by position. */
function rowsWhere(src: RowSource, alias: string, rows: readonly string[], params: unknown[]): string {
  const split = rows.map((r) => splitRowKey(src, r));
  const cols = src.key.map((k, i) => `$${params.push(split.map((p) => p[i]!))}::${k.type}[]`);
  return `(${src.key.map((k) => `${alias}.${quote(k.column)}`).join(", ")}) IN (SELECT * FROM unnest(${cols.join(", ")}))`;
}
/** The SQL text of a row's key over `alias`, the same text `sync_key` makes. */
const rowKeySql = (src: RowSource, alias: string): string => src.key.map((k) => `${alias}.${quote(k.column)}::text`).join(" || '/' || ");
/** `alias` belongs to the workspace in parameter `wsParam` (e.g. `$2`). */
function workspaceWhere(src: RowSource, alias: string, wsParam: string): string {
  const w = src.workspace;
  if ("column" in w) return `${alias}.${quote(w.column)} = ${wsParam}::uuid`;
  // the workspace by the database's own rule, the one the stamp trigger files the row under (sync_workspace, migrations 194 / 199): one definition of "whose row is this"
  if ("viaNode" in w) return `sync_workspace(${alias}, 'via:${w.viaNode}') = ${wsParam}::uuid`;
  return `sync_workspace(${alias}, 'space:${w.viaSpace}') = ${wsParam}::uuid`;
}
/** The rows `rows` of `src`, as the carried-row helpers of spine/snapshotSql.ts take them. */
export const rowMatchOf = (src: RowSource, rows: readonly string[]): RowMatch => ({
  match: (alias, params) => rowsWhere(src, alias, rows, params),
  idSql: (alias) => rowKeySql(src, alias),
  workspace: (alias, wsParam) => workspaceWhere(src, alias, wsParam),
});
/** The JSON sources whose column a row of `src` holds. */
export const jsonSourcesOf = (src: RowSource): JsonSource[] => JSON_SOURCES.filter((j) => j.of === src.label);
// the one list of columns derived on each node names no replicated column (a mistake there would only make the checks quiet)
for (const p of derivedColumnProblems(DERIVED_PER_NODE_COLUMNS)) throw new Error(`snapshotTables.ts DERIVED_PER_NODE_COLUMNS (snapshotTables.json "derived"): ${p}`);
/** Every label the stamps of a row of `src` are filed under: its own and its JSON columns'. */
export const labelsOf = (src: RowSource): string[] => [src.label, ...jsonSourcesOf(src).map((j) => j.label)];
/** The name a unit of a row is known by in a row's state (dbRows.ts, rows.ts): its field for the row's own label, `<label>:<field>` for a key of a JSON column. */
export const unitName = (src: RowSource, label: string, field: string): string => (label === src.label ? field : `${label}:${field}`);
/** The address of the unit a row state calls `name` (the inverse of `unitName`). */
export function addressOfUnit(src: RowSource, row: string, name: string): UnitAddress {
  for (const j of jsonSourcesOf(src)) if (name.startsWith(`${j.label}:`)) return { table: j.label, row, field: name.slice(j.label.length + 1) };
  return { table: src.label, row, field: name };
}
/** SQL over `t`: the jsonb object of every unit's value as text, by unit name (the row's fields, and each key of its JSON columns as `<label>:<field>`, the jsonb text the json trigger names a value by). */
export function unitTextsSql(src: RowSource, alias = "t"): string {
  const own = Object.keys(src.fields).map((f) => `'${f}', ${fieldTextSql(src, f, alias)}`);
  const parts = [own.length ? `jsonb_build_object(${own.join(", ")})` : `'{}'::jsonb`];
  for (const j of jsonSourcesOf(src)) {
    const col = `${alias}.${quote(j.column)}`;
    parts.push(j.shape === "object"
      ? `COALESCE((SELECT jsonb_object_agg('${j.label}:${j.prefix}' || x.key, x.value::text) FROM jsonb_each(CASE WHEN jsonb_typeof(${col}) = 'object' THEN ${col} ELSE '{}'::jsonb END) x), '{}'::jsonb)`
      // an element's value is the element itself, as the json trigger names it (sync_json_units, migration 199)
      : `COALESCE((SELECT jsonb_object_agg('${j.label}:${j.prefix}' || (x #>> '{}'), x::text) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${col}) = 'array' THEN ${col} ELSE '[]'::jsonb END) x WHERE jsonb_typeof(x) = 'string'), '{}'::jsonb)`);
  }
  return parts.join(" || ");
}
/** The text of a unit's value as the stamps name it, over row `alias` (sync_logged_value, migration 194). A column that names another row holds the id as written,
 *  whether or not that row is here (migration 265). */
function fieldTextSql(src: RowSource, field: string, alias = "t"): string {
  return `sync_logged_value(${alias}, '${field}', '${src.fields[field]}')`;
}

// The winner (including a lone writer) and the other heads can reach a
// third device separately. All of them still need their base. A rescue kept
// after permanent deletion or a future generation is not the current
// body. Only the live generation has life 2 * gen - 1 (migration 262).
// This only names dependencies. Sending text also requires the reader's
// scope and the note's own tie to it (historyLayer.ts, TIED TO ITS NOTE).
export const BODY_BASES_SQL = `(
  SELECT h.workspace_id, h.row_key, h.meta->>'base' AS hash
    FROM (
      SELECT workspace_id, row_key, gen, meta FROM sync_stamps
       WHERE table_name = 'content_nodes' AND field = 'body' AND kept_value IS NULL
      UNION ALL
      SELECT workspace_id, row_key, gen, meta FROM sync_stamp_heads
       WHERE table_name = 'content_nodes' AND field = 'body' AND NOT valueless
    ) h
   WHERE h.meta->>'base' ~ '^[0-9a-f]{64}$'
     AND sync_row_life(h.workspace_id, 'content_nodes', h.row_key) = 2 * h.gen - 1
)`;

/**
 * SQL that is true when a value a stamp keeps names the uploaded file `f.file` as a note writes it (`$5 || f.file`, $5 the media URL prefix), in workspace $1: a
 * value kept on a stamp row (`kept_value`: a write a permanent delete had not held, its rescue, or an emptied id) or the value of any other head (a rescue's, and
 * also a conflict's on a row that is here: it is a value someone wrote, so its file stays too). What the local clean-up of a permanent delete must leave in place:
 * services/purgedContent.ts mediaStillReferenced, whose query binds those names.
 */
export const KEPT_VALUE_NAMES_FILE_SQL = `(EXISTS (SELECT 1 FROM sync_stamps s WHERE s.workspace_id = $1 AND s.kept_value ? 'text'
      AND strpos(lower(coalesce(s.kept_value ->> 'text', '')), lower($5 || f.file)) > 0)
    OR EXISTS (SELECT 1 FROM sync_stamp_heads h WHERE h.workspace_id = $1 AND h.value IS NOT NULL AND strpos(lower(h.value), lower($5 || f.file)) > 0))`;
export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
export const STAR_PRESENT: Json = {};

export type StampRow = {
  origin: string; seq: string; hlc_wall: string; hlc_counter: number; author: string | null; device: string | null; deleted: boolean;
  saw: Record<string, number>; meta: Json | null;
  /** How many stamps the write wrote in all (migration 260; unit.ts `parts`): NULL only on a genesis stamp. */
  parts: number | null;
  /** The generation of its row the write was made in, and of the second note its row hangs on (migration 262; unit.ts `gen`, `genOther`). */
  gen: number; gen_other: number | null;
};
export type HeadRow = StampRow & { content_hash: string; value: string | null; valueless: boolean };
/** A head as a cell: its value, or the mark that this copy has none (unit.ts `valueless`). */
export const headValue = (h: Pick<HeadRow, "deleted" | "value" | "valueless">): { value: string | null; valueless?: true } => (h.valueless && !h.deleted ? { value: null, valueless: true } : { value: h.deleted ? null : h.value });
/**
 * What `sync_stamps.kept_value` holds, over what the row's column holds: `{"text": …}` the stamp's value (a row that went with its note), `{"none": true}` this copy of the write has no value (unit.ts `valueless`: never read from the column), NULL the value is the row's
 * column, or none when no row holds it. A local write of the unit clears it (migration 215 sync_stamps_kept_value_cleared).
 */
export type KeptValue = { text: string | null } | { none: true } | null;
/** The cell value a stamp row says: its kept value, else the row's column (`column`: undefined when no row holds it), else none. */
export const stampValue = (kept: KeptValue, column: string | null | undefined): { value: string | null; valueless?: true } =>
  kept && "text" in kept ? { value: kept.text } : kept && "none" in kept ? { value: null, valueless: true } : column !== undefined ? { value: column } : { value: null, valueless: true };

export const stampOf = (r: StampRow): Stamp => ({ origin: r.origin, seq: Number(r.seq), wall: Number(r.hlc_wall), counter: r.hlc_counter, author: r.author, device: r.device });
/** What a stamp row adds to its cell beyond stamp, saw and value: its `meta`, `parts`, `gen` and `genOther` (unit.ts), each only when it has one. */
export const cellMetaOf = (r: StampRow): { meta?: Json; parts?: number; gen?: number; genOther?: number } => ({
  ...(r.meta === null || r.meta === undefined ? {} : { meta: r.meta }),
  ...(r.parts === null || r.parts === undefined ? {} : { parts: r.parts }),
  ...(r.gen === null || r.gen === undefined ? {} : { gen: r.gen }),
  ...(r.gen_other === null || r.gen_other === undefined ? {} : { genOther: r.gen_other }),
});
/** The generations a creation's value carries for a field that follows it: the creation's own (unit.ts `gen`, `genOther`). */
const creationGensOf = (r: Pick<StampRow, "gen" | "gen_other">): { gen?: number; genOther?: number } => ({
  ...(r.gen === null || r.gen === undefined ? {} : { gen: r.gen }), ...(r.gen_other === null || r.gen_other === undefined ? {} : { genOther: r.gen_other }) });
export const STAMP_COLS = `origin, seq::text, hlc_wall::text, hlc_counter, author, device::text, deleted, saw, meta, parts, gen, gen_other`;

/** The notes whose anchors unit holds more than one head here (two writes of its anchors that never saw each other), sorted: where two task lines devices made
 *  for one paragraph apart can be (services/tasksStore.ts refreshTwinPairs). */
export async function notesWithAnchorHeads(workspaceId: string): Promise<string[]> {
  return (await snapshotRows<{ n: string }>(
    `SELECT DISTINCT row_key AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_anchor_places' AND field = 'places' ORDER BY 1`, [workspaceId])).rows.map((r) => r.n);
}

/** The source each write of one attribute row's `value` and `*` units names (dbAttributeSource.ts writeSource), by `origin:seq`. A write that names none this
 *  version knows is not in the map. */
export async function writeSources(workspaceId: string, table: string, row: string): Promise<Map<string, string>> {
  const life = (await readUnit(workspaceId, { table, row, field: STAR })) ?? [];
  const value = (await readUnit(workspaceId, { table, row, field: "value" })) ?? [];
  const key = row.slice(row.indexOf("/") + 1);
  return new Map([...value, ...life].flatMap((c) => {
    const said = writeSource(c, life, key);
    return said === null ? [] : [[stampKey(c.stamp), said] as const];
  }));
}

/** The rows of `table` whose key starts with `prefix` that hold a write naming a text source, shown or not. */
export async function textMarkedRows(workspaceId: string, table: string, prefix: string): Promise<string[]> {
  return (await snapshotRows<{ row: string }>(
    `SELECT row_key AS row FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND starts_with(row_key, $3) AND field IN ('value', '*') AND meta ->> 'source' = ANY($4::text[])
     UNION SELECT row_key FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND starts_with(row_key, $3) AND field IN ('value', '*') AND meta ->> 'source' = ANY($4::text[])`,
    [workspaceId, table, prefix, TEXT_ATTRIBUTE_SOURCES])).rows.map((r) => r.row);
}

/** The unit as the database holds it, or undefined when it holds nothing of it (no stamp of its own and no creation stamp it follows). */
export async function readUnit(workspaceId: string, a: UnitAddress): Promise<Unit | undefined> {
  const own = (await snapshotRows<StampRow & { kept: KeptValue }>(
    `SELECT ${STAMP_COLS}, kept_value AS kept FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, [workspaceId, a.table, a.row, a.field])).rows[0];
  const heads = (await snapshotRows<HeadRow>(
    `SELECT ${STAMP_COLS}, content_hash, value, valueless FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4 ORDER BY origin, seq, content_hash`,
    [workspaceId, a.table, a.row, a.field])).rows;
  const cells: Cell[] = [];
  if (a.field === STAR) {
    if (own) cells.push({ stamp: stampOf(own), saw: own.saw, deleted: own.deleted, value: own.deleted ? null : STAR_PRESENT, ...cellMetaOf(own) });
    for (const h of heads) cells.push({ stamp: stampOf(h), saw: h.saw, deleted: h.deleted, value: h.deleted ? null : STAR_PRESENT, ...cellMetaOf(h) });
  } else if (jsonSourceOf(a.table)) {
    // a JSON key always has a stamp of its own (sync_stamp_json_diff stamps every key a row is made with): no creation to follow
    const j = jsonSourceOf(a.table)!, src = sourceOf(j.of);
    const params: unknown[] = [a.field.slice(j.prefix.length), workspaceId];
    const pick = j.shape === "set" ? `(SELECT x::text FROM jsonb_array_elements(t.${quote(j.column)}) x WHERE x #>> '{}' = $1::text LIMIT 1)` : `(t.${quote(j.column)} -> $1::text)::text`;
    const value = (await snapshotRows<{ v: string | null }>(
      `SELECT ${pick} AS v FROM ${quote(src.table)} t WHERE ${rowWhere(src, "t", a.row, params)} AND ${workspaceWhere(src, "t", "$2")}`, params)).rows[0];
    if (own) cells.push({ stamp: stampOf(own), saw: own.saw, deleted: own.deleted, value: own.deleted ? null : (value?.v ?? null), ...cellMetaOf(own) });
    // its other heads with the values they keep, as the row merge reads them (dbRows.ts loadLocal): left out, storing the unit again dropped them (#2767)
    for (const h of heads) cells.push({ stamp: stampOf(h), saw: h.saw, deleted: h.deleted, ...headValue(h), ...cellMetaOf(h) });
  } else {
    const src = sourceOf(a.table);
    const column = src.fields[a.field];
    if (!column) throw new Error(`${a.table} has no unit named ${a.field}`);
    const params: unknown[] = [workspaceId];
    const value = (await snapshotRows<{ v: string | null }>(
      `SELECT ${fieldTextSql(src, a.field, "t")} AS v FROM ${quote(src.table)} t WHERE ${rowWhere(src, "t", a.row, params)} AND ${workspaceWhere(src, "t", "$1")}`, params)).rows[0];
    if (value) {
      if (own) cells.push({ stamp: stampOf(own), saw: own.saw, deleted: own.deleted, ...(own.deleted ? { value: null } : stampValue(own.kept, value.v)), ...cellMetaOf(own) });
      const stars = (await snapshotRows<StampRow>(
        `SELECT ${STAMP_COLS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*'
         UNION ALL SELECT ${STAMP_COLS} FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*'`, [workspaceId, a.table, a.row])).rows;
      const gen = Math.max(0, ...stars.map((h) => h.gen));
      // of a row that hangs on two notes, the second note's generation is part of it (unit.ts sameGeneration): the largest its `*` of that generation carries
      const otherOf = stars.filter((h) => h.gen === gen && h.gen_other !== null && h.gen_other !== undefined).map((h) => h.gen_other!);
      const genOther = otherOf.length ? Math.max(...otherOf) : null;
      // the field follows EVERY creation of its row's current generation (two nodes made the same derived id), as store.ts `creationValues` does, when it has no
      // write of its own in that generation (a write of another one, its rescue, is kept beside, not what the column shows): the cell is the creation's stamp and
      // generation with an empty saw
      if (!own || own.gen !== gen || (own.gen_other ?? null) !== genOther) {
        for (const h of stars.filter((x) => !x.deleted && x.gen === gen && (x.gen_other ?? null) === genOther)) cells.push({ stamp: stampOf(h), saw: {}, deleted: false, value: value.v, ...creationGensOf(h) });
      }
    }
    for (const h of heads) cells.push({ stamp: stampOf(h), saw: h.saw, deleted: h.deleted, ...headValue(h), ...cellMetaOf(h) });
  }
  return cells.length ? keptHeads(await shownGenerationFirst(workspaceId, a, maximalHeads(cells)), conflictsOfLabel(a.table), a.field) : undefined;
}

/**
 * A unit's heads with those of the generation its row is in now first. The shown part stays in the order the caller gave: winner order, or the order a rule over
 * two units put it in (rules/place.ts placedSort: the order key tied to the parent shown first), so sorting it here again would undo that rule. A row of its own keeps the writes of its earlier generations
 * that nothing ended beside the shown ones (their rescue, permanent-delete redesign §2.1) and the writes of a later one whose creation has not arrived (`pending`),
 * so the largest stamp is not always a write of the shown generation: the winner, the column written from it and `conflictsOf` (which reads the winner's
 * generation) must be. The rest are ordered by `latestGenerationFirst`. A unit of one generation, the common case, and `*` are returned as they are, without reading the row's life. A caller that writes a row's
 * `*` and its fields writes the `*` first (dbRows.ts storeTable), so the life read here is the one the fields are written under.
 */
async function shownGenerationFirst(workspaceId: string, a: UnitAddress, unit: readonly Cell[]): Promise<Cell[]> {
  // `*` is the row's life itself (its heads in winner order already say which generation it is in, and the stored life is the one before this write)
  if (a.field === STAR) return [...unit];
  // a row that hangs on two notes: a generation is the pair (its first note's, its second's: gen, gen_other); the pair shown is its `*` winner's
  if (new Set(unit.map((c) => `${cellGeneration(c)}/${c.genOther ?? ""}`)).size > 1 && unit.some((c) => c.genOther !== undefined)) {
    const star = (await snapshotRows<{ g: number | null; o: number | null }>(`SELECT gen AS g, gen_other AS o FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*'`,
      [workspaceId, jsonSourceOf(a.table)?.of ?? a.table, a.row])).rows[0];
    if (star) {
      const shownPair = (c: Cell) => cellGeneration(c) === (star.g ?? 1) && (c.genOther ?? null) === star.o;
      return [...unit.filter(shownPair), ...latestGenerationFirst(unit.filter((c) => !shownPair(c)))];
    }
  }
  if (new Set(unit.map(cellGeneration)).size < 2) return [...unit];
  const life = (await snapshotRows<{ l: number }>(`SELECT sync_row_life($1::uuid, $2, $3) AS l`, [workspaceId, jsonSourceOf(a.table)?.of ?? a.table, a.row])).rows[0]!.l;
  const shown = Math.max(1, generationOf(life));
  return [...unit.filter((c) => cellGeneration(c) === shown), ...latestGenerationFirst(unit.filter((c) => cellGeneration(c) !== shown))];
}

/**
 * The heads of generations that are not shown, in an order that does not depend on which generation is shown: the latest generation first, then the second
 * note's generation (a row on two notes), each generation in winner order. The first head of a unit is its stamp row (sync_stamps, which a digest compares);
 * with no head of the shown generation it is one of these. A unit is ordered only when it is stored. A merge that moves a row to a new generation stores
 * every field again (dbRows.ts `starChanged`), but a note made again on this node does not (its fields follow the creation), so the field keeps the order
 * it got under the generation shown before. With winner order over the rest, that node's stamp row was the earlier generation's head and every node that
 * took the new generation by a merge had the later-stamped head of an older generation: the same heads, different stamp rows, never converging. A new
 * generation is newer than every head the field held, so latest-first gives it the order it had (stampedOtherGenerationsOrder.integration).
 */
function latestGenerationFirst(cells: readonly Cell[]): Cell[] {
  return inWinnerOrder(cells).sort((x, y) => cellGeneration(y) - cellGeneration(x) || (y.genOther ?? 0) - (x.genOther ?? 0));
}

/** The hash a genesis head is stored under (sync_stamp_heads.content_hash): the part of unit.ts `genesisName` after `genesis:`, which migration 205's `sync_genesis_hash` makes in SQL. */
const genesisHashOf = (c: Cell): string => genesisName(c).slice(GENESIS_STAMP_ORIGIN.length + 1);


/** The tables with an `order_stamp` column (migration 200): it is the stamp of the order key's winning write. */
const ORDER_STAMPED: readonly string[] = ["content_nodes", "note_pointers"];

const jsonColumnCache = new Map<string, Set<string>>();
/** The columns of `table` declared jsonb: their text is the JSON itself (a field's text is `column::text`), so it is cast, not wrapped as a JSON string. */
export async function jsonColumns(table: string): Promise<Set<string>> {
  const hit = jsonColumnCache.get(table);
  if (hit) return hit;
  const r = await snapshotRows<{ col: string }>(`SELECT attname::text AS col FROM pg_attribute WHERE attrelid = $1::regclass AND atttypid = 'jsonb'::regtype AND attnum > 0 AND NOT attisdropped`, [quote(table)]);
  const set = new Set(r.rows.map((x) => x.col));
  jsonColumnCache.set(table, set);
  return set;
}

async function writeColumn(workspaceId: string, src: RowSource, a: UnitAddress, text: string | null): Promise<void> {
  const column = src.fields[a.field]!;
  const params: unknown[] = [workspaceId];
  const keyed = rowWhere(src, "t", a.row, params);
  const where = (extra: string) => `${keyed} AND ${workspaceWhere(src, "t", "$1")} AND ${extra}`;
  if (a.field === "deleted") {
    // `deleted` is the row's deleted state; the time it was deleted follows the unit that won (dbRows.ts DERIVED_WITH)
    const gone = text === "true";
    await snapshotRows(`UPDATE ${quote(src.table)} t SET ${quote(column)} = ${gone ? `COALESCE(t.${quote(column)}, now())` : "NULL"} WHERE ${where(`(t.${quote(column)} IS NOT NULL) IS DISTINCT FROM ${gone}`)}`, params);
    return;
  }
  if (column.includes("+")) {
    // a composite: the JSON object of its columns (sync_composite)
    const cols = column.split("+");
    const v = `$${params.push(text)}::jsonb`;
    // an id of a row that is not here is written as it is (migration 265: no column a unit writes empties on its own)
    const pick = (c: string) => `r.${quote(c)}`;
    await snapshotRows(
      `UPDATE ${quote(src.table)} t SET ${cols.map((c) => `${quote(c)} = ${pick(c)}`).join(", ")} FROM jsonb_populate_record(NULL::${quote(src.table)}, ${v}) r
        WHERE ${where(`(${cols.map((c) => `t.${quote(c)}::text`).join(", ")}) IS DISTINCT FROM (${cols.map((c) => `${pick(c)}::text`).join(", ")})`)}`, params);
    return;
  }
  const v = `$${params.push(text)}::text`;
  // a value of the column's type, from its text (jsonb_populate_record casts as the column is declared)
  // a jsonb column's text is its JSON: wrapped by jsonb_build_object it would be stored as a JSON string of that text (found in round 2: actor_module_settings.settings)
  const typed = (await jsonColumns(src.table)).has(column) ? `${v}::jsonb`
    : `(jsonb_populate_record(NULL::${quote(src.table)}, jsonb_build_object($${params.push(column)}::text, ${v}))).${quote(column)}`;
  const value = typed;
  await snapshotRows(`UPDATE ${quote(src.table)} t SET ${quote(column)} = ${value} WHERE ${where(`t.${quote(column)} IS DISTINCT FROM ${value}`)}`, params);
}

/** Write a JSON key's winning write into its column: the value (the JSON text the stamps name it by), or the key removed for a tombstone. A row this node does not hold keeps only the stamps. */
async function writeJsonKey(workspaceId: string, j: JsonSource, a: UnitAddress, win: Cell): Promise<void> {
  const src = sourceOf(j.of);
  const params: unknown[] = [workspaceId, a.field.slice(j.prefix.length)];
  const col = quote(j.column);
  const gone = win.deleted || win.value === null;
  const next = j.shape === "set"
    // the elements other than this one, and this one when it is there: sorted, so the same units are the same bytes on every node
    ? `(SELECT COALESCE(jsonb_agg(to_jsonb(e) ORDER BY e COLLATE "C"), '[]'::jsonb) FROM (SELECT DISTINCT e FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(t.${col}) = 'array' THEN t.${col} ELSE '[]'::jsonb END) e
         WHERE e <> $2::text ${gone ? "" : "UNION SELECT $2::text"}) x)`
    : gone ? `COALESCE(t.${col}, '{}'::jsonb) - $2::text` : `COALESCE(t.${col}, '{}'::jsonb) || jsonb_build_object($2::text, $${params.push(win.value)}::jsonb)`;
  const keyed = rowWhere(src, "t", a.row, params);
  await snapshotRows(`UPDATE ${quote(src.table)} t SET ${col} = ${next} WHERE ${keyed} AND ${workspaceWhere(src, "t", "$1")} AND t.${col} IS DISTINCT FROM ${next}`, params);
}

/**
 * Write one merged unit's state: the winner's value into its column and its stamp row, the other heads into sync_stamp_heads. Only inside `storeMergedUnits` and
 * `storeMergedRows` (./dbRows.ts). Which fields keep nothing of their own and are read from the row's creation is one rule, rows.ts `heldOnlyByCreation` (every head a
 * creation value saying what the winner says); every other unit is stored whole, a creation value that wins beside another head or loses to one included (the creation's
 * values are stored nowhere else). Invariant: `readUnit` after `storeUnit(u)` gives `u`, so a row's merge over what two databases hold is the pure store's (rows.ts).
 * `creation`: the (origin:seq) of the creation heads of the row (`*`), when the caller knows them; else they are read here.
 * `fresh`: the row was just made here from the values the bundle carried, and this node held nothing of it (no stamp, no head): its columns already hold the winners
 * (they are the sender's columns, which hold the sender's winners), so only the stamps are written, and the columns a snapshot leaves empty (a parent) are set.
 */
/**
 * `kept`: this node does not hold the row (it went with its note, or hangs on one deleted for good): there is no column, so the winner's value is kept on its stamp row
 * (`sync_stamps.kept_value`), as the other heads' values are on theirs. A copy without a value (unit.ts `valueless`) is stored as such: no kept value, a head marked
 * `valueless`, and no column is ever written from it (review of PR #1853, round 8, points 1 and 2).
 */
export async function storeUnit(workspaceId: string, a: UnitAddress, given: Unit, creation?: ReadonlySet<string>, fresh = false, kept = false): Promise<void> {
  // the callers merged under the same rule (rows.ts mergeRow, mergeUnit): this keeps a unit that reached here another way from storing what the table does not keep
  // the set-asides of a row's rescue are a set of events, none a value of a field: every one is kept, whatever the table's conflict rule (store.ts DISMISSED)
  const unit = a.field === DISMISSED ? inWinnerOrder(given) : keptHeads(await shownGenerationFirst(workspaceId, a, given), conflictsOfLabel(a.table), a.field);
  const win = unit[0]!;
  const others = unit.slice(1);
  // the writes of other generations than the shown one (a row of its own keeps them: its rescue, the writes waiting for their creation), after it in the unit
  const otherGens = others.filter((c) => !sameGeneration(c, win));
  // every head of the shown generation is a creation value saying what the winner says: nothing of it is stored, it is read from its creation (rows.ts
  // heldOnlyByCreation, the one rule)
  let onlyByCreation = false;
  if (jsonSourceOf(a.table)) {
    if (!fresh && !kept && !win.valueless) await writeJsonKey(workspaceId, jsonSourceOf(a.table)!, a, win);
  } else if (a.field !== STAR && a.field !== DISMISSED) {
    const keys = creation ?? new Set((await snapshotRows<StampRow>(
      `SELECT origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*'
       UNION ALL SELECT origin, seq::text FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*'`, [workspaceId, a.table, a.row])).rows.map((r) => `${r.origin}:${r.seq}`));
    if (win.deleted) throw new Error("a field of a row is never a tombstone here");
    onlyByCreation = heldOnlyByCreation(unit.filter((c) => !otherGens.includes(c)), keys);
    const src = sourceOf(a.table);
    if (!kept && !win.valueless && (!fresh || deferredColumnsOf(src.table).includes(src.fields[a.field]!))) await writeColumn(workspaceId, src, a, win.value as string | null);
  }
  // The order key travels with the stamp of the write that set it (migration 200 order_stamp): the tie rule of the sibling order reads it. (A fresh row carried it.)
  if (!fresh && !kept && ORDER_STAMPED.includes(a.table) && a.field === "sort" && !isGenesis(win)) {
    const params: unknown[] = [String(win.stamp.wall).padStart(15, "0") + String(win.stamp.counter).padStart(6, "0"), workspaceId];
    const src = sourceOf(a.table);
    await snapshotRows(`UPDATE ${quote(src.table)} t SET order_stamp = $1 WHERE ${rowWhere(src, "t", a.row, params)} AND ${workspaceWhere(src, "t", "$2")}`, params);
  }
  const key = [workspaceId, a.table, a.row, a.field];
  // with a head beside it the winner keeps a stamp row (a head is sent with the stamp row it belongs to), a copy of the creation's stamp with an empty saw
  // a stamp row says its value itself where no column holds it: a row that is not here (`kept`; a field that follows its creation then has none: the creation's
  // values are the row's) and a copy with no value (round 9, point 4: never the
  // column's). A key of a JSON column keeps nothing (its row's values are not kept, round 9, point 2).
  const own = a.field !== STAR && a.field !== DISMISSED && !win.deleted && !jsonSourceOf(a.table);
  const keptValue = !own ? null
    : win.valueless ? JSON.stringify({ none: true })
    : kept ? JSON.stringify({ text: win.value }) : null;
  // a row that is not here has no creation to read from: what a creation gave its fields stays on a stamp row with its value (it is kept when its delete had not
  // held that creation, permanent-delete redesign §2.1; a row that hangs on a note too, migration 273). A row that went with its note keeps the form its delete
  // trigger leaves (migration 215 sync_rows_go_with_note: only the stamp rows it had keep their values), so a field that follows its creation keeps none there
  const keepsCreation = kept && !sourceOf(jsonSourceOf(a.table)?.of ?? a.table).goesWithNote;
  const readFromCreation = onlyByCreation && !keepsCreation && (kept || win.valueless || keptValue === null);
  // read from its creation, with writes of other generations beside it: the stamp row holds the first of those (its value on it: no column holds that), the
  // others are heads. The form a node that makes the row again over them holds (its creation's values follow the creation; the stamp rows it had stay)
  const stampCell = readFromCreation ? otherGens[0] : win;
  const stampKept = stampCell === win ? keptValue : !stampCell ? null : stampCell.valueless ? JSON.stringify({ none: true }) : JSON.stringify({ text: stampCell.value });
  if (!stampCell) {
    if (!fresh) await snapshotRows(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, key);
  } else {
    await snapshotRows(
      `INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, kept_value, parts, gen, gen_other)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::uuid, $11, $12::jsonb, $13::jsonb, $14::jsonb, $15::int, $16::int, $17::int)
       ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET
         origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall, hlc_counter = EXCLUDED.hlc_counter, author = EXCLUDED.author,
         device = EXCLUDED.device, deleted = EXCLUDED.deleted, saw = EXCLUDED.saw, meta = EXCLUDED.meta, parts = EXCLUDED.parts, gen = EXCLUDED.gen, gen_other = EXCLUDED.gen_other,
         kept_value = EXCLUDED.kept_value`,
      [...key, isGenesis(stampCell) ? GENESIS_STAMP_ORIGIN : stampCell.stamp.origin, stampCell.stamp.seq, stampCell.stamp.wall, stampCell.stamp.counter, stampCell.stamp.author, stampCell.stamp.device,
        stampCell.deleted, JSON.stringify(stampCell.saw), stampCell.meta === undefined ? null : JSON.stringify(stampCell.meta), stampKept,
        // a cell without a count (a creation's value: the creation counts once, unit.ts `parts`) takes the count its write's other stamps say, at COMMIT (migration 260)
        stampCell.parts ?? null,
        // a cell without a generation (none on this path today) is given its row's by the trigger (migration 262 sync_stamp_gen_fill)
        stampCell.gen ?? null, stampCell.genOther ?? null]);
  }
  if (!fresh) await snapshotRows(`DELETE FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, key);
  for (const h of readFromCreation ? otherGens.slice(1) : others) {
    await snapshotRows(
      `INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, content_hash, hlc_wall, hlc_counter, author, device, deleted, saw, meta, value, valueless, parts, gen, gen_other)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid, $12, $13::jsonb, $14::jsonb, $15, $16, $17::int, $18::int, $19::int)`,
      [...key, h.stamp.origin, h.stamp.seq, isGenesis(h) ? genesisHashOf(h) : "", h.stamp.wall, h.stamp.counter, h.stamp.author, h.stamp.device, h.deleted, JSON.stringify(h.saw),
        h.meta === undefined ? null : JSON.stringify(h.meta), h.deleted || a.field === STAR || h.valueless ? null : (h.value as string | null), !!h.valueless && !h.deleted && a.field !== STAR, h.parts ?? null, h.gen ?? null, h.genOther ?? null]);
  }
}

export type IncomingUnit = { address: UnitAddress; unit: Unit };
export type UnitMergeReport = {
  /** For each unit whose state changed or that now holds a conflict: what the core made of it (`result.unit` is what is stored). */
  events: StoreMerge["events"];
  rejected: StoreMerge["rejected"];
  /** Writes whose clock is ahead of ours: not taken. The caller offers them again later and must not count the sender's progress past the first of them. */
  deferred: StoreMerge["deferred"];
  /** How many units were written to the database. */
  stored: number;
};

/**
 * Merge units received from another node into this database, one unit at a time (`mergeUnit`), and write back the ones that changed.
 * PRECONDITION: the stamp triggers stand aside and the event lock is held: call it through `mergeUnitsIntoWorkspace` (spine/stampedImport.ts,
 * the one entry that makes them stand aside). Writes that are malformed or reuse a (origin, seq) with other content are refused, writes with a
 * clock too far ahead are deferred (the report names them), the rest is taken. A merge never makes a stamp of its own.
 */
export async function storeMergedUnits(workspaceId: string, incoming: readonly IncomingUnit[], gate: SkewGate = { nowWall: Date.now(), maxSkewMs: DEFAULT_MAX_SKEW_MS }): Promise<UnitMergeReport> {
  const report: UnitMergeReport = { events: [], rejected: [], deferred: [], stored: 0 };
  for (const { address, unit } of incoming) {
    const local = await readUnit(workspaceId, address);
    const r: MergeResult = mergeUnit(local, unit, gate, conflictRuleOf(address.table, address.field), keepsEveryHead(conflictsOfLabel(address.table), address.field));
    if (r.outcome === "rejected") { report.rejected.push({ address, reason: r.reason! }); continue; }
    if (r.deferred.length) report.deferred.push({ address, cells: r.deferred });
    if (r.outcome === "deferred") continue;
    const changed = !local || canonical(local) !== canonical(r.unit);
    if (changed) { await storeUnit(workspaceId, address, r.unit); report.stored++; }
    if (r.outcome !== "same" || r.write || r.losers.length) report.events.push({ address, result: r });
  }
  // the parent a note shows follows its `parent` unit and the generation it named (migration 297), as after a bundle (dbRows.ts storeMergedRows)
  const notes = [...new Set(incoming.filter((u) => u.address.table === "content_nodes" && isUuid(u.address.row)).map((u) => u.address.row))];
  if (notes.length) await snapshotRows(`SELECT content_nodes_show_parents($1::uuid, $2::uuid[])`, [workspaceId, notes]);
  return report;
}
