// The text of a note's PDF pages WITH where it is: the hidden `pdf_lines` attribute (PDF_LINES_ATTR), one format for both sources.
//
//   { [pageKey]: { source: "pdf" | "ocr", lines: [{ text, box: [x, y, w, h] }], engine?, confidence? } }
//
// `source: "pdf"`: the lines were put together from the file's own text layer (pdf.js text items); `"ocr"`: the page had no text and
// its lines were recognised from its picture (frontend lib/pdf/ocr.ts), so they may be wrong. A page that was read and holds no text
// (a picture, a blank page) keeps an entry with no lines: it is not read again. A box is in the page's own units, the page book's —
// 1000 wide, top-left origin, the page as it is shown (rotation applied) — the units a quoted area (`ink=page@x,y,w,h`, inkRegion.ts)
// is written in, so a line and an area compare directly.
//
// `pdf_text` (`{ [pageKey]: text }`) stays the plain text every reader already reads (search, the semantic index, an agent's getNode):
// it is DERIVED from `pdf_lines` (pdfTextsFromLines) and written together with it. Nothing else writes a page's text in two forms.
// Both are capped together at PDF_TEXT_CHAR_LIMIT characters of text (clampPdfLines). Two devices' saves merge page by page
// (mergePdfLines, mergePdfTexts).

import { LONE_SURROGATE } from "./noteLimits.js";
import { PDF_TEXT_CHAR_LIMIT } from "./sharedContract.js";

/** `text`, read out of a file, as a database can hold it: no U+0000 (dropped) and no lone surrogate (U+FFFD instead). Such a
 *  character means nothing there and no person can take it out; in what a person writes it is refused instead (noteLimits.ts). */
export const storablePdfText = (text: string): string => text.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\ufffd");

/** One line of a page: its text and its box `[x, y, w, h]` in page units (1000 wide, top-left). */
export type PdfLine = { text: string; box: [number, number, number, number] };
/** Where a page's lines came from: the file's text layer, or text recognition of the page's picture. */
type PdfLinesSource = "pdf" | "ocr";
/** A page's lines. `engine`: what recognised them (only for "ocr"); `confidence`: its mean confidence, 0–100 (only for "ocr").
 *  `unstored`: the page was read, but the note already held as much text as it may (PDF_TEXT_CHAR_LIMIT), so its lines were not
 *  kept (`lines` is empty); it is not read again. */
export type PdfPageLines = { source: PdfLinesSource; lines: PdfLine[]; engine?: string; confidence?: number; unstored?: true };
/** The `pdf_lines` value, decoded: a page key → that page's lines. */
export type PdfLinesByPage = Record<string, PdfPageLines>;

/** A stored `pdf_lines` value may be at most this long (a PDF's text is capped at PDF_TEXT_CHAR_LIMIT characters; a line's box and
 *  the JSON around it are a few dozen more). The server refuses a longer one (services/systemAttributes.ts). */
const PDF_LINES_MAX_BYTES = 4_000_000;

const isBox = (box: unknown): box is [number, number, number, number] =>
  Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === "number" && Number.isFinite(n));
const isLine = (line: unknown): line is PdfLine =>
  !!line && typeof line === "object" && typeof (line as PdfLine).text === "string" && isBox((line as PdfLine).box);
function isPageLines(page: unknown): page is PdfPageLines {
  if (!page || typeof page !== "object" || Array.isArray(page)) return false;
  const p = page as PdfPageLines;
  return (p.source === "pdf" || p.source === "ocr") && Array.isArray(p.lines) && p.lines.every(isLine)
    && (p.engine === undefined || typeof p.engine === "string") && (p.confidence === undefined || (typeof p.confidence === "number" && Number.isFinite(p.confidence)))
    && (p.unstored === undefined || (p.unstored === true && p.lines.length === 0));
}

/** Whether `value` is a `pdf_lines` value this version writes: "" (none), or a JSON object of pages, every page well formed, within
 *  PDF_LINES_MAX_BYTES. The server's check of a write. */
export function isPdfLinesValue(value: string): boolean {
  if (value === "") return true;
  if (value.length > PDF_LINES_MAX_BYTES) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return !!parsed && typeof parsed === "object" && !Array.isArray(parsed) && Object.values(parsed).every(isPageLines);
  } catch { return false; }
}

/** A stored `pdf_lines` value as pages ({} for none or a value that is not a page map); a page that is not well formed is left out. */
export function decodePdfLines(value: string | null | undefined): PdfLinesByPage {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, page]) => isPageLines(page))) as PdfLinesByPage;
  } catch { return {}; }
}

/** A box rounded to a tenth of a unit (a hundredth of a percent of the page: finer than any glyph), so a page of lines stays small. */
const roundBox = (box: readonly number[]): [number, number, number, number] =>
  box.map((n) => Math.round(n * 10) / 10) as [number, number, number, number];

