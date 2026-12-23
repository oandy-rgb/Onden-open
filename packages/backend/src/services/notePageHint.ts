// How a model reading a note's text learns that it can look at the note's pages (the getNotePage tool,
// services/agentTools/getNotePage.ts): a figure, a table or the person's handwriting is not in any extracted text. getNode's
// pdf_note (agentTools/pdfNoteSummary.ts) and the harness's note blocks (harness/scope.ts) both say it in these words.
// Kept apart from agentTools/ so the harness can read it without importing the tool registry.

import { NOTE_PAGES_ATTR } from "@onden/markdown/contract";
import { notePagesOf, summarizeNotePages } from "@onden/markdown/note-pages";
import { storedAttributesForJob } from "./attributeChange.js";

const PDF_URL_ATTR = "pdf_url";
const KEYS = [NOTE_PAGES_ATTR, PDF_URL_ATTR];

/** The sentence: with the note's id where the reader does not see it (a harness block), without it where it does (getNode). */
export const notePageHint = (nodeId?: string): string =>
  `To look at page N as a picture, with the handwriting and text boxes on it, call getNotePage({ nodeId: ${nodeId ? `"${nodeId}"` : "<this note's id>"}, page: N }).`;

/** For the notes of `ids` that have pages (a PDF note, a note with a page list): one line for a model reading the note's text
 *  — how many pages and how to look at one. Reads no policy: only ids the caller may already send to a model. */
export async function notePageLines(workspaceId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const lines = new Map<string, string>();
  // A turn holds at most 20 notes (harness/scope.ts SCOPE_NOTE_LIMIT): one small read each, through the shared reader of stored attributes.
  for (const id of new Set(ids)) {
    const attrs = new Map((await storedAttributesForJob(workspaceId, id, KEYS)).map((r) => [r.key, r.value]));
    const pages = notePagesOf({ note_pages: attrs.get(NOTE_PAGES_ATTR), pdf_url: attrs.get(PDF_URL_ATTR) });
    if (pages) lines.set(id, `[This note has ${summarizeNotePages(pages)}. ${notePageHint(id)}]`);
  }
  return lines;
}
