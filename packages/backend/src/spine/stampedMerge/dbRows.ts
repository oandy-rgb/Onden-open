// The database end of the merge core at the level of a ROW, for every table a change bundle carries (UNIT_SOURCES): what a bundle says about a row (its creation or permanent
// delete, the units it wrote on its own, what its other fields follow, the keys of its JSON columns) merged with what this database holds, written back, with the row made or removed
// when that is what the merge decides. The pure part is ./rows.ts; the unit-level write-back it shares with `storeMergedUnits` is `storeUnit` in ./dbUnits.ts. Contract: ./README.md
// "Changes of other nodes".
//
// Only inside `applyChangeBundle` (spine/stampedImport.ts): the stamp triggers stand aside, the event lock is held, the sender and the shape were checked. What this does
// that the unit-level write-back does not:
//   - a row that does not exist here is made from the values the bundle carries (the tables in the order of UNIT_SOURCES, a note's parent last: every row of the bundle is in first),
//     and a permanent delete removes the row and its units' stamps, the way the delete trigger does. A row that hangs on a row this node does not hold (its note was deleted for good)
//     is not made: its stamps are kept, and rule 4.9's view names it (`hanging`);
//   - a key of a JSON column (`key:…`) is one unit: written into the column one key at a time, and kept as stamps when the row is gone (the delete trigger leaves the keys' tombstones);
//   - what arrives from another device for a note is logged in structure_log the way a local move or delete is, with the stamp of the write (origin, sequence number, author and
//     device kept): this device's history can show it. The log itself is never read into a bundle (stampedBundle.guard.test.ts). The other tables' log lines are not written (PR);
//   - a row of its own that is gone keeps, on its stamps, the writes its delete had not held and nobody set aside, values and all (dbRescue.ts unendedOfRow; the
//     product row that held the winners is gone): a note's are its rescue list (dbRescue.ts, the core's `rescue`), returned in `rescued`. So are the writes of a
//     row's EARLIER generations its delete had not held, when it was made again under its id (rows.ts `earlier`), stored beside the heads of the generation it is
//     in, and the writes of a LATER one whose creation has not arrived (rows.ts `pending`). Permanent-delete redesign §2.1, batch 4 (W7, W8).
// What it does not do (named in the PR and pinned in stampedBundle.integration.test.ts): what is derived from a row's text (links, anchors, search index, events: batch 2b-2b).

import { bumpMembershipEpoch, withSavepoint } from "../../db.js";
import { UNSTORABLE_TEXT_SQLSTATES } from "../../dbErrors.js";
import { sha256Hex } from "../../utils.js";
import { isUuid } from "@onden/markdown";
import { TAG_NODE_TYPE } from "@onden/markdown/contract";
import { bundleRefused } from "../bundleRefusal.js";
import { liveNodeSql, tagNodeSql } from "../nodeSql.js";
import { SLUG_CLAIM_FIELDS as CLAIM_FIELDS, settleReceivedSlugs } from "../noteSlugs.js";
import { followCarriedColumns, insertCarriedRow, overwriteCarriedColumns, snapshotRows, type BundleItem, type WireStamp } from "../snapshotSql.js";
import { type Deletion, type Hanging, type HangingRow, type Notice, type TrashFix, type TreeNote, noticesForEditedDeletes, rowsOnDeletedNotes, trashOrphanedChildren } from "./rules/trash.js";
import { type HungGens, type RowState, mergeRow, onDeadGen } from "./rows.js";
import { type DeleteHeld, generationOf, heldIn, heldOfAnyUnit, isDeleteHeld, joinHeld, lifeOfRow } from "./life.js";
import { receivedSource } from "./dbAttributeSource.js";
import { rescueOfRow, unendedOfRow } from "./dbRescue.js";
import type { ParentLink } from "./rules/moveCycle.js";
import { type ShownParents, type SpaceTreeRow, cutParents, notesOnLoops, spacesOfTree } from "./rules/space.js";
import { type MergedRef, mergeDuplicateRefs } from "./rules/functionRefs.js";
import { tagsMadeTwice } from "./rules/tagMadeTwice.js";
import { type Cell, type Json, type Rejection, type Stamp, type Unit, GENESIS_STAMP_ORIGIN, canonical, cellGeneration, compareStamps, inWinnerOrder, isGenesis, maximalHeads, stampKey } from "./unit.js";
import {
  NOT_AN_EDIT_FIELDS, STAMP_COLS, mayKeepValue, STAR_PRESENT, UNIT_SOURCES, UPDATED_AT_OF_STAMPS, addressOfUnit, cellMetaOf, jsonSourceOf, jsonSourcesOf, labelsOf, quote, replicatedColumnsOf, rowMatchOf, sourceOf, stampOf, storeUnit, unitName, unitTextsSql,
  headValue, readUnit, stampValue, type HeadRow, type KeptValue, type RowSource, type StampRow,
} from "./dbUnits.js";
import { DISMISSED, STAR, type FieldCell, type StoreEvent } from "./store.js";
import { seenByDelete } from "./remadeOverDelete.js";
import { appendAll } from "@onden/markdown/contract";

const NOTES = "content_nodes";
// A note's slug is the unit `slug` (the slug its write chose, written_slug: migration 235); the slug it HAS is settled last, by one rule on every node, among the
// live notes of a space that want one name (spine/noteSlugs.ts settleReceivedSlugs). Batch 5, own-node-transport §2.12.6.
/** Columns the write path sets from a unit (the time a note was deleted) follow that unit's winner. `updated_at` of a note is a function of the counting stamps (migration 206), or the carried value of a creation. */
const DERIVED_WITH: Readonly<Record<string, Readonly<Record<string, string[]>>>> = { content_nodes: { deleted: ["deleted_at"] }, spaces: { deleted: ["written_deleted_at"] }, stickers: { deleted: ["deleted_at"] } };
/** How many rows a bundle makes in one table before the table's statistics are brought up to date (`ANALYZE`, storeTable). */
const ANALYZE_AFTER_ROWS = 100;
// the fields the stamp trigger of content_nodes logs (migration 190), from their units; `space` is logged as the space the note is in, which the merge derives
// last (deriveNoteSpaces, below), not as the space written for it
const STRUCTURE_FIELDS = ["parent", "deleted"];

export type RowsReport = {
  events: StoreEvent[];
  /** Notes whose body's heads were written again, also where no event says so (a second writer's head with the winner's text): the row of note_shown_bodies
   *  hangs on a head and went with it, so what the note shows has to be worked out again (services/shownBody.ts refreshShownBodies). */
  bodiesStored: string[];
  rejected: { row: string; reason: Rejection; unit?: string; table?: string }[];
  /** Notes that no longer exist here, each with the writes to it its delete had not held and nobody set aside (dbRescue.ts): the rescue list of what arrived. */
  rescued: { row: string; writes: FieldCell[] }[];
  /** Notes (of this bundle) made under a parent that was deleted for good before its deleter saw them (4.9), and whom to tell. REPORTED, not written: see `orphansOf`. */
  orphaned: TrashFix[];
  /** Rows of the other tables (of this bundle) that hang on a note deleted for good by someone who had not seen them (4.9 for attributes, tags, pointers, positions, references): not made, REPORTED. */
  hanging: Hanging[];
  /** The same function reference made on two nodes under two ids: which one the table keeps (the earlier), and its config merged key by key, as a view (rules/functionRefs.ts). */
  duplicateRefs: MergedRef[];
  /** Two rows with one natural key (a unique index besides the row key, `RowSource.naturalKeys`), made under two ids on two nodes: the one made first is in the table on every node,
   *  the other is not (its stamps stay). What hangs on the one left out (a paragraph row's tags, its review card, its task link) goes with it: REPORTED, not written. */
  duplicateRows: DuplicateRow[];
  /** Who is to be told: the creators of those notes and rows, and the editors of a trashed note whose edit its deleter had not seen. */
  notices: Notice[];
  /** Notes whose space changed because their tree did (an ancestor moved to another space, or the note was put under a note of another space): nobody wrote a
   *  space for them. Derived on every node alike (deriveNoteSpaces), REPORTED; whom to tell is for the transport batch. */
  followedSpaces: FollowedSpace[];
  /** Spaces whose deletion is written and that are shown all the same, because a live note is in them that came by a write the deleter had not seen (4.9 for a
   *  space): the deletion stays written, a head its author can see, and takes effect once the space is empty. A view, REPORTED. */
  keptSpaces: string[];
  created: number;
  removed: number;
  /** How many units were written. */
  stored: number;
  structureLines: number;
};

type DuplicateRow = { table: string; key: string; kept: string; lost: string };
type Incoming = { row: string; values: Record<string, unknown> | undefined; state: RowState };

/** What a copy of a write says it wrote: a value, or nothing (`NO_VALUE`: the sender kept the stamp without its value, unit.ts `valueless`). */
const NO_VALUE = Symbol("no value");
const wireCell = (s: Pick<WireStamp, "origin" | "seq" | "wall" | "counter" | "author" | "device" | "deleted" | "saw" | "meta" | "parts" | "gen" | "gen_other">, value: Json | null | typeof NO_VALUE): Cell => ({
  stamp: { origin: s.origin, seq: s.seq, wall: s.wall, counter: s.counter, author: s.author, device: s.device },
  saw: s.saw ?? {}, deleted: s.deleted, ...(s.deleted ? { value: null } : value === NO_VALUE ? { value: null, valueless: true as const } : { value }),
  ...(s.meta === null || s.meta === undefined ? {} : { meta: s.meta as Json }),
  ...(s.parts === null || s.parts === undefined ? {} : { parts: s.parts }),
  ...(s.gen === null || s.gen === undefined ? {} : { gen: s.gen }),
  ...(s.gen_other === null || s.gen_other === undefined ? {} : { genOther: s.gen_other }),
});

/** The row source an item of a bundle belongs to (a JSON key's tombstone travels on its own: it belongs to the row that holds the column). */
function sourceOfItem(item: BundleItem): RowSource {
  const j = jsonSourceOf(item.table);
  return sourceOf(j ? j.of : item.table);
}

/** The state a bundle says of ONE row (its row item, or the tombstones of a row that is gone): its `*`, its own units with the values the bundle gives as text, and what each field that has no unit of its own shows. */
function incomingOf(src: RowSource, rowKey: string, items: readonly BundleItem[]): Incoming | null {
  const fields = Object.keys(src.fields), labels = labelsOf(src);
  const own = new Map<string, Cell[]>();
  const star: Cell[] = [];
  const rowItem = items.find((i): i is Extract<BundleItem, { kind: "row" }> => i.kind === "row");
  const stamps = items.flatMap((i) => (i.kind === "row" ? i.stamps : [i.stamp]));
  const texts = rowItem?.texts ?? {};
  const hasOwn = new Set<string>();
  for (const s of stamps) {
    if (!labels.includes(s.label) || s.rowKey !== rowKey) continue;
    const name = unitName(src, s.label, s.field);
    if (s.label === src.label && s.field === STAR) {
      star.push(wireCell(s, STAR_PRESENT), ...s.heads.map((h) => wireCell({ ...h, meta: h.meta }, STAR_PRESENT)));
    } else if (s.label === src.label && s.field === DISMISSED) {
      // what a person set aside of the row's rescue: events without a value (store.ts DISMISSED)
      own.set(DISMISSED, [wireCell(s, null), ...s.heads.map((h) => wireCell({ ...h, meta: h.meta }, null))]);
    } else if (s.label !== src.label || fields.includes(s.field)) {
      hasOwn.add(`${name}\u0000${genKey(s.gen, s.gen_other)}`);
      // the winner's value: what its stamp kept when the sender says so (a mark of no value; a kept value only where one may be kept, dbUnits.ts mayKeepValue: a row
      // the sender does not hold; never a key of a JSON column, nor an emptied id: migration 265), else the row's text, else none
      const kept = s.kept && "none" in s.kept ? NO_VALUE : s.kept && "text" in s.kept && mayKeepValue(s.label, s.field) ? s.kept.text : undefined;
      const said = kept !== undefined ? kept : rowItem ? (texts[name] ?? null) : NO_VALUE;
      own.set(name, [wireCell(s, said), ...s.heads.map((h) => wireCell({ ...h, meta: h.meta }, h.valueless ? NO_VALUE : h.value))]);
    }
  }
  if (star.length === 0) return null;
  const creation = new Map<string, string | null>();
  // a field follows the creation unless it has a write of its own in the generation the row is in (the row's columns are that generation's; a write of another
  // generation kept beside it, its rescue, is not what the column shows)
  const shown = shownGenKey(star);
  if (rowItem) for (const f of fields) if (!hasOwn.has(`${f}\u0000${shown}`) && Object.hasOwn(texts, f)) creation.set(f, texts[f] ?? null);
  return { row: rowKey, values: rowItem?.values, state: { star: inWinnerOrder(star), own, creation } };
}

/** The generation a write was made in, as a key: its row's (`gen`), and for a row that hangs on two notes the second note's too (`genOther`; a link to a note
 *  made again under its id is a new generation of the link though its first note's is the same). */
const genKey = (gen: number | null | undefined, genOther: number | null | undefined): string => `${gen ?? 1}/${genOther ?? ""}`;
/** The generation a row's columns are (`genKey`): its `*` says it (life.ts), and of a row on two notes the second note's is the largest its `*` of that generation carries. */
function shownGenKey(star: readonly Cell[]): string {
  const gen = generationOf(lifeOfRow(star));
  const others = star.filter((c) => cellGeneration(c) === gen && c.genOther !== undefined).map((c) => c.genOther!);
  return genKey(gen, others.length ? Math.max(...others) : undefined);
}

type LocalRow = { exists: boolean; state: RowState | undefined };

/** What this database holds of each of `rows` of `src`: the stamps (own and heads, the JSON keys' too), and the text of each unit. The one reading of a row's stamps
 *  into the merge's form: the stepwise comparison with the model reads the database through it too (test/stampedDbVsModel.integration.test.ts). */
export async function loadLocal(workspaceId: string, src: RowSource, rows: string[]): Promise<Map<string, LocalRow>> {
  const labels = labelsOf(src), fields = Object.keys(src.fields);
  const stamps = (await snapshotRows<StampRow & { label: string; row_key: string; field: string; kept: KeptValue }>(
    `SELECT table_name AS label, row_key, field, ${STAMP_COLS}, kept_value AS kept FROM sync_stamps WHERE workspace_id = $1 AND table_name = ANY($2::text[]) AND row_key = ANY($3::text[])`, [workspaceId, labels, rows])).rows;
  const heads = (await snapshotRows<HeadRow & { label: string; row_key: string; field: string }>(
    `SELECT table_name AS label, row_key, field, ${STAMP_COLS}, content_hash, value, valueless FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = ANY($2::text[]) AND row_key = ANY($3::text[])`, [workspaceId, labels, rows])).rows;
  const match = rowMatchOf(src, rows);
  const params: unknown[] = [workspaceId];
  const texts = new Map((await snapshotRows<{ id: string; texts: Record<string, string | null> }>(
    `SELECT ${match.idSql("t")} AS id, ${unitTextsSql(src, "t")} AS texts FROM ${quote(src.table)} t WHERE ${match.match("t", params)} AND ${match.workspace("t", "$1")}`, params)).rows.map((r) => [r.id, r.texts] as const));
  const out = new Map<string, LocalRow>();
  // grouped once: a filter over every stamp for every row was quadratic in the size of the bundle (10,000 rows took 438 s)
  const stampsOf = new Map<string, typeof stamps>(), headsOf = new Map<string, typeof heads>();
  for (const s of stamps) (stampsOf.get(s.row_key) ?? stampsOf.set(s.row_key, []).get(s.row_key)!).push(s);
  for (const h of heads) (headsOf.get(h.row_key) ?? headsOf.set(h.row_key, []).get(h.row_key)!).push(h);
  const isUnit = (label: string, field: string) => label !== src.label || fields.includes(field);
  for (const row of rows) {
    const t = texts.get(row);
    const star: Cell[] = [], own = new Map<string, Cell[]>(), hasOwn = new Set<string>();
    for (const s of stampsOf.get(row) ?? []) {
      const name = unitName(src, s.label, s.field);
      if (s.label === src.label && s.field === STAR) star.push({ stamp: stampOf(s), saw: s.saw, deleted: s.deleted, value: s.deleted ? null : STAR_PRESENT, ...cellMetaOf(s) });
      else if (s.label === src.label && s.field === DISMISSED) (own.get(DISMISSED) ?? own.set(DISMISSED, []).get(DISMISSED)!).push({ stamp: stampOf(s), saw: s.saw, deleted: false, value: null, ...cellMetaOf(s) });
      else if (isUnit(s.label, s.field)) {
        hasOwn.add(`${name}\u0000${genKey(s.gen, s.gen_other)}`);
        // the value is the row's column where the row is here, else what the stamp kept, else none (a stamp kept by a cascade that no one told the value)
        const said = s.deleted ? { value: null } : stampValue(s.kept, t ? (t[name] ?? null) : undefined);
        (own.get(name) ?? own.set(name, []).get(name)!).push({ stamp: stampOf(s), saw: s.saw, deleted: s.deleted, ...said, ...cellMetaOf(s) });
      }
    }
    for (const h of headsOf.get(row) ?? []) {
      const name = unitName(src, h.label, h.field);
      const isStar = h.label === src.label && h.field === STAR;
      const cell: Cell = { stamp: stampOf(h), saw: h.saw, deleted: h.deleted, ...(isStar ? { value: h.deleted ? null : STAR_PRESENT } : headValue(h)), ...cellMetaOf(h) };
      if (isStar) star.push(cell);
      else if (h.label === src.label && h.field === DISMISSED) (own.get(DISMISSED) ?? own.set(DISMISSED, []).get(DISMISSED)!).push({ ...cell, value: null });
      else if (isUnit(h.label, h.field)) (own.get(name) ?? own.set(name, []).get(name)!).push(cell);
    }
    const creation = new Map<string, string | null>();
    // as incomingOf: a field follows the creation unless it has a write of its own in the generation the row is in
    const shown = shownGenKey(star);
    if (t) for (const f of fields) if (!hasOwn.has(`${f}\u0000${shown}`)) creation.set(f, t[f] ?? null);
    out.set(row, { exists: !!t, state: star.length ? { star: inWinnerOrder(star), own, creation } : undefined });
  }
  return out;
}

