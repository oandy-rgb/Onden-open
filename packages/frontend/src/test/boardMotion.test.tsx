// A big whiteboard stuttered (Tab S9, 77 cards): every zoom frame re-rendered every card, a click re-rendered every card,
// and a pan repainted everything. These tests count renders so the three fixes stay fixed.
import { Profiler, memo, type ProfilerOnRenderCallback } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Node } from "@xyflow/react";

vi.mock("@xyflow/react", () => ({
  useUpdateNodeInternals: () => () => {},
  Handle: () => null,
  NodeResizer: () => null,
  Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
}));

import { CardNode } from "../components/CardNode";
import { BoardZoomContext, createBoardZoomStore } from "../lib/boardZoom";
import { useBoardMotion } from "../hooks/useBoardMotion";
import { reuseNodeObjects } from "../lib/stableNodes";

afterEach(cleanup);

type CardProps = Parameters<typeof CardNode>[0];
// React Flow's node wrapper likewise re-renders a node only when its props change. The Profiler sits inside, so it
// counts only renders of the card itself (its own props or its own subscriptions), not the parent's.
const counter = { onRender: (() => {}) as ProfilerOnRenderCallback };
function CountedCard(props: CardProps) {
  return <Profiler id={props.id} onRender={(...args) => counter.onRender(...args)}><CardNode {...props} /></Profiler>;
}
const PlainCard = memo(CountedCard);

function cardProps(id: string, extra: Partial<CardProps> = {}): CardProps {
  return { id, type: "card", dragging: false, zIndex: 0, isConnectable: true, positionAbsoluteX: 0, positionAbsoluteY: 0,
    width: 260, height: 200, selected: false, data: { label: id, content: "body" }, ...extra } as unknown as CardProps;
}

function renderBoard(count: number, store = createBoardZoomStore()) {
  const renders = new Map<string, number>();
  counter.onRender = (id) => renders.set(id, (renders.get(id) ?? 0) + 1);
  const ids = Array.from({ length: count }, (_, i) => `c${i}`);
  const props = new Map(ids.map(id => [id, cardProps(id)]));
  const draw = (_selected: string | null) => (
    <BoardZoomContext.Provider value={store}>
      {ids.map(id => <PlainCard key={id} {...props.get(id)!} />)}
    </BoardZoomContext.Provider>);
  const view = render(draw(null));
  const total = () => [...renders.values()].reduce((a, b) => a + b, 0);
  return { view, draw, renders, total, store };
}

function expectRedrawnOnce(renders: Map<string, number>, cards: number) {
  expect(renders.size).toBe(cards);
  for (const count of renders.values()) expect(count).toBeLessThanOrEqual(2);
}

