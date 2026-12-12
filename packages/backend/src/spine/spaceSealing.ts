// Where a sealed (end-to-end encrypted) personal space will go in the sync format, and why every one of those places refuses today
// (docs/architecture/proposals/encrypted-personal-space-reserve-2026-12-03.md §1.1–1.3, batch A). Nothing here encrypts; this file only
// reserves the places and is THE ONE that answers "does this hold anything sealed?" for a space, a change bundle, a snapshot page and a backup.
//
// THREE PLACES, each refused today with its own code (the screens say "this device does not support sealed spaces yet", never a code):
//   1. the space's sealing, `spaces.sealing` (the unit `sealing` of spine/stampedMerge/dbUnits.ts): fixed by the row's creation, never written after it.
//      Only `none` exists: the column's CHECK refuses anything else on this node (migration 256), and a receiver refuses a write of another value or
//      a `sealing` write that is not the row's `*` creation itself (spaceSealingProblem).
//   2. the outer declaration, `sealing: { [spaceId]: { scheme } }`, on a change bundle's header, every snapshot page, the first line of a snapshot stream
//      and a backup's manifest: which sealed spaces the package carries and how each is sealed. A writer always writes it (`{}` today); a receiver
//      refuses one without it (bundles and snapshots: a node of this data shape always writes it) and one that is not `{}` (outerSealingProblem).
//      The key ids and key generations are on each envelope, not here: one package mixes keys, and the centre needs none of them.
//   3. a value written as an envelope, `{ sealed: { scheme, keyId, keyGen, nonce, ct } }`: at each place declared for one (ENVELOPE_PLACES: a unit's text, a head's
//      value, a stamp's kept text, a row's value in a column that is not jsonb) it is refused (sealedTextProblem, sealedValuesProblem). A snapshot row's values needed
//      a check of its own: before it, an object written into a text column was taken as the text of that JSON (jsonb_populate_recordset), i.e. a sealed title as a
//      plain one. A jsonb column's value is not a place: its keys are the user's, and `{ "sealed": … }` there is taken as it always was.
//   4. the key a permanent delete destroyed, `shredded_key: { keyId, keyGen } | null`, on every `kind: "life"` item of a bundle or a snapshot page (a row this node does
//      not hold travels as one; permanent-delete redesign §2.9, §2.10; reserve §1.5): only a key's name and generation, never a key. A writer always writes it, null
//      today; a receiver refuses an item without it (`absent`) and one that names a key (`set`): shreddedKeyProblem.
//
// WHY THESE ARE CHECKS ON ONE WRITE OR ONE PACKAGE ONLY (the sync decision "a merge is a join; anything else is a view, never written back"): a verdict never depends on what this node already
// holds or on which of two packages came first, so two receivers that take the same writes in another order refuse, or take, the same.

import type { DB } from "../dbSchema.generated.js";
import { db } from "../dbKysely.js";
import { jsonColumns } from "./stampedMerge/index.js";

/** How a space's values are written. Only `none` (the centre can read them) exists; a scheme name such as `e2e-1` comes with the batch that encrypts. */
type SpaceSealing = "none";
/** The one sealing a space has today. */
const NO_SEALING: SpaceSealing = "none";
/** The unit of a space that holds its sealing (the same name as its column, `spaces.sealing`). */
const SEALING_UNIT = "sealing" satisfies keyof DB["spaces"];

/** The outer declaration of a bundle, a snapshot page, a snapshot stream's first line and a backup manifest: each sealed space the package carries, with its scheme. `{}` today. */
export type OuterSealing = Record<string, { scheme: string }>;

/**
 * THE ONE READER of `spaces.sealing` (guards/spaceSealing.guard.test.ts): the sealed spaces of a workspace, as an outer declaration. Every writer of a bundle,
 * a snapshot page and a backup manifest takes its `sealing` from here, so the declaration says what the database holds, not what a writer assumed. Today it is
 * always `{}` (the column's CHECK, migration 256); a space that were not `none` would be declared, and every receiver of this data shape would refuse the package.
 * Reads through `q()`, so inside a read snapshot it reads that snapshot.
 */
export async function sealedSpacesOf(workspaceId: string): Promise<OuterSealing> {
  const rows = await db.selectFrom("spaces").select(["id", "sealing"]).where("workspace_id", "=", workspaceId).where("sealing", "<>", NO_SEALING).orderBy("id").execute();
  return Object.fromEntries(rows.map((r) => [r.id, { scheme: r.sealing }]));
}

