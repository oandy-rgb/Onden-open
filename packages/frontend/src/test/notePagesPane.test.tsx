// @vitest-environment jsdom
// The 「手寫」 tab of a note whose pages are listed in `note_pages`: blank pages and three pages of a PDF file, in order, with the
// file as each PDF page's background; strokes drawn on a PDF page and on a blank page come back after a reload; a PDF file that
// is not on this device is said in a sentence; a note made before (note_ink alone, a PDF note) is shown as it was.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import HandwritingPane from "../modules/handwriting/HandwritingPane";
import { apiFetch, type ContentNode } from "../lib/api";
import { announceDrawingChangesOf } from "../lib/drawingChanges";
import { reads } from "../lib/data";
import { setData } from "../lib/appStore";
import * as recovery from "../lib/data/writeRecovery";
import { saveInk } from "../lib/data/inkWriter";
import { saveNotePages } from "../lib/data/notePagesWriter";
import { encodeInk, type InkDocument } from "@onden/markdown/ink";
import { encodeNotePages, expandNotePages, type NotePages } from "@onden/markdown/note-pages";
import { fakePdf, settlePdf } from "./helpers/fakePdf";

// Reading the scanned pages (useScanReading) has its own tests (scanReading.test.tsx): here every page already has its text.
vi.mock("../lib/pdf/ocr", () => ({ readMissingPageText: async () => ({ state: "done", read: 0, left: 0, lines: {} }) }));
vi.mock("../lib/pdf/pdfjs", async () => (await import("./helpers/fakePdf")).fakePdfjsModule());
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), apiFetch: vi.fn() }));
vi.mock("../lib/data/notePagesWriter", () => ({ saveNotePages: vi.fn() }));
vi.mock("../lib/data/inkWriter", async (original) => ({ ...await original<typeof import("../lib/data/inkWriter")>(), saveInk: vi.fn((await import("./helpers/inkSaveFake")).savedAsSent) }));
// 「刪除這一頁」 asks first; its other layers (page_text, page_images, pdf_text) have their own test (notePageLayers.test.ts).
const asked = vi.hoisted(() => ({ answer: true, messages: [] as string[] }));
vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: vi.fn(async (message: string) => { asked.messages.push(message); return asked.answer; }) }));
const layers = vi.hoisted(() => ({ removed: [] as string[], putBack: 0 }));
vi.mock("../modules/handwriting/pageLayers", () => ({ removePageFromLayers: vi.fn(async (_id: string, key: string) => { layers.removed.push(key); return () => { layers.putBack += 1; }; }) }));
const pdfAdds = vi.hoisted(() => ({ calls: [] as Array<{ choices: Array<{ file: string; pages: unknown }>; after: unknown; listValue: unknown }> }));
vi.mock("../lib/pdf/pdfNote", async (original) => ({
  ...await original<typeof import("../lib/pdf/pdfNote")>(),
  addPdfsToNotePages: vi.fn(async (choices: Array<{ file: File; pages: unknown }>, args: { after: unknown; listValue: unknown }) => {
    pdfAdds.calls.push({ choices: choices.map((c) => ({ file: c.file.name, pages: c.pages })), after: args.after, listValue: args.listValue });
    return args.listValue;
  }),
}));
const app = vi.hoisted(() => ({ online: true, toasts: [] as Array<{ message: string; action?: { label: string; onClick: () => void } }> }));
vi.mock("../lib/appStore", async (original) => ({
  ...await original<typeof import("../lib/appStore")>(),
  addToast: (message: string, _kind?: string, action?: { label: string; onClick: () => void }) => { app.toasts.push({ message, action }); },
  useOnline: () => app.online,
}));

const node: ContentNode = { id: "n1", title: "Lecture", slug: "lecture", markdown: "words", node_type: "content", source_type: "manual" };
const list: NotePages = { version: 1, runs: [{ id: "b1", kind: "blank" }, { id: "r1", kind: "pdf", file: "/api/media/a.pdf", from: 1, to: 3 }, { id: "b2", kind: "blank" }] };
const sheets = () => [...document.querySelectorAll<HTMLElement>("[data-page-key]")].map((s) => s.dataset.pageKey);

