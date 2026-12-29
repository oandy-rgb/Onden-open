// The sidebar tree lists what people write, nested by the real parent/child
// relation and nothing else. A feature's notes that are read on its own page
// (lib/featureNotes: listedInTree false) leave it, with what sits under them —
// display only, no parent, placement or permission changes. They are still
// found by search, [[links]] and history.
// A whiteboard is a view of a note (docs/architecture/canvas-as-view.md), and
// its cards are not that note's children: a card never moves under the note
// whose board it is on, and a row the device still holds as node_type 'canvas'
// is listed like any note.

import type { ContentNode } from "./api";
import type { FeatureNote } from "./featureNotes";
import type { NoteTree } from "./noteTree";

/** `tree` without the notes the tree does not list. */
export function tidySidebarTree(tree: NoteTree, featureNoteOf: (note: ContentNode) => FeatureNote | null): NoteTree {
  const listed = (note: ContentNode) => featureNoteOf(note)?.listedInTree !== false;
  return {
    roots: tree.roots.filter(listed),
    childrenByParent: new Map([...tree.childrenByParent].map(([parent, kids]) => [parent, kids.filter(listed)])),
  };
}
