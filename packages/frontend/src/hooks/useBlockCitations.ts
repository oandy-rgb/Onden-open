import { useEffect, useState } from "react";
import { reads } from "../lib/data";
import { watchAnchors } from "../lib/blockAnchorStore";
import type { BlockCitationRow } from "@onden/contract";

const NONE: readonly BlockCitationRow[] = [];
/** Wait this long after a note opens before asking, so opening never competes with it. */
const ASK_AFTER_MS = 600;
/** Wait this long after paragraph anchors change (a link was just bound, an edit moved them) before asking again. */
const ASK_AGAIN_AFTER_MS = 1500;

/** Who points at the paragraphs of note `nodeId` (reads.notes.blockCitations): what the numbers, the list and the
 *  delete warning all read. Asked when the note opens and again a moment after anchors change, never on a keystroke.
 *  Empty until the answer arrives and for a note nobody points at. Going offline or a failed ask keeps the last
 *  answer for this note, so the delete warning still speaks. */
export function useBlockCitations(nodeId: string | undefined, online: boolean): readonly BlockCitationRow[] {
  const [held, setHeld] = useState<{ nodeId: string; rows: readonly BlockCitationRow[] } | null>(null);
  useEffect(() => {
    if (!nodeId || !online) return;
    let live = true;
    const ask = () => { void reads.notes.blockCitations(nodeId).then((rows) => { if (live && rows) setHeld({ nodeId, rows }); }); };
    let timer = setTimeout(ask, ASK_AFTER_MS);
    const stop = watchAnchors(() => { clearTimeout(timer); timer = setTimeout(ask, ASK_AGAIN_AFTER_MS); });
    return () => { live = false; clearTimeout(timer); stop(); };
  }, [nodeId, online]);
  return held && held.nodeId === nodeId ? held.rows : NONE;
}
