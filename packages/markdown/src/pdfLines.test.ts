import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { PROPS_SEED } from "./test/helpers/propsConfig.js";
import { PDF_TEXT_CHAR_LIMIT } from "./sharedContract.js";
import { clampPdfLines, decodePdfLines, encodePdfLines, findPdfLine, isPdfLinesValue, mergePdfLines, mergePdfTexts, pdfAreaText, pdfNoteShape, pdfTextsFromLines, storablePdfText, type PdfLinesByPage } from "./notePages.js";

/** A stored value may be at most this long (pdfLines.ts PDF_LINES_MAX_BYTES). */
const PDF_LINES_MAX_BYTES = 4_000_000;

// `pdf_lines`, a PDF page's text with where it is (pdfLines.ts): one format for a file's text layer and recognised text; `pdf_text`
// derived from it; both capped together.

const pages: PdfLinesByPage = {
  "r1:1": { source: "pdf", lines: [{ text: "Title", box: [100, 80, 300, 20] }, { text: "Body", box: [100, 120, 200, 12] }] },
  "r1:2": { source: "ocr", engine: "tesseract.js", confidence: 81.4, lines: [{ text: "掃描", box: [90.04, 100.06, 120, 30] }] },
  "r1:3": { source: "ocr", lines: [] },
};

describe("the stored value", () => {
  it("round-trips, boxes to a tenth of a unit and confidence to a whole number", () => {
    const decoded = decodePdfLines(encodePdfLines(pages));
    expect(decoded["r1:1"]).toEqual(pages["r1:1"]);
    expect(decoded["r1:2"]).toEqual({ source: "ocr", engine: "tesseract.js", confidence: 81, lines: [{ text: "掃描", box: [90, 100.1, 120, 30] }] });
    expect(decoded["r1:3"]).toEqual({ source: "ocr", lines: [] });
  });
  it("the server's check: well-formed pages only, within the size limit", () => {
    expect(isPdfLinesValue("")).toBe(true);
    expect(isPdfLinesValue(encodePdfLines(pages))).toBe(true);
    expect(isPdfLinesValue("[]")).toBe(false);
    expect(isPdfLinesValue("not json")).toBe(false);
    expect(isPdfLinesValue(JSON.stringify({ a: { source: "scan", lines: [] } }))).toBe(false);
    expect(isPdfLinesValue(JSON.stringify({ a: { source: "pdf", lines: [{ text: "x", box: [1, 2, 3] }] } }))).toBe(false);
    expect(isPdfLinesValue(JSON.stringify({ a: { source: "pdf", lines: [{ text: 1, box: [1, 2, 3, 4] }] } }))).toBe(false);
    expect(isPdfLinesValue(JSON.stringify({ a: { source: "pdf", lines: [{ text: "x".repeat(PDF_LINES_MAX_BYTES), box: [1, 2, 3, 4] }] } }))).toBe(false);
  });
  it("a reader keeps the well-formed pages of a value and nothing of one that is not a page map", () => {
    expect(Object.keys(decodePdfLines(JSON.stringify({ ok: pages["r1:1"], bad: { source: "pdf" } })))).toEqual(["ok"]);
    expect(decodePdfLines("[1]")).toEqual({});
    expect(decodePdfLines(null)).toEqual({});
  });
});

describe("pdf_text is made from the lines", () => {
  it("one line per line; a page without text has no entry", () => {
    expect(pdfTextsFromLines(pages)).toEqual({ "r1:1": "Title\nBody", "r1:2": "掃描" });
  });
  it("a PDF note's shape writes both, the lines first; a page without text keeps an entry in pdf_lines only", () => {
    const shape = pdfNoteShape({ pages: { version: 1, runs: [{ id: "r1", kind: "pdf", file: "/f.pdf", from: 1, to: null }] }, pdfLines: pages, showContent: false });
    expect(shape.attributes.map((a) => a.key)).toEqual(["note_pages", "pdf_lines", "pdf_text"]);
    expect(JSON.parse(shape.attributes[2]!.value)).toEqual({ "r1:1": "Title\nBody", "r1:2": "掃描" });
  });
});

describe("the text limit", () => {
  it("keeps, in order, the lines that fit; a page none of whose lines fit is left out", () => {
    const { pages: kept, full } = clampPdfLines(Object.entries(pages), 7);
    expect(full).toBe(true);
    expect(kept).toEqual({ "r1:1": { source: "pdf", lines: [pages["r1:1"]!.lines[0]!] } });
    expect(clampPdfLines(Object.entries(pages)).full).toBe(false);
    expect(clampPdfLines([["a", { source: "ocr", lines: [{ text: "x".repeat(PDF_TEXT_CHAR_LIMIT + 1), box: [0, 0, 1, 1] }] }]])).toEqual({ pages: {}, full: true });
  });
});

