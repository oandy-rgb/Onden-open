import { describe, expect, it, vi } from "vitest";
import { EditOrder, redoNext, undoNewest } from "../lib/editOrder";
import { pageEngine } from "./helpers/pageEngine";
import { stackedEngine } from "./helpers/pageStacks";
import { createElement, type ReactNode } from "react";
import { PaneCommandsActive } from "../lib/paneCommands";
import { act, renderHook } from "@testing-library/react";
import type { PageImage } from "@onden/markdown/page-images";
import type { PageTextBox } from "@onden/markdown/page-text";
import { hasPageLayers, holdBoardClip, isEmptyBoardClip, isEmptyOnBoard, peekBoardClip, type BoardClip } from "../lib/boardClipboard";
import {
  extractInkClip, extractLayers, layersInRect, pageClipBounds, placeInkClip, placeLayers, shiftIntoView, textBoxRect, type InkClip,
} from "../lib/ink";
import { PageImagesController } from "../lib/pageImages";
import { PageTextController } from "../lib/pageText";
import { usePageClipboard } from "../hooks/usePageClipboard";
import type { InkStroke } from "../lib/ink/types";

const stroke = (id: string, x: number, y: number): InkStroke => ({ id, tool: "pen", color: "#000", size: 2, points: [[x, y, 0.5], [x + 10, y + 10, 0.5]] } as unknown as InkStroke);
const box = (id: string, x: number, y: number, text = "hi"): PageTextBox => ({ id, x, y, w: 200, text, size: 20, color: "#1f1f1f", align: "left", updated_at: "2026-12-05T00:00:00Z" });
const picture = (id: string, x: number, y: number): PageImage => ({ id, x, y, w: 100, h: 80, src: "/api/media/m1", alt: "a", updated_at: "2026-12-05T00:00:00Z" });
let n = 0;
const fresh = () => `new-${++n}`;

describe("page clip: pure parts", () => {
  const texts = [box("t1", 10, 10), box("t2", 600, 600), box("empty", 12, 12, "  ")];
  const images = [picture("i1", 50, 50), picture("i2", 700, 700)];

  it("picks the boxes and pictures a frame touches, not empty boxes", () => {
    const picked = layersInRect({ texts, images }, { x1: 0, y1: 0, x2: 300, y2: 300 });
    expect(picked).toEqual({ textIds: ["t1"], imageIds: ["i1"] });
  });

  it("copies without ids or edit time, as independent objects", () => {
    const layers = extractLayers({ texts, images }, { textIds: ["t1"], imageIds: ["i1"] });
    expect(layers.texts[0]).toEqual({ x: 10, y: 10, w: 200, text: "hi", size: 20, color: "#1f1f1f", align: "left" });
    expect(layers.images[0]).toEqual({ x: 50, y: 50, w: 100, h: 80, src: "/api/media/m1", alt: "a" });
    expect("id" in layers.texts[0]!).toBe(false);
    layers.texts[0]!.text = "changed";
    expect(texts[0]!.text).toBe("hi");
  });

  it("moves the layers and keeps them on the page", () => {
    const layers = extractLayers({ texts, images }, { textIds: ["t1"], imageIds: ["i1"] });
    const moved = placeLayers(layers, 100, 40, { width: 1000, height: 1400 });
    expect(moved.texts[0]).toMatchObject({ x: 110, y: 50 });
    expect(moved.images[0]).toMatchObject({ x: 150, y: 90 });
    const edge = placeLayers(layers, 5000, 5000, { width: 1000, height: 1400 });
    expect(edge.texts[0]!.x).toBe(800); // page width 1000 - box width 200
    expect(edge.images[0]).toMatchObject({ x: 900, y: 1320 });
  });

  it("bounds the whole clip and centres it in the visible band", () => {
    const ink: InkClip = { strokes: [stroke("s", 400, 400)], shapes: [] };
    const layers = extractLayers({ texts, images }, { textIds: ["t1"], imageIds: ["i1"] });
    const bounds = pageClipBounds({ ink, layers })!;
    expect(bounds.x1).toBe(10);
    expect(bounds.x2).toBe(410);
    expect(bounds.y2).toBeGreaterThanOrEqual(textBoxRect(texts[0]!).y2);
    const { dx, dy } = shiftIntoView({ x1: 0, y1: 0, x2: 200, y2: 100 }, { x1: 0, y1: 1000, x2: 1000, y2: 1400 }, { width: 1000, height: 3000 });
    expect({ dx, dy }).toEqual({ dx: 400, dy: 1150 });
    expect(pageClipBounds({ ink: null })).toBeNull();
  });

  it("pasting the same ink twice gives two different sets of ids", () => {
    const source = { strokes: [stroke("a", 0, 0)], erased: {}, shapes: [] };
    const clip = extractInkClip(source, { strokeIds: ["a"], shapeIds: [] });
    const first = placeInkClip(clip, 10, 10, fresh), second = placeInkClip(clip, 10, 10, fresh);
    const ids = [...first.strokes, ...second.strokes].map((s) => s.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids).not.toContain("a");
    expect(first.strokes[0]!.points[0]).toEqual([10, 10, 0.5]);
  });

  it("a clip of only text boxes has nothing a board can take", () => {
    const clip: BoardClip = { cards: [], links: [], ink: null, layers: { texts: [{ x: 1, y: 1, w: 100, text: "x", size: 20, color: "#000", align: "left" }], images: [] } };
    expect(isEmptyBoardClip(clip)).toBe(false);
    expect(isEmptyOnBoard(clip)).toBe(true);
    expect(hasPageLayers(clip)).toBe(true);
  });
});

