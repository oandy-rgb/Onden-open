import { describe, expect, it } from "vitest";
import { EditOrder, redoNext, undoNewest } from "../lib/editOrder";
import { pageEngine } from "./helpers/pageEngine";
import { act, renderHook } from "@testing-library/react";
import { PAGE_TEXT_SIZES } from "@onden/markdown/page-text";
import {
  frameScale, mapImage, mapShape, mapStrokePoint, mapTextBox, moveFrame, nearestTextSize, scaleFrameFromCorner, type FrameMap,
} from "../lib/ink";
import { pageSignature } from "../lib/ink";
import { InkModel } from "../lib/ink/model";
import type { InkShape, InkStroke } from "../lib/ink/types";
import { PageImagesController } from "../lib/pageImages";
import { PageTextController } from "../lib/pageText";
import { usePageClipboard } from "../hooks/usePageClipboard";

const PAGE = { width: 1000, height: 1400 };
const map = (from: [number, number, number, number], to: [number, number, number, number]): FrameMap => ({
  from: { x1: from[0], y1: from[1], x2: from[2], y2: from[3] }, to: { x1: to[0], y1: to[1], x2: to[2], y2: to[3] },
});
const stroke = (id: string, points: number[][]): InkStroke => ({ id, tool: "pen", color: "#000", size: 2, points } as unknown as InkStroke);
const line = (id: string): InkShape => ({ id, kind: "line", start: [100, 100], end: [200, 150], color: "#000", size: 2 } as unknown as InkShape);

describe("frame transform: pure parts", () => {
  it("a move keeps the scale at 1 and shifts every point", () => {
    const m = map([100, 100, 300, 200], [150, 120, 350, 220]);
    expect(frameScale(m)).toBe(1);
    expect(mapStrokePoint([100, 100, 0.5], m)).toEqual([150, 120, 0.5]);
  });

  it("scaling to twice the size doubles distances from the frame's corner and keeps pressure", () => {
    const m = map([100, 100, 300, 200], [100, 100, 500, 300]);
    expect(frameScale(m)).toBe(2);
    expect(mapStrokePoint([200, 150, 0.7], m)).toEqual([300, 200, 0.7]);
    expect(mapShape(line("s"), m)).toMatchObject({ start: [100, 100], end: [300, 200] });
  });

  it("pulling a corner keeps the proportions and the opposite corner", () => {
    const rect = { x1: 100, y1: 100, x2: 300, y2: 200 };
    const out = scaleFrameFromCorner(rect, "se", { x: 500, y: 210 }, PAGE);
    expect(out).toEqual({ x1: 100, y1: 100, x2: 500, y2: 300 }); // the wider pull wins: 2x
    const nw = scaleFrameFromCorner(rect, "nw", { x: 200, y: 150 }, PAGE);
    expect([nw.x2, nw.y2]).toEqual([300, 200]);
    expect((nw.x2 - nw.x1) / (nw.y2 - nw.y1)).toBeCloseTo(2);
  });

  it("never shrinks past the smallest side and never leaves the page", () => {
    const rect = { x1: 100, y1: 100, x2: 300, y2: 200 };
    const tiny = scaleFrameFromCorner(rect, "se", { x: 90, y: 90 }, PAGE);
    expect(tiny.y2 - tiny.y1).toBeCloseTo(24);
    const big = scaleFrameFromCorner(rect, "se", { x: 99999, y: 99999 }, PAGE);
    expect(big.x2).toBeLessThanOrEqual(1000);
    expect(big.y2).toBeLessThanOrEqual(1400);
  });

  it("a move stays on the page", () => {
    expect(moveFrame({ x1: 900, y1: 0, x2: 1000, y2: 50 }, 80, -30, PAGE)).toEqual({ x1: 900, y1: 0, x2: 1000, y2: 50 });
  });

  it("a text box takes the closest offered size; a box that only moves keeps its own", () => {
    expect(nearestTextSize(20)).toBe(PAGE_TEXT_SIZES.medium);
    expect(nearestTextSize(100)).toBe(PAGE_TEXT_SIZES.large);
    expect(nearestTextSize(1)).toBe(PAGE_TEXT_SIZES.small);
    const grow = map([0, 0, 100, 100], [0, 0, 150, 150]);
    expect(mapTextBox({ x: 10, y: 10, w: 200, size: 22 }, grow, PAGE)).toEqual({ x: 15, y: 15, w: 300, size: 32 }); // 22 × 1.5 = 33 → 32
    const move = map([0, 0, 100, 100], [50, 0, 150, 100]);
    expect(mapTextBox({ x: 10, y: 10, w: 200, size: 20 }, move, PAGE).size).toBe(20); // an unusual stored size is not snapped by a move
  });

  it("a picture scales with the frame and stays on the page", () => {
    const m = map([0, 0, 100, 100], [0, 0, 200, 200]);
    expect(mapImage({ x: 10, y: 20, w: 50, h: 40 }, m, PAGE)).toEqual({ x: 20, y: 40, w: 100, h: 80 });
    expect(mapImage({ x: 950, y: 0, w: 50, h: 40 }, m, PAGE).x).toBe(900);
  });
});