describe("the text inside a quoted area (pdfAreaText)", () => {
  // Two lines, 10 characters each, 20 units a character: "0123456789" at y 100–130, "abcdefghij" at y 140–170.
  const page = { source: "ocr" as const, lines: [{ text: "0123456789", box: [100, 100, 200, 30] as [number, number, number, number] }, { text: "abcdefghij", box: [100, 140, 200, 30] as [number, number, number, number] }] };
  it("a line counts when at least half its height is inside; across, the characters whose middle is inside", () => {
    // x 140–200 holds the middles of characters 2, 3, 4 (150, 170, 190).
    expect(pdfAreaText(page, { x: 140, y: 95, w: 60, h: 40 })).toBe("234");
  });
  it("across lines: each line's part, in the page's order, a line apiece", () => {
    expect(pdfAreaText(page, { x: 90, y: 90, w: 300, h: 100 })).toBe("0123456789\nabcdefghij");
    expect(pdfAreaText(page, { x: 180, y: 110, w: 60, h: 50 })).toBe("456\nefg");
  });
  it("negative controls: outside the area, and a line only grazed, are not quoted", () => {
    expect(pdfAreaText(page, { x: 400, y: 100, w: 100, h: 100 })).toBe("");
    expect(pdfAreaText(page, { x: 90, y: 125, w: 300, h: 20 })).toBe("");
    // 20 of the second line's 30 units: it counts; 5 of the first's: it does not.
    expect(pdfAreaText(page, { x: 90, y: 125, w: 300, h: 35 })).toBe("abcdefghij");
    expect(pdfAreaText(undefined, { x: 0, y: 0, w: 1000, h: 1000 })).toBe("");
  });
});

describe("where a search hit in a PDF's text is (findPdfLine)", () => {
  it("the first line holding a term, folded; null for none", () => {
    expect(findPdfLine(pages, ["ＢＯＤＹ"])).toEqual({ page: "r1:1", box: [100, 120, 200, 12] });
    expect(findPdfLine(pages, ["掃描"])).toEqual({ page: "r1:2", box: [90.04, 100.06, 120, 30] });
    expect(findPdfLine(pages, ["absent"])).toBeNull();
    expect(findPdfLine(pages, [])).toBeNull();
  });
});

describe("a page read but not stored (unstored)", () => {
  it("is a page with no lines, accepted by the server's check and kept by the reader; with lines it is refused", () => {
    const value = JSON.stringify({ "r1:9": { source: "pdf", lines: [], unstored: true } });
    expect(isPdfLinesValue(value)).toBe(true);
    expect(decodePdfLines(value)).toEqual({ "r1:9": { source: "pdf", lines: [], unstored: true } });
    expect(isPdfLinesValue(JSON.stringify({ a: { source: "pdf", lines: [{ text: "x", box: [0, 0, 1, 1] }], unstored: true } }))).toBe(false);
    expect(isPdfLinesValue(JSON.stringify({ a: { source: "pdf", lines: [], unstored: "yes" } }))).toBe(false);
  });
});

describe("storablePdfText", () => {
  it("drops U+0000, replaces a lone surrogate, and leaves every other text as it is (a pair, a control character)", () => {
    expect(storablePdfText("a\u0000\u0000b")).toBe("ab");
    expect(storablePdfText("a\ud83d b \ude00")).toBe("a\ufffd b \ufffd");
    for (const text of ["", "字 😀 \u0001\t\n", "\\u0000 as written"]) expect(storablePdfText(text)).toBe(text);
  });
});