describe("usePageClipboard", () => {
  /** A page engine stand-in: records what the paste asked of it. */
  function setup(active = true) {
    const source = { strokes: [stroke("a", 100, 100)], erased: {}, shapes: [] };
    const order = new EditOrder();
    const engine = stackedEngine(order, fresh, source);
    const added = () => engine.pasted.map((p) => p.ink.strokes.map((s) => s.id));
    let seq = 0;
    const texts = new PageTextController({ initial: null, save: () => {}, layer: { order }, newId: () => `tb-${++seq}` });
    const pics = new PageImagesController({ initial: null, save: () => {}, layer: { order }, newId: () => `pic-${++seq}` });
    texts.addBox("page", { x: 100, y: 100, text: "hello" });
    pics.addImage("page", { x: 120, y: 120, w: 100, h: 80, src: "/api/media/m1", alt: "a" });
    const book = { current: { mainVisiblePage: () => ({ key: "page", view: { top: 0, bottom: 800, left: 0, right: 1000 }, page: { top: 0, bottom: 1400, left: 0, width: 1000 } }) } };
    const hook = renderHook(() => usePageClipboard({
      session: { engineOf: () => engine }, texts, pics, order, mainVisiblePage: book.current.mainVisiblePage, panel: { current: null },
      pageSize: () => ({ width: 1000, height: 1400 }), readOnly: false, onPasted: () => {},
    }), { wrapper: ({ children }: { children: ReactNode }) => createElement(PaneCommandsActive.Provider, { value: active }, children) });
    return { hook, added, texts, pics, stacks: [engine, texts, pics], strokes: () => engine.serialize().strokes.length };
  }

  it("pastes a document-level clipboard event only on the active paper", () => {
    const left = setup(false), right = setup();
    const text = holdBoardClip({ cards: [], links: [], ink: { strokes: [stroke("b1", 30, 30)], shapes: [] } });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
    act(() => { document.body.dispatchEvent(event); });
    expect(event.defaultPrevented).toBe(true);
    expect(left.added()).toHaveLength(0);
    expect(right.added()).toHaveLength(1);
  });

  const pasteOwn = (hook: ReturnType<typeof setup>["hook"]) => {
    act(() => hook.result.current.setFrame({ page: "page", x: 0, y: 0, w: 500, h: 500 }));
    act(() => { expect(hook.result.current.copy()).toBe(true); });
    act(() => { hook.result.current.paste(); });
  };

  it("copies what the frame holds, pastes it as new items, and one undo takes the whole paste away", () => {
    const { hook, added, texts, pics, stacks, strokes } = setup();
    pasteOwn(hook);
    const held = peekBoardClip()!;
    expect(held.ink?.strokes).toHaveLength(1);
    expect(held.layers?.texts).toHaveLength(1);
    expect(held.layers?.images).toHaveLength(1);

    act(() => { hook.result.current.paste(); });
    expect(added()).toHaveLength(2);
    expect(added()[0]![0]).not.toBe(added()[1]![0]);
    const boxes = texts.boxes("page"), images = pics.images("page");
    expect(boxes).toHaveLength(3);
    expect(new Set(boxes.map((b) => b.id)).size).toBe(3);
    expect(new Set(images.map((i) => i.id)).size).toBe(3);
    expect(hook.result.current.frame).not.toBeNull(); // the pasted area stays selected

    act(() => { expect(undoNewest(stacks)).toBe(true); });
    expect([strokes(), texts.boxes("page").length, pics.images("page").length]).toEqual([2, 2, 2]);
  });

  it("an edit made after the paste is undone first, then the whole paste, and both redo in order", () => {
    const { hook, texts, pics, stacks, strokes } = setup();
    pasteOwn(hook);
    const inserted = pics.addImage("page", { x: 600, y: 600, w: 100, h: 80, src: "/api/media/m2", alt: "b" })!;
    act(() => { undoNewest(stacks); });
    expect(pics.images("page").map((i) => i.id)).not.toContain(inserted.id);
    expect([strokes(), texts.boxes("page").length, pics.images("page").length]).toEqual([2, 2, 2]);
    act(() => { undoNewest(stacks); });
    expect([strokes(), texts.boxes("page").length, pics.images("page").length]).toEqual([1, 1, 1]);
    act(() => { redoNext(stacks); });
    expect([strokes(), texts.boxes("page").length, pics.images("page").length]).toEqual([2, 2, 2]);
    act(() => { redoNext(stacks); });
    expect(pics.images("page").map((i) => i.id)).toContain(inserted.id);
  });

  it("copy says nothing to copy for an empty frame", () => {
    const { hook } = setup();
    holdBoardClip({ cards: [], links: [], ink: null });
    act(() => hook.result.current.setFrame(null));
    expect(hook.result.current.copy()).toBe(false);
  });
});

