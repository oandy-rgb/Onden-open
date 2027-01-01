// The browser app's backend: the same Hono app and PGlite, in a Web Worker.
// Entry of the worker bundle (scripts/build-browser.mjs). Design: docs/architecture/browser-app.md.
//
//   page ──postMessage──▶ this worker ──▶ queue ──▶ app.fetch(request) ──▶ PGlite (memory)
//                                                    databaseFiles ◀──┘ (what changed) ──▶ saveLoop ──▶ browser storage (notesHome.ts)
//
// env.ts and hostSetup.ts first: they set what db.ts, config.ts and requestContext.ts read at import time.
import { BROWSER_APP_HAD_NOTES_PARAM, BROWSER_APP_PLACE_PARAM, parseLocalPlace } from "@onden/markdown/contract";
import "./env.js";
import { hostQueue, workerQueue as queue } from "./hostSetup.js";
import { nextTurn, runOnHost, startPeriodicJob, useJobRunner } from "../backgroundJobs.js";
import type { BridgeRequest, BridgeSaveState, FromWorker, ToWorker } from "@onden/markdown";
import { DEVICE_FILE_EMPTY_PARAM, DEVICE_FILE_PATH } from "@onden/markdown/contract";
import { BROWSER_APP_CLEAR_SAMPLES_PATH, BROWSER_APP_STATE_PATH, BROWSER_APP_TEMP_PARAM, BROWSER_APP_LANG_PARAM } from "@onden/markdown";
import { app } from "../app.js";
import { auth } from "../auth.js";
import { getWorkspaceId, migrate, onHeldConnection, pglite, pool, useDatabaseFilesystem, useDatabaseSnapshot } from "../db.js";
import { listMigrations } from "../dbMigrations.js";
import { finishPendingMediaRemovals } from "../services/media.js";
import { loadWorkspaceClock, startWorkspaceClockReload } from "../services/workspaceTime.js";
import { forwardToHub } from "../modules/collab/index.js";
import { MODULES, backfillModuleImports, startModuleBackground } from "../modules/index.js";
import { deriveStaleNoteLinks } from "../services/wikilinkEdges.js";
import { repairBlockMarkers } from "../services/blockMarkerRepair.js";
import { startDispatcherCatchup } from "../services/dispatcherQueue.js";
import { startRowChangeListener } from "../services/rowsChanged.js";
import { log } from "../logger.js";
import { createLocalSession } from "./localSession.js";
import { unavailableInBrowserApp } from "./unavailable.js";
import { openNotesHome, type NotesHome } from "./notesHome.js";
import { copyForDownload, openDatabaseFiles } from "./databaseFiles.js";
import { isJournaled, MAX_BODY_BYTES, withCallerId } from "./journal.js";
import { withIdSeed } from "../services/madeIds.js";
import { bootFailure, bootFailureKind, judgeSchema } from "./schemaCheck.js";
import { createSaveLoop, mayBeSaidDone, savingJobRunner, type SaveLoop } from "./saveLoop.js";
import { programFiles } from "./programFiles.js";
import { createRestoreRelay, isRestoreApply, type RestoreRelay } from "./restoreKept.js";
import { checkDatabase, checkSavedDatabase, type RunSlice } from "./integrityCheck.js";
import { createIntegrityWatch, damageRefusal, memoryIntegrityMarks, NO_MARK, openIntegrityMarks, type IntegrityWatch } from "./integrityWatch.js";
import { useMediaFiles } from "../services/mediaFiles.js";
import { useImageCodec } from "../services/imageCodec.js";
import { joinOfferedHere, offerJoinHere } from "../services/joinOffers.js";
import { canvasImageCodec } from "./imageCodec.js";
import { startTemporarySession } from "./temporarySession.js";
import { ensureOwnNodeId, ownNodeFingerprint } from "./nodeIdentity.js";
import { answerOutsideQueue, settlePeerSwitch, startPeerNode } from "./peerNode.js";
import { clearSampleNotes, personalNoteCount, sampleNoteCount, sampleNotesState, seedSampleNotes, welcomeNoteId } from "./sampleNotes.js";
import { hideRetiredSeedTags, hideUnusedSeedTags } from "./seedTags.js";
import { backfillMediaHashes } from "../services/mediaHashBackfill.js";

