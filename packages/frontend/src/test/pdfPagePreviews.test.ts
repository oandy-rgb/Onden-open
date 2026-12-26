// @vitest-environment jsdom
// The previews of a document's pages (components/pdf/pagePreviews.ts): what is drawn, in what order, how often, and how
// many canvas pixels are held. Counted things only; nothing here depends on how fast the machine is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPagePreviews, type PreviewSheet } from "../components/pdf/pagePreviews";
import type { DrawTier } from "../lib/ink";
import { createDrawQueue } from "../components/pdf/drawQueue";

/** What all previews together may hold (pagePreviews.ts). */
const PREVIEW_BUDGET_PIXELS = 8_000_000;

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ({ drawImage: () => {} }) as unknown as CanvasRenderingContext2D);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** `count` pages of `ratio` (height / width), each with a sheet unless `sheets` names them; `drawn` lists the pages rendered,
 *  in order. A `stuck` page's render never ends. */
function setUp(count: number, { ratio = (_n: number): number => 0.75, stuck = 0, sheets = Array.from({ length: count }, (_, i) => i + 1) } = {}) {
  const drawn: number[] = [];
  const doc = {
    getPage: async (n: number) => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: 800 * scale, height: 800 * ratio(n) * scale }),
      render: () => { drawn.push(n); return { promise: n === stuck ? new Promise(() => {}) : Promise.resolve(), cancel: () => {} }; },
      cleanup: () => true,
    }),
  } as unknown as Parameters<typeof createPagePreviews>[0];
  const state = { moving: false };
  const draws = createDrawQueue();
  const told: Array<() => void> = [];
  const previews = createPagePreviews(doc, draws, { moving: () => state.moving, subscribe: (listener) => { told.push(listener); } });
  const mounted: Array<{ page: number; host: HTMLElement; sheet: PreviewSheet }> = [];
  const mount = (page: number) => {
    const host = document.createElement("div");
    const entry = { page, host, sheet: previews.mount(page, host) };
    mounted.push(entry);
    return entry;
  };
  for (const n of sheets) mount(n);
  const see = (page: number, tier: DrawTier) => mounted.find((m) => m.page === page)!.sheet.see(tier);
  const held = () => mounted.filter((m) => m.host.firstChild).map((m) => m.page);
  const pixels = () => mounted.reduce((sum, m) => { const c = m.host.firstChild as HTMLCanvasElement | null; return sum + (c ? c.width * c.height : 0); }, 0);
  const run = () => vi.advanceTimersByTimeAsync(120_000);
  const move = (moving: boolean) => { state.moving = moving; for (const listener of told) listener(); };
  return { previews, drawn, held, pixels, run, move, see, mount };
}

describe("previews of a document's pages", () => {
  it("fills in outward from the page on the screen, each page drawn once", async () => {
    const { see, drawn, held, run } = setUp(9);
    see(5, "onScreen");
    await run();
    expect(drawn).toEqual([5, 6, 4, 7, 3, 8, 2, 9, 1]);
    expect(held()).toHaveLength(9);
    see(5, "far");
    see(1, "onScreen");
    await run();
    expect(drawn).toHaveLength(9);
  });

  it("fills nothing while the view moves, but a page on the screen with no preview is drawn", async () => {
    const { see, drawn, run, move } = setUp(9);
    move(true);
    await run();
    expect(drawn).toEqual([]);
    see(7, "onScreen");
    await run();
    expect(drawn).toEqual([7]);
    move(false);
    await run();
    expect(drawn).toHaveLength(9);
  });

  it("makes the preview from a sharp picture instead of rendering the page again", async () => {
    const { previews, drawn, held, run, move } = setUp(3);
    move(true);
    const sharp = document.createElement("canvas");
    sharp.width = 1000; sharp.height = 750;
    previews.keep(2, sharp);
    move(false);
    await run();
    expect(held()).toEqual([1, 2, 3]);
    expect(drawn.sort()).toEqual([1, 3]);
  });

  it("stays inside the pixel budget, keeping the pages nearest the screen, and does not draw what it would drop", async () => {
    const { see, drawn, held, pixels, run } = setUp(60, { ratio: () => 10 }); // 200 × 2000: 20 fit
    const fit = PREVIEW_BUDGET_PIXELS / (200 * 2000);
    see(1, "onScreen");
    await run();
    expect(held()).toEqual(Array.from({ length: fit }, (_, i) => i + 1));
    expect(drawn).toHaveLength(fit);
    see(1, "far");
    see(60, "onScreen");
    await run();
    expect(pixels()).toBeLessThanOrEqual(PREVIEW_BUDGET_PIXELS);
    expect(held()).toEqual(Array.from({ length: fit }, (_, i) => 60 - fit + 1 + i));
    expect(drawn).toHaveLength(fit * 2);
  });

  it("draws a preview again when the browser takes its canvas's pixels", async () => {
    const { drawn, held, run, mount } = setUp(2, { sheets: [2] });
    const { host } = mount(1);
    await run();
    (host.firstChild as HTMLCanvasElement).dispatchEvent(new Event("contextlost"));
    await run();
    expect(held().sort()).toEqual([1, 2]);
    expect(drawn.filter((n) => n === 1)).toHaveLength(2);
  });

  it("goes on to the other pages when one never finishes drawing", async () => {
    const { held, run } = setUp(3, { stuck: 1 });
    await run();
    expect(held()).toEqual([2, 3]);
  });

  it("finishes the draw it began for a page on the screen when the view has flicked on to another", async () => {
    const { see, drawn, held, run, move } = setUp(9);
    move(true);
    see(3, "onScreen");
    await Promise.resolve();
    see(3, "far");
    see(8, "onScreen");
    await run();
    expect(drawn).toEqual([3, 8]);
    expect(held()).toEqual([3, 8]);
  });

  it("draws each page once when the sizes differ and the last one to fit does not", async () => {
    const { see, drawn, pixels, run } = setUp(300, { ratio: (n) => (n === 266 ? 1.414 : 0.75) });
    see(1, "onScreen");
    await run();
    const count = drawn.length;
    await run();
    expect(drawn).toHaveLength(count);
    expect(new Set(drawn).size).toBe(count);
    expect(pixels()).toBeLessThanOrEqual(PREVIEW_BUDGET_PIXELS);
  });

  it("gives both sheets of a page shown twice its preview, drawn once, and keeps it on the one that stays", async () => {
    const { drawn, run, mount } = setUp(1);
    const second = mount(1);
    const third = mount(1);
    await run();
    expect([second.host.childElementCount, third.host.childElementCount]).toEqual([1, 1]);
    second.sheet.release();
    await run();
    expect(third.host.childElementCount).toBe(1);
    expect(drawn).toEqual([1]);
  });

  it("draws only pages that have a sheet", async () => {
    const { see, drawn, run } = setUp(500, { sheets: [1, 2, 400, 401] });
    see(1, "onScreen");
    await run();
    expect(drawn).toEqual([1, 2, 400, 401]);
  });

  it("goes on to the other pages when a canvas has no context", async () => {
    const context = { drawImage: () => {} } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementationOnce(() => null).mockImplementation(() => context);
    const { see, held, run } = setUp(3);
    see(1, "onScreen");
    await run();
    expect(held()).toEqual([2, 3]);
  });
});