describe("board ↔ page", () => {
  it("ink copied on a board pastes onto a page (no cards, no layers)", () => {
    const board: BoardClip = { cards: [], links: [], ink: { strokes: [stroke("b1", 300, 300)], shapes: [] } };
    holdBoardClip(board);
    expect(peekBoardClip()).toBe(board);
    const added: number[] = [];
    const engine = pageEngine();
    const paste = engine.pasteClip.bind(engine);
    vi.spyOn(engine, "pasteClip").mockImplementation((clip: InkClip, dx: number, dy: number) => { added.push(clip.strokes.length); return paste(clip, dx, dy); });
    const hook = renderHook(() => usePageClipboard({
      session: { engineOf: () => engine }, texts: null, pics: null, order: new EditOrder(),
      mainVisiblePage: () => ({ key: "page", view: { top: 0, bottom: 800, left: 0, right: 1000 }, page: { top: 0, bottom: 1400, left: 0, width: 1000 } }),
      panel: { current: null }, pageSize: () => ({ width: 1000, height: 1400 }), readOnly: false, onPasted: () => {},
    }));
    act(() => { expect(hook.result.current.paste()).toBe(true); });
    expect(added).toEqual([1]);
    expect(hook.result.current.frame).not.toBeNull();
  });

  it("a read-only page pastes nothing", () => {
    holdBoardClip({ cards: [], links: [], ink: { strokes: [stroke("b1", 0, 0)], shapes: [] } });
    const engine = { pasteClip: () => { throw new Error("must not paste"); } } as never;
    const hook = renderHook(() => usePageClipboard({
      session: { engineOf: () => engine }, texts: null, pics: null, order: new EditOrder(), mainVisiblePage: () => null, panel: { current: null },
      pageSize: () => ({ width: 1000, height: 1400 }), readOnly: true, onPasted: () => {},
    }));
    expect(hook.result.current.paste()).toBe(false);
  });
});
