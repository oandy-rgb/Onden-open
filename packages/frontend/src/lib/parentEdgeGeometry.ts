// The numbers a parent line is drawn from (lib/parentEdgePath): when a child gets a trunk
// and how lines meeting one side of a card spread. Kept free of the flow library so the
// layout code that decides sides can use it without loading the board's drawing code.

/** Least horizontal run for the trunk shape; closer cards use the plain polyline. */
const TRUNK_MIN_RUN = 24;
/** Space between two lines that meet the same side of a card. */
const SLOT_STEP = 14;
const SLOT_SPAN = 56;

/** Whether a child whose left edge is at `childLeft` is drawn with a trunk from a parent ending at `parentRight`. */
export const hasTrunk = (parentRight: number, childLeft: number): boolean => childLeft - parentRight >= TRUNK_MIN_RUN;

/** Where along its side the `index`-th of `count` lines meets a card, relative to the side's middle. */
export function slotOffset(index: number, count: number): number {
  if (count <= 1) return 0;
  const step = Math.min(SLOT_STEP, SLOT_SPAN / (count - 1));
  return (index - (count - 1) / 2) * step;
}

export type EdgeSlot = { index: number; count: number };


/** Distance from the trunk to the child's left edge (half the tidied layout's column gap). */
const TRUNK_FROM_CHILD = 40;
/** How far a line passing a card keeps from its top or bottom edge. */
const PASS_CLEARANCE = 16;

/** The trunk's x for a line from a parent ending at `parentRight` to a child starting at `childLeft`. */
export const trunkX = (parentRight: number, childLeft: number): number => childLeft - Math.min(TRUNK_FROM_CHILD, (childLeft - parentRight) / 2);

type Point = { x: number; y: number };
export type CardRect = { x: number; y: number; width: number; height: number };
/** A line that cannot run straight along the trunk: out of the parent to `xa`, along row `y`, down the trunk at `xb`. */
export type LineChannel = { xa: number; y: number; xb: number };

const crosses = (pts: readonly Point[], cards: readonly CardRect[]) => pts.slice(1).some((b, i) => {
  const a = pts[i]!;
  const x0 = Math.min(a.x, b.x); const x1 = Math.max(a.x, b.x); const y0 = Math.min(a.y, b.y); const y1 = Math.max(a.y, b.y);
  return cards.some((r) => (x1 > r.x && x0 < r.x + r.width && (y1 > r.y && y0 < r.y + r.height)) && (x1 > x0 || y1 > y0));
});

/**
 * How a parent line (parent's right edge at `from`, child's left edge at `to`) passes
 * the other cards: null when the plain trunk shape crosses none of them (or when no
 * detour helps). Otherwise the line leaves the parent, turns down a trunk just before
 * the first card in its way, crosses at the free row nearest to its two ends, and
 * comes down the child's trunk — the way into the inner columns of a wrapped block
 * or past a column it skips (lib/boardLayered).
 */
export function parentLineChannel(from: Point, to: Point, others: readonly CardRect[]): LineChannel | null {
  if (!hasTrunk(from.x, to.x)) return null;
  const inRun = others.filter((r) => r.x < to.x && r.x + r.width > from.x);
  const xb = trunkX(from.x, to.x);
  if (!crosses([from, { x: xb, y: from.y }, { x: xb, y: to.y }, to], inRun)) return null;
  const byX = [...inRun].sort((a, b) => a.x - b.x);
  const rows = new Set([from.y, to.y]);
  for (const r of inRun) { rows.add(r.y - PASS_CLEARANCE); rows.add(r.y + r.height + PASS_CLEARANCE); }
  const cost = (y: number) => Math.abs(from.y - y) + Math.abs(y - to.y);
  const ordered = [...rows].sort((a, b) => cost(a) - cost(b) || a - b);
  for (const y of ordered) {
    // The first trunk runs in the first free gap: past the cards beside the parent that
    // reach beyond its right edge between its row and `y`, before the next card to the right.
    const low = Math.min(from.y, y); const high = Math.max(from.y, y);
    let edge = from.x;
    for (const r of byX) if (r.x < edge && r.y < high && r.y + r.height > low) edge = Math.max(edge, r.x + r.width);
    if (edge >= xb) continue;
    const firstLeft = Math.min(...byX.filter((r) => r.x >= edge).map((r) => r.x), xb);
    const xa = firstLeft >= xb ? xb : trunkX(edge, firstLeft);
    const pts = [from, { x: xa, y: from.y }, { x: xa, y }, { x: xb, y }, { x: xb, y: to.y }, to];
    if (!crosses(pts, inRun)) return { xa, y, xb };
  }
  return null;
}
