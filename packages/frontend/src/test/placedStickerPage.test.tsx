// A sticker on a handwriting page (hooks/useStickerPlacing, components/page/PageImageLayer): one object that is selected as it lands and can be dragged,
// turned and deleted under the pen; one undo takes it away; 「拆成筆跡」 makes it ink again where it lies.
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Sticker } from "@onden/contract";
import PageImageLayer from "../components/page/PageImageLayer";
import { usePageClipboard } from "../hooks/usePageClipboard";
import { useStickerPlacing } from "../hooks/useStickerPlacing";
import { placeableSticker } from "../lib/ink";
import { EditOrder, redoNext, undoNewest } from "../lib/editOrder";
import { stackedEngine } from "./helpers/pageStacks";
import { PageImagesController, resizedTurned, turnToward, visiblePageRect } from "../lib/pageImages";
import { PageTextController } from "../lib/pageText";

vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), addToast: vi.fn() }));

const content = { v: 1, box: { w: 200, h: 100 }, ink: { strokes: [{ id: "s1", points: [[0, 0], [200, 100]], color: "#15130d", size: 4, toolId: "pen" }], shapes: [] }, texts: [], images: [] };
const sticker = { id: "k", name: "貓", set_name: "", content } as unknown as Sticker;
/** A phone zoomed to 200%: the middle 500 of a 1000-wide page is on screen, scrolled right by 250. */
const main = { key: "page", view: { top: 0, bottom: 800, left: 0, right: 400 }, page: { top: -200, bottom: 1600, left: -200, width: 800 } };

function setup(pageAt: (x: number, y: number) => unknown = () => null) {
  let n = 0;
  const saved: string[] = [];
  const order = new EditOrder();
  const engine = stackedEngine(order, () => `n${++n}`);
  const pics = new PageImagesController({ initial: null, save: (value) => saved.push(value), layer: { order }, newId: () => `p${++n}` });
  const texts = new PageTextController({ initial: null, save: () => {}, layer: { order }, newId: () => `t${++n}` });
  const hook = renderHook(() => {
    const clip = usePageClipboard({
      session: { engineOf: () => engine as never }, texts, pics, order, panel: { current: null }, readOnly: false, onPasted: () => {},
      mainVisiblePage: () => main, pageSize: () => ({ width: 1000, height: 2000 }),
    });
    const stickers = useStickerPlacing({
      session: { engineOf: () => engine as never }, texts, pics, order, readOnly: false,
      book: () => ({ mainVisiblePage: () => main, pageAt }) as never, pageSize: () => ({ width: 1000, height: 2000 }),
    });
    return { stickers, clip };
  });
  return { hook, pics, pasted: engine.pasted, saved, stacks: [engine, texts, pics] };
}

function Controls({ pics, onSplit, onEdge }: { pics: PageImagesController; onSplit?: (page: string, id: string) => void; onEdge?: (page: string, id: string, on: boolean) => void }) {
  const doc = useSyncExternalStore(pics.subscribe, pics.getSnapshot);
  return <PageImageLayer controller={pics} doc={doc} pageKey="page" pageWidth={1000} part="controls" mode="view" scale={1} onSplit={onSplit} onEdge={onEdge} />;
}

describe("placing a sticker on a page", () => {
  it("carried to a page of which only a strip is on screen: as large as it was carried", async () => {
    const element = { getBoundingClientRect: () => ({ top: main.view.bottom - 40, bottom: main.view.bottom + 1560, left: main.page.left, width: main.page.width }) };
    const { hook, pics } = setup(() => ({ key: "next", element }));
    const made = placeableSticker(sticker);
    const { stickers } = hook.result.current;
    await act(async () => { expect(await stickers.place(made, { x: main.page.left + 200, y: main.view.bottom - 20 })).toBe(true); });
    const placed = pics.images("next")[0]!;
    const unit = main.page.width / 1000;
    expect(stickers.landingSize(made.made()!.art)).toEqual({ w: placed.w * unit, h: placed.h * unit });
  });

  it("carried: lands with its middle where it was let go, at the size it was carried at; not on a part of the page out of sight", async () => {
    const element = { getBoundingClientRect: () => ({ top: -200, bottom: 1400, left: -200, width: 800 }) };
    const { hook, pics } = setup(() => ({ key: "page", element }));
    const made = placeableSticker(sticker);
    const { stickers } = hook.result.current;
    await act(async () => { expect(await stickers.place(made, { x: 200, y: 900 })).toBe(false); });
    expect(pics.images("page")).toHaveLength(0);
    await act(async () => { expect(await stickers.place(made, { x: 200, y: 400 })).toBe(true); });
    const placed = pics.images("page")[0]!;
    expect([placed.x + placed.w / 2, placed.y + placed.h / 2]).toEqual([500, 750]);
    // The page is drawn at 0.8 px a unit.
    expect(stickers.landingSize(made.made()!.art)).toEqual({ w: placed.w * 0.8, h: placed.h * 0.8 });
  });

  it("is one object in the middle of what is visible, sized to it, selected, and one undo takes it away", async () => {
    const { hook, pics, pasted, stacks } = setup();
    await act(async () => { expect(await hook.result.current.stickers.place(placeableSticker(sticker))).toBe(true); });
    const [placed] = pics.images("page");
    // Visible: x 250–750, y 250–1250 (page units). Between 25% (125) and 60% (300) of 500: the sticker keeps its own size, 200 × 100 grown by the
    // 4-wide line that runs corner to corner.
    expect(placed).toMatchObject({ x: 398, y: 698, w: 204, h: 104, alt: "貓", src: "" });
    expect(pasted).toEqual([]);
    expect(pics.isHeld()).toBe(true);
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    expect(pics.images("page")[1]!.x).not.toBe(400);
    act(() => { expect(undoNewest(stacks)).toBe(true); });
    expect(pics.images("page")).toHaveLength(1);
    act(() => { expect(redoNext(stacks)).toBe(true); });
    expect(pics.images("page")).toHaveLength(2);
  });

  it("has its handles under the pen right after landing, and none once let go", async () => {
    const { hook, pics } = setup();
    render(<Controls pics={pics} />);
    expect(screen.queryByRole("group")).toBeNull();
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    expect(screen.getByRole("group", { name: "貓" })).toBeTruthy();
    expect(document.querySelectorAll("[data-page-image-handle]")).toHaveLength(4);
    expect(document.querySelector("[data-page-image-turn]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Delete sticker" }));
    expect(pics.images("page")).toHaveLength(0);
  });

  it("「拆成筆跡」 turns it into ink where it lies, as one step", async () => {
    const { hook, pics, pasted, stacks } = setup();
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    act(() => { hook.result.current.stickers.split("page", pics.images("page")[0]!.id); });
    expect(pics.images("page")).toHaveLength(0);
    expect(pasted[0]!.ink.strokes[0]!.points).toEqual([[400, 700], [600, 800]]);
    act(() => { expect(undoNewest(stacks)).toBe(true); });
    expect(pics.images("page")).toHaveLength(1);
  });
});

