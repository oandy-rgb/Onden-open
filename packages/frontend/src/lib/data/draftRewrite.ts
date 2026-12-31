// The draft operations only a screen loaded on use starts: restoring over a note's draft, and rewriting its whole body.
// Loaded with the first one, not at boot, and kept for offline (lib/offlineWarmup.ts).

import { type ContentNode } from "../api";
import { addToast, getAppState, getNode } from "../appStore";
import { t } from "../i18n";
import { beginNoteSession, queueReceiptEnding, readOverviewDraft, settleNoteSaves, type NoteSession } from "./draftActions";

/** Preserve this note's pre-restore edits as an acknowledged save before restore;
 * an unrelated note's draft is left alone.
 * New input while that save is pending cancels preparation. New input after
 * restore starts remains editable and must never be replaced by its response. */
export async function restoreOverviewDraft(nodeId: string, restore: () => Promise<ContentNode | void>): Promise<boolean> {
  const before = beginNoteSession(nodeId);
  const editingTarget = before.shown();
  // The workspace history may restore a different note. Its operation must not
  // depend on saving an unrelated editor's draft (which may be rejected/offline).
  const saved = await settleNoteSaves(nodeId, { retryRejected: true });
  if (!saved) return false;
  if (editingTarget && !before.untouched()) {
    addToast(t("The draft changed while preparing the restore. Keep your edits and try again."), "info");
    return false;
  }
  const endReceipt = queueReceiptEnding(nodeId);
  const restored = await restore();
  // The server accepted the restore, as it accepts a save: the queue receipt this note had before it ends here, so
  // it is not shown as "queued" (then "rejected") again. A write queued while the restore was on its way has its own
  // receipt and keeps it. A refused replay of the earlier write goes to recovery; it is no longer the save status.
  if (restored) endReceipt();
  if (restored && getAppState().selectedId === nodeId) before.adopt(restored.markdown, restored.title);
  return true;
}

/** An operation that rewrites a note's whole body (split, merge, send
 *  checklist to Tasks), started by `beginBodyRewrite`. */
type BodyRewrite = NoteSession & {
  /** The text to transform: the note's draft when the editor shows it,
   *  otherwise its stored body. Already saved. Call `adopt(final)` once the
   *  server accepted the rewrite and holds `final`. */
  body: string;
};

/** Start rewriting `node`'s body: save its pending edit first, then return the
 *  text to transform. Null when that save was refused (the writer has reported
 *  it); the operation must not run on text the server never accepted.
 *
 *  const rewrite = await beginBodyRewrite(node);
 *  if (!rewrite) return;
 *  const final = await rewriteBody(submit, node.id, transform(rewrite.body), rewrite.body);
 *  rewrite.adopt(final);
 */
export async function beginBodyRewrite(node: ContentNode): Promise<BodyRewrite | null> {
  const saved = await settleNoteSaves(node.id, { retryRejected: true });
  if (!saved) return null;
  const session = beginNoteSession(node.id);
  const body = readOverviewDraft(node.id)?.markdown
    ?? getNode(node.id)?.markdown
    ?? node.markdown ?? "";
  return { ...session, body };
}
