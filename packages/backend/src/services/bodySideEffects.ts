// What follows a committed change to a note's title or body — one place, so
// every path that rewrites a body (edit, version restore, undo of an edit,
// import update) keeps the derived state in step with the text.
//
// Before this module the chain was copied four times with different
// coverage: undoing an edit re-enqueued the backup only, so backlinks, block
// nodes, search embeddings and inline attributes kept describing the
// text the user had just taken back.

import type { MoveNote } from "@onden/contract";
import { startAfterRequest } from "../backgroundJobs.js";
import type { ActorCtx } from "../types.js";
import { notGivenBy, relinkTarget, syncAuthorizedNodeAttributes, syncQueuedNodeAttributes } from "./nodes.js";
import { syncBlockNodes } from "./blockNodes.js";
import { concurrentTwinAnchors, readUnit } from "../spine/stampedMerge/index.js";
import { refreshTwinPairs } from "./tasksStore.js";
import { deriveFromBody } from "./bodyDerivation.js";
import { enqueueBackup } from "./outbox.js";
import { queueDispatcher, enqueueCascadeIntent } from "./dispatcherQueue.js";
import { afterCommit } from "../spine/txHooks.js";
import { withSavepoint } from "../db.js";
import { log } from "../logger.js";
import { eventActorType } from "../types.js";
import { announceBodyCommitted } from "./bodyCommitted.js";
import { personSaved } from "./typingNow.js";
import { systemJobOf } from "../spine/systemJobs.js";
import { nodeContentCommitted } from "./nodeCommits.js";
import { assertNoteSize, type HeldNote } from "./noteSize.js";
import { moveAnchorsForBodyChange, linkBlockNodeAnchors, adoptAnchorsInto, anchorExcerpts, type AdoptAnchor, type EditorBodyChange } from "./blockAnchors/index.js";
import type { AnchorFact } from "../spine/stampedMerge/index.js";
import { refreshShownBodies, shownBlocksOf } from "./shownBody.js";
import { versionsBeside } from "../spine/noteConflicts.js";
import type { Holds } from "../spine/bodyParents.js";
import { recordBodyEdits } from "./bodyEdits.js";
import { attributesFollowText } from "./bodyAttributeHeads.js";

export type BodyChange = {
  workspaceId: string;
  nodeId: string;
  /** The note's title and STORED body as they now stand (after the UPDATE). What is derived reads the text the note shows (services/shownBody.ts), which is
   *  this body unless the write left a merged view standing (see applyBodyChange). */
  title: string;
  markdown: string;
  /** See createNote's `held`: set by a restore of a backup. Without it the write is measured against what it replaced. */
  held?: HeldNote;
  /** The text the note showed before this write, when that is not `previousMarkdown` (two heads shown merged): what the
   *  body cap counts as replaced. */
  shownBefore?: string;
  /** The body this write replaced, or null if the caller does not have it. Block anchors move from it to
   *  `markdown`; without it they are found again by their quoted text (services/blockAnchors/mapping.ts). */
  previousMarkdown: string | null;
  /** The anchors as they stand on previousMarkdown, when their rows were measured on another text (moveAnchorsForBodyChange placedOnBefore). */
  anchorsOnPrevious?: readonly AnchorFact[];
  /** The editor's own CodeMirror ChangeSet (toJSON) for this save and its device, if it sent one. Unverified: the anchors use it only if it
   *  turns `previousMarkdown` into `markdown` exactly, the edit log only if it turns `baseMarkdown` into `intendedMarkdown` (services/bodyEdits.ts). */
  bodyChange?: EditorBodyChange;
  /** The text the writer started from, when it said so (an editor save's `base_markdown`): what the edit log names as the version it is based on. */
  baseMarkdown?: string;
  /** The version the writer started from, when it knows it (a collaboration room): the edit log names it as the parent (services/bodyEdits.ts). */
  basedOnVersion?: string;
  /** The text the writer sent, when the server merged it with newer text and stored `markdown` (services/nodeUpdate.ts): the edit log keeps the
   *  writer's edit as it was made. */
  intendedMarkdown?: string;
  /** The versions this write ended, when it is known (services/bodyLineage.ts watchHeldVersions). */
  holds?: Holds;
  /** What the merge `markdown` comes from did not do as one of its sides had it (services/bodyEdits.ts). */
  moveNotes?: readonly MoveNote[];
  /** The server held another text than `baseMarkdown` when it stored this write (services/bodyEdits.ts `overNewer`). */
  overNewer?: boolean;
  /** Anchors that move INTO this note with this change (a child note taken back as a paragraph): each goes on the
   *  one place `text` stands in `markdown` (`at`, or its only occurrence), see adoptAnchorsInto. Runs after the note's own anchors moved. */
  adoptAnchors?: AdoptAnchor[];
  /** The title (and so the slug) changed: the notes linking to the old or
   *  the new name are re-linked (relinkTarget). */
  renamed?: boolean;
  /** The event that changed it (NODE_UPDATED, NODE_RESTORED, …). */
  eventId: string;
  /** Who changed it: inline attributes and frontmatter are re-derived with
   *  this actor's authority. */
  actor: ActorCtx;
  /** Names the dispatcher cascade, e.g. "node.patch.cascade". */
  cascadeLabel: string;
  /** What the backup commit says before the title, e.g. "NODE_UPDATED". */
  backupPrefix: string;
};