describe("a moved page is a changed page", () => {
  // Before the fix the page saver's change key was ids + erased intervals only, so a moved or scaled selection was never written.
  const doc = (m: FrameMap | null) => {
    const strokes = [stroke("a", [[100, 100, 0.5], [200, 200, 0.5]])];
    const shapes = [line("s")];
    return { version: 1 as const, strokes: m ? strokes.map((s) => ({ ...s, points: s.points.map((p) => mapStrokePoint(p, m)) })) : strokes, erased: {}, page: { width: 1000 }, shapes: m ? shapes.map((s) => mapShape(s, m)) : shapes };
  };
  it("moving or scaling changes the signature; an untouched page does not", () => {
    expect(pageSignature(doc(null))).toBe(pageSignature(doc(null)));
    expect(pageSignature(doc(map([0, 0, 100, 100], [30, 0, 130, 100])))).not.toBe(pageSignature(doc(null)));
    expect(pageSignature(doc(map([100, 100, 200, 200], [100, 100, 300, 300])))).not.toBe(pageSignature(doc(null)));
  });
});

describe("InkModel.reshapeItems", () => {
  const model = () => {
    const m = new InkModel();
    m.strokes = [stroke("a", [[100, 100, 0.5], [200, 200, 0.5]]), stroke("other", [[0, 0, 0.5]])];
    m.shapes = [line("s")];
    return m;
  };
  const m2 = map([100, 100, 300, 300], [100, 100, 500, 500]);
  const apply = (m: InkModel) => m.reshapeItems(new Set(["a"]), new Set(["s"]), { stroke: (s) => ({ ...s, points: s.points.map((p) => mapStrokePoint(p, m2)) }), shape: (s) => mapShape(s, m2) });

  it("changes only the chosen items, and one undo gives back exactly the old points", () => {
    const m = model();
    expect(apply(m)).toBe(true);
    expect(m.strokes[0]!.points[1]).toEqual([300, 300, 0.5]);
    expect(m.strokes[1]!.points[0]).toEqual([0, 0, 0.5]);
    expect(m.shapes[0]!.end).toEqual([300, 200]);
    expect(m.undo()).toBe(true);
    expect(m.strokes[0]!.points[1]).toEqual([200, 200, 0.5]);
    expect(m.shapes[0]!.end).toEqual([200, 150]);
    expect(m.canUndo()).toBe(false); // exactly one step
    expect(m.redo()).toBe(true);
    expect(m.strokes[0]!.points[1]).toEqual([300, 300, 0.5]);
  });

  it("a read-only drawing refuses", () => {
    const m = model();
    m.readOnly = true;
    expect(apply(m)).toBe(false);
    expect(m.strokes[0]!.points[1]).toEqual([200, 200, 0.5]);
  });
});

