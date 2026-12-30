import { withQuietStamps } from "../spine/stamps.js";
import "./outsideContentRead.js";
import { setRewriteSaver } from "./noteBodyHook.js";
import { savedTasksForNote } from "./savedTasks.js";
import { planTagMatches } from "./blockNodes.js";
import { db } from "../dbKysely.js";
import { withViews } from "./functionRefs.js";
import { moveNotesOfView, anchorsForSaveOver, shownBodiesOf, shownBodyKinds } from "./shownBody.js";
import { appendOrderKey, assertOrderKey, respaceIfTooLong, translateLegacySortOrder } from "./orderKeys.js";
import { isDeepStrictEqual } from "node:util";
import { sql } from "kysely";
import type { z } from "zod";
import { q, event } from "../db.js";
import { sqlIdentifier } from "../sqlText.js";
import type { ActorCtx } from "../types.js";
import type { DraftNode, SavedTasks, ServerNodeRow } from "@onden/contract";
import { sha256Hex, wellFormed } from "../utils.js";
import { assertNoteSize, type HeldNote } from "./noteSize.js";
import { normalizeText, cutToUnits } from "@onden/markdown";
import { mutate } from "../spine/mutate.js";
import { assertAuthority, assertKeepsReaders, recordedDeviceId } from "../spine/authority.js";
import { systemJobOf } from "../spine/systemJobs.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { withIdempotencyClaim } from "../spine/idempotency.js";
import { canReadNode } from "./readPolicy.js";
import { slugForTitle } from "./nodes.js";
import { makeInversePatch, bodyConflictPayload, type BodyConflict } from "./eventLog/index.js";
import { mergeSavedText, movesOfSave } from "./noteMerge/index.js";
import type { MoveNote } from "@onden/contract";
import { putBlob } from "./blobs.js";
import { bodyTextNotInHistory, eventOfVersion, hasVersionList, loadBodyVersion, recordVersion } from "../spine/noteVersions.js";
import { heldTyping, markVersion, type TypingWrite } from "../spine/typingMarks.js";
import { endHeadsOverStoredValue } from "../spine/noteConflicts.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { assertTagNameAvailable, assertTagNameShape } from "./tagHierarchy.js";
import { writeTagIdentity } from "./tagIdentity.js";
import { assertReparent, ReparentError } from "./nodeTree.js";
import { applyBodyChange, type BodyChange } from "./bodySideEffects.js";
import { mayNameBase, watchHeldVersions } from "./bodyLineage.js";
import { noteSaveMerge } from "./bodyShadow/index.js";
import { SHOWN_BODY_VERSION_OF_N } from "./bodyVersionSql.js";
import { retireAnchor, type EditorBodyChange } from "./blockAnchors/index.js";
import type { AdoptAnchor } from "./blockAnchors/index.js";
import { claimUploadedMedia, presentationText } from "./mediaOwners.js";
import { retypeGoverned } from "./attributeChange.js";
import { resolvePatched } from "./patchedValue.js";
import { liveNodeSql } from "../spine/nodeSql.js";
import { TAG_NODE_TYPE } from "@onden/markdown/contract";

export class NodeUpdateError extends Error {
  /** `code`: the stable reason when the refusal came from a coded error (a move's
   *  ReparentError), so the client words it by code, not by this sentence. */
  constructor(message: string, public readonly status: 400 | 404 | 409 | 422, public readonly code?: string) {
    super(message);
    this.name = "NodeUpdateError";
  }
}

/** A save with `onConflict: "refuse"` found lines both writers changed since
 *  the base. Nothing was written; `conflicts` says which lines. */
export class BodyConflictError extends NodeUpdateError {
  constructor(public readonly conflicts: BodyConflict[]) {
    super("body_conflict", 409);
    this.name = "BodyConflictError";
  }
}

export type NodeChanges = Partial<z.infer<typeof DraftNode>>;
type StoredNode = Record<string, unknown> & {
  id: string; title: string; slug: string; markdown: string; node_type: string; source_type: string;
  parent_id: string | null; hidden: boolean; order_key: string;
  presentation: Record<string, unknown> | null;
};

/** Edit exactly the supplied fields. Current policy, merge baseline, parent
 * validation and inverse history are evaluated after acquiring the event lock;
 * state, history, indexes and durable effect intents commit together.
 * baseMarkdown enables disjoint body merges; overlapping edits retain the
 * existing last-writer-wins + BODY_CONFLICT/version-history contract.
 * Ordinary edits cannot change a class tag's policy-bearing identity.
 * A class tag's new title is a tag rename (writeTagIdentity: TAG_UPDATED,
 * `tag-` slug, TagNameShapeError for a name that cannot be a tag).
 * Throws NodeUpdateError for missing/invalid targets, TagNameConflictError for
 * a currently occupied sibling tag name; authority and storage
 * errors propagate. A resolved root operation is committed; when joining an
 * outer transaction it remains subject to that owner's commit/rollback.
 * onConflict "refuse" (with baseMarkdown): lines both writers changed since
 * the base are not resolved either way: nothing is written and
 * BodyConflictError lists them (a person's accepted AI suggestion must never
 * overwrite what they wrote since: services/aiSuggestions.ts).
 * dryRun runs every check under the lock and returns the node as it would be
 * saved (eventId "(dry-run)"); it writes nothing and reserves nothing.
 * A caller saving on someone's behalf (an import update) names the event
 * (`event`) and adds its own writes to the same event and transaction (`within`, before the body's
 * derived state), as createNote takes them.
 *
 * updateNode(ws, id, { markdown }, { actor, baseMarkdown })
 */
