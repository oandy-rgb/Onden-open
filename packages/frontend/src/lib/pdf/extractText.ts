import { trimLineSpaces } from "../textScan";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { loadPdfCore, openPdf } from "./pdfjs";
import { cutToUnits } from "@onden/markdown";
import { PDF_TEXT_CHAR_LIMIT } from "@onden/markdown/contract";
import { INK_PAGE_UNITS } from "@onden/markdown/ink";
import { clampPdfLines, pdfPageText, storablePdfText, type PdfLine, type PdfPageLines } from "@onden/markdown/note-pages";
import { textItemsOf } from "./locateQuote";
import { linesOfItems } from "./pageLines";
// PDF text extraction for RAG. The PDF page background (PdfPageBackground) renders a
// visible text layer but never persists the text, so an uploaded paper stores
// markdown:'' and is invisible to embeddings/Ask. This module pulls the full
// text out of the SAME pdfjs getTextContent pipeline at upload time, so the
// node body — and therefore the semantic embedding (embeddings.ts embeds
// title+markdown) — actually contains the paper.
//
// The pdfjs *import* (worker, ~MB) lives here lazily; the assembly half
// (pageItemsToText / clampForEmbedding) is pure so it stays unit-testable
// without spinning up a worker.

/** The subset of a pdfjs TextItem we read. pdfjs also emits TextMarkedContent
 *  entries (no `str`); those are skipped. */
export interface PdfTextItemLike {
  str?: string;
  /** pdfjs sets this when the item ends a line (so the next item is a new line). */
  hasEOL?: boolean;
  [other: string]: unknown;
}

/** Collapse one page's getTextContent items into a text string: join runs on a
 *  line, break on hasEOL. pdfjs already orders items in reading order. */
