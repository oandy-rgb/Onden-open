import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateNote } from "../lib/data";
import { pagesFromPdfUrl, pdfNoteShape, pdfTextAsBody, pdfTextFromUploadBody } from "@onden/markdown/note-pages";

const extractPdfText = vi.fn();
const extractPdfPageTexts = vi.fn();
const loadPdfCore = vi.fn();
vi.mock("../lib/pdf/pdfjs", async (original) => ({ ...(await original<typeof import("../lib/pdf/pdfjs")>()), loadPdfCore: () => loadPdfCore() }));
vi.mock("../lib/pdf/extractText", async (original) => ({
  ...(await original<typeof import("../lib/pdf/extractText")>()),
  extractPdfText: (file: File) => extractPdfText(file),
  // A stand-in read gives each page's text; its lines are made from it (one line a page), as the real read gives both.
  extractPdfPageTexts: async (file: File) => {
    const read = await extractPdfPageTexts(file) as { status: string; pages: string[]; lines?: unknown };
    return { lines: read.pages.map((text) => (text.trim() ? [{ text, box: [50, 60, 400, 12] }] : [])), ...read };
  },
}));

/** A made note with its minted page-run id written as "RUN", so two makes of the same file compare equal. */
function sameRun(input: CreateNote): CreateNote {
  const pages = input.attributes?.find((a) => a.key === "note_pages")?.value;
  const run = pages ? (JSON.parse(pages) as { runs: Array<{ id: string }> }).runs[0]!.id : null;
  return run ? JSON.parse(JSON.stringify(input).split(run).join("RUN")) as CreateNote : input;
}
const PDF_VIEWS = [
  { layout: "handwriting", name: "PDF", pin_order: 0 },
  { layout: "content", name: "Content", pin_order: 1, layout_config: { hidden: true } },
];

const { makeNoteFromFile, newNoteResult, goesIntoNote, NEW_NOTE_ACCEPT, INTO_NOTE_ACCEPT, PDF_NOTE_ACCEPT } = await import("../lib/fileIntake");
const { createPdfNote, PDF_TEXT_FAILED_MESSAGE } = await import("../lib/pdf/pdfNote");
const { createKindsFor } = await import("../lib/createKinds");
const { INSERT_MEDIA_ACCEPT, splitDroppedFiles } = await import("../lib/mediaInsert");

const file = (name: string, type = "") => new File(["x"], name, { type });
const KINDS = [
  { name: "paper.pdf", type: "application/pdf", note: "pdf-note", inline: false },
  { name: "photo.png", type: "image/png", note: "embed-note", inline: true },
  { name: "talk.mp3", type: "audio/mpeg", note: "embed-note", inline: true },
  { name: "clip.mp4", type: "video/mp4", note: "embed-note", inline: true },
  { name: "report.docx", type: "", note: "link-note", inline: false },
  { name: "sheet.xlsx", type: "", note: "link-note", inline: false },
  { name: "mail.eml", type: "", note: "link-note", inline: false },
  { name: "readme.txt", type: "text/plain", note: "link-note", inline: false },
] as const;