export async function updateNode(
  workspaceId: string,
  id: string,
  input: NodeChanges,
  { actor, returnTasks, baseMarkdown, basedOnVersion, markdownPatch, delivery, keepOnConflict, agentRunRevert, onConflict, cursorState, bodyChange, typing, adoptAnchors, retireAnchors, source = "ui", dryRun = false, event, keepUpdatedAt, within, held }: {
    actor: ActorCtx;
    returnTasks?: boolean;
    baseMarkdown?: string;
    /** The body as a patch against the text it was made from (@onden/markdown
     *  textPatch), instead of `input.markdown` + `baseMarkdown`: that text is
     *  the merge base. Resolved under the lock (services/patchedValue.ts). */
    markdownPatch?: unknown;
    keepOnConflict?: NodeChangePlan["keepOnConflict"];
    agentRunRevert?: NodeChangePlan["agentRunRevert"];
    onConflict?: "refuse";
    cursorState?: { anchor: number; head: number };
    /** The editor's CodeMirror ChangeSet (toJSON) for this save and its device: block anchors move with the
     *  ChangeSet when it is shown to turn the stored body into the saved one, else by a line diff
     *  (blockAnchors/mapping.ts); the device is recorded on anchor events. */
    bodyChange?: EditorBodyChange;
    /** The version (key) `baseMarkdown` is, when the writer knows it: a collaboration room on the server knows the version its last save made. The edit
     *  log names it as the version this save is based on when it holds that text (services/bodyEdits.ts, `parent_by = 'editor'`); otherwise it is found by the text. */
    basedOnVersion?: string;
    /** Whose typing the text being saved holds (spine/typingMarks.ts): a live room's store. The version this save mints is marked with it. */
    typing?: readonly TypingWrite[];
    /** A save of typing recorded without a room (services/typingDelivery.ts), instead of `input.markdown` and `baseMarkdown`: judged under the
     *  lock against what the note has taken. A save that only has marks to add still writes a version to hold them. */
    delivery?: () => Promise<{ markdown: string; baseMarkdown: string; typing: readonly TypingWrite[]; marksAreNews: boolean }>;
    /** Anchors of paragraphs that come back into this note as text (收回原文): each is put on the block whose text is
     *  `text` in the saved body, keeping its id, row and links (see applyBodyChange). */
    adoptAnchors?: AdoptAnchor[];
    /** Anchors whose block this save takes out of the note on purpose: only for a task's line leaving it (modules/tasks/placement.ts takeLineOut), not a
     *  way to drop anchors; see NodeChangePlan. */
    retireAnchors?: readonly string[];
    /** Trace origin only; all callers use the same save and effect contract. */
    source?: "ui" | "agent";
    dryRun?: boolean;
    /** The event's ui_context, extra tx_meta and labels, instead of the edit's. */
    event?: { uiContext: string; txMeta?: Record<string, unknown>; cascadeLabel: string; backupPrefix: string };
    /** The save is housekeeping, not an edit: the note keeps its `updated_at`, so "recent" lists do not move. */
    keepUpdatedAt?: boolean;
    within?: NodeChangePlan["within"];
    /** See createNote's `held`. */
    held?: HeldNote;
  },
): Promise<NodeSaveResult> {
  input = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
  // A note named as its own parent goes to the top level (as createNote does with a client-minted id). Resolved here, once, so the
  // check, the place, the stored row and the event all say the same parent: the event is what other nodes replay.
  if (input.parent_id === id) input = { ...input, parent_id: null };
  return saveNodeChange(workspaceId, id, { actor, dryRun, returnTasks }, async (current) => {
    // The plan may run again if the transaction is retried: resolve into locals.
    let planned = { input, baseMarkdown };
    if (markdownPatch !== undefined) {
      if ("markdown" in input || baseMarkdown !== undefined) throw new NodeUpdateError("markdown_patch_with_markdown", 400);
      const { incoming, base } = await resolvePatched(workspaceId, id, current.markdown, markdownPatch);
      planned = { input: { ...input, markdown: incoming }, baseMarkdown: base };
    }
    const delivered = delivery ? await delivery() : null;
    if (delivered) planned = { input: { ...planned.input, markdown: delivered.markdown }, baseMarkdown: delivered.baseMarkdown };
    return {
      ...planned,
      ...(delivered ? { typing: delivered.typing, marksAreNews: delivered.marksAreNews } : { typing }),
      keepOnConflict,
      agentRunRevert,
      onConflict,
      eventType: "NODE_UPDATED",
      // title is always carried (resolved, not just when changed) so a
      // version-event is self-describing: (created_at, actor, title, body_hash)
      // is the full snapshot the events-derived version history needs. The body
      // goes by hash, not value: no reader treats the payload as a body source.
      payload: (({ markdown: _omitBody, ...meta }) => meta)(planned.input),
      txMeta: event ? { ...event.txMeta, ui_context: event.uiContext } : {
        // G5: caret position at moment of save, re-applied on restore.
        ...(cursorState ? { cursor_state: cursorState } : {}),
        ui_context: source === "agent" ? "mcp.tool.updateNode" : "node.patch",
        ...(source === "agent" ? { tool_name: "updateNode", token_id: actor.tokenScope?.tokenId } : {}),
      },
      cascadeLabel: event?.cascadeLabel ?? (source === "agent" ? "mcp.updateNode.cascade" : "node.patch.cascade"),
      backupPrefix: event?.backupPrefix ?? "NODE_UPDATED",
      keepUpdatedAt,
      // the device an editor save names is recorded only for a person or an AI (spine/authority.ts recordedDeviceId)
      bodyChange: bodyChange && { ...bodyChange, device: recordedDeviceId(actor, bodyChange.device) },
      ...(basedOnVersion !== undefined ? { basedOnVersion } : {}),
      adoptAnchors,
      retireAnchors,
      within,
      held,
    };
  });
}

/** Put a saved version's body (and, when `restoreTitle`, its title) back on the note: the same save as
 * an edit (current policy, slug, tag-name check, inverse history, derived
 * state), recorded as NODE_RESTORED { version_id (the number of the event that recorded the version, when this node has one), title, body_hash } so the
 * restore is itself a version and can be undone (eventRestore treats it like
 * NODE_UPDATED). The version is looked up only after the note's write check:
 * a caller who may not edit the note learns nothing about its history.
 * Throws NodeUpdateError 404 for a missing note or version; the rest as
 * updateNode.
 *
 * `restoreTitle` defaults to true: a caller that names no choice (an old
 * client) keeps the behaviour from before the title became a separate choice.
 * With false the note keeps its title and slug, and the restore event records
 * the title the note has, not the version's.
 *
 * restoreNodeVersion(ws, nodeId, versionKeyOrEventId, { actor, restoreTitle? })
 *   A note's version is named by its key (the `id` of GET /api/nodes/:id/versions); the number of an event of this node still works for one
 *   release (history-replication proposal §5, owner decision 8) and is looked up through note_version_events.
 */
