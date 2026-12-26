// UI-facing note actions. Ordinary note writes delegate their save lifecycle
// and error reporting to noteWriter; these adapters supply success messages.
// History operations have explicit results.

import type { InkKind } from "@onden/markdown/ink";
import type { ContentNode } from "../api";
import { t } from "../i18n";
import type { DataCtx } from "./types";
import { makeNoteWriter } from "./noteWriter";
import type { NoteResult } from "./noteWriter";
import { makeTaskWriter } from "./taskWriter";
import { makeWorkspaceWriter } from "./workspaceWriter";
import { historyWriterFor } from "./onlineWriters";
import { runBackgroundWrite } from "./backgroundWrite";
import { reservedTagIds } from "../systemNodes";
import { SERVER_ERROR_MESSAGES } from "../serverErrors";
import { nodeOf } from "../nodeIndex";
import { subtreeIdsOf } from "../treeWalk";
import { drafts } from "./drafts";
import { writeAckMessage } from "./writeQueue";
import { renameStarts } from "./renameStart";

export function makeNodeMutations(ctx: DataCtx) {
  // online (and data) are read OFF ctx at call time, not destructured at
  // factory time: the H4 store builds ctx with live getters and creates the
  // mutation objects once at module scope, so a value captured here would
  // freeze the boot-time offline state forever.
  const { addToast } = ctx;

  const writer = makeNoteWriter(ctx);
  const taskWriter = makeTaskWriter(ctx);
  const workspace = makeWorkspaceWriter(ctx);
  const history = historyWriterFor(ctx);
  const copying = new Set<string>();

  async function createNode(title: string, _kind: "markdown", _nodeCount: number, parentId?: string | null, spaceId?: string | null): Promise<ContentNode | null> {
    // The writer owns error reporting; creation callers use null to keep their UI open.
    const result = await writer.create({ title, ...(parentId ? { parent_id: parentId } : {}), ...(spaceId && !parentId ? { space_id: spaceId } : {}) }).catch(() => null);
    if (!result) return null;
    addToast(writeAckMessage(result, t('"{title}" created', { title }), t('"{title}" saved locally', { title })));
    return result.node;
  }

  /** Resolves true once the server accepted the delete or it is durably
   *  queued; false when it was refused (the writer has already reported why). */
  async function deleteNode(id: string, title?: string): Promise<boolean> {
    // Every delete surface (menus, rows, shortcuts) ends here: a reserved tag
    // is refused before the optimistic drop instead of vanishing until the 409.
    if (reservedTagIds(ctx.data.tags).has(id)) {
      addToast(t(SERVER_ERROR_MESSAGES.reserved_tag!), "error");
      return false;
    }
    // A task is not in the note list (only in `tasks`): its delete is the task writer's.
    const isTask = !nodeOf(ctx.data, id) && ctx.data.tasks.some((task) => task.id === id);
    // The unsent edits of the note and of every note under it are handed over first, with no answer awaited
    // (drafts.sendEditsNow); writeLifecycle keeps the delete behind them. A refused edit does not stop the delete: its
    // text is in recovery.
    const below = subtreeIdsOf(ctx.data.nodes, id);
    for (const noteId of below) drafts.sendEditsNow(noteId);
    // Counted before the delete takes them out of the store; hidden rows are not notes to the person.
    const under = ctx.data.nodes.filter((node) => node.id !== id && !node.hidden && below.has(node.id)).length;
    const named = { title: title ?? t("Node"), n: under };
    const result = await (isTask ? taskWriter.remove(id) : writer.remove(id)).catch(() => null);
    if (!result) return false;
    if (result.status === "queued") {
      addToast(under ? t('"{title}" deleted locally, with {n} under it', named) : t('"{title}" deleted locally', named), "info");
      return true;
    }
    addToast(under ? t('"{title}" deleted, with {n} under it', named) : t('"{title}" deleted', named), "info", {
      label: t("Undo"),
      onClick: () => runBackgroundWrite(history.undelete(id)),
    });
    return true;
  }

  /** True once the server accepted the undelete (the note and its subtree are back).
   *  False when it was refused or only queued; the writer has already reported why. */
  async function undeleteNode(id: string): Promise<boolean> {
    const result = await history.undelete(id).catch(() => null);
    return result?.status === "accepted";
  }

  /** A copy of the note `id` with everything typed into it: the note's own edits go first and are answered, because
   *  the server copies its stored text and the copy is written in another write order. Null when the note is gone, or
   *  an edit or the copy was refused (already reported): no copy is made without the words. */
  async function copyNote(id: string): Promise<NoteResult | null> {
    // A second press while the first waits for the note's save makes no second copy.
    if (copying.has(id)) return null;
    copying.add(id);
    if (!await drafts.settle(id, { retryRejected: true }).finally(() => copying.delete(id))) return null;
    const source = nodeOf(ctx.data, id);
    return source ? writer.duplicate(source).catch(() => null) : null;
  }

  async function duplicateNode(node: ContentNode) {
    const result = await copyNote(node.id);
    if (result) addToast(writeAckMessage(result, t('"{title}" duplicated', { title: result.node.title }), t('"{title}" saved locally', { title: result.node.title })));
  }

  /** True means the server or durable local queue accepted the rename.
   * False keeps the rename form open; the writer has already reported failure. */
  async function renameNode(id: string, newTitle: string): Promise<boolean> {
    const title = newTitle.trim();
    if (!title) return false;
    // The same name again (the form closed without a change) is no rename:
    // nothing is written, so the note gets no history point.
    if (nodeOf(ctx.data, id)?.title === title) return true;
    const settled = renameStarts(ctx, id);
    const result = await writer.patch(id, { title }).catch(() => null);
    if (result) {
      addToast(writeAckMessage(result, t("Renamed"), t('"{title}" saved locally', { title })));
      void settled();
    }
    return result !== null;
  }

  /** For the title field, which saves as it is typed: call before the first
   *  change, and what it returns once the person leaves the field. */
  function typedRenameStarts(id: string): () => Promise<void> {
    const settled = renameStarts(ctx, id);
    return async () => {
      await drafts.flush();
      await settled();
    };
  }

  async function setHomeNode(id: string | null) {
    const result = await workspace.setHome(id);
    addToast(writeAckMessage(result, id ? t("Home page set") : t("Home page cleared"), t("Website changes saved locally")));
  }

  async function assignToGroup(nodeId: string, parentId: string | null) {
    await writer.patch(nodeId, { parent_id: parentId }).catch(() => null);
  }

  async function promoteNode(id: string, title?: string) {
    const result = await writer.promote(id).catch(() => null);
    if (result) addToast(t('"{title}" is shown again', { title: title ?? t("Node") }));
  }

  /** `restoreTitle: false` brings back the text only; the note keeps its title. */
  async function restoreVersion(nodeId: string, versionId: string, choice: { restoreTitle: boolean }): Promise<ContentNode | undefined> {
    const settled = renameStarts(ctx, nodeId);
    const restored = await history.restoreVersion(nodeId, versionId, choice);
    if (restored) {
      addToast(t("Version restored"));
      void settled();
    }
    return restored;
  }

  const restoreInkVersion = (nodeId: string, kind: InkKind, eventId: string) => history.restoreInkVersion(nodeId, kind, eventId);

  /** A plain note for `[[` to link to: the person chose a title, not a tag. Null when refused (already reported). */
  async function createLinkedNote(title: string): Promise<ContentNode | null> {
    const trimmed = title.trim();
    if (!trimmed) return null;
    const created = await writer.create({ title: trimmed }).catch(() => null);
    if (!created) return null;
    addToast(writeAckMessage(created, t("Created “{title}” from a link", { title: trimmed }), t('"{title}" saved locally', { title: trimmed })));
    return nodeOf(ctx.data, created.node.id) ?? created.node;
  }

  return { createNode, deleteNode, copyNote, duplicateNode, renameNode, typedRenameStarts, setHomeNode, assignToGroup, promoteNode, restoreVersion, restoreInkVersion, undeleteNode, createLinkedNote };
}
