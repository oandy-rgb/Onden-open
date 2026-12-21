// Where a quoted passage is on a PDF page, and which passage a drag over a page names: the two directions of one model of
// a page's text. Pure (no pdf.js, no DOM): the page's text items come in already measured (textItemsOf duck-types what
// pdf.js's getTextContent gives), in page units — the page book's units, 1000 wide, top-left origin — so the result is
// drawn in percent of the page whatever the zoom.
//
// A highlight on a PDF page stores no position (docs/architecture/proposals/pdf-highlights-as-excerpts-2026-11-17.md,
// design C): it is an excerpt — the quote and the words around it (W3C TextQuoteSelector) — and its marks on the page are
// found again here each time the page's text is read. A passage that cannot be found (a page without a text layer, a
// changed file) has no mark: null, never a guessed rectangle.
//
// Matching compares the page and the quote folded the same way (fold): compatibility forms unified (full-width and
// half-width letters and digits, ligatures), soft hyphens dropped, a hyphen that ends a line joined to the next word, and
// white space ignored (a passage across a line break of the page, Chinese text broken anywhere). A quote found more than
// once is told apart by its prefix and suffix.

import { excerptContext } from "@onden/markdown";

/** One run of text on the page: its characters and its box in page units (top-left corner, size). `eol`: the run ends a line. */
export type PageTextItem = { str: string; x: number; y: number; w: number; h: number; eol: boolean };
/** A rectangle on the page, in page units. */
export type PageRect = { x: number; y: number; w: number; h: number };
/** A passage as an excerpt stores it. */
export type PageQuote = { exact: string; prefix?: string; suffix?: string };

/** What pdf.js gives for a page's text (getTextContent) and the page's viewport at scale 1, duck-typed. */
type TextContentLike = { items: ReadonlyArray<object> };
type TextItemLike = { str?: unknown; transform?: unknown; width?: unknown; height?: unknown; hasEOL?: unknown };
type ViewportLike = { width: number; convertToViewportPoint(x: number, y: number): number[] };

/** How far above its baseline a run's box reaches, and how far below, in font sizes. */
const ASCENT = 0.85, DESCENT = 0.25;

/** The page's text runs in page units (`unitsWide`: the page's width in units). Empty runs and marked-content markers are
 *  left out; a run's box reaches from a little above its baseline (its ascent) to a little below (its descent). The box is the one
 *  the run's corners make on the page as it is shown, so a rotated page (or a run set at an angle) has its runs where they are seen. */
export function textItemsOf(content: TextContentLike, viewport: ViewportLike, unitsWide: number): PageTextItem[] {
  const k = viewport.width > 0 ? unitsWide / viewport.width : 1;
  const items: PageTextItem[] = [];
  for (const item of content.items as ReadonlyArray<TextItemLike>) {
    if (typeof item.str !== "string" || !Array.isArray(item.transform)) continue;
    if (item.str === "" && !item.hasEOL) continue;
    const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = item.transform as number[];
    const size = Math.hypot(c, d) || (typeof item.height === "number" ? item.height : 0);
    const width = typeof item.width === "number" ? item.width : 0;
    // The run's direction and its "up", as unit vectors in the PDF's own space.
    const along = Math.hypot(a, b) || 1;
    const ux = a / along, uy = b / along;
    const up = Math.hypot(c, d) || 1;
    const vx = Math.hypot(c, d) ? c / up : -uy, vy = Math.hypot(c, d) ? d / up : ux;
    const corner = (s: number, t: number) => viewport.convertToViewportPoint(e + ux * s + vx * t, f + uy * s + vy * t);
    const corners = [corner(0, -DESCENT * size), corner(width, -DESCENT * size), corner(0, ASCENT * size), corner(width, ASCENT * size)];
    const xs = corners.map((p) => p[0] ?? 0), ys = corners.map((p) => p[1] ?? 0);
    const left = Math.min(...xs), top = Math.min(...ys);
    items.push({ str: item.str, x: left * k, y: top * k, w: (Math.max(...xs) - left) * k, h: (Math.max(...ys) - top) * k, eol: item.hasEOL === true });
  }
  return items;
}

// ── The page's text, with where each character is ─────────────────────────

/** The page as one string (a line break after a run that ends a line) and, per character, the run and the place in it
 *  (null for an added line break). */
type PageString = { text: string; at: Array<{ item: number; char: number } | null> };

function pageString(items: readonly PageTextItem[]): PageString {
  let text = "";
  const at: PageString["at"] = [];
  items.forEach((item, i) => {
    for (let c = 0; c < item.str.length; c++) { text += item.str[c]; at.push({ item: i, char: c }); }
    if (item.eol) { text += "\n"; at.push(null); }
  });
  return { text, at };
}

const HYPHENS = /[-‐‑]/;

/** `text` folded for matching, and for each folded character the index in `text` it came from. */
function fold(text: string): { folded: string; from: number[] } {
  let folded = "";
  const from: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (/\s/.test(c) || c === "­") continue;
    // A hyphen that ends a line: the word goes on on the next line.
    if (HYPHENS.test(c) && /^[^\S\n]*\n/.test(text.slice(i + 1, i + 8)) && /\p{L}/u.test(text[i - 1] ?? "")) continue;
    for (const n of c.normalize("NFKC")) {
      if (/\s/.test(n)) continue;
      folded += n;
      from.push(i);
    }
  }
  return { folded, from };
}