type StructureLine = { row: string; field: string; from: string | null; to: string | null; stamp: Stamp };
/** Write the structure-log lines of what came from another device, all of a table's in one statement (one per line cost three statements each: thousands for a large bundle). */
async function writeStructureLines(workspaceId: string, lines: readonly StructureLine[]): Promise<void> {
  if (lines.length === 0) return;
  // the log's own guard (migration 206 structure_log_import_skip) lets exactly these inserts through while a merge is written
  await snapshotRows(`SELECT set_config('onden.merge_structure_line', 'on', true)`);
  await snapshotRows(
    `INSERT INTO structure_log (workspace_id, table_name, row_key, field, old_value, new_value, origin, seq, hlc_wall, hlc_counter, author, device)
     SELECT $1::uuid, $2, l.row, l.field, l."from", l."to", l.origin, l.seq, l.wall, l.counter, l.author, l.device
       FROM jsonb_to_recordset($3::jsonb) AS l("row" text, field text, "from" text, "to" text, origin text, seq bigint, wall bigint, counter int, author text, device uuid, n int)
      ORDER BY l.n`,
    [workspaceId, NOTES, JSON.stringify(lines.map((x, n) => ({ row: x.row, field: x.field, from: x.from, to: x.to, origin: x.stamp.origin, seq: x.stamp.seq, wall: x.stamp.wall, counter: x.stamp.counter, author: x.stamp.author, device: x.stamp.device, n })))]);
  await snapshotRows(`SELECT set_config('onden.merge_structure_line', '', true)`);
}

/** One row's merge: what the bundle says of it, what this node held, and what the merge decided. `hangingOn`: a row the bundle does not carry, that hangs on a
 *  note the bundle removes here (keepWhatHangsOn): it goes with the note, and what of it the note's delete had not held is kept (values and all). */
type Merged = { i: Incoming; l: LocalRow; m: Extract<ReturnType<typeof mergeRow>, { exists: boolean }>; hangingOn?: string; onDeadNote?: boolean };

/** What of a row that exists here is taken from the bundle's copy besides the units: the creation columns (the creation that won is another than ours) and the columns that follow a unit that came from the bundle. */
function carriedFrom(src: RowSource, { i, l, m }: Merged): { overwrite: boolean; copy: string[] } {
  if (!m.exists || !l.exists || !i.values) return { overwrite: false, copy: [] };
  const win = m.creation;
  const overwrite = !!win && !!l.state?.star && m.starChanged && (!m.creationBefore || stampKey(win.stamp) !== stampKey(m.creationBefore.stamp)) && !!i.state.star?.some((h) => stampKey(h.stamp) === stampKey(win.stamp));
  const incomingWon = (f: string) => { const w = m.fields.get(f)?.[0], theirs = i.state.own.get(f)?.[0]; return !!w && !!theirs && stampKey(w.stamp) === stampKey(theirs.stamp) && stampKey(w.stamp) !== stampKey(m.before.get(f)?.[0]?.stamp ?? { origin: "", seq: -1 }); };
  return { overwrite, copy: Object.entries(DERIVED_WITH[src.label] ?? {}).filter(([f]) => incomingWon(f)).flatMap(([, cols]) => cols) };
}

const textOf = (u: Unit | undefined): string | null => (u ? (u[0]!.value as string | null) : null);
/** A row's units for dbRescue.ts, with its set-asides (`*dismissed`) beside them when it has any. */
const withDismissed = (own: ReadonlyMap<string, Cell[]>, dismissed: readonly Cell[]): Map<string, Cell[]> => {
  const out = new Map(own);
  if (dismissed.length) out.set(DISMISSED, [...dismissed]);
  return out;
};

/** The unit's writes as copies without their values (a tombstone stays a tombstone): what a node keeps of the keys of a JSON column of a row it does not hold (their values are the row's, never kept on a stamp). */
const withoutValues = (u: Unit): Unit => u.map((c) => (c.deleted ? c : { ...c, value: null, valueless: true as const }));
/**
 * What a node keeps of a key of a JSON column of a row that is gone: the key's writes without their values (`withoutValues`), and no genesis cell. A genesis value is
 * named by its content only (unit.ts genesisName) and always travels with it (unit.ts rejectReason), so without its value it is no write at all; the node that
 * deleted the row took it with the row, as every key stamp of the generation the delete ended (sync_stamp_row_deleted, migration 291), and so does every node that
 * takes the delete. Undefined when nothing of the key is kept.
 */
const keptKeyCells = (u: Unit): Unit | undefined => {
  const kept = withoutValues(u.filter((c) => !isGenesis(c)));
  return kept.length ? kept : undefined;
};
/** The same cells, whatever order each side lists them in. */
const sameCells = (a: readonly Cell[], b: readonly Cell[]): boolean => canonical(inWinnerOrder(a)) === canonical(inWinnerOrder(b));
const emptyReport = (): RowsReport => ({ events: [], bodiesStored: [], rejected: [], rescued: [], orphaned: [], hanging: [], duplicateRefs: [], duplicateRows: [], notices: [], followedSpaces: [], keptSpaces: [], created: 0, removed: 0, stored: 0, structureLines: 0 });
/** What the notes' table hands to the step after every table is in: the notes whose space is derived again, those made here, the notes whose slug is given again, and
 *  the names those notes wanted before the bundle (their old groups are settled again too: the note that held a name may have left it). */
type TreeWork = { seeds: string[]; made: Set<string>; slugs: Set<string>; names: Set<string> };

/**
 * Merge the rows of a change bundle into this workspace, table by table in the order of UNIT_SOURCES (a row's parents first: every table a cascading foreign key of a
 * row on a note points at is written before that row's table, which withRowsGoneSincePlanned relies on; stampedRowsOnRemadeNote.integration "every table that hangs
 * on a note is written after the table it hangs on" checks the order against the catalog), row by row, and write back what changed.
 * PRECONDITION: inside `applyChangeBundle` (stand-aside switch on, event lock held). Throws nothing for a refused row: `rejected` names it and the caller refuses the bundle
 * (nothing of it stays: the transaction is rolled back). Every table's merge is worked out before anything is written, so a refusal in a later table writes nothing either.
 */
/** `sender`: the node the bundle came from (dbAttributeSource.ts). */
export async function storeMergedRows(workspaceId: string, items: readonly BundleItem[], sender?: string): Promise<RowsReport> {
  const report = emptyReport();
  const { plans, rejected } = await planMergedRows(workspaceId, items);
  appendAll(report.rejected, rejected);
  if (report.rejected.length) return report;
  const tree: TreeWork = { seeds: [], made: new Set(), slugs: new Set(), names: new Set() };
  for (const src of UNIT_SOURCES) {
    const plan = plans.find((p) => p.src === src);
    if (!plan) continue;
    const { merged } = plan;
    // a unit written into an existing row can still clash on a unique key (a task line's task, a paragraph's anchor): the bundle is refused with a code, not a database error
    const r = await storeTable(workspaceId, src, merged, tree, sender).catch((e: unknown) => {
      const code = (e as { code?: string })?.code;
      if (code === "23505") throw bundleRefused("bundle_unique_clash", `a write of ${src.label} clashes with a row this node holds on a unique key (${String((e as { constraint?: string }).constraint ?? "?")})`);
      // a value the database will not hold (a CHECK, a NOT NULL, a text that is not of the column's type, a number out of range, a column it does not have): the bundle is malformed
      if (code && MALFORMED_CODES.has(code)) throw bundleRefused("bundle_malformed", `a row of ${src.label} has a value this database does not hold`, 422);
      throw e;
    });
    for (const k of ["events", "bodiesStored", "rescued", "orphaned", "hanging", "duplicateRefs", "duplicateRows", "notices"] as const) appendAll(report[k] as unknown[], r[k]);
    for (const k of ["created", "removed", "stored", "structureLines"] as const) report[k] += r[k];
  }
  // the parent each note shows: the one its write named, unless the generation it named has ended here (migration 297 content_nodes_show_parents), for every
  // note the bundle bears on and every note that names one of them; a note whose shown parent changed has its space derived again below
  const noteRows = (plans.find((p) => p.src.label === NOTES)?.merged ?? []).map((x) => x.i.row).filter(isUuid);
  if (noteRows.length) appendAll(tree.seeds, (await snapshotRows<{ id: string }>(`SELECT x::text AS id FROM content_nodes_show_parents($1::uuid, $2::uuid[]) x`, [workspaceId, noteRows])).rows.map((r) => r.id));
  // LAST: the space each note is in follows its tree (rules/space.ts), for every note the bundle bears on and every note under them, so the deferred
  // content_nodes_check_space holds; then every note of the bundle, and every note whose space changed, takes its slug (unique among a space's live notes)
  const derived = await deriveNoteSpaces(workspaceId, tree.seeds, tree.made, tree.slugs).catch((e: unknown) => {
    if ((e as { code?: string })?.code === "23505") throw bundleRefused("bundle_unique_clash", `a note's space follows its tree and clashes with a row this node holds on a unique key (${String((e as { constraint?: string }).constraint ?? "?")})`);
    // a value the tree reads that is not of its type (a `meta.from` that is not a note id: the door refuses it, stampedImport.ts isMeta; this is the second line)
    if ((e as { code?: string })?.code === "22P02") throw bundleRefused("bundle_malformed", "a note's space follows its tree, and a value the tree reads is not of its type", 422);
    throw e;
  });
  await writeStructureLines(workspaceId, derived.lines);
  report.structureLines += derived.lines.length;
  // the 4.9 view, on the same tree as the spaces just derived (rules/space.ts: the cut first, then the space and the trash on the tree it gives)
  const notesPlan = plans.find((p) => p.src.label === NOTES);
  if (notesPlan) {
    const views = await orphansOf(workspaceId, notesPlan.merged, derived.tree);
    appendAll(report.orphaned, views.fixes); appendAll(report.notices, views.notices);
  }
  // and the same view for a parent in the trash, which the reads know (trashed_with), on the same tree
  await showTrashView(workspaceId, derived.tree);
  report.followedSpaces = derived.followed;
  await settleReceivedSlugs(workspaceId, [...tree.slugs], [...tree.names]);
  // and the reserved role each note shows (one role, one live holder: the unique index content_nodes_reserved_key_uq)
  await settleReservedRoles(workspaceId).catch((e: unknown) => {
    if ((e as { code?: string })?.code === "23505") throw bundleRefused("bundle_unique_clash", `a note's reserved role is settled and clashes with a row this node holds on a unique key (${String((e as { constraint?: string }).constraint ?? "?")})`);
    throw e;
  });
  // and then whether each space whose deletion is written is shown deleted (no live note in it) or kept (migration 218 spaces_show_deleted: one definition)
  report.keptSpaces = await showSpaceDeletions(workspaceId, plans.some((p) => p.src.label === NOTES || p.src.label === "spaces"));
  // what a source's rows are written into, after every table is in: for every row the bundle bears on (a note's anchors unit writes its anchor rows, for every note whose
  // body, unit or anchor rows came in), from replicated state only. A value it cannot write refuses the bundle with a code, as a table's write does.
  await expandTouched(workspaceId, plans).catch((e: unknown) => {
    const code = (e as { code?: string })?.code;
    if (code && (MALFORMED_CODES.has(code) || code === "OD215")) throw bundleRefused("bundle_malformed", `a row of the bundle cannot be written into what follows from it (${code})`, 422);
    throw e;
  });
  report.notices.sort((a, b) => (a.note + a.to + a.kind < b.note + b.to + b.kind ? -1 : 1));
  await checkDeferredNow();
  return report;
}
/**
 * The reserved role each note shows (content_nodes.reserved_key), from replicated state only: among the live notes that claim one role (the unit `reserved`,
 * written_reserved_key), the one whose claim has the smallest stamp has it, every other live claimant none; a note in the trash shows its claim (migration 292
 * content_nodes_settle_reserved, the one rule; a local write of its inputs runs the same function by trigger). Over the whole workspace: only claimants are read.
 * In the caller's transaction; writes reserved_key only, no stamp (it is no unit).
 */
async function settleReservedRoles(workspaceId: string): Promise<void> {
  await snapshotRows(`SELECT content_nodes_settle_reserved($1::uuid)`, [workspaceId]);
}

/**
 * The generations the notes each row of `src` hangs on are in, as this bundle leaves them (the rows' writes count only in those: rows.ts `HungGens`). A row held here
 * names its notes as the database says (sync_hung_notes); a row the bundle brings, by its carried values (a paragraph's note from the bundle's own paragraph rows when
 * it brings them, else from this database). A note's life is the bundle's plan of it (`noteLives`), else its `*` here. A row whose notes neither says is not measured
 * (it is not made either: it names no note this node holds).
 */