/** When a version stands beside the note's stored body: the projection is worked out again, and the text and anchors it shows are returned if they are not the
 *  stored ones. null otherwise. */
async function showOverKeptVersions(workspaceId: string, nodeId: string): Promise<Awaited<ReturnType<typeof shownBlocksOf>>> {
  if ((await versionsBeside(workspaceId, nodeId)).size === 0) return null;
  const worked = (await refreshShownBodies(workspaceId, [nodeId])).get(nodeId);
  return worked?.row && worked.row.kind !== "needs-decision" ? shownBlocksOf(workspaceId, nodeId) : null;
}

/**
 * Call inside the write transaction, right after the body or title UPDATE.
 *
 * In the transaction (commits or rolls back with the write): wikilink edges
 * (the note's own, and after a rename the ones into it), block
 * nodes (services/blockNodes.ts), the anchor id index (noteBlockRefs.ts), block anchors (services/blockAnchors), the backup intent, module content hooks (search embedding,
 * media ownership) and the durable cascade intent. After commit: the
 * dispatcher re-derives inline attributes and frontmatter from the new body.
 */
export async function applyBodyChange(change: BodyChange): Promise<void> {
  const { workspaceId, nodeId, title, markdown, eventId, actor, cascadeLabel, backupPrefix } = change;
  // No path stores a note REST would refuse (services/noteSize.ts); thrown
  // inside the write transaction, so the UPDATE rolls back with it.
  // A write that makes nothing longer passes: the title it did not change and the body it replaced count as held (noteSize.ts),
  // so a note already over a cap can still be written back, by an undo too.
  assertNoteSize({ title, markdown }, change.held ?? { title: change.renamed ? null : title, markdown: change.shownBefore ?? change.previousMarkdown });
  // How the text of this write's version came to be (services/bodyEdits.ts): never fails the save.
  await recordBodyEdits({
    workspaceId, noteId: nodeId, stored: markdown, previous: change.previousMarkdown, base: change.baseMarkdown, basedOn: change.basedOnVersion, intended: change.intendedMarkdown, overNewer: change.overNewer,
    bodyChange: change.bodyChange, system: systemJobOf(actor) !== null, holds: change.holds, moveNotes: change.moveNotes,
  });
  if (change.renamed) await relinkTarget(workspaceId, [nodeId]);
  // What the note shows now, through the one answer (services/shownBody.ts). A write of the body ends every other head of it, so after one the note shows
  // `markdown`. A write that left the body alone (its title, the undo of a title) leaves a merged view standing, and the stored body the caller holds
  // (a `RETURNING *`) is then only the winning head: nothing of the body moved, so no anchor, paragraph row or attribute is written (that would write the
  // merge back as a write, decision sync-merge-is-join point 4), and what is derived is derived from the shown text, as a received bundle does
  // (services/receivedDerivation.ts step 2). The backup keeps the stored body: it is a copy of the unit (stampedMerge/README 「誰讀哪一份」).
  const view = await shownBlocksOf(workspaceId, nodeId);
  if (view && view.markdown !== markdown) {
    await deriveFromBody(workspaceId, nodeId, view.markdown, undefined, view.anchors);
    await enqueueBackup({ workspaceId, nodeId, markdown, message: `${backupPrefix}: ${title}`, triggeredByEventId: eventId });
    await nodeContentCommitted({ workspaceId, nodeId, text: `${title}\n\n${view.markdown}`, triggeredByEventId: eventId, actor, markdown: view.markdown });
    return;
  }
  // Anchors two devices minted for one new paragraph apart (A43): only the heads of the note's anchors unit say so, and this save settles them, so they are read first
  const unit = await readUnit(workspaceId, { table: "note_anchor_places", row: nodeId, field: "places" });
  const twinAnchors = unit ? concurrentTwinAnchors(unit) : [];
  // The anchors first, in the same transaction as the body: a block's identity is its anchor, so the block nodes
  // below read the positions that just followed this change (services/blockAnchors, services/blockNodes.ts).
  if (change.previousMarkdown !== markdown || change.anchorsOnPrevious) {
    await moveAnchorsForBodyChange({
      workspaceId, noteId: nodeId, before: change.previousMarkdown, after: markdown, bodyChange: change.bodyChange,
      cause: { actor, eventId }, placedOnBefore: change.anchorsOnPrevious,
    });
  }
  if (change.adoptAnchors?.length) await adoptAnchorsInto(workspaceId, nodeId, markdown, change.adoptAnchors, { actor, eventId });
  await anchorExcerpts(workspaceId, nodeId, markdown, { actor, eventId });
  // `body`: the text as stored once the task lines are synced (they may save this note again inside this save); what follows takes it, not `markdown`.
  const { retagged, body } = await syncBlockNodes({ workspaceId, noteId: nodeId, markdown, actor, eventId, twinAnchors });
  await linkBlockNodeAnchors({ workspaceId, noteId: nodeId });
  // The derived half, after every replicated write above: the one function a node that takes this body by bundle runs too (services/bodyDerivation.ts).
  await deriveFromBody(workspaceId, nodeId, body, retagged, undefined);
  // A write that left a version standing (migration 325): what the note shows is worked out again over it, here for every writer, and where that is not the
  // stored body the links and paragraph rows follow the shown text, as on a node that takes this write by bundle (services/receivedDerivation.ts).
  const shown = await showOverKeptVersions(workspaceId, nodeId);
  if (shown) await deriveFromBody(workspaceId, nodeId, shown.markdown, undefined, shown.anchors);
  const shownBody = shown?.markdown ?? body;
  // attributes left in two versions follow the text this save settled (in this transaction: a queued derivation writes only a changed value)
  await attributesFollowText({ workspaceId, noteId: nodeId, actor, causeEventId: eventId });
  // which twin task is read with which (tasksStore.ts refreshTwinPairs): this save may have ended the anchors unit's heads, written a pair down or changed which row
  // the text shows; once its paragraph rows are derived
  await refreshTwinPairs(workspaceId);
  await enqueueBackup({ workspaceId, nodeId, markdown: body, message: `${backupPrefix}: ${title}`, triggeredByEventId: eventId });
  await nodeContentCommitted({ workspaceId, nodeId, text: `${title}\n\n${shownBody}`, triggeredByEventId: eventId, actor, markdown: shownBody });
  // Whoever keeps a live copy of this body (the live-editing room, modules/collab) hears of it once this commits: the body as stored, after the task lines.
  // Who is typing where, for an AI about to write beside them (services/typingNow.ts). A person: a temporary session is one too.
  if (eventActorType(actor.type) === "user") personSaved(workspaceId, nodeId, change.previousMarkdown, body);
  announceBodyCommitted({
    workspaceId, nodeId, previousMarkdown: change.previousMarkdown, markdown: body, eventId, bodyChange: body === markdown ? change.bodyChange : undefined,
    ...(actor.type === "agent" ? { byAi: { actorId: actor.id, name: actor.name } } : {}),
  });
  // A system job (spine/systemJobs.ts) holds no authority to write attributes, and what it changes in a body
  // (block markers, services/blockMarkerRepair.ts) is not read by attribute derivation: no cascade for it.
  if (systemJobOf(actor)) return;
  // A session's token is revoked when the session is over, however it ends (finish, cancel, deadline, a new claim; services/agentSessionStore.ts),
  // and work queued under a revoked token is dropped. So a save by one derives here, in the save, under the authority it was made with, and leaves
  // nothing queued. It runs ahead of the note's queue, where an earlier writer's derivation may be waiting: only the values this save added are its
  // own to derive; the others are their writers' turn. If it fails the save stands and the derivation is queued as for anyone else.
  if (actor.tokenScope?.sessionId) {
    // Measured against the stored text alone: a value only the writer's base still had is one this save puts back, so it is this save's.
    const added = change.previousMarkdown === null ? undefined : notGivenBy(change.previousMarkdown);
    try {
      await withSavepoint(() => syncAuthorizedNodeAttributes(workspaceId, nodeId, body, actor, eventId, added));
      return;
    } catch (error) {
      log.warn("bodySideEffects", "attributes not derived inside the save; queued for after commit", { err: error, nodeId, eventId });
    }
  }
  // A crash before the post-commit cascade settles leaves this row for
  // runDispatcherCatchup() to replay.
  await enqueueCascadeIntent({ workspaceId, nodeId, actor, label: cascadeLabel, eventId });
  afterCommit(() => startAfterRequest(() => queueDispatcher(
    { workspaceId, nodeId, actorId: actor.id, label: cascadeLabel, triggerEventId: eventId },
    () => syncQueuedNodeAttributes(workspaceId, nodeId, body, actor, eventId),
  )));
}
