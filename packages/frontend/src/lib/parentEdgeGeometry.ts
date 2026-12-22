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
/** Where a parent line turns, as drawn: its trunk's x, and the detour when the trunk's straight run is blocked or the parent has a comb. */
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
 * The middle of every gap from `left` to `right` that no card in `cards` reaches into, left to
 * right. Cards placed by hand overlap sideways in any way, so a gap is not simply the space
 * before a card's left edge. Cards that only touch leave a gap of no width: a line along
 * their edges crosses neither.
 */
function gapMiddles(left: number, right: number, cards: readonly CardRect[]): number[] {
  const middles: number[] = [];
  let edge = left;
  for (const r of [...cards].sort((a, b) => a.x - b.x)) {
    if (r.x >= right) break;
    if (r.x >= edge) middles.push((edge + r.x) / 2);
    edge = Math.max(edge, r.x + r.width);
  }
  if (edge < right) middles.push((edge + right) / 2);
  return middles;
}

/**
 * A parent with many sub-notes in several columns (a wrapped block, lib/boardLayered): every
 * column but the first hangs from one row above all the sub-notes, so no line runs along a
 * row between cards across other columns. Null for the first column, a child alone in its
 * column and parents with few sub-notes, which keep the plain trunk or a detour.
 */
function combChannel(from: Point, to: Point, trunkPast: (y: number) => number, others: readonly CardRect[], siblings: readonly CardRect[]): LineChannel | null {
  const kids = siblings.filter((r) => hasTrunk(from.x, r.x));
  if (kids.length < COMB_MIN_CHILDREN) return null;
  const first = Math.min(...kids.map((r) => r.x));
  if (to.x - first < 1 || kids.filter((r) => Math.abs(r.x - to.x) < 1).length < 2) return null;
  const top = Math.min(from.y, ...kids.map((r) => r.y));
  const bottom = Math.max(from.y, ...kids.map((r) => r.y + r.height));
  const xa = gapMiddle(first, from.x, inRows(others, { top, bottom }));
  const inRun = others.filter((r) => r.x < to.x && r.x + r.width > from.x);
  for (const y of [top - PASS_CLEARANCE, bottom + PASS_CLEARANCE]) {
    const xb = trunkPast(y);
    if (!crosses([from, { x: xa, y: from.y }, { x: xa, y }, { x: xb, y }, { x: xb, y: to.y }, to], inRun)) return { xa, y, xb };
  }
  return null;
}

/**
 * One try of `parentLinePlan`: the line into `end`, its upright runs moved `spread` from the
 * middle of their gaps. `clear` is false when no way past the cards was found.
 */
