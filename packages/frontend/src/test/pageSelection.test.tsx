// @vitest-environment jsdom
// The owner's report (2026-12-24): 「選取框拖動時會一起帶走」. A selection is the things that were selected, not the
// rectangle: what comes to lie under its frame afterwards does not move with it. Through the real handwriting page
// (InkNodeView): write, select, copy, paste, drag.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { blankPageRecord, type InkPages, type InkStroke } from "@onden/markdown/ink";
import { decodePageImages, encodePageImages } from "@onden/markdown/page-images";
import { decodePageText, encodePageText } from "@onden/markdown/page-text";
import InkNodeView from "../components/InkNodeView";
import { InkNotebook, removeSelection } from "../lib/ink";
import { stubPagesNearScreen } from "./helpers/nearScreen";

const saveImages = vi.hoisted(() => vi.fn<(nodeId: string, value: string, base: string | null) => void>());
const saveText = vi.hoisted(() => vi.fn<(nodeId: string, value: string, base: string | null) => void>());
vi.mock("../lib/data/pageImagesWriter", () => ({ savePageImages: saveImages }));
vi.mock("../lib/data/pageTextWriter", () => ({ savePageText: saveText }));
vi.mock("../lib/appStore", async (importOriginal) => ({ ...await importOriginal<typeof import("../lib/appStore")>(), addToast: vi.fn() }));
vi.mock("../lib/clipboard", async (importOriginal) => ({ ...await importOriginal<typeof import("../lib/clipboard")>(), writeClipboard: vi.fn(async () => {}) }));
vi.mock("../lib/ink/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/ink/store")>()),
  loadInkPage: vi.fn(async () => null),
}));

// The page is 1000 × 1400 units drawn at one CSS px per unit, at the top left of the window.
const rect = { left: 0, top: 0, width: 1000, height: 1400, right: 1000, bottom: 1400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;

beforeEach(() => {
  stubPagesNearScreen();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  saveImages.mockReset();
  saveText.mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const stroke = (id: string, x: number, y: number): InkStroke => ({ id, points: [[x, y, 0.5], [x + 100, y + 40, 0.5]], color: "#15130d", size: 4, toolId: "pen" });
const PICTURE = { id: "i1", x: 400, y: 100, w: 200, h: 100, src: "/api/media/0123456789abcdef0123456789abcdef.png", alt: "example", updated_at: "2026-01-01T00:00:00Z" };
const BOX = { id: "t1", x: 100, y: 250, w: 200, text: "example", size: 22, color: "#15130d", align: "left" as const, updated_at: "2026-01-01T00:00:00Z" };

/** `down`: the picture and the text box lie this much lower (the middle of what is on screen is at y 700). */
type Seed = { strokes?: InkStroke[]; images?: boolean; texts?: boolean; down?: number };
function open({ strokes = [stroke("a", 100, 100)], images = false, texts = false, down = 0 }: Seed = {}) {
  const blank = blankPageRecord("page");
  const pages: InkPages = { version: 1, order: ["page"], pages: { page: { ...blank, size: { width: 1000, height: 1400 }, doc: { ...blank.doc, strokes } } } } as InkPages;
  const notebook = new InkNotebook(pages);
  render(<InkNodeView notebook={notebook}
    pageImages={{ nodeId: "note-1", initial: images ? encodePageImages({ pages: { page: { images: [{ ...PICTURE, y: PICTURE.y + down }] } } } as never) : null }}
    pageText={{ nodeId: "note-1", initial: texts ? encodePageText({ pages: { page: { boxes: [{ ...BOX, y: BOX.y + down }] } } } as never) : null }} />);
  fireEvent.click(one('[data-ink-tool="select"]'));
  return { notebook };
}

const one = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
const pointer = (el: Element, type: string, x: number, y: number) =>
  fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: x, clientY: y, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1, isPrimary: true }));
