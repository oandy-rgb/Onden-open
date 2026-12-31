// Which hidden note keeps a note off the tree (lib/featureNotes hiddenAncestry), for a list that marks it
// 「已隱藏」: ask with the note's id.

import { useMemo } from "react";
import { useAllNodes, useTagRows } from "../lib/appStore";
import { hiddenAncestry } from "../lib/featureNotes";
import { useHiddenNoteIds } from "../lib/hiddenFromTree";
import { nodeIndexOf } from "../lib/nodeIndex";

export function useHiddenBy(): (noteId: string) => string | null {
  const nodes = useAllNodes();
  const tags = useTagRows();
  const hidden = useHiddenNoteIds();
  return useMemo(() => {
    const hiddenBy = hiddenAncestry(nodes, tags ?? [], hidden);
    const held = nodeIndexOf(nodes);
    return (noteId: string) => {
      const note = held.get(noteId);
      return note ? hiddenBy(note) : null;
    };
  }, [nodes, tags, hidden]);
}
