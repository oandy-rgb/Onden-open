// Which pages get a sharp picture, and how large it is (lib/ink/pageDrawPlan.ts).
import { describe, expect, it } from "vitest";
import { cappedPixelRatio } from "../lib/ink/pageZoom";
import { pictureCanvasSize, planDraw, type DrawPage } from "../lib/ink/pageDrawPlan";

const DPR = 2.25;
const GAP = 12;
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

// The Galaxy Tab S9, landscape, panels closed: a view 780 px high, a page 1230 × 1740 CSS px (10.8M canvas pixels at 2.25).
const LARGE = { width: 1230, height: 1740 };

describe("the draw plan", () => {
  it("gives the sharp tiers exactly the pages that touch the view or half a view around it", () => {
    const pages = book([{ width: 600, height: 400 }], 20);
    const scrollTop = 1000;
    const plan = planDraw({ pages, scrollTop, viewHeight: 500 });
    const touching = (a: number, b: number) => pages.filter((p) => p.top < b && p.top + p.height > a).map((p) => p.key);
    expect(keysWith(plan, "onScreen")).toEqual(touching(scrollTop, scrollTop + 500));
    expect([...plan.keys()].sort()).toEqual(touching(scrollTop - 250, scrollTop + 750).sort());
  });

  it("plans nothing for a view with no size, and the pixel ratio of a canvas is the capped one", () => {
    expect(planDraw({ pages: book([LARGE], 3), scrollTop: 0, viewHeight: 0 }).size).toBe(0);
    const sharp = pictureCanvasSize({ width: 3000, height: 4000 }, DPR);
    expect(sharp.width / 3000).toBeCloseTo(cappedPixelRatio(3000, 4000, DPR), 2);
    expect(sharp.width * sharp.height).toBeLessThanOrEqual(16_777_216 * 1.00001);
  });
});
