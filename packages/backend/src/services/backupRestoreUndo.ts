// Undoing a restore from a backup (services/backupRestore.ts): the restore is
// one BACKUP_RESTORED event and every note, tag, attribute, link and deletion
// it wrote is caused by it. History's restore with "its caused changes"
// (cascade) undoes those first, newest first, through their own inverses —
// a created note is deleted (nodeTrash), an attribute put back — and then
// this inverse records BACKUP_RESTORE_UNDONE. Undoing the event alone would
// leave every note in place, so it is refused while a note the restore
// created is still live. Tags it created stay (a tag create has no inverse).
// A leaf the restore registry (services/restoreHandlers.ts) loads.

import { sql } from "kysely";
import { q } from "../db.js";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import type { ActorCtx } from "../types.js";
import { assertAuthority } from "../spine/authority.js";
import { eventChain } from "./eventChain.js";
import { ANCHOR_EVENTS } from "./blockAnchors/index.js";
import { purgeDeleted, purgePreview, trashNode } from "./nodeTrash.js";
import { whenWorkspaceIsFree } from "../spine/eventLock.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { assertTagDefinitionChange, ReservedTagError } from "./reservedTags.js";
import { registerRestoreHandler, type EventRow, type RestoreContext } from "./restoreContract.js";
import { liveNodeSql, tagNodeSql } from "../spine/nodeSql.js";

export const BACKUP_RESTORED = "BACKUP_RESTORED";

/** BACKUP_RESTORED events whose batches are still being written in this
 *  process (services/backupRestore.ts applyRestore). Undoing one now would
 *  undo the batches so far and report success while the job kept adding
 *  notes, so it is refused until the restore ends. In memory, as the
 *  restore jobs are. */
const running = new Set<string>();
export function restoreStarted(eventId: string): void { running.add(eventId); }
export function restoreFinished(eventId: string): void { running.delete(eventId); }
const stillRunning = (row: EventRow) => running.has(String(row.id));
const RUNNING_CONFLICT = {
  code: "state_conflict" as const, status: 409 as const, force_available: false as const,
  detail: "the restore is still running: undo it once it has finished",
};

/** Notes the restore `row` created that are still live. */
async function liveRestoredNotes(row: EventRow): Promise<number> {
  const chain = await eventChain(row.workspace_id, row.id);
  if (!chain.length) return 0;
  const r = await q<{ n: number }>(
    `SELECT count(*)::int AS n FROM domain_events e JOIN content_nodes c ON c.id::text = e.target_id
      WHERE e.id = ANY($1::bigint[]) AND e.event_type = 'NODE_CREATED' AND ${liveNodeSql("c")}`,
    [chain.map((e) => e.id)],
  );
  return r.rows[0]?.n ?? 0;
}

registerRestoreHandler({
  eventTypes: [BACKUP_RESTORED],
  async restore(row: EventRow, context: RestoreContext) {
    // The restore was the space manager's to do; so is undoing it.
    await assertAuthority(context.actorContext, { kind: "space", spaceId: row.target_id, need: "manage" });
    if (stillRunning(row)) return RUNNING_CONFLICT;
    const live = await liveRestoredNotes(row);
    if (live > 0) {
      return { code: "state_conflict", status: 409, force_available: false,
        detail: `${live} restored notes are still here: undo the restore together with the changes it caused` };
    }
    return context.record({ eventType: "BACKUP_RESTORE_UNDONE", payload: { space_id: row.target_id }, inverseOp: "backup.restore.redo", previous: null });
  },
  async preview(row: EventRow) {
    if (stillRunning(row)) return RUNNING_CONFLICT;
    return { kind: "backup_restore", can_apply_cleanly: true, restored_notes_live: await liveRestoredNotes(row) };
  },
});

/** After a restore failed and its changes were undone (backupRestore.ts
 *  undoInSteps): remove what the undo leaves behind, so that running the
 *  restore again starts from the state before the first attempt.
 *
 *  Undoing makes each note the restore created a deleted note in History, and
 *  a tag it created has no inverse, so it stays. Left alone, the next attempt
 *  meets them: a merge would take a deleted note of the same id for one the
 *  person deleted ("in_history") and not bring it back, and a move into a new
 *  workspace would be refused because the workspace is no longer new.
 *
 *  Only what this event's chain created, and only what nobody has touched since: a note is deleted for good when
 *  everything that would go with it (the note and what is under it, deleted by the undo) was made by this restore and no
 *  event other than the restore's own, or its undo, names any of them after the restore began. A note someone edited,
 *  or that has a note written under it since (the undo put that one in History too, with its parent), stays in
 *  History for the person to decide, and the clean-up logs that it did.
 *
 *  The records of the paragraph anchors the restore made name the note but are not chained to the restore
 *  (blockAnchors/store.ts ANCHOR_EVENTS). They count as the restore's own, but only while nothing else at all has
 *  happened in the workspace since it began: not everything someone does to a note names it (putting it on their own
 *  board names the board), so a note with such records goes only when there was nobody to do it.
 *
 *  The check and the purge run under one event
 *  lock, so nothing can be written between them. Its tags go to the trash unless a note outside the restore carries
 *  them by now. A system tag (a reserved or a module's, like the tasks tag) is never removed.
 *  Best effort: a step that is refused leaves its row, nothing else changes. */
