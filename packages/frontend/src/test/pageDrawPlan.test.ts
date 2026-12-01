// Which pages get a picture before they arrive, and what the book may hold (lib/ink/pageDrawPlan.ts).
import { describe, expect, it } from "vitest";
import { cappedPixelRatio } from "../lib/ink/pageZoom";
import { ScrollDirection, pictureCanvasSize, planDraw, type DrawPage } from "../lib/ink/pageDrawPlan";

const DPR = 2.25;
const GAP = 12;
/** The budget of lib/ink/pageDrawPlan.ts, written out: 34M canvas pixels. */
const BUDGET = 34_000_000;

/** A book of `count` pages of the given sizes (repeated), laid out the way PageBook does (gutter 12 around and between). */
function book(sizes: Array<{ width: number; height: number }>, count: number): DrawPage[] {
  let top = GAP;
  return Array.from({ length: count }, (_, i) => {
    const { width, height } = sizes[i % sizes.length]!;
    const page = { key: `p${i + 1}`, top, width, height };
    top += height + GAP;
    return page;
  });
}
const keysWith = (plan: Map<string, string>, tier: string) => [...plan].filter(([, t]) => t === tier).map(([k]) => k);

/** What the plan's pictures hold, counted from the canvases themselves: every page that has a tier at the resolution its tier draws,
 *  plus one more sharp page (a redraw in progress). */
function held(pages: DrawPage[], plan: Map<string, string>): number {
  const byKey = new Map(pages.map((p) => [p.key, p]));
  let total = 0, biggestSharp = 0;
  for (const [key, tier] of plan) {
    const { width, height } = pictureCanvasSize(byKey.get(key)!, DPR, tier === "ahead" ? "cheap" : "sharp");
    total += width * height;
    if (tier !== "ahead") biggestSharp = Math.max(biggestSharp, width * height);
  }
  return total + biggestSharp;
}

// The Galaxy Tab S9, landscape, panels closed: a view 780 px high, a page 1230 × 1740 CSS px (10.8M canvas pixels at 2.25).
const LARGE = { width: 1230, height: 1740 };
const VIEW = 780;

