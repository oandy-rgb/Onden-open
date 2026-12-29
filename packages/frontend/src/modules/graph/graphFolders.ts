// Folders on the whole-workspace graph (phone): a note with sub-notes is one point
// that says how many notes are inside, until it is opened. What is inside a closed
// folder is not drawn; its lines go to the folder instead.

import { isTag } from "@onden/markdown/contract";
import type { ContentNode } from "../../lib/api";
import { ancestorsOf, indexById } from "../../lib/treeWalk";
import type { GraphLine } from "./graphVisibility";

type GraphFolder = { open: boolean; count: number };

type Folded = {
  nodes: ContentNode[];
  lines: GraphLine[];
  /** Every folder among `nodes` (the drawn ones), open or closed. `count`: the notes inside, at any depth. */
  folders: Map<string, GraphFolder>;
};

/**
 * `choices` is what the person opened or closed. A folder they have not touched is closed, unless a note in
 * `reveal` (the one being looked for) is inside it.
 */
export function foldFolders(
  nodes: readonly ContentNode[], lines: readonly GraphLine[],
  choices: ReadonlyMap<string, boolean>, reveal: readonly (string | null | undefined)[],
): Folded {
  const byId = indexById(nodes);
  const counts = new Map<string, number>();
  for (const n of nodes) {
    if (isTag(n)) continue;
    for (const up of ancestorsOf(byId, n)) if (!isTag(up)) counts.set(up.id, (counts.get(up.id) ?? 0) + 1);
  }
  const revealed = new Set(reveal.flatMap((id) => {
    const node = id ? byId.get(id) : undefined;
    return node ? ancestorsOf(byId, node).map((up) => up.id) : [];
  }));
  const isOpen = (id: string) => choices.get(id) ?? revealed.has(id);
  // Each hidden row → the outermost closed folder around it (itself drawn). A looping chain hides nothing.
  const standIn = new Map<string, string>();
  for (const n of nodes) {
    const closed = ancestorsOf(byId, n).find((up) => counts.has(up.id) && !isOpen(up.id)
      && !ancestorsOf(byId, up).some((above) => above.id === n.id));
    if (closed) standIn.set(n.id, closed.id);
  }
  const drawn = nodes.filter((n) => !standIn.has(n.id));
  const seen = new Set<string>();
  const moved = lines.flatMap((line) => {
    const source = standIn.get(line.source) ?? line.source;
    const target = standIn.get(line.target) ?? line.target;
    const key = `${source} ${target} ${line.type}`;
    if (source === target || seen.has(key)) return [];
    seen.add(key);
    return [{ source, target, type: line.type }];
  });
  const folders = new Map(drawn.flatMap((n) => {
    const count = counts.get(n.id);
    return count ? [[n.id, { open: isOpen(n.id), count }] as const] : [];
  }));
  return { nodes: drawn, lines: moved, folders };
}

export type Places = ReadonlyMap<string, { x: number; y: number }>;

/** Graph units from a folder to the notes it has just shown, before the layout moves them. */
const BESIDE = 24;

/**
 * Opening or closing a folder must not lay the whole graph out again: every point that was on the picture is
 * pinned (`fx`/`fy`) where it was, and only the newly shown ones are left to the layout, starting around
 * `folderId` (each at its own angle, so they do not start on one spot).
 */
export function keepPlaces<N extends { id: string }>(nodes: readonly N[], places: Places, folderId: string): (N & { x?: number; y?: number; fx?: number; fy?: number })[] {
  const origin = places.get(folderId) ?? { x: 0, y: 0 };
  let added = 0;
  return nodes.map((n) => {
    const at = places.get(n.id);
    if (at) return { ...n, x: at.x, y: at.y, fx: at.x, fy: at.y };
    const angle = added++ * 2.4; // the golden angle: any number of points spread evenly
    const radius = BESIDE + added;
    return { ...n, x: origin.x + radius * Math.cos(angle), y: origin.y + radius * Math.sin(angle) };
  });
}
