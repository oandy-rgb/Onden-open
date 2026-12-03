// Filling an empty database from a stamped snapshot (services/stampedSnapshot.ts is the other half): the one place that calls the
// protected import entry (spine/stampedImport.ts) and the only thing a route calls.
//
//   const join = await startJoin({ workspaceId, sourceNode, cutSeq, personActorId, shellPersonId });
//   for each page, in the order the source made them: await applyJoinPage(page)   // a page again with the same content is a no-op
//   await finishJoin({ workspaceId, pages, digest, localLogin})    // every page in, digests equal → the workspace is the database's
//   for each page of the history part, in order: await applyJoinPage(page)   // the workspace is in use meanwhile; a page again is a no-op
//   await finishHistory({ workspaceId, pages, digests })           // the earlier versions are all in → this node may be a snapshot source
//   (or) await stopWaitingForHistory(actor, workspaceId)                 // the person gives the earlier versions up; the notes stay
//   (or) await abandonJoin(workspaceId)                  // nothing of the snapshot stays; the empty database, with the same person, is usable at once
//
// A BROWSER SHELL as the receiver (browser/prepareSnapshot.ts's database, the test in stampedSnapshot.integration.test.ts): the join is
// refused with `join_not_empty` while ANY note of the person's own is there, in the trash too, and a first open makes sample notes
// (browser/sampleNotes.ts). So the layer that offers "add this device" has to do, before startJoin: skip making the samples when the
// database is not used yet, or purge them for good (the trash is not enough). Its one local sign-in (the auth account's id) is passed as
// `localLogin` to finishJoin and opens the snapshot's person afterwards. No UI is built here.
//
// A finish whose digests differ throws and leaves the join open: the caller abandons it (a half-filled workspace is never used).

import type { ActorCtx } from "../types.js";
import { db } from "../dbKysely.js";
import { withTransaction } from "../db.js";
import { applyStampedPage, beginHistoryRefill, beginJoin, cancelJoin, decideJoin, giveUpHistory, joinRefused, markHistoryDone, markJoinDone, readJoinProgress, readJoinRemoval, rowsPageAlreadyApplied, type JoinInput, type JoinRemoval } from "../spine/stampedImport.js";
import type { StampedPage, TableDigest } from "../spine/snapshotSql.js";
import type { HistoryDigests, HistoryPage } from "../spine/historyLayer.js";

export type { StampedPage, HistoryPage, JoinInput, JoinRemoval };
export { joinRefused };

/** The sign-in this person uses on this device (the snapshot names the person's row, never a login: it cannot make anyone else's). Without one
 *  nobody could open the workspace after a join, so a join is refused before anything is read. */
export const JOIN_NO_LOGIN = { code: "join_no_login", message: "this person has no sign-in on this device, so nobody could open the workspace afterwards" } as const;
export async function joinLoginOf(actorId: string): Promise<string | null> {
  return (await db.selectFrom("actors").select("external_id").where("id", "=", actorId).executeTakeFirst())?.external_id ?? null;
}

/** What `GET /api/snapshot/readiness` answers: whether a join would be accepted now, with the refusal a join would give (`code`, and for a not-empty
 *  database `kind`, a stable code from spine/stampedImport.ts and never text for a person), and what this database's workspace holds of a person's own,
 *  all of which an accepted join deletes (counts only; a refused join deletes nothing). Nothing is changed. While a join RUNS the database has no
 *  owner to ask, so that one answer carries nothing else: `{ ready: false, code: "join_in_progress" }`. Two refusals depend on the file and are given
 *  when it is read: a file made on this very device (`join_from_self`) and a data shape of another version (`join_data_shape`). */
export type JoinReadiness =
  | { ready: true; holds: JoinRemoval }
  | { ready: false; code: "join_in_progress" }
  | { ready: false; code: string; kind: string | null; holds: JoinRemoval; history?: JoinedHistory };

/** For a finished join whose earlier versions are all in (`join_already_done`): what of them it holds, so a screen opened again says what the one
 *  that saw the join end said (the handwriting's left out, versions incomplete on the source), not a guess. */
type JoinedHistory = { scope: "all" | "body"; leftOut: number };

/** The database's own answer, whoever asks: what the join would decide and what it would delete (services/stampedSnapshotStream.ts adds who may ask). */
export async function databaseJoinReadiness(): Promise<JoinReadiness> {
  return withTransaction(async () => {
    const decision = await decideJoin(null);
    if (decision.ready) return { ready: true, holds: await readJoinRemoval() };
    if (decision.code === "join_in_progress") return { ready: false, code: decision.code };
    const holds = await readJoinRemoval();
    if (decision.code !== "join_already_done") return { ready: false, code: decision.code, kind: decision.kind, holds };
    const joined = await db.selectFrom("sync_join").select(["history_scope", "history_left_out"]).where("state", "=", "done").executeTakeFirst();
    return { ready: false, code: decision.code, kind: decision.kind, holds, ...(joined ? { history: { scope: joined.history_scope === "body" ? "body" : "all", leftOut: joined.history_left_out } } : {}) };
  });
}

export const startJoin = (input: JoinInput): Promise<void> => beginJoin(input);
export const applyJoinPage = (page: StampedPage | HistoryPage): Promise<{ applied: boolean }> => applyStampedPage(page);
/** A rows page of a file sent again (to bring in the rest of its history part) is the one this join already holds: nothing of it is written again. */
export const rowsPageHeld = (page: StampedPage): Promise<boolean> => rowsPageAlreadyApplied(page);
export const abandonJoin = (workspaceId: string): Promise<void> => cancelJoin(workspaceId);
export const joinProgress = readJoinProgress;

/** Every page is in and the database holds what the source said it sent: the comparison and "done" are ONE transaction in the entry
 *  (spine/stampedImport.ts markJoinDone), so this service reads nothing of its own. */
export const finishJoin = (input: { workspaceId: string; pages: number; digest: TableDigest[]; localLogin: string | null }): Promise<void> =>
  markJoinDone(input.workspaceId, { pages: input.pages, digest: input.digest }, input.localLogin);

/** Every page of the history part is in and what this database received equals what the source said it sent: the join's history is done (spine/stampedImport.ts
 *  markHistoryDone, one transaction). */
export const finishHistory = (input: { workspaceId: string; pages: number; digests: HistoryDigests; textOnly?: boolean }): Promise<void> =>
  markHistoryDone(input.workspaceId, { pages: input.pages, digests: input.digests, textOnly: input.textOnly });

/** A device without the earlier versions of its notes takes only the history part of a file of the same source (spine/stampedImport.ts beginHistoryRefill). */
export const startHistoryRefill = (workspaceId: string, file: { source: string; cut: number; former?: Record<string, number>; brought?: Record<string, Record<string, number>> }): Promise<void> =>
  beginHistoryRefill(workspaceId, file);

/** The person stops waiting for the earlier versions (what had arrived of them is removed; the notes stay): spine/stampedImport.ts giveUpHistory. */
export const stopWaitingForHistory = (actor: ActorCtx, workspaceId: string): Promise<{ removed: number }> => giveUpHistory(actor, workspaceId);