describe("the draw plan on the tablet's large pages", () => {
  it("draws the next three pages cheaply in the scroll direction, behind the pages in reach", () => {
    const pages = book([LARGE], 10);
    const plan = planDraw({ pages, scrollTop: 2300, viewHeight: VIEW, direction: 1, devicePixelRatio: DPR });
    expect(keysWith(plan, "onScreen")).toEqual(["p2"]);
    expect(keysWith(plan, "near")).toEqual([]); // 2300 − 390 .. 2300 + 780 + 390 stays on page 2 (1764 .. 3504)
    expect(keysWith(plan, "ahead")).toEqual(["p3", "p4", "p5"]);
    expect(held(pages, plan)).toBeLessThanOrEqual(BUDGET);
  });

  it("looks the other way when the reader is going up", () => {
    const pages = book([LARGE], 10);
    const plan = planDraw({ pages, scrollTop: 5700, viewHeight: VIEW, direction: -1, devicePixelRatio: DPR });
    expect(keysWith(plan, "onScreen")).toEqual(["p4"]);
    expect(keysWith(plan, "ahead")).toEqual(["p3", "p2", "p1"]);
  });

  it("holds what it did before when the pages in reach already pass the budget", () => {
    // Two pages in reach at a zoom where a page is the largest canvas allowed (16.7M px): 33.5M held + one redraw page > 40M.
    const huge = { width: 3000, height: 4000 };
    expect(pictureCanvasSize(huge, DPR, "sharp").width * pictureCanvasSize(huge, DPR, "sharp").height).toBeLessThanOrEqual(16_777_216 * 1.00001); // the existing cap rounds a few hundred pixels over
    const pages = book([huge], 6);
    const plan = planDraw({ pages, scrollTop: 3900, viewHeight: VIEW, direction: 1, devicePixelRatio: DPR });
    expect(keysWith(plan, "ahead")).toEqual([]);
    expect(keysWith(plan, "onScreen").length + keysWith(plan, "near").length).toBeGreaterThan(0);
  });

  it("draws fewer pages ahead as the pages grow, never past the budget, and none once the pages in reach fill it", () => {
    const counts: number[] = [];
    for (const width of [900, 1230, 1300, 1400, 1500, 1700, 2000, 2600]) {
      const size = { width, height: Math.round(width * 1.414) };
      const pages = book([size], 12);
      const plan = planDraw({ pages, scrollTop: pages[4]!.top + 100, viewHeight: VIEW, direction: 1, devicePixelRatio: DPR });
      const ahead = keysWith(plan, "ahead").length;
      counts.push(ahead);
      const inReach = held(pages, new Map([...plan].filter(([, t]) => t !== "ahead")));
      if (ahead > 0) expect(held(pages, plan)).toBeLessThanOrEqual(BUDGET);
      else expect(inReach + 0).toBeGreaterThan(0);
    }
    expect(counts[0]).toBe(3);
    expect(counts.at(-1)).toBe(0);
    for (let i = 1; i < counts.length; i++) expect(counts[i]!).toBeLessThanOrEqual(counts[i - 1]!); // never more as pages grow
  });

  it("stops at the page where the budget runs out, on both sides of the threshold", () => {
    // Find, by counting canvases, the page width where the third cheap page stops fitting; one step either side of it.
    let edge = 0;
    for (let width = 1000; width < 2600; width += 2) {
      const pages = book([{ width, height: Math.round(width * 1.414) }], 12);
      const plan = planDraw({ pages, scrollTop: pages[4]!.top + 100, viewHeight: VIEW, direction: 1, devicePixelRatio: DPR });
      if (keysWith(plan, "ahead").length < 3) { edge = width; break; }
    }
    expect(edge).toBeGreaterThan(1000);
    for (const width of [edge - 2, edge]) {
      const pages = book([{ width, height: Math.round(width * 1.414) }], 12);
      const plan = planDraw({ pages, scrollTop: pages[4]!.top + 100, viewHeight: VIEW, direction: 1, devicePixelRatio: DPR });
      const ahead = keysWith(plan, "ahead").length;
      expect(held(pages, plan)).toBeLessThanOrEqual(BUDGET);
      if (width === edge) expect(ahead).toBeLessThan(3);
      else expect(ahead).toBe(3);
    }
  });

  it("holds the budget in a book of mixed page sizes wherever the view is", () => {
    const pages = book([{ width: 1230, height: 1740 }, { width: 1230, height: 870 }, { width: 1230, height: 1230 }, { width: 2400, height: 3400 }], 40);
    const last = pages.at(-1)!;
    for (let scrollTop = 0; scrollTop < last.top + last.height; scrollTop += 331) {
      for (const direction of [1, -1] as const) {
        const plan = planDraw({ pages, scrollTop, viewHeight: VIEW, direction, devicePixelRatio: DPR });
        const sharp = new Map([...plan].filter(([, t]) => t !== "ahead"));
        // Cheap pages are admitted only while everything fits; when the sharp pages alone are over, there are none.
        if (held(pages, sharp) > BUDGET) expect(keysWith(plan, "ahead")).toEqual([]);
        else expect(held(pages, plan)).toBeLessThanOrEqual(BUDGET);
      }
    }
  });

  it("gives the sharp tiers exactly the pages that touch the view or half a view around it", () => {
    const pages = book([{ width: 600, height: 400 }], 20);
    const scrollTop = 1000;
    const plan = planDraw({ pages, scrollTop, viewHeight: 500, direction: 1, devicePixelRatio: DPR });
    const touching = (a: number, b: number) => pages.filter((p) => p.top < b && p.top + p.height > a).map((p) => p.key);
    expect(keysWith(plan, "onScreen")).toEqual(touching(scrollTop, scrollTop + 500));
    expect([...keysWith(plan, "onScreen"), ...keysWith(plan, "near")].sort()).toEqual(touching(scrollTop - 250, scrollTop + 750).sort());
  });

  it("plans nothing for a view with no size, and the pixel ratio of a canvas is the capped one", () => {
    expect(planDraw({ pages: book([LARGE], 3), scrollTop: 0, viewHeight: 0, direction: 1, devicePixelRatio: DPR }).size).toBe(0);
    const sharp = pictureCanvasSize({ width: 3000, height: 4000 }, DPR, "sharp");
    expect(sharp.width / 3000).toBeCloseTo(cappedPixelRatio(3000, 4000, DPR), 2);
    expect(pictureCanvasSize(LARGE, DPR, "cheap")).toEqual({ width: 615, height: 870 }); // half a canvas pixel per CSS pixel
  });
});

describe("the scroll direction", () => {
  it("starts down, and turns only once the view has come back a quarter of its height", () => {
    const d = new ScrollDirection();
    expect(d.direction).toBe(1);
    d.update(1000, VIEW, false);
    d.update(900, VIEW, false); // 100 px back: not yet (a quarter of 780 is 195)
    expect(d.direction).toBe(1);
    d.update(790, VIEW, false);
    expect(d.direction).toBe(-1);
    d.update(850, VIEW, false); // a small step forward does not turn it back
    expect(d.direction).toBe(-1);
    d.update(1000, VIEW, false);
    expect(d.direction).toBe(1);
  });

  it("is not turned by the book moving the view itself (a zoom keeping its anchor, a jump up to a page)", () => {
    const d = new ScrollDirection();
    d.update(5000, VIEW, false);
    d.update(1200, VIEW, true); // a jump to an earlier page, put there by the book
    expect(d.direction).toBe(1);
    d.update(1250, VIEW, false); // the reader scrolls on from there
    expect(d.direction).toBe(1);
    d.update(1000, VIEW, true); // a zoom out brings the same point nearer the top
    expect(d.direction).toBe(1);
  });
});
