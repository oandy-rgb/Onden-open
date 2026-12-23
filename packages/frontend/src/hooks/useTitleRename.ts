import { useCallback, useEffect, useRef } from "react";
import { nodeMutations } from "../lib/data";

/** The title field's side of a rename (lib/data/renameStart.ts): `typed` before
 *  each change, `settled` when the person is done with the field. Leaving the
 *  note settles it too. */
export function useTitleRename(nodeId: string | undefined) {
  const open = useRef<(() => Promise<void>) | null>(null);
  const settled = useCallback(() => {
    const finish = open.current;
    open.current = null;
    void finish?.();
  }, []);
  useEffect(() => settled, [nodeId, settled]);
  const typed = useCallback(() => {
    if (nodeId) open.current ??= nodeMutations.typedRenameStarts(nodeId);
  }, [nodeId]);
  return { typed, settled };
}
