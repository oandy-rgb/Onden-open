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
// WHILE A DATABASE WAITS FOR ANOTHER DEVICE'S NOTES, NOTHING IS MADE ON ITS OWN. The join is refused with `join_not_empty` while ANY write of the
// person's is there (a note, in the trash too, a setting, even one deleted for good: its tombstone has an author), and that judgement is not relaxed for
// what an app made by itself: the server cannot tell a note a first open made from one the person made. So the one rule, for every host that offers
// "add this device": the host says so once (services/joinOffers.ts offerJoinHere), and while the database WAITS (a join offered here, and decideJoin
// would accept one now: `waiting: true` in the readiness answer below) no first-open content is made: the app's today's note on landing and its
// first-open marks (frontend hooks/useLandingNote.ts, hooks/useUnseenChanges.ts, which also keeps 設定 › 關於 Onden from marking the update history read,
// through lib/data reads.workspace.waitingForJoin; packages/desktop/test/firstOpenThenJoin.mjs walks the real app's views before joining), a first run's example notes
// (services/sync/bootstrap.ts answers example_seed_eligible: false where a join is offered, and frontend hooks/useFirstRunSeeding.ts asks
// waitingForJoin again), and the browser
// shell's sample notes (browser/worker.ts: its page offers a join when opened to take a file, and a first open is the packaged, empty database, so
// "offered" is "waiting" there). The desktop offers through its join screen (routes/peer.ts, while ONDEN_PEER_TRANSPORT is on). The first write the
// person makes ends the wait for good (decideJoin is no longer ready), and from then on everything is made as before; a host that offers nothing
// waits for nothing. Purging made content before the join was the other way and is not taken: a purge leaves tombstones and events with the person
// as author, so it would need the server to recognise "made by the app, never touched" without a mark, which is the relaxation refused above.
// The one local sign-in (the auth account's id) is passed as `localLogin` to finishJoin and opens the snapshot's person afterwards. No UI is built here.
//
// A finish whose digests differ throws and leaves the join open: the caller abandons it (a half-filled workspace is never used).

import type { ActorCtx } from "../types.js";
import { db } from "../dbKysely.js";
import { withBulkWrites, withTransaction } from "../db.js";
import { startPeriodicJob } from "../backgroundJobs.js";
import { log } from "../logger.js";
import { goOnInBackground, logResumed, useInboxResume } from "./inboxGoOn.js";
import { applyStampedPage, beginHistoryRefill, beginJoin, inboxLeftBehind, resumeChangeBundles, cancelJoin, decideJoin, giveUpHistory, handHistoryToBundles, joinRefused, markHistoryDone, markJoinDone, readJoinProgress, readJoinRemoval, rowsPageAlreadyApplied, type JoinInput, type JoinRemoval } from "../spine/stampedImport.js";
import type { StampedPage, TableDigest } from "../spine/snapshotSql.js";
import { basesNamedBy, type HistoryDigests, type HistoryPage } from "../spine/historyLayer.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { sql } from "kysely";
import { notesHistoryMayChange } from "./noteMerge/index.js";
import { recomputeShownViews } from "./receivedDerivation.js";
import { matchReceivedTags } from "./blockNodes.js";
import { refreshShownBodies, shownBodyKinds } from "./shownBody.js";
import { refreshTwinPairs } from "./tasksStore.js";
import { joinOfferedHere } from "./joinOffers.js";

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
 *  when it is read: a file made on this very device (`join_from_self`) and a data shape of another version (`join_data_shape`). `waiting`: a host here
 *  offers a join as well, so nothing is to be made on its own (see the head of this file). */
export type JoinReadiness =
  | { ready: true; holds: JoinRemoval; waiting: boolean }
  | { ready: false; code: "join_in_progress" }
  | { ready: false; code: string; kind: string | null; holds: JoinRemoval; history?: JoinedHistory };

/** For a finished join whose earlier versions are all in (`join_already_done`): what of them it holds, so a screen opened again says what the one
 *  that saw the join end said (the handwriting's left out, versions incomplete on the source), not a guess. */
type JoinedHistory = { scope: "all" | "body"; leftOut: number };