export async function restoreNodeVersion(
  workspaceId: string,
  id: string,
  versionId: string,
  { actor, restoreTitle = true }: { actor: ActorCtx; restoreTitle?: boolean },
): Promise<NodeSaveResult> {
  return saveNodeChange(workspaceId, id, { actor, dryRun: false }, async (current) => {
    // A version of a note, a board or a tag's description is a row of its version list, named by its key (or, from an older client, by the number
    // of an event of this node: note_version_events says which version it recorded). A system note has no version rows and still names an
    // event (any body_hash-carrying event of the note), as before (services/history/noteVersions.ts, the last section).
    const stored = await hasVersionList(workspaceId, id);
    let version: { key: string; title: string | null; markdown: string } | null;
    if (stored) version = await loadBodyVersion(workspaceId, id, versionId);
    else {
      if (!/^\d{1,18}$/.test(versionId)) throw new NodeUpdateError("version not found", 404);
      const saved = (await q<{ title: string; markdown: string }>(
        `SELECT (e.payload->>'title') AS title, b.content AS markdown
           FROM domain_events e
           JOIN blobs b ON b.hash = e.payload->>'body_hash'
          WHERE e.id = $1::bigint AND e.target_id = $2 AND e.workspace_id = $3
            AND e.payload ? 'body_hash'`,
        [versionId, id, workspaceId],
      )).rows[0];
      version = saved ? { key: versionId, ...saved } : null;
    }
    if (!version) throw new NodeUpdateError("version not found", 404);
    // What the restore event names: the number of the event that recorded the version, when this node has one (a version made on another
    // device has none; the new version's restored_from still names it).
    const versionEvent = stored ? await eventOfVersion(id, "body", version.key) : versionId;
    return {
      // An unchanged title is not rewritten, so the slug stays put and the
      // inverse holds only the body (the pre-W35 restore's history shape).
      input: { markdown: version.markdown, ...(restoreTitle && version.title && version.title !== current.title ? { title: version.title } : {}) },
      eventType: "NODE_RESTORED",
      // The title the note ends up with: the version's when it comes back, else the one it has. Stated here because the
      // save's own title is not the new one for a tag (its rename is written apart).
      payload: { ...(versionEvent ? { version_id: versionEvent } : {}), title: restoreTitle && version.title ? version.title : current.title },
      txMeta: { ui_context: "node.version.restore" },
      restoredFrom: stored ? version.key : null, // a system note has no versions
      cascadeLabel: "node.version.restore.cascade",
      backupPrefix: "NODE_RESTORED",
    };
  });
}

/** The saved (or, dry run, would-be) row, its event, and the lines a
 *  three-way merge could not combine: there the body holds this writer's
 *  text and BODY_CONFLICT (the inbox) keeps the other writer's.
 *  `bodyVersion`: which version of the note's text the row's `markdown` is (null: none, e.g. two heads shown merged; absent: a dry run), so the writer's
 *  next save can name the version it is based on (services/bodyEdits.ts). */
export type NodeSaveResult =
  | { node: Record<string, unknown>; eventId: string; bodyConflicts: BodyConflict[]; bodyVersion?: string | null; savedTasks?: SavedTasks; noop?: undefined }
  /** Every supplied field already held its value: nothing was written, no event
   *  exists for it, and `node` is the row as it is. */
  | { node: Record<string, unknown>; eventId: null; bodyConflicts: []; bodyVersion?: string | null; noop: true };

/** A save that adds its own writes (`within`) is never a noop. */
export function writtenSave(saved: NodeSaveResult): Extract<NodeSaveResult, { eventId: string }> {
  if (saved.noop) throw new Error("a save with its own writes cannot be a noop");
  return saved;
}

/** The version of the text the note shows now (the text the editor loads, services/shownBody.ts), the newest holding exactly that text; null when it is none
 *  (two heads shown merged, a note with no version list). What a save's answer tells the editor to base its next save on. Under the save's own write check. */
async function shownBodyVersion(workspaceId: string, noteId: string): Promise<string | null> {
  const row = (await sql<{ v: string | null }>`
    SELECT ${sql.raw(SHOWN_BODY_VERSION_OF_N)} AS v FROM content_nodes n
     WHERE n.workspace_id = ${workspaceId}::uuid AND n.id = ${noteId}::uuid`.execute(db)).rows[0];
  return row?.v ?? null;
}

/** The supplied fields whose value differs from the stored row. `body` is the
 *  text the save would store (after the merge and the added `^id`s). Titles
 *  compare in NFC (D58), as the save stores them. */
function differingKeys(oldRow: StoredNode, nodeInput: NodeChanges, body: string): string[] {
  const old = oldRow as Record<string, unknown>;
  return Object.keys(nodeInput).filter((key) => {
    const value = (nodeInput as Record<string, unknown>)[key];
    switch (key) {
      case "markdown": return body !== (oldRow.markdown ?? "");
      case "title": return normalizeText(String(value)) !== normalizeText(oldRow.title);
      case "parent_id": return (value ?? null) !== (oldRow.parent_id ?? null);
      case "hidden": return (value ?? false) !== (oldRow.hidden ?? false);
      case "order_key": return value !== oldRow.order_key;
      case "presentation": return !isDeepStrictEqual(value ?? null, oldRow.presentation ?? null);
      default: return value !== old[key];
    }
  });
}

/** The input with its place as a key: the one the caller sent (checked), an older client's `sort_order` translated, and
 *  for a move to another parent with no place named, last under the new parent. */
async function withOrderKey(workspaceId: string, oldRow: StoredNode, input: NodeChanges): Promise<NodeChanges> {
  const { sort_order: legacy, ...rest } = input;
  const parentId = "parent_id" in rest ? (rest.parent_id ?? null) : (oldRow.parent_id ?? null);
  if (rest.order_key !== undefined) { assertOrderKey(rest.order_key); return rest; }
  if (legacy !== undefined) return { ...rest, order_key: await translateLegacySortOrder("content_nodes", workspaceId, parentId, oldRow.id, legacy) };
  if (parentId !== (oldRow.parent_id ?? null)) return { ...rest, order_key: await appendOrderKey("content_nodes", workspaceId, parentId) };
  return rest;
}

/** What one save writes and how it is recorded, decided from the row read
 *  under the event lock (an edit ignores it; a restore compares the title). */
