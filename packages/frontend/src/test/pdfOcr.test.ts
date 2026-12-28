import { beforeEach, describe, expect, it, vi } from "vitest";
import { PDF_TEXT_CHAR_LIMIT } from "@onden/markdown/contract";
import type { PdfLine } from "@onden/markdown/note-pages";

// Reading a note's PDF pages that have no text yet (lib/pdf/ocr readMissingPageText), with a stand-in engine (tesseract.js never
// runs in CI; test/ocrReal.test.ts runs it on a sample, only when asked): only a page without a text layer is recognised, every page
// is written as it is read (pdf_lines with where the text is, pdf_text made from it), a run can be stopped and the next one goes on
// from the pages still without text, and a run reads at most its limit.

const store = vi.hoisted(() => ({ values: {} as Record<string, string | null>, writes: [] as Array<[string, string]>, readOpts: [] as Array<unknown> }));
vi.mock("../lib/data", async (original) => ({
  ...await original<typeof import("../lib/data")>(),
  reads: { notes: { attributeValues: async (_id: string, keys: readonly string[], opts?: unknown) => { store.readOpts.push(opts); return Object.fromEntries(keys.map((k) => [k, store.values[k] ?? null])); } } },
  propertyWriter: { set: async (_id: string, key: string, value: string) => { store.writes.push([key, value]); store.values[key] = value; } },
}));

const { readMissingPageText } = await import("../lib/pdf/ocr");
type Engine = Awaited<ReturnType<Parameters<typeof readMissingPageText>[2]["engine"]>>;

/** A page: its own text layer's lines (none for a scan) and the picture recognition sees. */
function page(key: string, own: PdfLine[] = []) {
  return {
    key,
    readLines: vi.fn(async () => own),
    picture: vi.fn(async () => ({ picture: { width: 2000, height: 2800, key }, release: vi.fn() })),
  };
}
/** The stand-in engine: one line saying which picture it read, 200 px down, 1000 px wide. */
function fakeEngine() {
  const engine = {
    name: "stand-in",
    recognize: vi.fn(async (picture: { key?: string }) => ({ confidence: 88, lines: [
      { text: `辨 識 的 ${picture.key ?? ""}`, bbox: { x0: 200, y0: 200, x1: 1200, y1: 260 }, confidence: 90 },
      { text: "~", bbox: { x0: 0, y0: 0, x1: 10, y1: 10 }, confidence: 5 },
    ] })),
    close: vi.fn(async () => {}),
  };
  return { engine, make: vi.fn(async () => engine as Engine) };
}
const stored = (key: string) => JSON.parse(store.values[key] ?? "{}") as Record<string, unknown>;

beforeEach(() => { store.values = {}; store.writes = []; store.readOpts = []; });