/** The database's own answer, whoever asks: what the join would decide and what it would delete (services/stampedSnapshotStream.ts adds who may ask). */
export async function databaseJoinReadiness(): Promise<JoinReadiness> {
  return withTransaction(async () => {
    const decision = await decideJoin(null);
    if (decision.ready) return { ready: true, holds: await readJoinRemoval(), waiting: joinOfferedHere() };
    if (decision.code === "join_in_progress") return { ready: false, code: decision.code };
    const holds = await readJoinRemoval();
    if (decision.code !== "join_already_done") return { ready: false, code: decision.code, kind: decision.kind, holds };
    const joined = await db.selectFrom("sync_join").select(["history_scope", "history_left_out"]).where("state", "=", "done").executeTakeFirst();
    return { ready: false, code: decision.code, kind: decision.kind, holds, ...(joined ? { history: { scope: joined.history_scope === "body" ? "body" : "all", leftOut: joined.history_left_out } } : {}) };
  });
}

export const startJoin = (input: JoinInput): Promise<void> => beginJoin(input);
/** One page of a join, rows or history part (spine/stampedImport.ts applyStampedPage). A content page of the history part that brought bases (spine/historyLayer.ts
 *  THE BASES) is followed by what the notes whose heads name them show (showMergedOver), also when it was already in: a node that took the notes after their heads
 *  diverged shows the same merged text as the nodes that held the base, from the page on. */
export async function applyJoinPage(page: StampedPage | HistoryPage): Promise<{ applied: boolean }> {
  // a join makes every row of a workspace, one page a transaction, while the tables grow from empty (db.ts withBulkWrites;
  // test/snapshotParentReadCost.integration.test.ts counts the rows)
  const out = await withBulkWrites(() => applyStampedPage(page));
  if (page.layer === "blobs") await showMergedOver(page.workspaceId, basesNamedBy(page.items));
  return out;
}

/** A view may be worked out from the earlier versions (services/noteMerge), which the history part brought after the views: those notes once more. */
async function showOverHistory(workspaceId: string): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    const notes = notesHistoryMayChange([...(await shownBodyKinds(workspaceId)).keys()]);
    if (notes.length > 0) await refreshShownBodies(workspaceId, notes);
  });
}

/** Work out again what the notes whose live body heads name one of `bases` as their base show (services/shownBody.ts refreshShownBodies: a pure function of the
 *  heads and the texts held here, so running it again writes the same rows), under the workspace's event lock as any write: the device is in use while the history
 *  part arrives. */
async function showMergedOver(workspaceId: string, bases: readonly string[]): Promise<void> {
  const hashes = [...new Set(bases)].filter((h) => /^[0-9a-f]{64}$/.test(h));
  if (hashes.length === 0) return;
  await withEventTransaction(workspaceId, async () => {
    const notes = (await sql<{ id: string }>`
      SELECT DISTINCT h.row_key AS id FROM sync_stamp_heads h
       WHERE h.workspace_id = ${workspaceId}::uuid AND h.table_name = 'content_nodes' AND h.field = 'body' AND h.meta->>'base' = ANY(${hashes}::text[])`.execute(db)).rows;
    if (notes.length > 0) await refreshShownBodies(workspaceId, notes.map((n) => n.id));
  });
}
/** A rows page of a file sent again (to bring in the rest of its history part) is the one this join already holds: nothing of it is written again. */
export const rowsPageHeld = (page: StampedPage): Promise<boolean> => rowsPageAlreadyApplied(page);
export const abandonJoin = (workspaceId: string): Promise<void> => cancelJoin(workspaceId);
export const joinProgress = readJoinProgress;

/** Every page is in and the database holds what the source said it sent: the comparison and "done" are ONE transaction in the entry
 *  (spine/stampedImport.ts markJoinDone), so this service reads nothing of its own. */
export async function finishJoin(input: { workspaceId: string; pages: number; digest: TableDigest[]; localLogin: string | null }): Promise<void> {
  // What this node works out from the pages is there before "done", so a join is never done with any of it missing (a finished join is not finished again, and
  // nothing else would work it out until the note's next save or bundle). A snapshot carries the heads of a note's body, never what the note shows (shownBody.ts),
  // and no answer to which twin task is read with which (tasksStore.ts refreshTwinPairs): both as a change bundle's receiver does, pure functions of the pages
  // already in, so finishing again writes the same rows. Both are `derived` rows or node-local, so the digest still compares only what was sent.
  await withTransaction(async () => {
    await refreshShownBodies(input.workspaceId);
    await refreshTwinPairs(input.workspaceId);
  });
  await markJoinDone(input.workspaceId, { pages: input.pages, digest: input.digest }, input.localLogin);
  // the paragraphs are received for the first time: their words and tags as they arrived (blockNodes.ts matchReceivedTags), after the digest was compared.
  // Stopped before this, a paragraph has no record and its next save reads its names, as one from before migration 352
  await withEventTransaction(input.workspaceId, () => matchReceivedTags(input.workspaceId));
}

