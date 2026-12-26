// The server's read for 「這則筆記有哪些手寫頁」: the stored attributes and tab records @onden/markdown noteHandwriting decides
// from. Who may read a note is the caller's to decide first (these are the ids it already chose).

import { NOTE_HANDWRITING_ATTRS } from "@onden/markdown/contract";
import { noteHandwriting, type NoteHandwritingSource } from "@onden/markdown/ink";
import { PAGE_STICKERS_ATTRIBUTE } from "@onden/markdown/page-images";
import { db } from "../dbKysely.js";
import { viewRecordsOfMany } from "./functionRefs.js";

/** What each of `ids` that holds any handwriting attribute stores of it. */
export async function handwritingSourcesOf(workspaceId: string, ids: readonly string[]): Promise<Map<string, NoteHandwritingSource>> {
  const out = new Map<string, NoteHandwritingSource>();
  if (ids.length === 0) return out;
  const rows = await db.selectFrom("node_attributes").select(["node_id", "key", "value"])
    .where("workspace_id", "=", workspaceId).where("node_id", "in", [...ids]).where("key", "in", [...NOTE_HANDWRITING_ATTRS]).execute();
  for (const row of rows) out.set(String(row.node_id), { ...out.get(String(row.node_id)), [row.key]: row.value });
  // The tab records only matter for a note whose pages are listed.
  const listed = [...out].filter(([, source]) => source.note_pages != null).map(([id]) => id);
  for (const [id, views] of await viewRecordsOfMany("note", workspaceId, listed)) out.set(id, { ...out.get(id), views });
  for (const id of await cardedBoards(workspaceId, listed)) out.set(id, { ...out.get(id), board: true });
  return out;
}

/** Those of `ids` with cards on their whiteboard: its tab shows without a stored record. (The retired board kind is converted
 *  on the server, so none is left to ask about.) */
async function cardedBoards(workspaceId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const carded = await db.selectFrom("node_positions").select("surface").distinct()
    .where("workspace_id", "=", workspaceId).where("surface", "in", ids).execute();
  return carded.map((r) => String(r.surface));
}

/** The own handwriting of each of `ids` that has some, as one drawing value. */
export async function noteHandwritingOf(workspaceId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [id, source] of await handwritingSourcesOf(workspaceId, ids)) {
    const drawing = noteHandwriting(source);
    if (drawing !== null) out.set(id, drawing);
  }
  return out;
}

/** The stored placed stickers (`page_stickers`) of those notes. */
export async function pageStickerRows(workspaceId: string, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.selectFrom("node_attributes").select(["node_id", "value"])
    .where("workspace_id", "=", workspaceId).where("node_id", "in", [...ids]).where("key", "=", PAGE_STICKERS_ATTRIBUTE).execute();
  return new Map(rows.map((r) => [String(r.node_id), r.value ?? ""]));
}
