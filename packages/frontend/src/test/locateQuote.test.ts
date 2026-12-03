// @vitest-environment node
import { describe, expect, it } from "vitest";
import { locateQuote, quoteBetween, textItemsOf, type PageTextItem } from "../lib/pdf/locateQuote";

/** Lines of a page: each line one run per string, 10 units per character, lines 30 units apart. */
function page(...lines: Array<string | string[]>): PageTextItem[] {
  const items: PageTextItem[] = [];
  lines.forEach((line, row) => {
    const runs = typeof line === "string" ? [line] : line;
    let x = 50;
    runs.forEach((str, i) => {
      items.push({ str, x, y: 100 + row * 30, w: str.length * 10, h: 20, eol: i === runs.length - 1 });
      x += str.length * 10;
    });
  });
  return items;
}

describe("locateQuote", () => {
  it("finds a passage on one line: the part of the run its characters take", () => {
    expect(locateQuote(page("The quick brown fox jumps"), { exact: "brown fox" })).toEqual([{ x: 50 + 10 * 10, y: 100, w: 90, h: 20 }]);
  });

  it("tells apart a sentence that is on the page twice by the words before and after it", () => {
    const items = page("Results are shown. The model wins.", "Later the data says: The model wins. Done.");
    const first = locateQuote(items, { exact: "The model wins.", prefix: "Results are shown.", suffix: "Later" });
    const second = locateQuote(items, { exact: "The model wins.", prefix: "the data says:", suffix: "Done." });
    expect(first?.[0]?.y).toBe(100);
    expect(second?.[0]?.y).toBe(130);
    // Without context: the first one.
    expect(locateQuote(items, { exact: "The model wins." })?.[0]?.y).toBe(100);
  });

  it("finds a passage across a line break: one mark per line", () => {
    const rects = locateQuote(page("the end of a long", "sentence goes on here"), { exact: "a long sentence goes" });
    expect(rects).toHaveLength(2);
    expect(rects![0]).toMatchObject({ y: 100 });
    expect(rects![1]).toMatchObject({ x: 50, y: 130, w: 130 }); // "sentence goes"
  });

  it("joins a word hyphenated at the end of a line", () => {
    const rects = locateQuote(page("a carefully hyph-", "enated word"), { exact: "hyphenated word" });
    expect(rects).toHaveLength(2);
    expect(rects![1]).toMatchObject({ x: 50, w: 110 });
  });

  it("matches full-width and half-width letters, digits and punctuation as the same", () => {
    expect(locateQuote(page("第３章　ＡＢＣ（例）"), { exact: "3章 ABC(例)" })).not.toBeNull();
    expect(locateQuote(page("chapter 3 ABC (example)"), { exact: "３ ＡＢＣ" })).not.toBeNull();
  });

  it("finds Chinese text broken across lines anywhere", () => {
    expect(locateQuote(page("資料庫系統的交", "易處理很重要"), { exact: "交易處理" })).toHaveLength(2);
  });

  it("is null without a text layer, for a passage not on the page, and for an empty quote", () => {
    expect(locateQuote([], { exact: "anything" })).toBeNull();
    expect(locateQuote(page("some text"), { exact: "other words" })).toBeNull();
    expect(locateQuote(page("some text"), { exact: "  " })).toBeNull();
  });

  it("joins runs side by side on one line into one mark", () => {
    expect(locateQuote(page(["The ", "quick ", "fox"]), { exact: "quick fox" })).toEqual([{ x: 50 + 40, y: 100, w: 90, h: 20 }]);
  });
});

describe("quoteBetween", () => {
  const items = page("Before it. The chosen words here.", "And the next line after.");
  const at = (row: number, char: number) => ({ x: 50 + char * 10, y: 110 + row * 30 });

  it("names the passage a drag runs over, with the words around it", () => {
    const q = quoteBetween(items, at(0, 11), at(0, 27));
    expect(q).toMatchObject({ exact: "The chosen words", prefix: "Before it.", suffix: "here. And the next line after." });
    expect(locateQuote(items, q!)).toEqual(q!.rects);
  });

  it("is the same passage whichever way the drag went, and runs across lines", () => {
    expect(quoteBetween(items, at(0, 27), at(0, 11))?.exact).toBe("The chosen words");
    const across = quoteBetween(items, at(0, 22), at(1, 8));
    expect(across?.exact).toBe("words here.\nAnd the");
    expect(across?.rects).toHaveLength(2);
    expect(locateQuote(items, across!)).toEqual(across!.rects);
  });

  it("is null on a page without text, or for a tap", () => {
    expect(quoteBetween([], at(0, 1), at(0, 5))).toBeNull();
    expect(quoteBetween(items, at(0, 12), at(0, 12))).toBeNull();
  });
});

describe("textItemsOf", () => {
  it("puts pdf.js runs in page units, top-left, leaving out markers", () => {
    // A 500 × 800 page at scale 1, drawn 1000 units wide: 2 units per point. pdf.js's y grows upward.
    const viewport = { width: 500, convertToViewportPoint: (x: number, y: number) => [x, 800 - y] };
    const items = textItemsOf({ items: [{ str: "Hi", transform: [10, 0, 0, 10, 100, 700], width: 12, hasEOL: true }, { type: "beginMarkedContent" }] }, viewport, 1000);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ str: "Hi", x: 200, w: 24, eol: true });
    expect(items[0]!.y).toBeCloseTo((100 - 8.5) * 2);
    expect(items[0]!.h).toBeCloseTo(22);
  });
});