/** A change bundle a previous process (or a closed tab) was taking in segments goes on from the node-local inbox by itself, never waiting for its sender
 *  (spine/stampedImport.ts resumeChangeBundles; migration 228): at start, within seconds after a request that was taking one stopped on a failure that is no
 *  refusal (services/inboxGoOn.ts goOnSoon: a database that went away for a moment), then every five minutes (a segment that failed is tried again; after a few failures the
 *  inbox is given up). The operator is this node, going on with a bundle it already checked and planned, as the inbox's system job. An empty inbox costs one
 *  SELECT. Started once by each host that takes bundles: the server and the desktop app (server.ts), and the browser version while it is one of the owner's
 *  devices (browser/peerNode.ts startPeerNode; there the pass runs through the worker's one queue, as any job without `ownSteps`, and its writes are saved after it).
 *    startResumingReceivedChangeBundles();
 *  These hosts are the ones that store views of two heads, so the first run also works them out again once when this build's merge rule may differ from the
 *  one that stored them (services/receivedDerivation.ts recomputeShownViews).
 */
export function startResumingReceivedChangeBundles(): void {
  let resumedOnce = false;
  startPeriodicJob({ name: "resume-change-bundles", everyMs: 5 * 60 * 1000, runFirstAfterMs: 0, exclusive: true }, async () => {
    // the first run is the start: what a process (or a tab) before this one left is this one's to go on with (one process per database)
    const startup = !resumedOnce;
    resumedOnce = true;
    for (const d of await resumeChangeBundles({ startup })) logResumed(d);
    if (startup) {
      const done = await recomputeShownViews();
      if (done && (done.changed > 0 || done.failed > 0)) log.info("shown-views", "stored views worked out again", done);
    }
  });
  // a request that stopped taking a bundle on a failure that is no refusal, and an exchange that meets peer_busy, go on with it at once (services/inboxGoOn.ts)
  useInboxResume((options) => resumeChangeBundles(options));
  inboxLeftBehind(goOnInBackground);
}

/** Every page of the history part is in and what this database received equals what the source said it sent: the join's history is done (spine/stampedImport.ts
 *  markHistoryDone, one transaction). */
export async function finishHistory(input: { workspaceId: string; pages: number; digests: HistoryDigests; textOnly?: boolean }): Promise<void> {
  await markHistoryDone(input.workspaceId, { pages: input.pages, digests: input.digests, textOnly: input.textOnly });
  // every base the history part brought, once more: a page whose own pass did not run (the process stopped right after it) is shown merged now
  const joined = await db.selectFrom("sync_join").select("history_bases").where("workspace_id", "=", input.workspaceId).executeTakeFirst();
  await showMergedOver(input.workspaceId, Array.isArray(joined?.history_bases) ? (joined.history_bases as unknown[]).filter((h): h is string => typeof h === "string") : []);
  await showOverHistory(input.workspaceId);
}

/** A join from the owner's centre whose history part stopped before its end: the rest comes by change bundle (spine/stampedImport.ts handHistoryToBundles), and
 *  the bases that had arrived are shown merged now, as finishHistory does. Whether it was arriving (`false`: nothing changed). */
export async function historyByBundles(workspaceId: string): Promise<boolean> {
  const { handed, bases } = await handHistoryToBundles(workspaceId);
  if (handed) await showMergedOver(workspaceId, bases);
  if (handed) await showOverHistory(workspaceId);
  return handed;
}

/** A device without the earlier versions of its notes takes only the history part of a file of the same source (spine/stampedImport.ts beginHistoryRefill). */
export const startHistoryRefill = (actor: ActorCtx, workspaceId: string, file: { source: string; cut: number; former?: Record<string, number>; brought?: Record<string, Record<string, number>> }): Promise<void> =>
  beginHistoryRefill(actor, workspaceId, file);

/** The person stops waiting for the earlier versions (what had arrived of them is removed; the notes stay): spine/stampedImport.ts giveUpHistory. */
export const stopWaitingForHistory = (actor: ActorCtx, workspaceId: string): Promise<{ removed: number }> => giveUpHistory(actor, workspaceId);