describe("the one definition: file kind → what is made", () => {
  beforeEach(() => {
    extractPdfText.mockReset(); extractPdfText.mockResolvedValue({ status: "text", text: "Hello paper" });
    extractPdfPageTexts.mockReset(); extractPdfPageTexts.mockResolvedValue({ status: "text", pages: ["Hello paper", "", "Page three"] });
  });

  it.each(KINDS)("$name: every entry makes the same new note, and the picker accepts it", async ({ name, type, note, inline }) => {
    const f = file(name, type);
    expect(newNoteResult(f)).toBe(note);
    expect(goesIntoNote(f)).toBe(inline);
    expect(NEW_NOTE_ACCEPT).toContain(name.slice(name.lastIndexOf(".")));

    // the editor's drop (and the `/` menu's PDF page): the door calls makeNoteFromFile with its own create
    const dropped: CreateNote[] = [];
    await makeNoteFromFile(f, { upload: async () => "/api/media/m1", create: async (i) => { dropped.push(i); return i; }, notify: vi.fn() });
    // the create sheet's 「上傳檔案」 (and the phone's file picker): the real entry from createKinds
    const sheet: CreateNote[] = [];
    await createKindsFor(() => true).find((k) => k.id === "upload")!.run({
      pickAndUpload: (accept: string, after: (f: File, u: () => Promise<string>) => Promise<string>) => { expect(accept).toBe(NEW_NOTE_ACCEPT); return after(f, async () => "/api/media/m1"); },
      createNote: async (i: CreateNote) => { sheet.push(i); return "id"; }, notify: vi.fn(),
    } as never);
    expect(sheet.map(sameRun)).toEqual(dropped.map(sameRun));
    expect(dropped).toHaveLength(1);
    if (note === "pdf-note") {
      // The note IS the PDF's pages: one run of every page, the text by page key (not in the body), 「PDF」 first and 「內容」 hidden.
      expect(sameRun(dropped[0]!)).toEqual({
        title: "paper", markdown: "",
        attributes: [
          { key: "note_pages", value: JSON.stringify({ version: 1, runs: [{ id: "RUN", kind: "pdf", file: "/api/media/m1", from: 1, to: null }] }) },
          // Each page's lines with where they are (a page without text has none: it is recognised later), and the text made from them.
          { key: "pdf_lines", value: JSON.stringify({ "RUN:1": { source: "pdf", lines: [{ text: "Hello paper", box: [50, 60, 400, 12] }] }, "RUN:3": { source: "pdf", lines: [{ text: "Page three", box: [50, 60, 400, 12] }] } }) },
          { key: "pdf_text", value: JSON.stringify({ "RUN:1": "Hello paper", "RUN:3": "Page three" }) },
        ],
        views: PDF_VIEWS,
      });
    } else {
      expect(dropped[0]!.markdown).toBe(`${note === "embed-note" ? "!" : ""}[${name.replace(/\.[^.]+$/, "")}](/api/media/m1)\n`);
      expect(dropped[0]!.attributes).toBeUndefined();
    }

    // dropped into a note's text (and the `/` menu): a PDF still makes the older shape there, until that door adds pages to the note itself
    const inText: CreateNote[] = [];
    await makeNoteFromFile(f, { upload: async () => "/api/media/m1", create: async (i) => { inText.push(i); return i; }, notify: vi.fn(), inText: true });
    if (note === "pdf-note") expect(inText[0]).toEqual({ title: "paper", markdown: "```\nHello paper\n```\n", attributes: [{ key: "pdf_url", value: "/api/media/m1" }] });
    else expect(inText).toEqual(dropped);

    // into the open note's text: a drop splits the file the way the definition says
    const split = splitDroppedFiles([f]);
    expect(split.media.length === 1).toBe(inline);
  });

  it("the pickers' accept values come from the definition", () => {
    expect(INSERT_MEDIA_ACCEPT).toBe(INTO_NOTE_ACCEPT);
    expect(PDF_NOTE_ACCEPT).toContain(".pdf");
    expect(PDF_NOTE_ACCEPT).not.toContain(".docx");
  });

  it("a file nothing takes makes no note", async () => {
    expect(newNoteResult(file("archive.zip"))).toBeNull();
    await expect(makeNoteFromFile(file("archive.zip"), { upload: async () => "/u", create: vi.fn(), notify: vi.fn() })).rejects.toThrow();
  });
});

describe("a PDF note's text", () => {
  beforeEach(() => { extractPdfPageTexts.mockReset(); extractPdfPageTexts.mockResolvedValue({ status: "text", pages: ["Hello paper"] }); });
  const pdf = file("First_English.pdf", "application/pdf");

  it("tells the person once when the text could not be read, but still makes the note", async () => {
    extractPdfPageTexts.mockResolvedValue({ status: "failed", pages: [] });
    const notify = vi.fn(); const create = vi.fn(async () => "id");
    await createPdfNote(pdf, { upload: async () => "/u", create, notify });
    expect(create).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toBe(PDF_TEXT_FAILED_MESSAGE);
  });
  it("says nothing for a scan (no text layer)", async () => {
    extractPdfPageTexts.mockResolvedValue({ status: "none", pages: [""] });
    const notify = vi.fn();
    await createPdfNote(pdf, { upload: async () => "/u", create: async () => "id", notify });
    expect(notify).not.toHaveBeenCalled();
  });
  it("makes no note when the upload fails", async () => {
    const create = vi.fn();
    await expect(createPdfNote(pdf, { upload: async () => { throw new Error("x"); }, create, notify: vi.fn() })).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });
});