async function open(attrs: Array<{ key: string; value: string }>, canEdit = true) {
  vi.mocked(apiFetch).mockImplementation(async (path) => new Response(JSON.stringify(String(path).startsWith(`/api/nodes/${node.id}/attributes?`) ? attrs : []), { status: 200 }));
  const view = render(<HandwritingPane node={node} canEdit={canEdit} onOpenNode={() => {}} />);
  await waitFor(() => expect(document.querySelector(".pagebook, .handwriting-pane-notice")).not.toBeNull(), { timeout: 15_000 });
  await settlePdf();
  await act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); });
  return view;
}

let clock = 0;
/** A stroke on page `key`; the pen is down until the returned function lifts it. */
function startStroke(key: string, points: Array<[number, number]>) {
  const surface = document.querySelector(`[data-page-key="${key}"] .page-ink-surface`) as HTMLElement;
  Object.assign(surface, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
  const event = (type: string, [x, y]: [number, number], t: number) => {
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(e, { pointerId: 1, pointerType: "pen", button: 0, clientX: x, clientY: y, pressure: 0.5, getCoalescedEvents: () => [] });
    Object.defineProperty(e, "timeStamp", { value: t });
    return e;
  };
  clock += 2000;
  act(() => {
    surface.dispatchEvent(event("pointerdown", points[0]!, clock));
    points.slice(1).forEach((p, i) => surface.dispatchEvent(event("pointermove", p, clock + 20 * (i + 1))));
  });
  return () => act(() => { surface.dispatchEvent(event("pointerup", points[points.length - 1]!, clock + 20 * points.length)); });
}
function drag(key: string, points: Array<[number, number]>) {
  startStroke(key, points)();
}

beforeEach(() => {
  fakePdf.reset();
  fakePdf.pages = [{ width: 600, height: 800 }, { width: 600, height: 800 }, { width: 600, height: 800 }];
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("pagebook-scroll") ? 624 : 0; });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return (this.classList.contains("page-ink-canvas") ? null : { drawImage: () => {} }) as unknown as CanvasRenderingContext2D;
  });
});
afterEach(() => {
  cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.mocked(saveInk).mockReset(); vi.mocked(saveNotePages).mockReset(); localStorage.clear();
  asked.answer = true; asked.messages = []; layers.removed = []; layers.putBack = 0; pdfAdds.calls = []; app.online = true; app.toasts = [];
});

/** The page most of the view is over (PageBook mainVisiblePage): `key` fills the view, the others are off it. */
function onScreen(key: string) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const inView = this.classList.contains("pagebook-scroll") || this.dataset.pageKey === key;
    return { top: inView ? 0 : 5000, bottom: inView ? 800 : 5800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
}
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); });
const writtenList = (call = -1) => JSON.parse(vi.mocked(saveNotePages).mock.calls.at(call)![1]) as NotePages;
async function chooseInMenu(label: string) {
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  fireEvent.click(await screen.findByText(label));
  await settle();
}