describe("only the pages without text are recognised", () => {
  it("a page with a text layer gets its own lines; a scan is recognised; each is written as lines and as text", async () => {
    const own = [{ text: "printed", box: [50, 60, 300, 12] as [number, number, number, number] }];
    const pages = [page("r1:1", own), page("r1:2")];
    const { engine, make } = fakeEngine();
    const outcome = await readMissingPageText("n1", pages, { engine: make });
    expect(outcome).toMatchObject({ state: "done", read: 2, left: 0 });
    expect(engine.recognize).toHaveBeenCalledTimes(1);
    expect(pages[0]!.picture).not.toHaveBeenCalled();
    expect(stored("pdf_lines")).toEqual({
      "r1:1": { source: "pdf", lines: own },
      // 2000 px wide → 1000 units: half; the Han characters joined; the noise line (confidence 5) left out.
      "r1:2": { source: "ocr", engine: "stand-in +checked", confidence: 88, lines: [{ text: "辨識的 r1:2", box: [100, 100, 500, 30] }] },
    });
    expect(stored("pdf_text")).toEqual({ "r1:1": "printed", "r1:2": "辨識的 r1:2" });
    // Written page by page: the lines first, then the text made from them.
    expect(store.writes.map(([key]) => key)).toEqual(["pdf_lines", "pdf_text", "pdf_lines", "pdf_text"]);
    expect(engine.close).toHaveBeenCalled();
  });
  it("a PDF with text never starts the engine", async () => {
    const { make } = fakeEngine();
    await readMissingPageText("n1", [page("r1:1", [{ text: "a", box: [0, 0, 10, 10] }])], { engine: make });
    expect(make).not.toHaveBeenCalled();
  });
  it("pages that already have text (lines, or a pdf_text from before pdf_lines) are not read again", async () => {
    store.values = { pdf_lines: JSON.stringify({ "r1:1": { source: "ocr", lines: [] } }), pdf_text: JSON.stringify({ "r1:2": "old text" }) };
    const pages = [page("r1:1"), page("r1:2"), page("r1:3")];
    const { engine, make } = fakeEngine();
    await readMissingPageText("n1", pages, { engine: make });
    expect(pages[0]!.readLines).not.toHaveBeenCalled();
    expect(pages[1]!.readLines).not.toHaveBeenCalled();
    expect(engine.recognize).toHaveBeenCalledTimes(1);
    expect(Object.keys(stored("pdf_lines"))).toEqual(["r1:1", "r1:3"]);
    expect(stored("pdf_text")).toEqual({ "r1:2": "old text", "r1:3": "辨識的 r1:3" });
  });
  it("a page read with no text at all is kept with no lines, so it is not read again", async () => {
    const empty = { name: "e", recognize: vi.fn(async () => ({ confidence: 0, lines: [] })), close: async () => {} };
    await readMissingPageText("n1", [page("r1:1")], { engine: async () => empty });
    expect(stored("pdf_lines")).toEqual({ "r1:1": { source: "ocr", engine: "e +checked", confidence: 0, lines: [] } });
    expect(stored("pdf_text")).toEqual({});
    await readMissingPageText("n1", [page("r1:1")], { engine: async () => empty });
    expect(empty.recognize).toHaveBeenCalledTimes(1);
  });

  it("a server-converted PDF note holding whole-run text under its prefix ('pdf') is not re-read, duplicated, or marked unstored", async () => {
    const whole = "x".repeat(40_000);
    store.values = { pdf_text: JSON.stringify({ pdf: whole }) };
    const tenK = [{ text: "y".repeat(10_000), box: [0, 0, 10, 10] as [number, number, number, number] }];
    const convertedPages = [page("pdf:1", tenK), page("pdf:2", tenK), page("pdf:3", tenK), page("pdf:4", tenK)];
    const { engine, make } = fakeEngine();
    const outcome = await readMissingPageText("n1", convertedPages, { engine: make });
    expect(outcome).toMatchObject({ state: "done", read: 0, left: 0 });
    expect(make).not.toHaveBeenCalled();
    expect(engine.recognize).not.toHaveBeenCalled();
    expect(convertedPages.every((p) => p.readLines.mock.calls.length === 0)).toBe(true);
    expect(store.writes).toEqual([]);
    expect(stored("pdf_text")).toEqual({ pdf: whole });
    // A second PDF added later under another run prefix is still read normally while the converted run is left alone.
    const added = page("r2:1", [{ text: "新加的一頁", box: [0, 0, 10, 10] }]);
    const second = await readMissingPageText("n1", [...convertedPages, added], { engine: make });
    expect(second).toMatchObject({ state: "done", read: 1, left: 0 });
    expect(Object.keys(stored("pdf_text")).sort()).toEqual(["pdf", "r2:1"]);
    expect(Object.keys(stored("pdf_lines"))).toEqual(["r2:1"]);
  });

  it("a converted PDF whose whole-run text is empty (scanned PDF) still has its pages recognised", async () => {
    store.values = { pdf_text: JSON.stringify({ pdf: "" }) };
    const { engine, make } = fakeEngine();
    const outcome = await readMissingPageText("n1", [page("pdf:1")], { engine: make });
    expect(outcome).toMatchObject({ state: "done", read: 1, left: 0 });
    expect(engine.recognize).toHaveBeenCalledTimes(1);
  });

  it("reads stored PDF text with fallback disabled before writing so a server timeout cannot overwrite with an empty mirror", async () => {
    const outcome = await readMissingPageText("n1", [page("r1:1")], { engine: fakeEngine().make });
    expect(outcome.read).toBe(1);
    expect(store.readOpts.length).toBeGreaterThanOrEqual(2);
    expect(store.readOpts.every((o) => (o as { fallback?: boolean } | undefined)?.fallback === false)).toBe(true);
  });
});

describe("scans an earlier build could have read as blank pages", () => {
  // Their pictures could not be decoded then, so a scan was stored with no lines.
  const before = { source: "ocr", engine: "stand-in", confidence: 0, lines: [] };

  it("are read once more, and a page that really is blank is then left alone", async () => {
    store.values = { pdf_lines: JSON.stringify({ "r1:1": before, "r1:2": before }) };
    const blank = { name: "stand-in", recognize: vi.fn(async (picture: { width?: number; key?: string }) => ({ confidence: 90, lines: picture.key === "r1:1" ? [{ text: "here", bbox: { x0: 0, y0: 0, x1: 100, y1: 20 }, confidence: 90 }] : [] })), close: async () => {} };
    const pages = [page("r1:1"), page("r1:2")];
    for (let opening = 0; opening < 3; opening++) await readMissingPageText("n1", pages, { engine: async () => blank });
    expect(blank.recognize).toHaveBeenCalledTimes(2);
    expect(stored("pdf_text")).toEqual({ "r1:1": "here" });
  });
});

