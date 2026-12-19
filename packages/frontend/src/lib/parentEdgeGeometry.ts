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


/** Where a trunk sits when no card says otherwise: half the tidied layout's column gap before the child. */
const TRUNK_FROM_CHILD = 40;
/** How far a line passing a card keeps from its top or bottom edge. */
const PASS_CLEARANCE = 16;
/** A parent with at least this many sub-notes, spread over more than one column, is drawn as a comb. */
const COMB_MIN_CHILDREN = 6;

/** The trunk's x for a line from a parent ending at `parentRight` to a child starting at `childLeft`, with no other card known. */
export const trunkX = (parentRight: number, childLeft: number): number => childLeft - Math.min(TRUNK_FROM_CHILD, (childLeft - parentRight) / 2);

type Point = { x: number; y: number };
export type CardRect = { x: number; y: number; width: number; height: number };
/**
 * A line that cannot run straight along the trunk: out of the parent to `xa`, along row `y`, down the trunk at `xb`.
 * For a comb (`parentLinePlan`) `xa` is the parent's main trunk, `y` the row the columns' spines hang from, `xb` the column's spine.
 */
export type LineChannel = { xa: number; y: number; xb: number };
/** Where a parent line turns: its trunk's x, and the detour when the trunk's straight run is blocked or the parent has a comb. */
type LinePlan = { trunk: number; channel: LineChannel | null };

const crosses = (pts: readonly Point[], cards: readonly CardRect[]) => pts.slice(1).some((b, i) => {
  const a = pts[i]!;
  const x0 = Math.min(a.x, b.x); const x1 = Math.max(a.x, b.x); const y0 = Math.min(a.y, b.y); const y1 = Math.max(a.y, b.y);
  return cards.some((r) => (x1 > r.x && x0 < r.x + r.width && (y1 > r.y && y0 < r.y + r.height)) && (x1 > x0 || y1 > y0));
});

/** The cards whose rows reach into `span` (top and bottom y): the ones that decide where a line over those rows may run. */
const inRows = (cards: readonly CardRect[], span: { top: number; bottom: number }) => cards.filter((r) => r.y < span.bottom && r.y + r.height > span.top);

/**
 * The middle of the gap just left of a column that starts at `columnLeft`: between the
 * right edge of the nearest cards on its left (never left of `floor`, the parent's right
 * edge) and the column. A trunk there is equally far from both columns, whatever the
 * widths of the cards in them. Only `cards` in the rows the trunk spans should be passed:
 * a wide card of another group far below does not move it.
 */
function gapMiddle(columnLeft: number, floor: number, cards: readonly CardRect[]): number {
  let edge = floor;
  for (const r of cards) if (r.x + r.width <= columnLeft) edge = Math.max(edge, r.x + r.width);
  return (edge + columnLeft) / 2;
}

/**
 * A parent with many sub-notes in several columns (a wrapped block, lib/boardLayered): every
 * column but the first hangs from one row above all the sub-notes, so no line runs along a
 * row between cards across other columns. Null for the first column, a child alone in its
 * column and parents with few sub-notes, which keep the plain trunk or a detour.
 */
function combChannel(from: Point, to: Point, trunk: number, others: readonly CardRect[], siblings: readonly CardRect[]): LineChannel | null {
  const kids = siblings.filter((r) => hasTrunk(from.x, r.x));
  if (kids.length < COMB_MIN_CHILDREN) return null;
  const first = Math.min(...kids.map((r) => r.x));
  if (to.x - first < 1 || kids.filter((r) => Math.abs(r.x - to.x) < 1).length < 2) return null;
  const top = Math.min(from.y, ...kids.map((r) => r.y));
  const bottom = Math.max(from.y, ...kids.map((r) => r.y + r.height));
  const xa = gapMiddle(first, from.x, inRows(others, { top, bottom }));
  const inRun = others.filter((r) => r.x < to.x && r.x + r.width > from.x);
  for (const y of [top - PASS_CLEARANCE, bottom + PASS_CLEARANCE]) {
    if (!crosses([from, { x: xa, y: from.y }, { x: xa, y }, { x: trunk, y }, { x: trunk, y: to.y }, to], inRun)) return { xa, y, xb: trunk };
  }
  return null;
}

/**
 * How a parent line (parent's right edge at `from`, child's left edge at `to`) is drawn past
 * the other cards. The trunk is always the middle of the gap before the child's column.
 * `channel` is null when the plain trunk shape crosses none of them (or when no detour
 * helps). Otherwise the line leaves the parent, turns down a trunk just before the first
 * card in its way, crosses at the free row nearest to its two ends, and comes down the
 * child's trunk — the way past a column the link skips (lib/boardLayered). A parent with
 * many sub-notes in several columns (`siblings`: all its sub-notes' cards) gets a comb
 * instead: see `combChannel`.
 */
export function parentLinePlan(from: Point, to: Point, others: readonly CardRect[], siblings: readonly CardRect[] = []): LinePlan {
  // The trunk is shared by the parent's sub-notes, so the rows it must clear are all of theirs.
  const kids = siblings.filter((r) => hasTrunk(from.x, r.x));
  const span = {
    top: Math.min(from.y, to.y, ...kids.map((r) => r.y)),
    bottom: Math.max(from.y, to.y, ...kids.map((r) => r.y + r.height)),
  };
  const trunk = gapMiddle(to.x, from.x, inRows(others, span));
  if (!hasTrunk(from.x, to.x)) return { trunk, channel: null };
  const comb = combChannel(from, to, trunk, others, siblings);
  if (comb) return { trunk, channel: comb };
  const inRun = others.filter((r) => r.x < to.x && r.x + r.width > from.x);
  // Keep hand-dragged first-column siblings on the parent's leftmost trunk whenever no card sits
  // completely to this child's left (still in the first column, not behind another column) and the
  // arm from the shared trunk clears every other card.
  if (kids.length > 1 && !inRun.some((r) => r.x + r.width <= to.x)) {
    const firstLeft = Math.min(...kids.map((r) => r.x));
    const sharedTrunk = gapMiddle(firstLeft, from.x, inRows(others, span));
    if (!crosses([from, { x: sharedTrunk, y: from.y }, { x: sharedTrunk, y: to.y }, to], inRun)) {
      return { trunk: sharedTrunk, channel: null };
    }
  }
  if (!crosses([from, { x: trunk, y: from.y }, { x: trunk, y: to.y }, to], inRun)) return { trunk, channel: null };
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
    if (edge >= trunk) continue;
    const firstLeft = Math.min(...byX.filter((r) => r.x >= edge).map((r) => r.x), trunk);
    const xa = firstLeft >= trunk ? trunk : gapMiddle(firstLeft, edge, inRows(byX, { top: low, bottom: high }));
    const pts = [from, { x: xa, y: from.y }, { x: xa, y }, { x: trunk, y }, { x: trunk, y: to.y }, to];
    if (!crosses(pts, inRun)) return { trunk, channel: { xa, y, xb: trunk } };
  }
  return { trunk, channel: null };
}
