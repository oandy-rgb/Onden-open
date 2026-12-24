// A page's text runs (locateQuote's PageTextItem, page units) as the lines `pdf_lines` stores (@onden/markdown/note-pages PdfLine),
// and back. Pure: no pdf.js, no DOM.
//
// Runs → lines (a PDF's own text layer, read when the file is added): pdf.js gives runs in reading order and marks the run that ends a
// line (`eol`); a line also ends where the next run is plainly on another line (its middle is outside this line's band), for a file
// whose runs carry no marks. A line's text is its runs' text with the space runs squashed, without
// what no database holds (storablePdfText: a font without a character map gives U+0000); its box is the union of its runs' boxes.
//
// Lines → runs (a scanned page, whose lines were recognised): each line is one run that ends a line, so the 「劃線」 tool
// (components/pdf/PdfMarkLayer) finds and picks passages on a scanned page with the same code as on a page with a text layer.

import { storablePdfText, type PdfLine } from "@onden/markdown/note-pages";
import type { PageTextItem } from "./locateQuote";

type Box = { x: number; y: number; w: number; h: number };

const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};

/** Whether `item` sits on the line whose box is `line`: its middle is within the line's band. */
const onLine = (line: Box, item: Box): boolean => {
  const middle = item.y + item.h / 2;
  return middle >= line.y && middle <= line.y + line.h;
};

/** The lines of a page whose runs are `items` (reading order). Lines without text are left out. */
export function linesOfItems(items: readonly PageTextItem[]): PdfLine[] {
  const lines: PdfLine[] = [];
  let text = "";
  let box: Box | null = null;
  const end = () => {
    const squashed = storablePdfText(text).replace(/\s+/g, " ").trim();
    if (squashed && box) lines.push({ text: squashed, box: [box.x, box.y, box.w, box.h] });
    text = "";
    box = null;
  };
  for (const item of items) {
    const hasBox = item.w > 0 && item.h > 0;
    if (box && hasBox && item.str.trim() && !onLine(box, item)) end();
    text += item.str;
    if (hasBox && item.str.trim()) box = box ? union(box, item) : { x: item.x, y: item.y, w: item.w, h: item.h };
    if (item.eol) end();
  }
  end();
  return lines;
}

/** A page's stored lines as runs, one run per line that ends it. */
export const itemsOfLines = (lines: readonly PdfLine[]): PageTextItem[] =>
  lines.map(({ text, box: [x, y, w, h] }) => ({ str: text, x, y, w, h, eol: true }));

/** The font name of the runs textContentOfLines makes (a style pdf.js's TextLayer reads: sans-serif, upright). */
const SCAN_FONT = "onden-scan";
/** How much of a line's box is above its baseline (the rest is below), the ascent the style gives pdf.js. */
const SCAN_ASCENT = 0.8;

type ViewportToPdf = { width: number; convertToPdfPoint(x: number, y: number): number[] };

/** A scanned page's lines as the text content pdf.js's TextLayer draws (what `page.getTextContent()` gives for a page with a text
 *  layer): each line one run, in the PDF's own space, as wide and as tall as its box, upright on the page as it is shown — so the
 *  scanned page gets the same invisible, selectable text a page with a text layer gets (components/pdf/PdfPageBackground). `viewport`
 *  is the page's at scale 1; `unitsWide` the width the lines' boxes are measured in. */
export function textContentOfLines(lines: readonly PdfLine[], viewport: ViewportToPdf, unitsWide: number) {
  const k = unitsWide > 0 ? viewport.width / unitsWide : 1;
  const toPdf = (x: number, y: number) => { const [px = 0, py = 0] = viewport.convertToPdfPoint(x, y); return [px, py] as const; };
  const items = lines.map(({ text, box: [x, y, w, h] }) => {
    const size = h * k;
    const [ox, oy] = toPdf(x * k, (y + h * SCAN_ASCENT) * k);
    // The shown page's right and up, in the PDF's space (a rotated page turns them).
    const [rx, ry] = toPdf(x * k + 1, (y + h * SCAN_ASCENT) * k);
    const [tx, ty] = toPdf(x * k, (y + h * SCAN_ASCENT) * k - 1);
    return {
      str: text, dir: "ltr", hasEOL: true, fontName: SCAN_FONT, width: w * k, height: size,
      transform: [(rx - ox) * size, (ry - oy) * size, (tx - ox) * size, (ty - oy) * size, ox, oy],
    };
  });
  return { items, styles: { [SCAN_FONT]: { fontFamily: "sans-serif", ascent: SCAN_ASCENT, descent: SCAN_ASCENT - 1, vertical: false } }, lang: null };
}