const drag = (el: Element, from: [number, number], to: [number, number]) => {
  pointer(el, "pointerdown", ...from);
  pointer(el, "pointermove", ...to);
  pointer(el, "pointerup", ...to);
};
const select = (from: [number, number], to: [number, number]) => drag(one(".ink-region-layer--active [data-ink-region-capture]"), from, to);
const frame = () => document.querySelector<HTMLElement>(".ink-region-layer--active .ink-region-frame");
/** The frame in page units (it is drawn in percentages of the page). */
const frameBox = () => {
  const style = frame()!.style, of = (name: string, total: number) => Math.round((parseFloat(style.getPropertyValue(name)) / 100) * total);
  return { x: of("--rl", 1000), y: of("--rt", 1400), w: of("--rw", 1000), h: of("--rh", 1400) };
};
/** Drag the frame by (dx, dy) from its middle. */
const dragFrame = (dx: number, dy: number) => {
  const b = frameBox();
  drag(frame()!, [b.x + b.w / 2, b.y + b.h / 2], [b.x + b.w / 2 + dx, b.y + b.h / 2 + dy]);
};
/** Where each stroke starts, in the drawing as it would be saved. */
const starts = (notebook: InkNotebook) => {
  act(() => { notebook.edit((current) => notebook.session.apply(current)); });
  return notebook.snapshot().pages.page!.doc.strokes
    .filter((s) => !notebook.snapshot().pages.page!.doc.erased[s.id])
    .map((s) => [Math.round(s.points[0]![0]), Math.round(s.points[0]![1])]);
};
const images = () => (saveImages.mock.calls.length ? decodePageImages(saveImages.mock.calls.at(-1)![1]).pages.page?.images ?? [] : [PICTURE]).map((i) => [i.x, i.y]);
const boxes = () => (saveText.mock.calls.length ? decodePageText(saveText.mock.calls.at(-1)![1]).pages.page?.boxes ?? [] : [BOX]).map((b) => [b.x, b.y]);
const press = (selector: string) => fireEvent.click(one(selector));
const undo = () => fireEvent.click(one('.ink-note-toolbar button[aria-label^="Undo"]'));
const redo = () => fireEvent.click(one('.ink-note-toolbar button[aria-label^="Redo"]'));