/** The `pdf_lines` value of `pages` (boxes rounded). */
export function encodePdfLines(pages: Readonly<PdfLinesByPage>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(pages).map(([key, page]) => [key, {
    ...page,
    lines: page.lines.map((line) => ({ text: line.text, box: roundBox(line.box) })),
    ...(page.confidence === undefined ? {} : { confidence: Math.round(page.confidence) }),
  }])));
}

/** A page's plain text: its lines, one per line. */
export const pdfPageText = (page: PdfPageLines): string => page.lines.map((line) => line.text).join("\n").trim();

/** `pdf_text`'s entries for `pages`: a page key → its plain text; a page without text has no entry. The one way `pdf_text` is made
 *  from `pdf_lines`. */
export function pdfTextsFromLines(pages: Readonly<PdfLinesByPage>): Record<string, string> {
  return Object.fromEntries(Object.entries(pages).flatMap(([key, page]) => {
    const text = pdfPageText(page);
    return text ? [[key, text]] : [];
  }));
}

/** `pages` within `room` characters of text (default PDF_TEXT_CHAR_LIMIT), in the order given: the page that crosses it keeps the
 *  lines that fit (none fit: it is left out), the pages after it are left out. `full`: something was left out. */
export function clampPdfLines(pages: ReadonlyArray<readonly [string, PdfPageLines]>, room = PDF_TEXT_CHAR_LIMIT): { pages: PdfLinesByPage; full: boolean } {
  const out: PdfLinesByPage = {};
  let left = room;
  for (const [key, page] of pages) {
    if (left <= 0) return { pages: out, full: true };
    const lines: PdfLine[] = [];
    for (const line of page.lines) {
      if (line.text.length > left) { left = 0; break; }
      lines.push(line);
      left -= line.text.length;
    }
    // A page none of whose lines fit is left out (not kept as a page without text: it is read again once there is room).
    if (lines.length > 0 || page.lines.length === 0) out[key] = { ...page, lines };
    if (lines.length < page.lines.length) return { pages: out, full: true };
  }
  return { pages: out, full: false };
}

/** A stored `pdf_text` value as its entries ({} for none or a value that is not a page map). */
export function decodePdfTexts(value: string | null | undefined): Record<string, string> {
  try {
    const parsed: unknown = value ? JSON.parse(value) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return {}; }
}

/** `pages` as they are kept within `room` characters (clampPdfLines): a page none of whose lines fit is kept as read but not
 *  stored (`unstored`), so it is not read again. */
export function keptPdfLines(pages: ReadonlyArray<readonly [string, PdfPageLines]>, room = PDF_TEXT_CHAR_LIMIT): { pages: PdfLinesByPage; full: boolean } {
  const clamped = clampPdfLines(pages, room);
  const kept = Object.fromEntries(pages.map(([key, page]) => [key, clamped.pages[key] ?? { source: page.source, lines: [], unstored: true as const }]));
  return { pages: kept, full: clamped.full };
}

// ── Two saves made from the same value ─────────────────────────────────────
// Both values are merged page by page against the value the writer's save was made from, so devices reading different pages
// keep all of them, and a page one side deleted (in the base, not in its value) stays deleted. A page both sides changed
// keeps the one with more text (then the later in string order), whichever arrived last: `pdf_lines` and `pdf_text` are saved
// by separate writes, and ranking both by a page's plain text keeps them about the same version of it.

/** `stored` with the writer's changes from `base` to `incoming`, per page; the stored pages keep their order, new ones follow.
 *  `sizeOf`: a page's characters, as the limit counts them. Where the longer reading of a stored page would not fit, the stored
 *  one stays: the limit cuts from the end, so growing it would push out pages stored after it. */
