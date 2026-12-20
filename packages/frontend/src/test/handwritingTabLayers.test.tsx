// @vitest-environment jsdom
// The text boxes and pictures of a note's 「手寫」 tab (issue #2487): both paths of the tab — a notebook whose pages are listed in
// `note_pages` (NotePagesBook, PDF pages as backgrounds) and one without a list (InkNodeView straight) — read `page_text` and
// `page_images` with the strokes and hand them to the surface as the 「內容」 tab does (hooks/usePageLayerSources): what is stored is
// drawn on its page, and a picture put in or a box typed is saved by the layer's own writer under the note, from the stored value.
// A picture dropped or pasted on the tab goes the way of 「插入」. Read-only shows them and changes nothing; a version put back
// from History reads them again. A tab without a page list on a note whose 「內容」 is a handwriting page shows none: both would be
// the page `page`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import HandwritingPane from "../modules/handwriting/HandwritingPane";
import { apiFetch } from "../lib/api";
import type { ContentNode } from "@onden/contract";
import { announceDrawingRestored } from "../lib/drawingChanges";
import { decodePageImages } from "@onden/markdown/page-images";
import { decodePageText } from "@onden/markdown/page-text";
import { encodeNotePages, type NotePages } from "@onden/markdown/note-pages";
import { fakePdf, settlePdf } from "./helpers/fakePdf";
import { stubPagesNearScreen } from "./helpers/nearScreen";

vi.mock("../lib/pdf/pdfjs", async () => (await import("./helpers/fakePdf")).fakePdfjsModule());
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), apiFetch: vi.fn() }));
vi.mock("../lib/data/inkWriter", async (original) => ({ ...await original<typeof import("../lib/data/inkWriter")>(), saveInk: vi.fn() }));
vi.mock("../lib/data/notePagesWriter", () => ({ saveNotePages: vi.fn() }));
const savePageImages = vi.hoisted(() => vi.fn<(nodeId: string, value: string, base: string | null) => void>());
vi.mock("../lib/data/pageImagesWriter", async (original) => ({ ...await original<typeof import("../lib/data/pageImagesWriter")>(), savePageImages }));
const savePageText = vi.hoisted(() => vi.fn<(nodeId: string, value: string, base: string | null) => void>());
vi.mock("../lib/data/pageTextWriter", async (original) => ({ ...await original<typeof import("../lib/data/pageTextWriter")>(), savePageText }));
const addToast = vi.hoisted(() => vi.fn());
vi.mock("../lib/appStore", async (original) => ({ ...await original<typeof import("../lib/appStore")>(), addToast }));
const uploadMedia = vi.hoisted(() => vi.fn<(file: Blob, name?: string) => Promise<string>>());
vi.mock("../lib/data/media", async (original) => ({ ...await original<typeof import("../lib/data/media")>(), uploadMedia }));

const node: ContentNode = { id: "n1", title: "Lecture", slug: "lecture", markdown: "", node_type: "content", source_type: "manual" };
const FILE = "0123456789abcdef0123456789abcdef.png";
const list: NotePages = { version: 1, runs: [{ id: "b1", kind: "blank" }, { id: "r1", kind: "pdf", file: "/api/media/a.pdf", from: 1, to: 2 }] };
const image = (id: string) => ({ id, x: 100, y: 120, w: 200, h: 150, src: `/api/media/${FILE}`, alt: "diagram", updated_at: "2026-12-01T00:00:00.000Z" });
const textBox = (id: string, text: string) => ({ id, x: 80, y: 60, w: 320, size: 22, text, updated_at: "2026-12-01T00:00:00.000Z" });
const pictures = (pageKey: string, ...ids: string[]) => JSON.stringify({ v: 1, pages: { [pageKey]: { images: ids.map(image) } } });
const boxes = (pageKey: string, text: string) => JSON.stringify({ v: 1, pages: { [pageKey]: { boxes: [textBox("t1", text)] } } });
const photo = () => new File(["x"], "week 3.png", { type: "image/png" });

