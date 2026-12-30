// The notes as a tree: which sit at the top, which sit under which, in what order. Pure, from rows to rows, so it
// asks no store and the same answer can be worked out from any set of notes. Where a module's notes or a space's
// 任務 note go is not decided here (lib/featureNotes, lib/sidebarTidy).
import type { ContentNode, Tag } from "./api";
import { compareChildren } from "./childOrder";
import { nodeIndexOf } from "./nodeIndex";
import { isPinned } from "./noteMarks";
import { byUpdatedDesc } from "./noteOrder";
import { shownParentId } from "./utils";
import { isTag } from "@onden/markdown/contract";

/** The orders a list of notes can be read in; "natural" is the order people drag notes into. */
export const NOTE_ORDERS = ["natural", "modified", "title", "created"] as const;
export type NoteOrder = typeof NOTE_ORDERS[number];

export type NoteTree<Row = ContentNode> = {
  /** Top-level notes, in order. */
  roots: Row[];
  /** A note's id → the notes under it, in order. Tags and what sits under them are not in it. */
  childrenByParent: Map<string, Row[]>;
};

/** How siblings compare in `order`. */
export function compareIn(order: NoteOrder): (a: ContentNode, b: ContentNode) => number {
  return (a, b) => {
    // Pinned notes (⋯ › 釘選) lead their siblings, whatever the order.
    const pin = Number(isPinned(b)) - Number(isPinned(a));
    if (pin) return pin;
    if (order === "title") return a.title.localeCompare(b.title);
    // Newest first, like "modified". The store's array order means nothing: a synced or edited row is moved to its end.
    if (order === "created") return (b.created_at ?? "").localeCompare(a.created_at ?? "");
    if (order === "modified") return byUpdatedDesc(a, b);
    // Natural order is the sibling order every other surface shows.
    return compareChildren(a, b);
  };
}

/** `listed` (the notes a list may show) as a tree, one pass over them. `held` is every note this device has, shown or
 *  not: a note whose parent is not among them is at the top, and so is one filed under a tag or a hidden note, because
 *  that parent has no row here and a hidden parent never takes its children out of the list (D104). Tags are listed on
 *  their own, so they are not rows of the tree. */
export function noteTreeOf({ listed, held, tags, order }: {
  listed: readonly ContentNode[]; held: ContentNode[]; tags: readonly Pick<Tag, "id">[]; order: NoteOrder;
}): NoteTree {
  return orderedNoteTree(listed.filter((n) => !isTag(n)), treeParents(held, tags), compareIn(order));
}

/** The ids a note can be filed under in the tree: the held notes that have a row there. A tag and a hidden note have
 *  none, so what is under them is at the top. */
export function treeParents(held: ContentNode[], tags: readonly Pick<Tag, "id">[]): Pick<ReadonlySet<string>, "has"> {
  const heldIds = nodeIndexOf(held);
  // A hidden tag's row is in no list: it is known from the catalog (`tags`).
  const rowless = new Set([...tags.map((tag) => tag.id), ...held.filter((n) => isTag(n) || n.hidden).map((n) => n.id)]);
  return { has: (id) => heldIds.has(id) && !rowless.has(id) };
}

/** orderedNoteTree(snapshot.nodes) uses only the supplied rows, in natural order.
 * The workspace can hold parents outside the current list and choose another sibling order. */
export function orderedNoteTree<Row extends Pick<ContentNode, "id" | "parent_id">>(
  rows: readonly Row[], parents: Pick<ReadonlySet<string>, "has"> = nodeIndexOf(rows),
  compare: (a: Row, b: Row) => number = compareChildren,
): NoteTree<Row> {
  const roots: Row[] = [];
  const childrenByParent = new Map<string, Row[]>();
  for (const note of rows) {
    const parent = shownParentId(note, parents);
    if (!parent || parent === note.id) { roots.push(note); continue; }
    const siblings = childrenByParent.get(parent);
    if (siblings) siblings.push(note); else childrenByParent.set(parent, [note]);
  }
  roots.sort(compare);
  for (const siblings of childrenByParent.values()) siblings.sort(compare);
  return { roots, childrenByParent };
}
