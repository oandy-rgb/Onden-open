// The text of a note's PDF pages as this device writes it: `pdf_lines` (each page's lines with where they are, the one format a file's
// text layer and text recognition both give, @onden/markdown/note-pages pdfLines) and `pdf_text`, derived from it (pdfTextsFromLines)
// and written right after it, so search, the semantic index and an agent read a recognised page's text as they read any other. Every
// write of a page's text goes through here: a PDF added to a note's pages (pdfNote.ts), a scanned page recognised (ocr.ts), a page
// deleted and its undo (modules/handwriting/pageLayers.ts).
//
// Each write is made from the values as they are when it starts (read, then set), like the other page layers' takes.

import { PDF_LINES_ATTR, PDF_TEXT_ATTR, PDF_TEXT_CHAR_LIMIT } from "@onden/markdown/contract";
import { clampPdfLines, decodePdfLines, encodePdfLines, pdfTextsFromLines, type PdfLinesByPage } from "@onden/markdown/note-pages";
import { propertyWriter, reads } from "../data";

/** A stored `pdf_text` as its entries ({} for none or a value that is not a page map). */
function storedPageTexts(value: string | null): Record<string, string> {
  try {
    const parsed: unknown = value ? JSON.parse(value) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, string> : {};
  } catch { return {}; }
}

/** The note's PDF page text as stored: the lines by page, and the plain texts by page (a note made before `pdf_lines` has texts for
 *  pages that have no lines). */
export type StoredPdfPageText = { lines: PdfLinesByPage; texts: Record<string, string> };

/** Reads the note's PDF page text. Rejects when it cannot be read (or, with `fallback: false`, when the server does not answer
 *  and no local attribute write is queued, preventing a read-modify-write from clobbering another device's text with an empty mirror). */
export async function readPdfPageText(nodeId: string, opts?: { fallback?: boolean }): Promise<StoredPdfPageText> {
  const stored = await reads.notes.attributeValues(nodeId, [PDF_LINES_ATTR, PDF_TEXT_ATTR] as const, opts);
  return { lines: decodePdfLines(stored[PDF_LINES_ATTR]), texts: storedPageTexts(stored[PDF_TEXT_ATTR]) };
}

/** Writes the parts of `next` that changed: `pdf_lines` first, then `pdf_text` (made from it). */
async function write(nodeId: string, next: Partial<StoredPdfPageText>): Promise<void> {
  if (next.lines) await propertyWriter.set(nodeId, PDF_LINES_ATTR, encodePdfLines(next.lines));
  if (next.texts) await propertyWriter.set(nodeId, PDF_TEXT_ATTR, JSON.stringify(next.texts));
}

/** Characters of text in `texts`, leaving out the pages `except`. */
const charsOf = (texts: Readonly<Record<string, string>>, except: ReadonlySet<string>): number =>
  Object.entries(texts).reduce((total, [key, text]) => total + (except.has(key) ? 0 : text.length), 0);

/** Adds the lines of `pages` (page key → lines) to the note's PDF page text, and their plain text to `pdf_text`; a page already
 *  there is replaced. Within PDF_TEXT_CHAR_LIMIT characters with what the note already holds: the page that crosses it keeps the lines
 *  that fit; a page none of whose lines fit, and the pages after it, are kept as read but not stored (`unstored`, no lines), so they
 *  are not read again. When the note is then full, the pages `unreadIfFull` names (pages still to read, not read) are kept as not
 *  stored too, in the same write: nothing more could be kept, so they are never read (a page freed later is not read again either).
 *  Resolves what was written (as kept) and whether the note is now full (something was not stored). Nothing is written when `pages`
 *  is empty. Rejects when a read or a write does. */
export async function addPdfPageLines(nodeId: string, pages: Readonly<PdfLinesByPage>, { unreadIfFull = [] }: { unreadIfFull?: readonly string[] } = {}): Promise<{ added: PdfLinesByPage; full: boolean }> {
  const keys = Object.keys(pages);
  if (keys.length === 0) return { added: {}, full: false };
  const stored = await readPdfPageText(nodeId, { fallback: false });
  const room = PDF_TEXT_CHAR_LIMIT - charsOf(stored.texts, new Set(keys));
  const { pages: kept, full } = clampPdfLines(Object.entries(pages), room);
  const added: PdfLinesByPage = { ...kept };
  for (const [key, page] of Object.entries(pages)) if (!(key in added)) added[key] = { source: page.source, lines: [], unstored: true };
  // Never read, so where their text would come from is not known: "pdf" (the source of an unstored page says nothing about its text).
  if (full) for (const key of unreadIfFull) if (!(key in added)) added[key] = { source: "pdf", lines: [], unstored: true };
  const texts = { ...stored.texts };
  for (const key of Object.keys(added)) delete texts[key];
  await write(nodeId, { lines: { ...stored.lines, ...added }, texts: { ...texts, ...pdfTextsFromLines(added) } });
  return { added, full };
}

/** Takes the text of page `key` out of the note's `pdf_lines` and `pdf_text` (a page deleted). Resolves what puts it back (into the
 *  values as they are then); null when the note keeps no text for that page (nothing written). Rejects when the values cannot be read. */
export async function takePdfPageText(nodeId: string, key: string): Promise<(() => void) | null> {
  const stored = await readPdfPageText(nodeId);
  const line = stored.lines[key], text = stored.texts[key];
  if (line === undefined && text === undefined) return null;
  const { [key]: _line, ...lines } = stored.lines;
  const { [key]: _text, ...texts } = stored.texts;
  await write(nodeId, { ...(line === undefined ? {} : { lines }), ...(text === undefined ? {} : { texts }) });
  return () => {
    void readPdfPageText(nodeId)
      .then((now) => write(nodeId, {
        ...(line === undefined ? {} : { lines: { ...now.lines, [key]: line } }),
        ...(text === undefined ? {} : { texts: { ...now.texts, [key]: text } }),
      }))
      .catch(() => undefined);
  };
}
