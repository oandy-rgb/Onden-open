// What merges did not do as one side had it (spine/bodyEditMoves.ts MoveNote), for the line above a note: sent with every sync answer (services/sync/delta.ts),
// so a note says so without a request of its own, and every reader of it is told. Who has read which is the account's own (frontend lib/moveNotes.ts).
//
// Contract: moveNotesOf(ws, readable) → the notes among `readable` that have some, by id, each note once: of the merge the note shows now, and of the merges
// saved in the last DAYS days. One query over indexed rows; no note has any on most days.
// Example: delta.move_notes = await moveNotesOf(workspaceId, readableSet);
import { sql } from "kysely";
import { addDays } from "@onden/markdown";
import type { MoveNote, NoteMoveNotes } from "@onden/contract";
import { db } from "../dbKysely.js";

/** How long a saved merge is still told of. */
const DAYS = 30;

export async function moveNotesOf(workspaceId: string, readable: ReadonlySet<string>): Promise<NoteMoveNotes[]> {
  // a version's time is text of one shape (spine/versionIdentity.ts), so text order is time order (a day comes before every time in it)
  const since = addDays(new Date().toISOString().slice(0, 10), -DAYS);
  const rows = (await sql<{ note_id: string; notes: MoveNote[] }>`
    SELECT node_id::text AS note_id, move_notes AS notes, 0 AS place, NULL::text AS at FROM note_shown_bodies WHERE workspace_id = ${workspaceId}::uuid AND move_notes IS NOT NULL
    UNION ALL
    SELECT e.note_id::text, e.move_notes, 1, v.at FROM note_body_edits e JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
     WHERE e.workspace_id = ${workspaceId}::uuid AND e.move_notes IS NOT NULL AND v.at > ${since}
     ORDER BY note_id, place, at DESC`.execute(db)).rows;
  const byNote = new Map<string, Map<string, MoveNote>>();
  for (const { note_id, notes } of rows) {
    if (!readable.has(note_id)) continue;
    const of = byNote.get(note_id) ?? new Map<string, MoveNote>();
    for (const n of notes) if (!of.has(n.key)) of.set(n.key, n);
    byNote.set(note_id, of);
  }
  return [...byNote].map(([note_id, of]) => ({ note_id, notes: [...of.values()] }));
}
