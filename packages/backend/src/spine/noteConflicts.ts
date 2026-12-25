// A note whose units hold two versions nobody has chosen between (two devices changed the same note without seeing each other): which notes, and a person's choice of
// the version this device shows, which ends the conflict on every device the choice reaches. The one definition of "two versions" is the merge core's (stampedMerge
// unit.ts conflictsOf): what a list shows as a conflict is exactly what refuses a system or AI write (migration 262 sync_stamp_put_over, ON001), with one exception:
// the row's `*`, which this list does not read (below) but the database still refuses a system write over when it holds another head of the same generation (two
// nodes deleted and made it in one generation without seeing each other).
//
// Covered: the note's own row (content_nodes: title, text, place, …; its JSON keys) and its anchors unit (note_anchor_places). Units of other tables keyed on the note
// (attributes, positions, tags) are not looked at here. The row's `*` is not read: it holds the row's life events (its creations and deletes), not a value anyone
// chooses between (permanent-delete redesign §2.2). conflictsOf counts only the heads of the generation the unit shows: every stamp carries its generation (migration
// 262), so a write of an earlier generation, which the merge keeps but never shows on a later one, is never a second version (stampedMerge README 「刪除之後再建立」).
//
// A body whose heads merged cleanly (the note shows them merged, services/shownBody.ts kind 'merged') is not a conflict: `spine/` may not read that projection
// (guards/shownBodyNeverTravels), so the caller reads which notes have one and names them (`mergedBodies`); their body unit and anchors unit (carried onto the
// merged text by the same merge) are left out. Their other units (a title both renamed) still count.
//
// Contract:
//   conflictedNotes(ws, notes?, { mergedBodies? })  → Map<note id, parts>   which notes (all, or among `notes`) hold a conflict, and in which parts
//   keepShownVersions(ws, note, { mergedBodies?, keepBody? }) → { kept, parts }   inside a person's mutate(): every conflicted unit of the note is written again with
//                                                         the value it shows, by the transaction's stamp, which has seen every head (they go); a stamp that is not a
//                                                         person's is refused by the database (ON001), as for any write over a conflict. The body shows more than
//                                                         its winning head while it holds a projection: `keepBody` (the caller's) writes that text first, as the
//                                                         person's save, and the body and anchors units it ended are not written again here
//                                                         A save of a body keeps a version whose words it did not hold (migration 325); this choice keeps none
//   endHeadsOverStoredValue(ws, note, "body"|"anchors")   inside a person's save over a merged view, when that unit's value did not change: the body unit
//                                                         (its text is the stored body) or the anchors unit (the anchors moved onto the saved text are the
//                                                         stored ones) is written again with its stored value by the save's stamp, so its heads end
// Example: const parts = (await conflictedNotes(ws, [id])).get(id);  // ["text"] → the body's places differ between two devices
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { isUuid } from "@onden/markdown";
import { sha256Hex } from "../utils.js";
import type { NoteConflictPart } from "@onden/contract";
import { conflictsOf, readUnit, shownHeads, winnerOf } from "./stampedMerge/index.js";

/** The tables whose units a note's conflict is read from, each keyed on the note's id. */
const NOTE_TABLES = ["content_nodes", "content_nodes.tag_schema", "note_anchor_places"] as const;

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
       ${notes ? sql`AND h.row_key = ANY(${[...notes]}::text[])` : sql``}
     ORDER BY 1, 2, 3`.execute(db);
  // every unit of these tables is keyed on a note id; a key that is not one (a head nobody's write could leave) is not a note's conflict, and is not read as one
  return rows.rows.filter((r) => isUuid(r.row_key)).map((r) => ({ table: r.table_name, row: r.row_key, field: r.field }));
}

/** The notes whose body heads merged cleanly (the caller reads them from the projection, which spine may not read). */
type MergedBodies = { mergedBodies?: ReadonlySet<string> };

/** The body unit and the anchors unit: what a merged view stands for. */
const isBodyUnit = (a: Address) => (a.table === "content_nodes" && a.field === "body") || a.table === "note_anchor_places";

/** The conflicted units of each note, by the merge core's own definition; a merged body (and its anchors) is none. */
async function conflictedUnits(workspaceId: string, notes?: readonly string[], { mergedBodies }: MergedBodies = {}): Promise<Map<string, Address[]>> {
  const out = new Map<string, Address[]>();
  for (const a of await headAddresses(workspaceId, notes)) {
    if (mergedBodies?.has(a.row) && isBodyUnit(a)) continue;
    const unit = await readUnit(workspaceId, a);
    if (!unit || conflictsOf(shownHeads(a, unit)).length === 0) continue;
    out.set(a.row, [...(out.get(a.row) ?? []), a]);
  }
  return out;
}

/** The notes (all of the workspace's, or among `notes`) that hold two versions nobody has chosen between, each with the parts they differ in (sorted, distinct).
 *  Whether the reader may see a note is not decided here (services/noteConflicts.ts filters by the read policy). */
export async function conflictedNotes(workspaceId: string, notes?: readonly string[], opts: MergedBodies = {}): Promise<Map<string, NoteConflictPart[]>> {
  const out = new Map<string, NoteConflictPart[]>();
  for (const [note, units] of await conflictedUnits(workspaceId, notes, opts)) {
    out.set(note, [...new Set(units.map((u) => partOf(u.table, u.field)))].sort());
  }
  return out;
}

/** Inside a mutate() whose stamp is a person's: every conflicted unit of `noteId` is written again with the value this device shows, so the other heads go here and,
 *  by the exchange, on every device (the new stamp has seen them). Nothing the note shows changes. Returns how many units it wrote and in which parts (kept 0:
 *  nothing to choose; decided here, under the caller's lock, so what the caller records is what was done). When the body is among them and the caller gives
 *  `keepBody`, that writes the body first (the text it shows, which is not the winning head's while its heads stand as a view); a unit it ended holds no
 *  other head any more and is not written again. */
export async function keepShownVersions(workspaceId: string, noteId: string, { mergedBodies, keepBody }: MergedBodies & { keepBody?: () => Promise<void> } = {}): Promise<{ kept: number; parts: NoteConflictPart[] }> {
  const units = (await conflictedUnits(workspaceId, [noteId], { mergedBodies })).get(noteId) ?? [];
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
  await sql`SELECT sync_stamp_put_over(${workspaceId}::uuid, ${a.table}, ${a.row}, ${a.field}, ${win.deleted}, sync_stamp_current(${workspaceId}::uuid),
                                       ${shown}, ${shown !== null || win.deleted})`.execute(db);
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
