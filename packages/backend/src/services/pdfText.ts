// The text of a note's PDF pages (attribute `pdf_text`, `{ [pageKey]: text }`): hidden, never the body. A note made from a PDF writes it
// (frontend lib/pdf/pdfNote.ts). What reads it in code — the semantic index, getNode for an agent, a search result's snippet — goes
// through here, and so do the SQL pieces the server's text search uses (services/textSearch.ts, nodeSearch.ts).

import { NOTE_PAGES_ATTR, PDF_LINES_ATTR, PDF_TEXT_ATTR } from "@onden/markdown/contract";
import { decodePdfLines, type PdfLinesByPage } from "@onden/markdown/note-pages";
import { db } from "../dbKysely.js";

function pageTexts(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
    return Object.values(parsed).filter((text): text is string => typeof text === "string");
  } catch {
    return [];
  }
}

/** The page texts of a stored `pdf_text` value as one text, a page per line; "" for no text or a value that is not a page map. */
export const pdfTextPlain = (value: string | null | undefined): string => pageTexts(value).join("\n");

/** How many pages a stored `pdf_text` value has text for. */
export const pdfTextPageCount = (value: string | null | undefined): number => pageTexts(value).length;

/** SQL: the plain text of a `pdf_text` row `pt`. `pdf_text_plain` is migration 245's database function, which reads a stored value
 *  (a map of page texts, systemAttributes.ts) as pdfTextPlain does: the page texts, one per line; '' for a value that is not a JSON
 *  object. Never NULL. Both search indexes are on this expression, so a test written over it exactly can use them. */
export const PDF_TEXT_PLAIN_SQL = "pdf_text_plain(pt.value)";

/** SQL: `alias` is a note whose PDF text satisfies `holds` (a search engine's test, written over PDF_TEXT_PLAIN_SQL). The sub-select is
 *  uncorrelated, so it runs once for the statement and the note is found by id. It is not narrowed by workspace or visibility: the
 *  caller's WHERE on the note (workspace, live, read scope) does that. */
export function noteWithPdfTextSql(alias: string, holds: string): string {
  return `${alias}.id = ANY(ARRAY(SELECT pt.node_id FROM node_attributes pt WHERE pt.key = '${PDF_TEXT_ATTR}' AND ${holds}))`;
}

/** SQL: the stored `pdf_text` value of the note `alias` (NULL for none), for a search result's snippet (read with pdfTextPlain). */
export const pdfTextValueSql = (alias: string): string =>
  `(SELECT pt.value FROM node_attributes pt WHERE pt.node_id = ${alias}.id AND pt.key = '${PDF_TEXT_ATTR}')`;

/** A note's PDF text as one text, read inside the caller's transaction when there is one ("" when it has none). */
export async function pdfTextOf(workspaceId: string, nodeId: string): Promise<string> {
  const row = await db.selectFrom("node_attributes").select("value")
    .where("workspace_id", "=", workspaceId).where("node_id", "=", nodeId).where("key", "=", PDF_TEXT_ATTR).executeTakeFirst();
  return pdfTextPlain(row?.value);
}

/** The attributes that say whether these notes are PDFs and where their text is (`pdf_url`, `note_pages`, `pdf_text`, and `pdf_lines`,
 *  whose pages say which text was recognised on a scan: pdfNoteSummary tells a model so), by note id,
 *  read inside the caller's transaction when there is one. Reads no policy: only ids the caller may already read belong here.
 *  services/noteTextForAi.ts reads them for a model. */
export async function pdfAttributesOf(workspaceId: string, nodeIds: readonly string[]): Promise<Map<string, Array<{ key: string; value: string }>>> {
  const byNote = new Map<string, Array<{ key: string; value: string }>>();
  if (!nodeIds.length) return byNote;
  const rows = await db.selectFrom("node_attributes").select(["node_id", "key", "value"])
    .where("workspace_id", "=", workspaceId).where("node_id", "in", [...nodeIds])
    .where("key", "in", ["pdf_url", NOTE_PAGES_ATTR, PDF_TEXT_ATTR, PDF_LINES_ATTR]).execute();
  for (const row of rows) {
    const id = String(row.node_id);
    byNote.set(id, [...(byNote.get(id) ?? []), { key: row.key, value: row.value }]);
  }
  return byNote;
}

/** The `pdf_lines` of the notes among `ids` that keep them (their pages' lines with where they are, @onden/markdown pdfLines.ts), by
 *  note id; read inside the caller's transaction when there is one. */
export async function pdfLinesOf(workspaceId: string, ids: readonly string[]): Promise<Map<string, PdfLinesByPage>> {
  if (ids.length === 0) return new Map();
  const rows = await db.selectFrom("node_attributes").select(["node_id", "value"])
    .where("workspace_id", "=", workspaceId).where("node_id", "in", [...ids]).where("key", "=", PDF_LINES_ATTR).execute();
  return new Map(rows.map((row) => [String(row.node_id), decodePdfLines(row.value)]));
}