const isObject = (o: unknown): o is Record<string, unknown> => typeof o === "object" && o !== null && !Array.isArray(o);

/** What is wrong with a package's outer declaration: `absent` (no such key: a bundle or a snapshot of this data shape always has it, a backup made before it
 *  existed does not), `malformed` (not an object), `sealed` (it names a sealed space), or null (`{}`). */
export function outerSealingProblem(header: { sealing?: unknown }): "absent" | "malformed" | "sealed" | null {
  if (!Object.hasOwn(header, "sealing")) return "absent";
  if (!isObject(header.sealing)) return "malformed";
  return Object.keys(header.sealing).length === 0 ? null : "sealed";
}

/** A value written as a sealed envelope: an object with an own `sealed` key that is itself an object. Looked for only in ENVELOPE_PLACES. */
const isSealedEnvelope = (value: unknown): boolean => isObject(value) && Object.hasOwn(value, "sealed") && isObject(value.sealed);

/** The parts of an item these checks read: a bundle row (texts and values), a snapshot row (values), a life item (its one stamp). Loosely typed on purpose: the
 *  checks run before the item's form is checked, so a malformed item is read as far as it goes and left to the form check. */
type LooseStamp = { field?: unknown; origin?: unknown; seq?: unknown; heads?: unknown; kept?: unknown };
type LooseItem = { kind?: unknown; table?: unknown; values?: unknown; texts?: unknown; stamps?: unknown; stamp?: unknown; shredded_key?: unknown };

const stampsOf = (item: LooseItem): LooseStamp[] => {
  const list = item.kind === "row" ? item.stamps : item.kind === "life" ? [item.stamp] : [];
  return Array.isArray(list) ? list.filter(isObject) : [];
};
const headsOf = (stamp: LooseStamp): Record<string, unknown>[] => (Array.isArray(stamp.heads) ? stamp.heads.filter(isObject) : []);
const keptText = (stamp: LooseStamp): unknown => (isObject(stamp.kept) && Object.hasOwn(stamp.kept, "text") ? stamp.kept.text : undefined);
const entriesOf = (of: unknown): [string, unknown][] => (isObject(of) ? Object.entries(of) : []);

/** One value of an item at a place: where it is (for the refusal's sentence) and the value. */
type AtPlace = readonly [where: string, value: unknown];

/**
 * THE ONE DECLARATION of where a value may be a sealed envelope (proposal §1.3, its list of places); sealedTextProblem, sealedValuesProblem and sealedVersionProblem look there and nowhere else.
 *   - `texts`: a bundle row's text of each unit;
 *   - `heads`: the value of each other head of a stamp;
 *   - `kept`: the text a stamp kept;
 *   - `versionTitle`: a version's title in a snapshot's history part (spine/historyLayer.ts): a text or null on every honest node.
 *   - `values`: a row's value (bundle and snapshot rows) of a column that is NOT jsonb. A snapshot row has no texts, and jsonb_populate_recordset takes an object written
 *     into a text column as the text of its JSON: a sealed title would be taken as a plain one.
 * The first three hold a text or null on every honest node, so an object there is never a value someone wrote. NOT a place: the value of a jsonb column. Its top-level
 * keys are whatever the column holds (a feature reference's `function_refs.config` takes any object it is given), so `{ "sealed": {…} }` there is a value a person may
 * have written, carried as that JSON and taken as it was before; a sealed space's JSON will travel as the texts of its `key:`/`switch:` units, which are a place.
 */
const ENVELOPE_PLACES = {
  texts: (item: LooseItem): AtPlace[] => entriesOf(item.texts).map(([unit, v]) => [`the text of ${String(item.table)}.${unit}`, v]),
  heads: (item: LooseItem): AtPlace[] => stampsOf(item).flatMap((s) => headsOf(s).map((h): AtPlace => [`a head of ${String(item.table)}.${String(s.field)}`, h.value])),
  kept: (item: LooseItem): AtPlace[] => stampsOf(item).map((s): AtPlace => [`the value a stamp of ${String(item.table)}.${String(s.field)} kept`, keptText(s)]),
  versionTitle: (version: { title?: unknown }): AtPlace[] => [["the title of a version", version.title]],
  values: (item: LooseItem, jsonb: ReadonlySet<string>): AtPlace[] =>
    entriesOf(item.values).filter(([column]) => !jsonb.has(column)).map(([column, v]) => [`the value of ${String(item.table)}.${column} (not a JSON column)`, v]),
} as const;