export async function discardAbandonedRestore(actor: ActorCtx, workspaceId: string, eventId: string): Promise<{ purged: number; kept: number }> {
  const chain = (await eventChain(workspaceId, eventId, { includeRoot: true })).map((e) => e.id);
  const made = (await sql<{ id: string; kind: "note" | "tag" }>`
    SELECT DISTINCT c.id::text AS id, CASE WHEN ${sql.raw(tagNodeSql("c"))} THEN 'tag' ELSE 'note' END AS kind
      FROM domain_events e JOIN content_nodes c ON c.id::text = e.target_id
     WHERE e.id = ANY(${chain}::bigint[]) AND e.event_type IN ('NODE_CREATED', 'TAG_CREATED') AND c.workspace_id = ${workspaceId}`.execute(db)).rows;
  const madeNotes = new Set(made.filter((m) => m.kind === "note").map((m) => m.id));
  const outcome = { purged: 0, kept: 0 };
  const records = restoreRecords(workspaceId, eventId, chain);
  for (const note of madeNotes) {
    // A refusal (already gone with its parent, a note still live under it) leaves the row: History can delete it.
    try {
      const done = await whenWorkspaceIsFree(() => withEventTransaction(workspaceId, async () => {
        const plan = await purgePreview(actor, workspaceId, note);
        if (plan.ids.some((id) => !madeNotes.has(id)) || await records.touched(plan.ids)) return false;
        await purgeDeleted(actor, workspaceId, note, { expected: plan.ids });
        return true;
      }));
      if (done) outcome.purged++; else outcome.kept++;
    } catch (error) { log.warn("backup", "a note of a failed restore was left in History", { err: error }); outcome.kept++; }
  }
  if (outcome.kept > 0) log.warn("backup", "a failed restore left notes in History: they were edited or written under after it began", { kept: outcome.kept, purged: outcome.purged });
  for (const tag of made.filter((m) => m.kind === "tag")) {
    try { await assertTagDefinitionChange(tag.id, "delete"); }
    catch (error) { if (error instanceof ReservedTagError) continue; throw error; }
    // Looked at and thrown away under one lock, again on every try: a note may take the tag up while this waits.
    await whenWorkspaceIsFree(() => withEventTransaction(workspaceId, async () => {
      const carried = await db.selectFrom("node_tags as nt").innerJoin("content_nodes as n", "n.id", "nt.node_id")
        .select("nt.node_id").where("nt.tag_id", "=", tag.id).where("n.deleted_at", "is", null).limit(1).executeTakeFirst();
      if (!carried) await trashNode(actor, workspaceId, tag.id, { uiContext: "backup.restore" });
    })).catch((error) => log.warn("backup", "a tag of a failed restore was left in place", { err: error }));
  }
  return outcome;
}

/** Reads what happened since the restore `eventId` began. Its own events are its writes (`chain`), the undo of them (an
 *  event whose `restored_from` is one of the chain's) and the anchor records of either's body writes. */
function restoreRecords(workspaceId: string, eventId: string, chain: readonly string[]) {
  const written = (e: string) => sql<boolean>`(${sql.ref(`${e}.id`)} = ANY(${chain}::bigint[]) OR coalesce(${sql.ref(`${e}.tx_meta`)}->>'restored_from', '') = ANY(${chain}::text[]))`;
  const anchorRecord = sql<boolean>`(e.event_type = ANY(${Object.values(ANCHOR_EVENTS)}::text[]) AND EXISTS (
    SELECT 1 FROM domain_events b WHERE b.id = (e.payload->>'body_event_id')::bigint AND ${written("b")}))`;
  // Everything up to here was the restore's own. Once something else was seen, the answer stays.
  let quietTo = eventId;
  let quiet = true;
  async function onlyTheRestore(): Promise<boolean> {
    if (!quiet) return false;
    // A purge's own trace (this clean-up's, one note after another) is nobody working on the restored notes.
    const [seen] = (await sql<{ other: boolean | null; last: string | null }>`
      SELECT bool_or(NOT ${written("e")} AND NOT ${anchorRecord} AND e.event_type <> 'NODES_PURGED' AND NOT e.payload @> '{"purged": true}') AS other,
             max(e.id)::text AS last
        FROM domain_events e WHERE e.workspace_id = ${workspaceId} AND e.id > ${quietTo}::bigint`.execute(db)).rows;
    quiet = !seen!.other;
    quietTo = seen!.last ?? quietTo;
    return quiet;
  }
  return {
    /** Whether one of `ids` may have been touched by someone since: when in doubt, keep. */
    async touched(ids: readonly string[]): Promise<boolean> {
      const [named] = (await sql<{ other: boolean | null; anchored: boolean | null }>`
        SELECT bool_or(NOT ${anchorRecord}) AS other, bool_or(${anchorRecord}) AS anchored FROM domain_events e
         WHERE e.workspace_id = ${workspaceId} AND e.target_id = ANY(${ids}::text[]) AND e.id > ${eventId}::bigint
           AND NOT ${written("e")}`.execute(db)).rows;
      return !!named!.other || (!!named!.anchored && !await onlyTheRestore());
    },
  };
}

/** A change to a tag's colour or fields cannot be undone from History
 *  ("history_incomplete": the event does not say which fields it changed). The
 *  restore's own undo goes on past it: the tag was made by the restore, and
 *  discardAbandonedRestore removes it, or it is a system tag whose definition
 *  stays as it is now. Any other refusal still stops the undo. */
export async function tagDefinitionStays(eventId: string, code: string): Promise<boolean> {
  if (code !== "history_incomplete") return false;
  const row = await db.selectFrom("domain_events").select("target_type").where("id", "=", eventId).executeTakeFirst();
  return row?.target_type === "tag";
}