async function hungGensOf(workspaceId: string, src: RowSource, incoming: readonly Incoming[], local: ReadonlyMap<string, LocalRow>, noteLives: Map<string, number>,
  plans: readonly { src: RowSource; merged: Merged[] }[], noteDeaths: Map<string, Cell[]>, known: ReadonlyMap<string, (string | null)[]>,
  noteSetAsides: Map<string, Cell[]>): Promise<Map<string, HungGens>> {
  // `known`: the notes of rows read while they were here (keepWhatHangsOnOwnPurge: the rows are gone when this runs)
  const notesOf = new Map<string, (string | null)[]>(known);
  // a row held here, and one neither side holds (no values travel): the database says its notes (sync_hung_notes reads them from the row key where it names them)
  const held = incoming.filter((i) => !known.has(i.row) && (local.get(i.row)?.exists || !i.values)).map((i) => i.row);
  // (sync_held_notes: also a row held only as stamps whose key does not name its notes, by what its creation says it hangs on, `meta.on`: migration 296)
  for (const r of (await snapshotRows<{ k: string; n: string[] | null }>(`SELECT k, sync_held_notes($1::uuid, $2, k)::text[] AS n FROM unnest($3::text[]) k`, [workspaceId, src.label, held])).rows)
    if (r.n) notesOf.set(r.k, r.n);
  // a row this node holds nothing of and that travels as stamps (the sender holds no row either): its creation says what it hangs on (`meta.on`), as
  // sync_held_notes reads it of the stamps held here. Without it, the node that deleted such a row's note would keep what every other node ends
  for (const i of incoming) {
    if (notesOf.has(i.row) || i.values) continue;
    const on = i.state.star?.map((c) => (c.deleted ? undefined : (c.meta as { on?: unknown } | undefined)?.on)).find((v) => Array.isArray(v)) as unknown[] | undefined;
    if (on) notesOf.set(i.row, on.map((n) => (typeof n === "string" && isUuid(n) ? n : null)));
  }
  const planned = (label: string, id: string): Record<string, unknown> | undefined => plans.find((p) => p.src.label === label)?.merged.find((x) => x.i.row === id)?.i.values;
  const lookups: { row: string; slot: number; of: "block_nodes" | "ai_edit_suggestions"; id: string }[] = [];
  for (const i of incoming) {
    if (notesOf.has(i.row) || !i.values) continue;
    const slots = src.hangsOn ?? [];
    const out: (string | null)[] = slots.map(() => null);
    slots.forEach((refs, slot) => {
      for (const ref of refs) {
        const v = i.values![typeof ref === "string" ? ref : ref.column];
        if (typeof v !== "string") continue;
        if (typeof ref === "string") { out[slot] = v; return; }
        const note = planned(ref.of, v)?.[ref.of === "block_nodes" ? "note_id" : "node_id"];
        if (typeof note === "string") out[slot] = note; else lookups.push({ row: i.row, slot, of: ref.of, id: v });
        return;
      }
    });
    notesOf.set(i.row, out);
  }
  for (const of of ["block_nodes", "ai_edit_suggestions"] as const) {
    const want = lookups.filter((l) => l.of === of && isUuid(l.id));
    if (!want.length) continue;
    const col = of === "block_nodes" ? "note_id" : "node_id";
    const found = new Map((await snapshotRows<{ id: string; n: string }>(`SELECT id::text, ${col}::text AS n FROM ${of} WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, want.map((l) => l.id)])).rows.map((r) => [r.id, r.n] as const));
    for (const l of want) { const n = found.get(l.id); if (n) notesOf.get(l.row)![l.slot] = n; }
  }
  const unknown = [...new Set([...notesOf.values()].flat().filter((n): n is string => !!n && isUuid(n) && !noteLives.has(n)))];
  for (const r of (await snapshotRows<{ k: string; l: number }>(`SELECT k, sync_row_life($1::uuid, 'content_nodes', k) AS l FROM unnest($2::text[]) k`, [workspaceId, unknown])).rows) noteLives.set(r.k, r.l);
  for (const [k, d] of await deathsOf(workspaceId, unknown.filter((n) => !noteDeaths.has(n)))) noteDeaths.set(k, d);
  const notesNamed = [...new Set([...notesOf.values()].flat().filter((n): n is string => !!n && isUuid(n)))];
  for (const [k, d] of await setAsidesOf(workspaceId, notesNamed.filter((n) => !noteSetAsides.has(n)))) noteSetAsides.set(k, d);
  const genOf = (n: string | null | undefined): number | undefined => (n && noteLives.has(n) ? Math.max(1, generationOf(noteLives.get(n)!)) : undefined);
  const out = new Map<string, HungGens>();
  for (const [row, notes] of notesOf) {
    // a shortcut at the top names no parent, on purpose (a row whose notes cannot be named is not this: its target is unknown too). The database counts it in
    // generation 1 on both sides whatever generation its target is in (sync_write_gen reads only its own `*` when the first note is null), so the merge does too:
    // unmeasured, it would be judged by a life of its own, and any removal would beat a later pin
    const atTop = src.label === "note_pointers" && !notes[0] && !!notes[1];
    const gen = atTop ? 1 : genOf(notes[0]);
    if (gen === undefined) continue;
    const other = atTop ? 1 : (src.hangsOn?.length ?? 0) === 2 ? genOf(notes[1]) : undefined;
    if ((src.hangsOn?.length ?? 0) === 2 && other === undefined) continue;
    // a row that goes with its note (paragraph rows, anchors) keeps its own rule: it goes whole with its note and its stamps stay as the record that it went
    // (rowsThatGo), on a node that can name its note from the carried values as on one that cannot (a bundle without values); its note's delete ends none of it
    const deaths = src.goesWithNote ? undefined
      : { first: noteDeaths.get(notes[0] ?? "") ?? [], ...(other === undefined ? {} : { other: noteDeaths.get(notes[1] ?? "") ?? [] }), child: childFieldPrefix(src.label, row) };
    const setAsides = deaths ? [...(noteSetAsides.get(notes[0] ?? "") ?? []), ...(other === undefined ? [] : noteSetAsides.get(notes[1] ?? "") ?? [])] : [];
    out.set(row, { gen, ...(other === undefined ? {} : { genOther: other }), ...(deaths ? { deaths } : {}), ...(setAsides.length ? { setAsides: { cells: setAsides } } : {}) });
  }
  return out;
}

/** A row that hangs on a note whose generation it counts in is dead (deleted for good) or that was made again since (`HungGens`): its writes nothing ended are
 *  that note's rescue, kept with their values where the row is not (permanent-delete redesign §2.4). Also a row whose notes this node cannot name (neither side
 *  holds it and its key does not say them: a pointer, a reference): it keeps what it is sent, values and all, as the node that could name them stored it. */
const onDeadNote = (h: HungGens | undefined): boolean => !h || h.deaths?.first.some((d) => cellGeneration(d) >= h.gen) || !!h.deaths?.other?.some((d) => cellGeneration(d) >= (h.genOther ?? 1));

/** The notes whose rows hanging here this bundle judges again (keepWhatHangsOn). `going`: the notes it removes from this node (deleted for good) or makes again
 *  in a new generation over a row of a dead one: what hangs on them goes with them; also a note this node does not hold whose permanent delete the bundle brings
 *  and this node did not hold (its first death here, or another node's delete of the same generation made at the same time), or a person's 「不要了」 of its
 *  rescue made elsewhere (a set-aside can name the rows that hang on it, `child:` items). `alive`: a note that is alive here
 *  after the bundle, in the generation it was in, whose delete of an EARLIER generation the bundle brings and this node did not hold (that delete comes with the
 *  note made again, whether or not this node held the note), or a set-aside it did not hold (made on a node where the note was dead, it names cells of an earlier
 *  generation, and every node that holds it ends them: life.ts isEnded, rows.ts nowOf; were it not judged here, this node alone would keep them). In both,
 *  rows it holds only as stamps can hang on the note (written on another node, kept here as they came, or the rescue of an earlier delete), and what of them that delete held is ended here as on every node: the model ends a write when its generation
 *  is dead and that generation's deletes held it, whatever generation the note is in afterwards (life.ts header). For an `alive` note only the cells of the
 *  earlier generations are judged (keepWhatHangsOn): a row of the generation it is alive in, its tombstone included, is not touched. A bundle sent again brings
 *  no new delete and changes nothing. */
function notesGoingHere(plans: readonly { src: RowSource; merged: Merged[] }[]): { going: string[]; alive: Set<string> } {
  const going: string[] = [], alive = new Set<string>();
  for (const { i, l, m } of plans.find((p) => p.src.label === NOTES)?.merged ?? []) {
    if (l.exists && l.state?.star && (!m.exists || generationOf(lifeOfRow(l.state.star)) !== generationOf(lifeOfRow(m.star)))) { going.push(i.row); continue; }
    const had = new Set((l.state?.star ?? []).filter((c) => c.deleted).map((c) => stampKey(c.stamp)));
    const hadSetAsides = new Set((l.state?.own.get(DISMISSED) ?? []).map((c) => stampKey(c.stamp)));
    if (!m.star.some((c) => c.deleted && !had.has(stampKey(c.stamp))) && !m.dismissed.some((c) => !hadSetAsides.has(stampKey(c.stamp)))) continue;
    going.push(i.row);
    if (m.exists) alive.add(i.row);
  }
  return { going, alive };
}

/** The rows of `src` (a table whose rows hang on notes, not one that goes with its note) that hang on one of `notes` here and that `carried` (the bundle's rows of
 *  `src`) does not name: row key → the note. Read from the table, before anything is written (the cascade takes them once the note goes). */
async function rowsHangingOn(workspaceId: string, src: RowSource, notes: readonly string[], carried: ReadonlySet<string>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!notes.length) return out;
  const ofNote: Record<string, string> = { block_nodes: "note_id", ai_edit_suggestions: "node_id" };
  for (const refs of src.hangsOn ?? []) for (const ref of refs) {
    const noteSql = typeof ref === "string" ? `t.${quote(ref)}` : `(SELECT o.${ofNote[ref.of]} FROM ${quote(ref.of)} o WHERE o.id = t.${quote(ref.column)})`;
    const found = await snapshotRows<{ k: string; n: string }>(
      // (only the rows that are units: a table's derived rows, `where`, never travel and are no one's rescue)
      `SELECT ${rowMatchOf(src, []).idSql("t")} AS k, ${noteSql}::text AS n FROM ${quote(src.table)} t WHERE ${noteSql} = ANY($1::uuid[])${src.where ? ` AND (${src.where})` : ""}`, [notes]);
    for (const r of found.rows) if (!carried.has(r.k) && !out.has(r.k)) out.set(r.k, r.n);
  }
  // and the rows this node holds only as stamps (their row is not here: written on another node while it did not hold the note), whose key names the note or
  // whose creation says it (sync_held_notes, migration 296: a pointer's key is its own id; its creation carries the notes it hangs on, `meta.on`)
  const keys = (await snapshotRows<{ k: string; n: string[] }>(
    `SELECT s.k, h.n FROM (SELECT DISTINCT row_key AS k FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND field = '*') s,
       LATERAL (SELECT sync_held_notes($1::uuid, $2, s.k)::text[] AS n) h WHERE h.n && $3::text[]`, [workspaceId, src.label, notes])).rows;
  for (const r of keys) if (!carried.has(r.k) && !out.has(r.k)) out.set(r.k, r.n.find((n) => notes.includes(n))!);
  return out;
}

/**
 * Rows that hang on a note this bundle removes here, that the bundle does not carry (the node that deleted the note never held them: another device wrote them
 * while it did not see that). The database's cascade takes the product row with the note; what is kept of it is decided by the same merge as a row the bundle
 * carries (rows.ts mergeRow, onDeadGen, its `*` and fields judged by the note's delete): the writes that delete held are ended and go, the others are the note's rescue and
 * stay, values and all, on every node alike (permanent-delete redesign §2.1 「救回格子的值在產品列刪掉前搬進它自己的標記」, §2.4; the owner's Q10). Merged as
 * a row this node receives from itself and does not hold: storeTable writes it from nothing (`hangingOn`), so nothing the cascade left is kept by accident.
 */
async function keepWhatHangsOn(workspaceId: string, src: RowSource, rows: ReadonlyMap<string, string>, noteLives: Map<string, number>,
  plans: readonly { src: RowSource; merged: Merged[] }[], noteDeaths: Map<string, Cell[]>, noteSetAsides: Map<string, Cell[]>, alive: ReadonlySet<string>): Promise<Merged[]> {
  const local = await loadLocal(workspaceId, src, [...rows.keys()]);
  const incoming: Incoming[] = [...local].filter(([, l]) => l.state).map(([row, l]) => ({ row, values: undefined, state: l.state! }));
  const hung = await hungGensOf(workspaceId, src, incoming, local, noteLives, plans, noteDeaths, new Map(), noteSetAsides);
  const out: Merged[] = [];
  for (const i of incoming) {
    const h = hung.get(i.row);
    // On a note that stays alive (notesGoingHere `alive`), the late delete is of an earlier generation: it can end only cells of the row of that generation. A row
    // with no cell of the generation its notes are alive in is a row of the dead one, judged below as on a dead note. A row with cells of both (a row of the live
    // generation under the same key, whose heads keep the earlier one's rescue) is merged with itself as a row this node holds: only its earlier cells can
    // change, it does not go with the note, and only what changed is written and said. A row with cells of the live generation only is left as it is, and so is
    // a row whose generations cannot be measured here (no `h`: a note it names is none): no generation of it is known to be earlier.
    if (alive.has(rows.get(i.row)!)) {
      if (!h) continue;
      const cells = [...(i.state.star ?? []), ...[...i.state.own.values()].flat()];
      const earlier = (c: Cell) => cellGeneration(c) < h.gen || (h.genOther !== undefined && (c.genOther ?? 1) < h.genOther);
      // (a shortcut at the top is counted in generation 1 whatever its target's: none of its cells is "earlier", yet the delete of an earlier generation of the
      // target ends the ones it held, so it is judged too, as a row this node holds)
      if (!cells.some((c) => earlier(c) || onDeadGen(h, c))) continue;
      if (!cells.every(earlier)) {
        const l = local.get(i.row)!;
        const m = mergeRow(l.state, i.state, src.conflicts, h);
        if ("rejected" in m) throw new Error(`a row on a note that stays alive does not merge with itself (${src.label} ${i.row}: ${m.rejected})`);
        out.push({ i, l, m, ...(onDeadNote(h) ? { onDeadNote: true } : {}) });
        continue;
      }
    }
    const m = mergeRow(undefined, i.state, src.conflicts, h);
    // what this node holds of the row was taken by its own merges: it cannot be refused (a refusal here would be a fault of this node's state)
    if ("rejected" in m) throw new Error(`a row that hangs on a note this bundle removes does not merge with itself (${src.label} ${i.row}: ${m.rejected})`);
    out.push({ i, l: { exists: true, state: undefined }, m, hangingOn: rows.get(i.row)!, ...(onDeadNote(hung.get(i.row)) ? { onDeadNote: true } : {}) });
  }
  return out;
}

/** What hangs on notes this node is about to delete for good itself, read while it is here (`readWhatHangsOnOwnPurge`), for `holdWhatHangsOnOwnPurge` and
 *  `keepWhatHangsOnOwnPurge`. `local` is empty for a table whose rows hang on a note through a row that goes with its note (`throughParagraph`): the purge's
 *  clean-up takes those with the paragraph (migration 273), so they are only counted in what the delete held, never stored again. `gone`: the rows that were not
 *  there any more, only their removals. */
export type HangingOnOwnPurge = { src: RowSource; rows: Map<string, string>; local: Map<string, LocalRow>; notes: Map<string, (string | null)[]>; gone: ReadonlySet<string>; throughParagraph?: true }[];

/** The rows of every table that hangs on notes (not one that goes with its note) that hang on `notes` here, with what this node holds of them and the notes each
 *  hangs on: read before this node's own permanent delete of `notes` (services/nodeTrash.ts purgeRows), while the rows are here, once for both the hand-over
 *  to the delete and the clean-up after it (one pass over the stamp tables). Reads only. */
export async function readWhatHangsOnOwnPurge(workspaceId: string, notes: readonly string[]): Promise<HangingOnOwnPurge> {
  const out: HangingOnOwnPurge = [];
  for (const src of UNIT_SOURCES) {
    if (!src.hangsOn || src.goesWithNote || !src.rows) continue;
    // a row that hangs on a note through a row that goes with its note (a paragraph's tag, through its paragraph row) follows that row's rule: the purge's
    // clean-up takes it with the paragraph (migration 273), as before; it is a unit of the note all the same, so the delete counts it
    const throughParagraph = src.hangsOn.some((refs) => refs.some((ref) => typeof ref !== "string" && sourceOf(ref.of).goesWithNote));
    const rows = await rowsHangingOn(workspaceId, src, notes, new Set());
    if (!rows.size) continue;
    const keys = [...rows.keys()];
    const local = throughParagraph ? new Map<string, LocalRow>() : await loadLocal(workspaceId, src, keys);
    const facts = (await snapshotRows<{ k: string; n: string[] | null; there: boolean }>(
      `SELECT k, sync_held_notes($1::uuid, $2, k)::text[] AS n,
              EXISTS (SELECT 1 FROM (SELECT deleted, gen, gen_other FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = k AND field = '*'
                                     UNION ALL SELECT deleted, gen, gen_other FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = k AND field = '*') x
                       WHERE NOT x.deleted AND x.gen = g.gen AND (g.gen_other IS NULL OR x.gen_other IS NOT DISTINCT FROM g.gen_other)) AS there
         FROM unnest($3::text[]) k LEFT JOIN LATERAL sync_write_gen($1::uuid, $2, k, '*', true) g ON true`, [workspaceId, src.label, keys])).rows;
    const named = new Map(facts.filter((r) => r.n).map((r) => [r.k, r.n as (string | null)[]] as const));
    const gone = new Set(facts.filter((r) => !r.there).map((r) => r.k));
    out.push({ src, rows, local, notes: named, gone, ...(throughParagraph ? { throughParagraph: true as const } : {}) });
  }
  return out;
}

/**
 * What this node holds of the rows that hang on `notes` (`before`, read by readWhatHangsOnOwnPurge: every table that hangs on notes but the rows that go with
 * their note, those through a paragraph row too), per unit, under each note's name for it (`child:<table>:<row>:<unit>`, childFieldPrefix): what the permanent
 * delete of `notes` it is about to make had held of them (permanent-delete redesign §2.6, §2.11 `purge`: a hanging row is a set of units of its note). The
 * database's cascade takes these rows, and their stamps, before the note's own stamp trigger writes the delete, so they are handed to it in the
 * transaction-local setting `onden.held_hanging` (migration 275 sync_row_seen reads it; sync_row_held is the one count, for a row of its own and for a hanging
 * one alike). A row that was not there any more when `before` was read, only its removals, is not held: this node keeps them (the cascade reaches only rows that
 * are there), so the delete does not say it took them and every node keeps them (issue #3454); one this same purge removes itself in between (a card of a
 * purged board) was there. Each row's units of the generation it is in now (its note's, and of a row on two notes the pair), counted when this runs. PRECONDITION: inside the
 * purge's transaction, right before the notes' rows go, with `before` read in the same transaction.
 */
export async function holdWhatHangsOnOwnPurge(workspaceId: string, notes: readonly string[], before: HangingOnOwnPurge): Promise<void> {
  const held: Record<string, Record<string, unknown>> = {};
  for (const { src, rows, notes: named, gone } of before) {
    // A removal of the row this node holds (a `*` tombstone of the generation; the delete trigger dropped the units it took) held what its own `seen` names of
    // each unit (migration 275): in the core it is a removal of every unit (helpers/stampedDbVsModel.ts applyLocalStep), so the purge held those units through it
    for (const r of (await snapshotRows<{ k: string; held: Record<string, unknown>; removals: unknown[] }>(
      `SELECT k, sync_row_held($1::uuid, $2, k, g.gen, g.gen_other, true) AS held,
              ARRAY(SELECT x.meta -> 'seen' FROM (SELECT meta, gen, gen_other FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = k AND field = '*' AND deleted
                                                  UNION ALL SELECT meta, gen, gen_other FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = k AND field = '*' AND deleted) x
                    WHERE x.gen = g.gen AND (g.gen_other IS NULL OR x.gen_other IS NOT DISTINCT FROM g.gen_other) AND x.meta ? 'seen') AS removals
         FROM unnest($3::text[]) k, LATERAL sync_write_gen($1::uuid, $2, k, '*', true) g`,
      [workspaceId, src.label, [...rows.keys()]])).rows) {
      const units = r.removals.filter(isDeleteHeld).reduce<DeleteHeld>((a, seen) => joinHeld(a, seen), r.held as DeleteHeld);
      const on = new Set([rows.get(r.k)!, ...(named.get(r.k) ?? []).filter((n): n is string => !!n && notes.includes(n))]);
      for (const note of on) for (const [unit, saw] of Object.entries(units)) if (unit !== STAR || !gone.has(r.k)) (held[note] ??= {})[`${childFieldPrefix(src.label, r.k)}${unit}`] = saw;
    }
  }
  await snapshotRows(`SELECT set_config('onden.held_hanging', $1, true)`, [JSON.stringify(held)]);
}

/**
 * This node's own permanent delete of notes, for the rows that hung on them (`before`, read by readWhatHangsOnOwnPurge): what of them its delete held is ended and
 * goes, what it had not held is the notes' rescue and stays, values and all, by the SAME merge and the same storing as on a node that takes this delete by bundle
 * (keepWhatHangsOn, rows.ts mergeRow judged by the notes' deaths). "Held" is what the delete's `seen` says of each unit of these rows (holdWhatHangsOnOwnPurge,
 * migration 275), the one record every node reads: the stamp trigger's local clean-up took every stamp of these rows (migration 273). PRECONDITION: inside the
 * purge's transaction, after the notes' rows went.
 */
export async function keepWhatHangsOnOwnPurge(workspaceId: string, before: HangingOnOwnPurge): Promise<void> {
  const noteLives = new Map<string, number>(), noteDeaths = new Map<string, Cell[]>();
  const tree: TreeWork = { seeds: [], made: new Set(), slugs: new Set(), names: new Set() };
  for (const { src, rows, local, notes, throughParagraph } of before) {
    if (throughParagraph) continue; // taken with its paragraph by the clean-up (readWhatHangsOnOwnPurge)
    const incoming: Incoming[] = [...local].filter(([, l]) => l.state).map(([row, l]) => ({ row, values: undefined, state: l.state! }));
    const hung = await hungGensOf(workspaceId, src, incoming, local, noteLives, [], noteDeaths, notes, new Map());
    const merged: Merged[] = [];
    for (const i of incoming) {
      const m = mergeRow(undefined, i.state, src.conflicts, hung.get(i.row));
      if ("rejected" in m) throw new Error(`a row that hung on a note this node deleted for good does not merge with itself (${src.label} ${i.row}: ${m.rejected})`);
      merged.push({ i, l: { exists: true, state: undefined }, m, hangingOn: rows.get(i.row)!, ...(onDeadNote(hung.get(i.row)) ? { onDeadNote: true } : {}) });
    }
    if (merged.length) await storeTable(workspaceId, src, merged, tree);
  }
}

/** What the note's row holds now, unit by unit, in the form a rescued cell's value has (empty when the row is not here): which rescued writes a person's write
 *  says again (services/noteRescues.ts, 「放回那天的日記」). Reads only. */
export async function noteUnitTexts(workspaceId: string, note: string): Promise<Map<string, string | null>> {
  const texts = (await snapshotRows<{ texts: Record<string, string | null> }>(
    `SELECT ${unitTextsSql(sourceOf(NOTES), "t")} AS texts FROM content_nodes t WHERE t.workspace_id = $1 AND t.id = $2::uuid`, [workspaceId, note])).rows[0]?.texts;
  return new Map(Object.entries(texts ?? {}));
}

/**
 * A person's set-aside of the rescue of `note` made on this node while the note is alive here (made again under its id), for the rows that hang on it: judged
 * by the same merge a node that takes the set-aside runs (storeMergedRows: keepWhatHangsOn with the note `alive`, so only the cells of earlier generations can
 * change, and a row of the generation it is in, the same tag applied again included, keeps that generation's), so every node stores the same.
 * PRECONDITION: in the set-aside's transaction, after storeOwnSetAside wrote it.
 */
export async function keepWhatHangsOnRemadeNote(workspaceId: string, note: string): Promise<void> {
  const tree: TreeWork = { seeds: [], made: new Set(), slugs: new Set(), names: new Set() };
  for (const src of UNIT_SOURCES) {
    if (!src.hangsOn || src.goesWithNote || !src.rows) continue;
    const rows = await rowsHangingOn(workspaceId, src, [note], new Set());
    if (!rows.size) continue;
    const merged = await keepWhatHangsOn(workspaceId, src, rows, new Map(), [], new Map(), new Map(), new Set([note]));
    if (merged.length) await storeTable(workspaceId, src, merged, tree);
  }
}

/** The notes of which this node holds a generation deleted for good (a permanent delete among their `*` stamps, the winner or a head beside it: a creation of
 *  the same generation that the delete had not seen is a head too, and so is a delete under a note made again), or only `only`; the latest delete first. A note made
 *  again (its row is here) is among them: its earlier generation is dead, and that generation's rescue is still a rescue. `space`: what the latest delete says
 *  the note was in; `wall`: that delete's wall clock, ms. Reads only. */
export async function deadNotesHere(workspaceId: string, only?: readonly string[]): Promise<{ id: string; space: string | null; wall: number }[]> {
  return (await snapshotRows<{ id: string; space: string | null; wall: string }>(
    `SELECT d.row_key AS id, (array_agg(d.meta ->> 'space' ORDER BY d.hlc_wall DESC))[1] AS space, max(d.hlc_wall)::text AS wall
       FROM (SELECT row_key, meta, hlc_wall FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*' AND deleted
             UNION ALL SELECT row_key, meta, hlc_wall FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*' AND deleted) d
      WHERE $2::text[] IS NULL OR d.row_key = ANY($2::text[])
      GROUP BY d.row_key
      ORDER BY max(d.hlc_wall) DESC, d.row_key`, [workspaceId, only ? [...only] : null])).rows.map((r) => ({ id: r.id, space: r.space, wall: Number(r.wall) }));
}

/** A person's set-aside of the rescue of `note` (a note deleted for good: dbDismiss.ts), stored as a node that takes it stores it: the note merged with itself and
 *  the new event on its `*dismissed`, through the same storing as a change bundle's (storeTable): what the event ends is cleared, the rest is kept as it was. */
export async function storeOwnSetAside(workspaceId: string, note: string, event: Cell): Promise<void> {
  const src = sourceOf(NOTES);
  const l = (await loadLocal(workspaceId, src, [note])).get(note)!;
  if (!l.state) throw new Error("a set-aside of a note this node holds nothing of");
  const state: RowState = { ...l.state, own: new Map(l.state.own).set(DISMISSED, [...(l.state.own.get(DISMISSED) ?? []), event]) };
  const m = mergeRow(l.state, state, src.conflicts);
  if ("rejected" in m) throw new Error(`a set-aside does not merge with its note (${m.rejected})`);
  await storeTable(workspaceId, src, [{ i: { row: note, values: undefined, state }, l, m }], { seeds: [], made: new Set(), slugs: new Set(), names: new Set() });
}

/** The name a row that hangs on a note has among its note's units, in its delete's `seen` and its set-asides (store.ts isChildField: `child:<table>:<row>:`, then
 *  the row's unit). */
export const childFieldPrefix = (label: string, row: string): string => `child:${label}:${row}:`;
/** What a person set aside of the rescue of each of `notes`, as this database holds it (their `*dismissed` cells; a note with none is not in the map). */
async function setAsidesOf(workspaceId: string, notes: readonly string[]): Promise<Map<string, Cell[]>> {
  const out = new Map<string, Cell[]>();
  if (!notes.length) return out;
  for (const r of (await snapshotRows<StampRow & { row_key: string }>(
    `SELECT row_key, ${STAMP_COLS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*dismissed' AND row_key = ANY($2::text[])
     UNION ALL SELECT row_key, ${STAMP_COLS} FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*dismissed' AND row_key = ANY($2::text[])`,
    [workspaceId, notes])).rows) (out.get(r.row_key) ?? out.set(r.row_key, []).get(r.row_key)!).push({ stamp: stampOf(r), saw: r.saw, deleted: false, value: null, ...cellMetaOf(r) });
  return out;
}

/** The permanent deletes among the `*` heads of `notes` as this database holds them (note id → its tombstones; a note never deleted for good has none). */
async function deathsOf(workspaceId: string, notes: readonly string[]): Promise<Map<string, Cell[]>> {
  const out = new Map<string, Cell[]>(notes.map((n) => [n, []]));
  if (!notes.length) return out;
  for (const r of (await snapshotRows<StampRow & { row_key: string }>(
    `SELECT row_key, ${STAMP_COLS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*' AND deleted AND row_key = ANY($2::text[])
     UNION ALL SELECT row_key, ${STAMP_COLS} FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*' AND deleted AND row_key = ANY($2::text[])`,
    [workspaceId, notes])).rows) out.get(r.row_key)!.push({ stamp: stampOf(r), saw: r.saw, deleted: true, value: null, ...cellMetaOf(r) });
  return out;
}

/** What taking `items` works out before it writes anything: each table's merge (`plans`), and the refusals of the bundle (a row the merge or the checks of the received
 *  rows refuse). Reads only. */
async function planMergedRows(workspaceId: string, items: readonly BundleItem[]): Promise<{ plans: { src: RowSource; merged: Merged[] }[]; rejected: RowsReport["rejected"] }> {
  const report = { rejected: [] as RowsReport["rejected"] };
  const byTable = new Map<string, Map<string, BundleItem[]>>();
  for (const item of items) {
    const src = sourceOfItem(item);
    const key = item.kind === "row" ? String(item.stamps.find((s) => s.label === src.label)?.rowKey ?? "") : item.stamp.rowKey;
    const rows = byTable.get(src.label) ?? byTable.set(src.label, new Map()).get(src.label)!;
    (rows.get(key) ?? rows.set(key, []).get(key)!).push(item);
  }
  const plans: { src: RowSource; merged: Merged[] }[] = [];
  const noteLives = new Map<string, number>(), noteDeaths = new Map<string, Cell[]>(), noteSetAsides = new Map<string, Cell[]>();
  let judged: ReturnType<typeof notesGoingHere> = { going: [], alive: new Set() };
  for (const src of UNIT_SOURCES) {
    const rows = byTable.get(src.label) ?? new Map<string, BundleItem[]>();
    // the rows of this table that hang on a note this bundle removes here, and that the bundle does not carry (keepWhatHangsOn)
    const hangingHere = src.hangsOn && !src.goesWithNote && src.rows ? await rowsHangingOn(workspaceId, src, judged.going, new Set(rows.keys())) : new Map<string, string>();
    if (!rows.size && !hangingHere.size) continue;
    const incoming = [...rows].map(([key, its]) => incomingOf(src, key, its)).filter((i): i is Incoming => i !== null);
    // a key the table cannot hold (not a uuid for a uuid key) fails the read here, before anything is written: refused with a code as a write's would be (round 8, point 4)
    const local = await loadLocal(workspaceId, src, incoming.map((i) => i.row)).catch((e: unknown) => {
      if (MALFORMED_CODES.has((e as { code?: string })?.code ?? "")) throw bundleRefused("bundle_malformed", `a row key of ${src.label} is not one this table holds`, 422);
      throw e;
    });
    const merged: Merged[] = [];
    const hung = src.hangsOn ? await hungGensOf(workspaceId, src, incoming, local, noteLives, plans, noteDeaths, new Map(), noteSetAsides) : new Map<string, HungGens>();
    for (const i of incoming) {
      const l = local.get(i.row)!;
      const m = mergeRow(l.state, i.state, src.conflicts, hung.get(i.row));
      if ("rejected" in m) { report.rejected.push({ row: i.row, reason: m.rejected, table: src.label, ...(m.unit ? { unit: m.unit } : {}) }); continue; }
      merged.push({ i, l, m, ...(src.hangsOn && onDeadNote(hung.get(i.row)) ? { onDeadNote: true } : {}) });
    }
    if (hangingHere.size) appendAll(merged, await keepWhatHangsOn(workspaceId, src, hangingHere, noteLives, plans, noteDeaths, noteSetAsides, judged.alive));
    plans.push({ src, merged });
    // the notes' lives as this bundle leaves them: what the rows that hang on them are measured by (the notes come first in UNIT_SOURCES)
    if (src.label === NOTES) for (const x of merged) { noteLives.set(x.i.row, lifeOfRow(x.m.star)); noteDeaths.set(x.i.row, x.m.star.filter((c) => c.deleted)); noteSetAsides.set(x.i.row, x.m.dismissed); }
    if (src.label === NOTES) judged = notesGoingHere(plans);
  }
  if (!report.rejected.length) appendAll(report.rejected, await checkReceived(workspaceId, items, plans));
  return { plans, rejected: report.rejected };
}

/** The refusals taking `items` meets (what `storeMergedRows` returns in `rejected`, and then writes nothing), without writing anything: the segmented receive checks
 *  every segment of a bundle with it before it takes the first (spine/stampedImport.ts `receiveChangeBundle`). Reads only, inside a transaction (the checks use savepoints). */
export async function checkMergedRows(workspaceId: string, items: readonly BundleItem[]): Promise<RowsReport["rejected"]> {
  return (await planMergedRows(workspaceId, items)).rejected;
}

/**
 * The checks the database runs at COMMIT (DEFERRED constraint triggers: a note in its parent's space, an anchors unit that is its rows), run NOW, so that a
 * bundle they refuse is refused with a code and a plain reason like every other refusal, and nothing of it is written (the caller's transaction rolls back).
 * Before this, such a bundle failed at COMMIT with the database's own error (23514 and its raw text), and every later bundle carried the same stamps: two nodes
 * stalled for good (mergeSpaceParent.integration.test.ts, PR "fix/merge-space-follows-parent"). The refusal reuses the codes the receiving screen already words
 * (lib/serverSentences.ts): a unique key is `bundle_unique_clash`, any other check `bundle_malformed`.
 */
async function checkDeferredNow(): Promise<void> {
  await snapshotRows(`SET CONSTRAINTS ALL IMMEDIATE`).catch((e: unknown) => {
    const code = (e as { code?: string })?.code, constraint = (e as { constraint?: string })?.constraint;
    if (code === "23505") throw bundleRefused("bundle_unique_clash", `taking the bundle would give two rows one unique key${constraint ? ` (${constraint})` : ""}: nothing was taken`);
    if (code && (MALFORMED_CODES.has(code) || code === "23503" || code === "OD215")) {
      throw bundleRefused("bundle_malformed", `taking the bundle would leave rows that do not hold together${constraint ? ` (${constraint})` : ""}: nothing was taken`, 422);
    }
    throw e;
  });
}


/** The database errors that say a received value is not one the table can hold: check_violation, not_null_violation, invalid_text_representation, numeric_value_out_of_range,
 *  invalid_datetime_format, datetime_field_overflow (a date of the right form that is no day: 2026-02-30), datatype_mismatch, undefined_column, invalid_parameter_value,
 *  string_data_right_truncation, the unstorable characters (dbErrors.ts), program_limit_exceeded (a value too large for an index row). Review of PR #1940, round 1, point 3. */
const MALFORMED_CODES: ReadonlySet<string> = new Set(["23514", "23502", "22P02", "22003", "22007", "22008", "42804", "42703", "22023", "22001", ...UNSTORABLE_TEXT_SQLSTATES, "54000"]);

/** Each field's unit of a row as this node holds it: its own stamps and heads, or, for a field that has none, the value it was made with under the row's creation stamp
 *  (a field follows its row's creation until a write of its own: dbUnits.ts readUnit reads it the same way). A followed value carries no `parts` of its own, as
 *  readUnit's and the merge's (rows.ts fieldsOf): the creation's count is its `*` cell's, and the creation counts once (unit.ts `parts`). */
function fieldUnitsOf(src: RowSource, state: RowState | undefined): ReadonlyMap<string, Unit> | undefined {
  if (!state?.star) return undefined;
  const found = state.star.find((c) => !c.deleted);
  const created = found && (({ parts: _parts, ...cell }: Cell) => cell)(found);
  const out = new Map<string, Unit>();
  for (const f of Object.keys(src.fields)) {
    const own = state.own.get(f);
    if (own?.length) out.set(f, own);
    else if (created && state.creation.has(f)) out.set(f, [{ ...created, value: state.creation.get(f) ?? null }]);
  }
  return out;
}

/** Every row of a source with `expand` that this bundle bears on (its own rows, and the rows other sources name by `bearsOn`), handed to `expand` once with its units and
 *  its note's stored body. Rows that do not exist after the merge name nothing. What `expand` writes is a function of the stored state only (dbUnits.ts `expand`), so
 *  expanding a row the bundle stored nothing of writes what is already there (anchorsReplicated "A11: two heads … taken in different orders"). */
async function expandTouched(workspaceId: string, plans: readonly { src: RowSource; merged: Merged[] }[]): Promise<void> {
  const touched = new Map<string, Set<string>>();
  const add = (label: string, row: unknown) => { if (typeof row === "string" && isUuid(row)) (touched.get(label) ?? touched.set(label, new Set()).get(label)!).add(row); };
  for (const { src, merged } of plans) {
    if (src.expand) for (const { i } of merged) add(src.label, i.row);
    if (src.bearsOn) for (const { i, m } of merged) if (m.exists) add(src.bearsOn.on, src.bearsOn.field ? m.fields.get(src.bearsOn.field)?.[0]?.value : i.row);
  }
  for (const [label, set] of touched) {
    const src = sourceOf(label);
    if (!src.expand) continue;
    const rows = [...set].sort();
    const local = await loadLocal(workspaceId, src, rows);
    const withUnits = rows.filter((r) => local.get(r)?.exists);
    const bodies = new Map((await snapshotRows<{ id: string; markdown: string | null }>(
      `SELECT id::text, markdown FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, withUnits])).rows.map((r) => [r.id, r.markdown ?? ""] as const));
    await src.expand(workspaceId, withUnits.map((row) => ({ row, units: fieldUnitsOf(src, local.get(row)?.state), body: bodies.get(row) ?? null })));
  }
}

/**
 * The checks of the received rows (`RowSource.check`, every table), before anything is written: for each row, every value a unit may take (the winner, the row's text or
 * what the stamp of a row the sender does not hold kept, and every other head, each in its unit's place: review of PR #1853, round 7, point 2) is one its column can hold
 * (`columnProblems`) and keeps the table's own rules (`check.row`); a row this node does not hold must have carried values that give the texts the bundle says. Positions
 * are bounded by the length of the body they name when the bundle or this node has that body. A copy that says no value (unit.ts `valueless`) is no value: nothing is
 * checked, shown or written from it (round 8). The database's part is one statement per table and per part of at most CHECK_PART_BYTES (inParts), so a few for a large table.
 */
async function checkReceived(workspaceId: string, items: readonly BundleItem[], plans: readonly { src: RowSource; merged: Merged[] }[]): Promise<RowsReport["rejected"]> {
  const out: RowsReport["rejected"] = [];
  if (!plans.some((p) => p.merged.length)) return out;
  const lengths = new Map<string, number>();
  const known = (text: unknown) => { if (typeof text === "string") lengths.set(sha256Hex(text), text.length); };
  for (const item of items) {
    if (item.kind !== "row" || item.table !== NOTES) continue;
    known(item.texts.body);
    for (const s of item.stamps) if (s.label === NOTES && s.field === "body") for (const h of s.heads) known(h.value);
  }
  const notes = new Set<string>();
  for (const { src, merged } of plans) {
    if (src.check.bodiesOf === "row") for (const { i } of merged) if (isUuid(i.row)) notes.add(i.row);
  }
  if (notes.size) {
    for (const r of (await snapshotRows<{ markdown: string | null }>(`SELECT markdown FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, [...notes]])).rows) known(r.markdown ?? "");
  }
  const bodyLength = (h: string) => lengths.get(h);
  // each row item by its table and row key, once (a search of the whole bundle per new row was quadratic: review of PR #1940, round 1, point 1)
  const rowItems = new Map<string, Extract<BundleItem, { kind: "row" }>>();
  for (const x of items) if (x.kind === "row") for (const st of x.stamps) if (st.label === x.table) rowItems.set(`${x.table}\u0000${st.rowKey}`, x);
  for (const { src, merged } of plans) {
    const values: { row: string; name: string; value: string | null }[] = [];
    const carried: { row: string; values: Record<string, unknown>; wire: Record<string, string | null> }[] = [];
    for (const { i, l } of merged) {
      const texts: Record<string, string | null> = {};
      const heads: { name: string; value: string | null }[] = [];
      for (const [name, cells] of i.state.own) {
        const [win, ...rest] = cells;
        if (win && !win.deleted && !win.valueless) texts[name] = (win.value ?? null) as string | null;
        for (const c of rest) if (!c.deleted && !c.valueless) heads.push({ name, value: (c.value ?? null) as string | null });
      }
      if (i.values) for (const [name, v] of i.state.creation) if (!(name in texts)) texts[name] = v;
      let reason = src.check.row({ texts, values: i.values, bodyLength });
      for (const h of heads) if (!reason) reason = src.check.row({ texts: { [h.name]: h.value }, values: undefined, bodyLength });
      if (reason) { out.push({ row: i.row, reason: "malformed", table: src.label, unit: reason }); continue; }
      for (const [name, value] of Object.entries(texts)) values.push({ row: i.row, name, value });
      for (const h of heads) values.push({ row: i.row, ...h });
      if (i.values && !l.exists) {
        const rowItem = rowItems.get(`${src.table}\u0000${i.row}`);
        carried.push({ row: i.row, values: i.values, wire: rowItem?.texts ?? {} });
      }
    }
    const problem = await columnProblems(src, values);
    if (problem) { out.push({ row: problem.row, reason: "malformed", table: src.label, unit: problem.why }); continue; }
    const differs = await carriedValuesDiffer(src, carried);
    if (differs) out.push({ row: differs, reason: "malformed", table: src.label, unit: "the row's values are not the units the bundle says" });
  }
  return out;
}

/** A new row's carried values give the texts the bundle says, unit by unit (sync_logged_value over the row they make): the row that does not, or null. One statement per part (inParts). */
async function carriedValuesDiffer(src: RowSource, carried: readonly { row: string; values: Record<string, unknown>; wire: Record<string, string | null> }[]): Promise<string | null> {
  for (const part of inParts(carried, (c) => c.values)) {
    // in a savepoint: a value that fails its cast must not leave the bundle's transaction aborted (the next statement would fail with 25P02, a raw error: review of PR #1940, round 1, point 3)
    const said = await withSavepoint(() => snapshotRows<{ n: number; t: Record<string, string | null> }>(
      `SELECT e.n::int AS n, ${unitTextsSql(src, "r")} AS t FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS e(v, n), LATERAL jsonb_populate_record(NULL::${quote(src.table)}, e.v) r`,
      [part.json])).catch((e: unknown) => { if (MALFORMED_CODES.has((e as { code?: string })?.code ?? "")) return null; throw e; });
    // values the table cannot hold (a text that is not of its column's type): the first row is named, the whole bundle is refused either way
    if (!said) return part.items[0]!.row;
    const byN = new Map(said.rows.map((r) => [r.n, r.t] as const));
    for (const [k, c] of part.items.entries()) {
      const t = byN.get(k + 1);
      if (!t || Object.keys(src.fields).some((f) => Object.hasOwn(c.wire, f) && (t[f] ?? null) !== (c.wire[f] ?? null))) return c.row;
    }
  }
  return null;
}

/** How many bytes of JSON (UTF-8, as the statement sends it) one statement of the checks takes at most: a large honest bundle (an offline import of thousands of notes with
 *  their bodies) is checked in parts, so no statement comes near the statement timeout, jsonb's size limit or a PGlite's memory (review of PR #1940, round 1, point 1).
 *  One item larger than this is a part of its own. */
const CHECK_PART_BYTES = 4_000_000;
/** `xs` in consecutive parts of at most CHECK_PART_BYTES of UTF-8 JSON each (by `json(x)`), each with the JSON array of its items: the order is kept, so a part's ordinal
 *  names its item. Made one at a time, as the caller asks for the next, so only one part's JSON is held beside the bundle (review of PR #1940, round 2: the count was in
 *  UTF-16 units, 4 M of them up to 12 MB of Chinese, and every part was built before the first was sent). */
function* inParts<T>(xs: readonly T[], json: (x: T) => unknown): Generator<{ items: T[]; json: string }> {
  let items: T[] = [], texts: string[] = [], bytes = 0;
  for (const x of xs) {
    const t = JSON.stringify(json(x));
    const size = Buffer.byteLength(t, "utf8");
    if (items.length && bytes + size > CHECK_PART_BYTES) { yield { items, json: `[${texts.join(",")}]` }; items = []; texts = []; bytes = 0; }
    items.push(x); texts.push(t); bytes += size + 1;
  }
  if (items.length) yield { items, json: `[${texts.join(",")}]` };
}

type ColumnRules = { notNull: ReadonlySet<string>; jsonb: ReadonlySet<string>; checks: readonly { columns: readonly string[]; expr: string }[] };
const columnRulesCache = new Map<string, ColumnRules>();
/** What the database itself requires of the columns of `table`: which are NOT NULL, which are jsonb, and each CHECK constraint with the columns it reads. */
async function columnRulesOf(table: string): Promise<ColumnRules> {
  const hit = columnRulesCache.get(table);
  if (hit) return hit;
  const cols = (await snapshotRows<{ name: string; not_null: boolean; jsonb: boolean }>(
    `SELECT attname::text AS name, attnotnull AS not_null, atttypid = 'jsonb'::regtype AS jsonb FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped`, [quote(table)])).rows;
  const checks = (await snapshotRows<{ columns: string[]; def: string }>(
    `SELECT array(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)) AS columns, pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c WHERE c.conrelid = $1::regclass AND c.contype = 'c' ORDER BY c.conname`, [quote(table)])).rows;
  const rules: ColumnRules = {
    notNull: new Set(cols.filter((c) => c.not_null).map((c) => c.name)), jsonb: new Set(cols.filter((c) => c.jsonb).map((c) => c.name)),
    checks: checks.map((c) => ({ columns: c.columns, expr: c.def.replace(/^CHECK /, "").replace(/ NOT VALID$/, "") })),
  };
  columnRulesCache.set(table, rules);
  return rules;
}

/**
 * Whether each value is one its unit's column can hold, as THIS database says (so the rule cannot drift from the schema): of the column's type, not NULL where the column
 * is NOT NULL, and true (or unknown) for each CHECK of the table that reads only that unit's columns (a CHECK over other columns too, such as a reference's one holder, is
 * the row's, which the write itself meets). A `deleted` unit is the text 'true' or 'false' (its column is the time, set by the merge); a composite's text is the JSON object
 * of its columns, no other key; a JSON key's value is JSON, an element of a set the JSON string of the element. One statement per part (inParts).
 * The values a winner of an existing row brings were checked by the database at its write; a head's never were, until it won.
 */
async function columnProblems(src: RowSource, values: readonly { row: string; name: string; value: string | null }[]): Promise<{ row: string; why: string } | null> {
  if (!values.length) return null;
  const rules = await columnRulesOf(src.table);
  const records: { row: string; record: Record<string, unknown>; columns: string[] }[] = [];
  for (const { row, name, value } of values) {
    const json = jsonSourcesOf(src).find((j) => name.startsWith(`${j.label}:`));
    if (json) {
      if (value === null) continue; // a key that is not there
      let v: unknown;
      try { v = JSON.parse(value); } catch { return { row, why: `a key of ${json.label} whose value is not JSON` }; }
      if (json.shape === "set" && v !== name.slice(json.label.length + 1 + json.prefix.length)) return { row, why: `an element of ${json.label} that is not the element it names` };
      continue;
    }
    const column = src.fields[name];
    if (!column) continue;
    if (name === "deleted") {
      if (value !== "true" && value !== "false") return { row, why: `a ${src.label} deleted state that is neither true nor false` };
      continue;
    }
    const columns = column.split("+");
    let record: Record<string, unknown>;
    if (columns.length > 1) {
      if (value === null) return { row, why: `a ${src.label} ${name} that is not an object of its columns` };
      let o: unknown;
      try { o = JSON.parse(value); } catch { return { row, why: `a ${src.label} ${name} that is not JSON` }; }
      if (typeof o !== "object" || o === null || Array.isArray(o) || Object.keys(o).some((k) => !columns.includes(k))) return { row, why: `a ${src.label} ${name} that is not an object of its columns` };
      record = o as Record<string, unknown>;
    } else if (value === null) record = { [column]: null };
    else if (rules.jsonb.has(column)) {
      try { record = { [column]: JSON.parse(value) as unknown }; } catch { return { row, why: `a ${src.label} ${name} that is not JSON` }; }
    } else record = { [column]: value };
    for (const c of columns) if (rules.notNull.has(c) && (record[c] === null || record[c] === undefined)) return { row, why: `a ${src.label} ${name} that is empty where its column is never empty` };
    records.push({ row, record, columns });
  }
  if (!records.length) return null;
  // each CHECK whose columns are all among the record's: evaluated over the record, the alias the table's own name so that the constraint's bare columns name its fields
  const alias = quote(src.table);
  // (the item's own names are ones no table has, so a CHECK's bare column always names the record's field)
  const columnsOf = (c: { columns: readonly string[] }) => `ARRAY[${c.columns.map((x) => `'${x.replaceAll("'", "''")}'`).join(", ")}]::text[]`;
  const tests = rules.checks.map((c) => `(NOT ($2::jsonb -> (onden_item.onden_n::int - 1)) ?& ${columnsOf(c)} OR (${c.expr}) IS NOT FALSE)`);
  for (const part of inParts(records, (r) => r.record)) {
    const failed = await withSavepoint(() => snapshotRows<{ n: number }>(
      `SELECT onden_item.onden_n::int AS n FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS onden_item(onden_v, onden_n), LATERAL jsonb_populate_record(NULL::${alias}, onden_item.onden_v) AS ${alias}
        WHERE NOT (${tests.length ? tests.join(" AND ") : "true"}) ORDER BY onden_item.onden_n LIMIT 1`,
      [part.json, JSON.stringify(part.items.map((r) => r.columns))])).catch((e: unknown) => {
      if (MALFORMED_CODES.has((e as { code?: string })?.code ?? "")) return "cast" as const;
      throw e;
    });
    if (failed === "cast") return { row: part.items[0]!.row, why: `a value of ${src.label} that is not of its column's type` };
    const n = failed.rows[0]?.n;
    if (n !== undefined) return { row: part.items[n - 1]!.row, why: `a value of ${src.label} that a check of the table refuses` };
  }
  return null;
}

/**
 * The rule of the tables whose rows go with their note (`RowSource.goesWithNote`; migration 215 section 2c is the same rule on the node that writes): after the bundle's
 * notes are in (UNIT_SOURCES writes content_nodes first), a row that exists after the merge and whose note, as the merge decided it, is not on this node went with that
 * note. The note's cell has no value (the sender holds only the row's stamps: it went with a note there) or names a note this node does not hold (deleted for good here, or
 * there and its tombstone is in this bundle: a bundle carries every write above this node's `have`, so a note the sender holds that this node lacks comes with it; one it
 * lacks is one it deleted). Never written as a NULL note (the column is NOT NULL). The row is removed here; its stamps stay if it had been moved into that note (its `note`
 * has a stamp of its own: the record that it went, for a node that still holds it where it was) and go otherwise (every node that held it held it in that note).
 * Returns those rows (`changed`: the merge changes what this node holds of it); storeTable removes them and writes what is kept, and leaves them alone otherwise.
 */
async function rowsThatGo(workspaceId: string, src: RowSource, merged: readonly Merged[]): Promise<{ x: Merged; changed: boolean; moved: boolean }[]> {
  if (!src.goesWithNote || !src.rows) return [];
  const noteOf = (x: Merged): string | null => (src.fields.note ? (x.m.fields.get("note")?.[0]?.value as string | null | undefined) ?? null : x.i.row);
  const live = merged.filter((x) => x.m.exists);
  const named = [...new Set(live.map(noteOf).filter((n): n is string => n !== null && isUuid(n)))];
  const held = new Set((await snapshotRows<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, named])).rows.map((r) => r.id));
  return live.filter((x) => { const note = noteOf(x); return note === null || !held.has(note); }).map((x) => {
    const { i, l, m } = x;
    // a row this node already holds only as its stamps, and the merge changes none of them: nothing to write (a bundle sent again changes nothing, round 9, point 5 d)
    const changed = l.exists || !l.state || m.starChanged || ![...new Set([...m.fields.keys(), ...m.before.keys()])].every((f) => canonical(m.fields.get(f) ?? null) === canonical(m.before.get(f) ?? null));
    return { x, changed, moved: !!src.fields.note && (i.state.own.has("note") || !!l.state?.own.has("note")) };
  });
}

