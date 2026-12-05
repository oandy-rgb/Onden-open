// Tree layout helper shared by Canvas's "Auto-arrange as tree" action.
//
// Computes (x, y) positions for a content-node parent_id subtree as a
// horizontal mindmap. Pure function — given the same inputs returns the
// same positions. The caller decides what to do with the positions; for
// the canvas action we overwrite canvas.data.nodes[].x/y. Adopted from
// the now-deleted MindmapView; lives here so it can be invoked from the
// canvas surface without resurrecting the standalone view.
//
// Convention follows Heptabase + Miro + Mindvas: layout is one-shot
// on user demand. After auto-arrange the user can drag freely and the
// result sticks; tapping the action again wipes manual positions and
// recomputes from scratch.

import type { ContentNode } from "@onden/contract";
import { compareChildren } from "./childOrder";

const NODE_W = 280;
const NODE_H = 200;
const COL_GAP = 80;
const ROW_GAP = 60;
/** Space between two separate trees stacked in one forest. */
const TREE_GAP = 100;

type Box = { width: number; height: number };
type Range = { top: number; bottom: number };

/** One laid-out subtree in its own frame: `top` is the card's top edge, each
 *  child's frame is moved down by its `shift`, `contour[d]` is the vertical
 *  extent of everything `d` levels below this card. */
type Subtree = { id: string; top: number; height: number; kids: Array<{ sub: Subtree; shift: number }>; contour: Range[] };

/**
 * Subtree contours (Reingold–Tilford for variable card sizes, as in
 * van der Ploeg 2014): a child goes as high as the previous siblings' outlines
 * allow, level by level, so a shallow subtree tucks in beside a deep neighbour
 * and no two cards overlap. A parent is centred on its first and last child.
 */
function buildSubtree(
  id: string,
  childIds: ReadonlyMap<string, readonly string[]>,
  collapsed: ReadonlySet<string>,
  heightOf: (id: string) => number,
  rowGap: number,
  seen: Set<string>,
): Subtree {
  seen.add(id);
  const height = heightOf(id);
  const kids = (collapsed.has(id) ? [] : (childIds.get(id) ?? [])).filter((child) => !seen.has(child));
  if (kids.length === 0) return { id, top: 0, height, kids: [], contour: [{ top: 0, bottom: height }] };
  const subs = kids.map((child) => buildSubtree(child, childIds, collapsed, heightOf, rowGap, seen));
  const outline: Range[] = [];
  const placed = subs.map((sub, i) => {
    let shift = 0;
    if (i > 0) {
      shift = -Infinity;
      for (let d = 0; d < Math.min(outline.length, sub.contour.length); d++) {
        shift = Math.max(shift, outline[d]!.bottom + rowGap - sub.contour[d]!.top);
      }
    }
    sub.contour.forEach((range, d) => {
      const moved = { top: range.top + shift, bottom: range.bottom + shift };
      const at = outline[d];
      outline[d] = at ? { top: Math.min(at.top, moved.top), bottom: Math.max(at.bottom, moved.bottom) } : moved;
    });
    return { sub, shift };
  });
  const first = placed[0]!;
  const last = placed[placed.length - 1]!;
  const centerOf = ({ sub, shift }: { sub: Subtree; shift: number }) => shift + sub.top + sub.height / 2;
  const top = (centerOf(first) + centerOf(last)) / 2 - height / 2;
  return { id, top, height, kids: placed, contour: [{ top, bottom: top + height }, ...outline] };
}

type ForestLayout = {
  positions: Map<string, { x: number; y: number }>;
  /** Lowest edge of any card; 0 for an empty forest. */
  bottom: number;
};

/**
 * Lays out several trees left to right: depth is the column, the trees stack
 * top to bottom in the order of `roots`. A column's x is the widest card of the
 * columns before it plus `colGap`, so every card of a depth shares one left edge.
 * `childIds` lists each parent's children in drawing order.
 */
export function layoutForest({
  roots, childIds, sizeOf, collapsed = new Set(), colGap = COL_GAP, rowGap = ROW_GAP, treeGap = TREE_GAP,
}: {
  roots: readonly string[];
  childIds: ReadonlyMap<string, readonly string[]>;
  sizeOf: (id: string) => Box;
  collapsed?: ReadonlySet<string>;
  colGap?: number;
  rowGap?: number;
  treeGap?: number;
}): ForestLayout {
  const seen = new Set<string>();
  const heightOf = (id: string) => sizeOf(id).height;
  const placed: Array<{ id: string; depth: number; y: number }> = [];
  const widths: number[] = [];
  let cursor = 0;
  let bottom = 0;
  const visit = (sub: Subtree, depth: number, frameY: number) => {
    placed.push({ id: sub.id, depth, y: frameY + sub.top });
    widths[depth] = Math.max(widths[depth] ?? 0, sizeOf(sub.id).width);
    for (const kid of sub.kids) visit(kid.sub, depth + 1, frameY + kid.shift);
  };
  for (const root of roots) {
    if (seen.has(root)) continue;
    const tree = buildSubtree(root, childIds, collapsed, heightOf, rowGap, seen);
    const top = Math.min(...tree.contour.map((range) => range.top));
    const low = Math.max(...tree.contour.map((range) => range.bottom));
    const frameY = cursor - top;
    visit(tree, 0, frameY);
    bottom = frameY + low;
    cursor = bottom + treeGap;
  }
  const columnX: number[] = [];
  widths.forEach((width, depth) => { columnX[depth] = depth === 0 ? 0 : columnX[depth - 1]! + widths[depth - 1]! + colGap; });
  const positions = new Map(placed.map(({ id, depth, y }) => [id, { x: columnX[depth]!, y }]));
  return { positions, bottom };
}

/** Positions for a tree whose children are already chosen and ordered:
 *  `childIds` maps a parent to the ids drawn under it, in drawing order. The
 *  board's "follow the sub-notes" tree (lib/boardTree) lays out through this.
 *  `nodeHeight` and `nodeWidth` may differ per card (a folded card is shorter
 *  than an expanded one). */
export function layoutTree(
  rootId: string,
  childIds: ReadonlyMap<string, readonly string[]>,
  collapsed: ReadonlySet<string> = new Set(),
  nodeHeight: number | ((id: string) => number) = NODE_H,
  rowGap: number = ROW_GAP,
  nodeWidth: number | ((id: string) => number) = NODE_W,
): Map<string, { x: number; y: number }> {
  const heightOf = typeof nodeHeight === "number" ? () => nodeHeight : nodeHeight;
  const widthOf = typeof nodeWidth === "number" ? () => nodeWidth : nodeWidth;
  return layoutForest({ roots: [rootId], childIds, collapsed, rowGap, sizeOf: (id) => ({ width: widthOf(id), height: heightOf(id) }) }).positions;
}

export function computeTreeLayout(
  rootId: string,
  allNodes: ContentNode[],
  collapsed: Set<string> = new Set(),
): Map<string, { x: number; y: number }> {
  const childrenByParent = new Map<string, ContentNode[]>();
  for (const n of allNodes) {
    if (n.hidden) continue;
    if ((n.class_tag_ids?.length ?? 0) > 0) continue;
    if (!n.parent_id) continue;
    const arr = childrenByParent.get(n.parent_id) ?? [];
    arr.push(n);
    childrenByParent.set(n.parent_id, arr);
  }
  for (const arr of childrenByParent.values()) {
    arr.sort(compareChildren);
  }
  const ids = new Map([...childrenByParent].map(([parent, children]) => [parent, children.map((child) => child.id)]));
  return layoutTree(rootId, ids, collapsed);
}
