// How a parent line (a note to its sub-note) is drawn on the board — one shape
// for the tidied tree, the sub-note tree view and loosely placed cards.
//
// When the child sits to the right of its parent, the line leaves the parent's
// right edge, runs to a trunk in the gap just before the child's column, follows
// the trunk up or down and enters the child's left edge. Siblings of one parent
// share that trunk. In a tree layout (lib/treeLayout) the gap is empty of cards,
// so the line crosses none. When a card stands in the trunk's way (a wrapped block's
// inner column, a link that skips a column) the layout passes a channel
// (lib/parentEdgeGeometry parentLineChannel) and the line detours along a free row.
// Several lines entering one card's left edge (a note under two parents) meet it
// at spread points, each with its own trunk. Otherwise the line is a plain
// right-angled polyline between the sides chosen by the cards' relative position.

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

/** SVG path of a parent line. `source` and `target` spread several lines on one side;
 *  `channel` is the detour past cards in the trunk's way. */
export function parentEdgePath(ends: EdgeEnds, slots: { source?: EdgeSlot; target?: EdgeSlot; channel?: LineChannel } = {}): string {
  const s = shifted(ends.sourceX, ends.sourceY, ends.sourcePosition, slots.source);
  const t = shifted(ends.targetX, ends.targetY, ends.targetPosition, slots.target);
  if (ends.sourcePosition === "right" && ends.targetPosition === "left" && hasTrunk(s.x, t.x)) {
    const { channel } = slots;
    if (channel) return `M ${s.x} ${s.y} H ${channel.xa} V ${channel.y} H ${channel.xb} V ${t.y} H ${t.x}`;
    // A spread entry point gets its own trunk, moved as far as its point, so the lines stay apart.
    const spread = slots.target ? slotOffset(slots.target.index, slots.target.count) : 0;
    return `M ${s.x} ${s.y} H ${trunkX(s.x, t.x) + spread} V ${t.y} H ${t.x}`;
  }
  const [path] = getSmoothStepPath({
    sourceX: s.x, sourceY: s.y, sourcePosition: ends.sourcePosition as never,
    targetX: t.x, targetY: t.y, targetPosition: ends.targetPosition as never,
    borderRadius: 0,
  });
  // With no radius the corners still come as zero-length curves; keep plain line segments.
  return path.replace(/Q\s*[-\d.e]+,[-\d.e]+\s+/g, "L ");
}