const firstEnvelope = (found: readonly AtPlace[]): string | null => {
  const hit = found.find(([, v]) => isSealedEnvelope(v));
  return hit ? `${hit[0]} is a sealed envelope` : null;
};

/** Where an item carries a sealed envelope among the places that hold a text (`texts`, `heads`, `kept` of ENVELOPE_PLACES), or null: no database read, so a
 *  bundle's form check asks it before it would call an envelope a malformed text. */
export function sealedTextProblem(item: LooseItem): string | null {
  return firstEnvelope([...ENVELOPE_PLACES.texts(item), ...ENVELOPE_PLACES.heads(item), ...ENVELOPE_PLACES.kept(item)]);
}

/** Where a version of a snapshot's history part carries a sealed envelope (`versionTitle` of ENVELOPE_PLACES), or null: no database read. Its content travels by
 *  hash as a text and is checked against it (versionIdentity.ts contentMatchesHash), so an envelope there is refused as content that does not match. */
export function sealedVersionProblem(version: { title?: unknown }): string | null {
  return firstEnvelope(ENVELOPE_PLACES.versionTitle(version));
}

/** Where an item carries a sealed envelope in its `values` (the `values` of ENVELOPE_PLACES: the columns of `table`, the table the item writes, that are not jsonb),
 *  or null. Reads which columns are jsonb from the database (cached), so it runs where a read may: a snapshot page's check, a bundle's check against this node. */
export async function sealedValuesProblem(item: LooseItem, table: string): Promise<string | null> {
  if (!isObject(item.values)) return null;
  return firstEnvelope(ENVELOPE_PLACES.values(item, await jsonColumns(table)));
}

/**
 * Whether an item writes a space's sealing in a way this node refuses (a sentence for the refusal's message), or null. Only the label `spaces`. Two rules, each about
 * the item alone (never what this node holds, never which package came first):
 *   - the value is `none`: the row's `texts` and `values`, each head of a `sealing` stamp and the value a `sealing` stamp kept;
 *   - a `sealing` write is the row's creation itself: the same (origin, seq) as the `*` stamp of the same row item or one of its heads. Two creations of one row
 *     made apart (two heads of `*`) may each carry theirs. A `sealing` stamp in a life item (a row the sender does not hold) has no creation beside it and is refused: an honest node holds no
 *     `sealing` stamp of its own (its copy of the creation is folded into `*`, migration 243), so it never sends one alone.
 */
export function spaceSealingProblem(item: LooseItem): string | null {
  if (item.table !== "spaces") return null;
  for (const of of [item.texts, item.values]) {
    if (isObject(of) && Object.hasOwn(of, SEALING_UNIT) && of[SEALING_UNIT] !== NO_SEALING) return "a space whose sealing is not none";
  }
  const stamps = stampsOf(item);
  const creations = new Set(stamps.filter((s) => s.field === "*").flatMap((s) => [s, ...headsOf(s)]).map((w) => `${String(w.origin)}/${String(w.seq)}`));
  for (const stamp of stamps) {
    if (stamp.field !== SEALING_UNIT) continue;
    const kept = keptText(stamp);
    if (kept !== undefined && kept !== NO_SEALING) return "a space whose sealing is not none";
    for (const head of headsOf(stamp)) if (head.value !== NO_SEALING) return "a space whose sealing is not none";
    for (const w of [stamp, ...headsOf(stamp)]) {
      if (!creations.has(`${String(w.origin)}/${String(w.seq)}`)) return "a write of a space's sealing that is not the space's creation";
    }
  }
  return null;
}

/** What is wrong with the destroyed key a `kind: "life"` item names (place 4 above): `absent` (an item of this data shape always says it), `set` (it names a key: no
 *  node destroys one yet), or null (null, or the item is no life item). */
export function shreddedKeyProblem(item: LooseItem): "absent" | "set" | null {
  if (item.kind !== "life") return null;
  if (!Object.hasOwn(item, "shredded_key")) return "absent";
  return item.shredded_key === null ? null : "set";
}
