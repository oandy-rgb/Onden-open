// UI-facing note actions. Ordinary note writes delegate their save lifecycle
// and error reporting to noteWriter; these adapters supply success messages.
// History and compound extraction compose domain operations with explicit results.

import type { InkKind } from "@onden/markdown/ink";
import type { ContentNode } from "../api";
import { t } from "../i18n";
import type { DataCtx } from "./types";
import { makeNoteWriter } from "./noteWriter";
import { makeTaskWriter } from "./taskWriter";
import { makeTagWriter } from "./tagWriter";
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
  const tags = makeTagWriter(ctx);
  const workspace = makeWorkspaceWriter(ctx);
  const history = historyWriterFor(ctx);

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
    // The note's own edits go first: the delete takes it out of the store, and an edit still waiting for its autosave
    // would then have no note to go to, so Undo would bring back the text as last saved. They enter the note's write
    // order now and the delete right behind them, without waiting for their answers (drafts.sendEditsNow).
    // A refused edit does not stop the delete: its text is in recovery.
    if (!isTask) drafts.sendEditsNow(id);
    // Counted before the delete takes them out of the store; hidden rows are not notes to the person.
    const below = subtreeIdsOf(ctx.data.nodes, id);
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

  async function duplicateNode(node: ContentNode) {
    const result = await writer.duplicate(node).catch(() => null);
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

  // Creation and tag application are separate accepted changes. Return the
  // existing note on partial success so retrying extraction cannot duplicate it.
  async function extractToEntity(title: string, classTagId: string): Promise<ContentNode | null> {
    const trimmed = title.trim();
    if (!trimmed) return null;
    const created = await writer.create({ title: trimmed }).catch(() => null);
    if (!created) return null;
    try {
      const tagged = await tags.apply(created.node.id, classTagId);
      // Either step only queued: the extraction as a whole is (its own sentence); otherwise as the note was taken.
      addToast(writeAckMessage(tagged.status === "queued" ? tagged : created, t('Extracted "{trimmed}"', { trimmed }), t('"{trimmed}" extracted locally', { trimmed })));
    } catch {
      addToast(t("The note was created, but its tag could not be applied. Add the tag to this note after retrying sync."), "info");
    }
    return nodeOf(ctx.data, created.node.id) ?? created.node;
  }

  return { createNode, deleteNode, duplicateNode, renameNode, typedRenameStarts, setHomeNode, assignToGroup, promoteNode, restoreVersion, restoreInkVersion, undeleteNode, extractToEntity };
}
