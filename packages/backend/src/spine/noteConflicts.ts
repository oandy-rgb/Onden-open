// A note whose units hold two versions nobody has chosen between (two devices changed the same note without seeing each other): which notes, and a person's choice of
// the version this device shows, which ends the conflict on every device the choice reaches. The one definition of "two versions" is the merge core's (stampedMerge
// unit.ts conflictsOf): what a list shows as a conflict is exactly what refuses a system or AI write (migration 262 sync_stamp_put_over, ON001), with one exception:
// the row's `*`, which this list does not read (below) but the database still refuses a system write over when it holds another head of the same generation (two
// nodes deleted and made it in one generation without seeing each other).
//
// Covered: the note's own row (content_nodes: title, text, place, …; its JSON keys), its anchors unit (note_anchor_places) and the VALUE of each of its attributes
// (not the reserved `_` keys, which their domains own). Positions and tags are not looked at here.
//
// An attribute whose every version was computed from a note's text (each stamp says its own source: meta.source, migration 337; the row's `source` names only the winner's)
// is not a person's to choose while the body has a version that is not merged: the text decides it (services/bodyAttributeHeads.ts). Over a merged body it is
// listed: no save is due, and until one comes every system or AI write of it is refused. Every other attribute conflict is listed too. The row's `*` is not read: it holds the row's life events (its creations and deletes), not a value anyone
// chooses between (permanent-delete redesign §2.2). conflictsOf counts only the heads of the generation the unit shows: every stamp carries its generation (migration
// 262), so a write of an earlier generation, which the merge keeps but never shows on a later one, is never a second version (stampedMerge README 「刪除之後再建立」).
//
// A body whose heads merged cleanly (the note shows them merged, services/shownBody.ts kind 'merged') is not a conflict: `spine/` may not read that projection
// (guards/shownBodyNeverTravels), so the caller reads which notes have one and names them (`mergedBodies`); their body unit and anchors unit (carried onto the
// merged text by the same merge) are left out. Their other units (a title both renamed) still count.
//
// Contract:
//   conflictedNotes(ws, notes?, { mergedBodies? })  → Map<note id, { parts, fields }>   which notes (all, or among `notes`) hold a conflict, in which parts, and
//                                                         the attributes among them with the value shown and the others
//   textAttributes(ws, note, { contestedOnly, named? })  → [{ key, held }]   the note's attributes a text decides: every version came from a text, or (among the
//                                                         `named` keys the kept text gives) never made or last removed by a text
//   endAttributeHeads(ws, note, key, next)          inside a person's write of that attribute from the text: the value is stamped once more, so no other version stays
//   keepShownVersions(ws, note, { mergedBodies?, keepBody? }) → { kept, parts }   inside a person's mutate(): every conflicted unit of the note is written again with
//                                                         the value it shows, by the transaction's stamp, which has seen every head (they go); a stamp that is not a
//                                                         person's is refused by the database (ON001), as for any write over a conflict. The body shows more than
//                                                         its winning head while it holds a projection: `keepBody` (the caller's) writes that text first, as the
//                                                         person's save, and the body and anchors units it ended are not written again here
//                                                         A save of a body keeps a version whose words it did not hold (migration 325); this choice keeps none
//   endHeadsOverStoredValue(ws, note, "body"|"anchors")   inside a person's save over a merged view, when that unit's value did not change: the body unit
//                                                         (its text is the stored body) or the anchors unit (the anchors moved onto the saved text are the
//                                                         stored ones) is written again with its stored value by the save's stamp, so its heads end
// Example: const parts = (await conflictedNotes(ws, [id])).get(id)?.parts;  // ["text"] → the body's places differ between two devices
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { isSystemAttr, isUuid } from "@onden/markdown";
import { sha256Hex } from "../utils.js";
import type { NoteConflictPart } from "@onden/contract";
import { STAMPED_ATTRIBUTE_SOURCES, TEXT_ATTRIBUTE_SOURCES } from "./attributeSource.js";
import { conflictsOf, readUnit, sameGeneration, shownHeads, stampKey, textMarkedRows, winnerOf, writeSources, type Cell, type Unit } from "./stampedMerge/index.js";