const post = (message: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(message, transfer);

type Running = {
  session: ReturnType<typeof createLocalSession>;
  saveLoop: SaveLoop;
  /** The saved copy this page runs on, its files and its log. */
  home: NotesHome;
  /** The last logged write that has finished running; a copy made now contains everything up to it (snapshotStore CopyMeta). */
  progress: { executed: number; skipped: number };
  /** `?temp=1`: nothing of this session is kept (see the top of the file). */
  temporary: boolean;
  /** The background damage check (integrityWatch.ts); none in a temporary session. */
  watch: IntegrityWatch | undefined;
};

// Opened once and kept outside boot(): "download the old data" and "start over" must work when boot() failed.
const workerParams = new URL(self.location.href).searchParams;
// A temporary session keeps nothing in this browser and touches nothing an ordinary session keeps: no saved copy, no log,
// files in memory only.
const temporary = workerParams.get(BROWSER_APP_TEMP_PARAM) === "1";
// `?empty=1`: this page is opened to take a file from another device. A first open then makes no sample notes (a copy with
// notes of its own is refused by services/stampedJoin.ts) and saves its empty copy at once, so a page that is killed
// half way reopens as that empty copy and not as a first open. With `?temp=1` it is the trial of a file (frontend
// browserApp/tryFile.ts): empty, in memory, and what it takes in counts as taken because nothing of it is meant to be kept.
const startEmpty = workerParams.get(DEVICE_FILE_EMPTY_PARAM) === "1";
// the page offers a join: while its copy is still empty nothing is made on its own, the samples included (services/stampedJoin.ts, the head of that file)
if (startEmpty) offerJoinHere(() => true);
// Which saved copy this page runs on (notesHome.ts). `?store=indexeddb` (the page passes its own on) is the test hook for
// a browser without OPFS.
const homeReady = openNotesHome({ temporary, withoutOpfs: workerParams.get("store") === "indexeddb", hadNotes: workerParams.get(BROWSER_APP_HAD_NOTES_PARAM) === "1" });
homeReady.catch(() => {}); // boot() reports it; export and reset ask again
// When the last damage check was and whether it found damage (integrityWatch.ts); kept beside the journal.
const marksReady = temporary ? Promise.resolve(memoryIntegrityMarks()) : openIntegrityMarks();
/** What a damage check found in this page; the page reads it with the save state. */
let damageFound: BridgeSaveState["damage"];
const withDamage = (state: BridgeSaveState): BridgeSaveState => (damageFound ? { ...state, damage: damageFound } : state);
/** Set the moment a check finds damage (before the stored copy is checked): from then on nothing can be kept in this browser,
 *  so a restore or a file taken in is refused up front instead of running in memory and then saying "done". */
let savingRefused = false;
/** When the page last sent a request: the background check waits for a quiet moment. */
let lastRequestAt = performance.now();

// Before anything is downloaded: a dropped download is tried again, for PGlite's own fetches too.
const program = programFiles(new URL("./", import.meta.url), self.fetch.bind(self));
self.fetch = program.fetch;

/** The packaged, already-migrated database (scripts/build-browser.mjs): a first open starts from it
 *  instead of running every migration in the browser. The file is a gzip tar named "snapshot.bin", not "*.gz": Android's
 *  asset packager unpacks ".gz" assets and drops the suffix. PGlite decides "compressed" from the blob's type, which a
 *  host gives by file name, so the type is set here and does not depend on the host. */
async function packagedSnapshot(): Promise<Blob> {
  const response = await fetch(new URL("./snapshot.bin", import.meta.url));
  return new Blob([await response.arrayBuffer()], { type: "application/x-gzip" });
}

async function boot() {
  // whether this worker is one of the owner's devices, before anything asks whether a join is offered here (the sample notes below)
  settlePeerSwitch({ temporary });
  const t0 = performance.now();
  post({ t: "boot-phase", phase: "reading-copy" });
  const home = await homeReady;
  const { store, media, journal } = home;
  // A copy that cannot be read is never replaced by the packaged one behind the person's back: boot fails as
  // "damaged-copy" and the page offers its download and 「重新開始」 (reset) explicitly.
  const damaged = (error: unknown) => {
    log.warn("browser", `the saved copy cannot be read: ${String(error)}`);
    return bootFailure("damaged-copy", "the saved copy cannot be read");
  };
  const saved = await store.read().catch((error: unknown) => { throw damaged(error); });
  const firstOpen = saved === undefined;
  post({ t: "boot-phase", phase: "starting-database" });
  // PGlite starts on files that already hold the saved database (its image and the changes after it); a first open has
  // none and loads the packaged database instead.
  const files = await openDatabaseFiles(saved, { track: store.kind !== "none" }).catch((error: unknown) => { throw damaged(error); });
  useDatabaseFilesystem(() => files.filesystem);
  useDatabaseSnapshot(async () => (saved ? undefined : packagedSnapshot()));

  // Is this copy one this build can open? A copy newer than the app is refused before anything is changed; an older
  // one is brought up to date in memory, and only after that works is it saved over (the old copy stays until then).
  const bundled = (await listMigrations()).map((m) => m.version);
  // The first query starts Postgres: on files rebuilt from a saved copy, a failure here is that copy's.
  const applied = await appliedMigrations().catch((error: unknown) => { throw saved ? damaged(error) : error; });
  const verdict = judgeSchema(applied, bundled);
  post({ t: "boot-phase", phase: "upgrading" });
  if (verdict.kind === "newer") throw bootFailure("newer-copy", "the saved copy was made by a newer version of the app");
  try {
    await migrate({ seedNativeActor: false });
  } catch (error) {
    log.warn("browser", `upgrading the saved copy failed: ${String(error)}`);
    throw bootFailure("upgrade-failed", "the saved copy could not be brought up to date");
  }
  const upgraded = verdict.kind === "upgrade" && applied.length > 0 ? verdict.pending.length : 0;
  const schema = bundled[bundled.length - 1] ?? "";
  // Before this boot's first write: a copy is its own node (the packaged database carries no node id).
  const ownNodeIdMade = await ensureOwnNodeId();
  const workspaceId = await getWorkspaceId();
  await loadWorkspaceClock(workspaceId);
  await (await auth.$context).runMigrations();
  await backfillModuleImports();

  useMediaFiles(media.files);
  useImageCodec(canvasImageCodec);
  await media.files.sweepIncomplete();
  await finishPendingMediaRemovals();
  // Not awaited: catalog rows from before migration 344 get their hash from the stored file (services/mediaHashBackfill.ts).
  void backfillMediaHashes().catch(() => { /* tried again at the next start */ });

  post({ t: "boot-phase", phase: "finishing" });
  const session = createLocalSession(app, auth.api as never);
  await session.signIn();

  const startSeq = saved?.meta.journalSeq ?? 0;
  journal?.startAfter(startSeq);
  const progress = { executed: startSeq, skipped: 0 };

  const database = await pglite!.database();
  const saveLoop = createSaveLoop({
    queue,
    store,
    files,
    // Through the pool's own lock: a save is never taken while some transaction still holds the connection. This is also
    // what makes `files.takeChange()` see every write: PGlite reports a query's writes when it ends, and every query goes
    // through this pool (a query run straight on PGlite outside the queue and the pool would break that).
    // PGlite reports its writes at the end of each query; asking once more before taking costs nothing and covers one that
    // has not (databaseFiles.ts: a change is only what PGlite has reported).
    hold: async (take) => {
      const held = await pglite!.connect();
      try { await database.syncToFs(); return await take(); } finally { held.release(); }
    },
    // Straight on PGlite (the pool's lock is held): the changed pages go to their files and the log can be recycled, so the
    // image holds little log and opening it replays little.
    beforeImage: async () => { await database.exec("CHECKPOINT"); },
    writeMark: async () => (await pglite!.query("SELECT txid_snapshot_xmax(txid_current_snapshot())::text AS mark")).rows[0].mark as string,
    report: (state) => post({ t: "save-state", state: withDamage(state) }),
    meta: () => home.stamp(progress.executed, schema),
    onDurable: (meta) => home.durable(meta),
  });
  saveLoop.setJournal({ journal: journal !== undefined });
  // The damage check (integrityWatch.ts). A slice holds the queue and the pool's connection, as a copy does.
  const liveSlice: RunSlice = (work) => queue.run(async () => {
    const held = await pglite!.connect();
    try { return await work(onHeldConnection(held)); } finally { held.release(); }
  });
  const marks = await marksReady;
  const watch = temporary ? undefined : createIntegrityWatch({
    check: () => checkDatabase(liveSlice, nextTurn),
    marks,
    stopSaving: async () => { savingRefused = true; await saveLoop.stop("damaged"); },
    checkStoredCopy: async () => { const saved = await store.read(); return saved ? checkSavedDatabase(saved, nextTurn) : "none"; },
    report: (damage) => { damageFound = damage; post({ t: "save-state", state: withDamage(saveLoop.state()) }); },
    quietForMs: () => performance.now() - lastRequestAt,
    log: (line) => log.warn("browser", `damage check: ${line}`),
  });
  // An earlier check found damage: this start (from the stored copy, plus the log replayed on top) is checked before anything
  // is saved. The replay below therefore does not let the save loop see its writes; they are saved after the check.
  let suspect = !firstOpen && watch !== undefined && (await marks.read().catch(() => NO_MARK)).suspect;
  const noteWrites = async () => { if (!suspect) await saveLoop.afterJob(); };
  // a background job's writes are saved like a request's (saveLoop.ts savingJobRunner)
  useJobRunner(savingJobRunner(queue, { afterJob: noteWrites }));
  hostQueue.onHeldDone(noteWrites);

  let seeded = await sampleNotesState();
  let welcome: string | null = null;
  if (temporary && !startEmpty) {
    welcome = await startTemporarySession((request) => session.fetchAsLocalUser(request), session.origin, workerParams.get(BROWSER_APP_LANG_PARAM) ?? "");
  } else if (firstOpen && !seeded && !joinOfferedHere()) {
    // a first open is the packaged database, empty by construction: offered here means waiting (services/stampedJoin.ts)
    await seedSampleNotes((request) => session.fetchAsLocalUser(request), session.origin, parseLocalPlace(workerParams.get(BROWSER_APP_PLACE_PARAM)));
    seeded = true;
    welcome = await welcomeNoteId();
  }

  let hiddenSeedTags = 0;
  if (!temporary) {
    hiddenSeedTags = await queue.run(() => hideRetiredSeedTags((request) => session.fetchAsLocalUser(request), session.origin))
      .catch((error) => { log.warn("browser", `hiding the retired seed tags failed: ${String(error)}`); return 0; });
  }

  // Writes the last page logged but never got into a copy (it was closed or reloaded right after an edit).
  const report = { upgraded, recovered: 0, recoveryFailed: 0 };
  const logged = journal ? await journal.after(startSeq) : [];
  // The opening screen says how far this is: a long log takes long (every entry is a whole request, saveLoop.ts MAX_UNSAVED_CHANGES).
  let replayed = 0;
  const say = () => post({ t: "replay-progress", done: replayed, total: logged.length });
  if (logged.length) say();
  let saidAt = performance.now();
  for (const entry of logged) {
    await queue.run(async () => {
      try {
        const response = await withIdSeed(entry.seed, () => session.fetchAsLocalUser(toRequest(entry, session.origin), entry.body?.byteLength));
        await response.arrayBuffer();
        // A 4xx now is what it was then (a refused edit); only a server-side failure means a change was lost.
        if (response.ok) report.recovered++; else if (response.status >= 500) report.recoveryFailed++;
      } catch (error) {
        log.warn("browser", `replaying a logged change failed: ${String(error)}`);
        report.recoveryFailed++;
      }
      progress.executed = entry.seq;
      await noteWrites();
    });
    replayed++;
    if (performance.now() - saidAt > 250 || replayed === logged.length) { say(); saidAt = performance.now(); }
  }

  // After the replay, so a tag the last page used or changed is seen as used or changed (seedTags.ts).
  if (!temporary) {
    hiddenSeedTags += await queue.run(() => hideUnusedSeedTags((request) => session.fetchAsLocalUser(request), session.origin))
      .catch((error) => { log.warn("browser", `hiding the unused built-in tags failed: ${String(error)}`); return 0; });
  }

  // Background work is limited to what makes sense with the page open and no network:
  // the day rolling over, recurring tasks, cascades a closed tab interrupted, note links.
  startWorkspaceClockReload();
  startDispatcherCatchup();
  // The page hears which rows changed the moment a write commits, through the same event stream a server sends (services/rowsChanged.ts).
  startRowChangeListener().catch((err) => log.warn("row-changes", `could not listen for row changes: ${String(err)}`));
  // Damage found again stops saving (the watch does it) before anything below could save.
  if (suspect) { await watch!.checkNow(); suspect = false; }
  // The tasks module's own loop (recurring tasks roll forward); the RSS and reminder loops need a server and are not started.
  startModuleBackground(MODULES.filter((module) => module.id === "tasks"));
  void queue.run(() => deriveStaleNoteLinks()).catch((err) => log.warn("wikilink", `note link backfill failed: ${String(err)}`));
  // Notes written the old way (`^id` marks, `[[筆記#^id]]` links), upgraded or imported, are converted only by this pass.
  // Each note is its own turn of the queue (`ownSteps`): a first pass over many notes does not keep the page waiting.
  startPeriodicJob({ name: "block-marker-repair", everyMs: 6 * 60 * 60 * 1000, runFirstAfterMs: 5_000, exclusive: true, ownSteps: true }, async () => {
    await repairBlockMarkers({ step: async (job) => { await nextTurn(); return runOnHost(job); } });
  });
  // One of the owner's devices, when the build switched the transport on (browser/peerNode.ts): its schedule, and what a closed tab left
  startPeerNode({ saveLoop, answerRoom: forwardToHub });

  // Learn the write mark; on a first open the sample notes are in no copy yet, so one is due.
  await queue.run(async () => { await saveLoop.afterJob(); });
  // A first open, an upgrade and a recovery each leave something that is in no copy yet: save it before the page starts.
  if (firstOpen || ownNodeIdMade || hiddenSeedTags > 0 || upgraded > 0 || report.recovered + report.recoveryFailed > 0) {
    saveLoop.markUnsaved();
    if (upgraded > 0 || report.recovered > 0 || startEmpty) await saveLoop.flush();
  }
  watch?.start();
  log.info("browser", `ready in ${Math.round(performance.now() - t0)} ms (${firstOpen ? "first open" : "saved copy"})`);
  return { session, saveLoop, home, progress, firstOpen, seeded, welcome, report, temporary, watch };
}

/** The migrations the saved copy has (empty for a new database or one without the table). */
async function appliedMigrations(): Promise<string[]> {
  try {
    return (await pool.query("SELECT version FROM schema_migrations")).rows.map((row: { version: string }) => row.version);
  } catch {
    return [];
  }
}

const bootMs0 = performance.now();
/** A program file that never came fails the start as what it is, whatever the step that needed it makes of it (PGlite may
 *  wait forever, `migrate` would say the upgrade failed). */
const programLost = program.lost.catch((error: unknown) => { throw bootFailure("not-downloaded", String(error)); });
const ready = Promise.race([boot(), programLost]);
ready.then(
  (running) => {
    post({ t: "ready", firstOpen: running.firstOpen, bootMs: Math.round(performance.now() - bootMs0), store: running.home.store.kind, otherCopy: running.home.otherCopy, unsureOfCopy: running.home.unsureOfCopy, forOtherCopy: running.home.forOtherCopy, seeded: running.seeded, temporary: running.temporary, welcomeNoteId: running.welcome, ...running.report });
    post({ t: "save-state", state: withDamage(running.saveLoop.state()) });
  },
  async (error) => post({ t: "boot-failed", kind: bootFailureKind(error), message: error instanceof Error ? error.message : String(error), otherCopy: (await homeReady.catch(() => undefined))?.otherCopy ?? "none" }),
);

let restoreRelay: RestoreRelay | undefined;
const restoreRelayOf = (running: Running): RestoreRelay => (restoreRelay ??= createRestoreRelay({
  saveLoop: running.saveLoop,
  temporary: running.temporary,
  startHeld: hostQueue.startHeld,
  onNoJob: () => log.warn("browser", "a restore answer named no job; its end is not waited for"),
}));

const readers = new Map<number, ReadableStreamDefaultReader<Uint8Array>>();
/** Requests answered outside the queue that the page may give up on while they wait for the server. */
const leaving = new Map<number, AbortController>();

function toRequest(message: Pick<BridgeRequest, "method" | "path" | "headers" | "body">, origin: string, signal?: AbortSignal): Request {
  const method = message.method.toUpperCase();
  return new Request(new URL(message.path, origin).href, {
    method,
    headers: message.headers,
    signal,
    ...(method === "GET" || method === "HEAD" || message.body === null ? {} : { body: message.body }),
  });
}

const respond = (id: number, status: number, body: unknown) => {
  const bytes = new TextEncoder().encode(JSON.stringify(body)).buffer as ArrayBuffer;
  post({ t: "head", id, status, statusText: "", headers: [["content-type", "application/json"]] });
  post({ t: "chunk", id, data: bytes }, [bytes]);
  post({ t: "end", id });
};

async function answer(running: Running, message: BridgeRequest): Promise<void> {
  const { id } = message;
  const path = message.path.split("?")[0];
  // The person is always signed in here; signing out would only lock them out of their own notes.
  if (path === "/api/auth/sign-out") return respond(id, 200, { success: true });
  if (path === BROWSER_APP_STATE_PATH) {
    // `?node=1`: also say a one-way name of this copy's node id (hashed on each ask, so only the tests that compare two copies ask).
    const withNode = new URL(message.path, "http://localhost").searchParams.get("node") === "1";
    const usage = await running.home.media.files.usage().catch(() => ({ files: 0, bytes: 0 }));
    return respond(id, 200, { ...withDamage(running.saveLoop.state()), sampleNotes: await queue.run(() => sampleNoteCount()), ownNotes: await queue.run(() => personalNoteCount()), ownNode: withNode ? await queue.run(() => ownNodeFingerprint()) : null, media: { ...usage, store: running.home.media.kind }, temporary: running.temporary });
  }
  if (path === BROWSER_APP_CLEAR_SAMPLES_PATH) {
    const cleared = await queue.run(async () => {
      const n = await clearSampleNotes((request) => running.session.fetchAsLocalUser(request), running.session.origin);
      await running.saveLoop.afterJob();
      return n;
    });
    return respond(id, 200, { cleared });
  }

  if (savingRefused && isRestoreApply(message.method, path)) return respond(id, 409, damageRefusal(damageFound));

  const refused = unavailableInBrowserApp(message.method, path);
  if (refused) return respond(id, 501, { error: "browser_app_unavailable", detail: `${refused.feature} is not in the browser app` });

  // 「現在同步」 and the live-editing channel wait for the owner's server without holding the queue (browser/peerNode.ts)
  const left = new AbortController();
  leaving.set(id, left);
  const outside = await answerOutsideQueue(message.method, path, () => toRequest(message, running.session.origin, left.signal)).finally(() => leaving.delete(id));
  if (outside && isEventStream(outside)) {
    post({ t: "head", id, status: outside.status, statusText: outside.statusText, headers: [...outside.headers.entries()] });
    await relayStream(id, outside);
    return;
  }
  if (outside) {
    const data = await outside.arrayBuffer();
    post({ t: "head", id, status: outside.status, statusText: outside.statusText, headers: [...outside.headers.entries()] });
    if (data.byteLength) post({ t: "chunk", id, data }, [data]);
    post({ t: "end", id });
    return;
  }

  let streaming: Response | null = null;
  await queue.run(async () => {
    // Write ahead: the change is in the journal before the backend runs it, and so before the page is told it is saved.
    let logged = 0;
    let seed: string | undefined; // the ids the request cannot name, the same on a replay (services/madeIds.ts)
    if (running.home.journal && isJournaled(message.method, path)) {
      // a create the page named no id for gets one now, so a replay makes the row the page was answered with (journal.ts)
      message = withCallerId(message);
      seed = crypto.randomUUID();
      if (message.body && message.body.byteLength > MAX_BODY_BYTES) running.progress.skipped++;
      else logged = await running.home.journal.append({ method: message.method, path: message.path, headers: message.headers, body: message.body, seed }).catch(() => { running.progress.skipped++; return 0; });
      running.saveLoop.setJournal({ journalSkipped: running.progress.skipped });
    }
    try {
    const run = () => withIdSeed(seed, () => running.session.fetchAsLocalUser(toRequest(message, running.session.origin), message.body?.byteLength));
    let response = await run();
    if (response.status === 401 && !path.startsWith("/api/auth/")) {
      // The session expired while the tab stayed open: sign in again and repeat the request once.
      await running.session.signIn();
      response = await run();
    }
    const headers = [...response.headers.entries()];
    if (isEventStream(response)) {
      // A stream stays open for the life of the page: read it outside the queue (it only relays in-memory ticks).
      post({ t: "head", id, status: response.status, statusText: response.statusText, headers });
      streaming = response;
      return;
    }
    if (response.headers.get("content-type")?.startsWith("application/x-ndjson") && response.body) {
      // The file for another device (GET /api/snapshot) can be hundreds of MB: relayed a piece at a time while the queue is held
      // (it reads the database as it goes), never gathered here. The page writes it to a file as it arrives.
      post({ t: "head", id, status: response.status, statusText: response.statusText, headers });
      const reader = response.body.getReader();
      readers.set(id, reader);
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          const piece = value.slice().buffer;
          post({ t: "chunk", id, data: piece }, [piece]);
        }
        post({ t: "end", id });
      } catch {
        post({ t: "failed", id, message: "the file could not be made" });
      } finally {
        readers.delete(id);
      }
      return;
    }
    // A restore's "started" names its job; a poll of a restore the browser did not store says so instead of "done" (restoreKept.ts).
    const answered = await restoreRelayOf(running).relay(message.method, path, response);
    const { body: data, status, restoreJob } = answered;
    // Before the page hears the answer: once it has, "unsaved" must already be true, or a page that closes right
    // after its last edit would see "everything is saved" for a change that is only in memory.
    if (message.method.toUpperCase() !== "GET" && message.method.toUpperCase() !== "HEAD") await running.saveLoop.afterJob();
    post({ t: "head", id, status, statusText: response.statusText, headers: answered.headers });
    if (data.byteLength) post({ t: "chunk", id, data }, [data]);
    post({ t: "end", id });
      // A restore keeps working after it answered "started": its job is held until now (hostQueue.ts) and started here.
      // The browser app runs one thing at a time, so the queue is held until it is done: a request in the middle of
      // its batches would share its transaction. The page's progress polls wait behind it and are answered at the end.
      // The page's progress poll waits behind this job, so it hears "done" only when the browser has the notes.
      if (restoreJob) await restoreRelayOf(running).afterRestore(restoreJob);
    } finally {
      if (logged) running.progress.executed = logged;
    }
  });

  const stream = streaming as Response | null;
  if (stream) await relayStream(id, stream);
}