type NodeChangePlan = {
  input: NodeChanges;
  baseMarkdown?: string;
  /** Which side keeps a line both changed when baseMarkdown merges. Default
   *  "incoming": the text being saved. "current": the note's text stays and
   *  the saved text is what BODY_CONFLICT keeps (an undo must not overwrite
   *  what a person wrote since). */
  keepOnConflict?: "incoming" | "current";
  /** The undo or redo of an AI run: baseMarkdown merges paragraph by paragraph (noteMerge/undo.ts), keeping what the note holds. One that would
   *  change nothing but conflicts throws NodeUpdateError 409 `agent_run_mixed`. */
  agentRunRevert?: boolean;
  /** "refuse": a conflicting merge throws BodyConflictError instead of choosing a side. */
  onConflict?: "refuse";
  eventType: "NODE_UPDATED" | "NODE_RESTORED";
  /** The version_key a restore puts back (spine/noteVersions.ts), when this node knows it. */
  restoredFrom?: string | null;
  /** Event payload; title (resolved) and body_hash are added. */
  payload: Record<string, unknown>;
  /** Added to the inverse_patch / prev_field_values every save records. */
  txMeta: Record<string, unknown>;
  cascadeLabel: string;
  backupPrefix: string;
  keepUpdatedAt?: boolean;
  bodyChange?: EditorBodyChange;
  /** See updateNode's `basedOnVersion`. */
  basedOnVersion?: string;
  /** See updateNode's `typing`. */
  typing?: readonly TypingWrite[];
  /** `typing` says something the note's marks do not: a version is made to hold it, whether or not the text changed. */
  marksAreNews?: boolean;
  adoptAnchors?: AdoptAnchor[];
  /** Anchors whose block this save takes out on purpose: each is `lost` with no guess (blockAnchors retireAnchor), written by this save under its stamp.
   *  Retired before the anchors move, so a valid anchor of the removed block does not collapse onto the spot it left and claim the next block there (an
   *  indented child item, which would lose its own anchor and task link); over a merged view it is left out of the anchors placed on the shown text for the
   *  same reason. Retired again after, because the move turns a lost anchor into a "maybe" guessing at a block that reads alike. Part of the save, never a
   *  write of its own before it: while the note's anchors unit holds two heads, only the person's save that ends them may write it (#2370). */
  retireAnchors?: readonly string[];
  /** The caller's own writes in this event's transaction, after the node's
   *  row and before its body's derived state. */
  within?: (ctx: { nodeId: string; eventId: string }) => Promise<void>;
  /** See createNote's `held`. */
  held?: HeldNote;
};

/** The columns of a note's row that a save or an undo writes (the column
 *  names are these literals, never request text). */
export type NodeColumns = Partial<{
  title: string; slug: string; markdown: string; node_type: string;
  parent_id: string | null; hidden: boolean; order_key: string; presentation: Record<string, unknown> | null;
}>;
/** The columns applyNodeColumns writes (its SET is built from them; test/carriedColumns.integration.test.ts reads this list as the file's writes). */
const NODE_COLUMNS = ["title", "slug", "markdown", "node_type", "parent_id", "hidden", "order_key", "presentation"] as const;

/** The one write of a note's row, shared by the ordinary save (saveNodeChange)
 *  and the event-history undo (eventRestore/restore.ts), so what rides on a
 *  column follows it from either: only the supplied columns are written; a tag
 *  that moved to another parent retypes its notes' values (D94); a page design
 *  claims the uploads no note owns yet (services/mediaOwners.ts). The caller
 *  decides what a column becomes (an NFC title, the slug that follows a title,
 *  the previous value of an undo), holds the event lock and records the event.
 *  `touchUpdatedAt` false keeps "modified" (a reorder, housekeeping saves).
 *  Returns the stored row. The visibility hook and the body's derived state
 *  stay with the caller.
 *
 *  applyNodeColumns(ws, id, { title, slug }, { before: { isTag, parentId }, touchUpdatedAt: true }) */
/** A hidden note made an ordinary one (shown again) reaches the website at the next publish of a space that publishes, and has no inverse a
 *  session's write records: never a temporary session's, by any path (spine/authority.ts assertKeepsReaders; PR #1856 rounds 5–6). The one
 *  check of "hidden goes true → false" on a save: applyNodeColumns (a save, PATCH /api/nodes/:id, and the restore of a NODE_UPDATED) calls it.
 *  promoteNode (POST /api/nodes/:id/promote), the explicit "show it", refuses a session outright; nothing else writes `hidden = false`. */
async function assertMayShowHidden(actor: ActorCtx, workspaceId: string, id: string): Promise<void> {
  const row = await db.selectFrom("content_nodes").select("hidden").where("workspace_id", "=", workspaceId).where("id", "=", id).executeTakeFirst();
  if (row?.hidden) assertKeepsReaders(actor);
}

export async function applyNodeColumns(
  workspaceId: string,
  id: string,
  columns: NodeColumns,
  { before, touchUpdatedAt, actor }: { before: { isTag: boolean; parentId: string | null }; touchUpdatedAt: boolean; actor: ActorCtx },
): Promise<ServerNodeRow> {
  if ("hidden" in columns && !columns.hidden) await assertMayShowHidden(actor, workspaceId, id);
  const sets: string[] = [];
  const vals: unknown[] = [workspaceId, id];
  for (const column of NODE_COLUMNS) {
    if (!(column in columns)) continue;
    vals.push(columns[column]);
    sets.push(`${sqlIdentifier(column)} = $${vals.length}`);
  }
  // A save that keeps `updated_at` says so in the stamps it writes (withQuietStamps)
  const write = () => q<ServerNodeRow>(
    `UPDATE content_nodes
     SET ${(touchUpdatedAt ? [...sets, "updated_at = now()"] : sets).join(", ")}
     WHERE workspace_id = $1 AND id = $2
     RETURNING *`,
    vals,
  );
  // A moved tag is no longer found by the path its paragraphs wrote (a save, or the undo of a move).
  const moved = before.isTag && "parent_id" in columns && (columns.parent_id ?? null) !== before.parentId;
  const keepParagraphs = moved ? await planTagMatches(workspaceId, [id]) : null;
  const r = touchUpdatedAt ? await write() : await withQuietStamps(write);
  await keepParagraphs?.();
  if (moved) {
    await retypeGoverned(workspaceId, { tagIds: [id] });
  }
  if ("presentation" in columns) await claimUploadedMedia(workspaceId, id, presentationText(columns.presentation));
  let written = r.rows[0]!;
  // A key that grew past the length limit: this group gets fresh keys now, inside this write (one stamp).
  if (columns.order_key !== undefined && await respaceIfTooLong("content_nodes", workspaceId, columns.parent_id !== undefined ? columns.parent_id : before.parentId, columns.order_key, { actor, nodeId: id })) {
    written = { ...written, ...(await db.selectFrom("content_nodes").select(["order_key", "order_stamp"]).where("id", "=", id).executeTakeFirstOrThrow()) };
  }
  return written;
}

/** What a write over the shown text says of itself, for its change record. `body`: the body it sends (null: none). `editor`: the text the writer's editor
 *  started from (`base_markdown`, undefined when the write does not say) and whether the server's merge with newer text left conflicts; absent: the write was
 *  worked out from the shown text itself (an undo). */
type ShownWrite = { body: string | null; editor?: { base: string | undefined; conflicted: boolean } };

