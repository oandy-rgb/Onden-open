// Framing the graph: the zoom and centre that put every point (and the name
// under it) inside the pane. react-force-graph's own zoomToFit measures point
// centres only, so a large disc, a tag diamond or a name at the edge can be cut.

type FitPoint = { x: number; y: number; r: number };
type Viewport = { width: number; height: number };
type FitView = { zoom: number; centerX: number; centerY: number };

/** Screen px kept free around the points: names run sideways and sit below a point, and the pane's buttons sit in the corners. */
const FIT_MARGIN = { x: 64, top: 36, bottom: 44 } as const;
const FIT_MIN_ZOOM = 0.05;
export const FIT_MAX_ZOOM = 2.5;
/** A tag is a diamond 1.3 times its radius wide; every point also gets a hair of outline. */
const OUTLINE = 1.3;

/** The zoom and graph-space centre showing every point inside the margins, or null when there is nothing to frame. */
export function fitView(points: readonly FitPoint[], viewport: Viewport): FitView | null {
  if (!points.length || viewport.width <= 0 || viewport.height <= 0) return null;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const p of points) {
    const reach = p.r * OUTLINE + 1;
    left = Math.min(left, p.x - reach); right = Math.max(right, p.x + reach);
    top = Math.min(top, p.y - reach); bottom = Math.max(bottom, p.y + reach);
  }
  const room = {
    width: Math.max(1, viewport.width - 2 * FIT_MARGIN.x),
    height: Math.max(1, viewport.height - FIT_MARGIN.top - FIT_MARGIN.bottom),
  };
  const zoom = Math.min(FIT_MAX_ZOOM, Math.max(FIT_MIN_ZOOM, Math.min(room.width / (right - left), room.height / (bottom - top))));
  // The free area is not centred in the pane (the name strip is below), so the graph-space point
  // the pane centres on is offset from the points' own centre by the difference.
  const offsetY = (FIT_MARGIN.top - FIT_MARGIN.bottom) / 2;
  return { zoom, centerX: (left + right) / 2, centerY: (top + bottom) / 2 - offsetY / zoom };
}