describe("usePageClipboard.carry: one undo step for the whole frame", () => {
  const from = { page: "page", x: 90, y: 90, w: 200, h: 200 };
  function setup() {
    const order = new EditOrder();
    const engine = pageEngine({ strokes: [stroke("a", [[100, 100, 0.5], [200, 200, 0.5]])] });
    engine.numberStepsIn(order);
    const model = { get strokes() { return engine.serialize().strokes; } };
    let seq = 0;
    const texts = new PageTextController({ initial: null, save: () => {}, layer: { order }, newId: () => `tb-${++seq}` });
    const pics = new PageImagesController({ initial: null, save: () => {}, layer: { order }, newId: () => `pic-${++seq}` });
    texts.addBox("page", { x: 120, y: 120, w: 100, text: "hello", size: 22 });
    pics.addImage("page", { x: 140, y: 140, w: 40, h: 40, src: "/api/media/m1", alt: "a" });
    texts.addBox("page", { x: 700, y: 700, w: 100, text: "outside" });
    const hook = renderHook(() => usePageClipboard({
      session: { engineOf: () => engine }, texts, pics, order, panel: { current: null }, readOnly: false,
      mainVisiblePage: () => null, pageSize: () => PAGE, onPasted: () => {},
    }));
    act(() => hook.result.current.setFrame(from));
    return { hook, model, texts, pics, stacks: [engine, texts, pics] };
  }

  it("moves ink, text and picture together; nothing outside the frame moves; undo is one step each way", () => {
    const { hook, model, texts, pics, stacks } = setup();
    act(() => { expect(hook.result.current.carry(from, { ...from, x: 190, y: 90 })).toBe(true); });
    expect(model.strokes[0]!.points[0]).toEqual([200, 100, 0.5]);
    expect(texts.boxes("page")[0]!.x).toBe(220);
    expect(pics.images("page")[0]!.x).toBe(240);
    expect(texts.boxes("page")[1]!.x).toBe(700);

    act(() => { expect(undoNewest(stacks)).toBe(true); });
    expect(model.strokes[0]!.points[0]).toEqual([100, 100, 0.5]);
    expect(texts.boxes("page")[0]!.x).toBe(120);
    expect(pics.images("page")[0]!.x).toBe(140);
    act(() => { expect(redoNext(stacks)).toBe(true); });
    expect(texts.boxes("page")[0]!.x).toBe(220);
  });

  it("scales the contents; a text box's size follows to the closest offered one", () => {
    const { hook, model, texts, pics } = setup();
    act(() => { hook.result.current.carry(from, { ...from, w: 400, h: 400 }); }); // 2x about the top-left corner
    expect(model.strokes[0]!.points[1]).toEqual([310, 310, 0.5]);
    expect(texts.boxes("page")[0]).toMatchObject({ x: 150, y: 150, w: 200, size: PAGE_TEXT_SIZES.large });
    expect(pics.images("page")[0]).toMatchObject({ x: 190, y: 190, w: 80, h: 80 });
  });

  it("an edit after the move is undone first, then the whole move", () => {
    const { hook, model, texts, stacks } = setup();
    act(() => { hook.result.current.carry(from, { ...from, x: 190 }); });
    texts.addBox("page", { x: 5, y: 5, text: "later" });
    act(() => { undoNewest(stacks); });
    expect(texts.boxes("page")).toHaveLength(2);
    expect(model.strokes[0]!.points[0]).toEqual([200, 100, 0.5]);
    act(() => { undoNewest(stacks); });
    expect(model.strokes[0]!.points[0]).toEqual([100, 100, 0.5]);
    expect(texts.boxes("page")[0]!.x).toBe(120);
  });

  it("does nothing for an empty frame", () => {
    const { hook } = setup();
    act(() => hook.result.current.setFrame({ page: "page", x: 800, y: 1000, w: 100, h: 100 }));
    act(() => { expect(hook.result.current.carry({ page: "page", x: 800, y: 1000, w: 100, h: 100 }, { page: "page", x: 800, y: 1100, w: 100, h: 100 })).toBe(false); });
  });
});