describe("a note whose pages are listed in note_pages", () => {
  it("another device's page order reaches both panes at once, with the strokes drawn since", async () => {
    const attrs = [{ key: "note_pages", value: encodeNotePages(list) }];
    const left = await open(attrs), right = await open(attrs);
    const order = (view: { container: HTMLElement }) => [...view.container.querySelectorAll<HTMLElement>("[data-page-key]")].map((el) => el.dataset.pageKey);
    const before = order(left);
    expect(order(right)).toEqual(before);
    const moved: NotePages = { version: 1, runs: [list.runs[2]!, list.runs[1]!, list.runs[0]!] };
    const value = encodeNotePages(moved);
    vi.spyOn(reads.notes, "listedInk").mockResolvedValue({ pages: value, ink: null });
    await act(async () => { announceDrawingChangesOf({ attributes: { upsert: [{ node_id: node.id, key: "note_pages", value }] } }); });
    await settle();
    expect(order(left)).toEqual(["b2", "r1:1", "r1:2", "r1:3", "b1"]);
    expect(order(right)).toEqual(order(left));
    expect(saveNotePages).not.toHaveBeenCalled();
    expect(saveInk).not.toHaveBeenCalled();
    // The next page added goes after the list as the server holds it now.
    fireEvent.click(within(left.container).getByText("+ Add page"));
    fireEvent.click(await screen.findByText("Blank page"));
    await settle();
    const written = writtenList().runs.map((run) => run.id);
    expect(written).toHaveLength(4);
    expect(["b2", "r1", "b1"].map((id) => written.indexOf(id))).toEqual([...["b2", "r1", "b1"].map((id) => written.indexOf(id))].sort((x, y) => x - y));
    expect(vi.mocked(saveNotePages).mock.calls[0]![2]).toBe(value);
  });

  it("a page another device added is not taken, and the screen says to reopen the note", async () => {
    const attrs = [{ key: "note_pages", value: encodeNotePages(list) }];
    const view = await open(attrs);
    const more: NotePages = { ...list, runs: [...list.runs, { id: "extra", kind: "blank" }] };
    const value = encodeNotePages(more);
    vi.spyOn(reads.notes, "listedInk").mockResolvedValue({ pages: value, ink: null });
    await act(async () => { announceDrawingChangesOf({ attributes: { upsert: [{ node_id: node.id, key: "note_pages", value }] } }); });
    await settle();
    expect(within(view.container).getByRole("status")).toHaveTextContent(/changed on another device.*Reopen/);
    expect(view.container.querySelectorAll(".page-ink-surface")).toHaveLength(5);
  });

  it.each(["clean", "dirty", "pen down", "split run", "unconfirmed", "reordered", "new prefix"])(
    "keeps the old PDF but stops drawing on a confirmed replacement (%s)", async (scenario) => {
      const attrs = [{ key: "note_pages", value: encodeNotePages(list) }];
      const left = await open(attrs), right = await open(attrs);
      const file = "/api/media/b.pdf";
      const changed: NotePages = { version: 1, runs: scenario === "reordered" ? [...list.runs].reverse()
        : [{ id: scenario === "split run" ? "tail" : "r1", kind: "pdf", file, from: 2, to: 3, keyPrefix: scenario === "new prefix" ? "new" : "r1" }] };
      const value = encodeNotePages(changed);
      vi.spyOn(reads.notes, "listedInk").mockResolvedValue(scenario === "unconfirmed" ? null : { pages: value, ink: null });
      const keep = vi.spyOn(recovery, "preserveDirectRejection").mockResolvedValue();
      const inked = scenario === "dirty" || scenario === "pen down";
      const lift = inked ? startStroke("r1:2", [[100, 100], [200, 150], [300, 200]]) : null;
      if (scenario === "dirty") lift!();
      await act(async () => { announceDrawingChangesOf({ attributes: { upsert: [{ node_id: node.id, key: "note_pages", value }] } }); });
      await settle();
      if (scenario === "pen down") {
        expect(document.querySelectorAll(".page-ink-surface").length, "the stroke in hand is not cut off").toBeGreaterThan(0);
        lift!();
        await settle();
      }
      const locked = !["unconfirmed", "reordered", "new prefix"].includes(scenario);
      for (const view of [left, right]) {
        expect(view.container.querySelectorAll(".page-ink-surface")).toHaveLength(locked ? 0 : 5);
        if (locked) {
          expect(within(view.container).getByRole("status")).toHaveTextContent(/PDF.*replaced.*Reopen/);
          expect(within(view.container).queryByText("+ Add page")).toBeNull();
          expect(view.container.querySelector('[data-page-key="r1:1"]')).not.toBeNull();
        }
        if (inked) expect(view.container.querySelector('[data-page-key="r1:2"] .page-ink-svg')).not.toBeNull();
      }
      if (inked) {
        expect(keep).toHaveBeenCalledTimes(1);
        const request = keep.mock.calls[0]![0];
        expect(request.path).toBe("/api/nodes/n1/attributes/note_ink");
        expect(JSON.parse(JSON.parse(request.body!).value).morePages.pages["r1:2"].doc.strokes).toHaveLength(1);
      } else expect(keep).not.toHaveBeenCalled();
      expect(saveInk).not.toHaveBeenCalled();
      expect(saveNotePages).not.toHaveBeenCalled();
    });

  it("both panes insert from the latest list, even when a late reader loads the old version", async () => {
    const attrs = [{ key: "note_pages", value: encodeNotePages(list) }];
    const left = await open(attrs);
    const add = async (container: HTMLElement) => {
      fireEvent.click(within(container).getByText("+ Add page"));
      fireEvent.click(await screen.findByText("Blank page"));
      await settle();
    };
    onScreen("b2");
    await add(left.container);
    const first = writtenList();
    const right = await open(attrs);
    const order = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>("[data-page-key]")].map(el => el.dataset.pageKey);
    expect(order(right.container)).toEqual(order(left.container));
    await add(right.container);
    expect(vi.mocked(saveNotePages).mock.calls[1]![2]).toBe(encodeNotePages(first));
    expect(order(left.container)).toEqual(order(right.container));
    expect(order(left.container)).toHaveLength(7);
    const second = writtenList();
    left.unmount();
    await add(right.container);
    expect(vi.mocked(saveNotePages).mock.calls[2]![2]).toBe(encodeNotePages(second));
    expect(sheets()).toHaveLength(8);
  });

  it("deleting and restoring a PDF page updates both sides", async () => {
    const attrs = [{ key: "note_pages", value: encodeNotePages(list) }];
    const left = await open(attrs);
    await open(attrs);
    onScreen("r1:2");
    fireEvent.click(within(left.container).getByRole("button", { name: "More" }));
    fireEvent.click(await screen.findByText("Delete this page…"));
    await settle();
    const remaining = ["b1", "r1:1", "r1:3", "b2"];
    expect(sheets()).toEqual([...remaining, ...remaining]);
    act(() => app.toasts.find(toast => toast.message === "Page deleted.")!.action!.onClick());
    await settle();
    const restored = ["b1", "r1:1", "r1:2", "r1:3", "b2"];
    expect(sheets()).toEqual([...restored, ...restored]);
  });

  it("shows blank, the PDF's three pages, blank — in order, each PDF page drawn from the file", async () => {
    await open([{ key: "note_pages", value: encodeNotePages(list) }]);
    expect(sheets()).toEqual(["b1", "r1:1", "r1:2", "r1:3", "b2"]);
    expect([...document.querySelectorAll("[data-pdf-page]")].map((el) => el.getAttribute("data-pdf-page"))).toEqual(["1", "2", "3"]);
    expect(document.querySelector(".handwriting-pane-notice")).toBeNull();
  });

  it("saves strokes drawn on a PDF page and on a blank page under their keys, and shows them again after a reload", async () => {
    await open([{ key: "note_pages", value: encodeNotePages(list) }]);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    drag("r1:2", [[100, 100], [200, 150], [300, 200], [320, 260]]);
    drag("b1", [[100, 100], [200, 150], [300, 200], [320, 260]]);
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(saveInk).toHaveBeenCalled();
    const doc = vi.mocked(saveInk).mock.calls.at(-1)![1] as InkDocument;
    expect(doc.morePages?.carrier).toBe(true);
    expect(Object.keys(doc.morePages!.pages).sort()).toEqual(["b1", "r1:2"]);
    expect(doc.morePages!.order).toEqual(["b1", "r1:2"]);
    expect(doc.strokes).toEqual([]); // the carrier first page is empty

    cleanup();
    vi.useRealTimers();
    await open([{ key: "note_pages", value: encodeNotePages(list) }, { key: "note_ink", value: encodeInk(doc) }], false); // read-only: the pages draw their strokes as pictures
    expect(sheets()).toEqual(["b1", "r1:1", "r1:2", "r1:3", "b2"]);
    const inked = (key: string) => document.querySelector(`[data-page-key="${key}"] .page-ink-svg`) !== null;
    expect(["b1", "r1:1", "r1:2", "r1:3", "b2"].map(inked)).toEqual([true, false, true, false, false]);
  });

  it("a second pane that can open a missing PDF fills the gaps without losing edits", async () => {
    const attrs = [{ key: "note_pages", value: encodeNotePages(list) }];
    fakePdf.failOpen = true;
    await open(attrs);
    expect(sheets()).toEqual(["b1", "b2"]);
    onScreen("b2");
    fireEvent.click(screen.getByText("+ Add page"));
    fireEvent.click(await screen.findByText("Blank page"));
    await settle();
    const added = writtenList().runs.at(-1)!.id;
    fakePdf.failOpen = false;
    await open(attrs);
    const order = ["b1", "r1:1", "r1:2", "r1:3", "b2", added];
    expect(sheets()).toEqual([...order, ...order]);
  });

  it("a PDF file that is not on this device is said in a sentence, not shown as a blank notebook; strokes already on its pages stay", async () => {
    fakePdf.failOpen = true;
    const openEnded: NotePages = { version: 1, runs: [{ id: "r1", kind: "pdf", file: "/api/media/a.pdf", from: 1, to: null }, { id: "b2", kind: "blank" }] };
    await open([{ key: "note_pages", value: encodeNotePages(openEnded) }]);
    expect(document.querySelector(".handwriting-pane-notice")?.textContent).toBe("A PDF of this note is not on this device yet. It appears when you are online.");
    expect(sheets()).toEqual(["b2"]);
  });

  it("a page with strokes that the list does not name (its list write was lost, or another device removed it) is shown last with a line saying so", async () => {
    const stroke = { id: "s1", points: [[1, 1], [30, 30], [60, 40]], color: "#000", size: 2, toolId: "pen" };
    const ink: InkDocument = { version: 1, strokes: [], erased: {}, page: { width: 1000 }, requires: ["note-pages"], morePages: { version: 1, carrier: true, order: ["lost1"], pages: { lost1: { key: "lost1", background: { kind: "blank" }, size: { width: 1000, height: 1400 }, doc: { version: 1, strokes: [stroke], erased: {}, page: { width: 1000 } } } } } } as unknown as InkDocument;
    await open([{ key: "note_pages", value: encodeNotePages(list) }, { key: "note_ink", value: encodeInk(ink) }]);
    expect(sheets()).toEqual(["b1", "r1:1", "r1:2", "r1:3", "b2", "lost1"]);
    expect(document.querySelector('[data-page-key="lost1"] .handwriting-unlisted-note')?.textContent).toBe("This page is not in the note's page list.");
    expect(document.querySelectorAll(".handwriting-unlisted-note")).toHaveLength(1);
  });

  it("'+ Add page' › Blank page writes the list first (a blank run after the page on screen) and then shows the page", async () => {
    await open([{ key: "note_pages", value: encodeNotePages(list) }]);
    onScreen("b2");
    fireEvent.click(screen.getByText("+ Add page"));
    fireEvent.click(await screen.findByText("Blank page"));
    await settle();
    expect(sheets()).toHaveLength(6);
    expect(saveNotePages).toHaveBeenCalledTimes(1);
    const [nodeId, value, base] = vi.mocked(saveNotePages).mock.calls[0]!;
    expect([nodeId, base]).toEqual(["n1", encodeNotePages(list)]);
    const written = JSON.parse(value) as NotePages;
    expect(written.runs.slice(0, 3)).toEqual(list.runs);
    expect(written.runs[3]).toMatchObject({ kind: "blank" });
    expect(sheets()[5]).toBe(written.runs[3]!.id);
  });
});