let stored: Array<{ key: string; value: string }> = [];
async function open(attrs: Array<{ key: string; value: string }>, canEdit = true) {
  stored = attrs;
  vi.mocked(apiFetch).mockImplementation(async (path) => new Response(JSON.stringify(String(path).startsWith(`/api/nodes/${node.id}/attributes?`) ? stored : []), { status: 200 }));
  const view = render(<HandwritingPane node={node} canEdit={canEdit} onOpenNode={() => {}} />);
  await waitFor(() => expect(document.querySelector(".pagebook")).not.toBeNull(), { timeout: 15_000 });
  await settlePdf();
  await settle();
  return view;
}
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); });
const picturesOn = (key: string) => [...document.querySelectorAll(`[data-page-key="${key}"] [data-page-image]`)].map((el) => el.getAttribute("data-page-image"));
const boxesOn = (key: string) => [...document.querySelectorAll(`[data-page-key="${key}"] [data-page-text-box]`)].map((el) => el.textContent);
/** The page most of the view is over (PageBook mainVisiblePage): where a picture put in lands. */
function onScreen(key: string) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const inView = this.classList.contains("pagebook-scroll") || this.dataset.pageKey === key;
    return { top: inView ? 0 : 5000, bottom: inView ? 800 : 5800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
}
const lastImages = () => decodePageImages(savePageImages.mock.calls.at(-1)![1]);
const insert = (files: File[]) => act(async () => {
  fireEvent.change(document.querySelector('[data-ink-insert-input="library"]')!, { target: { files } });
});

beforeEach(() => {
  fakePdf.reset();
  fakePdf.pages = [{ width: 600, height: 800 }, { width: 600, height: 800 }];
  stubPagesNearScreen();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  // jsdom decodes no picture: one of 400 × 300 is "read".
  vi.stubGlobal("Image", class { naturalWidth = 400; naturalHeight = 300; onload: (() => void) | null = null; onerror: (() => void) | null = null; set src(_: string) { queueMicrotask(() => this.onload?.()); } });
  vi.stubGlobal("URL", class extends URL { static createObjectURL = () => "blob:fake"; static revokeObjectURL = () => {}; });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("pagebook-scroll") ? 624 : 0; });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return (this.classList.contains("page-ink-canvas") ? null : {}) as unknown as CanvasRenderingContext2D;
  });
  addToast.mockReset();
  uploadMedia.mockReset().mockResolvedValue(`/api/media/${FILE}`);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); savePageImages.mockReset(); savePageText.mockReset(); });

describe("a 手寫 tab whose pages are listed in note_pages (PDF pages)", () => {
  const listed = { key: "note_pages", value: encodeNotePages(list) };

  it("draws the stored pictures and text boxes on their pages, the PDF page's among them", async () => {
    await open([listed, { key: "page_images", value: pictures("r1:2", "i1") }, { key: "page_text", value: boxes("b1", "第三週") }]);
    expect(picturesOn("r1:2")).toEqual(["i1"]);
    expect(picturesOn("r1:1")).toEqual([]);
    expect(boxesOn("b1")).toEqual(["第三週"]);
    // On the PDF page: over its picture (the background), under the strokes, as on the 「內容」 tab.
    const sheet = document.querySelector('[data-page-key="r1:2"]')!;
    const order = [...sheet.querySelectorAll("[data-pdf-page], .page-image-layer--art, .page-ink-surface")].map((el) =>
      el.matches("[data-pdf-page]") ? "pdf" : el.matches(".page-image-layer--art") ? "pictures" : "strokes");
    expect(order.indexOf("pdf")).toBeLessThan(order.indexOf("pictures"));
  });

  it("「插入」 puts a picture on the PDF page on screen, saved to page_images under that page's key from the stored value", async () => {
    const before = pictures("r1:2", "i1");
    await open([listed, { key: "page_images", value: before }]);
    onScreen("r1:1");
    await insert([photo()]);
    await waitFor(() => expect(savePageImages).toHaveBeenCalledTimes(1));
    const [nodeId, , base] = savePageImages.mock.calls[0]!;
    expect(nodeId).toBe("n1");
    expect(base).toBe(before); // the merge on the server starts from what this tab read
    expect(lastImages().pages["r1:1"]?.images.map((i) => i.alt)).toEqual(["week 3"]);
    expect(lastImages().pages["r1:2"]?.images.map((i) => i.id)).toEqual(["i1"]);
    expect(picturesOn("r1:1")).toHaveLength(1);
  });

  it("a picture dropped on the tab goes on the page on screen, as 「插入」 puts one", async () => {
    await open([listed]);
    onScreen("b1");
    await act(async () => { fireEvent.drop(document.querySelector(".handwriting-pane")!, { dataTransfer: { files: [photo()], items: [] } }); });
    await waitFor(() => expect(savePageImages).toHaveBeenCalledTimes(1));
    expect(lastImages().pages.b1?.images).toHaveLength(1);
  });

  it("read-only (may not change the note): shown, no 「插入」, nothing saved", async () => {
    await open([listed, { key: "page_images", value: pictures("r1:2", "i1") }, { key: "page_text", value: boxes("r1:1", "看得到") }], false);
    expect(picturesOn("r1:2")).toEqual(["i1"]);
    expect(boxesOn("r1:1")).toEqual(["看得到"]);
    expect(document.querySelector("[data-ink-insert]")).toBeNull();
    expect(document.querySelector("[data-page-image-box]")).toBeNull();
    cleanup();
    expect(savePageImages).not.toHaveBeenCalled();
    expect(savePageText).not.toHaveBeenCalled();
  });
});