describe("two saves made from the same value (mergePdfLines, mergePdfTexts)", () => {
  const page = (text: string): PdfLinesByPage[string] => ({ source: "ocr", lines: [{ text, box: [1, 2, 3, 4] }] });
  const lines = (map: PdfLinesByPage) => encodePdfLines(map);
  const texts = (map: Record<string, string>) => JSON.stringify(map);

  it("a page both sides changed keeps the one with more text, in the lines and in the texts, whichever arrived last", () => {
    const [short, long] = ["abc", "abcdef"];
    for (const [first, second] of [[short, long], [long, short]] as const) {
      expect(decodePdfLines(mergePdfLines("", lines({ p: page(first) }), lines({ p: page(second) }))).p).toEqual(page(long));
      expect(JSON.parse(mergePdfTexts("", texts({ p: first }), texts({ p: second })))).toEqual({ p: long });
    }
  });

  it("stays within PDF_TEXT_CHAR_LIMIT: what was stored stays, a page that no longer fits is kept as not stored and has no text", () => {
    const half = "x".repeat(PDF_TEXT_CHAR_LIMIT * 0.6);
    const merged = decodePdfLines(mergePdfLines("", lines({ a: page(half) }), lines({ b: page(half), c: page("y") })));
    expect(merged.a).toEqual(page(half));
    expect(merged.b).toEqual({ source: "ocr", lines: [], unstored: true });
    expect(merged.c).toEqual({ source: "ocr", lines: [], unstored: true });
    expect(JSON.parse(mergePdfTexts("", texts({ a: half }), texts({ b: half })))).toEqual({ a: half });
  });

  it("random: each side adds and deletes pages of one value; every added page stays, every deleted one stays gone, the texts match the lines", () => {
    const keys = fc.subarray(["0", "1", "2", "3", "4", "5"]);
    const side = fc.record({ deleted: keys, added: keys });
    fc.assert(fc.property(keys, side, side, (old, one, two) => {
      const base: PdfLinesByPage = Object.fromEntries(old.map((k) => [`old${k}`, page(`old ${k}`)]));
      const after = (name: string, change: { deleted: string[]; added: string[] }): PdfLinesByPage => ({
        ...Object.fromEntries(Object.entries(base).filter(([key]) => !change.deleted.includes(key.slice(3)))),
        ...Object.fromEntries(change.added.map((k) => [`${name}${k}`, page(`${name} ${k}`)])),
      });
      const [first, second] = [after("one", one), after("two", two)];
      const merged = decodePdfLines(mergePdfLines(lines(base), lines(first), lines(second)));
      const deleted = new Set([...one.deleted, ...two.deleted]);
      expect(Object.keys(merged).sort()).toEqual([
        ...old.filter((k) => !deleted.has(k)).map((k) => `old${k}`),
        ...one.added.map((k) => `one${k}`), ...two.added.map((k) => `two${k}`),
      ].sort());
      expect(JSON.parse(mergePdfTexts(texts(pdfTextsFromLines(base)), texts(pdfTextsFromLines(first)), texts(pdfTextsFromLines(second))))).toEqual(pdfTextsFromLines(merged));
    }), { seed: PROPS_SEED, numRuns: 500 });
  });

  it("near the limit, a page read again never pushes out a page that was stored", () => {
    // Sizes are tenths of the limit, so the stored pages fill it and a longer reading of one cannot fit.
    const tenths = (n: number) => "x".repeat((PDF_TEXT_CHAR_LIMIT / 10) * n);
    const stored = fc.array(fc.integer({ min: 1, max: 5 }), { minLength: 1, maxLength: 5 }).filter((sizes) => sizes.reduce((a, b) => a + b, 0) <= 10);
    const readings = fc.array(fc.option(fc.integer({ min: 1, max: 10 }), { nil: undefined }), { minLength: 6, maxLength: 6 });
    fc.assert(fc.property(stored, readings, (sizes, again) => {
      const held: Record<string, string> = Object.fromEntries(sizes.map((n, i) => [`p${i}`, tenths(n)]));
      const read: Record<string, string> = Object.fromEntries(again.flatMap((n, i) => (n === undefined ? [] : [[`p${i}`, tenths(n)]])));
      const map = (all: Record<string, string>) => lines(Object.fromEntries(Object.entries(all).map(([key, text]) => [key, page(text)])));
      // The other side read the same pages without having seen the stored ones.
      const merged = decodePdfLines(mergePdfLines("", map(held), map(read)));
      const textsMerged = JSON.parse(mergePdfTexts("", texts(held), texts(read))) as Record<string, string>;
      const sizeOf = (all: Record<string, string>) => Object.values(all).join("").length;
      for (const [key, text] of Object.entries(held)) {
        expect(pdfTextsFromLines(merged)[key]?.length ?? 0, `lines ${key}`).toBeGreaterThanOrEqual(text.length);
        expect(textsMerged[key]?.length ?? 0, `text ${key}`).toBeGreaterThanOrEqual(text.length);
      }
      expect(sizeOf(textsMerged)).toBeLessThanOrEqual(PDF_TEXT_CHAR_LIMIT);
      expect(sizeOf(pdfTextsFromLines(merged))).toBeLessThanOrEqual(PDF_TEXT_CHAR_LIMIT);
      expect(textsMerged).toEqual(pdfTextsFromLines(merged));
    }), { seed: PROPS_SEED, numRuns: 100 });
  });
});