function routeLine(from: Point, end: Point, others: readonly CardRect[], siblings: readonly CardRect[], spread: number): LinePlan & { clear: boolean } {
  // The trunk is shared by the parent's sub-notes, so the rows it must clear are all of theirs.
  const kids = siblings.filter((r) => hasTrunk(from.x, r.x));
  const span = {
    top: Math.min(from.y, end.y, ...kids.map((r) => r.y)),
    bottom: Math.max(from.y, end.y, ...kids.map((r) => r.y + r.height)),
  };
  // A line with its own entry point has its own trunk, moved as far as the point, so the lines stay apart,
  // but never out of the gap: `middle` is equally far from both sides of the gap before `columnLeft`, so a
  // move larger than that distance would put the trunk inside the card next to the gap.
  const spreadIn = (middle: number, columnLeft: number) => middle + Math.sign(spread) * Math.min(Math.abs(spread), Math.max(0, columnLeft - middle - 1));
  // A detour's trunk also runs through the row `y` it crosses on, which may lie outside `span`.
  const trunkPast = (y: number) => spreadIn(gapMiddle(end.x, from.x, inRows(others, { top: Math.min(span.top, y), bottom: Math.max(span.bottom, y) })), end.x);
  const trunk = trunkPast(end.y);
  if (!hasTrunk(from.x, end.x)) return { trunk, channel: null, clear: true };
  const comb = combChannel(from, end, trunkPast, others, siblings);
  if (comb) return { trunk, channel: comb, clear: true };
  const inRun = others.filter((r) => r.x < end.x && r.x + r.width > from.x);
  // Keep hand-dragged first-column siblings on the parent's leftmost trunk whenever no card sits
  // completely to this child's left (still in the first column, not behind another column) and the
  // arm from the shared trunk clears every other card.
  if (kids.length > 1 && !inRun.some((r) => r.x + r.width <= end.x)) {
    const firstLeft = Math.min(...kids.map((r) => r.x));
    const sharedTrunk = spreadIn(gapMiddle(firstLeft, from.x, inRows(others, span)), firstLeft);
    if (!crosses([from, { x: sharedTrunk, y: from.y }, { x: sharedTrunk, y: end.y }, end], inRun)) {
      return { trunk: sharedTrunk, channel: null, clear: true };
    }
  }
  if (!crosses([from, { x: trunk, y: from.y }, { x: trunk, y: end.y }, end], inRun)) return { trunk, channel: null, clear: true };
  const rows = new Set([from.y, end.y]);
  for (const r of inRun) { rows.add(r.y - PASS_CLEARANCE); rows.add(r.y + r.height + PASS_CLEARANCE); }
  const cost = (y: number) => Math.abs(from.y - y) + Math.abs(y - end.y);
  const ordered = [...rows].sort((a, b) => cost(a) - cost(b) || a - b);
  // The first run is level with the parent, so it goes no further than the first card in that row.
  const reach = Math.min(...inRows(inRun, { top: from.y, bottom: from.y }).map((r) => r.x));
  for (const y of ordered) {
    // The child's trunk is in the middle of the gap over the rows it passes, or where it is
    // without this detour: with ragged columns, a card met in one of the two is missed by the other.
    const xb = [trunkPast(y), trunk].find((x) => !crosses([{ x, y }, { x, y: end.y }, end], inRun));
    if (xb === undefined) continue;
    // The first trunk runs in the leftmost gap that works: the one before any column up to the
    // child's trunk. It is not always the one next to the parent: a wider card further right,
    // above a wrapped block, leaves only the gap just before that block's column.
    const passed = inRows(inRun, { top: Math.min(from.y, y), bottom: Math.max(from.y, y) });
    // The arm along `y` comes no nearer the parent than the last card in that row.
    const floor = Math.max(from.x, ...inRows(inRun, { top: y, bottom: y }).filter((r) => r.x < xb).map((r) => r.x + r.width));
    for (const xa of [...gapMiddles(from.x, xb, passed), xb]) {
      if (xa < floor || xa > reach) continue;
      if (!crosses([from, { x: xa, y: from.y }, { x: xa, y }, { x: xb, y }], inRun)) return { trunk, channel: { xa, y, xb }, clear: true };
    }
  }
  return { trunk, channel: null, clear: false };
}

/**
 * How a parent line is drawn past the other cards, from the parent's right edge at `from` to the
 * child's left edge: at `to`, or beside it when several lines enter there (`entry`, this line's slot).
 * Each upright run is in the middle of a gap between cards, measured over the rows that run passes.
 * `channel` is null when the plain trunk shape crosses no card (or when no detour helps).
 * Otherwise the line leaves the parent, turns down a trunk in a gap before a card in its way,
 * crosses at the free row nearest to its two ends, and comes down the child's trunk — the way past
 * a column the link skips (lib/boardLayered). A parent with many sub-notes in several columns
 * (`siblings`: all its sub-notes' cards) gets a comb instead: see `combChannel`.
 *
 * A detour always exists on a tidied board, because lib/boardLayered leaves a gap left of every
 * column and, above every group of linked cards and every wrapped block, a free row more than
 * PASS_CLEARANCE high.
 */
export function parentLinePlan(from: Point, to: Point, others: readonly CardRect[], siblings: readonly CardRect[] = [], entry?: EdgeSlot): LinePlan {
  const spread = entry ? slotOffset(entry.index, entry.count) : 0;
  const end = { x: to.x, y: to.y + spread };
  // A line with its own entry point has its own upright runs, moved as far as the point, so
  // that lines into one card stay apart. Between cards placed by hand a column is ragged and
  // the moved run may hit a card the middle of the gap misses: passing cards comes first.
  let route = routeLine(from, end, others, siblings, spread);
  if (!route.clear && spread) {
    const middle = routeLine(from, end, others, siblings, 0);
    if (middle.clear) route = middle;
  }
  return { trunk: route.trunk, channel: route.channel };
}