/** The tables whose units a note's conflict is read from, each keyed on the note's id. */
const NOTE_TABLES = ["content_nodes", "content_nodes.tag_schema", "note_anchor_places", "node_attributes"] as const;

/** An attribute unit's row key is `<note id>/<key>`; every other unit here is keyed on the note's id. */
const noteOf = (a: Pick<Address, "table" | "row">): string => (a.table === "node_attributes" ? a.row.slice(0, a.row.indexOf("/")) : a.row);
const keyOf = (a: Pick<Address, "row">): string => a.row.slice(a.row.indexOf("/") + 1);

function partOf(table: string, field: string): NoteConflictPart {
  if (table === "note_anchor_places") return "text";
  if (table !== "content_nodes") return "other";
  // the slug a title change chose goes with the title (a rename writes both)
  return field === "body" ? "text" : field === "title" || field === "slug" ? "title" : field === "parent" || field === "sort" || field === "space" ? "place" : "other";
}

type Address = { table: string; row: string; field: string };

/** Every unit of a note (of `notes`, or of every note) that holds another head, as stored: the candidates conflictsOf decides on. */
async function headAddresses(workspaceId: string, notes?: readonly string[]): Promise<Address[]> {
  if (notes && notes.length === 0) return [];
  const rows = await sql<{ table_name: string; row_key: string; field: string }>`
    SELECT DISTINCT h.table_name, h.row_key, h.field FROM sync_stamp_heads h
     WHERE h.workspace_id = ${workspaceId}::uuid AND h.table_name = ANY(${[...NOTE_TABLES]}::text[]) AND h.field <> '*'
       AND (h.table_name <> 'node_attributes' OR h.field = 'value')
       ${notes ? sql`AND split_part(h.row_key, '/', 1) = ANY(${[...notes]}::text[])` : sql``}
     ORDER BY 1, 2, 3`.execute(db);
  // every unit of these tables is keyed on a note id; a key that is not one (a head nobody's write could leave) is not a note's conflict, and is not read as one
  return rows.rows.map((r) => ({ table: r.table_name, row: r.row_key, field: r.field }))
    .filter((a) => isUuid(noteOf(a)) && (a.table !== "node_attributes" || !isSystemAttr(keyOf(a))));
}

/** The notes whose body heads merged cleanly (the caller reads them from the projection, which spine may not read). */
type MergedBodies = { mergedBodies?: ReadonlySet<string> };

/** The body unit and the anchors unit: what a merged view stands for. */
const isBodyUnit = (a: Address) => (a.table === "content_nodes" && a.field === "body") || a.table === "note_anchor_places";

/** An attribute in conflict: its name, the value the note shows and the other versions' values. */
export type ConflictedField = { name: string; shown: string; others: string[]; fromText: boolean };
type Conflicted = { parts: NoteConflictPart[]; fields: ConflictedField[] };

/** The conflicted units of each note, by the merge core's own definition; a merged body (and its anchors) is none, and neither is an attribute the note's text
 *  will decide. */
async function conflictedUnits(workspaceId: string, notes?: readonly string[], { mergedBodies }: MergedBodies = {}): Promise<Map<string, { units: Address[]; fields: ConflictedField[] }>> {
  const out = new Map<string, { units: Address[]; fields: ConflictedField[] }>();
  const addresses = await headAddresses(workspaceId, notes);
  const textDecides = new Set(addresses.filter((a) => a.table === "content_nodes" && a.field === "body" && !mergedBodies?.has(a.row)).map((a) => a.row));
  for (const a of addresses) {
    if (mergedBodies?.has(a.row) && isBodyUnit(a)) continue;
    const unit = await readUnit(workspaceId, a);
    if (!unit) continue;
    const others = conflictsOf(shownHeads(a, unit));
    if (others.length === 0) continue;
    const note = noteOf(a);
    const fromText = a.table === "node_attributes" && await allFromText(workspaceId, a.row, unit);
    if (fromText && textDecides.has(note)) continue;
    const found = out.get(note) ?? { units: [], fields: [] };
    found.units.push(a);
    if (a.table === "node_attributes") {
      const text = (c: Cell) => (typeof c.value === "string" ? c.value : "");
      found.fields.push({ name: keyOf(a), shown: text(winnerOf(unit)), others: [...new Set(others.map(text))], fromText });
    }
    out.set(note, found);
  }
  return out;
}

