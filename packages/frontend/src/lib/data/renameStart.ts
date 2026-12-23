// A rename of a note breaks the `[[old name]]` links others wrote (they resolve
// by name). Every way of renaming in the app brackets the change with this:
// call it before the title changes, and call what it returns once the rename is
// settled. The offer itself (renameOffer.ts) loads only when a title changed.

import type { DataCtx } from "./types";
import { nodeOf } from "../nodeIndex";
import type { NodeEdge } from "../api";

/** The note as it was before a rename: its names, and the edges of that moment
 *  (who linked to it: the server drops those edges once the name changed). */
export type BeforeRename = { title: string; slug: string; edges: readonly NodeEdge[] };

export function renameStarts(ctx: DataCtx, id: string): () => Promise<void> {
  const node = nodeOf(ctx.data, id);
  if (!node) return async () => {};
  const before: BeforeRename = { title: node.title, slug: node.slug, edges: ctx.data.edges };
  return async () => {
    const now = nodeOf(ctx.data, id);
    if (!now || now.title === before.title) return;
    // Nothing here may fail the rename that already happened.
    await import("./renameOffer").then((m) => m.settleRename(ctx, id, before)).catch(() => {});
  };
}
