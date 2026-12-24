// Placing a sticker on a handwriting page (usePageClipboard.placeClip): it is the page's own paste of a copy — the middle of what is on screen (or where a
// drag was let go), at most 80% of the page's width, the placed items selected, one undo step, and nothing on the page that points back at the sticker.
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PageImagesController } from "../lib/pageImages";
import { PageTextController } from "../lib/pageText";
import { placeInkClip, stickerPlacement, type InkClip } from "../lib/ink";
import type { BoardClip } from "../lib/boardClipboard";
import { usePageClipboard } from "../hooks/usePageClipboard";
import { pageEngine } from "./helpers/pageEngine";

vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/appStore")>()), addToast: vi.fn() }));

/** What the sticker panel hands the page: the sticker as the clip for the page's width. */
const asClip = (raw: unknown) => (width: number): BoardClip | null => {
  const p = stickerPlacement(raw, width);
  return p ? { cards: [], links: [], ink: p.ink, ...(p.layers ? { layers: p.layers } : {}) } : null;
};

const STICKER_ID = "11111111-2222-4333-8444-555555555555";
let n = 0;
const fresh = () => `placed-${++n}`;
const stroke = (id: string, x: number) => ({ id, points: [[x, 0], [x + 100, 50]] as Array<[number, number]>, color: "#15130d", size: 4, toolId: "pen" });
const sticker = (width: number) => ({
  v: 1, box: { w: width, h: 100 }, ink: { strokes: [stroke("s1", 0), stroke("s2", width - 100)], shapes: [] },
  texts: [{ x: 0, y: 60, w: 80, text: "貓", size: 22, color: "#1f1f1f", align: "left" }], images: [],
});

function setup() {
  const placed: Array<{ ink: InkClip; dx: number; dy: number }> = [];
  const engine = pageEngine();
  const paste = engine.pasteClip.bind(engine);
  vi.spyOn(engine, "pasteClip").mockImplementation((clip: InkClip, dx: number, dy: number) => {
    placed.push({ ink: placeInkClip(clip, dx, dy, fresh), dx, dy });
    return paste(clip, dx, dy);
  });
  let seq = 0;
  const texts = new PageTextController({ initial: null, save: () => {}, newId: () => `tb-${++seq}` });
  const pics = new PageImagesController({ initial: null, save: () => {}, newId: () => `pic-${++seq}` });
  const onPasted = vi.fn();
  const hook = renderHook(() => usePageClipboard({
    session: { engineOf: () => engine }, texts, pics, panel: { current: null }, readOnly: false, onPasted,
    mainVisiblePage: () => ({ key: "page", view: { top: 0, bottom: 800, left: 0, right: 1000 }, page: { top: 0, bottom: 1400, left: 0, width: 1000 } }),
    pageSize: () => ({ width: 1000, height: 1400 }),
    pageAtPoint: (x, y) => (x >= 0 && x <= 1000 ? { key: "page", x, y } : null),
  }));
  return { hook, placed, texts, onPasted };
}

describe("placing a sticker on a page", () => {
  it("puts it in the middle of the visible part and leaves the placed items selected", () => {
    const { hook, placed, texts, onPasted } = setup();
    act(() => { expect(hook.result.current.placeClip(asClip(sticker(200)))).toBe(true); });
    // The visible part is 0–800 of a 1000-wide page, so its middle is (500, 400). The content is 200 wide and about 91 tall (the text box's own height
    // is an estimate: lib/ink/pageClip textBoxRect), so its top-left lands at (400, 355).
    expect(placed[0]!.ink.strokes[0]!.points[0]).toEqual([400, 355]);
    expect(texts.boxes("page")).toHaveLength(1);
    expect(hook.result.current.frame).toMatchObject({ page: "page", x: 388, y: 343 }); // the frame hugs them, with its margin
    expect(onPasted).toHaveBeenCalled();
  });

  it("a second tap places a second copy with other ids; one undo takes only the last", () => {
    const { hook, placed, texts } = setup();
    act(() => { hook.result.current.placeClip(asClip(sticker(200))); });
    act(() => { hook.result.current.placeClip(asClip(sticker(200))); });
    expect(placed).toHaveLength(2);
    expect(new Set(placed.flatMap((p) => p.ink.strokes.map((s) => s.id))).size).toBe(4);
    expect(new Set(texts.boxes("page").map((b) => b.id)).size).toBe(2);
    act(() => { expect(hook.result.current.undoPaste()).toBe(true); });
    expect(texts.boxes("page")).toHaveLength(1);
  });

  it("a sticker wider than 80% of the page is scaled down to 80%", () => {
    const { hook, placed } = setup();
    act(() => { hook.result.current.placeClip(asClip(sticker(1600))); });
    const xs = placed[0]!.ink.strokes.flatMap((s) => s.points.map((p) => p[0]));
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(800 + 1e-6);
    expect(placed[0]!.ink.strokes[0]!.size).toBeCloseTo(2);
  });

  it("a drag let go on the page puts its middle there; off the page nothing is placed", () => {
    const { hook, placed } = setup();
    act(() => { expect(hook.result.current.placeClip(asClip(sticker(200)), { x: 300, y: 900 })).toBe(true); });
    expect(placed[0]!.ink.strokes[0]!.points[0]).toEqual([200, 855]);
    act(() => { expect(hook.result.current.placeClip(asClip(sticker(200)), { x: 5000, y: 900 })).toBe(false); });
    expect(placed).toHaveLength(1);
  });

  it("what is on the page does not name the sticker, so deleting the sticker for good changes nothing there", () => {
    const { hook, placed, texts } = setup();
    const content = { ...sticker(200), id: STICKER_ID, name: "貓", set_name: "動物" };
    act(() => { hook.result.current.placeClip(asClip(content)); });
    const onPage = () => JSON.stringify({ ink: placed.map((p) => p.ink), texts: texts.boxes("page") });
    const before = onPage();
    expect(before).not.toContain(STICKER_ID);
    expect(before).not.toContain("動物");
    // "Deleting for good" is a server write to /api/stickers: nothing the page holds is read from the sticker again.
    expect(onPage()).toBe(before);
  });
});