describe("a 手寫 tab without a page list", () => {
  it("draws the stored pictures and text boxes on its page", async () => {
    await open([{ key: "page_images", value: pictures("page", "i1", "i2") }, { key: "page_text", value: boxes("page", "筆記") }]);
    expect(picturesOn("page")).toEqual(["i1", "i2"]);
    expect(boxesOn("page")).toEqual(["筆記"]);
  });

  it("「插入」 adds a picture and the Text tool a box, each saved by its own writer under the note", async () => {
    await open([]);
    onScreen("page");
    await insert([photo()]);
    await waitFor(() => expect(savePageImages).toHaveBeenCalledTimes(1));
    expect(savePageImages.mock.calls[0]![0]).toBe("n1");
    expect(savePageImages.mock.calls[0]![2]).toBeNull();
    expect(lastImages().pages.page?.images).toHaveLength(1);

    fireEvent.click(document.querySelector('[data-ink-tool="text"]')!);
    const stage = document.querySelector('[data-page-key="page"] .page-ink-surface')!;
    fireEvent.pointerDown(stage, { clientX: 120, clientY: 300, pointerId: 1, pointerType: "touch", button: 0 });
    fireEvent.pointerUp(stage, { clientX: 120, clientY: 300, pointerId: 1, pointerType: "touch", button: 0 });
    act(() => { fireEvent.change(screen.getByRole("textbox"), { target: { value: "重點" } }); });
    cleanup(); // leaving the tab saves what is typed at once
    expect(savePageText).toHaveBeenCalledTimes(1);
    expect(savePageText.mock.calls[0]![0]).toBe("n1");
    expect(decodePageText(savePageText.mock.calls[0]![1]).pages.page?.boxes.map((b) => b.text)).toEqual(["重點"]);
  });

  it("a pasted picture goes on the page; a paste into a text box is the box's own", async () => {
    await open([{ key: "page_text", value: boxes("page", "筆記") }]);
    onScreen("page");
    await act(async () => { fireEvent.paste(document.querySelector(".pagebook")!, { clipboardData: { files: [photo()], getData: () => "" } }); });
    await waitFor(() => expect(savePageImages).toHaveBeenCalledTimes(1));
    const area = document.createElement("textarea");
    document.querySelector(".pagebook")!.appendChild(area);
    await act(async () => { fireEvent.paste(area, { clipboardData: { files: [photo()], getData: () => "" } }); });
    await settle();
    expect(savePageImages).toHaveBeenCalledTimes(1);
  });

  it("on a note whose 「內容」 is a handwriting page (same page key) shows none of its boxes or pictures and offers no Text tool", async () => {
    const page = JSON.stringify({ version: 1, strokes: [], erased: {}, page: { width: 1000 } });
    await open([{ key: "ink_data", value: page }, { key: "page_images", value: pictures("page", "i1") }, { key: "page_text", value: boxes("page", "內容的") }]);
    expect(picturesOn("page")).toEqual([]);
    expect(boxesOn("page")).toEqual([]);
    expect(document.querySelector('[data-ink-tool="text"]')).toBeNull();
    expect(document.querySelector("[data-ink-insert]")).toBeNull();
  });

  it("on that note a picture dropped or pasted is not uploaded: nothing would show it, so a short hint says so", async () => {
    const page = JSON.stringify({ version: 1, strokes: [], erased: {}, page: { width: 1000 } });
    await open([{ key: "ink_data", value: page }]);
    onScreen("page");
    await act(async () => { fireEvent.drop(document.querySelector(".handwriting-pane")!, { dataTransfer: { files: [photo()], items: [] } }); });
    await act(async () => { fireEvent.paste(document.querySelector(".pagebook")!, { clipboardData: { files: [photo()], getData: () => "" } }); });
    await settle();
    expect(uploadMedia).not.toHaveBeenCalled();
    expect(savePageImages).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledTimes(2);
  });

  it("an old PDF note's 「內容」 (its pages keyed pdf:<n>) does not keep them away", async () => {
    await open([{ key: "ink_data", value: JSON.stringify({ version: 1, pages: {} }) }, { key: "page_images", value: pictures("page", "i1") }]);
    expect(picturesOn("page")).toEqual(["i1"]);
  });

  it("reads them again when a version is put back from History", async () => {
    await open([{ key: "page_images", value: pictures("page", "i1") }]);
    expect(picturesOn("page")).toEqual(["i1"]);
    stored = [{ key: "page_images", value: pictures("page", "i9") }];
    act(() => announceDrawingRestored("n1"));
    await waitFor(() => expect(picturesOn("page")).toEqual(["i9"]), { timeout: 15_000 });
  });
});
