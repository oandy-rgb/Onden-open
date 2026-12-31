// @vitest-environment jsdom
// `![[note|ink=r1:3@x,y,w,h]]` where `r1:3` is a PDF page of the note's page list (note_pages): the quoted area is drawn
// as the PDF page's own picture of it (lib/pdf pdfRegionPicture, which needs pdf.js and is stood in for here) with the
// page's strokes (note_ink) over it — what 「引用」 of an area on a PDF page appends to the note's 「內容」.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { encodeInk, noteDoc, withPageDoc, blankPageRecord, emptyInkPages, type InkDocument } from "@onden/markdown/ink";
import { encodeNotePages } from "@onden/markdown/note-pages";
import type { ContentNode } from "../lib/api";

const { pictureOf } = vi.hoisted(() => ({ pictureOf: vi.fn() }));
vi.mock("../lib/pdf", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/pdf")>()), pdfRegionPicture: pictureOf }));

const FILE = "/api/media/0123456789abcdef0123456789abcdef.pdf";
const stored = new Map<string, Record<string, string | null>>();
const { reads } = await import("../lib/data");
const fake = (async (id: string, keys: readonly string[]) =>
  Object.fromEntries(keys.map((k) => [k, stored.get(id)?.[k] ?? null]))) as typeof reads.notes.attributeValues;
const { resetDrawingCache } = await import("../lib/embedSources");
// The embed imports it on the first quoted PDF page; loaded here so that load is not inside a test's wait.
await import("../lib/pdf");
const { editorEmbeds, refreshEmbeds } = await import("../lib/editorEmbeds");
const { announceDrawingChange } = await import("../lib/drawingChanges");
const { default: MarkdownRenderer } = await import("../components/MarkdownRenderer");

const paper = { id: "p1", title: "Paper", slug: "paper", markdown: "", node_type: "content" } as unknown as ContentNode;
const LIST = encodeNotePages({ version: 1, runs: [{ id: "r1", kind: "pdf", file: FILE, from: 1, to: null }] });
const stroke = { id: "s", color: "#1e1e1e", size: 4, toolId: "pen" as const, points: [[120, 120], [200, 160]] as Array<[number, number]> };

beforeEach(() => {
  resetDrawingCache();
  vi.spyOn(reads.notes, "attributeValues").mockImplementation(fake);
  stored.clear();
  pictureOf.mockReset();
  pictureOf.mockResolvedValue({ href: "data:image/png;base64,AAAA", page: { width: 1000, height: 1400 } });
});

describe("a quoted area of a PDF page of the note", () => {
  it("shows the page's picture of the area, even with nothing drawn on it", async () => {
    stored.set("p1", { note_pages: LIST });
    const { container } = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{"![[Paper|ink=r1:3@100,200,300,150]]"}</MarkdownRenderer>);
    await waitFor(() => expect(container.querySelector(".md-drawing-picture--region svg image")).not.toBeNull());
    expect(pictureOf).toHaveBeenCalledWith(FILE, 3, expect.objectContaining({ page: "r1:3", x: 100, y: 200, w: 300, h: 150 }));
    const image = container.querySelector(".md-drawing-picture svg image")!;
    expect(image.getAttribute("href")).toBe("data:image/png;base64,AAAA");
    expect(container.querySelector(".md-drawing-picture svg")!.getAttribute("viewBox")).toBe("100.0 200.0 300.0 150.0");
    expect(container.textContent).not.toContain("ink=");
  });

  it("draws the page's strokes over the picture", async () => {
    const doc: InkDocument = { version: 1, erased: {}, page: { width: 1000 }, strokes: [stroke] };
    const pages = withPageDoc({ ...emptyInkPages(), pages: { ...emptyInkPages().pages, "r1:3": blankPageRecord("r1:3") } }, "r1:3", doc);
    stored.set("p1", { note_pages: LIST, note_ink: encodeInk(noteDoc(pages)!) });
    const { container } = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{"![[Paper|ink=r1:3@100,100,300,200]]"}</MarkdownRenderer>);
    await waitFor(() => expect(container.querySelector(".md-drawing-picture--region svg path")).not.toBeNull());
    const svg = container.querySelector(".md-drawing-picture svg")!;
    // The picture under the strokes.
    expect(svg.firstElementChild?.tagName.toLowerCase()).toBe("image");
  });

  it("a page the list does not name, or a file that is gone: a sentence, not an empty frame", async () => {
    stored.set("p1", { note_pages: LIST });
    pictureOf.mockResolvedValue(null);
    const { container } = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{"![[Paper|ink=r1:3@100,100,300,200]]\n\n![[Paper|ink=zz:3@1,1,100,100]]"}</MarkdownRenderer>);
    await waitFor(() => expect(container.querySelectorAll(".md-embed-notice")).toHaveLength(2));
    expect(container.querySelector(".md-drawing-picture")).toBeNull();
  });
});