const isEventStream = (response: Response) => Boolean(response.body) && response.headers.get("content-type")?.startsWith("text/event-stream") === true;

/** A stream's pieces to the page, until it ends or the page cancels it. */
async function relayStream(id: number, stream: Response): Promise<void> {
  const reader = stream.body!.getReader();
  readers.set(id, reader);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const data = value.slice().buffer;
      post({ t: "chunk", id, data }, [data]);
    }
    post({ t: "end", id });
  } catch {
    post({ t: "end", id });
  } finally {
    readers.delete(id);
  }
}

/** Take the file another device made into this copy: POST /api/snapshot with the file read as a stream (a piece at a time; the
 *  bridge's ordinary request would gather the whole body first). Holds the queue until it ends, so nothing else writes during it
 *  (the backend refuses ordinary writes meanwhile too: workspace_joining). A taken file is saved to the browser's storage before
 *  "done" is said; a file refused or cut off before its notes are all in leaves the empty copy the backend guarantees. Once the notes are
 *  in, the answer is a success that says where their earlier versions are (`history`; a refusal of those does not undo the notes), and
 *  the same file again brings in the rest of them (services/stampedSnapshotStream.ts). */
async function joinFile(running: Running, id: number, file: Blob): Promise<void> {
  let readBytes = 0;
  let saidAt = 0;
  const counted = file.stream().pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(piece, controller) {
      readBytes += piece.byteLength;
      controller.enqueue(piece);
      if (performance.now() - saidAt > 200) { saidAt = performance.now(); post({ t: "join-progress", id, readBytes, totalBytes: file.size }); }
    },
    flush() { post({ t: "join-progress", id, readBytes: file.size, totalBytes: file.size }); },
  }));
  let result: FromWorker = { t: "join-result", id, ok: false, status: 0, error: null, detail: null, kept: false };
  if (savingRefused) {
    post({ ...result, status: 409, ...damageRefusal(damageFound) });
    return;
  }
  let stored = false;
  await queue.run(async () => {
    try {
      const request = new Request(new URL(DEVICE_FILE_PATH, running.session.origin).href, {
        method: "POST", headers: { "content-type": "application/x-ndjson" }, body: counted, duplex: "half",
      } as RequestInit);
      const response = await running.session.fetchAsLocalUser(request);
      const body = (await response.json().catch(() => ({}))) as { error?: string; detail?: string; pages?: number; rows?: number; history?: "done" | "arriving" | "missing"; historyScope?: "all" | "body"; historyLeftOut?: number; historyRefused?: string | null };
      // Whatever the answer, what the database now holds is written before it is said, and every answer says whether it was (`kept`): the page asks this database
      // what it holds only when it is what the next load has (mayBeSaidDone). One place for every way the screen could say "here": a refusal after the notes
      // are in memory (an error without a code is thrown after `rows-done` and the join is not given up) is the same as a success here.
      await running.saveLoop.afterJob();
      await running.saveLoop.flushInJob();
      const state = running.saveLoop.state();
      const kept = mayBeSaidDone(state, temporary);
      stored = kept;
      // why it was not kept, for the words only: no copy at all here (a private window, site data blocked) or a write the browser refused (full, or blocked)
      const notKept = state.store === "none" ? "no-storage" : "write-failed";
      if (response.ok) {
        // The notes are in memory only if the browser did not store the copy: that is not "brought over". The page starts again from what is stored.
        result = !kept
          ? { t: "join-result", id, ok: false, status: 507, error: "join_not_kept", detail: notKept, kept: false }
          : { t: "join-result", id, ok: true, pages: body.pages ?? 0, rows: body.rows ?? 0, history: body.history ?? "done", historyScope: body.historyScope ?? "all",
              historyLeftOut: body.historyLeftOut ?? 0, historyRefused: body.historyRefused ?? null };
      } else {
        result = { t: "join-result", id, ok: false, status: response.status, error: body.error ?? null, detail: kept ? body.detail ?? null : notKept, kept };
      }
    } catch (error) {
      log.warn("browser", `taking in a file failed: ${String(error)}`);
    }
    // Not kept (or no answer at all): the screen says what the next load has, which is the copy stored before this file. What memory holds now must never be
    // written over it, not by a timer and not by the flush of the page being hidden (BrowserAppShell onPageHide), so this page saves nothing more; every way on
    // from that screen is a reload.
    if (!stored) await running.saveLoop.stop();
  });
  post(result);
}

