// ④ list virtualization: flatten the sidebar tree (honoring expansion) into
// the row sequence the windowed renderer slices. Pure — the traversal order
// must exactly mirror the recursive renderer's DOM order (node, then its
// children, then its pinned-pointer rows), so the two paths are visually
// interchangeable.

import type { ContentNode, NotePointer } from "./api";

export type FlatRow =
  | { kind: "node"; item: ContentNode; depth: number }
  | { kind: "pointer"; pointer: NotePointer; depth: number }
  // A space heading above that space's top-level notes (spaces on).
  | { kind: "space"; spaceId: string; label: string; depth: 0 }
  // Under the heading of a space that has no notes yet: 「還沒有筆記」 and the ＋ that makes the first one.
  | { kind: "spaceEmpty"; spaceId: string; depth: 0 };

/** Top-level notes grouped under their space, in the given space order
 *  (notes whose space is not listed go last, under `otherLabel`).
 *  A space with no notes is dropped, unless it is one of `keepEmpty` (the spaces a
 *  note may be made in): a space just made must show, or there is nowhere to start. */
export type SpaceGroup = { spaceId: string; label: string; roots: ContentNode[] };
export function groupRootsBySpace(
  roots: ContentNode[], spaces: Array<{ id: string; label: string }>, otherLabel: string, keepEmpty: ReadonlySet<string> = new Set(),
): SpaceGroup[] {
  const known = new Set(spaces.map((s) => s.id));
  const groups: SpaceGroup[] = spaces.map((s) => ({ spaceId: s.id, label: s.label, roots: roots.filter((r) => r.space_id === s.id) }));
  const rest = roots.filter((r) => !r.space_id || !known.has(r.space_id));
  if (rest.length) groups.push({ spaceId: "", label: otherLabel, roots: rest });
  return groups.filter((g) => g.roots.length > 0 || keepEmpty.has(g.spaceId));
}

export function flattenSidebarTree(
  roots: ContentNode[],
  childrenByParent: Map<string, ContentNode[]>,
  pointersByParent: Map<string, NotePointer[]>,
  expandedGroups: Set<string>,
  spaceGroups: SpaceGroup[] | null = null,
): FlatRow[] {
  const out: FlatRow[] = [];
  const visit = (item: ContentNode, depth: number, visited: Set<string>) => {
    if (visited.has(item.id)) return;
    visited.add(item.id);
    out.push({ kind: "node", item, depth });
    const children = childrenByParent.get(item.id) ?? [];
    const pointers = pointersByParent.get(item.id) ?? [];
    const isGroup = children.length > 0 || pointers.length > 0;
    if (!isGroup || !expandedGroups.has(item.id)) return;
    for (const child of children) visit(child, depth + 1, visited);
    for (const p of pointers) out.push({ kind: "pointer", pointer: p, depth: depth + 1 });
  };
  const seen = new Set<string>();
  if (spaceGroups) {
    for (const g of spaceGroups) {
      out.push({ kind: "space", spaceId: g.spaceId, label: g.label, depth: 0 });
      if (g.roots.length === 0) out.push({ kind: "spaceEmpty", spaceId: g.spaceId, depth: 0 });
      for (const root of g.roots) visit(root, 0, seen);
    }
    return out;
  }
  for (const root of roots) visit(root, 0, seen);
  return out;
}

/** One row's height plus gap, from the tops of the rendered rows in order; null with too few rows. It is the
 *  middle of the gaps, not their average: a space heading between two rows is taller, so an average depends on
 *  the headings in view. That moved the window, which changed the headings in view again, without end. */
export function sidebarRowPitch(rowTops: readonly number[]): number | null {
  if (rowTops.length < 2) return null;
  const gaps = rowTops.slice(1).map((top, i) => top - rowTops[i]).sort((a, b) => a - b);
  return gaps[Math.floor((gaps.length - 1) / 2)];
}

/** The slice of `rowCount` flat rows to render, with `overscan` extra rows on
 *  each side. `offsetTop` is how far the list's top edge has scrolled past the
 *  top of the visible area (0 while the list starts below it) and `viewport`
 *  the visible height, both in px; `rowPitch` is one row's height plus gap.
 *  The windowed renderer pads the rows before `start` and after `end` with
 *  spacers, so the list keeps its full height. */
export function sidebarWindow(
  rowCount: number, offsetTop: number, viewport: number, rowPitch: number, overscan: number,
): { start: number; end: number } {
  const pitch = rowPitch > 0 ? rowPitch : 1;
  const start = Math.min(rowCount, Math.max(0, Math.floor(Math.max(0, offsetTop) / pitch) - overscan));
  const end = Math.min(rowCount, start + Math.ceil(Math.max(0, viewport) / pitch) + 2 * overscan);
  return { start, end };
}