describe("a selection is the things selected, not the rectangle", () => {
  it("write, select, copy, paste, drag the copy away: the original has not moved", () => {
    const { notebook } = open({ strokes: [stroke("a", 450, 680)] }); // in the middle of what is on screen
    select([400, 620], [600, 760]);
    press(".ink-region-bar [data-page-copy]");
    press(".ink-note-toolbar [data-page-paste]");
    const pasted = starts(notebook)[1]!;
    dragFrame(200, 300);
    expect(starts(notebook)).toEqual([[450, 680], [pasted[0]! + 200, pasted[1]! + 300]]);
  });

  it("a text box and a picture: the pasted copies move, the originals stay", () => {
    open({ strokes: [], images: true, texts: true, down: 500 });
    select([50, 550], [700, 850]);
    press(".ink-region-bar [data-page-copy]");
    press(".ink-note-toolbar [data-page-paste]");
    const [, picture] = images(), [, box] = boxes();
    dragFrame(100, 200);
    expect(images()).toEqual([[400, 600], [picture![0]! + 100, picture![1]! + 200]]);
    expect(boxes()).toEqual([[100, 750], [box![0]! + 100, box![1]! + 200]]);
  });

  it("dropped on other writing and dragged again, only what was selected moves", () => {
    const { notebook } = open({ strokes: [stroke("a", 100, 100), stroke("b", 100, 600)] });
    select([50, 50], [260, 200]);
    dragFrame(0, 500); // onto b
    dragFrame(400, 0);
    expect(starts(notebook)).toEqual([[500, 600], [100, 600]]);
  });

  it("the frame hugs the whole things, not the part inside the dragged rectangle", () => {
    open();
    select([150, 50], [400, 400]); // takes only the right end of the stroke
    expect(frameBox()).toEqual({ x: 88, y: 88, w: 124, h: 64 });
  });

  it("paste does not put the copy on the original", () => {
    const { notebook } = open({ strokes: [stroke("a", 450, 680)] }); // in the middle of what is on screen
    select([400, 620], [600, 760]);
    press(".ink-region-bar [data-page-copy]");
    press(".ink-note-toolbar [data-page-paste]");
    const [original, copy] = starts(notebook);
    expect(original).toEqual([450, 680]);
    expect(Math.abs(copy![0]! - 450) >= 100 || Math.abs(copy![1]! - 680) >= 40).toBe(true);
  });

  it("one drag is one undo step, and redo brings it back", () => {
    const { notebook } = open({ images: true });
    select([50, 50], [700, 250]);
    dragFrame(0, 300);
    undo();
    expect(starts(notebook)).toEqual([[100, 100]]);
    expect(images()).toEqual([[400, 100]]);
    redo();
    expect(starts(notebook)).toEqual([[100, 400]]);
    expect(images()).toEqual([[400, 400]]);
  });

  it("delete takes the selected things and nothing else, as one undo step", () => {
    const { notebook } = open({ strokes: [stroke("a", 100, 100), stroke("b", 100, 600)], images: true, texts: true });
    select([50, 50], [700, 350]);
    press(".ink-region-bar [data-page-delete]");
    expect(frame()).toBeNull();
    expect(starts(notebook)).toEqual([[100, 600]]);
    expect(images()).toEqual([]);
    expect(boxes()).toEqual([]);
    undo();
    expect(starts(notebook)).toEqual([[100, 100], [100, 600]]);
    expect(images()).toEqual([[400, 100]]);
    expect(boxes()).toEqual([[100, 250]]);
  });

  it("a delete is still one undo step after pressing elsewhere on the page", () => {
    const { notebook } = open({ images: true, texts: true });
    select([50, 50], [700, 350]);
    press(".ink-region-bar [data-page-delete]");
    select([800, 900], [800, 900]); // a tap on empty paper
    undo();
    expect(starts(notebook)).toEqual([[100, 100]]);
    expect(images()).toEqual([[400, 100]]);
    expect(boxes()).toEqual([[100, 250]]);
  });

  it("what vanishes leaves the selection, and an empty one closes the frame", () => {
    open();
    select([50, 50], [260, 200]);
    press(".ink-region-bar [data-page-copy]");
    press(".ink-note-toolbar [data-page-paste]");
    expect(frame()).not.toBeNull();
    undo();
    expect(frame()).toBeNull();
  });

  it("strokes another device adds under the frame are not selected", () => {
    const { notebook } = open();
    select([50, 50], [260, 200]);
    act(() => {
      const doc = notebook.snapshot().pages.page!.doc;
      expect(notebook.session.takeStrokes([{ key: "page", after: { ...doc, strokes: [...doc.strokes, stroke("remote", 120, 110)] } }])).toBe(true);
    });
    dragFrame(300, 0);
    expect(starts(notebook)).toEqual([[400, 100], [120, 110]]);
  });

  it("while dragging nothing is changed, and a cancelled drag changes nothing", () => {
    const { notebook } = open({ images: true });
    select([50, 50], [700, 250]);
    const b = frameBox();
    pointer(frame()!, "pointerdown", b.x + 10, b.y + 10);
    pointer(frame()!, "pointermove", b.x + 210, b.y + 310);
    expect(frameBox()).toEqual({ ...b, x: b.x + 200, y: b.y + 300 });
    expect(one("[data-page-image]").style.transform).not.toBe("");
    expect(starts(notebook)).toEqual([[100, 100]]);
    expect(saveImages).not.toHaveBeenCalled();
    pointer(frame()!, "pointercancel", b.x + 210, b.y + 310);
    expect(frameBox()).toEqual(b);
    expect(one("[data-page-image]").style.transform).toBe("");
    expect(starts(notebook)).toEqual([[100, 100]]);
  });

  it("a tap with a shaky hand moves nothing and makes no undo step", () => {
    const { notebook } = open();
    select([50, 50], [260, 200]);
    const before = frameBox();
    dragFrame(2, 1);
    expect(frameBox()).toEqual(before);
    expect(starts(notebook)).toEqual([[100, 100]]);
    expect(one('.ink-note-toolbar button[aria-label^="Undo"]')).toHaveProperty("disabled", true);
  });

  it("copy, paste and the rest are each offered once", () => {
    open();
    select([50, 50], [260, 200]);
    expect(document.querySelectorAll("[data-page-copy]")).toHaveLength(1);
    expect(document.querySelectorAll("[data-page-paste]")).toHaveLength(1);
    const bar = [...document.querySelectorAll(".ink-region-bar button")].map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(bar).toEqual(["Copy", "Save as sticker", "Delete", "Cancel"]);
  });
});

/** A press by a given pointer: `id` and `type` tell the pen, a palm and fingers apart. */
const by = (el: Element, type: string, id: number, kind: "pen" | "touch", x: number, y: number) =>
  fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: x, clientY: y, pointerId: id, pointerType: kind, button: 0, buttons: 1, isPrimary: id === 1 }));
const paper = () => one(".ink-region-layer--active [data-ink-region-capture]");
const ghosts = () => document.querySelectorAll(".ink-selection-ghost").length;