/**
 * The merges of `src` with each row's `exists` as the table holds it now: the ONE place a merge decides that a row it read is no longer here. Every merge is worked out
 * before anything is written, and rows go after that: a row a foreign key removes when an earlier table of the same bundle is written (a note deleted for good takes
 * what hangs on it, through rows that hang on rows). Such a row is merged as one this node does not hold: its fields follow its `*` (the delete trigger already took their stamps
 * when the cascade ran, sync_stamp_trigger), instead of being written back from the state read before it went. It sees such a row only because the table it hangs on
 * is written first (storeMergedRows: the order of UNIT_SOURCES, checked by stampedRowsOnRemadeNote.integration "every table that hangs on a note is written after…").
 */
async function withRowsGoneSincePlanned(workspaceId: string, src: RowSource, merged: readonly Merged[]): Promise<Merged[]> {
  const held = merged.filter((x) => x.l.exists).map((x) => x.i.row);
  if (!held.length || !src.rows) return [...merged];
  const match = rowMatchOf(src, held);
  const params: unknown[] = [workspaceId];
  const present = new Set((await snapshotRows<{ id: string }>(`SELECT ${match.idSql("t")} AS id FROM ${quote(src.table)} t WHERE ${match.match("t", params)} AND ${match.workspace("t", "$1")}`, params)).rows.map((r) => r.id));
  return merged.map((x) => (x.l.exists && !present.has(x.i.row) ? { ...x, l: { ...x.l, exists: false } } : x));
}