/** The one way a write of a note's body takes over from the text the note shows: a save, a version restore and an undo (eventRestore/restore.ts).
 *  While the body holds two heads the shown text is their merge and the stored body only the winning head: a write worked out from the stored one drops the
 *  other devices' words, and over a merged view ends the heads that held them (migration 325).
 *  Under the event lock, in one transaction: call this, then `beforeWrite` once the write is going ahead, then the `writing` it returns once the body to
 *  send is known (both before the row is written, so while the heads still stand), then the `settle` that returns after the row is written. What the change
 *  record says the write was made from and holds comes from here (`baseHash`, and `settle`'s `derive`), so no writer works it out itself. */
export async function replaceShownBody(workspaceId: string, id: string, stored: string) {
  const viewText = (await shownBodiesOf(workspaceId, [id])).get(id); // set while the body holds two heads
  const shown = viewText ?? stored;
  // a save over the view stores its merge: what that did not do as one side had it goes with the version
  const viewNotes = viewText === undefined ? [] : await moveNotesOfView(id);
  return {
    viewText,
    /** The body the write replaces: what the merge base, the no-op test and the undo patch compare against. */
    shown,
    /** `placesAnchors`: false only for a write that neither sends the body nor moves anchors from the shown text (an undo without a body): anchors that
     *  cannot be placed there must not refuse it. */
    async beforeWrite({ placesAnchors }: { placesAnchors: boolean }) {
      // The anchors were measured on the stored body (the winning head): over a merged view they are first placed on the shown text, now, while the heads they
      // are worked out from still stand. When they cannot be placed there, the stored body's move by the line diff (when they hold every anchor), or the write
      // is refused (ShownViewUnplaceable): never no anchors, which would lose every one (its paragraph rows hidden, a task line's task sent to the trash).
      const onShown = placesAnchors && shown !== stored ? await anchorsForSaveOver(workspaceId, id, shown) : null;
      return async function writing({ body: sent, editor }: ShownWrite) {
        const from = editor ? editor.base : shown;
        const holding = sent === null ? null : await watchHeldVersions(workspaceId, id,
          { base: from, replaced: shown, stored: sent, overView: viewText !== undefined, conflicted: editor?.conflicted ?? false });
        const madeFrom = sent === null ? undefined : from;
        return {
          /** For the event: the text this write was made from (undefined: the write does not say, or sends no body). */
          baseHash: madeFrom === undefined ? undefined : sha256Hex(madeFrom),
          /** `body`: the body the row now holds; `derive` (null: neither text nor title moved) is the writer's own call of applyBodyChange
           *  (services/bodySideEffects.ts), with what it records and moves the anchors from. */
          async settle({ body, derive, retireAnchors }: {
            body: string; retireAnchors?: readonly string[];
            derive: ((made: Pick<BodyChange, "previousMarkdown" | "shownBefore" | "anchorsOnPrevious" | "baseMarkdown" | "holds" | "moveNotes">) => Promise<void>) | null;
          }): Promise<void> {
            // A write over a merged view whose text is exactly the stored body (the winning head's: the person took out what only the other head had) writes a value
            // already stored, so no stamp: the body unit is written again by this write, so its heads end as any write over the view ends them (before the body's
            // derived state, which then reads the stored text as shown; spine/noteConflicts.ts endHeadsOverStoredValue). The anchors unit is ended after the move.
            // a write over the view sends the body and the view was showing more than the stored text; a change of the title alone leaves the view standing
            const overView = sent !== null && shown !== stored;
            if (overView && body === stored) await endHeadsOverStoredValue(workspaceId, id, "body");
            const retired = new Set(retireAnchors ?? []);
            for (const anchorId of retired) await retireAnchor(workspaceId, id, anchorId);
            // asked here: the heads this write ends are ended, and the change record is not written yet
            const holds = await holding?.();
            // over a merged view the anchors are first placed on the shown text (the merge core's mergeAnchors), then moved with the edit made on it
            await derive?.({
              ...(onShown !== null && "placed" in onShown
                ? { previousMarkdown: shown, anchorsOnPrevious: onShown.placed.filter((a) => !retired.has(a.anchorId)) }
                : { previousMarkdown: stored }),
              shownBefore: shown,
              ...(madeFrom !== undefined ? { baseMarkdown: madeFrom } : {}),
              ...(holds ? { holds } : {}),
              ...(sent !== null && viewNotes.length > 0 ? { moveNotes: viewNotes } : {}),
            });
            for (const anchorId of retired) await retireAnchor(workspaceId, id, anchorId);
            // Over a merged view the anchors move from the shown text onto the written one; when that lands on exactly the places already stored, the move writes
            // nothing (note_anchor_places_write writes only a different value), so the anchors unit is written again by this write, or its heads stay and the note
            // is listed as two versions of one text. Nothing is written when the move already ended them.
            if (overView) await endHeadsOverStoredValue(workspaceId, id, "anchors");
          },
        };
      };
    },
  };
}