const isTextSource = (source: string | null | undefined): boolean => TEXT_ATTRIBUTE_SOURCES.includes(source ?? "");

/** Was every version of the attribute unit at `row` computed from a note's text? A stamp that names no source (from before migration 337), or one this code does
 *  not know, does not say so. */
async function allFromText(workspaceId: string, row: string, unit: Unit): Promise<boolean> {
  const named = await writeSources(workspaceId, "node_attributes", row);
  return unit.every((c) => isTextSource(named.get(stampKey(c.stamp))));
}

/** The notes (all of the workspace's, or among `notes`) that hold two versions nobody has chosen between, each with the parts they differ in (sorted, distinct)
 *  and the attributes among them (by name). Whether the reader may see a note is not decided here (services/noteConflicts.ts filters by the read policy). */
export async function conflictedNotes(workspaceId: string, notes?: readonly string[], opts: MergedBodies = {}): Promise<Map<string, Conflicted>> {
  const out = new Map<string, Conflicted>();
  for (const [note, { units, fields }] of await conflictedUnits(workspaceId, notes, opts)) {
    out.set(note, { parts: [...new Set(units.map((u) => partOf(u.table, u.field)))].sort(), fields: fields.sort((x, y) => (x.name < y.name ? -1 : 1)) });
  }
  return out;
}

/** What the text may do with one attribute of a note. */
type AttributeStanding =
  | { kind: "from_text"; held: (string | null)[] } // every version was computed from a text (null: a version that removed it)
  | { kind: "not_from_text" } // some version was set otherwise, or nothing says
  | { kind: "never_made" } // no stamp of a value, and no removal of a row
  | { kind: "removed"; byText: boolean }; // the row is gone: what its last removal says

/** Read from the stamps alone: the removal of a row is what its `*` shows. */
async function attributeStanding(workspaceId: string, noteId: string, key: string): Promise<AttributeStanding> {
  const row = `${noteId}/${key}`;
  const life = await readUnit(workspaceId, { table: "node_attributes", row, field: "*" });
  const last = life && winnerOf(life);
  if (last?.deleted) return { kind: "removed", byText: isTextSource(sourceSaid(last)) };
  const unit = await readUnit(workspaceId, { table: "node_attributes", row, field: "value" });
  if (!unit) return { kind: "never_made" };
  if (!(await allFromText(workspaceId, row, unit))) return { kind: "not_from_text" };
  return { kind: "from_text", held: unit.map((c) => (!c.deleted && typeof c.value === "string" ? c.value : null)) };
}

/** The note's attributes a text decides, each with the values held of it here (null: removed). `named`: the keys the text being kept gives; with them the
 *  answer also has those the note does not hold now, when they were never made or a text removed them (one a person removed, or whose removal names no
 *  source, stays removed). `contestedOnly`: only those holding more than one version (an equal value too). */
export async function textAttributes(workspaceId: string, noteId: string, { contestedOnly, named = [] }: { contestedOnly: boolean; named?: readonly string[] }): Promise<Array<{ key: string; held: (string | null)[] }>> {
  // after a save only the heads are looked at (a small table); a choice looks through the stamps for every attribute a text wrote
  const rows = contestedOnly
    ? (await headAddresses(workspaceId, [noteId])).filter((a) => a.table === "node_attributes").map((a) => a.row)
    : await textMarkedRows(workspaceId, "node_attributes", `${noteId}/`);
  const keys = [...new Set([...rows.map((row) => keyOf({ row })), ...named])].filter((key) => !isSystemAttr(key));
  const out: Array<{ key: string; held: (string | null)[] }> = [];
  for (const key of keys.sort()) {
    const standing = await attributeStanding(workspaceId, noteId, key);
    switch (standing.kind) {
      case "from_text":
        if (!contestedOnly || standing.held.length > 1) out.push({ key, held: standing.held });
        break;
      case "removed":
        if (!contestedOnly && standing.byText) out.push({ key, held: [null] });
        break;
      case "never_made":
        if (!contestedOnly) out.push({ key, held: [null] });
        break;
      case "not_from_text":
        break;
    }
  }
  return out;
}