/** A failure of the database that says a row names a row this node does not hold (a foreign key). */
const isMissingReference = (e: unknown): boolean => (e as { code?: string })?.code === "23503";

async function storeTable(workspaceId: string, src: RowSource, given: readonly Merged[], tree: TreeWork, sender?: string): Promise<RowsReport> {
  const report = emptyReport();
  const notes = src.label === NOTES;
  const address = (row: string, name: string) => addressOfUnit(src, row, name);
  const match = (row: string) => rowMatchOf(src, [row]);
  // whether a row is here (removed by a cascade of an earlier table of this bundle) is read once
  const merged = await withRowsGoneSincePlanned(workspaceId, src, given);
  const goneSincePlanned = new Set(merged.filter((x, k) => !x.l.exists && given[k]!.l.exists).map((x) => x.i.row));
  const isJson = (name: string) => address("x", name).table !== src.label;
  const lines: StructureLine[] = [];
  /** The units of a row's own table other than its `*` (not the keys of its JSON columns: other labels), gone: what a row that is not on this node keeps of its
   *  fields (nothing; they follow `*`). The delete trigger does the same on the node that removes the row (sync_stamp_trigger, migration 205). */
  const dropFieldUnits = async (row: string): Promise<void> => {
    // (and not its `*dismissed`: what a person set aside of its rescue is the row's, as its `*` is)
    for (const t of ["sync_stamps", "sync_stamp_heads"]) await snapshotRows(`DELETE FROM ${t} WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field NOT IN ('*', '*dismissed')`, [workspaceId, src.label, row]);
  };
  /** The notes whose parent column names `row` (it keeps the id when `row` goes: migration 265): their space is derived again when `row` goes or comes. */
  const notesUnder = async (row: string): Promise<string[]> =>
    (await snapshotRows<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND parent_id = $2::uuid`, [workspaceId, row])).rows.map((r) => r.id);
  /** A note that goes leaves the group of its name: another note that wanted the name may have it now. */
  const leavesItsName = async (row: string): Promise<void> => {
    for (const r of (await snapshotRows<{ w: string | null }>(`SELECT written_slug AS w FROM content_nodes WHERE workspace_id = $1 AND id = $2::uuid`, [workspaceId, row])).rows) if (r.w !== null) tree.names.add(r.w);
  };
  const ownKept = new Map<string, Record<string, unknown>>();
  // A row of its own held here that the bundle brings in a later generation (deleted for good elsewhere and made again under its id, both in what this node had not
  // taken): its row here is of a dead generation. It goes first, and what hangs on it with it (the database's cascade, as on the node that deleted it), and it is made
  // again below from the values the bundle carries, as a row this node does not hold. Nothing of the earlier generation stays on it (README 「刪除之後再建立」).
  for (let k = 0; k < merged.length; k++) {
    const { i, l, m } = merged[k]!;
    if (src.hangsOn || !src.rows || !l.exists || !m.exists || !i.values || !l.state?.star) continue;
    if (generationOf(lifeOfRow(l.state.star)) === generationOf(lifeOfRow(m.star))) continue;
    if (notes) await leavesItsName(i.row);
    // the notes under it are their own rows, not of its generation: their written parent keeps its id, and they show none once the generation they named has
    // ended (the owner's rule of 2026-12-09, issue #2547; content_nodes_show_parents, after every table is in), as on the node that made it again. Their space
    // is derived again with it.
    if (notes) appendAll(tree.seeds, await notesUnder(i.row));
    // this node's own columns of the row (`ownColumns`: never carried, a sign-in link) stay, as for a creation that wins over the row; a note's slug is settled anyway
    const kept = (src.ownColumns ?? []).filter((c) => !(notes && (c === "slug" || c === "reserved_key")));
    if (kept.length) {
      const ps: unknown[] = [workspaceId];
      const was = (await snapshotRows<{ v: Record<string, unknown> }>(`SELECT to_jsonb(t) AS v FROM ${quote(src.table)} t WHERE ${match(i.row).match("t", ps)} AND ${match(i.row).workspace("t", "$1")}`, ps)).rows[0]?.v;
      if (was) ownKept.set(i.row, Object.fromEntries(kept.map((c) => [c, was[c] ?? null])));
    }
    const params: unknown[] = [workspaceId];
    await snapshotRows(`DELETE FROM ${quote(src.table)} t WHERE ${match(i.row).match("t", params)} AND ${match(i.row).workspace("t", "$1")}`, params);
    await dropFieldUnits(i.row);
    merged[k] = { i, l: { ...l, exists: false }, m };
  }
  // Removals first: a note that goes frees its slug for a note that comes (see below), and the notes under a parent that goes keep its id in their written
  // parent (migration 265) and show none (migration 297: the generation they named ended)
  for (const { i, l, m } of merged) {
    if (m.exists || !l.exists || !src.rows) continue;
    const win = m.star[0]!;
    // the row is gone for good: its units go with it (the delete trigger does the same; the keys of its JSON columns stay as stamps, below), and the log says what became of a note
    const gone = textOf(m.before.get("deleted")) ?? "false";
    await dropFieldUnits(i.row);
    const params: unknown[] = [workspaceId];
    // a note that goes leaves the group of its name (another note that wanted it may have it now), and the notes under it are read at the top here (their parent
    // is not here): their space is derived again
    if (notes) await leavesItsName(i.row);
    if (notes) appendAll(tree.seeds, await notesUnder(i.row));
    // and so do the notes a cut of a loop put back under it (their parent after the cut is something else now: review of PR #1907, round 2, point 3)
    if (notes) appendAll(tree.seeds, await cutBackUnder(workspaceId, [i.row]));
    await snapshotRows(`DELETE FROM ${quote(src.table)} t WHERE ${match(i.row).match("t", params)} AND ${match(i.row).workspace("t", "$1")}`, params);
    if (notes) { lines.push({ row: i.row, field: "deleted", from: gone, to: null, stamp: win.stamp }); report.structureLines++; }
    report.removed++;
  }
  // A slug is unique among the LIVE notes of a space, and a bundle can move one slug from a note to another (a name changed, a note trashed or moved to another space, a new note given the name
  // it left). So the notes whose name, claim to it (spine/noteSlugs.ts), trash state or space is to change, and the notes that are made, hold a name no note has (~ and the id) while the bundle is
  // written, and take their slug last, when every other change is in (settleReceivedSlugs); the names they wanted before are settled again too.
  const slugRows = notes ? merged.filter((x) => {
    const c = carriedFrom(src, x);
    return (x.m.exists && !x.l.exists) || c.overwrite || (x.m.exists && x.m.events.some((e) => CLAIM_FIELDS.includes(e.field) && e.result.write));
  }) : [];
  const originalSlug = new Map((await snapshotRows<{ id: string; w: string | null }>(
    `SELECT id::text, written_slug AS w FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, slugRows.filter((x) => x.l.exists).map((x) => x.i.row)])).rows.map((r) => [r.id, r.w] as const));
  for (const w of originalSlug.values()) if (w !== null) tree.names.add(w);
  if (originalSlug.size) await snapshotRows(`UPDATE content_nodes SET slug = '~' || id::text WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, [...originalSlug.keys()]]);
  // A reserved role is unique among the LIVE notes too, and a note in the trash keeps the role it claimed: a trashed note this bundle may bring back shows none while
  // the bundle is written, and the notes it makes start with none (below); every note's role is settled last (settleReservedRoles)
  const trashedHere = notes ? merged.filter((x) => x.l.exists).map((x) => x.i.row) : [];
  if (trashedHere.length) await snapshotRows(`UPDATE content_nodes SET reserved_key = NULL WHERE workspace_id = $1 AND id = ANY($2::uuid[]) AND reserved_key IS NOT NULL AND deleted_at IS NOT NULL`, [workspaceId, trashedHere]);
  const madeHere = new Set<string>();
  const hangingCandidates: HangingRow[] = [];
  // the rows that went with their note (rowsThatGo): removed here, their stamps written back onto nothing
  const going = await rowsThatGo(workspaceId, src, merged);
  const went = new Set(going.map(({ x }) => x.i.row));
  for (const { x: { i, l, m }, changed, moved } of going) {
    if (!changed) continue;
    if (l.exists) {
      const params: unknown[] = [workspaceId];
      await snapshotRows(`DELETE FROM ${quote(src.table)} t WHERE ${match(i.row).match("t", params)} AND ${match(i.row).workspace("t", "$1")}`, params);
      report.removed++;
    }
    // what this node held of the row goes first (its stamps and heads, every label): the units the merge decided are written onto nothing (review of PR #1853, round 7,
    // point 1: written as `fresh` onto heads this node already held, a head was inserted twice and the bundle refused for ever)
    for (const t of ["sync_stamps", "sync_stamp_heads"]) await snapshotRows(`DELETE FROM ${t} WHERE workspace_id = $1 AND table_name = ANY($2::text[]) AND row_key = $3`, [workspaceId, labelsOf(src), i.row]);
    if (moved) {
      // the record that it went: every unit as the merge decided it, each write WITH the value it wrote (`kept`: there is no row to hold the winners; review of PR #1853,
      // round 8: stored without them, a write said a value on one node and nothing, or a NULL, on another). storeUnit's own rules otherwise: a field that follows its
      // creation keeps no stamp row.
      const creation = new Set(m.star.map((h) => stampKey(h.stamp)));
      await storeUnit(workspaceId, address(i.row, STAR), m.star, undefined, false, true); report.stored++;
      for (const [f, unit] of m.fields) { await storeUnit(workspaceId, address(i.row, f), unit, creation, false, true); report.stored++; }
    }
  }
  for (const { i, l, m } of merged) {
    if (went.has(i.row)) continue;
    if (m.exists && !l.exists && src.rows) {
      // the sender does not hold the row either (it hangs on a note deleted for good there): only its stamps travelled, and only they are kept
      if (!i.values) continue;
      const values = notes ? { ...i.values, slug: `~${i.row}`, reserved_key: null } : i.values;
      // a row that names a row this node does not hold (its note was deleted for good here) is not made: the database refuses it. Its stamps stay, and the view of 4.9 names it.
      const outcome = await makeCarriedRow(workspaceId, src, i.row, values, (m.creation ?? m.star[0]!).stamp, report, async (row) => {
        // the row of this node that lost its natural key to the carried one (made later): removed, as every removal of a merge, here
        const params: unknown[] = [workspaceId];
        await snapshotRows(`DELETE FROM ${quote(src.table)} t WHERE ${match(row).match("t", params)} AND ${match(row).workspace("t", "$1")}`, params);
      });
      if (outcome === "made") {
        madeHere.add(i.row); report.created++;
        // the notes that name it as their parent are under it now (their column kept the id; migration 265): their space is derived again
        if (notes) appendAll(tree.seeds, await notesUnder(i.row));
        const own = ownKept.get(i.row);
        if (own) {
          const ps: unknown[] = [JSON.stringify(own), workspaceId];
          await snapshotRows(`UPDATE ${quote(src.table)} t SET ${Object.keys(own).map((c) => `${quote(c)} = r.${quote(c)}`).join(", ")}
            FROM jsonb_populate_record(NULL::${quote(src.table)}, $1::jsonb) r WHERE ${match(i.row).match("t", ps)} AND ${match(i.row).workspace("t", "$2")}`, ps);
        }
      }
      else if (outcome === "missing-ref") appendAll(hangingCandidates, await notesNamed(src, i.values).then((on) => on.map((n) => ({ table: src.label, row: i.row, on: n, created: (m.creation ?? m.star[0]!).stamp }))));
    }
  }
  // A bundle that made many rows of a table leaves the planner's statistics describing the table as it was (no autovacuum runs inside a transaction, and PGlite has none):
  // the writes that follow, which look one row up by its key, were planned on the workspace's index and read every row of the workspace (quadratic in the rows read,
  // stampedBundleScale.integration.test.ts counts them). So the table is analyzed once here, inside the transaction. This node's own bookkeeping: it writes no row.
  // SKIP_LOCKED: the lock is held until the transaction ends, and a table another transaction is analyzing is about to have new statistics (db.ts large writes).
  if (report.created >= ANALYZE_AFTER_ROWS) await snapshotRows(`ANALYZE (SKIP_LOCKED) ${quote(src.table)}`);
  for (const { i, l, m, hangingOn, onDeadNote: rescued } of merged) {
    if (went.has(i.row)) continue;
    // a row whose every write its notes' delete held (`*` empty), and a row that went with a note this bundle removes (keepWhatHangsOn): what this node held of it
    // goes, every label; the second is then written from nothing below (what of it is the note's rescue)
    if (!m.star.length || hangingOn !== undefined) {
      for (const t of ["sync_stamps", "sync_stamp_heads"]) await snapshotRows(`DELETE FROM ${t} WHERE workspace_id = $1 AND table_name = ANY($2::text[]) AND row_key = $3`, [workspaceId, labelsOf(src), i.row]);
      if (!m.star.length) continue;
      report.hanging.push({ table: src.label, row: i.row, on: hangingOn! });
    }
    const win = m.star[0]!;
    const creation = new Set(m.star.map((h) => stampKey(h.stamp)));
    // the set-asides of its rescue (store.ts DISMISSED), stored as `*` is: a stamp row and heads, no value (a row written from nothing above holds none)
    if (m.dismissed.length && !sameCells(m.dismissed, hangingOn !== undefined ? [] : (l.state?.own.get(DISMISSED) ?? []))) {
      await storeUnit(workspaceId, address(i.row, DISMISSED), m.dismissed); report.stored++;
    }
    const here = l.exists || madeHere.has(i.row) || !src.rows;
    // what the merge says changed is said of a row that is here (round 9, point 5 b: not of a row that went with its note, nor of one this node does not make)
    if (here) for (const e of m.events) report.events.push({ address: address(i.row, e.field), result: { ...e.result, deferred: [] } });
    // a row this node does not hold keeps its writes' values (migration 273): a row of its own (its rescue and the writes that wait for their generation's
    // creation, permanent-delete redesign §2.1), a row that goes with its note, and a row that hangs on a note deleted for good or made again (what that
    // note's delete had not held: the note's rescue, §2.4; what it held is ended by the merge, rows.ts nowOf). A row that hangs on a LIVE note and is not here
    // (it names something else this node does not hold) keeps only its `*`, its fields following it, as before: README 「沒有那一列的欄位跟著 `*`」.
    // The keys of its JSON columns are units of their own and stay.
    const keeps = !here && (!src.hangsOn || !!src.goesWithNote || !!rescued);
    const followsStar = (f: string) => !here && !keeps && !isJson(f);
    const shape = (u: Unit | undefined): Unit | undefined => (u && !here && !keeps ? withoutValues(u) : u);
    // a row the cascade of an earlier table of this bundle took (its note went): what it held was read while it was here; written again whole, values on its stamps
    const tookByCascade = goneSincePlanned.has(i.row);
    const fresh = madeHere.has(i.row) && !l.state; // made here from the carried values, nothing of it held before: only stamps to write (storeUnit)
    if (m.exists) {
      // a unit that counts as an edit was written to a row that was here: only then can `updated_at` change (a row made here carries the sender's `updated_at`, which is
      // the same function of the same stamps). It counts when it brings a write this node did not hold that is no housekeeping (`meta.quiet`, migrations 206 and 232)
      let counted = false;
      const touches = Object.hasOwn(UPDATED_AT_OF_STAMPS, src.table);
      const counts = (f: string, after: Unit, prior: Unit | undefined) =>
        touches && l.exists && (!isJson(f) || f.startsWith(`${UPDATED_AT_OF_STAMPS[src.table]}:`)) && !NOT_AN_EDIT_FIELDS.includes(f)
        && after.some((c) => (c.meta as { quiet?: boolean } | undefined)?.quiet !== true && c.stamp.origin !== GENESIS_STAMP_ORIGIN
          && !(prior ?? []).some((p) => stampKey(p.stamp) === stampKey(c.stamp)));
      if (!l.state || m.starChanged || tookByCascade) { await storeUnit(workspaceId, address(i.row, STAR), m.star, undefined, fresh); report.stored++; }
      // what this node stored of a row it does not hold and keeps no value of (a field unit written by an older version of this rule) goes
      if (l.state && [...l.state.own.keys()].some(followsStar)) await dropFieldUnits(i.row);
      // the same row made twice (two nodes made the same id, or this node still holds a row that another deleted and made again): the creation that wins is the row, on every node
      const from = carriedFrom(src, { i, l, m });
      if (from.overwrite) await overwriteCarriedColumns(src.table, workspaceId, match(i.row), i.values!, [...replicatedColumnsOf(src), ...(src.ownColumns ?? [])]);
      // a row of its own keeps, beside the heads of the generation it is in, the writes of other generations nothing ended: an earlier one's rescue (rows.ts
      // `earlier`) and a later one's writes that wait for its creation (`pending`), values and all, on every node alike
      const shownGen = generationOf(lifeOfRow(m.star));
      // (a key of a JSON column keeps only the shown generation's: its value is read from the row's column, which is that generation's)
      // (a row that hangs on notes: the generations are its notes', so what it holds besides is every held cell the field does not show)
      const besides = (f: string): Cell[] => (isJson(f) ? [] : [...(m.earlier.get(f) ?? []), ...(m.pending.get(f) ?? [])]);
      const shownKeys = (f: string) => new Set((m.fields.get(f) ?? []).map((c) => stampKey(c.stamp)));
      const heldBesides = (f: string): Cell[] => (isJson(f) ? [] : (l.state?.own.get(f) ?? []).filter((c) => (src.hangsOn ? !shownKeys(f).has(stampKey(c.stamp)) : cellGeneration(c) !== shownGen)));
      for (const f of new Set([...m.fields.keys(), ...m.before.keys(), ...m.earlier.keys(), ...m.pending.keys()])) {
        if (followsStar(f)) continue;
        const after = m.fields.get(f), prior = m.before.get(f), other = besides(f);
        const a = address(i.row, f);
        if (!after && !other.length) { // no cell is left for it (cannot happen while a creation gives every field a value): nothing of its own is kept
          await snapshotRows(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, [workspaceId, a.table, i.row, a.field]);
          await snapshotRows(`DELETE FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, [workspaceId, a.table, i.row, a.field]);
          continue;
        }
        if ((here && !l.exists) || tookByCascade || m.starChanged || !prior || canonical(shape(after) ?? null) !== canonical(prior) || !sameCells(other, heldBesides(f))) {
          // the shown generation's heads first: storeUnit writes the column from the first (and orders by the row's life again, for a caller that does not)
          // (a field with no head of the shown generation, only others': no column is written from them, their values stay on their stamps)
          await storeUnit(workspaceId, a, [...(shape(after) ?? []), ...(shape(other) ?? [])], creation, fresh, keeps || !after); report.stored++;
          if (notes && f === "body") report.bodiesStored.push(i.row);
          if (after && counts(f, after, prior)) counted = true;
        }
      }
      // What the write path derives from a unit travels with the unit that won: the time a note was deleted; `updated_at` of a note that is only touched is a function of the stamps (sync_touch_updated_at); a creation that wins brings its own
      if (l.exists && i.values) await followCarriedColumns(src.table, workspaceId, match(i.row), i.values, from.copy, []);
      if (counted) await snapshotRows(`SELECT sync_touch_row_updated_at($1::uuid, $2, $3)`, [workspaceId, src.table, i.row]); // updated_at is a function of the stamps now written
      if (src.table === "node_attributes" && here) {
        const source = receivedSource({ key: i.row.slice(i.row.indexOf("/") + 1), sender, value: m.fields.get("value"), star: m.star,
          shownBefore: l.exists ? (l.state?.own.get("value")?.[0]?.value ?? l.state?.creation.get("value")) as string | null | undefined : undefined,
          heldHere: [...(l.state?.own.get("value") ?? []), ...(l.state?.star ?? [])], sentCells: [...(i.state.own.get("value") ?? []), ...(i.state.star ?? [])],
          sent: i.values && { value: i.values.value, source: i.values.source } });
        if (source) await followCarriedColumns(src.table, workspaceId, match(i.row), { source }, ["source"], []); // `source` follows the received write
      }
      // a note made again: what its earlier generations left that their delete had not held is its rescue list (the core's `rescue`), reported as for a note gone for
      // good, and stored above with the shown generation's heads (rows.ts `earlier`)
      if (notes && m.earlier.size) {
        const writes = rescueOfRow(src.label, i.row, m.star, withDismissed(m.earlier, m.dismissed));
        if (writes.length) report.rescued.push({ row: i.row, writes });
      }
      if (notes && here) {
        for (const f of STRUCTURE_FIELDS) {
          const before = l.exists ? textOf(m.before.get(f)) : null, now = textOf(m.fields.get(f));
          if (!l.exists || before !== now) { lines.push({ row: i.row, field: f, from: before, to: now, stamp: (m.fields.get(f)?.[0] ?? win).stamp }); report.structureLines++; }
        }
      }
    } else {
      if (!l.state || m.starChanged || tookByCascade) { await storeUnit(workspaceId, address(i.row, STAR), m.star); report.stored++; }
      // its writes of the generation it was in (rows.ts `leftOver`) and of earlier ones (`earlier`), each field's cells together
      const own = new Map<string, Unit>(m.leftOver.map((x) => [x.field, x.cells] as const));
      for (const [f, cells] of m.earlier) own.set(f, [...(own.get(f) ?? []), ...cells]);
      if (m.dismissed.length) own.set(DISMISSED, m.dismissed);
      // a row of its own deleted for good keeps every write nothing ended, of every generation, values and all: the model's `norm` (dbRescue.ts unendedOfRow). The
      // removals above dropped its field units with the row; the values were read before (loadLocal: the row's columns), so they are written back here, onto
      // nothing, together with what the bundle brought. A write the delete held, or one a person set aside, goes (the local clean-up, §2.8).
      // A row that hangs on notes the same, one rule (issue #2548): its units are fields of its note (store.ts isChildField), each write judged alone. What its
      // notes' delete held the merge ended (rows.ts nowOf); what its own removal held (that tombstone's `seen` names each unit, migration 275) goes here. A write
      // made beside its removal, not seen by it, stays, values and all: the note's rescue once the note is deleted for good, on every node alike.
      const unended = unendedOfRow(src.label, i.row, m.star, own);
      for (const f of new Set([...unended.keys(), ...(l.state?.own.keys() ?? [])])) {
        if (f === DISMISSED) continue; // stored above
        const unit = unended.get(f), prior = l.state?.own.get(f), a = address(i.row, f);
        // a key of a JSON column keeps its stamps without values (its row's values are on its stamp rows only, and a key's stamp row keeps none: storeUnit),
        // and none of its genesis cells (keptKeyCells)
        const stored = unit && isJson(f) ? keptKeyCells(unit) : unit;
        if (!stored) {
          // (a row removed by this bundle had its field units dropped with it above)
          if (prior && !l.exists) for (const t of ["sync_stamps", "sync_stamp_heads"]) await snapshotRows(`DELETE FROM ${t} WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, [workspaceId, a.table, i.row, a.field]);
          continue;
        }
        if (l.exists || tookByCascade || !prior || !sameCells(prior, stored)) { await storeUnit(workspaceId, a, stored, creation, false, true); report.stored++; }
      }
      // the writes its delete had not held (the core's `rescue`, dbRescue.ts), of the generation it was in and of earlier ones (rows.ts `earlier`): a note's only,
      // the one table whose rescue list a person sees
      if (notes) {
        const writes = rescueOfRow(src.label, i.row, m.star, own);
        if (writes.length) report.rescued.push({ row: i.row, writes });
      }
    }
  }
  await writeStructureLines(workspaceId, lines);
  if (notes) {
    // the 4.9 view (orphansOf) reads the tree after the cut, so it runs after every table is in, with the tree the spaces were derived on (storeMergedRows)
    report.notices = tagsMadeTwiceOf(merged);
    // the slugs are given after the notes' spaces are derived (storeMergedRows): a slug is unique among the live notes of a space. Each wants its unit's name (a restore
    // and a move made where they were written chose theirs there, and the write carries it)
    for (const x of slugRows) tree.slugs.add(x.i.row);
    for (const x of merged) if (x.m.exists && !went.has(x.i.row) && (x.l.exists || madeHere.has(x.i.row))) tree.seeds.push(x.i.row);
    for (const id of madeHere) tree.made.add(id);
  } else if (hangingCandidates.length) {
    const views = rowsOnDeletedNotes(hangingCandidates, await deletionsOf(workspaceId, [...new Set(hangingCandidates.map((h) => h.on))]));
    report.hanging = views.hanging; report.notices = views.notices;
  }
  return report;
}

/**
 * A row of the bundle this node does not hold, made from the values the bundle carried. `made`: it is in the table. `missing-ref`: it names a row this node does not hold
 * (a foreign key; the view of 4.9 names it). `duplicate`: another row of this node has one of its natural keys (`RowSource.naturalKeys`) and was made first (creation stamp,
 * then row key, the same on every node): the incoming row is not made. When the incoming row was made first, the row this node holds goes (its stamps stay, like every row
 * that is not held; what hangs on it goes with it, as the database's own cascade does) and the incoming one is made. Both cases are in `duplicateRows`; for a function
 * reference also in `duplicateRefs`, whose config is merged key by key as a view (rules/functionRefs.ts). A clash on a unique key the source does not declare refuses the
 * bundle (`bundle_unique_clash`): nothing is left out quietly.
 */
async function makeCarriedRow(workspaceId: string, src: RowSource, row: string, carried: Record<string, unknown>, created: Stamp, report: RowsReport, removeLater: (row: string) => Promise<void>): Promise<"made" | "missing-ref" | "duplicate"> {
  // a column that names another row keeps the id as carried, whether or not that row is here (migration 265; XS5)
  const values = carried;
  const attempt = () => withSavepoint(async () => insertCarriedRow(src.table, workspaceId, values)).catch((e) => { if (isMissingReference(e)) return -1; throw e; });
  for (let round = 0; round <= (src.naturalKeys?.length ?? 0); round++) {
    const made = await attempt();
    if (made < 0) return "missing-ref";
    if (made === 1) return "made";
    const clash = await rowWithSameKey(workspaceId, src, values);
    if (!clash) throw bundleRefused("bundle_unique_clash", `a row of ${src.label} clashes with a row this node holds on a unique key that is not declared (dbUnits.ts naturalKeys)`);
    const order = compareStamps(created, clash.created) || (row < clash.row ? -1 : 1);
    const keep = order < 0 ? row : clash.row, lose = order < 0 ? clash.row : row;
    report.duplicateRows.push({ table: src.label, key: clash.key, kept: keep, lost: lose });
    if (src.label === "function_refs") {
      report.duplicateRefs.push(mergeDuplicateRefs([
        { id: clash.row, holder: "", fn: "", instance: "", created: clash.created, config: {} },
        { id: row, holder: "", fn: "", instance: "", created, config: {} },
      ])[0]!);
    }
    if (keep !== row) return "duplicate";
    await removeLater(clash.row);
  }
  throw bundleRefused("bundle_unique_clash", `a row of ${src.label} still clashes after every declared natural key was settled`);
}

/** The row of this node that holds one of `values`' natural keys, with the key's name and the row's creation stamp (genesis when it has none). */
async function rowWithSameKey(workspaceId: string, src: RowSource, values: Record<string, unknown>): Promise<{ row: string; key: string; created: Stamp } | null> {
  const over = (sql: string, alias: string) => sql.replaceAll("{t}", alias);
  const match = rowMatchOf(src, []);
  for (const k of src.naturalKeys ?? []) {
    const params: unknown[] = [JSON.stringify(values), workspaceId];
    const hit = (await snapshotRows<{ row: string }>(
      `SELECT ${match.idSql("t")} AS row FROM ${quote(src.table)} t, jsonb_populate_record(NULL::${quote(src.table)}, $1::jsonb) r
        WHERE (${k.columns.map((c) => over(c, "t")).join(", ")}) = (${k.columns.map((c) => over(c, "r")).join(", ")})
          ${k.where ? `AND ${over(k.where, "t")} AND ${over(k.where, "r")}` : ""} AND ${match.workspace("t", "$2")} LIMIT 1`, params)).rows[0];
    if (!hit) continue;
    const star = (await snapshotRows<StampRow>(`SELECT ${STAMP_COLS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = '*'`, [workspaceId, src.label, hit.row])).rows[0];
    return { row: hit.row, key: k.name, created: star ? stampOf(star) : { origin: GENESIS_STAMP_ORIGIN, seq: 0, wall: 0, counter: 0, author: null, device: null } };
  }
  return null;
}

/** The tags of this bundle a person made on two devices before they exchanged (rules/tagMadeTwice.ts `tagsMadeTwice`): a live tag row whose generation holds two creations.
 *  Read from the merge's own result (the creations on `*`, each field's heads), so it is the same on every node that holds both. */
function tagsMadeTwiceOf(merged: readonly Merged[]): Notice[] {
  const tags = merged.filter((x) => x.m.exists && textOf(x.m.fields.get("type")) === TAG_NODE_TYPE).map((x) => {
    const gen = generationOf(lifeOfRow(x.m.star));
    const creations = x.m.star.filter((c) => !c.deleted && cellGeneration(c) === gen).map((c) => c.stamp);
    const twoValued = [...x.m.fields].filter(([, u]) => new Set(u.filter((c) => !c.deleted && !c.valueless).map((c) => canonical(c.value))).size > 1).map(([f]) => f);
    return { id: x.i.row, creations, twoValued };
  });
  return tagsMadeTwice(tags);
}

/** The notes a row of `src` names (its key columns and fields that point at content_nodes), from the values the bundle carries: what it hangs on. */
async function notesNamed(src: RowSource, values: Record<string, unknown>): Promise<string[]> {
  const r = await snapshotRows<{ col: string }>(
    `SELECT a.attname::text AS col FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
      WHERE c.contype = 'f' AND c.conrelid = $1::regclass AND c.confrelid = 'content_nodes'::regclass AND array_length(c.conkey, 1) = 1`, [quote(src.table)]);
  return [...new Set(r.rows.map((x) => values[x.col]).filter((v): v is string => typeof v === "string"))].sort();
}

/** The permanent deletes this node holds of `notes`: the tombstone of each note's `*` and what its deleter had seen. */
async function deletionsOf(workspaceId: string, notes: string[]): Promise<Map<string, Deletion>> {
  const dead = new Map<string, Deletion>();
  if (notes.length === 0) return dead;
  const rows = (await snapshotRows<StampRow & { row_key: string }>(
    `SELECT row_key, ${STAMP_COLS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND field = '*' AND deleted AND row_key = ANY($3::text[])`, [workspaceId, NOTES, notes])).rows;
  for (const r of rows) { const stamp = stampOf(r); dead.set(r.row_key, { stamp, seen: heldOfAnyUnit(heldIn({ stamp, saw: {}, deleted: true, value: null, ...cellMetaOf(r) })) }); }
  return dead;
}



/**
 * Rule 4.9 as a VIEW over the stamps (rules/trash.ts): which notes of this bundle sit under a parent that was deleted for good before its deleter had seen them, and who is to be told. It is a
 * function of stamps every node holds, so every node computes the same answer; it is NOT written. Putting the note in the trash would be a write, and a derived repair must be a pure function
 * of replicated state, not a stamped write each node makes on its own (docs/research/sync-design-vs-literature-2026-11-16.md item 6). The note keeps its place (parent column emptied by the
 * database's SET NULL) and the caller has the list; the reads that do not know this view yet are pinned in stampedBundle.integration.test.ts ("rule 4.9, the READ").
 * Being a view, it answers again for every later bundle that carries the note (its parent column is empty, its stamp keeps the parent: round 10, point 8): whoever
 * shows the notices dedupes them by (note, to, kind). Nothing shows them today.
 * "Under" is in the tree the space follows (`tree`, after the 4.10 cut, with the parents that went for good: `goneParents`): a note a cut puts back under a
 * note deleted for good goes with that deletion, and so does a note under it, as rules/trash.ts reads the tree everywhere.
 */
async function orphansOf(workspaceId: string, merged: readonly Merged[], tree: NoteTree): Promise<{ fixes: TrashFix[]; notices: Notice[] }> {
  const alive = merged.filter((x) => x.m.exists);
  // The tree grows here after the spaces were derived from it, but not where it matters: a note on a loop was already loaded as an ancestor of a space
  // seed, so what this adds (live notes the spaces did not need) hangs off the cut tree and cannot change a cut. Spaces and 4.9 still read one tree.
  await tree.add(alive.map((x) => x.i.row));
  const named = goneParents(tree);
  const dead = await deletionsOf(workspaceId, [...new Set(named.values())]);
  // only a parent whose deletion is held: one whose generation named ended and that was made again is alive, and a note under it is at the top, not in the trash
  const gone = new Map([...named].filter(([, p]) => dead.has(p)));
  const ours = new Map(alive.map((x) => [x.i.row, x] as const));
  const notes: TreeNote[] = [];
  for (const id of tree.rows.keys()) {
    const x = ours.get(id);
    // its creation, and the write that put it under that parent (the creation, or a move); a note of the tree not in this bundle is only walked through (its
    // answer is the bundle's that carries it), so its stamps are not read
    notes.push(x ? { id, created: x.m.star.find((c) => !c.deleted)?.stamp ?? x.m.fields.get("parent")![0]!.stamp, placed: x.m.fields.get("parent")![0]!.stamp, deleted: null } : { id, created: GENESIS, deleted: null });
  }
  for (const [id, deleted] of dead) notes.push({ id, created: deleted.stamp, deleted });
  const all = trashOrphanedChildren(notes, tree.parents, gone);
  const fixes = { fixes: all.fixes.filter((f) => ours.has(f.note)), notices: all.notices.filter((n) => ours.has(n.note)) };
  const trashed = alive.filter((x) => textOf(x.m.fields.get("deleted")) === "true").map((x) => {
    const d = x.m.fields.get("deleted")![0]!;
    return { id: x.i.row, deleted: { stamp: d.stamp, seen: d.saw }, edits: [...x.m.fields].filter(([f]) => f !== "deleted").flatMap(([, u]) => u.map((c) => c.stamp)) };
  });
  const edited = noticesForEditedDeletes(trashed);
  return { fixes: fixes.fixes, notices: [...fixes.notices, ...edited].sort((a, b) => (a.note + a.to + a.kind < b.note + b.to + b.kind ? -1 : 1)) };
}

/**
 * Rule 4.9 for a parent IN THE TRASH, as a view the reads know (migration 300): every live note of `nodeTree` whose nearest deleted ancestor, in the tree the
 * space follows (after the 4.10 cut), is a note in the trash here gets that note in `content_nodes.trashed_with`, and every other note of the tree none.
 * spine/nodeSql.ts liveNodeSql counts such a note as in the trash, so the reads (one note, the lists, the tree, search, the readable set a device syncs) show it
 * with that parent, and it comes back when the parent does. The rule is rules/trash.ts trashOrphanedChildren, the one the simulator checks (R4): who is told
 * needs the stamps, where the note is does not, so the stamps are not read here. A parent gone for good is not this view: the note shows no parent and is at the
 * top of its space (migration 297), and `orphansOf` reports it.
 * Nothing is stamped or logged (triggers do not watch the column): it is no write anybody made, the same answer on every node that holds the same rows. Who can
 * read those notes changed when a note went in or out: the epoch moves (this node's own). Returns the notes whose view changed.
 * PRECONDITION: every note of the tree has its ancestors loaded (NoteTree does).
 */
async function showTrashView(workspaceId: string, nodeTree: NoteTree): Promise<string[]> {
  const notes: TreeNote[] = [...nodeTree.rows].filter(([, r]) => !r.tag)
    .map(([id, r]) => ({ id, created: GENESIS, deleted: r.trashed ? { stamp: GENESIS, seen: {} } : null }));
  const want = new Map(trashOrphanedChildren(notes, nodeTree.parents, new Map()).fixes.map((f) => [f.note, f.trashedWith] as const));
  const changed = [...nodeTree.rows].filter(([id, r]) => (want.get(id) ?? null) !== r.trashedWith).map(([id]) => id).sort();
  if (!changed.length) return [];
  await snapshotRows(`UPDATE content_nodes c SET trashed_with = v.w FROM unnest($2::uuid[], $3::uuid[]) AS v(id, w) WHERE c.workspace_id = $1 AND c.id = v.id`,
    [workspaceId, changed, changed.map((id) => want.get(id) ?? null)]);
  for (const id of changed) nodeTree.rows.set(id, { ...nodeTree.rows.get(id)!, trashedWith: want.get(id) ?? null });
  await bumpMembershipEpoch(workspaceId);
  return changed;
}

/**
 * The 4.9 view again for `roots` and every note under them (`effectiveSubtree`, the tree the space follows), after a write here changed whether one of them is in
 * the trash: services/nodeTrash.ts restoreLive, whose notes come back and take with them the notes the view had put in the trash with them, and trashLive, whose
 * walk follows parent_id: where a merge left a loop there, the cut tree puts notes under the deleted one that the walk did not take (they go with it by the view,
 * here as on every node that takes the delete). Returns the notes whose view changed.
 */
export async function showTrashViewUnder(workspaceId: string, roots: readonly string[]): Promise<string[]> {
  if (!roots.length) return [];
  const tree = new NoteTree(workspaceId);
  await effectiveSubtree(tree, roots, false);
  return showTrashView(workspaceId, tree);
}

/**
 * The notes the 4.9 view put in the trash with one of `ids` that are not themselves among `ids`: a permanent delete (services/nodeTrash.ts purgeRows) reads them
 * before the rows go, since its walk follows parent_id and the cut tree may have put them under a purged note; it hands them to `showTrashViewUnder` afterwards.
 * Ids only, nothing is served; the purge has already been authorized for `ids`.
 */
export async function notesTrashedWith(workspaceId: string, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const r = await snapshotRows<{ id: string }>(
    `SELECT id FROM content_nodes WHERE workspace_id = $1 AND trashed_with = ANY($2::uuid[]) AND NOT (id = ANY($2::uuid[]))`, [workspaceId, [...ids]]);
  return r.rows.map((row) => row.id);
}

// ── the space a note is in, after a merge ─────────────────────────────────────────────────────────────────────────────
// The database half of ./rules/space.ts (migration 218). The `space` unit is the space a person WROTE for a note
// (content_nodes.written_space_id); the space a note IS in (content_nodes.space_id) is derived: the written space of its top ancestor, over the merged parents with
// the 4.10 cut of loops (./rules/moveCycle.ts). Called by `storeMergedRows` LAST, after every table of the bundle is in, for every note the bundle bears
// on and every note under them (rows that are not in the bundle included), so the deferred content_nodes_check_space holds on the stored columns at COMMIT.
//
// What is written, and what is not:
//   space_id      the derived space, for every note whose derived space differs from what is stored. Never a unit, never stamped: a merge makes no stamp.
//   slug          a note whose space changes holds a name no note has (~ and its id) until the caller gives every note of the bundle its slug (assignSlugs):
//                 a slug is unique among the live notes of a space.
//   structure_log a line per note whose space changed (for a note made here: the space it is made in), with the stamp of the write that decided it (the top
//                 note's `space` write, else its creation). This node's own history: the log never leaves a device.
//   the epoch     bumped once when a note this node held changed space (who can read it changed): this node's own; workspaces.membership_epoch is no unit.
//   the cut       nowhere: parent_id keeps the parent as merged (a loop included). README "合併從不重新編號": a merge never writes a repair back as data.

/** `named`: the parent its write named (written_parent_id, the `parent` unit); `parent` is the one it shows (none once the generation named ended: migration 297). */
type Loaded = SpaceTreeRow & { space: string | null; slug: string; named: string | null; trashed: boolean; trashedWith: string | null };
type SpaceLine = { row: string; field: string; from: string | null; to: string | null; stamp: Stamp };
/** A note whose space a merge changed because of where its tree is (it was not written for it). */
type FollowedSpace = { note: string; from: string | null; to: string | null };

/** The stamp a placement about to be written (NoteTree `placed`) counts with: later than every stamp already held, as the write will be. */
const PLACED_NOW: Stamp = { origin: "~placed", seq: Number.MAX_SAFE_INTEGER, wall: Number.MAX_SAFE_INTEGER, counter: 0, author: null, device: null };
const GENESIS: Stamp = { origin: GENESIS_STAMP_ORIGIN, seq: 0, wall: 0, counter: 0, author: null, device: null };

async function loadRows(workspaceId: string, ids: readonly string[], into: Map<string, Loaded>, absent: Set<string>): Promise<string[]> {
  const want = [...new Set(ids)].filter((id) => !into.has(id) && !absent.has(id));
  if (!want.length) return [];
  const r = await snapshotRows<Loaded & { id: string }>(
    `SELECT id::text, parent_id::text AS parent, written_space_id::text AS written, ${tagNodeSql()} AS tag, space_id::text AS space, slug, written_parent_id::text AS named,
            deleted_at IS NOT NULL AS trashed, trashed_with::text AS "trashedWith"
       FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, want]);
  for (const x of r.rows) into.set(x.id, x);
  for (const id of want) if (!into.has(id)) absent.add(id);
  return r.rows.map((x) => x.id);
}

/** Every ancestor of the rows loaded so far, one level per statement (a tree is shallow; a loop ends because a loaded row is not loaded again). */
async function loadAncestors(workspaceId: string, rows: Map<string, Loaded>, absent: Set<string>): Promise<void> {
  for (let next = [...rows.values()].map((r) => r.parent).filter((p): p is string => p !== null); next.length;) {
    const got = await loadRows(workspaceId, next, rows, absent);
    next = got.map((id) => rows.get(id)!.parent).filter((p): p is string => p !== null);
  }
}

/** The winning parent write of each note: its stamp and where the note was before (`meta.from`); a parent that follows the creation is the creation's (no `from`). */
async function parentLinks(workspaceId: string, ids: readonly string[]): Promise<Map<string, ParentLink>> {
  const out = new Map<string, ParentLink>();
  if (!ids.length) return out;
  const r = (await snapshotRows<StampRow & { row_key: string; field: string }>(
    `SELECT row_key, field, ${STAMP_COLS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field IN ('parent', '*') AND row_key = ANY($2::text[])`,
    [workspaceId, [...ids]])).rows;
  const byKey = new Map(r.map((x) => [`${x.row_key} ${x.field}`, x] as const));
  for (const id of ids) {
    const own = byKey.get(`${id} parent`), star = byKey.get(`${id} *`);
    const from = (own?.meta as { from?: string | null } | null | undefined)?.from;
    out.set(id, { note: id, parent: null, ...(own && from !== undefined ? { from } : {}), stamp: own ? stampOf(own) : star ? stampOf(star) : GENESIS });
  }
  return out;
}

/**
 * Notes as the tree sees them, loaded with every ancestor; when a loop is among them, every loaded note's winning parent write (a cut can close another loop), and
 * every former parent a cut puts a note back under, with ITS ancestors, until nothing a cut names is missing (rules/space.ts cutParents `missing`). `parents` is then
 * a function of the replicated rows alone, whatever was loaded first (review of PR #1907, round 1, point 2).
 */
class NoteTree {
  readonly rows = new Map<string, Loaded>();
  private readonly absent = new Set<string>();
  private readonly links = new Map<string, ParentLink>();
  parents: ShownParents = cutParents(new Map(), () => { throw new Error("no loop: no parent write is asked for"); }).parents;
  private readonly storedParent = new Map<string, string | null>();
  /** `placed`: notes whose parent is taken as given, not as stored: a local write about to put them there (a move to another space detaches its root, and the
   *  notes it takes are the ones under the root AFTER that write; review of PR #1907, round 2, point 1). Such a placement is the newest write of its `parent`. */
  constructor(readonly workspaceId: string, private readonly placed: ReadonlyMap<string, string | null> = new Map()) {}
  private place(): void {
    for (const [id, parent] of this.placed) {
      const r = this.rows.get(id);
      if (r && !this.storedParent.has(id)) { this.storedParent.set(id, r.parent); this.rows.set(id, { ...r, parent }); }
    }
  }
  async add(ids: readonly string[]): Promise<void> {
    await loadRows(this.workspaceId, ids, this.rows, this.absent);
    this.place();
    await loadAncestors(this.workspaceId, this.rows, this.absent);
    for (let round = 0; ; round++) {
      if (!notesOnLoops(this.rows).length) { this.parents = cutParents(this.rows, () => { throw new Error("no loop: no parent write is asked for"); }).parents; return; }
      const lacking = [...this.rows.keys()].filter((id) => !this.links.has(id));
      for (const [id, l] of await parentLinks(this.workspaceId, lacking)) {
        this.links.set(id, this.storedParent.has(id) ? { note: id, parent: null, from: this.storedParent.get(id) ?? null, stamp: PLACED_NOW } : l);
      }
      const cut = cutParents(this.rows, (id) => this.links.get(id)!);
      const more = cut.missing.filter((id) => !this.rows.has(id) && !this.absent.has(id));
      if (!more.length || round > this.rows.size) { this.parents = cut.parents; return; }
      await loadRows(this.workspaceId, more, this.rows, this.absent);
      this.place();
      await loadAncestors(this.workspaceId, this.rows, this.absent);
    }
  }
  loopMembers(): string[] { return notesOnLoops(this.rows); }
  /** The note a cut put `id` back under when that note is not here (gone for good): the cut leaves `id` with no parent. */
  cutBackToAbsent(id: string): string | null {
    const from = this.rows.get(id)?.parent !== null && this.parents.get(id) === null ? this.links.get(id)?.from ?? null : null;
    return from !== null && !this.rows.has(from) ? from : null;
  }
}

/**
 * `roots` and every note whose parent, as the space follows it (the merged parent after the 4.10 cut), leads to one of them: the ONE definition of "the notes under
 * a note", used by the merge's derivation and by a move to another space (services/spaces.ts moveToSpace; review of PR #1907, round 1, point 1: both followed the
 * stored parent_id, so a note a cut puts back under a moved note stayed behind, and the next bundle that touched it was refused at COMMIT for good). A note can have
 * a root as that parent by its stored parent, or because a cut puts it back under its former parent (its winning parent write's `meta.from`). `withLoops`: every note
 * on a loop among the notes looked at counts as a root too (a bundle that closes or opens a loop changes the parent of a note it did not write).
 */
async function effectiveSubtree(tree: NoteTree, roots: readonly string[], withLoops: boolean): Promise<Set<string>> {
  await tree.add(roots);
  const inSet = new Set(roots.filter((id) => tree.rows.has(id)));
  const grow = (): string[] => {
    const added: string[] = [];
    if (withLoops) for (const id of tree.loopMembers()) if (!inSet.has(id)) { inSet.add(id); added.push(id); }
    for (let more = true; more;) {
      more = false;
      for (const id of tree.rows.keys()) if (!inSet.has(id) && inSet.has(tree.parents.get(id) ?? "")) { inSet.add(id); added.push(id); more = true; }
    }
    return added;
  };
  for (let frontier = [...inSet, ...grow()]; frontier.length;) {
    const candidates = (await snapshotRows<{ id: string }>(
      `SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND parent_id = ANY($2::uuid[])
       UNION SELECT row_key FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = 'parent' AND meta ? 'from' AND meta->>'from' = ANY($3::text[])`,
      [tree.workspaceId, frontier, frontier])).rows.map((r) => r.id).filter((id) => !inSet.has(id));
    if (!candidates.length) break;
    await tree.add(candidates);
    frontier = grow();
  }
  return inSet;
}

/**
 * The notes a move of `rootId` to another space takes with it: the note and every note under it as its space follows it (`effectiveSubtree`), root first, tags left
 * out (a tag definition has no space). `parentAfter`: the root's parent after the move (it is detached, or re-attached by an undo): the notes under it are counted
 * in the tree as it will be, not as it is (a loop the root is on is opened by the move itself). services/spaces.ts moveToSpace and its preview call this, so the
 * move and every node that takes it agree (I2).
 */
export async function notesMovedWith(workspaceId: string, rootId: string, parentAfter: string | null): Promise<string[]> {
  const tree = new NoteTree(workspaceId, new Map([[rootId, parentAfter]]));
  const set = await effectiveSubtree(tree, [rootId], false);
  if (!set.has(rootId)) return [];
  return [rootId, ...[...set].filter((id) => id !== rootId && !tree.rows.get(id)!.tag).sort()];
}

/**
 * Derive content_nodes.space_id for `seeds` (the notes of the bundle that are here after it, and the notes that lost their parent row to it), the notes of any loop
 * among them, and every note under them (`effectiveSubtree`). `made`: the notes this bundle made here (their line says the space they are made in). `slugs`: the notes
 * whose slug is given again; a note whose space changes here joins them (it holds `~` and its id until the caller gives them all). PRECONDITION: inside
 * `storeMergedRows`, triggers standing aside.
 */
/**
 * The parent, gone for good, of each note of `nodeTree` that the shown tree puts at the top because that parent is not here: its parent column names a note that
 * is not here (migration 265: the id stays), the generation of it that its write named has ended (migration 297: it shows none, also once the note is made
 * again), or a cut of a loop puts it back under the note that went (its winning parent write's `meta.from`). The space (`orphanedInto`) and the 4.9 view
 * (`orphansOf`) read the tree with these, so both see a note under the same parent.
 */
function goneParents(nodeTree: NoteTree): Map<string, string> {
  const rows = nodeTree.rows;
  const formerParent = new Map<string, string>();
  for (const id of rows.keys()) { const p = nodeTree.cutBackToAbsent(id); if (p) formerParent.set(id, p); }
  for (const [id, r] of rows) if (r.parent !== null && !rows.has(r.parent) && !r.tag && !formerParent.has(id)) formerParent.set(id, r.parent);
  for (const [id, r] of rows) if (r.parent === null && r.named !== null && !r.tag && !formerParent.has(id)) formerParent.set(id, r.named);
  return formerParent;
}

/**
 * The notes left without their parent because it went for good, and the space that parent was shown in when it went (its tombstone's `meta.space`, migration 218
 * section 8; review of PR #1907, round 3, point 1). Such a note is at the top, and it is in THAT space: the space once written for it is old (it was under a
 * parent, and an ancestor's move does not rewrite it), so a purge of another note does not move it to a space it was not in. Left without its parent:
 * `goneParents`. The tombstone is the one of the generation named (it stays beside the creation of a later one), else the latest. A parent with no such tombstone
 * (a tag, a note this node never held) leaves the note with its own written space.
 */
async function orphanedInto(workspaceId: string, nodeTree: NoteTree): Promise<Map<string, string>> {
  const formerParent = goneParents(nodeTree);
  if (!formerParent.size) return new Map();
  const tombs = (await snapshotRows<{ id: string; gen: number | null; space: string; latest: boolean }>(
    `SELECT row_key AS id, gen, meta->>'space' AS space, true AS latest FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*' AND deleted AND row_key = ANY($2::text[]) AND meta ? 'space'
     UNION ALL SELECT row_key, gen, meta->>'space', false FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = '*' AND deleted AND row_key = ANY($2::text[]) AND meta ? 'space'
     ORDER BY 1, 2, 3`, [workspaceId, [...new Set(formerParent.values())]])).rows;
  const namedGen = new Map((await snapshotRows<{ id: string; g: number }>(`SELECT k AS id, sync_parent_named_gen($1::uuid, k) AS g FROM unnest($2::text[]) k`,
    [workspaceId, [...formerParent.keys()]])).rows.map((r) => [r.id, r.g] as const));
  const out = new Map<string, string>();
  for (const [id, p] of formerParent) {
    const of = tombs.filter((t) => t.id === p);
    const sp = (of.find((t) => t.gen === namedGen.get(id)) ?? of.find((t) => t.latest))?.space;
    if (sp) out.set(id, sp);
  }
  return out;
}

/** The space of every note of `affected` (rules/space.ts spacesOfTree over the tree after the cut), and the ones whose stored space_id differs, sorted. */
async function derivedSpaces(workspaceId: string, nodeTree: NoteTree, affected: ReadonlySet<string>): Promise<{ spaces: Map<string, string | null>; changed: string[] }> {
  const orphans = await orphanedInto(workspaceId, nodeTree);
  const rows = new Map([...nodeTree.rows].map(([id, r]) => [id, orphans.has(id) ? { ...r, written: orphans.get(id)! } : r] as const));
  const fallback = (await snapshotRows<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default LIMIT 1`, [workspaceId])).rows[0]?.id ?? null;
  // a written space this node does not hold counts as none written (the default space): the same answer on every node that holds the same rows
  const named = [...new Set([...rows.values()].map((r) => r.written).filter((w): w is string => w !== null))];
  const held = new Set((await snapshotRows<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND id = ANY($2::uuid[])`, [workspaceId, named])).rows.map((r) => r.id));
  const tree = new Map([...rows].map(([id, r]) => [id, { ...r, written: r.written !== null && held.has(r.written) ? r.written : null }] as const));
  const spaces = spacesOfTree(tree, nodeTree.parents, fallback);
  return { spaces, changed: [...affected].filter((id) => (spaces.get(id) ?? null) !== rows.get(id)!.space).sort() };
}

/** The notes whose winning `parent` write was made FROM one of `ids` (`meta.from`): the notes a cut of a loop puts back under one of them. When such a note goes
 *  for good, they are under something else after the cut (review of PR #1907, round 2, point 3). */
async function cutBackUnder(workspaceId: string, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  return (await snapshotRows<{ id: string }>(
    `SELECT row_key AS id FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = 'parent' AND meta ? 'from' AND meta->>'from' = ANY($2::text[])`,
    [workspaceId, [...ids]])).rows.map((r) => r.id);
}

async function deriveNoteSpaces(workspaceId: string, seeds: readonly string[], made: ReadonlySet<string>, slugs: Set<string>): Promise<{ lines: SpaceLine[]; followed: FollowedSpace[]; tree: NoteTree }> {
  const nodeTree = new NoteTree(workspaceId);
  if (!seeds.length) return { lines: [], followed: [], tree: nodeTree };
  const affected = await effectiveSubtree(nodeTree, [...new Set(seeds)], true);
  const rows = nodeTree.rows;
  const parents = nodeTree.parents;
  const { spaces, changed } = await derivedSpaces(workspaceId, nodeTree, affected);
  if (changed.length) {
    for (const id of changed) slugs.add(id);
    await snapshotRows(
      `UPDATE content_nodes c SET space_id = v.space, slug = '~' || c.id::text FROM unnest($2::uuid[], $3::uuid[]) AS v(id, space) WHERE c.workspace_id = $1 AND c.id = v.id`,
      [workspaceId, changed, changed.map((id) => spaces.get(id) ?? null)]);
  }
  // the line of each note whose space changed or that was made here, with the stamp of the write that decided it: the top note's `space` write, else its creation
  const logged = [...new Set([...changed, ...[...made].filter((id) => affected.has(id) && !rows.get(id)!.tag)])].sort();
  const topOf = (id: string): string => { let n = id; for (let i = 0; i <= rows.size; i++) { const p = parents.get(n) ?? null; if (p === null || rows.get(p)?.tag) return n; n = p; } return n; };
  const tops = [...new Set(logged.map(topOf))];
  const deciding = new Map<string, Stamp>();
  if (tops.length) {
    const r = (await snapshotRows<StampRow & { row_key: string; field: string }>(
      `SELECT row_key, field, ${STAMP_COLS} FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field IN ('space', '*') AND row_key = ANY($2::text[])`, [workspaceId, tops])).rows;
    const byKey = new Map(r.map((x) => [`${x.row_key} ${x.field}`, x] as const));
    for (const t of tops) { const s = byKey.get(`${t} space`) ?? byKey.get(`${t} *`); deciding.set(t, s ? stampOf(s) : GENESIS); }
  }
  const lines = logged.map((id) => ({ row: id, field: "space", from: made.has(id) ? null : rows.get(id)!.space, to: spaces.get(id) ?? null, stamp: deciding.get(topOf(id))! }));
  // (a top note's space is the one written for it: a note "followed" its tree when its top is another note)
  const followed = changed.filter((id) => !made.has(id) && topOf(id) !== id).map((id) => ({ note: id, from: rows.get(id)!.space, to: spaces.get(id) ?? null }));
  // who can read those notes changed: clients check their readable set again (this node's own counter)
  if (changed.some((id) => !made.has(id))) await bumpMembershipEpoch(workspaceId);
  return { lines, followed, tree: nodeTree };
}

/** The view of a space's deletion after a merge, for every space of the workspace whose deletion is written or shown (spaces_show_deleted, migration 218). A deleted
 *  space is rare, so all of them, not only the bundle's: a note the bundle moved in or out decides too. Who can read what changed when a space's shown state did: the
 *  epoch moves (this node's own). Returns the spaces kept: deletion written, shown otherwise (the view gives `deleted_at` the written time or nothing). */
async function showSpaceDeletions(workspaceId: string, touched: boolean): Promise<string[]> {
  if (!touched) return [];
  const changed = (await snapshotRows<{ n: number }>(
    `SELECT spaces_show_deleted($1::uuid, ARRAY(SELECT id FROM spaces WHERE workspace_id = $1 AND (written_deleted_at IS NOT NULL OR deleted_at IS NOT NULL))) AS n`, [workspaceId])).rows[0]?.n ?? 0;
  if (changed > 0) await bumpMembershipEpoch(workspaceId);
  return (await snapshotRows<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND written_deleted_at IS NOT NULL AND deleted_at IS DISTINCT FROM written_deleted_at ORDER BY id`, [workspaceId])).rows.map((r) => r.id);
}

/** For each of `noteIds` this node holds: its slug (`own`), and for those in `under` also the slugs of every note under it here (`below`): what the plan of a segmented
 *  receive ties notes by (spine/stampedInbox.ts planWithLeans). One statement; a loop of parents ends (UNION). */
export async function localSlugsOf(workspaceId: string, noteIds: readonly string[], under: ReadonlySet<string>): Promise<Map<string, { own: string; below: string[] }>> {
  const out = new Map<string, { own: string; below: string[] }>();
  if (!noteIds.length) return out;
  const rows = (await snapshotRows<{ root: string; id: string; slug: string }>(
    `WITH RECURSIVE below(root, id) AS (
       SELECT id, id FROM content_nodes WHERE workspace_id = $1 AND id = ANY($2::uuid[])
       UNION SELECT b.root, c.id FROM content_nodes c JOIN below b ON c.parent_id = b.id WHERE c.workspace_id = $1 AND b.root = ANY($3::uuid[]))
     SELECT b.root::text, b.id::text, c.slug FROM below b JOIN content_nodes c ON c.id = b.id ORDER BY 1, 2`, [workspaceId, [...noteIds], [...under].filter((id) => noteIds.includes(id))])).rows;
  for (const r of rows) if (r.root === r.id) out.set(r.root, { own: r.slug, below: [] });
  for (const r of rows) if (r.root !== r.id) out.get(r.root)?.below.push(r.slug);
  return out;
}