describe("a page whose picture could not be shown", () => {
  /** A scan drawn with a picture missing. */
  const broken = (key: string) => ({ ...page(key), picture: vi.fn(async () => ({ picture: { width: 2000, height: 2800, key }, release: vi.fn(), unshown: true })) });
  const nothing = { confidence: 0, lines: [] };

  it("is stored when its words can still be read", async () => {
    const { make } = fakeEngine();
    await readMissingPageText("n1", [broken("r1:1")], { engine: make });
    expect(stored("pdf_text")).toEqual({ "r1:1": "辨識的 r1:1" });
  });

  it("is not stored as blank when nothing can be read, is read the next time, and holds back neither the pages after it nor the run's end", async () => {
    const { engine, make } = fakeEngine();
    engine.recognize.mockImplementationOnce(async () => nothing);
    const first = broken("r1:1");
    const outcome = await readMissingPageText("n1", [first, page("r1:2")], { engine: make, limit: 1 });
    // Nothing for 「繼續辨識」 to do: the page says of itself what is missing, and no bar is left that cannot go.
    expect(outcome).toMatchObject({ state: "done", read: 1, left: 0 });
    expect(Object.keys(stored("pdf_lines"))).toEqual(["r1:2"]);
    await readMissingPageText("n1", [page("r1:1"), page("r1:2")], { engine: make });
    expect(Object.keys(stored("pdf_lines")).sort()).toEqual(["r1:1", "r1:2"]);
  });
});