describe("one drag at a time: other contacts on the paper do not take over a selection drag", () => {
  it("the pen drags the frame and a palm lands on the paper: the drag still goes where the pen let go", () => {
    const { notebook } = open();
    select([50, 50], [260, 200]);
    const b = frameBox(), x = b.x + b.w / 2, y = b.y + b.h / 2;
    by(frame()!, "pointerdown", 1, "pen", x, y);
    by(frame()!, "pointermove", 1, "pen", x, y + 300);
    by(paper(), "pointerdown", 2, "touch", 300, 900); // the palm
    by(frame()!, "pointermove", 1, "pen", x, y + 400);
    by(frame()!, "pointerup", 1, "pen", x, y + 400);
    by(paper(), "pointerup", 2, "touch", 300, 900);
    expect(starts(notebook)).toEqual([[100, 500]]);
    expect(ghosts()).toBe(0);
    expect(document.querySelector(".ink-region-bar")).not.toBeNull();
  });

  it("a palm with two contact points does not drop the pen's drag", () => {
    const { notebook } = open();
    select([50, 50], [260, 200]);
    const b = frameBox(), x = b.x + b.w / 2, y = b.y + b.h / 2;
    by(frame()!, "pointerdown", 1, "pen", x, y);
    by(frame()!, "pointermove", 1, "pen", x, y + 200);
    by(paper(), "pointerdown", 2, "touch", 300, 900);
    by(paper(), "pointerdown", 3, "touch", 340, 920);
    by(frame()!, "pointermove", 1, "pen", x + 300, y + 200);
    by(frame()!, "pointerup", 1, "pen", x + 300, y + 200);
    expect(starts(notebook)).toEqual([[400, 300]]);
    expect(ghosts()).toBe(0);
  });

  it("a palm that was resting on the paper and holds still does not take the pen's drag", () => {
    const { notebook } = open();
    select([50, 50], [260, 200]);
    const b = frameBox(), x = b.x + b.w / 2, y = b.y + b.h / 2;
    by(paper(), "pointerdown", 9, "pen", 900, 1300); // the page learns there is a pen: fingers only scroll now
    by(paper(), "pointerup", 9, "pen", 900, 1300);
    select([50, 50], [260, 200]);
    vi.useFakeTimers();
    try {
      by(paper(), "pointerdown", 2, "touch", 300, 900); // the palm first
      by(frame()!, "pointerdown", 1, "pen", x, y);
      by(frame()!, "pointermove", 1, "pen", x, y + 300);
      act(() => { vi.advanceTimersByTime(2000); }); // the palm holds still long enough to be a finger's hold
      by(frame()!, "pointerup", 1, "pen", x, y + 300);
      by(paper(), "pointerup", 2, "touch", 300, 900);
    } finally { vi.useRealTimers(); }
    expect(starts(notebook)).toEqual([[100, 400]]);
    expect(ghosts()).toBe(0);
  });

  it("a finger drags the frame and the pen lands on the paper: the finger's drag goes on", () => {
    const { notebook } = open();
    select([50, 50], [260, 200]);
    const b = frameBox(), x = b.x + b.w / 2, y = b.y + b.h / 2;
    by(frame()!, "pointerdown", 1, "touch", x, y);
    by(frame()!, "pointermove", 1, "touch", x, y + 300);
    by(paper(), "pointerdown", 2, "pen", 500, 900);
    by(frame()!, "pointerup", 1, "touch", x, y + 300);
    by(paper(), "pointerup", 2, "pen", 500, 900);
    expect(starts(notebook)).toEqual([[100, 400]]);
    expect(ghosts()).toBe(0);
  });

  it("a finger drags the frame and a second finger lands: a pinch, the drag is dropped and nothing moves", () => {
    const { notebook } = open();
    select([50, 50], [260, 200]);
    const b = frameBox(), x = b.x + b.w / 2, y = b.y + b.h / 2;
    by(frame()!, "pointerdown", 1, "touch", x, y);
    by(frame()!, "pointermove", 1, "touch", x, y + 300);
    by(paper(), "pointerdown", 2, "touch", 500, 900);
    by(frame()!, "pointerup", 1, "touch", x, y + 300);
    expect(starts(notebook)).toEqual([[100, 100]]);
    expect(ghosts()).toBe(0);
  });
});

describe("removing a selection", () => {
  it("counts an undo step for the ink only when something was removed", () => {
    const stores = { ink: () => ({ removeItems: () => false }), texts: null, images: null } as unknown as Parameters<typeof removeSelection>[0];
    expect(removeSelection(stores, { page: "page", strokeIds: ["a"], shapeIds: [], textIds: [], imageIds: [] }).ink).toBe(0);
  });
});