export function pageItemsToText(items: PdfTextItemLike[]): string {
  let out = "";
  for (const item of items) {
    if (typeof item.str !== "string") continue; // marked-content marker
    out += item.str;
    if (item.hasEOL) out += "\n";
  }
  // Squash the runs of spaces/blank lines pdfjs leaves between glyph clusters.
  return storablePdfText(out)
    .replace(/[ \t]+/g, " ")
    // Spaces around line breaks (trimLineSpaces: linear on long space runs).
    .replace(/[\s\S]*/, (s) => trimLineSpaces(s))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Join per-page text with a blank line; drop empty pages (scanned/figure-only
 *  pages contribute nothing and would just be blank gaps). */
export function joinPages(pages: string[]): string {
  return pages.map((p) => p.trim()).filter(Boolean).join("\n\n").trim();
}

// Embeddings run on a small local model with a bounded context; a 40-page paper
// would blow it out and the tail would be silently truncated mid-pipeline.
// Cap the stored body at a generous size (PDF_TEXT_CHAR_LIMIT, @onden/markdown/contract: `pdf_lines` is capped by the same number).
export { PDF_TEXT_CHAR_LIMIT };

/** Clamp extracted text to the embedding-friendly limit, cutting on a paragraph
 *  boundary when possible so we don't slice a sentence in half. */
export function clampForEmbedding(text: string, limit = PDF_TEXT_CHAR_LIMIT): string {
  if (text.length <= limit) return text;
  const head = cutToUnits(text, limit);
  const lastBreak = head.lastIndexOf("\n\n");
  return (lastBreak > limit * 0.6 ? head.slice(0, lastBreak) : head).trim();
}

/** The part of a pdf.js page its text is read from. */
type TextPageLike = { getTextContent(): Promise<{ items: PdfTextItemLike[] }> };
/** ... and its lines: its viewport at scale 1 places the text on the page. */
interface PdfPageLike extends TextPageLike {
  getViewport(options: { scale: number }): { width: number; convertToViewportPoint(x: number, y: number): number[] };
}

/** A page's lines in page units (INK_PAGE_UNITS wide), from its own text layer. */
export async function pageLinesOf(page: PdfPageLike): Promise<PdfLine[]> {
  const content = await page.getTextContent();
  return linesOfItems(textItemsOf(content, page.getViewport({ scale: 1 }), INK_PAGE_UNITS));
}

/** Open a PDF, read it, close it, however the reading ends. Only the loading task can close: it owns the worker, and pdf.js's
 *  document has no destroy of its own. A file that does not open leaves a task to close too. */
async function withPdfDocument<T>(buffer: ArrayBuffer, read: (doc: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const task = openPdf(await loadPdfCore(), buffer);
  try {
    return await read(await task.promise);
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

/** Each page's text in order (index n-1 is page n), read until there are PDF_TEXT_CHAR_LIMIT characters. */
async function readPages(doc: PDFDocumentProxy): Promise<string[]> {
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    pages.push(pageItemsToText(content.items as PdfTextItemLike[]));
    // Only the first PDF_TEXT_CHAR_LIMIT characters are kept: stop reading pages once there is enough.
    if (pages.reduce((total, text) => total + text.length, 0) >= PDF_TEXT_CHAR_LIMIT) break;
  }
  return pages;
}

/** Each page's lines (index n-1 is page n; [] for a page without text), within PDF_TEXT_CHAR_LIMIT characters in all: the page
 *  that crosses the limit keeps the lines that fit, the pages after it are not read. */
async function readPageLines(doc: PDFDocumentProxy): Promise<PdfLine[][]> {
  const read: Array<readonly [string, PdfPageLines]> = [];
  let chars = 0;
  for (let n = 1; n <= doc.numPages && chars < PDF_TEXT_CHAR_LIMIT; n++) {
    const lines = await pageLinesOf(await doc.getPage(n));
    read.push([String(n), { source: "pdf", lines }]);
    chars += lines.reduce((total, line) => total + line.text.length, 0);
  }
  const { pages } = clampPdfLines(read);
  return read.map(([key]) => pages[key]?.lines ?? []);
}

/** What extraction found. "none": the PDF opened and has no text layer (a scan, or only pictures).
 *  "failed": the file could not be read at all (encrypted, damaged, the pdf.js worker did not start). */
export type PdfTextResult = { status: "text" | "none" | "failed"; text: string };

const resultOf = (text: string): PdfTextResult => ({ status: text ? "text" : "none", text });

/** Extract the full text of a PDF File. Never throws, so an upload still succeeds; the status
 *  tells a scan ("none") from a file that could not be read ("failed"). */
export async function extractPdfText(file: File | Blob): Promise<PdfTextResult> {
  try {
    return resultOf(await withPdfDocument(await file.arrayBuffer(), async (doc) => clampForEmbedding(joinPages(await readPages(doc)))));
  } catch {
    return { status: "failed", text: "" };
  }
}

/** The text of every page of a PDF File (index n-1 is page n; "" for a page without text), read while the whole stays within
 *  `limit` characters: the pages after that are "" too. Null when the file could not be read. */
export async function extractPdfTextByPage(file: File | Blob, limit: number): Promise<string[] | null> {
  try {
    return await withPdfDocument(await file.arrayBuffer(), async (doc) => {
      const pages = Array<string>(doc.numPages).fill("");
      for (let n = 1, chars = 0; n <= doc.numPages; n++) {
        const text = pageItemsToText((await (await doc.getPage(n)).getTextContent()).items as PdfTextItemLike[]);
        if ((chars += text.length) > limit) break;
        pages[n - 1] = text;
      }
      return pages;
    });
  } catch {
    return null;
  }
}

/** What per-page extraction found: `lines[n - 1]` is page n's lines (where each is on the page) and `pages[n - 1]` its text, made
 *  from them (pdfPageText: the one way a page's text is made from its lines). The statuses are extractPdfText's. */
export type PdfPageTextsResult = { status: PdfTextResult["status"]; pages: string[]; lines: PdfLine[][] };

/** The text of each page of a PDF File, with where it is (see extractPdfText; never throws). */
export async function extractPdfPageTexts(file: File | Blob): Promise<PdfPageTextsResult> {
  try {
    const lines = await withPdfDocument(await file.arrayBuffer(), readPageLines);
    const pages = lines.map((page) => pdfPageText({ source: "pdf", lines: page }));
    return { status: pages.some((text) => text.trim()) ? "text" : "none", pages, lines };
  } catch {
    return { status: "failed", pages: [], lines: [] };
  }
}