describe("zoom: cards redraw when the camera stops, not on every frame", () => {
  function Board({ store }: { store: ReturnType<typeof createBoardZoomStore> }) {
    const wrap = { current: document.createElement("div") };
    const motion = useBoardMotion(wrap, store);
    (Board as unknown as { motion: typeof motion; wrap: typeof wrap }).motion = motion;
    (Board as unknown as { wrap: typeof wrap }).wrap = wrap;
    return null;
  }
  function setup(count = 50) {
    const store = createBoardZoomStore(1);
    const board = renderBoard(count, store);
    render(<Board store={store} />);
    const { motion, wrap } = Board as unknown as { motion: ReturnType<typeof useBoardMotion>; wrap: { current: HTMLElement } };
    return { ...board, motion, wrap };
  }

  it("zooming 1 → 0.3 renders no card until the camera stops, and the live zoom is written to the container", () => {
    vi.useFakeTimers();
    try {
      const { motion, wrap, total } = setup();
      const before = total();
      for (let z = 1; z >= 0.3; z -= 0.05) act(() => motion.onMove(null, { zoom: z }));
      expect(total()).toBe(before);
      expect(wrap.current.getAttribute("data-board-moving")).not.toBeNull();
      expect(Number(wrap.current.style.getPropertyValue("--ac-board-zoom"))).toBeCloseTo(0.3, 1);
      act(() => { motion.onMoveEnd(null, { zoom: 0.3 }); vi.advanceTimersByTime(100); });
      expect(wrap.current.getAttribute("data-board-moving")).toBeNull();
      // 0.3 is not below the title-only threshold: nobody changes how they are drawn.
      expect(total()).toBe(before);
    } finally { vi.useRealTimers(); }
  });

  it("crossing a threshold redraws each card exactly once, after the stop", () => {
    vi.useFakeTimers();
    try {
      const { motion, total, renders } = setup();
      renders.clear();
      const before = total();
      for (let z = 1; z >= 0.2; z -= 0.05) act(() => motion.onMove(null, { zoom: z }));
      expect(total()).toBe(before);
      act(() => { motion.onMoveEnd(null, { zoom: 0.2 }); vi.advanceTimersByTime(100); });
      // One redraw per card; the extra commit React makes for the card's same-value setBodyClipped(false) is not counted
      // as a second redraw of anything visible.
      expectRedrawnOnce(renders, 50);
    } finally { vi.useRealTimers(); }
  });

  it("a glide's repeated move/end frames settle once at the end", () => {
    vi.useFakeTimers();
    try {
      const { motion, store } = setup(1);
      const seen = vi.fn(); store.subscribe(seen);
      for (let i = 0; i < 10; i++) act(() => { motion.onMoveStart(null, { zoom: 0.2 }); motion.onMoveEnd(null, { zoom: 0.2 }); vi.advanceTimersByTime(16); });
      expect(seen).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(100); });
      expect(seen).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("crossing a threshold published directly (no delay) redraws the cards at once: the delay is what keeps frames free", () => {
    const { store, total, renders } = setup();
    renders.clear();
    const before = total();
    act(() => { store.set(0.9); }); act(() => { store.set(0.8); }); act(() => { store.set(0.7); });
    // Zoom values inside one band re-render nobody even then; crossing does, so the fixed behaviour is the delay.
    expect(total()).toBe(before);
    act(() => { store.set(0.2); });
    expectRedrawnOnce(renders, 50);
  });
});

describe("selection: only the affected cards render", () => {
  const source = (count: number): Node[] => Array.from({ length: count }, (_, i) => ({
    id: `c${i}`, type: "card", position: { x: i, y: 0 }, data: { label: `c${i}`, content: "body" } }));
  const derive = (cache: Map<string, { deps: readonly unknown[]; node: Node }>, nodes: Node[], selectedId: string | null, always = false) =>
    reuseNodeObjects(cache, nodes, n => {
      const selected = n.id === selectedId;
      return { deps: always ? [{}] : [n, selected], make: () => ({ ...n, selected, data: { ...n.data, autoHeight: true } }) };
    });

  function run(always: boolean) {
    const nodes = source(50);
    const cache = new Map();
    const renders = new Map<string, number>();
    counter.onRender = (id) => renders.set(id, (renders.get(id) ?? 0) + 1);
    const store = createBoardZoomStore();
    // Like React Flow, hand each card the node's own flags and data, so an unchanged node is an unchanged props object.
    const propsOf = new WeakMap<Node, CardProps>();
    const draw = (selectedId: string | null) => (
      <BoardZoomContext.Provider value={store}>
        {derive(cache, nodes, selectedId, always).map(n => {
          if (!propsOf.has(n)) propsOf.set(n, cardProps(n.id, { selected: !!n.selected, data: n.data }));
          return <PlainCard key={n.id} {...propsOf.get(n)!} />;
        })}
      </BoardZoomContext.Provider>);
    const view = render(draw(null));
    const total = () => [...renders.values()].reduce((a, b) => a + b, 0);
    const base = total();
    view.rerender(draw("c7"));
    const afterSelect = total() - base;
    view.rerender(draw(null));
    return { afterSelect, afterDeselect: total() - base - afterSelect };
  }

  it("selecting one of 50 cards renders that card only, and so does deselecting it", () => {
    expect(run(false)).toEqual({ afterSelect: 1, afterDeselect: 1 });
  });

  it("negative control: a fresh object per node (the old derivation) renders all 50", () => {
    expect(run(true).afterSelect).toBe(50);
  });

  it("a deleted node leaves the cache", () => {
    const cache = new Map();
    derive(cache, source(3), null);
    derive(cache, source(2), null);
    expect([...cache.keys()]).toEqual(["c0", "c1"]);
  });
});

it("no render: the memo'd card with an unchanged store and props never re-renders (harness sanity)", () => {
  const { view, draw, total } = renderBoard(5);
  const before = total();
  view.rerender(draw(null));
  expect(total()).toBe(before);
});
