import { serve } from "@hono/node-server";
import { loadWorkspaceClock, startWorkspaceClockReload } from "./services/workspaceTime.js";
import { DatabaseNewerThanCodeError, getWorkspaceId, migrate, pruneEvents, pool } from "./db.js";
import { lateTestLabelOn, takeUpLateTestLabel } from "./spine/lateTestLabel.js";
import { log } from "./logger.js";
import { PERMANENT_DELETE_BATCHES_1_TO_6_MERGED, UNFINISHED_TRANSPORT_TEST, peerTransportOn, transportStartProblem } from "./services/peerAdmission.js";
import { countVersionMisses } from "./spine/noteVersions.js";
import { countBodyEditMisses } from "./services/bodyEdits.js";
import { runBodyShadow } from "./services/bodyShadow/index.js";
import { config, isTest } from "./config.js";
import { plainHttpWarning } from "./plainHttp.js";
import { startPeriodicJob } from "./backgroundJobs.js";
import { finishPendingMediaRemovals } from "./services/media.js";
import { hubScheduleDeps, isDesktopBackend, learnServerRooms } from "./services/peerJoin.js";
import { straight } from "./services/peerSteps.js";
import { startPeerSchedule } from "./services/peerSchedule.js";
import { startOutboxReconciler } from "./services/outbox.js";
import { startRowChangeListener } from "./services/rowsChanged.js";
import { repairBlockMarkers } from "./services/blockMarkerRepair.js";
import { deriveStaleNoteLinks } from "./services/wikilinkEdges.js";
import { setRateLimiter, PgRateLimiter } from "./services/agentTools/index.js";
import { startDispatcherCatchup } from "./services/dispatcherQueue.js";
import { initGit } from "./git.js";
import { auth } from "./auth.js";
import { backfillModuleImports, startModuleBackground } from "./modules/index.js";
import { failInterruptedRestoreJobs } from "./services/backupRestoreJobs.js";
import { backfillMediaHashes } from "./services/mediaHashBackfill.js";
import { expireOverdue } from "./services/agentSessions.js";
import { failInterruptedApiSessions } from "./services/agentRuntime/index.js";
import { startResumingReceivedChangeBundles } from "./services/stampedJoin.js";
// fills the slot of what a received change derives (spine/receivedDerivation.ts): a bundle left in the inbox is never taken without it
import "./services/receivedDerivation.js";
import { app } from "./app.js";

// Node boot (the `npm start` / `npm run dev` entry). The assembled app is in
// app.ts; this file adds what only a Node server does: migrations, background
// jobs, the listening port. Importing app.ts alone starts none of it.
export { app };

