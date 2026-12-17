// How a parent line (a note to its sub-note) is drawn on the board — one shape
// for the tidied tree, the sub-note tree view and loosely placed cards.
//
// When the child sits to the right of its parent, the line leaves the parent's
// right edge, runs to a trunk in the middle of the gap before the child's column,
// follows the trunk up or down and enters the child's left edge: the last run is
// level with the entry point, so no step is made at the card's door. Siblings of
// one parent share that trunk. In a tree layout (lib/treeLayout) the gap is empty
// of cards, so the line crosses none. When a card stands in the trunk's way (a link
// that skips a column) the layout passes a channel (lib/parentEdgeGeometry
// parentLinePlan) and the line detours along a free row; a parent whose sub-notes
// wrap into columns is drawn as a comb: one spine per column, fed from a row above
// them. Several lines entering one card's left edge (a note under two parents) meet it
// at spread points, each with its own trunk. Otherwise the line is a plain
// right-angled polyline between the sides chosen by the cards' relative position.
// Corners are rounded a little (CORNER_RADIUS) to sit with the curved links.

import { getSmoothStepPath } from "@xyflow/react";
import { hasTrunk, slotOffset, trunkX, type EdgeSlot, type LineChannel } from "./parentEdgeGeometry";

export type EdgeSide = "left" | "right" | "top" | "bottom";

type EdgeEnds = {
  sourceX: number;
  sourceY: number;
  sourcePosition: EdgeSide;
  targetX: number;
  targetY: number;
  targetPosition: EdgeSide;
};

const shifted = (x: number, y: number, side: EdgeSide, slot?: EdgeSlot) => {
  const by = slot ? slotOffset(slot.index, slot.count) : 0;
  return side === "left" || side === "right" ? { x, y: y + by } : { x: x + by, y };
};

/** Corner radius of a parent line, shrunk on runs too short for it. */
const CORNER_RADIUS = 5;

type Pt = { x: number; y: number };

/** The corner points of the right-angled line `ends` → entry, before the corners are rounded; null when the line is not a trunk shape. */
function trunkPolyline(ends: EdgeEnds, slots: { source?: EdgeSlot; target?: EdgeSlot; channel?: LineChannel; trunk?: number } = {}): Pt[] | null {
  const s = shifted(ends.sourceX, ends.sourceY, ends.sourcePosition, slots.source);
  const t = shifted(ends.targetX, ends.targetY, ends.targetPosition, slots.target);
  if (!(ends.sourcePosition === "right" && ends.targetPosition === "left" && hasTrunk(s.x, t.x))) return null;
  const { channel } = slots;
  if (channel) return [s, { x: channel.xa, y: s.y }, { x: channel.xa, y: channel.y }, { x: channel.xb, y: channel.y }, { x: channel.xb, y: t.y }, t];
  // A spread entry point gets its own trunk, moved as far as its point, so the lines stay apart.
  const spread = slots.target ? slotOffset(slots.target.index, slots.target.count) : 0;
  const x = (slots.trunk ?? trunkX(s.x, t.x)) + spread;
  return [s, { x, y: s.y }, { x, y: t.y }, t];
}

/** `pts` joined with each corner rounded by up to `radius`, never more than half of either run beside it. */
function roundedPath(pts: readonly Pt[], radius: number): string {
  const kept = pts.filter((p, i) => i === 0 || p.x !== pts[i - 1]!.x || p.y !== pts[i - 1]!.y);
  let d = `M ${kept[0]!.x} ${kept[0]!.y}`;
  for (let i = 1; i < kept.length; i++) {
    const a = kept[i - 1]!; const b = kept[i]!; const c = kept[i + 1];
    const into = Math.hypot(b.x - a.x, b.y - a.y);
    const out = c ? Math.hypot(c.x - b.x, c.y - b.y) : 0;
    const straight = !c || (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) === 0;
    if (straight) { d += ` L ${b.x} ${b.y}`; continue; }
    const r = Math.min(radius, into / 2, out / 2);
    const before = { x: b.x - ((b.x - a.x) / into) * r, y: b.y - ((b.y - a.y) / into) * r };
    const after = { x: b.x + ((c.x - b.x) / out) * r, y: b.y + ((c.y - b.y) / out) * r };
    d += ` L ${before.x} ${before.y} Q ${b.x} ${b.y} ${after.x} ${after.y}`;
  }
  return d;
}

/** SVG path of a parent line. `source` and `target` spread several lines on one side;
 *  `trunk` is the trunk's x (lib/parentEdgeGeometry parentLinePlan; the child's side when absent);
 *  `channel` is the detour past cards in the trunk's way. */
export function parentEdgePath(ends: EdgeEnds, slots: { source?: EdgeSlot; target?: EdgeSlot; channel?: LineChannel; trunk?: number } = {}): string {
  const trunked = trunkPolyline(ends, slots);
  if (trunked) return roundedPath(trunked, CORNER_RADIUS);
  const s = shifted(ends.sourceX, ends.sourceY, ends.sourcePosition, slots.source);
  const t = shifted(ends.targetX, ends.targetY, ends.targetPosition, slots.target);
  const [path] = getSmoothStepPath({
    sourceX: s.x, sourceY: s.y, sourcePosition: ends.sourcePosition as never,
    targetX: t.x, targetY: t.y, targetPosition: ends.targetPosition as never,
    borderRadius: CORNER_RADIUS,
  });
  return path;
}
