// A note whose units hold two versions nobody has chosen between (two devices changed the same note without seeing each other): which notes, and a person's choice of
// the version this device shows, which ends the conflict on every device the choice reaches. The one definition of "two versions" is the merge core's (stampedMerge
// unit.ts conflictsOf): what a list shows as a conflict is exactly what refuses a system or AI write (migration 240 sync_stamp_put_over, ON001).
//
// Covered: the note's own row (content_nodes: title, text, place, …; its JSON keys) and its anchors unit (note_anchor_places). Units of other tables keyed on the note
// (attributes, positions, tags) are not looked at here.
//
// Contract:
//   conflictedNotes(ws, notes?)   → Map<note id, parts>   which notes (all, or among `notes`) hold a conflict, and in which parts
//   keepShownVersions(ws, note)   → { kept, parts }      inside a person's mutate(): every conflicted unit of the note is written again with the value it shows, by
//                                                         the transaction's stamp, which has seen every head (they go); a stamp that is not a person's is refused by
//                                                         the database (ON001), as for any write over a conflict
// Example: const parts = (await conflictedNotes(ws, [id])).get(id);  // ["text"] → the body's places differ between two devices
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { isUuid } from "@onden/markdown";
import type { NoteConflictPart } from "@onden/contract";
import { conflictsOf, readUnit, winnerOf } from "./stampedMerge/index.js";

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
     WHERE h.workspace_id = ${workspaceId}::uuid AND h.table_name = ANY(${[...NOTE_TABLES]}::text[])
       ${notes ? sql`AND h.row_key = ANY(${[...notes]}::text[])` : sql``}
     ORDER BY 1, 2, 3`.execute(db);
  // every unit of these tables is keyed on a note id; a key that is not one (a head nobody's write could leave) is not a note's conflict, and is not read as one
  return rows.rows.filter((r) => isUuid(r.row_key)).map((r) => ({ table: r.table_name, row: r.row_key, field: r.field }));
}

/** The conflicted units of each note, by the merge core's own definition. */
async function conflictedUnits(workspaceId: string, notes?: readonly string[]): Promise<Map<string, Address[]>> {
  const out = new Map<string, Address[]>();
  for (const a of await headAddresses(workspaceId, notes)) {
    const unit = await readUnit(workspaceId, a);
    if (!unit || conflictsOf(unit).length === 0) continue;
    out.set(a.row, [...(out.get(a.row) ?? []), a]);
  }
  return out;
}

/** The notes (all of the workspace's, or among `notes`) that hold two versions nobody has chosen between, each with the parts they differ in (sorted, distinct).
 *  Whether the reader may see a note is not decided here (services/noteConflicts.ts filters by the read policy). */
export async function conflictedNotes(workspaceId: string, notes?: readonly string[]): Promise<Map<string, NoteConflictPart[]>> {
  const out = new Map<string, NoteConflictPart[]>();
  for (const [note, units] of await conflictedUnits(workspaceId, notes)) {
    out.set(note, [...new Set(units.map((u) => partOf(u.table, u.field)))].sort());
  }
  return out;
}

/** Inside a mutate() whose stamp is a person's: every conflicted unit of `noteId` is written again with the value this device shows, so the other heads go here and,
 *  by the exchange, on every device (the new stamp has seen them). Nothing the note shows changes. Returns how many units it wrote and in which parts (kept 0:
 *  nothing to choose; decided here, under the caller's lock, so what the caller records is what was done). */
export async function keepShownVersions(workspaceId: string, noteId: string): Promise<{ kept: number; parts: NoteConflictPart[] }> {
  const units = (await conflictedUnits(workspaceId, [noteId])).get(noteId) ?? [];
  for (const a of units) {
    const unit = await readUnit(workspaceId, a);
    if (!unit) continue;
    const win = winnerOf(unit);
    // the value as the stamps name it (a text, or nothing): what sync_stamp_put_over compares a genesis head and an old value against
    const shown = typeof win.value === "string" ? win.value : null;
    await sql`SELECT sync_stamp_put_over(${workspaceId}::uuid, ${a.table}, ${a.row}, ${a.field}, ${win.deleted}, sync_stamp_current(${workspaceId}::uuid),
                                         ${shown}, ${shown !== null || win.deleted})`.execute(db);
  }
  return { kept: units.length, parts: [...new Set(units.map((u) => partOf(u.table, u.field)))].sort() };
}