/** How many characters `a` ends with that `b` ends with too. */
function commonTail(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}
function commonHead(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/** The rectangles that cover characters `[start, end)` of the page string: one per run touched, the part of the run's box
 *  its characters take (glyphs are taken as equally wide), runs side by side on one line joined. */
function rectsOf(items: readonly PageTextItem[], page: PageString, start: number, end: number): PageRect[] {
  const spans = new Map<number, { from: number; to: number }>();
  for (let i = start; i < end; i++) {
    const at = page.at[i];
    if (!at) continue;
    const span = spans.get(at.item);
    if (span) { span.from = Math.min(span.from, at.char); span.to = Math.max(span.to, at.char + 1); }
    else spans.set(at.item, { from: at.char, to: at.char + 1 });
  }
  const rects: PageRect[] = [];
  for (const [index, span] of [...spans].sort((a, b) => a[0] - b[0])) {
    const item = items[index]!;
    const len = Math.max(1, item.str.length);
    const rect = { x: item.x + (item.w * span.from) / len, y: item.y, w: (item.w * (span.to - span.from)) / len, h: item.h };
    const last = rects[rects.length - 1];
    const sameLine = last && Math.abs(last.y - rect.y) < rect.h * 0.5 && Math.abs(last.h - rect.h) < rect.h * 0.5;
    if (last && sameLine && rect.x >= last.x - 1 && rect.x - (last.x + last.w) < rect.h) {
      const right = Math.max(last.x + last.w, rect.x + rect.w);
      const top = Math.min(last.y, rect.y), bottom = Math.max(last.y + last.h, rect.y + rect.h);
      rects[rects.length - 1] = { x: last.x, y: top, w: right - last.x, h: bottom - top };
    } else if (rect.w > 0 && rect.h > 0) rects.push(rect);
  }
  return rects;
}

// ── A quote → its marks ────────────────────────────────────────────────────

/** The rectangles of `quote` on the page whose text is `items`; null when it is not there (no text on the page, or not
 *  this passage). A passage found more than once is the one whose prefix and suffix agree best (the first on a tie). */
export function locateQuote(items: readonly PageTextItem[], quote: PageQuote): PageRect[] | null {
  const want = fold(quote.exact).folded;
  if (!want || items.length === 0) return null;
  const page = pageString(items);
  const { folded, from } = fold(page.text);
  let best: { at: number; score: number } | null = null;
  const prefix = fold(quote.prefix ?? "").folded, suffix = fold(quote.suffix ?? "").folded;
  for (let at = folded.indexOf(want); at >= 0; at = folded.indexOf(want, at + 1)) {
    const score = commonTail(folded.slice(0, at), prefix) + commonHead(folded.slice(at + want.length), suffix);
    if (!best || score > best.score) best = { at, score };
  }
  if (!best) return null;
  const start = from[best.at]!, end = from[best.at + want.length - 1]! + 1;
  const rects = rectsOf(items, page, start, end);
  return rects.length > 0 ? rects : null;
}

// ── A drag → the passage it names ──────────────────────────────────────────

/** The character of the page string nearest `p` (page units): in the run under it, or the nearest run, the place in the
 *  run by how far across it `p` is (a place between two characters). Null when the page has no text. */
function charAt(items: readonly PageTextItem[], page: PageString, p: { x: number; y: number }): number | null {
  let best: { index: number; distance: number } | null = null as { index: number; distance: number } | null;
  items.forEach((item, index) => {
    if (!item.str) return;
    const dx = p.x < item.x ? item.x - p.x : p.x > item.x + item.w ? p.x - item.x - item.w : 0;
    const dy = p.y < item.y ? item.y - p.y : p.y > item.y + item.h ? p.y - item.y - item.h : 0;
    // Lines are told apart before places on a line: a point between two lines belongs to the nearer line.
    const distance = dy * 4 + dx;
    if (!best || distance < best.distance) best = { index, distance };
  });
  if (!best) return null;
  const index = best.index;
  const item = items[index]!;
  const share = item.w > 0 ? (p.x - item.x) / item.w : 0;
  const char = Math.max(0, Math.min(item.str.length, Math.round(share * item.str.length)));
  const first = page.at.findIndex((a) => a?.item === index);
  return first + char;
}

/** The passage a drag from `a` to `b` (page units) runs over, in reading order whichever way it went: its text (a line
 *  break between lines), the words around it as an excerpt keeps them, and its marks. Null when it runs over no text. */
export function quoteBetween(items: readonly PageTextItem[], a: { x: number; y: number }, b: { x: number; y: number }): (Required<PageQuote> & { rects: PageRect[] }) | null {
  const page = pageString(items);
  const i = charAt(items, page, a), j = charAt(items, page, b);
  if (i === null || j === null) return null;
  let start = Math.min(i, j), end = Math.max(i, j);
  // Not the spaces and line breaks at its edges.
  while (start < end && /\s/.test(page.text[start]!)) start++;
  while (end > start && /\s/.test(page.text[end - 1]!)) end--;
  if (end <= start) return null;
  const exact = page.text.slice(start, end).replace(/[^\S\n]+/g, " ");
  const rects = rectsOf(items, page, start, end);
  if (rects.length === 0) return null;
  const context = excerptContext(page.text.slice(Math.max(0, start - 200), start), page.text.slice(end, end + 200));
  return { exact, ...context, rects };
}