/** The one save path behind updateNode and restoreNodeVersion. */
async function saveNodeChange(
  workspaceId: string,
  id: string,
  { actor: authenticated, dryRun, returnTasks }: { actor: ActorCtx; dryRun: boolean; returnTasks?: boolean },
  plan: (current: StoredNode) => Promise<NodeChangePlan>,
): Promise<NodeSaveResult> {
  return withIdempotencyClaim(workspaceId, (claim) => withEventTransaction(workspaceId, async () => {
    // A system job (spine/systemJobs.ts) has no row in `actors` to reload; it holds only `system` authority.
    const fromSystemJob = systemJobOf(authenticated) !== null;
    const actor = fromSystemJob ? authenticated : await resolveCurrentActor(authenticated, workspaceId);
    const writeAuthority = fromSystemJob ? { kind: "system" } as const : { kind: "node", nodeId: id, op: "write_node" } as const;
    const current = await q<StoredNode>(
      `SELECT * FROM content_nodes WHERE workspace_id = $1 AND id = $2 AND ${liveNodeSql()} FOR UPDATE`,
      [workspaceId, id],
    );
    if (!current.rows[0]) throw new NodeUpdateError("node not found", 404);
    const stored = await withViews(workspaceId, current.rows[0]);
    // The body a save replaces is the text the note SHOWS (services/shownBody.ts): the editor loaded that text, and the save is an ordinary write: the heads
    // whose words were in it end, the others stay (migration 325).
    const storedBody = (stored.markdown as string) ?? "";
    const replaced = await replaceShownBody(workspaceId, id, storedBody);
    const writing = await replaced.beforeWrite({ placesAnchors: true });
    const oldRow: StoredNode = { ...stored, markdown: replaced.shown };
    const { viewText } = replaced;
    await assertAuthority(actor, writeAuthority);
    const { input: sent, baseMarkdown: sentBase, ...record } = await plan(oldRow);
    // Half a character pair is stored as U+FFFD: the sent text and its base are made so here, before anything compares them with what is stored (a merge would
    // otherwise read the writer's own stored line as another's change and repeat it).
    const planned = typeof sent.markdown === "string" ? { ...sent, markdown: wellFormed(sent.markdown) } : sent;
    const baseMarkdown = sentBase === undefined ? undefined : wellFormed(sentBase);
    // Titles are stored in NFC (D58), as createNote stores them.
    const named = planned.title != null ? { ...planned, title: normalizeText(planned.title) } : planned;
    // A note's source (manual / rss / ai / system) is written only when the note is made, and its creation carries it to the person's other devices
    // (migration 254): a save that changes it is refused, one that repeats it changes nothing.
    const { source_type: sourceType, ...input } = await withOrderKey(workspaceId, oldRow, named);
    if (sourceType !== undefined && sourceType !== oldRow.source_type) {
      throw new NodeUpdateError("a note's source is set when the note is made", 422);
    }
    // A tag's identity activates policies on its members. Ordinary note editing
    // cannot disable those policies, even for admins; schema administration owns it.
    if (oldRow.node_type === TAG_NODE_TYPE && input.node_type !== undefined) {
      throw new NodeUpdateError("tag identity cannot be changed through a node edit", 422);
    }
    // A tag's title is its name. Renaming it is the tag's own write
    // (services/tagIdentity.ts: TAG_UPDATED, the `tag-` slug, an undo that puts
    // both back), the same as PATCH /api/tags/:id, never a NODE_UPDATED title.
    // The edit's other fields are saved here first; an unchanged title is dropped.
    const isTag = oldRow.node_type === TAG_NODE_TYPE;
    // Compared in NFC (D58): a save that re-sends a tag's title stored
    // decomposed before D58 is no rename.
    const tagRename = isTag && input.title !== undefined && input.title !== normalizeText(oldRow.title) ? input.title : null;
    const nodeInput: NodeChanges = isTag ? (({ title: _name, ...rest }) => rest)(input) : input;
    const changedKeys = Object.keys(nodeInput);
    const next = { ...oldRow, ...nodeInput, title: nodeInput.title ?? oldRow.title };
    const nextParentId = "parent_id" in nodeInput ? (nodeInput.parent_id ?? null) : (oldRow.parent_id ?? null);
    const nextHidden = "hidden" in nodeInput ? (nodeInput.hidden ?? false) : (oldRow.hidden ?? false);
    // Only a tag can be hidden (the user's decision, D104): a note is trashed
    // or kept private, never hidden. Showing a note again stays allowed, and
    // a row already hidden (system machinery: task nodes, Site Config) may
    // re-send its flag unchanged.
    if (!isTag && nextHidden && !(oldRow.hidden ?? false)) {
      throw new NodeUpdateError("only_tags_can_be_hidden", 400);
    }
    const nextOrderKey = "order_key" in nodeInput ? nodeInput.order_key! : oldRow.order_key;
    const nextPresentation = "presentation" in nodeInput ? (nodeInput.presentation ?? null) : (oldRow.presentation ?? null);
    // Only recalculate slug when title actually changes to avoid concurrent-PATCH race conditions.
    // Every autosave re-sends the title, so "changes" is compared in NFC (D58):
    // an unchanged title keeps the slug an older slug rule gave it.
    const titleChanged = "title" in nodeInput && next.title !== normalizeText(oldRow.title);
    const nextSlug = titleChanged ? await slugForTitle(workspaceId, oldRow, next.title) : oldRow.slug;

    const isContentUpdate = changedKeys.some((k) => k === "title" || k === "markdown");
    // A position among siblings (D64) is not an edit of the note: it keeps its
    // updated_at ("modified", the site's dates, recent lists) and its event
    // carries no body_hash, so it is no version in the note's history. The event
    // still syncs the move and undoes it (prev_field_values).
    const positionOnly = changedKeys.length > 0 && changedKeys.every((k) => k === "order_key");

    // Capture the actual predecessor under the event lock: both merge and undo
    // must describe the state this write replaces, including earlier queued edits.
    const oldBody = (oldRow.markdown as string) ?? "";
    let newBody = "markdown" in nodeInput ? ((nodeInput.markdown as string) ?? oldBody) : oldBody;
    // Concurrent-edit merge (services/noteMerge, paragraph by paragraph). When the client supplies the body it BASED its edit on and the
    // server has moved since, both writers' changes to different paragraphs, or to different lines of one, land.
    // Lines both changed differently are conflicts: the merged body keeps this
    // writer's text there, and BODY_CONFLICT keeps the other writer's text so
    // the inbox can offer it back.
    let bodyConflicts: BodyConflict[] = [];
    let mergeNotes: readonly MoveNote[] = [];
    // The text the writer sent, when the merge below stores another one: the edit log keeps the writer's edit as made (services/bodyEdits.ts).
    let writerSent: string | undefined;
    // The server held newer text than the writer's base: a server merge whatever it gave, and the edit log says so (also the writer's text winning whole).
    const overNewer = "markdown" in nodeInput && baseMarkdown !== undefined && oldBody !== baseMarkdown;
    // Both sides changed the text: the shadow mode replays this merge later (services/bodyShadow). An undo or a restore is not counted.
    let shadowed: Omit<Parameters<typeof noteSaveMerge>[1], "writerKey"> | null = null;
    if (
      "markdown" in nodeInput && baseMarkdown !== undefined &&
      oldBody !== baseMarkdown && oldBody !== newBody
    ) {
      const bothWrote = newBody !== baseMarkdown && record.eventType === "NODE_UPDATED" && !record.agentRunRevert;
      // incoming === base (a title-only save re-sends the body it started
      // from) merges to the server's body: skipping it wrote the stale body back.
      const { merged, conflicts, moveNotes = [] } = mergeSavedText(baseMarkdown, newBody, oldBody,
        { by: record.agentRunRevert ? "run" : "person", keep: record.keepOnConflict,
          moves: record.agentRunRevert ? undefined : await movesOfSave(id, baseMarkdown, newBody, oldBody, record.bodyChange?.moves) });
      if (record.onConflict === "refuse" && conflicts.length > 0) throw new BodyConflictError(conflicts);
      if (merged !== newBody) writerSent = newBody;
      newBody = merged;
      next.markdown = merged;
      bodyConflicts = conflicts;
      mergeNotes = moveNotes;
      if (bothWrote) shadowed = { baseHash: sha256Hex(baseMarkdown), headHash: sha256Hex(oldBody), conflict: conflicts.length > 0 };
    }
    // An undo or redo of an AI run that would change nothing, every paragraph of it being mixed with what the note holds, is no undo: refused, so it
    // is not recorded as one (which a redo would then put back over the text still there).
    if (record.agentRunRevert && bodyConflicts.length > 0 && newBody === oldBody) throw new NodeUpdateError("the run's change is mixed with later edits", 409, "agent_run_mixed");
    // asked here too, not only as the body is stored: a dry run stores nothing
    if ("markdown" in nodeInput) assertNoteSize({ markdown: newBody }, record.held ?? { markdown: oldBody });
    // The base the EVENT names, which is what lets two heads be joined without asking: the base sent, but not where what is stored does not carry every
    // line of it the writer kept (services/bodyLineage.ts mayNameBase; a cleanly merged view shows both versions): then the event names the note's last body
    // event instead (db.ts) and the two versions just stay two. The change record below is told the base sent, as it is: it says which versions the writer
    // saw, and choosing between two of them needs that. A base that is what the note holds now needs no question: what is stored is what the writer sent.
    const namedBase = viewText !== undefined && baseMarkdown !== undefined && "markdown" in nodeInput && newBody !== baseMarkdown && baseMarkdown !== oldBody
      && (await shownBodyKinds(workspaceId, [id])).get(id) !== "merged" && !(await mayNameBase(id, baseMarkdown, writerSent ?? newBody, newBody))
      ? undefined : baseMarkdown;
    // for its change record: asked now, while the heads still stand
    const written = await writing({ body: "markdown" in nodeInput ? newBody : null, editor: { base: baseMarkdown, conflicted: bodyConflicts.length > 0 } });
    // History keeps every word: the text this writer sent is a version of its own when the merge stores another one and no version holds it yet,
    // whatever the merge made of it. An unchanged base re-sent wrote nothing, and an undo's text ("current") is one history already held.
    const sentAlone = writerSent !== undefined && writerSent !== baseMarkdown && record.keepOnConflict !== "current"
      && await bodyTextNotInHistory(workspaceId, id, sha256Hex(writerSent)) ? writerSent : null;
    // Nothing to save: the note already holds every field sent (typed and typed
    // back, a rename to the same name, a move to where it is). No event, so no
    // history point; the idempotency key is still claimed so a retry of this
    // request is a replay, not a second look at a note that may have moved on.
    // Not when the caller adds its own writes to this event (`within`), nor when
    // the merge left conflicts: BODY_CONFLICT keeps the text the body now lacks,
    // nor when history does not have the text the writer sent.
    const changed = differingKeys(oldRow, nodeInput, newBody);
    if (!dryRun && tagRename === null && changed.length === 0 && bodyConflicts.length === 0 && !record.within && sentAlone === null && !record.marksAreNews) {
      await claim();
      if (shadowed) await noteSaveMerge(id, { ...shadowed, writerKey: null });
      return { node: oldRow, eventId: null, bodyConflicts: [], noop: true, bodyVersion: await shownBodyVersion(workspaceId, id) };
    }
    const inversePatch = "markdown" in nodeInput ? makeInversePatch(oldBody, newBody) : "";
    const prevFieldValues: Record<string, unknown> = {};
    for (const k of changedKeys) {
      if (k === "markdown") continue; // markdown's inverse is the patch above
      prevFieldValues[k] = (oldRow as Record<string, unknown>)[k];
    }

    if (tagRename !== null) assertTagNameShape(tagRename);
    if (nextParentId !== (oldRow.parent_id ?? null)) {
      // A move: placement, space, kind, cycle, tag name and field clash, the
      // rules every move shares (nodeTree.assertReparent), under the new name
      // when the tag is renamed in the same save.
      try {
        await assertReparent(workspaceId, { id, node_type: next.node_type, title: tagRename ?? oldRow.title, parent_id: oldRow.parent_id ?? null }, nextParentId, actor);
      } catch (error) {
        if (error instanceof ReparentError) throw new NodeUpdateError(error.message, error.status, error.code);
        throw error;
      }
    } else if (tagRename !== null) {
      await assertTagNameAvailable(workspaceId, id, { title: tagRename, parentId: nextParentId });
    }
    if (dryRun) {
      const renamed = tagRename !== null ? { title: tagRename, slug: await slugForTitle(workspaceId, oldRow, tagRename) } : { slug: nextSlug };
      return { node: { ...next, ...renamed, markdown: newBody, parent_id: nextParentId }, eventId: "(dry-run)", bodyConflicts };
    }
    // events->hash->blobs: content-address the post-edit body; the event carries
    // body_hash, the single retained copy of this version's content.
    await claim();
    // Only a change of the text or the title is a version (carries body_hash):
    // a move, a hidden flag, a page design or a position changes neither.
    const bodyHash = changed.some((k) => k === "markdown" || k === "title") || sentAlone !== null || record.marksAreNews
      ? await putBlob(newBody) : null;
    const sentHash = sentAlone === null ? null : await putBlob(sentAlone);
    // An undo that keeps the note's text where both changed (keepOnConflict "current") leaves out lines of the text it was putting back:
    // that text is set aside as a version of its own (review of PR #1935 round 1, point 10). When the incoming text wins, what the inbox
    // offers back is the body this save replaces, which is already a version.
    const setAsideHash = bodyConflicts.length > 0 && record.keepOnConflict === "current" && typeof nodeInput.markdown === "string"
      ? await putBlob(nodeInput.markdown) : null;
    // The event (NODE_UPDATED / NODE_RESTORED) + the UPDATE + the in-tx sync are one atomic,
    // attributed unit through the spine. A reparent stays inside the note's
    // space (a parent in another space is refused above), so nobody's readable
    // set moves: no membership epoch bump.
    // A tag rename alone records only its TAG_UPDATED (below).
    const result = tagRename !== null && changedKeys.length === 0 ? null : await mutate<{ node: Record<string, unknown>; eventId: string; bodyVersion: string | null }>({
      actor,
      workspaceId,
      authority: writeAuthority,
      // Hiding or showing a note moves who may see it (the website).
      visibilityChanged: nextHidden !== (oldRow.hidden ?? false) ? [id] : undefined,
      event: {
        type: record.eventType,
        targetType: "node",
        targetId: id,
        // The forward value of the place is the key (an older client's integer became one above): restores compare against it.
        payload: { title: next.title, ...(({ sort_order: _legacyPlace, ...rest }) => rest)(record.payload), ...("order_key" in nodeInput ? { order_key: nextOrderKey } : {}), ...(bodyHash !== null ? { body_hash: bodyHash } : {}) },
        txMeta: { inverse_patch: inversePatch, prev_field_values: prevFieldValues, ...record.txMeta },
        // The body the editor started from; without one the write is based on the body it replaced.
        ...(bodyHash !== null && namedBase !== undefined ? { baseHash: sha256Hex(namedBase) } : {}),
      },
      apply: async ({ eventId }) => {
        // PATCH changes only explicitly supplied columns; other fields retain
        // the state read inside this transaction.
        const updated = await withViews(workspaceId, await applyNodeColumns(workspaceId, id, {
          ...("title" in nodeInput ? { title: next.title, slug: nextSlug } : {}),
          ...("markdown" in nodeInput ? { markdown: next.markdown as string } : {}),
          ...("node_type" in nodeInput ? { node_type: next.node_type } : {}),
          ...("parent_id" in nodeInput ? { parent_id: nextParentId } : {}),
          ...("hidden" in nodeInput ? { hidden: nextHidden } : {}),
          ...("order_key" in nodeInput ? { order_key: nextOrderKey } : {}),
          ...("presentation" in nodeInput ? { presentation: nextPresentation } : {}),
        }, { before: { isTag, parentId: oldRow.parent_id ?? null }, touchUpdatedAt: !(positionOnly || record.keepUpdatedAt || ((sentAlone !== null || record.marksAreNews) && changed.length === 0)), actor }));
        // The save's version (spine/noteVersions.ts): minted here, checked at commit. The text set aside is a version even when the note's
        // own text did not change (the merge kept all of it).
        let lastKey: string | null = null;
        if (setAsideHash !== null) {
          lastKey = await recordVersion({ workspaceId, noteId: id, unit: "body", contentHash: setAsideHash, kind: "set_aside", title: next.title });
        }
        // Before the note's own version, which stays the latest one (minted again even when the merge changed nothing).
        if (sentHash !== null) {
          lastKey = await recordVersion({ workspaceId, noteId: id, unit: "body", contentHash: sentHash, kind: "updated", title: next.title });
        }
        let madeVersion: string | null = null;
        if (bodyHash !== null) {
          madeVersion = await recordVersion({
            workspaceId, noteId: id, unit: "body", contentHash: bodyHash, kind: record.eventType === "NODE_RESTORED" ? "restored" : "updated",
            // A tag's name is written apart (below), so the row's title here is not the one the save's event names: the version says what the event says.
            title: isTag ? String(record.payload.title ?? next.title) : updated.title as string, restoredFrom: record.restoredFrom ?? null,
          });
        }
        // Whose typing the note now holds (the writer's own, and a live room's that this text already contains), on the newest version minted here.
        const markKey = madeVersion ?? lastKey;
        if (markKey !== null) await markVersion(workspaceId, id, markKey, [...record.typing ?? [], ...heldTyping(workspaceId, id, next.markdown as string)]);
        if (shadowed) await noteSaveMerge(id, { ...shadowed, writerKey: madeVersion });
        // Overlapping concurrent edits: what each conflict left out, for the
        // inbox (the whole overridden body is also a version in history).
        if (bodyConflicts.length > 0) {
          await event(
            workspaceId, "BODY_CONFLICT", "node", id,
            {
              ...bodyConflictPayload(bodyConflicts),
              overridden_preview: cutToUnits(oldBody, 500),
              server_updated_at: String(oldRow.updated_at),
              incoming_actor_id: actor.id,
            },
            "system", actor.id, { triggeredBy: eventId },
          );
        }
        await record.within?.({ nodeId: id, eventId });
        // Edges, block ids, backup, module hooks and the cascade follow a change of the text or title; restore is itself such a change.
        await written.settle({
          body: next.markdown as string, retireAnchors: record.retireAnchors,
          derive: !isContentUpdate ? null : (made) => applyBodyChange({
            ...made, workspaceId, nodeId: updated.id as string, title: updated.title as string,
            markdown: updated.markdown as string, bodyChange: record.bodyChange, adoptAnchors: record.adoptAnchors, held: record.held, eventId, actor,
            // the edit log (services/bodyEdits.ts): the text the editor started from, and what it sent when the merge above stored another text
            ...("markdown" in nodeInput && baseMarkdown !== undefined && record.basedOnVersion !== undefined ? { basedOnVersion: record.basedOnVersion } : {}),
            ...(writerSent !== undefined ? { intendedMarkdown: writerSent } : {}),
            ...(overNewer ? { overNewer } : {}),
            moveNotes: [...made.moveNotes ?? [], ...mergeNotes],
            renamed: updated.title !== oldRow.title || updated.slug !== oldRow.slug,
            cascadeLabel: record.cascadeLabel, backupPrefix: record.backupPrefix,
          }),
        });
        // the row as the editor reads it: while a merged view stands (a save that left the body alone), the text it shows, not the winning head
        const shown = (await shownBodiesOf(workspaceId, [id])).get(id) ?? updated.markdown as string;
        // its version: the one this save made when that holds the text shown (the answer's text, whichever of two versions of one text it is), else the one found by the text
        const bodyVersion = madeVersion !== null && shown === newBody ? `v:${sha256Hex(`${id.toLowerCase()}:${madeVersion}`)}` : await shownBodyVersion(workspaceId, id);
        return { node: { ...updated, markdown: shown }, eventId, bodyVersion };
      },
    });
    if (tagRename === null) {
      // Line tasks have settled and the same event lock still covers the rows and their position.
      if (returnTasks && "markdown" in nodeInput) {
        const savedTasks = await savedTasksForNote(actor, workspaceId, id);
        return { ...result!, bodyConflicts, savedTasks };
      }
      return { ...result!, bodyConflicts };
    }
    // After the edit, so a move in the same request is already in place when
    // the rename checks the name under the tag's (new) parent. Still one
    // write: both run in this withEventTransaction (one savepoint, the
    // workspace's event-append lock held throughout), so no other rename can
    // take the name in between, and a refused rename rolls the edit back too.
    const renamed = await writeTagIdentity(actor, workspaceId, id, { name: tagRename }, {
      authority: { kind: "node", nodeId: id, op: "write_node" }, uiContext: String(record.txMeta.ui_context),
    });
    const node = await withViews(workspaceId, (await q<ServerNodeRow>(
      "SELECT * FROM content_nodes WHERE workspace_id = $1 AND id = $2", [workspaceId, id],
    )).rows[0]!);
    return { node, eventId: renamed!.eventId ?? result!.eventId, bodyConflicts };
  }));
}

setRewriteSaver(updateNode);