describe("a sticker's white edge", () => {
  it("is turned on from the small menu as one undo step, and the next sticker placed gets it", async () => {
    const { hook, pics, saved, stacks } = setup();
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    expect(pics.images("page")[0]!.fx).toBeUndefined();
    const first = pics.images("page")[0]!.id;
    const view = render(<Controls pics={pics} onEdge={hook.result.current.stickers.setEdge} />);
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "White edge" }));
    view.unmount();
    expect(pics.image("page", first)!.fx).toEqual({ edge: "white" });
    expect(saved.at(-1)).toContain('"fx":{"edge":"white"}');
    act(() => { expect(undoNewest(stacks)).toBe(true); });
    expect(pics.image("page", first)!.fx).toBeUndefined();
    expect(pics.images("page")).toHaveLength(1);
    act(() => { expect(redoNext(stacks)).toBe(true); });
    expect(pics.image("page", first)!.fx).toEqual({ edge: "white" });
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    expect(pics.images("page")[1]!.fx).toEqual({ edge: "white" });
    act(() => { hook.result.current.stickers.setEdge("page", first, false); });
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    expect(pics.images("page")[2]!.fx).toBeUndefined();
  });

  it("is drawn under the art on the page", async () => {
    const { hook, pics } = setup();
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    act(() => { hook.result.current.stickers.setEdge("page", pics.images("page")[0]!.id, true); });
    function Art() {
      const doc = useSyncExternalStore(pics.subscribe, pics.getSnapshot);
      return <PageImageLayer controller={pics} doc={doc} pageKey="page" pageWidth={1000} part="art" scale={1} />;
    }
    const { container } = render(<Art />);
    await waitFor(() => expect(container.querySelector(".sticker-art-edge")).not.toBeNull());
    act(() => { hook.result.current.stickers.setEdge("page", pics.images("page")[0]!.id, false); });
    expect(container.querySelector(".sticker-art-edge")).toBeNull();
  });
});

describe("a selection that holds a sticker", () => {
  it("deletes the handwriting and the sticker together, and one undo brings both back", async () => {
    const { hook, pics, stacks } = setup();
    const engine = stacks[0] as ReturnType<typeof stackedEngine>;
    engine.pasteClip({ strokes: [{ id: "w", points: [[300, 300, 0.5], [340, 340, 0.5]], color: "#15130d", size: 4, toolId: "pen" }], shapes: [] }, 0, 0);
    await act(async () => { await hook.result.current.stickers.place(placeableSticker(sticker)); });
    // A deleted stroke stays in the drawing as an erased one, so ask what is there to pick up.
    const held = () => [engine.itemsInRect({ x1: 0, y1: 0, x2: 1000, y2: 2000 }).strokeIds.length, pics.images("page").length];
    act(() => hook.result.current.clip.setFrame({ page: "page", x: 0, y: 0, w: 1000, h: 2000 }));
    act(() => { expect(hook.result.current.clip.remove()).toBe(true); });
    expect(held()).toEqual([0, 0]);
    act(() => { expect(undoNewest(stacks)).toBe(true); });
    expect(held()).toEqual([1, 1]);
  });
});

describe("turning", () => {
  it("settles near a multiple of 45°", () => {
    expect([turnToward(0, 10), turnToward(-10, 0), turnToward(0, -10), turnToward(10, 0)]).toEqual([0, 90, 180, 270]);
    expect(turnToward(-10, 0.5)).toBe(90);
    expect(turnToward(-10, 5)).toBe(63);
  });

  it("resizing a turned picture pulls along its turned sides and keeps the opposite corner", () => {
    const from = { x: 100, y: 100, w: 100, h: 100 };
    // Turned 90°: the picture's own "right" points down, so dragging its se corner (now bottom left) out goes down and left.
    const next = resizedTurned(from, 90, "se", -50, 50, 1000);
    expect(next.w).toBeCloseTo(150);
    expect([next.x + next.w, next.y]).toEqual([expect.closeTo(200), expect.closeTo(100)]);
  });

  it("the visible part counts horizontal scroll", () => {
    expect(visiblePageRect(main.view, main.page, 1000)).toEqual({ x: 250, y: 250, w: 500, h: 1000 });
  });
});