describe("a PDF's own text is only text in its note (the older shape, a PDF dropped into text)", () => {
  it("links, attributes and tags written in the paper are not read as the note's own", async () => {
    const { wikilinkBodies, attributeLines } = await import("@onden/markdown");
    const paper = "See [[1]] and [[Some Note|x]].\n#year=2020\nauthor:: Someone\nA [k:: v] inline.\n```\nfence inside the paper\n```\n";
    extractPdfText.mockResolvedValue({ status: "text", text: paper });
    const made: CreateNote[] = [];
    await createPdfNote(file("p.pdf", "application/pdf"), { upload: async () => "/u", create: async (i) => { made.push(i); return i; }, notify: vi.fn(), inText: true });
    const body = made[0]!.markdown!;
    expect(wikilinkBodies(body)).toEqual([]);
    expect(attributeLines(body)).toEqual([]);
    expect(body.replace(/\u200b/g, "")).toContain("[[1]]"); // the words are all still there for search and the AI
    expect(body).toContain("author:: Someone");
  });
});

describe("reading stops at the text limit", () => {
  it("does not read the pages after the limit", async () => {
    const { PDF_TEXT_CHAR_LIMIT } = await import("../lib/pdf/extractText");
    const getPage = vi.fn(async () => ({ getTextContent: async () => ({ items: [{ str: "x".repeat(PDF_TEXT_CHAR_LIMIT / 2) }] }) }));
    loadPdfCore.mockResolvedValue({ getDocument: () => ({ promise: Promise.resolve({ numPages: 100, getPage }), destroy: async () => undefined }) });
    const { extractPdfText: realExtract } = await vi.importActual<typeof import("../lib/pdf/extractText")>("../lib/pdf/extractText");
    const { text } = await realExtract(new File(["x"], "a.pdf"));
    expect(getPage).toHaveBeenCalledTimes(2);
    expect(text.length).toBeLessThanOrEqual(PDF_TEXT_CHAR_LIMIT);
  });
});

describe("a note made from a PDF keeps the text out of its body", () => {
  beforeEach(() => { extractPdfPageTexts.mockReset(); });
  it("a scan (no text) has no pdf_text at all, and still its pages and tabs", async () => {
    extractPdfPageTexts.mockResolvedValue({ status: "none", pages: ["", " "] });
    const made: CreateNote[] = [];
    await createPdfNote(file("scan.pdf", "application/pdf"), { upload: async () => "/api/media/s1", create: async (i) => { made.push(i); return i; }, notify: vi.fn() });
    expect(made[0]!.markdown).toBe("");
    expect(made[0]!.attributes!.map((a) => a.key)).toEqual(["note_pages"]);
    expect(made[0]!.views).toEqual(PDF_VIEWS);
  });
  it("two notes from the same file get different page keys", async () => {
    extractPdfPageTexts.mockResolvedValue({ status: "text", pages: ["a"] });
    const made: CreateNote[] = [];
    for (let i = 0; i < 2; i++) await createPdfNote(file("x.pdf", "application/pdf"), { upload: async () => "/api/media/x", create: async (input) => { made.push(input); return input; }, notify: vi.fn() });
    expect(made[0]!.attributes![0]!.value).not.toBe(made[1]!.attributes![0]!.value);
  });
});

describe("reading each page's text stops at the text limit", () => {
  it("keeps the pages in order, cuts the page that crosses the limit and reads no further", async () => {
    const { PDF_TEXT_CHAR_LIMIT } = await import("../lib/pdf/extractText");
    const viewport = { width: 600, convertToViewportPoint: (x: number, y: number) => [x, 800 - y] };
    const getPage = vi.fn(async (n: number) => ({ getViewport: () => viewport, getTextContent: async () => ({ items: [{ str: n === 2 ? "" : "x".repeat(PDF_TEXT_CHAR_LIMIT / 2 + 10), transform: [10, 0, 0, 10, 50, 700], width: 500, hasEOL: true }] }) }));
    loadPdfCore.mockResolvedValue({ getDocument: () => ({ promise: Promise.resolve({ numPages: 100, getPage }), destroy: async () => undefined }) });
    const { extractPdfPageTexts: realExtract } = await vi.importActual<typeof import("../lib/pdf/extractText")>("../lib/pdf/extractText");
    const { pages } = await realExtract(new File(["x"], "a.pdf"));
    expect(getPage).toHaveBeenCalledTimes(3);
    expect(pages[1]).toBe("");
    expect(pages.join("").length).toBeLessThanOrEqual(PDF_TEXT_CHAR_LIMIT);
    expect(pages).toHaveLength(3);
  });
});

