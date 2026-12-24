import { describe, expect, it } from "vitest";
import { textItemsOf } from "../lib/pdf/locateQuote";
import { itemsOfLines, linesOfItems, textContentOfLines } from "../lib/pdf/pageLines";

// A PDF page's text runs as the lines `pdf_lines` stores (lib/pdf/pageLines), in page units (1000 wide, top-left, the page as shown):
// lines made from runs, rotated pages and pages of other sizes, and a scanned page's lines back as the text pdf.js's TextLayer draws.

/** pdf.js's PageViewport at scale 1 (display_utils.js, the same arithmetic), for a page `viewBox` turned by `rotation`. */
function viewportOf(viewBox: [number, number, number, number], rotation: 0 | 90 | 180 | 270) {
  const [a, b, c, d] = ({ 0: [1, 0, 0, -1], 90: [0, 1, 1, 0], 180: [-1, 0, 0, 1], 270: [0, -1, -1, 0] } as const)[rotation];
  const cx = (viewBox[2] + viewBox[0]) / 2, cy = (viewBox[3] + viewBox[1]) / 2;
  const turned = a === 0;
  const ox = turned ? Math.abs(cy - viewBox[1]) : Math.abs(cx - viewBox[0]);
  const oy = turned ? Math.abs(cx - viewBox[0]) : Math.abs(cy - viewBox[1]);
  const width = turned ? viewBox[3] - viewBox[1] : viewBox[2] - viewBox[0];
  const t = [a, b, c, d, ox - a * cx - c * cy, oy - b * cx - d * cy];
  return {
    width,
    convertToViewportPoint: (x: number, y: number) => [t[0]! * x + t[2]! * y + t[4]!, t[1]! * x + t[3]! * y + t[5]!],
    convertToPdfPoint: (x: number, y: number) => {
      const det = t[0]! * t[3]! - t[1]! * t[2]!;
      const px = x - t[4]!, py = y - t[5]!;
      return [(t[3]! * px - t[2]! * py) / det, (t[0]! * py - t[1]! * px) / det];
    },
  };
}

/** A pdf.js text run: `size` points, `width` points wide, its baseline starting at (x, y) in the PDF's space. */
const run = (str: string, x: number, y: number, width: number, hasEOL = false, size = 10) => ({ str, transform: [size, 0, 0, size, x, y], width, hasEOL });

describe("runs → lines (a page's own text layer)", () => {
  const letter = viewportOf([0, 0, 600, 800], 0);
  it("leaves out what a database cannot hold (a font without a character map gives U+0000), and a line of nothing else", () => {
    const items = textItemsOf({ items: [run("pi \u0000(a|s)", 60, 700, 30, true), run("\u0000", 60, 680, 5, true), run("\ud83d", 60, 660, 5, true)] }, letter, 1000);
    expect(linesOfItems(items).map((l) => l.text)).toEqual(["pi (a|s)", "\ufffd"]);
  });
  it("joins the runs of a line, breaks at a run that ends one, and boxes each line in page units", () => {
    const items = textItemsOf({ items: [run("Hello", 60, 700, 30), run(" ", 90, 700, 3), run("world", 93, 700, 30, true), run("Second line", 60, 680, 66, true)] }, letter, 1000);
    const lines = linesOfItems(items);
    expect(lines.map((l) => l.text)).toEqual(["Hello world", "Second line"]);
    const [x, y, w, h] = lines[0]!.box;
    // 1000 units across 600 points: 5/3 units a point; the box from the ascent to the descent.
    expect(x).toBeCloseTo(100);
    expect(w).toBeCloseTo((123 - 60) * (5 / 3));
    expect(y).toBeCloseTo((100 - 8.5) * (5 / 3));
    expect(h).toBeCloseTo(11 * (5 / 3));
  });
  it("breaks where the next run is plainly on another line even without an end-of-line mark", () => {
    const lines = linesOfItems(textItemsOf({ items: [run("one", 60, 700, 20), run("two", 60, 650, 20)] }, letter, 1000));
    expect(lines.map((l) => l.text)).toEqual(["one", "two"]);
  });
  it("leaves out lines of spaces only", () => {
    expect(linesOfItems(textItemsOf({ items: [run("  ", 60, 700, 6, true), run("text", 60, 680, 20, true)] }, letter, 1000)).map((l) => l.text)).toEqual(["text"]);
  });
  it("a page of another size: the boxes are in the same 1000-wide units", () => {
    const a5 = viewportOf([0, 0, 420, 595], 0);
    const [line] = linesOfItems(textItemsOf({ items: [run("A5", 42, 500, 21, true)] }, a5, 1000));
    expect(line!.box[0]).toBeCloseTo(100);
    expect(line!.box[2]).toBeCloseTo(50);
  });
  it("a page turned 90°: a run sits where it is seen (its box is the turned one)", () => {
    // The page's PDF space is 600 × 800; shown turned, it is 800 wide. A run near the PDF's bottom-left is seen at the top-left.
    const turned = viewportOf([0, 0, 600, 800], 90);
    const [item] = textItemsOf({ items: [run("Hi", 50, 100, 20, true)] }, turned, 1000);
    // Shown: x' = y, y' = x (rotate 90 with the flip): the run goes down the page.
    const k = 1000 / 800;
    expect(item!.x).toBeCloseTo((100 - 2.5) * k);
    expect(item!.y).toBeCloseTo(50 * k);
    expect(item!.w).toBeCloseTo(11 * k); // across the run: its height
    expect(item!.h).toBeCloseTo(20 * k); // down the page: its width
  });
});

describe("lines → runs and → the text layer (a scanned page)", () => {
  const lines = [{ text: "掃描的第一行", box: [100, 200, 500, 30] as [number, number, number, number] }, { text: "second", box: [100, 250, 200, 30] as [number, number, number, number] }];
  it("each line is one run that ends a line (what 「劃線」 reads)", () => {
    expect(itemsOfLines(lines)).toEqual([{ str: "掃描的第一行", x: 100, y: 200, w: 500, h: 30, eol: true }, { str: "second", x: 100, y: 250, w: 200, h: 30, eol: true }]);
  });
  it.each([0, 90, 180, 270] as const)("turned %i°: the text content pdf.js draws puts each line back on its box, upright as shown", (rotation) => {
    const viewport = viewportOf([0, 0, 600, 800], rotation);
    const content = textContentOfLines(lines, viewport, 1000);
    expect(content.items.map((i) => i.str)).toEqual(["掃描的第一行", "second"]);
    // Read back as a page's own runs are read: the same boxes, within a hundredth of a unit (ascent + descent = the line's height).
    const back = textItemsOf({ items: content.items }, viewport, 1000);
    back.forEach((item, i) => {
      const [x, y, w, h] = lines[i]!.box;
      expect(item.x).toBeCloseTo(x, 1);
      expect(item.w).toBeCloseTo(w, 1);
      expect(item.y).toBeCloseTo(y + h * 0.8 - h * 0.85, 1);
      expect(item.h).toBeCloseTo(h * 1.1, 1);
    });
    expect(content.styles["onden-scan"]).toMatchObject({ vertical: false, fontFamily: "sans-serif" });
  });
});
