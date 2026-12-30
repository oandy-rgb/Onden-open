// The sidebar tree lists what people write, nested by the real parent/child
// relation and nothing else. A feature's notes that are read on its own page
// (lib/featureNotes: listedInTree false) leave it, with what sits under them.
// Where the claim is for the note alone (a diary), what is under it is drawn under
// the nearest note above that the tree still shows, else at the top. Display only:
// no parent, placement or permission changes. What left is still found by search,
// [[links]] and history.
// A whiteboard is a view of a note (docs/architecture/canvas-as-view.md), and
// its cards are not that note's children: a card never moves under the note
// whose board it is on, and a row the device still holds as node_type 'canvas'
// is listed like any note.

import type { ContentNode } from "./api";
import type { FeatureNote } from "./featureNotes";
import { isPinned } from "./noteMarks";
import { compareIn, type NoteOrder, type NoteTree } from "./noteTree";

type TidiedTree = NoteTree & {
  /** The notes drawn under another parent than the one `tree` had them under (null: at the top). A drop beside one
   *  goes where it is drawn (hooks/useSidebarDrag). */
  drawnUnder: ReadonlyMap<string, string | null>;
};

/** `tree` without the notes the tree does not list; `order` is the one `tree` was built in. */
export function tidySidebarTree(tree: NoteTree, featureNoteOf: (note: ContentNode) => FeatureNote | null, order: NoteOrder = "natural"): TidiedTree {
  const listed = (note: ContentNode) => featureNoteOf(note)?.listedInTree !== false;
  const roots = tree.roots.filter(listed);
  const childrenByParent = new Map([...tree.childrenByParent].map(([parent, kids]) => [parent, kids.filter(listed)]));

  const rows = new Map(tree.roots.map((note) => [note.id, note]));
  const parentOf = new Map<string, string>();
  for (const [parent, kids] of tree.childrenByParent) {
    for (const kid of kids) { rows.set(kid.id, kid); parentOf.set(kid.id, parent); }
  }
  /** The nearest note above `id` that the tree draws; undefined = the top. */
  const drawnAbove = (id: string): string | undefined => {
    const passed = new Set([id]);
    for (let at = parentOf.get(id); at && !passed.has(at); at = parentOf.get(at)) {
      const note = rows.get(at);
      if (note && listed(note)) return at;
      passed.add(at);
    }
    return undefined;
  };
  // Hand order means nothing between notes of different parents: the ones brought up follow the parent's own.
  const settle = order === "natural" ? (a: ContentNode, b: ContentNode) => Number(isPinned(b)) - Number(isPinned(a)) : compareIn(order);
  const drawnUnder = new Map<string, string | null>();
  for (const parent of tree.childrenByParent.keys()) {
    const note = rows.get(parent);
    const kids = childrenByParent.get(parent)!;
    if (!note || listed(note) || kids.length === 0) continue;
    childrenByParent.delete(parent);
    const above = drawnAbove(parent);
    for (const kid of kids) drawnUnder.set(kid.id, above ?? null);
    if (above === undefined) { roots.push(...kids); roots.sort(settle); }
    else childrenByParent.set(above, [...(childrenByParent.get(above) ?? []), ...kids].sort(settle));
  }
  return { roots, childrenByParent, drawnUnder };
}
