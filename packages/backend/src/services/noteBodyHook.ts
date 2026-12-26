// The seam between a write that rewrites a note's text and the note save: services/tagNameFollow.ts calls saveRewrittenNote, and
// nodeUpdate.ts (which renames tags, so it sits above the follower and cannot be imported by it) installs updateNode. A leaf
// module: no runtime imports.

import type { updateNode } from "./nodeUpdate.js";

type Save = typeof updateNode;

let save: Save | null = null;

/** Install the note save (services/nodeUpdate.ts, once at load). */
export function setRewriteSaver(next: Save): void {
  save = next;
}

/** The ordinary save of a note (updateNode). Throws when none is installed: a rewrite left out would pass unnoticed. */
export function saveRewrittenNote(...args: Parameters<Save>): ReturnType<Save> {
  if (!save) throw new Error("no note save installed (services/nodeUpdate.ts)");
  return save(...args);
}