self.onmessage = async (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.t === "cancel") { leaving.get(message.id)?.abort(); void readers.get(message.id)?.cancel().catch(() => {}); return; }
  // These two work when the start failed too: they are how a person gets out of "the saved copy cannot be opened".
  if (message.t === "export-copy") {
    // A read that fails is said as such ("unreadable"), not as "nothing saved".
    const saved = await homeReady.then((home) => home.store.read()).then((found) => found ?? null, (error: unknown) => { log.warn("browser", `the saved copy cannot be read for download: ${String(error)}`); return "unreadable" as const; });
    const copy = saved && saved !== "unreadable" ? await copyForDownload(saved) : null;
    if (copy && !copy.complete) log.warn("browser", "some saved changes could not be applied: the download lacks the latest ones");
    const data = copy ? await copy.file.arrayBuffer() : null;
    post({ t: "copy", id: message.id, data, complete: copy?.complete ?? true, unreadable: saved === "unreadable" }, data ? [data] : []);
    return;
  }
  if (message.t === "reset") {
    // No copy may land after the erase below: stop the save loop first (a save in flight finishes before it).
    // A start that failed has no loop: nothing is writing.
    const started = await ready.catch(() => undefined);
    started?.watch?.stop();
    await started?.saveLoop.stop();
    // A start that could not reach the notes has nothing it may erase.
    // an erase the browser refused is said as such: the page must not go on as if the notes were gone
    try {
      await (await homeReady.catch(() => undefined))?.startOver();
    } catch (error) {
      log.warn("browser", `the saved copy could not be erased: ${String(error)}`);
      post({ t: "done", id: message.id, failed: true });
      return;
    }
    await (await marksReady).clear().catch(() => {});
    post({ t: "done", id: message.id });
    return;
  }
  if (message.t === "use-other-copy") {
    // Works when the start failed too: the failure screen offers the other copy. What is only in memory goes into the copy it
    // belongs to first. Only once the switch is recorded does this page stop saving (it is reloaded then); a switch that could
    // not be recorded changes nothing, and the page is told so.
    const started = await ready.catch(() => undefined);
    const home = started?.home ?? await homeReady.catch(() => undefined);
    try {
      if (!home) throw new Error("no notes to switch from");
      await started?.saveLoop.flush();
      await home.useOtherCopy();
    } catch (error) {
      log.warn("browser", `the other copy could not be chosen: ${String(error)}`);
      post({ t: "done", id: message.id, failed: true });
      return;
    }
    started?.watch?.stop();
    await started?.saveLoop.stop();
    post({ t: "done", id: message.id });
    return;
  }
  let running: Awaited<typeof ready>;
  try { running = await ready; } catch { return; }
  if (message.t === "request") {
    lastRequestAt = performance.now();
    answer(running, message).catch((error) => post({ t: "failed", id: message.id, message: error instanceof Error ? error.message : String(error) }));
  } else if (message.t === "join-file") {
    void joinFile(running, message.id, message.file);
  } else if (message.t === "flush") {
    await running.saveLoop.flush();
    post({ t: "done", id: message.id });
  }
};