function mergePages<T>(
  base: Record<string, T>, stored: Record<string, T>, incoming: Record<string, T>, textOf: (page: T) => string, sizeOf: (page: T) => number,
): Array<[string, T]> {
  const same = (a: T | undefined, b: T | undefined) => JSON.stringify(a) === JSON.stringify(b);
  const after = (a: string, b: string) => (a.length !== b.length ? a.length > b.length : a > b);
  const own = (pages: Record<string, T>, key: string): T | undefined => (Object.hasOwn(pages, key) ? pages[key] : undefined);
  const merged = [...new Set([...Object.keys(stored), ...Object.keys(incoming)])].flatMap((key) => {
    const was = own(base, key), theirs = own(stored, key), mine = own(incoming, key);
    let kept: T | undefined;
    if (same(mine, was)) kept = theirs;
    else if (same(theirs, was) || same(theirs, mine)) kept = mine;
    else if (theirs !== undefined && mine !== undefined) {
      const a = textOf(mine), b = textOf(theirs);
      kept = after(a, b) || (a === b && after(JSON.stringify(mine), JSON.stringify(theirs))) ? mine : theirs;
    }
    // Else one side deleted the page and the other changed it: the page is gone, and so is its text.
    return kept === undefined ? [] : [{ key, kept, theirs }];
  });
  // What is left once every stored page has at least the shorter of its two readings.
  let spare = merged.reduce((left, { kept, theirs }) => left - (theirs === undefined ? 0 : Math.min(sizeOf(theirs), sizeOf(kept))), PDF_TEXT_CHAR_LIMIT);
  return merged.map(({ key, kept, theirs }): [string, T] => {
    const growth = theirs === undefined ? 0 : sizeOf(kept) - sizeOf(theirs);
    if (growth <= 0) return [key, kept];
    if (growth > spare) return [key, theirs!];
    spare -= growth;
    return [key, kept];
  });
}

/** The `pdf_lines` value to store when `incoming`, made from `base` ("" = none), meets `stored`; within PDF_TEXT_CHAR_LIMIT. */
export function mergePdfLines(base: string, stored: string, incoming: string): string {
  const size = (page: PdfPageLines) => page.lines.reduce((sum, line) => sum + line.text.length, 0);
  return encodePdfLines(keptPdfLines(mergePages(decodePdfLines(base), decodePdfLines(stored), decodePdfLines(incoming), pdfPageText, size)).pages);
}

/** The same for `pdf_text`, under the same limit counted the same way (the characters of its lines). */
export function mergePdfTexts(base: string, stored: string, incoming: string): string {
  const merged = mergePages(decodePdfTexts(base), decodePdfTexts(stored), decodePdfTexts(incoming), (text) => text, (text) => text.replaceAll("\n", "").length);
  const asLines = merged.map(([key, text]) => {
    const lines = text.split("\n").map((line): PdfLine => ({ text: line, box: [0, 0, 0, 0] }));
    return [key, { source: "pdf", lines } satisfies PdfPageLines] as const;
  });
  return JSON.stringify(pdfTextsFromLines(clampPdfLines(asLines).pages));
}

// ── The text inside a quoted area ──────────────────────────────────────────
// A quoted area of a page (`![[筆記|ink=頁@x,y,w,h]]`, inkRegion.ts) is a picture; its text is read from the page's lines, the one rule
// the app, the server (an agent's note, search, the exports) and the published site share:
//   - a line counts when the area covers at least half of the line's height (a line the frame only grazes is not quoted);
//   - of a line that counts, the characters whose middle is inside the area across (the line's width shared equally among its
//     characters, as the 「劃線」 marks share it, lib/pdf/locateQuote.ts);
//   - lines in reading order (the page's), one per line; a line with nothing inside the area adds nothing.

/** An area of a page, in the page's units (1000 wide, top-left), as a quoted area names it. */
type PdfArea = { x: number; y: number; w: number; h: number };

/** The share of a line's height an area must cover for the line to count. */
const LINE_COVERED = 0.5;

/** The text of `page` inside `area`; "" when the page has no lines there (or none at all). */
export function pdfAreaText(page: PdfPageLines | null | undefined, area: PdfArea): string {
  if (!page || area.w <= 0 || area.h <= 0) return "";
  const right = area.x + area.w, bottom = area.y + area.h;
  const out: string[] = [];
  for (const { text, box: [x, y, w, h] } of page.lines) {
    const covered = Math.min(y + h, bottom) - Math.max(y, area.y);
    if (h <= 0 || covered < h * LINE_COVERED) continue;
    const chars = [...text];
    const step = w / Math.max(1, chars.length);
    const kept = chars.filter((_, i) => { const middle = x + step * (i + 0.5); return middle >= area.x && middle <= right; }).join("").trim();
    if (kept) out.push(kept);
  }
  return out.join("\n");
}

/** The first line of `pages` (in their stored order, a page's lines in reading order) that holds one of `terms` (case and full-width
 *  forms folded), with its page key and box: where a search hit in a PDF's text is, so opening the result can go to that line. Null when
 *  no line holds any. */
export function findPdfLine(pages: Readonly<PdfLinesByPage>, terms: readonly string[]): { page: string; box: PdfLine["box"] } | null {
  const fold = (text: string) => text.normalize("NFKC").toLowerCase();
  const wanted = terms.map(fold).filter(Boolean);
  if (wanted.length === 0) return null;
  for (const [page, { lines }] of Object.entries(pages)) {
    const line = lines.find((l) => { const text = fold(l.text); return wanted.some((term) => text.includes(term)); });
    if (line) return { page, box: line.box };
  }
  return null;
}