describe("the tabs a note made from a PDF is created with", () => {
  it("「PDF」 first and the default, no 「內容」, which 「＋」 can add back with an empty body", async () => {
    const { buildViewTabs, defaultTabKey, CONTENT_TAB } = await import("../lib/viewTabs");
    extractPdfPageTexts.mockReset(); extractPdfPageTexts.mockResolvedValue({ status: "text", pages: ["words"] });
    const made: CreateNote[] = [];
    await createPdfNote(file("paper.pdf", "application/pdf"), { upload: async () => "/api/media/p.pdf", create: async (i) => { made.push(i); return i; }, notify: vi.fn() });
    const base = { canvasImported: true, earnsWhiteboard: false, canManage: true, contentName: "內容", whiteboardName: "白板", contentRemovable: true };
    const views = made[0]!.views!.map((v, i) => ({ id: `v${i}`, tag_id: "", filters: [], sorts: [], group_by: null, visible_fields: [], name: v.name, layout: v.layout, pin_order: v.pin_order ?? 0, layout_config: v.layout_config ?? {} }));
    const tabs = buildViewTabs({ views, ...base });
    expect(tabs.map((tab) => [tab.key, tab.name])).toEqual([["v0", "PDF"]]);
    expect(defaultTabKey(tabs)).toBe("v0");
    // Added back (its record no longer hidden): it shows after 「PDF」, which stays the default; its text is the empty body.
    const shown = buildViewTabs({ views: views.map((v) => (v.layout === "content" ? { ...v, layout_config: {} } : v)), ...base });
    expect(shown.map((tab) => tab.key)).toEqual(["v0", CONTENT_TAB]);
    expect(defaultTabKey(shown)).toBe("v0");
    expect(made[0]!.markdown).toBe("");
    // Negative control: a note with a 手寫 tab but no 「內容」 record opens on 「內容」 as before.
    expect(defaultTabKey(buildViewTabs({ views: [{ ...views[0]!, name: "手寫" }], ...base }))).toBe(CONTENT_TAB);
  });
});

describe("a new upload and the server's conversion of an older PDF note write the same note", () => {
  beforeEach(() => {
    extractPdfPageTexts.mockReset(); extractPdfPageTexts.mockResolvedValue({ status: "text", pages: ["Hello [[1]] paper", "", "Page three"] });
  });

  it("same tabs, same page list (but for the run id), same attributes in the same order; the body is empty in both", async () => {
    const url = "/api/media/p.pdf";
    const made: CreateNote[] = [];
    await createPdfNote(file("paper.pdf", "application/pdf"), { upload: async () => url, create: async (i) => { made.push(i); return i; }, notify: vi.fn() });
    // What backend services/pdfPageConversion.ts planPdfNote passes for an older note of the same file whose body is the upload's text
    // (its only tab records are these; no other tabs, so no pin offset): the run of `pagesFromPdfUrl`, the text under the run id.
    const olderBody = pdfTextAsBody("Hello [[1]] paper\n\n\nPage three");
    const converted = pdfNoteShape({ pages: pagesFromPdfUrl(url), pdfText: { pdf: pdfTextFromUploadBody(olderBody)! }, showContent: false });

    const upload = sameRun(made[0]!);
    expect(upload.markdown).toBe("");
    expect(upload.views).toEqual(converted.tabs);
    // The same attributes in the same order, but for the lines with where they are: only an upload read them (the server has no PDF reader).
    expect(upload.attributes!.map((a) => a.key).filter((key) => key !== "pdf_lines")).toEqual(converted.attributes.map((a) => a.key));
    expect(upload.attributes!.map((a) => a.key)).toEqual(["note_pages", "pdf_lines", "pdf_text"]);
    const listOf = (attrs: ReadonlyArray<{ key: string; value: string }>) => attrs.find((a) => a.key === "note_pages")!.value;
    // The conversion keeps the run id "pdf" so the strokes' `pdf:<n>` keys stay; a new upload mints one. Nothing else differs.
    expect(listOf(upload.attributes!).replace('"RUN"', '"pdf"')).toBe(listOf(converted.attributes));
    // The text: by page for an upload (it read the pages one by one), the whole run's for a conversion (the server has no PDF reader).
    expect(Object.values(JSON.parse(upload.attributes!.find((a) => a.key === "pdf_text")!.value) as Record<string, string>)).toEqual(["Hello [[1]] paper", "Page three"]);
    expect(JSON.parse(converted.attributes.find((a) => a.key === "pdf_text")!.value)).toEqual({ pdf: "Hello [[1]] paper\n\n\nPage three" });
  });
});
