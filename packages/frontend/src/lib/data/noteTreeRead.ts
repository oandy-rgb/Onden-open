import { useMemo } from "react";
import { selectOverviewNodes, useAllNodes, useAppSelector, useTagRows } from "../appStore";
import { noteTreeOf, type NoteOrder, type NoteTree } from "../noteTree";

/** The workspace's notes as a tree, in `order`.
 *
 *  ```ts
 *  const tree = useNoteTreeRead({ order: "natural" });
 *  ```
 *
 *  An empty tree does not say why it is empty: after a start whose first read failed with no copy on the device, the
 *  store is empty too. A caller that says "no notes" cannot tell the two apart here. */
export function useNoteTreeRead({ order }: { order: NoteOrder }): NoteTree {
  const listed = useAppSelector(selectOverviewNodes);
  const held = useAllNodes();
  const tags = useTagRows();
  return useMemo(() => noteTreeOf({ listed, held, tags: tags ?? [], order }), [listed, held, tags, order]);
}