/** The source a cell's stamp names (`meta.source`), when it is one this code knows. */
function sourceSaid(cell: Cell): string | null {
  const said = (cell.meta as { source?: unknown } | undefined)?.source;
  return typeof said === "string" && STAMPED_ATTRIBUTE_SOURCES.includes(said) ? said : null;
}

/** Inside a person's mutate(), after the attribute was written as the text gives it: stamped once more with that value, so every other version of it ends, also
 *  when the write left the row as it was (no stamp of its own). The stamp says the text's source. */
export async function endAttributeHeads(workspaceId: string, noteId: string, key: string, { value, source }: { value: string; source: string }): Promise<void> {
  await sql`SELECT sync_stamp_put_over(${workspaceId}::uuid, 'node_attributes', ${`${noteId}/${key}`}, 'value', false, sync_stamp_current(${workspaceId}::uuid),
                                       ${value}, true, jsonb_build_object('source', ${source}::text))`.execute(db);
}

/** Inside a mutate() whose stamp is a person's: every conflicted unit of `noteId` is written again with the value this device shows, so the other heads go here and,
 *  by the exchange, on every device (the new stamp has seen them). Nothing the note shows changes. Returns how many units it wrote and in which parts (kept 0:
 *  nothing to choose; decided here, under the caller's lock, so what the caller records is what was done). When the body is among them and the caller gives
 *  `keepBody`, that writes the body first (the text it shows, which is not the winning head's while its heads stand as a view); a unit it ended holds no
 *  other head any more and is not written again. */
export async function keepShownVersions(workspaceId: string, noteId: string, { mergedBodies, keepBody }: MergedBodies & { keepBody?: () => Promise<void> } = {}): Promise<{ kept: number; parts: NoteConflictPart[] }> {
  const units = (await conflictedUnits(workspaceId, [noteId], { mergedBodies })).get(noteId)?.units ?? [];
  // the person has decided: these writes end every version, also one whose words they do not hold (migration 325; an ordinary save keeps such a one)
  await setDeciding("on");
  if (keepBody && units.some((a) => a.table === "content_nodes" && a.field === "body")) await keepBody();
  for (const a of units) await writeWinnerAgain(workspaceId, a);
  await setDeciding("off");
  return { kept: units.length, parts: [...new Set(units.map((u) => partOf(u.table, u.field)))].sort() };
}

/** For the rest of this transaction, or until set "off": the writes that follow are a person's choice between versions (read by sync_stamp_put_over). */
async function setDeciding(to: "on" | "off"): Promise<void> {
  await sql`SELECT set_config('onden.stamp_resolve', ${to}, true)`.execute(db);
}

/** The writes held beside what a note's title and body units show, each named by the write it is (one save of the title and the text is one write), with
 *  what it holds of each (absent: the same there as what is shown). A merged body has none. */
export async function versionsWaiting(workspaceId: string, noteId: string, opts: MergedBodies = {}): Promise<{ title?: string; body?: string }[]> {
  const out = new Map<string, { title?: string; body?: string }>();
  for (const a of (await conflictedUnits(workspaceId, [noteId], opts)).get(noteId)?.units ?? []) {
    if (a.table !== "content_nodes" || (a.field !== "title" && a.field !== "body")) continue;
    const unit = (await readUnit(workspaceId, a))!;
    for (const h of conflictsOf(shownHeads(a, unit))) {
      if (typeof h.value !== "string") continue;
      const key = `${h.stamp.origin}:${h.stamp.seq}`;
      const version = out.get(key) ?? {};
      version[a.field] = h.value;
      out.set(key, version);
    }
  }
  return [...out].sort(([x], [y]) => (x < y ? -1 : 1)).map(([, v]) => v);
}