describe("adding and deleting pages in the 「手寫」 tab (step 3)", () => {
  const stroke = { id: "s1", points: [[1, 1], [30, 30], [60, 40]], color: "#000", size: 2, toolId: "pen" };
  const page = (key: string) => ({ key, background: { kind: "blank" }, size: { width: 1000, height: 1400 }, doc: { version: 1, strokes: [{ ...stroke, id: `s-${key}` }], erased: {}, page: { width: 1000 } } });
  /** note_ink with strokes on r1:2 and b2, under the carrier first page. */
  const inked = encodeInk({ version: 1, strokes: [], erased: {}, page: { width: 1000 }, requires: ["note-pages"], morePages: { version: 1, carrier: true, order: ["r1:2", "b2"], pages: { "r1:2": page("r1:2"), b2: page("b2") } } } as unknown as InkDocument);
  const lastInk = () => vi.mocked(saveInk).mock.calls.at(-1)![1] as InkDocument;

  it("a blank page after a PDF page in the middle of its run cuts the run; no page's key changes", async () => {
    await open([{ key: "note_pages", value: encodeNotePages(list) }]);
    onScreen("r1:2");
    fireEvent.click(screen.getByText("+ Add page"));
    expect(await screen.findByText("They go after page 3.")).toBeTruthy();
    fireEvent.click(screen.getByText("Blank page"));
    await settle();
    const written = writtenList();
    const added = written.runs[2]!;
    expect(written.runs).toEqual([list.runs[0], { ...list.runs[1], to: 2 }, added, { id: expect.any(String), kind: "pdf", file: "/api/media/a.pdf", from: 3, to: 3, keyPrefix: "r1" }, list.runs[2]]);
    expect(added.kind).toBe("blank");
    expect(sheets()).toEqual(["b1", "r1:1", "r1:2", added.id, "r1:3", "b2"]);
  });

  it("deleting a PDF page: asked first; the list loses it (cut), its strokes and other layers leave; undo puts all of it back", async () => {
    await open([{ key: "note_pages", value: encodeNotePages(list) }, { key: "note_ink", value: inked }]);
    onScreen("r1:2");
    await chooseInMenu("Delete this page…");
    await waitFor(() => expect(layers.removed).toEqual(["r1:2"]));
    await settle();
    expect(asked.messages).toEqual(["Delete page 3? Its handwriting goes with it."]);
    const written = writtenList();
    expect(written.runs).toEqual([list.runs[0], { ...list.runs[1], to: 1 }, { id: expect.any(String), kind: "pdf", file: "/api/media/a.pdf", from: 3, to: 3, keyPrefix: "r1" }, list.runs[2]]);
    expect(vi.mocked(saveNotePages).mock.calls.at(-1)![2]).toBe(encodeNotePages(list));
    expect(sheets()).toEqual(["b1", "r1:1", "r1:3", "b2"]);
    // The drawing is saved without the page; the other page's strokes stay.
    expect(Object.keys(lastInk().morePages!.pages)).toEqual(["b2"]);

    const undo = app.toasts.find((toast) => toast.message === "Page deleted.")!.action!;
    expect(undo.label).toBe("Undo");
    act(() => undo.onClick());
    await settle();
    expect(layers.putBack).toBe(1);
    expect(expandNotePages(writtenList(), () => 3).entries.map((e) => e.key)).toEqual(["b1", "r1:1", "r1:2", "r1:3", "b2"]);
    expect(sheets()).toEqual(["b1", "r1:1", "r1:2", "r1:3", "b2"]);
    expect(Object.keys(lastInk().morePages!.pages).sort()).toEqual(["b2", "r1:2"]);
    expect(lastInk().morePages!.pages["r1:2"]!.doc.strokes.map((s) => s.id)).toEqual(["s-r1:2"]);
  });

  it("deleting the last PDF page asks about the handwriting that becomes public, in the same question", async () => {
    const one: NotePages = { version: 1, runs: [{ id: "b2", kind: "blank" }, { id: "r1", kind: "pdf", file: "/api/media/a.pdf", from: 1, to: 1 }] };
    const view = (layout: string, name: string, pin_order: number) => ({ id: layout, layout, name, pin_order, layout_config: {} });
    setData((data) => ({ ...data, nodes: [{ ...node, collection_views: [view("handwriting", "Ink", 0), view("content", "Content", 1)] } as never] }));
    vi.spyOn(reads.modules.website, "noteSiteCarries").mockResolvedValue({ carries: true });
    await open([{ key: "note_pages", value: encodeNotePages(one) }, { key: "note_ink", value: inked }]);
    onScreen("r1:1");
    asked.answer = false;
    await chooseInMenu("Delete this page…");
    await waitFor(() => expect(asked.messages).toHaveLength(1));
    expect(asked.messages[0]).toMatch(/^Delete page 2\? Its handwriting goes with it\. This makes the handwritten pages public/);
    expect(saveNotePages).not.toHaveBeenCalled();
    asked.answer = true;
  });

  it("deleting a blank page takes its run out of the list", async () => {
    await open([{ key: "note_pages", value: encodeNotePages(list) }, { key: "note_ink", value: inked }]);
    onScreen("b2");
    await chooseInMenu("Delete this page…");
    await waitFor(() => expect(saveNotePages).toHaveBeenCalled());
    expect(writtenList().runs).toEqual(list.runs.slice(0, 2));
    expect(Object.keys(lastInk().morePages!.pages)).toEqual(["r1:2"]);
  });

  it("negative controls: answered no, offline, read-only — nothing is deleted or written", async () => {
    asked.answer = false;
    await open([{ key: "note_pages", value: encodeNotePages(list) }, { key: "note_ink", value: inked }]);
    onScreen("r1:2");
    await chooseInMenu("Delete this page…");
    await waitFor(() => expect(asked.messages).toHaveLength(1));
    await settle();
    expect(saveNotePages).not.toHaveBeenCalled();
    expect(layers.removed).toEqual([]);
    expect(sheets()).toEqual(["b1", "r1:1", "r1:2", "r1:3", "b2"]);
    cleanup();

    asked.answer = true;
    app.online = false;
    await open([{ key: "note_pages", value: encodeNotePages(list) }]);
    onScreen("r1:2");
    await chooseInMenu("Delete this page…");
    expect(app.toasts.at(-1)?.message).toContain("offline");
    expect(saveNotePages).not.toHaveBeenCalled();
    // The PDF choice is there but off while offline.
    fireEvent.click(screen.getByText("+ Add page"));
    expect((await screen.findByText("PDF…")).closest("button")!.disabled).toBe(true);
    cleanup();

    app.online = true;
    await open([{ key: "note_pages", value: encodeNotePages(list) }], false);
    expect(screen.queryByText("+ Add page")).toBeNull();
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    expect(saveNotePages).not.toHaveBeenCalled();
  });

  it("「PDF…」: several files, pages chosen in a panel, handed over in order to go after the page on screen; 「取消」 uploads nothing", async () => {
    await open([{ key: "note_pages", value: encodeNotePages(list) }]);
    onScreen("r1:1");
    fireEvent.click(screen.getByText("+ Add page"));
    fireEvent.click(await screen.findByText("PDF…"));
    const input = document.querySelector<HTMLInputElement>("[data-add-page-input]")!;
    const files = [new File(["%PDF"], "one.pdf", { type: "application/pdf" }), new File(["%PDF"], "two.pdf", { type: "application/pdf" })];
    fireEvent.change(input, { target: { files } });
    await waitFor(() => expect(document.querySelectorAll("[data-add-page-page]")).toHaveLength(6));
    expect(screen.getByText("Add 6 pages")).toBeTruthy();
    // Every thumbnail is drawn: its canvas takes the thumbnail's width (a canvas never drawn keeps the default 300).
    await waitFor(() => expect([...document.querySelectorAll<HTMLCanvasElement>(".add-page-canvas")].map((c) => c.width)).toEqual([96, 96, 96, 96, 96, 96]));
    // Take page 2 of the second file out.
    const second = document.querySelector('[data-add-page-file="two.pdf"]')!;
    fireEvent.click(second.querySelector('[data-add-page-page="2"]')!);
    fireEvent.click(screen.getByText("Add 5 pages"));
    await waitFor(() => expect(pdfAdds.calls).toHaveLength(1));
    expect(pdfAdds.calls[0]).toEqual({ choices: [{ file: "one.pdf", pages: "all" }, { file: "two.pdf", pages: [1, 3] }], after: "r1:1", listValue: encodeNotePages(list) });
    // The pages are read again once they are added.
    await waitFor(() => expect(document.querySelector(".pagebook")).not.toBeNull(), { timeout: 15_000 });

    fireEvent.click(screen.getByText("+ Add page"));
    fireEvent.click(await screen.findByText("PDF…"));
    fireEvent.change(document.querySelector<HTMLInputElement>("[data-add-page-input]")!, { target: { files: [files[0]] } });
    fireEvent.click(await screen.findByText("Cancel"));
    await settle();
    expect(pdfAdds.calls).toHaveLength(1);
  });
});

