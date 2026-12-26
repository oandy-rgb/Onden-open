import { describe, expect, it } from "vitest";
import { encodePageText } from "./pageText.js";
import { blankPageRecord, encodeInk, noteDoc } from "./ink.js";
import { noteHandwriting, pageHandwriting, siteRegionPicture, siteShowsHandwriting, type NoteHandwritingSource } from "./noteHandwriting.js";
import { encodeNotePages, removeNotePage, type PageRun } from "./notePages.js";

const KEY = "blank1";
const noteInk = encodeInk(noteDoc({ version: 1, carrier: true, order: [KEY], pages: { [KEY]: blankPageRecord(KEY) } })!);
const BLANK: PageRun = { id: KEY, kind: "blank" };
const PDF: PageRun = { id: "file1", kind: "pdf", file: "/api/media/x.pdf", from: 1, to: null };
const tab = (layout: string, pin_order: number, name: string = layout, layout_config: Record<string, unknown> = {}) => ({ layout, pin_order, name, layout_config });
const HAND = tab("handwriting", 0, "手寫");
const CONTENT = tab("content", 1, "Content");
const note = (views: unknown[], runs: PageRun[] = [BLANK]): NoteHandwritingSource =>
  ({ note_pages: encodeNotePages({ version: 1, runs }), note_ink: noteInk, views });
const shown = (views: unknown[], runs?: PageRun[]) => noteHandwriting(note(views, runs)) !== null;

describe("which handwriting may leave the note", () => {
  it("only a note that opens on its 「手寫」 tab", () => {
    expect(shown([HAND, CONTENT])).toBe(true);
    expect(shown([HAND])).toBe(false); // no record: 「內容」 is the built-in first tab
    expect(shown([tab("handwriting", 2, "手寫"), CONTENT])).toBe(false);
    expect(shown([tab("handwriting", 2, "手寫"), tab("content", 1, "Content", { hidden: true })])).toBe(true);
  });

  it("another tab in front of 「手寫」 is what opens, also with 「內容」 removed", () => {
    const hidden = tab("content", 2, "Content", { hidden: true });
    expect(shown([tab("table", 0, "Table"), tab("handwriting", 1, "手寫"), hidden])).toBe(false);
    expect(shown([tab("handwriting", 1, "手寫"), tab("canvas", 3, "Canvas", { opens_first: true }), hidden])).toBe(false);
  });

  it("an equal pin_order is decided by name, as the tab row decides it", () => {
    expect(shown([tab("handwriting", 0, "b"), tab("content", 0, "a")])).toBe(false);
    expect(shown([tab("handwriting", 0, "a"), tab("content", 0, "b")])).toBe(true);
  });

  it("the name tie is by code unit, the same in every language", () => {
    expect(shown([tab("handwriting", 0, "B"), tab("content", 0, "a")])).toBe(true);
    expect(shown([tab("table", 0, "表格"), tab("handwriting", 0, "手寫"), tab("content", 1, "Content")])).toBe(true);
  });

  it("a board that holds cards and has no record is the first tab: not 「手寫」", () => {
    expect(noteHandwriting({ ...note([HAND, CONTENT]), board: true })).toBeNull();
    // Once it has a record (shown after 「手寫」, or removed), the records say what opens.
    expect(noteHandwriting({ ...note([HAND, CONTENT, tab("canvas", 2, "Canvas")]), board: true })).not.toBeNull();
    expect(noteHandwriting({ ...note([HAND, CONTENT, tab("canvas", 0, "Canvas", { hidden: true })]), board: true })).not.toBeNull();
  });

  it("no page of a PDF note, a blank one in front of the PDF included", () => {
    expect(shown([HAND, CONTENT], [BLANK, PDF])).toBe(false);
    expect(shown([HAND, CONTENT], [PDF, BLANK])).toBe(false);
  });

  it("deleting the last PDF page lets the blank page in front of it out: the deletion has to ask", () => {
    const before = { version: 1 as const, runs: [BLANK, PDF] };
    const after = removeNotePage(before, "file1:1", [KEY], 1)!;
    expect(shown([HAND, CONTENT], before.runs)).toBe(false);
    expect(shown([HAND, CONTENT], after.runs)).toBe(true);
  });

  it("in the app a quoted area still draws any listed blank page", () => {
    expect(pageHandwriting(note([CONTENT]), KEY)).not.toBeNull();
    expect(pageHandwriting(note([HAND, CONTENT], [BLANK, PDF]), KEY)).not.toBeNull();
  });
});

describe("what the published site can draw of it", () => {
  const drawingWith = (strokes: boolean) => noteHandwriting({
    ...note([HAND, CONTENT]),
    note_ink: encodeInk(noteDoc({ version: 1, carrier: true, order: [KEY], pages: { [KEY]: { ...blankPageRecord(KEY), ...(strokes
      ? { doc: { version: 1, erased: {}, page: { width: 1000 }, strokes: [{ id: "s", color: "#15130d", size: 4, toolId: "pen", points: [[10, 10], [90, 40]] }] } }
      : {}) } } })!),
  })!;
  const words = (text: string, page = KEY) => encodePageText({ v: 1, pages: { [page]: { boxes: [{ id: "t", x: 10, y: 10, w: 200, text, size: 22, color: "#000000", align: "left", updated_at: "" }] } } });

  it("strokes, or words in a text box on one of its pages", () => {
    expect(siteShowsHandwriting(drawingWith(true), null, null)).toBe(true);
    expect(siteShowsHandwriting(drawingWith(false), words("secret"), null)).toBe(true);
    expect(siteRegionPicture(drawingWith(false), { page: KEY, x: 0, y: 0, w: 500, h: 500 }, words("secret")).kind).toBe("picture");
  });

  it("nothing for a blank page, an empty box, or a box of a page that is not there", () => {
    expect(siteShowsHandwriting(drawingWith(false), null, null)).toBe(false);
    expect(siteShowsHandwriting(drawingWith(false), words("  "), null)).toBe(false);
    expect(siteShowsHandwriting(drawingWith(false), words("secret", "gone"), null)).toBe(false);
  });
});