/**
 * The versions of the note's body held beside the one it stores, as the SHA-256 of each text. THE answer to what a save left standing, so to what it ended: the
 * database decides it (sync_stamp_put_over, spine/stampedMerge/README 「一次存檔結束哪些版本」), and a caller asks here after the write and does not work it
 * out again. Ended: the texts held before the write that are neither here nor the stored body. By text, because a kept version may be written again under
 * another stamp.
 */
export async function versionsBeside(workspaceId: string, noteId: string): Promise<Set<string>> {
  const rows = await sql<{ value: string }>`SELECT value FROM sync_stamp_heads WHERE workspace_id = ${workspaceId}::uuid AND table_name = 'content_nodes'
    AND row_key = ${noteId} AND field = 'body' AND NOT deleted AND value IS NOT NULL`.execute(db);
  return new Set(rows.rows.map((r) => sha256Hex(r.value)));
}

/** Unit `a`, when it holds a head whose content differs from its winner's, written again with the winner's value by the transaction's stamp: the other heads
 *  go. Nothing the unit stores changes. */
async function writeWinnerAgain(workspaceId: string, a: Address): Promise<void> {
  const unit = await readUnit(workspaceId, a);
  if (!unit || conflictsOf(shownHeads(a, unit)).length === 0) return;
  const win = winnerOf(unit);
  // the value as the stamps name it (a text, or nothing): what sync_stamp_put_over compares a genesis head and an old value against
  const shown = typeof win.value === "string" ? win.value : null;
  const source = a.table === "node_attributes" ? await keptSource(workspaceId, a, unit) : null;
  await sql`SELECT sync_stamp_put_over(${workspaceId}::uuid, ${a.table}, ${a.row}, ${a.field}, ${win.deleted}, sync_stamp_current(${workspaceId}::uuid),
                                       ${shown}, ${shown !== null || win.deleted}, ${source === null ? null : JSON.stringify({ source })}::jsonb)`.execute(db);
}

/** The source the new stamp of a kept attribute names (null: none, which counts as a person's). Choosing a version does not set the value anew, so it is the
 *  source of the write kept; but when a version still held gives that same value and no text computed it, a person set it too, and it stays theirs: a later
 *  choice never hands it to the text. */
async function keptSource(workspaceId: string, a: Address, unit: Unit): Promise<string | null> {
  const win = winnerOf(unit);
  const held = shownHeads(a, unit);
  const differing = conflictsOf(held);
  const named = await writeSources(workspaceId, a.table, a.row);
  const sourceOf = (c: Cell): string | null => {
    const said = named.get(stampKey(c.stamp));
    return said !== undefined && STAMPED_ATTRIBUTE_SOURCES.includes(said) ? said : null;
  };
  const byPerson = held.filter((c) => sameGeneration(c, win) && !c.valueless && !differing.includes(c)).map(sourceOf).filter((s) => !isTextSource(s));
  return byPerson.length > 0 ? byPerson.find((s) => s !== null) ?? null : sourceOf(win);
}

/** Inside a person's save over a merged view, for a unit of the note whose stored value the save left as it was: `"body"` when its text is exactly the stored
 *  body (the winning head's: the person took out what only the other head had), `"anchors"` when the anchors moved onto the saved text are the ones stored.
 *  Writing a value that is already stored writes no stamp, so that save alone would leave the unit's heads standing (the body: the note shows the merge
 *  again; the anchors: the note is listed as two versions of one text). This writes the unit again with its stored value, by the save's stamp, which has seen
 *  every head (they go); a unit that holds no other head any more is not written. Call it for the body before the body's derived state, which then reads
 *  the stored text as shown; for the anchors after the anchors moved. A stamp that is not a person's is refused by the database (ON001), as for any write over
 *  two heads. */
export async function endHeadsOverStoredValue(workspaceId: string, noteId: string, unit: "body" | "anchors"): Promise<void> {
  await writeWinnerAgain(workspaceId, unit === "body"
    ? { table: "content_nodes", row: noteId, field: "body" }
    : { table: "note_anchor_places", row: noteId, field: "places" });
}
