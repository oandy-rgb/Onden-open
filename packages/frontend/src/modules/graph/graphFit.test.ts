import { PROPS_SEED } from "../../test/helpers/propsConfig";
import { describe, expect, it } from "vitest";
import { fitView, FIT_MAX_ZOOM } from "./graphFit";

type FitPoint = { x: number; y: number; r: number };
type Viewport = { width: number; height: number };
/** Where a graph-space point lands on screen (px from the pane's top left). */
const toScreen = (view: { zoom: number; centerX: number; centerY: number }, viewport: Viewport, x: number, y: number) =>
  ({ x: (x - view.centerX) * view.zoom + viewport.width / 2, y: (y - view.centerY) * view.zoom + viewport.height / 2 });

const seed = PROPS_SEED;
const rng = (() => { let s = seed || 1; return () => (s = (s * 48271) % 2147483647) / 2147483647; })();
const randomPoints = (n: number, spread: number): FitPoint[] =>
  Array.from({ length: n }, () => ({ x: (rng() - 0.5) * spread, y: (rng() - 0.5) * spread * rng(), r: 4 + rng() * 9 }));

/** Every point's disc box, on screen, lies inside the pane. */
function allInside(points: FitPoint[], viewport: Viewport) {
  const view = fitView(points, viewport)!;
  return points.every((p) => {
    const a = toScreen(view, viewport, p.x - p.r, p.y - p.r);
    const b = toScreen(view, viewport, p.x + p.r, p.y + p.r);
    return a.x >= 0 && a.y >= 0 && b.x <= viewport.width && b.y <= viewport.height;
  });
}

describe(`fitView (seed ${seed})`, () => {
  it("keeps every point inside the pane for random graphs at desktop and phone sizes", () => {
    for (const viewport of [{ width: 1204, height: 714 }, { width: 390, height: 640 }, { width: 800, height: 300 }]) {
      for (let run = 0; run < 25; run++) {
        const points = randomPoints(1 + Math.floor(rng() * 80), 50 + rng() * 3000);
        expect(allInside(points, viewport), `${points.length} points at ${viewport.width}x${viewport.height}`).toBe(true);
      }
    }
  });
  it("control: the library-style centre-only fit would cut a big point at the edge", () => {
    const viewport = { width: 400, height: 300 };
    const points: FitPoint[] = [{ x: -100, y: 0, r: 13 }, { x: 100, y: 0, r: 13 }];
    const view = fitView(points, viewport)!;
    const centresOnly = { ...view, zoom: Math.min((viewport.width - 0) / 200, FIT_MAX_ZOOM) };
    const edge = toScreen(centresOnly, viewport, 100 + 13, 0);
    expect(edge.x).toBeGreaterThan(viewport.width);
    expect(allInside(points, viewport)).toBe(true);
  });
  it("frames a single point at the maximum zoom and nothing as null", () => {
    expect(fitView([{ x: 5, y: 5, r: 6 }], { width: 600, height: 400 })!.zoom).toBe(FIT_MAX_ZOOM);
    expect(fitView([], { width: 600, height: 400 })).toBeNull();
    expect(fitView([{ x: 0, y: 0, r: 4 }], { width: 0, height: 0 })).toBeNull();
  });
});