describe("stopping and going on", () => {
  it("stopped after a page: what was read stays, the next run reads only the rest", async () => {
    const pages = [page("r1:1"), page("r1:2"), page("r1:3")];
    const controller = new AbortController();
    const { engine, make } = fakeEngine();
    engine.recognize.mockImplementationOnce(async (picture: { key?: string }) => {
      const result = { confidence: 80, lines: [{ text: `first ${picture.key}`, bbox: { x0: 0, y0: 0, x1: 100, y1: 20 }, confidence: 80 }] };
      return result;
    });
    const first = await readMissingPageText("n1", pages, { engine: make, signal: controller.signal, onPage: () => controller.abort() });
    expect(first).toMatchObject({ state: "stopped", read: 1, left: 2 });
    expect(Object.keys(stored("pdf_lines"))).toEqual(["r1:1"]);
    expect(engine.close).toHaveBeenCalled();

    const again = fakeEngine();
    const second = await readMissingPageText("n1", pages, { engine: again.make });
    expect(second).toMatchObject({ state: "done", read: 2, left: 0 });
    expect(again.engine.recognize.mock.calls.map(([p]) => (p as { key: string }).key)).toEqual(["r1:2", "r1:3"]);
    expect(Object.keys(stored("pdf_lines"))).toEqual(["r1:1", "r1:2", "r1:3"]);
  });
  it("a page being recognised when it is stopped is not written", async () => {
    const controller = new AbortController();
    const { engine, make } = fakeEngine();
    engine.recognize.mockImplementationOnce(async () => { controller.abort(); return { confidence: 90, lines: [] }; });
    const outcome = await readMissingPageText("n1", [page("r1:1")], { engine: make, signal: controller.signal });
    expect(outcome.state).toBe("stopped");
    expect(store.writes).toEqual([]);
  });
  it("reads at most `limit` pages a run and says how many are left", async () => {
    const pages = Array.from({ length: 5 }, (_, i) => page(`r1:${i + 1}`));
    const progress: number[] = [];
    const outcome = await readMissingPageText("n1", pages, { engine: fakeEngine().make, limit: 2, onProgress: (p) => progress.push(p.done) });
    expect(outcome).toMatchObject({ state: "more", read: 2, left: 3 });
    expect(Object.keys(stored("pdf_lines"))).toEqual(["r1:1", "r1:2"]);
    expect(progress.at(-1)).toBe(2);
  });
  it("stops when the note holds as much text as it may (PDF_TEXT_CHAR_LIMIT): the page that does not fit is kept as read, not stored", async () => {
    store.values = { pdf_text: JSON.stringify({ old: "x".repeat(PDF_TEXT_CHAR_LIMIT - 3) }) };
    const outcome = await readMissingPageText("n1", [page("r1:1"), page("r1:2")], { engine: fakeEngine().make });
    expect(outcome).toMatchObject({ state: "full", read: 1, left: 0 });
    // Read, but nothing of it fits: kept as read and not stored (no lines, no text), so it is not read again; the page after it is set
    // aside unread in the same write.
    expect(stored("pdf_lines")).toEqual({ "r1:1": { source: "ocr", lines: [], unstored: true }, "r1:2": { source: "pdf", lines: [], unstored: true } });
    expect(stored("pdf_text")).toEqual({ old: "x".repeat(PDF_TEXT_CHAR_LIMIT - 3) });
  });
  it("a note whose text is full: opened again (and again), nothing is read and the engine never starts", async () => {
    store.values = { pdf_text: JSON.stringify({ old: "x".repeat(PDF_TEXT_CHAR_LIMIT) }) };
    const pages = [page("r1:1"), page("r1:2")];
    for (let opening = 0; opening < 3; opening++) {
      const { engine, make } = fakeEngine();
      const outcome = await readMissingPageText("n1", pages, { engine: make });
      expect(outcome).toMatchObject({ state: "full", read: 0, left: 2 });
      expect(make).not.toHaveBeenCalled();
      expect(engine.recognize).not.toHaveBeenCalled();
    }
    expect(pages.every((p) => p.readLines.mock.calls.length === 0)).toBe(true);
    expect(store.writes).toEqual([]);
  });
  it("a nearly full note (room left shorter than any line), many pages: the first opening sets every unread page aside; later openings read nothing, start no engine, write nothing", async () => {
    store.values = { pdf_text: JSON.stringify({ old: "x".repeat(PDF_TEXT_CHAR_LIMIT - 30) }) };
    const sixty = [{ text: "y".repeat(60), box: [0, 0, 10, 10] as [number, number, number, number] }];
    // Six pages: a text page first, then scans (the engine would be needed for them).
    const pages = [page("r1:1", sixty), ...Array.from({ length: 5 }, (_, i) => page(`r1:${i + 2}`))];
    const first = fakeEngine();
    const outcome = await readMissingPageText("n1", pages, { engine: first.make });
    expect(outcome).toMatchObject({ state: "full", read: 1, left: 0 });
    expect(first.make).not.toHaveBeenCalled();
    expect(pages.slice(1).every((p) => p.readLines.mock.calls.length === 0)).toBe(true);
    expect(store.writes.map(([key]) => key)).toEqual(["pdf_lines", "pdf_text"]);
    expect(Object.keys(stored("pdf_lines"))).toEqual(["r1:1", "r1:2", "r1:3", "r1:4", "r1:5", "r1:6"]);
    expect(Object.values(stored("pdf_lines")).every((p) => JSON.stringify(p) === JSON.stringify({ source: "pdf", lines: [], unstored: true }))).toBe(true);
    for (let opening = 0; opening < 7; opening++) {
      store.writes = [];
      pages.forEach((p) => p.readLines.mockClear());
      const { make } = fakeEngine();
      const again = await readMissingPageText("n1", pages, { engine: make });
      expect(again).toMatchObject({ state: "done", read: 0, left: 0 });
      expect(make).not.toHaveBeenCalled();
      expect(pages.every((p) => p.readLines.mock.calls.length === 0)).toBe(true);
      expect(store.writes).toEqual([]);
    }
  });
  it("a scan that fills the note mid-run: the pages after it are set aside, beyond this run's limit too", async () => {
    store.values = { pdf_text: JSON.stringify({ old: "x".repeat(PDF_TEXT_CHAR_LIMIT - 12) }) };
    const pages = Array.from({ length: 30 }, (_, i) => page(`r1:${i + 1}`));
    const outcome = await readMissingPageText("n1", pages, { engine: fakeEngine().make, limit: 20 });
    // The first page's recognised line ("辨識的 r1:1", 9 characters) fits; the second's does not.
    expect(outcome).toMatchObject({ state: "full", read: 2, left: 0 });
    expect(Object.keys(stored("pdf_lines"))).toHaveLength(30);
    expect(stored("pdf_text")).toMatchObject({ "r1:1": "辨識的 r1:1" });
  });


});

describe("the engine's lines in page units", () => {
  it("scales pixels to the 1000-wide page and drops empty and doubtful lines", async () => {
    const engine = { name: "e", close: async () => {}, recognize: async () => ({ confidence: 70, lines: [
      { text: " Hello  world ", bbox: { x0: 100, y0: 50, x1: 500, y1: 90 }, confidence: 80 },
      { text: "   ", bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 99 },
      { text: "?", bbox: { x0: 0, y0: 0, x1: 1, y1: 1 }, confidence: 10 },
    ] }) };
    const small = { ...page("r1:1"), picture: vi.fn(async () => ({ picture: { width: 500, height: 700 }, release: vi.fn() })) };
    await readMissingPageText("n1", [small], { engine: async () => engine });
    expect((stored("pdf_lines")["r1:1"] as { lines: unknown }).lines).toEqual([{ text: "Hello world", box: [200, 100, 800, 80] }]);
  });
});
