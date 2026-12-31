// Which points each page of the workspace graph holds: the folder tree of the drawn notes, read
// one level at a time. A folder is a note with sub-notes. Every note of a level belongs to
// exactly one of its blobs or is one of its points.

/** The blob of the top-level notes that are in no folder. */
export const LOOSE_GROUP = "__loose__";
/** The blob that holds the folders the screen has no room for (graphLayout). */
export const MORE_GROUP = "__more__";

type FolderNote = { id: string; parentId: string | null; createdAt: string };

export type Tree = {
  /** Every note id, oldest first (the order new points are given their places in). */
  ids: string[];
  parentOf: ReadonlyMap<string, string>;
  childrenOf: ReadonlyMap<string, readonly string[]>;
  tops: string[];
};

export function buildTree(notes: readonly FolderNote[]): Tree {
  const ids = [...notes]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .map((n) => n.id);
  const known = new Set(ids);
  const parentOf = new Map(notes.flatMap((n) =>
    n.parentId && n.parentId !== n.id && known.has(n.parentId) ? [[n.id, n.parentId] as const] : []));
  // Parents that go round in a ring: the smallest id of the ring is its top, on every device.
  const checked = new Set<string>();
  for (const id of ids) {
    const path: string[] = [];
    const onPath = new Set<string>();
    let at: string | undefined = id;
    while (at && !checked.has(at) && !onPath.has(at)) {
      path.push(at);
      onPath.add(at);
      at = parentOf.get(at);
    }
    if (at && onPath.has(at)) parentOf.delete(path.slice(path.indexOf(at)).sort()[0]);
    for (const seen of path) checked.add(seen);
  }
  const childrenOf = new Map<string, string[]>();
  for (const id of ids) {
    const parent = parentOf.get(id);
    if (!parent) continue;
    const list = childrenOf.get(parent);
    if (list) list.push(id);
    else childrenOf.set(parent, [id]);
  }
  return { ids, parentOf, childrenOf, tops: ids.filter((id) => !parentOf.has(id)) };
}

/** `id` and everything under it. */
export function subtree(tree: Tree, id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) out.push(...(tree.childrenOf.get(out[i]) ?? []));
  return out;
}

export type Level = {
  blobs: { id: string; noteIds: string[] }[];
  points: string[];
};

/** The page of `key`: null is the whole (blobs only), a folder's id is that folder. `only` narrows it to
 *  some of its blobs: the inside of a MORE_GROUP blob. */
export function levelOf(tree: Tree, key: string | null, only?: readonly string[]): Level {
  if (only) {
    const held = new Set(only);
    return { blobs: levelOf(tree, key).blobs.filter((b) => held.has(b.id)), points: [] };
  }
  const isFolder = (id: string) => tree.childrenOf.has(id);
  const folder = (id: string) => ({ id, noteIds: subtree(tree, id) });
  const loose = tree.tops.filter((id) => !isFolder(id));
  if (key === null) {
    const blobs = tree.tops.filter(isFolder).map(folder);
    if (loose.length) blobs.push({ id: LOOSE_GROUP, noteIds: loose });
    return { blobs, points: [] };
  }
  if (key === LOOSE_GROUP) return { blobs: [], points: loose };
  const children = tree.childrenOf.get(key) ?? [];
  return {
    blobs: children.filter(isFolder).map(folder),
    points: [key, ...children.filter((id) => !isFolder(id))],
  };
}

/** Each note on this page → the blob or point that stands for it. */
export function standIns(level: Level): Map<string, string> {
  const out = new Map<string, string>(level.points.map((id) => [id, id]));
  for (const blob of level.blobs) for (const id of blob.noteIds) out.set(id, blob.id);
  return out;
}