// Skipped under NODE_ENV=test so a test importing this file does not bind a port or migrate.
if (!isTest()) {
  const port = config.int("PORT", 8787);
  // A stray rejected promise (fire-and-forget housekeeping such as
  // `void pruneEvents()`) must not take every open request and SSE stream
  // down with it. Log it so it can be fixed where it starts.
  process.on("unhandledRejection", (reason) => {
    log.error("process", "unhandled promise rejection", { err: reason });
  });
  // devices must not exchange before batches 1–6 of the permanent-delete redesign are all merged (the guard of its §7): stop before anything is written
  {
    const problem = transportStartProblem(peerTransportOn(), PERMANENT_DELETE_BATCHES_1_TO_6_MERGED,
      config.is(UNFINISHED_TRANSPORT_TEST.name, UNFINISHED_TRANSPORT_TEST.value));
    if (problem) { log.error("boot", problem); process.exit(1); }
  }
  const plainHttp = plainHttpWarning(config.str("BETTER_AUTH_URL"));
  if (plainHttp) log.warn("boot", plainHttp);
  try {
    await migrate();
  } catch (e) {
    if (!(e instanceof DatabaseNewerThanCodeError)) throw e;
    // Plain wording on purpose: the person reading this is a self-hoster who just rolled back an image.
    log.error("migrate", "資料庫比這個版本新，後端不會啟動，以免舊程式寫壞新資料。"
      + "請升級回去（scripts/upgrade.sh <較新的版本>），或用 scripts/rollback.sh（內部呼叫 scripts/restore.sh）還原升級前的備份。"
      + "（this version does not know migrations: " + e.unknownVersions.join(", ") + "）");
    process.exit(1);
  }
  // the tests of a label carried later only (exact variable; spine/lateTestLabel.ts): what a later version's migration would do, before anything reads the label
  if (lateTestLabelOn()) await takeUpLateTestLabel(await getWorkspaceId());
  // Migration 220 counts, not refuses, a local write that changed a note without minting its version: say the count where an operator looks.
  {
    const misses = await countVersionMisses();
    log[misses > 0 ? "warn" : "info"]("versions", `local writes that changed a note without minting its version: ${misses}`);
    // migration 307 counts the same way a version of a note's text minted here without its edit (services/bodyEdits.ts)
    const editMisses = await countBodyEditMisses();
    log[editMisses > 0 ? "warn" : "info"]("versions", `versions of a note's text minted without their edit: ${editMisses}`);
  }
  // Before anything asks what day it is (the task scheduler, the first request).
  {
    const workspaceId = await getWorkspaceId();
    await loadWorkspaceClock(workspaceId);
    startWorkspaceClockReload();
  }
  await (await auth.$context).runMigrations();
  // First library run: pre-library workspaces import what they already use.
  await backfillModuleImports();
  // Not awaited: until a note is indexed, relinking reads its text instead; a note whose links no write derived gets them here.
  void deriveStaleNoteLinks().catch((err) => log.warn("wikilink", `note link backfill failed: ${err instanceof Error ? err.message : String(err)}`));
  await initGit();
  // Restore jobs live in this process only: a running one is from a process
  // that is gone (services/backupRestoreJobs.ts). Before serving.
  await failInterruptedRestoreJobs();
  // Not awaited: the catalog rows from before migration 344 get their hash by reading each file once (services/mediaHashBackfill.ts).
  void backfillMediaHashes().then((r) => {
    if (r.hashed || r.missing || r.unreadable) {
      log.info("media", `hashed ${r.hashed} catalogued file(s) (${r.bytesRead} bytes); ${r.missing} not on this node; ${r.unreadable} could not be read`);
    }
  }).catch((err) => log.warn("media", `media hash backfill stopped: ${err instanceof Error ? err.message : String(err)}`));
  // domain_events is append-only by default (migration 051): nothing is ever
  // deleted. The snapshot-gated prune ("mode X") — which GCs only un-snapshotted
  // human edit-churn while keeping every agent action and every checkpoint
  // forever — is EXPERIMENTAL and opt-in.
  if (config.is("EVENT_PRUNE_EXPERIMENTAL", "on")) {
    log.info("prune", "EXPERIMENTAL snapshot-gated event pruning enabled (EVENT_PRUNE_EXPERIMENTAL=on)");
    startPeriodicJob({ name: "prune-events", everyMs: 24 * 60 * 60 * 1000, runFirstAfterMs: 0 }, pruneEvents);
  }
  // idempotency_keys housekeeping: migration 064 promises rows are "prunable
  // after a generous window — the queue never retries across weeks", but nothing
  // ever deleted them, so the table grew unbounded. GC keys older than 30 days
  // (well beyond any offline-drain replay window) daily.
  const pruneIdempotencyKeys = async (): Promise<void> => {
    try {
      const r = await pool.query(
        `DELETE FROM idempotency_keys WHERE created_at < now() - interval '30 days'`,
      );
      if (r.rowCount) log.info("prune", `removed ${r.rowCount} expired idempotency key(s)`);
    } catch (e) {
      log.error("prune", "idempotency_keys gc failed", { err: e });
    }
  };
  startPeriodicJob({ name: "prune-idempotency-keys", everyMs: 24 * 60 * 60 * 1000, runFirstAfterMs: 0 }, pruneIdempotencyKeys);
  // Agent sessions past their deadline fail with timed_out (a runner that
  // vanished must not leave the note's chip spinning). Every minute.
  const sweepAgentSessions = async (): Promise<void> => {
    try {
      const ended = await expireOverdue();
      if (ended) log.info("agent-sessions", `timed out ${ended} session(s)`);
      // An api session this process is not running died with its process: failed, never re-run (it would pay twice).
      const interrupted = await failInterruptedApiSessions();
      if (interrupted) log.info("agent-sessions", `${interrupted} api session(s) interrupted`);
    } catch (e) {
      log.error("agent-sessions", "timeout sweep failed", { err: e });
    }
  };
  // A deleted file the disk refused to give up, or whose removal a stopped process left behind (services/media.ts).
  startPeriodicJob({ name: "finish-media-removals", everyMs: 60 * 60 * 1000, runFirstAfterMs: 0, exclusive: true }, finishPendingMediaRemovals);
  startPeriodicJob({ name: "sweep-agent-sessions", everyMs: 60 * 1000, runFirstAfterMs: 0 }, sweepAgentSessions);
  // The Eg-walker shadow mode (services/bodyShadow): checks the edit log and replays the saves' merges, only to count; a few at a time.
  startPeriodicJob({ name: "body-shadow", everyMs: 60 * 1000, exclusive: true }, runBodyShadow);
  // Multi-replica: install the shared (pg-backed) rate limiter so a token's limit
  // is enforced ACROSS instances, not N× per replica. Opt-in via RATE_LIMIT_BACKEND
  // =pg; the default in-memory limiter stays for single-instance deployments.
  if (config.is("RATE_LIMIT_BACKEND", "pg")) {
    setRateLimiter(new PgRateLimiter());
    log.info("rate-limit", "using shared pg-backed limiter (cross-instance)");
  }
  // Drain the transactional outbox (durable git/GitHub backup effects).
  startOutboxReconciler();
  // Pages hear which rows changed the moment a write commits, whoever wrote them (services/rowsChanged.ts).
  startRowChangeListener().catch((err) => log.error("row-changes", "could not listen for row changes; pages fall back to the \"changed\" tick", { err }));
  // M1: replay tag-behaviour cascades a previous process crashed out of
  // (dispatcher_pending intents whose settle never ran), then keep a slow
  // backstop interval. Must come after migrate() — it reads migration 065's
  // table.
  startDispatcherCatchup();
  // A change bundle a previous process was taking in segments goes on from its inbox by itself, never waiting for its sender (spine/stampedInbox.ts, migration 228):
  // at start, within seconds after a request taking one stopped on a lost connection, then every five minutes while the server runs (a segment that failed is tried again; after a few failures the inbox is given up). It takes the event
  // lock one segment at a time, and saves go on between segments. An empty inbox costs one SELECT.
  startResumingReceivedChangeBundles();
  // Module background loops (e.g. the RSS due-source sweep, which files
  // rss_fetch outbox intents for the reconciler above to perform; the tasks
  // module's D8 time-trigger that rolls unattended recurring tasks forward).
  startModuleBackground();
  // Puts back a tagged paragraph's row when typed-under text left its `{…} ^id` mid-paragraph, then moves every
  // remaining `^id` out of the notes' text into anchors (services/blockMarkerRepair.ts, blockIdMigration.ts).
  // First run soon after boot: until a note is converted its marks show as text.
  startPeriodicJob({ name: "block-marker-repair", everyMs: 6 * 60 * 60 * 1000, runFirstAfterMs: 5_000, exclusive: true }, async () => { await repairBlockMarkers(); });
  // A desktop exchanges with the centre it joined by itself (services/peerSchedule.ts): at start, after its writes, every two minutes, with a backoff when the
  // server does not answer. One small read every few seconds while ONDEN_PEER_TRANSPORT is on and this computer joined, nothing otherwise; a server never does.
  // The two-process transport harness drives exchanges explicitly. Keeping its
  // periodic scheduler off removes a second caller that could consume the
  // harness's one-shot proxy ticket while a fault is being injected.
  if (isDesktopBackend() && !config.is("ONDEN_TEST_DISABLE_PEER_SCHEDULE", "1")) startPeerSchedule(hubScheduleDeps);
  // the desktop app asks its server once, before the first page hears whether live editing is offered (the browser version: browser/peerNode.ts)
  if (isDesktopBackend()) await learnServerRooms(straight);
  const hostname = config.listenHost();
  serve({ fetch: app.fetch, port, hostname });
  log.info("boot", `Onden backend listening on ${hostname ?? "all interfaces"}:${port}`);
}