describe("a note made before note_pages is shown as it was", () => {
  const first: InkDocument = { version: 1, strokes: [{ id: "s1", points: [[1, 1], [30, 30], [60, 40]], color: "#000", size: 2, toolId: "pen" }], erased: {}, page: { width: 1000 } };

  it("a handwriting notebook (note_ink alone): its first page, `page`, is a page", async () => {
    await open([{ key: "note_ink", value: encodeInk(first) }]);
    expect(sheets()).toEqual(["page"]);
    expect(document.querySelector(".handwriting-pane-notice")).toBeNull();
  });

  it("a notebook with several pages keeps them all, `page` first", async () => {
    const more: InkDocument = { ...first, morePages: { version: 1, pages: { u1: { key: "u1", background: { kind: "blank" }, size: { width: 1000, height: 1400 }, doc: first } }, order: ["page", "u1"] } };
    await open([{ key: "note_ink", value: encodeInk(more) }]);
    expect(sheets()).toEqual(["page", "u1"]);
  });

  it("a note with a pdf_url but no note_pages is not turned into PDF pages in the 「手寫」 tab (its strokes live in ink_data, shown by the content tab)", async () => {
    await open([{ key: "pdf_url", value: "/api/media/a.pdf" }, { key: "note_ink", value: encodeInk(first) }]);
    expect(sheets()).toEqual(["page"]);
    expect(document.querySelector("[data-pdf-page]")).toBeNull();
  });
});