// Areas cut out of a PDF are quoted in the text of the note that holds the PDF, and each save of that text changes the note.
describe("a note that quotes its own PDF", () => {
  const views: EditorView[] = [];
  afterEach(() => { views.splice(0).forEach((v) => { v.dom.parentElement?.remove(); v.destroy(); }); });
  const QUOTE = "![[Paper|ink=r1:3@100,200,300,150]]";
  const saved = (markdown: string) => ({ ...paper, markdown }) as ContentNode;
  const pictureIn = (root: ParentNode) => root.querySelector(".md-drawing-picture--region svg image");
  const open = async (doc: string) => {
    let nodes = [saved(doc)];
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [editorEmbeds(() => ({ nodes, from: nodes[0]! }))] }) });
    views.push(view);
    await waitFor(() => expect(pictureIn(view.dom)).not.toBeNull());
    const save = () => act(() => { nodes = [saved(view.state.doc.toString())]; view.dispatch({ effects: refreshEmbeds.of(null) }); });
    return { view, save };
  };
  beforeEach(() => { stored.set("p1", { note_pages: LIST }); });

  it("keeps the picture that is on the screen when its text is saved", async () => {
    const { view, save } = await open(`first\n\n${QUOTE}\n\nlast`);
    const before = pictureIn(view.dom);
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: " words" } }));
    save();
    expect(pictureIn(view.dom)).toBe(before);
  });

  it("keeps it in the reading view too", async () => {
    const show = (markdown: string) => <MarkdownRenderer nodes={[saved(markdown)]} onNavigate={() => {}}>{QUOTE}</MarkdownRenderer>;
    const { container, rerender } = render(show("one"));
    await waitFor(() => expect(pictureIn(container)).not.toBeNull());
    const before = pictureIn(container);
    rerender(show("two"));
    await act(() => new Promise((done) => { setTimeout(done, 50); })); // a new mount would have drawn by now
    expect(pictureIn(container)).toBe(before);
  });

  it("shows the picture from the first moment when its line is drawn anew, and asks again behind it", async () => {
    const { view } = await open(`first\n\n${QUOTE}\n\nlast`);
    pictureOf.mockClear();
    const at = view.state.doc.line(3);
    act(() => view.dispatch({ changes: { from: at.from, to: at.to + 1 } }));
    expect(pictureIn(view.dom)).toBeNull();
    act(() => view.dispatch({ changes: { from: 0, insert: `${QUOTE}\n\n` }, selection: { anchor: view.state.doc.length } }));
    expect(pictureIn(view.dom)).not.toBeNull();
    // The strokes changed while it was away or later: the picture still follows.
    const doc: InkDocument = { version: 1, erased: {}, page: { width: 1000 }, strokes: [{ ...stroke, points: [[120, 220], [200, 260]] }] };
    const pages = withPageDoc({ ...emptyInkPages(), pages: { ...emptyInkPages().pages, "r1:3": blankPageRecord("r1:3") } }, "r1:3", doc);
    stored.set("p1", { note_pages: LIST, note_ink: encodeInk(noteDoc(pages)!) });
    act(() => announceDrawingChange("p1"));
    await waitFor(() => expect(view.dom.querySelector(".md-drawing-picture--region svg path")).not.toBeNull());
  });

  it("a picture with a hole in it stands while it is drawn again, and gives way to the whole one", async () => {
    pictureOf.mockResolvedValue({ href: "data:image/png;base64,PART", page: { width: 1000, height: 1400 }, unshown: true });
    const first = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{QUOTE}</MarkdownRenderer>);
    await waitFor(() => expect(pictureIn(first.container)).not.toBeNull());
    first.unmount();
    pictureOf.mockResolvedValue({ href: "data:image/png;base64,FULL", page: { width: 1000, height: 1400 } });
    const { container } = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{QUOTE}</MarkdownRenderer>);
    await waitFor(() => expect(pictureIn(container)?.getAttribute("href")).toContain("PART"));
    await waitFor(() => expect(pictureIn(container)?.getAttribute("href")).toContain("FULL"));
  });

  it("follows the words when they come to name another note", async () => {
    const other = { ...paper, id: "p2" } as ContentNode;
    stored.set("p2", { note_pages: LIST });
    let nodes = [paper];
    const parent = document.createElement("div");
    document.body.append(parent);
    const opened = vi.fn();
    const view = new EditorView({ parent, state: EditorState.create({ doc: `a\n\n${QUOTE}`, extensions: [editorEmbeds(() => ({ nodes, from: null, onOpen: opened }))] }) });
    views.push(view);
    await waitFor(() => expect(pictureIn(view.dom)).not.toBeNull());
    act(() => { nodes = [other]; view.dispatch({ effects: refreshEmbeds.of(null) }); });
    await waitFor(() => expect(pictureIn(view.dom)).not.toBeNull());
    act(() => view.dom.querySelector<HTMLElement>(".md-drawing-open")!.click());
    expect(opened).toHaveBeenCalledWith("p2");
  });

  it("a slow drawing that comes back after a later change replaces neither what is shown nor what is kept", async () => {
    const answers: Array<(href: string) => void> = [];
    const show = () => render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{QUOTE}</MarkdownRenderer>);
    pictureOf.mockImplementation(() => new Promise((done) => { answers.push((href) => done({ href: `data:image/png;base64,${href}`, page: { width: 1000, height: 1400 } })); }));
    const { container, unmount } = show();
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => announceDrawingChange("p1"));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers[1]!("LATE"));
    await waitFor(() => expect(pictureIn(container)?.getAttribute("href")).toContain("LATE"));
    await act(async () => { answers[0]!("EARLY"); await new Promise((done) => { setTimeout(done, 20); }); });
    expect(pictureIn(container)?.getAttribute("href")).toContain("LATE");
    unmount();
    const again = show();
    await waitFor(() => expect(pictureIn(again.container)?.getAttribute("href")).toContain("LATE"));
  });

  describe("a picture that could not be drawn whole is asked for again when the connection is back", () => {
    const back = () => act(async () => { window.dispatchEvent(new Event("online")); await Promise.resolve(); });
    const show = () => render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{QUOTE}</MarkdownRenderer>).container;
    const FULL = { href: "data:image/png;base64,FULL", page: { width: 1000, height: 1400 } };

    it("the file could not be read: a link to the note, not that the page was deleted; then the picture", async () => {
      pictureOf.mockRejectedValue(new Error("offline"));
      const shown = show();
      await waitFor(() => expect(shown.querySelector(".md-embed-link")).not.toBeNull());
      expect(shown.querySelector(".md-embed-notice")).toBeNull();
      pictureOf.mockResolvedValue(FULL);
      await back();
      await waitFor(() => expect(pictureIn(shown)?.getAttribute("href")).toContain("FULL"));
    });

    it("the handwriting could not be read", async () => {
      vi.spyOn(reads.notes, "attributeValues").mockRejectedValue(new Error("offline"));
      const shown = show();
      await waitFor(() => expect(shown.querySelector(".md-embed-link")).not.toBeNull());
      vi.spyOn(reads.notes, "attributeValues").mockImplementation(fake);
      await back();
      await waitFor(() => expect(pictureIn(shown)).not.toBeNull());
    });

    it("the picture had a hole; a whole one is not asked for again", async () => {
      pictureOf.mockResolvedValue({ ...FULL, href: "data:image/png;base64,PART", unshown: true });
      const shown = show();
      await waitFor(() => expect(pictureIn(shown)?.getAttribute("href")).toContain("PART"));
      pictureOf.mockResolvedValue(FULL);
      await back();
      await waitFor(() => expect(pictureIn(shown)?.getAttribute("href")).toContain("FULL"));
      pictureOf.mockClear();
      await back();
      expect(pictureOf).not.toHaveBeenCalled();
    });

    it("the picture on the screen stays while the handwriting cannot be read", async () => {
      const shown = show();
      await waitFor(() => expect(pictureIn(shown)).not.toBeNull());
      const before = pictureIn(shown);
      const read = vi.spyOn(reads.notes, "attributeValues").mockRejectedValue(new Error("offline"));
      read.mockClear();
      act(() => announceDrawingChange("p1"));
      await waitFor(() => expect(read).toHaveBeenCalled());
      await act(() => new Promise((done) => { setTimeout(done, 20); }));
      expect(pictureIn(shown)).toBe(before);
    });

    it("the picture on the screen stays while the file cannot be read, and follows the strokes after", async () => {
      const shown = show();
      await waitFor(() => expect(pictureIn(shown)).not.toBeNull());
      const before = pictureIn(shown);
      pictureOf.mockClear();
      pictureOf.mockRejectedValue(new Error("offline"));
      const doc: InkDocument = { version: 1, erased: {}, page: { width: 1000 }, strokes: [{ ...stroke, points: [[120, 220], [200, 260]] }] };
      const pages = withPageDoc({ ...emptyInkPages(), pages: { ...emptyInkPages().pages, "r1:3": blankPageRecord("r1:3") } }, "r1:3", doc);
      stored.set("p1", { note_pages: LIST, note_ink: encodeInk(noteDoc(pages)!) });
      act(() => announceDrawingChange("p1"));
      await waitFor(() => expect(pictureOf).toHaveBeenCalled());
      await act(() => new Promise((done) => { setTimeout(done, 20); }));
      expect(pictureIn(shown)).toBe(before);
      pictureOf.mockResolvedValue(FULL);
      await back();
      await waitFor(() => expect(shown.querySelector(".md-drawing-picture--region svg path")).not.toBeNull());
    });
  });
});
