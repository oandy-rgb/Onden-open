import { applyTagCatalog, restoreTagCatalog } from "./tagProjection";
import { prepareLocalDatabase } from "./localDbSchema";
import { createInitializationGate } from "./initializationGate";
import { upsertWorkspaceInto, updateWorkspaceSettingsInto, readWorkspaceSettings, readWorkspaceModules, writeWorkspaceModules, readLineWords, writeLineWords, type WorkspaceSettings } from "./workspaceMirror";
/// <reference lib="webworker" />
import { decodeTaskRow, upsertTaskInto } from "./taskMirror";
// ───────────────────────────────────────────────────────────────────────────
// localDb worker — owns the entire sql.js instance off the main thread.
//
// Previously sql.js initialised AND ran every query inline on the main thread
// (only db.export() was idle-deferred), so opening or searching a large local
// vault (10k+ nodes) janked the UI. This worker hosts init, all queries, and
// the periodic export/IndexedDB save behind a thin postMessage RPC, so the
// bootstrap hydration and search never block rendering. The main-thread shim
// (localDb.ts) keeps the same async public API and just forwards calls here.
// ───────────────────────────────────────────────────────────────────────────
import initSqlJs from "sql.js";
import type { BindParams, Database, SqlJsStatic } from "sql.js";
import type { Bootstrap, ContentNode, NodeEdge, NodeTask, NodeAttribute, NotePointer, AiSuggestion, Workspace, Canvas, CanvasMeta, CanvasData, Tag } from "./api";
import type { CanvasMembershipChange } from "./canvasMemberships";
import type { LinkBinding, NoteAnchor } from "./blockAnchorStore";
import { idbAdoptLegacy, idbIsStale, idbLoad as idbLoadStored, idbSave as idbSaveStored } from "./indexedDbStorage";
import { createPersistScheduler } from "./persistScheduler";
import {
  endedWrite, journalAppend, journalAvailable, journalClear, journalDrop, journalRead, journalScopeKey, lastSeq, latestBySession, mergeApplied,
  queuingOf, replayJournalInto, unappliedEntries, type JournalApplied, type JournalOp, type JournalRow,
} from "./localDbJournal";
import { SLIM_MODE_NODE_THRESHOLD } from "./slimMode";
import { persistBootstrapInto, persistBootstrapMetaInto, fillAttributesInto, planDrawingDownload, replaceStaleCopiesInto, drawingCopyKey, type DrawingIndexEntry, type LocalDrawingCopy, persistTagCatalogInto, slimBootstrapNodeDrops, dropNodeFromMirror, applyCanvasMembershipChangeInto, putGraphPositionInto, applyNoteAnchorDeltaInto, NOTE_ANCHORS_SELECT, applyLinkBindingDeltaInto, NOTE_LINK_BINDINGS_SELECT } from "./localDbPersist";
import { installUuidPolyfill, randomUUID } from "./uuid";
import { webCryptoSha256 } from "./hex";
import { projectPendingNotes, projectPendingAttributeRows, projectPendingAttributeList, missingPendingNoteCreations, UNLISTED_ATTRS } from "./pendingNoteProjection";
import { withoutTypedRows } from "./typingMarks";
import { queuedTaskIds, writeTargets, targetIds, parseStoredTargets, type WriteTarget } from "./pendingWriteTargets";
import type { QueuedTaskEdits } from "./pendingTaskProjection";
import type { AppliedSyncDelta, CopyWatermark, LocalDbEvent, LocalDbPing, LocalDbPong, RejectedRequest, SyncDelta } from "./localDb";
import { upsertNodeInto, upsertEdgeInto, upsertPointerInto, upsertAttributeInto, reindexNodeText } from "./localMirror";
import { higherPosition, isCurrentAnswer } from "./answerPositions";
import { LocalDbError, copyTooNewError, type LocalDbErrorCode } from "./localDbErrors";
import { IN_JSON_LIST, PUT_SYNC_STATE, putSyncState } from "./mirrorSql";
// The subpath, not the package root: the root pulls in the markdown pipeline,
// which needs a DOM a worker lacks (test/workerImports.test.ts).
import { LOCAL_INDEX_LIMIT } from "./noteSearch";
import { queryTerms } from "@onden/markdown/snippet";
import type { LocalSearchHit } from "./localSearchSnippets";
import { pageTextPlain } from "@onden/markdown/page-text";
import type { CanvasMembership } from "@onden/contract";
import { isTag } from "@onden/markdown/contract";

// Drawings and placed stickers stay out of the in-memory attribute map (their readers load them on open); the keys of bootstrap.ts's lean bootstrap.
// `pdf_text` (the text of a PDF's pages, up to ~60,000 characters a note) and `pdf_lines` (the same text with where it is) stay out for the
// same reason; the server's search reads the text, this device's does not.
const DRAWING_KEYS_SQL = UNLISTED_ATTRS.map((k) => `'${k}'`).join(", ");

// A Worker has its own `crypto` realm separate from the main thread, so the
// secure-context randomUUID fallback (insecure LAN-IP HTTP self-host) must be
// installed here too — otherwise queued writes lose their idempotency key.
installUuidPolyfill();

// Per-attribute / sync delta shapes (mirrored in localDb.ts for the client).


type PendingWrite = { id: number; method: string; path: string; body: string | null; idem_key: string | null; attempts: number; targets?: WriteTarget[]; made_at?: number | null; handed_at?: number | null };
type RejectedWrite = PendingWrite & { rejection: string };

let SQL: SqlJsStatic | null = null;
let db: Database | null = null;
// Pinned by the first RPC, before initialization. null is the unscoped legacy
// store (no current page opens it; fixtures do).
let storageScope: string | null | undefined;
// Pinned with it: this account owns the old unscoped native store and moves it
// onto its own key when it has none yet (lib/accountStorage).
let adoptLegacy = false;

// Imports replace the database. RPCs and background snapshots share this queue
// so an older snapshot cannot land after a replacement, and no caller can
// observe a candidate before its durable commit. A rejected operation does not
// prevent the next operation from running.
let databaseWork: Promise<unknown> = Promise.resolve();
function enqueueDatabaseWork<T>(work: () => Promise<T>): Promise<T> {
  const result = databaseWork.then(work);
  databaseWork = result.catch(() => {});
  return result;
}

async function getSql(): Promise<SqlJsStatic> {
  if (!SQL) {
    // The browser app is served from any path (a preview address per pull request), so its files are found next to the
    // page's assets; the web build and the dev server keep them at the site's root.
    // (Plain string work on the worker's own address: Vite rewrites `new URL(template, import.meta.url)` into an asset lookup.)
    const nextToAssets = import.meta.env.VITE_BROWSER_APP === "true";
    const pageRoot = import.meta.url.slice(0, import.meta.url.lastIndexOf("/assets/") + 1);
    SQL = await initSqlJs({ locateFile: (file) => (nextToAssets ? `${pageRoot}sql.js/${file}` : `/sql.js/${file}`) });
  }
  return SQL;
}

function getDb(): Database {
  if (!db) throw new Error("SQLite not available");
  return db;
}

// Saving. sql.js can only persist the WHOLE database (`db.export()`, 35–100 MB
// at 20k notes), so the snapshot is saved coalesced and off the hot path:
//
// - A durable change (a queued write, its rejection or removal, a note or
//   canvas delete) is appended to the journal (lib/localDbJournal): one small
//   IndexedDB record, committed before the RPC resolves. The snapshot then
//   follows lazily as compaction (`compact`, 15 s, or after 200 records).
// - A mirror change (sync, bootstrap, bodies) can be fetched again, so it only
//   marks the snapshot dirty (`persist`, 2 s debounce + idle).
// - Without a journal (no IndexedDB, or its write failed) a durable change
//   awaits one whole snapshot save, as before.
//
// The scheduler's own pagehide/beforeunload barrier is a no-op here (no
// `window`); the owner relays the main thread's pagehide and
// visibilitychange→hidden as a `flushLocalDbSync` RPC (see localDb.ts).
const journalSession = randomUUID();
let journalSeq = 0;
// Per session, the journal records the in-memory database contains (written
// into each snapshot as sync_state 'journal_applied').
let journalApplied: JournalApplied = {};
let journalOn = journalAvailable();

// A temporary session (lib/temporarySession.ts) keeps nothing in the browser: the copy lives in this worker's memory only
// and is never read from or written to IndexedDB, and there is no journal (it is IndexedDB too). The page says so with
// every request (`temporary`); everything else about the copy works as it always does.
let memoryOnly = false;
const idbLoad = (scope: string | null): Promise<ArrayBuffer | null> => (memoryOnly ? Promise.resolve(null) : idbLoadStored(scope));
const idbSave = (buffer: ArrayBuffer, scope: string | null, options: { replace?: boolean }): Promise<void> => (memoryOnly ? Promise.resolve() : idbSaveStored(buffer, scope, options));
const idbStaleCheck = (scope: string | null): Promise<boolean> => (memoryOnly ? Promise.resolve(false) : idbIsStale(scope));
let journalRecordsSinceSnapshot = 0;
const COMPACT_AFTER_RECORDS = 200;
/** Characters of queued request bodies journaled since the snapshot (journalChars), and the largest single record's. */
let journalCharsSinceSnapshot = 0;
let largestRecordSinceSnapshot = 0;
/** Past either bound the snapshot is taken at once instead of after a quiet moment. Counting records alone is not enough:
 *  a record of a large drawing's save is megabytes, and while a person writes (pen-ups, the drawing's saves at each short
 *  pause) the debounced saves keep being re-armed, so a few hundred records could fill the device's quota.
 *  The size bound is several times the largest record, never less than COMPACT_NOW_CHARS: one save of a
 *  2,000-stroke PDF is 16 MB, and a bound that one save reaches would export the whole database at every pause, with the
 *  next pen-ups' records waiting behind it. One forced save at a time (`snapshotForced`); the
 *  journal stays within these bounds plus what arrives while that save is written. */
const COMPACT_NOW_RECORDS = 1_000;
const COMPACT_NOW_CHARS = 16_000_000;
const COMPACT_NOW_LARGEST_RECORDS = 4;
let snapshotForced = false;
function journalOverBound(): boolean {
  return journalRecordsSinceSnapshot >= COMPACT_NOW_RECORDS
    || journalCharsSinceSnapshot >= Math.max(COMPACT_NOW_CHARS, COMPACT_NOW_LARGEST_RECORDS * largestRecordSinceSnapshot);
}
/** What a record weighs against COMPACT_NOW_CHARS: a queue row's body (a drawing's save is the large one); other records are small. */
function journalChars(op: JournalOp): number {
  return op.t === "pw.put" ? (op.row.body?.length ?? 0) : 0;
}

function journalKey(): string {
  return journalScopeKey(storageScope!);
}

function readJournalApplied(d: Database): JournalApplied {
  try {
    const raw = d.exec("SELECT value FROM sync_state WHERE key='journal_applied'")[0]?.values[0]?.[0];
    const parsed = typeof raw === "string" ? JSON.parse(raw) as unknown : null;
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => typeof v === "number")) as JournalApplied;
  } catch { return {}; }
}

function stampJournalApplied(d: Database, applied: JournalApplied): void {
  putSyncState(d, "journal_applied", JSON.stringify(applied));
}

// Durable changes neither the journal nor a stored snapshot has yet (the journal record failed): adopting another
// tab's copy replays them onto it.
const unjournaled = new Set<JournalOp>();

// Which copy this is (sync_state): set when one is started, from nothing or again after the browser removed the stored
// one. A stored copy with another id does not descend from ours, so ours hands it the queue. Except a copy that replaced
// another on purpose (wipe, import): what it holds and leaves out stands, and ours hands it nothing.
const COPY_ID = "copy_id";
const REPLACED_COPY = "replaced:";
// The queued writes this tab made or rewrote: a queued write is rewritten only by the tab that keeps it
// (replacePendingWrite), so for these our row is the newest there is.
const writtenHere = new Set<string>();
function copyIdOf(d: Database): unknown {
  return d.exec(`SELECT value FROM sync_state WHERE key='${COPY_ID}'`)[0]?.values[0]?.[0];
}

// This session's entry counts only once it wrote a record.
let journalWrote = false;
function appliedNow(): JournalApplied {
  return journalWrote ? { ...journalApplied, [journalSession]: journalSeq } : { ...journalApplied };
}

// Records the snapshot now contains are deleted; sessions other than this one
// are then forgotten (their remaining records, if any, are newer).
async function dropJournalUpTo(applied: JournalApplied): Promise<void> {
  if (!journalOn || Object.keys(applied).length === 0) return;
  try {
    await journalDrop(journalKey(), applied);
    // Forget only what was dropped: records taken in while the snapshot was being written are still in the journal.
    for (const [session, seq] of Object.entries(journalApplied)) {
      if (seq <= (applied[session] ?? 0)) delete journalApplied[session];
    }
  } catch (error) {
    // Harmless: the snapshot lists them as applied, so loading skips them.
    console.warn("[onden] local journal cleanup failed", error);
  }
}

// This worker's own scope, taken once when the module loads: every message to the page (answers, liveness answers, the
// save notice) goes through it. A worker's scope never changes; reading the global `self` again at send time would, in a
// test that runs this module in-process, reach whatever `self` is by then (the page's window once the test is over, or a
// newer worker).
const port = self as unknown as {
  postMessage(message: LocalDbResponse | LocalDbEvent | LocalDbPong): void;
  onmessage: ((ev: MessageEvent<LocalDbRequest | LocalDbPing>) => void) | null;
};

// Snapshot writes go one at a time, but outside the RPC queue: the export is
// taken inside it (a consistent copy), the IndexedDB write is not, so a slow or
// stalled write no longer holds up addPendingWrite and every other RPC. An
// import or wipe, which replace the database, wait for it first.
let writeTail: Promise<unknown> = Promise.resolve();
let saveFailures = 0;
let backoffTimer: ReturnType<typeof setTimeout> | undefined;
// Whether this worker told the page that its saves work. The page's storage-full notice outlives a worker (one that
// stopped answering is replaced): a new worker says so after its first save that works, or the notice an earlier
// worker raised would stay up, with a Retry that does nothing.
let toldSaveWorks = false;

function startSnapshotWrite(replace: boolean): Promise<void> | null {
  if (!db || memoryOnly || newerCopySeen) return null; // memoryOnly: nothing is kept, so no export of the whole database
  persist.cancel();
  compact.cancel();
  const applied = appliedNow();
  stampJournalApplied(db, applied);
  const covered = [...unjournaled];
  const coveredHandOver = [...handedOver];
  const buf = db.export().buffer as ArrayBuffer;
  const write = writeTail.then(async () => {
    await idbSave(buf, storageScope!, { replace });
    for (const op of covered) unjournaled.delete(op);
    for (const key of coveredHandOver) handedOver.delete(key);
    journalRecordsSinceSnapshot = 0;
    journalCharsSinceSnapshot = 0;
    largestRecordSinceSnapshot = 0;
    if (saveFailures || !toldSaveWorks) {
      saveFailures = 0;
      clearTimeout(backoffTimer);
      backoffTimer = undefined;
      toldSaveWorks = true;
      port.postMessage({ event: "snapshot-save", ok: true } satisfies LocalDbEvent);
    }
    await dropJournalUpTo(applied);
  });
  writeTail = write.catch(() => {});
  return write;
}

const isStale = (error: unknown) => (error as { name?: string } | null)?.name === "SnapshotStaleError";

/** Not saved: retry with a growing wait (a full export of 35–100 MB must not
 *  repeat every two seconds on a full disk) and tell the page once. */
function noteSaveFailed(): void {
  if (saveFailures++ === 0) port.postMessage({ event: "snapshot-save", ok: false } satisfies LocalDbEvent);
  // Saves requested meanwhile wait for this one retry, which saves everything.
  clearTimeout(backoffTimer);
  backoffTimer = setTimeout(() => { backoffTimer = undefined; queueSnapshot(); }, Math.min(2000 * 2 ** saveFailures, 300_000));
}

/** The person asked to try again (the notice's button): save now, without
 *  waiting out the backoff (or, in a new worker, without waiting for a change). A failed manual try says so to the caller only; it
 *  does not count as another automatic failure (the wait would double each
 *  time they press the button). */
async function retrySnapshotSave(): Promise<void> {
  if (saveFailures === 0 && toldSaveWorks) return;
  await writeSnapshotAdoptingStale(false, false);
}

// `queued_at` in SQL, as queuingOf reads it.
const QUEUING = "COALESCE(queued_at, made_at, 0)";
// An end of a queued write (sent, replaced) covers the queued rows of its key queued no later than it, never the same key
// queued again and never a refused copy. A card the person threw away names that one row: a key can hold two refused
// texts (storeRejectedWrite), and the other one stays.
const DELETE_ENDED = `DELETE FROM pending_writes WHERE idem_key = ? AND ${QUEUING} <= ? AND rejection IS NULL`;
const DELETE_DISMISSED = `DELETE FROM pending_writes WHERE idem_key = ? AND ${QUEUING} = ?`;
function hasEnded(d: Database, row: Pick<JournalRow, "idem_key" | "made_at" | "queued_at" | "rejection">): boolean {
  return d.exec("SELECT 1 FROM ended_writes WHERE idem_key=? AND ((dismissed=1 AND queued_at=?) OR (dismissed=0 AND ? AND queued_at>=?))",
    [row.idem_key, queuingOf(row), row.rejection === null ? 1 : 0, queuingOf(row)]).length > 0;
}

/** What ended here leaves the stored copy too, and is marked there (ended_writes). True when that changed it. */
function shareEndedWrites(ours: Database, stored: Database): boolean {
  let changed = false;
  const marked = (key: string, queuing: number, dismissed: number) =>
    stored.exec("SELECT 1 FROM ended_writes WHERE idem_key=? AND queued_at=? AND dismissed=?", [key, queuing, dismissed]).length > 0;
  for (const [key, queuing, dismissed] of (ours.exec("SELECT idem_key, queued_at, dismissed FROM ended_writes ORDER BY queued_at")[0]?.values ?? []) as Array<[string, number, number]>) {
    stored.run(dismissed ? DELETE_DISMISSED : DELETE_ENDED, [key, queuing]);
    changed ||= stored.getRowsModified() > 0;
    if (marked(key, queuing, dismissed)) continue;
    const [sql, params] = endedWrite(key, queuing, dismissed === 1);
    stored.run(sql, params as string[]);
    // Only a mark that stays counts: the copy keeps the newest ones, and storing it again for one it drops never ends.
    changed ||= marked(key, queuing, dismissed);
  }
  return changed;
}

// Queued writes handed to a stored copy and not yet saved with it: they are only in this worker's memory (the journal may
// have gone with the storage), so another adoption hands them over again, under the same rule.
const handedOver = new Set<string>();
const handedKey = (row: Pick<JournalRow, "id" | "idem_key">) => row.idem_key ?? `#${row.id}`;

/** Another tab stored a newer snapshot: ours would erase its compacted queue
 *  writes. Continue from the stored one plus the journal (this tab's own
 *  records are in it). Without a journal, or onto a copy not descended from
 *  ours, this tab's queue is carried over.
 *
 *  No stored copy at all: the site's data was removed under us, by the person
 *  or the browser (our own erase ends this worker first, a wipe stores an empty
 *  copy). What this tab holds stays, to be stored again.
 *
 *  "unsaved": the copy now in memory holds something the stored one does not. */
async function adoptStoredSnapshot(): Promise<"adopted" | "unsaved"> {
  // A save of the database being replaced may still be on its way (queueSnapshot does not wait for it). Landing
  // between the reads below it would pass the generation check this very read just moved, and trim journal
  // records that the copy built here has not seen.
  await writeTail;
  const S = await getSql();
  const saved = await idbLoad(storageScope!);
  if (!saved) {
    await takeInOtherSessions();
    putSyncState(getDb(), COPY_ID, randomUUID());
    return "unsaved";
  }
  const fresh = new S.Database(new Uint8Array(saved));
  let unsaved = false;
  try {
    claimSnapshot(fresh);
    prepareLocalDatabase(fresh);
    const id = copyIdOf(fresh);
    const another = id !== copyIdOf(db ?? fresh);
    const replacedOnPurpose = another && (id === undefined || String(id).startsWith(REPLACED_COPY));
    // First: what ended in either copy is then marked in the stored one, and is not handed over below.
    if (db && !replacedOnPurpose) unsaved = shareEndedWrites(db, fresh);
    if (replacedOnPurpose) handedOver.clear();
    const all = !journalOn || (another && !replacedOnPurpose);
    if (db && (all || handedOver.size > 0)) {
      const rows = db.exec(PENDING_ROW)[0];
      // The writes it lacks and has not seen end, and over a still-queued row the ones this tab wrote itself. Under any
      // other key what it has may be newer than ours.
      const takes = (row: JournalRow) => {
        if (hasEnded(fresh, row)) return false;
        const stored = fresh.exec(
          `SELECT rejection FROM pending_writes WHERE ${row.idem_key === null ? "id=? AND idem_key IS NULL" : "idem_key=?"}`, [row.idem_key ?? row.id])[0];
        if (!stored) return true;
        return row.rejection === null && row.idem_key !== null && writtenHere.has(row.idem_key) && stored.values[0]![0] === null;
      };
      const mine = (rows?.values ?? []).map((v) => Object.fromEntries(rows!.columns.map((c, i) => [c, v[i]])) as JournalRow)
        .filter((row) => (all || handedOver.has(handedKey(row))) && takes(row)).map((row) => ({ t: "pw.put" as const, row }));
      replayJournalInto(fresh, mine.map((op, i) => ({ session: journalSession, seq: i, op })));
      handedOver.clear();
      for (const { row } of mine) handedOver.add(handedKey(row));
      unsaved ||= mine.length > 0;
    }
    await replayJournal(fresh);
    replayJournalInto(fresh, [...unjournaled].map((op, i) => ({ session: journalSession, seq: i, op })));
    // A peer can finish a queued task edit and its corrective read before we wake.
    // The page still shows our edit, and a refusal produced no event to replay.
    // Carry only our outstanding task ids that still exist in the adopted copy.
    if (db) {
      retainTaskReads(fresh, [...heldTaskIds(), ...queuedTaskIds(await getPendingWrites())]);
    }
    // The page shows what this database held (the deltas it applied), not what the stored one holds: continue
    // the sync from the earlier of the two cursors, so the next sync hands the page the changes between.
    const shown = db ? eventCursorIn(db) : null;
    if (shown !== null && shown < (eventCursorIn(fresh) ?? shown)) {
      fresh.run("UPDATE sync_state SET value=? WHERE key='last_event_id'", [String(shown)]);
    } else if (shown !== null && shown > (eventCursorIn(fresh) ?? shown)) {
      // The other way round: the stored copy is older than what this page applied, and the page may already be
      // waiting for an answer asked from its own, later cursor. Applied here, that answer would move the cursor past
      // the changes in between, and no later sync would bring them. So the next request starts from the stored
      // copy's cursor (getLastEventId), whatever lands before it: replaying a change twice is harmless.
      adoptedCursor = eventCursorIn(fresh);
    }
  } catch (error) {
    fresh.close();
    // Another tab, on a newer build, stored a copy this build cannot read. Reading it moved this tab's idea of the
    // stored generation to that copy, so its next save would pass the stale check and overwrite it with this tab's
    // older one (and the changes queued in it). From here on this worker saves nothing and answers nothing.
    if (error instanceof LocalDbError && error.code === "local_copy_too_new") newerCopySeen = true;
    throw error;
  }
  db?.close();
  db = fresh;
  return unsaved ? "unsaved" : "adopted";
}

/** A stored copy from a newer build was met after this worker had its own open (adoptStoredSnapshot). */
let newerCopySeen = false;

/** Before the queue is judged empty: take in what other tabs and the installed
 *  app queued. Their records are still in the journal until one of them stores
 *  a snapshot, which changes the stored generation (then continue from it). */
async function catchUpWithOtherTabs(): Promise<void> {
  if (!db) return;
  if (await idbStaleCheck(storageScope!)) {
    // Saved at once: what was handed over or marked ended may be nowhere else (the journal can be gone).
    if (await adoptStoredSnapshot() === "unsaved") void queueSnapshot();
    return;
  }
  if (await takeInOtherSessions()) scheduleSave();
}

/** Apply the journal records other tabs wrote that this copy lacks; true when there were any. */
async function takeInOtherSessions(): Promise<boolean> {
  if (!journalOn) return false;
  const todo = unappliedEntries(await journalRead(journalKey()), journalApplied).filter((e) => e.session !== journalSession);
  if (todo.length === 0) return false;
  replayJournalInto(getDb(), todo);
  journalApplied = mergeApplied(journalApplied, latestBySession(todo));
  // What this tab records next (it may be sending one of these writes) must replay after them: sessions
  // number from their own start, and equal numbers sort by session id.
  journalSeq = Math.max(journalSeq, lastSeq(todo, {}));
  return true;
}

/** Write the whole database; if another tab stored a newer snapshot, adopt it
 *  first and write again. Failure is thrown, not counted (see saveSnapshot). */
async function writeSnapshotAdoptingStale(replace: boolean, stale: boolean): Promise<void> {
  for (;;) {
    if (stale) await adoptStoredSnapshot();
    try { await startSnapshotWrite(replace); return; }
    catch (error) {
      if (isStale(error) && !stale) { stale = true; continue; }
      throw error;
    }
  }
}

/** Save the whole database once. Every pending save is covered by it.
 *  `replace`: the caller replaced the database on purpose (wipe). */
async function saveSnapshot(replace = false, stale = false): Promise<void> {
  try { await writeSnapshotAdoptingStale(replace, stale); }
  catch (error) { noteSaveFailed(); throw error; }
}

/** Resolves once the snapshot write it started has ended (saved or not); never rejects. */
function queueSnapshot(): Promise<void> {
  if (backoffTimer !== undefined) return Promise.resolve();
  return enqueueDatabaseWork(async () => {
    try {
      const written = startSnapshotWrite(false)?.catch((error) => {
        if (isStale(error)) void enqueueDatabaseWork(() => saveSnapshot(false, true)).catch(() => {});
        else noteSaveFailed();
      });
      return { written };
    } catch { noteSaveFailed(); return { written: undefined }; }
  }).then(({ written }) => written, () => {});
}

/** The snapshot now, once at a time (COMPACT_NOW_RECORDS / COMPACT_NOW_CHARS). */
function forceSnapshot(): void {
  if (snapshotForced) return;
  snapshotForced = true;
  void queueSnapshot().finally(() => { snapshotForced = false; });
}

const persist = createPersistScheduler({ doExport: queueSnapshot });
const compact = createPersistScheduler({ doExport: queueSnapshot, debounceMs: 15_000, idleTimeoutMs: 5_000 });

function scheduleSave(): void {
  persist.schedule();
}

/** Make a change durable before its RPC resolves: one journal record, or (no
 *  journal) one whole snapshot. `critical: false` is for a change whose loss
 *  only replays work the server deduplicates; it never waits for a snapshot.
 *  `refuseWhileBackingOff`: for a record whose caller keeps the write itself when it is refused (a queue row). While a
 *  whole-database save waits out its backoff, such a record is refused at once instead of trying the whole export
 *  again: online the save is then sent without a row; offline it goes to recovery, even if space was freed meanwhile,
 *  until the backoff's retry (at most 300 s) saves again. */
async function makeDurable(op: JournalOp, { critical = true, refuseWhileBackingOff = false } = {}): Promise<void> {
  if (journalOn) {
    const seq = ++journalSeq;
    journalWrote = true;
    try {
      // A critical record can be the only copy of what a person typed (a save on its way, a queued edit): on the disk.
      await journalAppend(journalKey(), { session: journalSession, seq, op }, critical ? "strict" : undefined);
      const chars = journalChars(op);
      journalCharsSinceSnapshot += chars;
      largestRecordSinceSnapshot = Math.max(largestRecordSinceSnapshot, chars);
      ++journalRecordsSinceSnapshot;
      if (journalOverBound()) forceSnapshot();
      else if (journalRecordsSinceSnapshot >= COMPACT_AFTER_RECORDS) scheduleSave();
      else compact.schedule();
      return;
    } catch (error) {
      console.warn("[onden] local journal write failed; saving the whole local database instead", error);
    }
  }
  if (memoryOnly) return; // nothing is kept: a record held for a later save would only pile up
  unjournaled.add(op);
  if (!critical) return scheduleSave();
  try {
    // A whole-database save already failed and waits out its backoff (noteSaveFailed: a full disk). Another export
    // now would copy 35–100 MB on every save, to fail again. This record is not kept; the caller keeps the write
    // itself (online: sends it without a row; offline: recovery), as for any record storage refused. A record with no
    // such fallback (a refusal kept for the person) still tries.
    if (refuseWhileBackingOff && backoffTimer !== undefined) throw new Error("The local copy is waiting to retry its save");
    await saveSnapshot();
  } catch (error) {
    unjournaled.delete(op); // the caller is told it was not kept
    throw error;
  }
}

// The columns a queued write is read by; the rows differ in which of the others they add.
const WRITE_COLUMNS = "id, method, path, body, idem_key, attempts";
const PENDING_ROW = `SELECT ${WRITE_COLUMNS}, rejection, created_at, targets, made_at, handed_at, queued_at FROM pending_writes`;
/** Where a row this worker just changed is now, for taking the change back. Not by its number: saving the change can
 *  take in another tab's copy first (writeSnapshotAdoptingStale), where that number is another write's. */
function sameRow(row: Pick<JournalRow, "id" | "idem_key" | "made_at" | "queued_at">): [string, unknown[]] {
  return row.idem_key === null ? ["id = ? AND idem_key IS NULL", [row.id]] : [`idem_key = ? AND ${QUEUING} = ?`, [row.idem_key, queuingOf(row)]];
}
/** Take a queued or refused row out again: its change was not kept. */
function removeRow(row: JournalRow): void {
  const [where, params] = sameRow(row);
  run(`DELETE FROM pending_writes WHERE ${where}`, params);
}
function pendingRow(id: number): JournalRow | undefined {
  return qry<JournalRow>(`${PENDING_ROW} WHERE id = ?`, [id])[0];
}

/** Run mirror statements and keep them, to journal as one record. */
function recordingRun(d: Database): { run(sql: string, params?: BindParams): void; stmts: Array<[string, unknown[]]> } {
  const stmts: Array<[string, unknown[]]> = [];
  return {
    stmts,
    run(sql, params = []) {
      d.run(sql, params);
      stmts.push([sql, params as unknown[]]);
    },
  };
}

// Durability barrier relayed from the main thread's unload path. Journaled
// changes are already on disk, so only pending mirror changes need the whole
// save; the RPC resolves once it is written. Nothing pending: nothing written.
async function flushLocalDbSync(): Promise<void> {
  if (!db) return;
  if (persist.isDirty() || (!journalOn && compact.isDirty())) await saveSnapshot();
}

async function saveLocalCopyNow(): Promise<void> {
  persist.flushSync(); // queues the save behind this call; its disk write is outside the database lane
}

function qry<T extends object>(sql: string, params: unknown[] = []): T[] {
  const stmt = getDb().prepare(sql);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stmt.bind(params as any);
  const rows: T[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as T);
  stmt.free();
  return rows;
}

/** What the copy keeps under `key` in sync_state, undefined when nothing. */
function syncValue(key: string): string | undefined {
  return qry<{ value: string }>("SELECT value FROM sync_state WHERE key = ?", [key])[0]?.value;
}

function run(sql: string, params: unknown[] = []): void {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  getDb().run(sql, params as any);
}

async function initLocalDb(): Promise<void> {
  const S = await getSql();
  const saved = await idbLoad(storageScope!);
  const adopted = !saved && adoptLegacy && storageScope !== null ? await adoptLegacyStore(S) : null;
  const database = adopted ?? (saved ? new S.Database(new Uint8Array(saved)) : new S.Database());

  try {
    if (!adopted) {
      claimSnapshot(database);
      prepareLocalDatabase(database);
      if (!saved) putSyncState(database, COPY_ID, randomUUID());
    }
    await replayJournal(database);
  } catch (error) { database.close(); throw error; }

  db = database;
}

/** Apply the journal records the snapshot lacks: changes acknowledged after
 *  its last save, by this device's earlier sessions or by another tab. Their
 *  next snapshot save drops them from the journal. A read failure fails
 *  initialization, like the snapshot read: the queue must not look empty. */
async function replayJournal(database: Database): Promise<void> {
  journalApplied = readJournalApplied(database);
  if (!journalOn) return;
  const entries = await journalRead(journalKey());
  // This session's records sort after everything an earlier one left.
  journalSeq = lastSeq(entries, journalApplied);
  if (entries.length === 0) return;
  const todo = unappliedEntries(entries, journalApplied);
  if (todo.length > 0) {
    replayJournalInto(database, todo);
    journalApplied = mergeApplied(journalApplied, latestBySession(todo));
  }
  // Fold them into the snapshot (and clean up already-saved leftovers).
  scheduleSave();
}

// The old unscoped native snapshot, stamped with this account and saved under
// its key (the old key is deleted in the same transaction). Its pending writes
// then drain to the server they were made against, as this account. A snapshot
// that already names an owner is not legacy and is left alone.
async function adoptLegacyStore(S: SqlJsStatic): Promise<Database | null> {
  const legacy = await idbLoad(null);
  if (!legacy) return null;
  const database = new S.Database(new Uint8Array(legacy));
  try {
    if (namesAnOwner(database)) {
      database.close();
      return null;
    }
    markOwner(database);
    prepareLocalDatabase(database);
    await idbAdoptLegacy(database.export().buffer as ArrayBuffer, storageScope!);
  } catch (error) { database.close(); throw error; }
  return database;
}

/** The cached workspace for the first paint. `listOnly` (loadBootstrapList)
 *  leaves out what the list and sidebar do not need: edges, pointers, tasks,
 *  suggestions, graph positions and every note's attrs map (empty here). Those
 *  arrive through loadBootstrapRelations / loadAttributePage, which the caller
 *  reads when idle and merges. Everything else is the same, including the queue
 *  projection, so a pending edit is in the first paint either way. */
/** A JSON column as read from the copy (the row type still says the object it becomes); `fallback` when it is empty. */
function storedJson<R>(column: unknown, fallback: R): R {
  return column ? JSON.parse(column as string) as R : fallback;
}

async function loadBootstrapCore(listOnly: boolean): Promise<(Bootstrap & { queued?: QueuedTaskEdits }) | null> {
  const ws = qry<Omit<Workspace, "modules" | "modules_to_confirm" | "line_words"> & { line_words?: string | null; actor_role: string | null; actor_is_owner?: number | null; can_review?: number | null; site_config: string | null; chrome: string | null; modules?: string | null; modules_to_confirm?: string | null }>("SELECT * FROM workspace LIMIT 1");
  pageHoldsNothing = ws.length === 0;
  if (ws.length === 0) return null;
  const pending = await getPendingWrites();
  // A large workspace paints slim, like its online session: bodies stay in the
  // local database and are read when a note opens (hydrateNode → getStoredBody
  // offline). body_len marks a row whose body is elsewhere; NULL (older
  // builds) stays unknown. A note with queued writes keeps its full text —
  // that is the user's own input and must open as written.
  // A slim paint does not even read the other bodies out of SQLite (at 20k
  // notes they are most of this query); md_len stands in for a NULL body_len.
  const slimPaint = (qry<{ n: number }>("SELECT COUNT(*) AS n FROM nodes")[0]?.n ?? 0) >= SLIM_MODE_NODE_THRESHOLD;
  const queuedIds = queuedNoteIds(pending);
  // In sibling order (lib/childOrder: order_key, order_stamp, id) like the server's bootstrap, by byte (SQLite's
  // default collation); a row with no key (written locally and not yet answered by the server) goes last.
  const stored = qry<ContentNode & { body_len: number | null; created_at: string | null; md_len: number }>(
    `SELECT id, source_type, node_type, title, slug, ${slimPaint ? `CASE WHEN id ${IN_JSON_LIST} THEN markdown ELSE '' END` : "markdown"} AS markdown, parent_id, CAST(hidden AS INTEGER) as hidden, order_key, order_stamp, presentation, tag_schema, class_tag_ids, label_tag_ids, updated_at, body_len, space_id, created_at, collection_views, LENGTH(markdown) AS md_len FROM nodes`
    + " ORDER BY order_key IS NULL, order_key ASC, order_stamp ASC, id ASC",
    slimPaint ? [JSON.stringify([...queuedIds])] : [],
  );
  const nodes: ContentNode[] = stored.map(({ body_len, created_at, md_len, ...rest }) => {
    const n: ContentNode = created_at ? { ...rest, created_at } : rest;
    const length = body_len ?? (md_len > 0 ? md_len : null);
    return length === null ? n : { ...n, body_len: length };
  });
  // A list-only paint leaves `queued` out: it hands out no task rows.
  const { edges, pointers, tasks, queued, suggestions, graph_positions: graphPositions } = (listOnly
    ? { edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] }
    : readBootstrapRelations(pending)) as ReturnType<typeof readBootstrapRelations>;
  const canvasMemberships = qry<CanvasMembership>("SELECT canvas_id, canvas_title, node_id FROM canvas_memberships");
  const noteAnchors = qry<NoteAnchor>(NOTE_ANCHORS_SELECT);
  const noteLinkBindings = qry<LinkBinding>(NOTE_LINK_BINDINGS_SELECT);
  // Group attribute rows by node id so we can attach the flat {key:value} map
  // to the matching ContentNode below — mirrors the bootstrap shape.
  // Drawings stay out of the in-memory map: every reader loads them on open
  // (lib/ink/store), and at scale they were most of the painted heap.
  const attrsByNode = new Map<string, Record<string, string>>();
  if (!listOnly) {
    const attrRows = qry<{ node_id: string; key: string; value: string }>(`SELECT node_id, key, value FROM node_attributes WHERE key NOT IN (${DRAWING_KEYS_SQL})`);
    for (const row of attrRows) {
      const map = attrsByNode.get(row.node_id) ?? {};
      map[row.key] = row.value;
      attrsByNode.set(row.node_id, map);
    }
  }
  const shown = await withoutTypedRows(pending);
  const restoredNodes = [...projectPendingNotes(nodes.map((n) => ({
      ...n,
      hidden: Boolean(n.hidden),
      presentation: storedJson(n.presentation, null),
      // Tag identity round-trips as JSON so offline cold start keeps class-tag
      // schema + the class/label membership arrays (mirrors the bootstrap shape).
      tag_schema: storedJson(n.tag_schema, null),
      class_tag_ids: storedJson(n.class_tag_ids, []),
      label_tag_ids: storedJson(n.label_tag_ids, []),
      collection_views: storedJson(n.collection_views, null),
      attrs: attrsByNode.get(n.id) ?? {},
    })), shown), ...missingPendingNoteCreations(nodes, shown)];
  // Projected queued text is what this row now holds. A queued change that
  // carries no text (title only) on a never-downloaded note keeps its body_len,
  // so the note still reads as "not here yet" instead of opening empty.
  const paintedNodes = restoredNodes.map((n) => queuedIds.has(n.id) && n.markdown ? { ...n, body_len: n.markdown.length } : n);
  return {
    ...(slimPaint ? { bodies: "none" as const } : {}),
    workspace: { ...ws[0], modules: readWorkspaceModules(ws[0].modules), modules_to_confirm: readWorkspaceModules(ws[0].modules_to_confirm), line_words: readLineWords(ws[0].line_words) },
    ...readWorkspaceSettings(ws[0]),
    // A queue commit can precede its optimistic cache upsert. On offline cold
    // start the durable request still supplies the pending text in that gap.
    nodes: paintedNodes,
    edges,
    pointers,
    tasks,
    queued,
    suggestions,
    events: [],
    actor_role: ws[0].actor_role ?? null,
    actor_is_owner: ws[0].actor_is_owner === 1,
    can_review: ws[0].can_review === 1,
    tags: restoreTagCatalog(syncValue("tags_json"), paintedNodes),
    timezone: syncValue("timezone"),
    canvas_memberships: canvasMemberships,
    graph_positions: graphPositions,
    note_anchors: noteAnchors,
    note_link_bindings: noteLinkBindings,
  };
}

/** The workspace's edges, pointers, tasks, suggestions and graph positions, as
 *  the bootstrap carries them. */
/** Task rows go out as stored, with this device's queued task edits beside them: the queue may hold changes that have
 *  not reached the snapshot (lib/localDb lays them on). */
function readBootstrapRelations(pending: PendingWrite[]) {
  return {
    edges: qry<NodeEdge>("SELECT * FROM edges"),
    pointers: qry<NotePointer>("SELECT id, parent_id, target_id, order_key, order_stamp, display_prefix FROM pointers ORDER BY order_key IS NULL, order_key ASC, order_stamp ASC, id ASC"),
    tasks: qry<Record<string, unknown>>("SELECT * FROM tasks").map(decodeTaskRow),
    queued: { writes: pending, dayStartHour: qry<{ h: number | null }>("SELECT day_start_hour h FROM workspace")[0]?.h },
    suggestions: qry<AiSuggestion>("SELECT id, target_id, suggestion_type, payload, status, reasoning FROM suggestions")
      .map((s) => ({ ...s, payload: JSON.parse(s.payload as unknown as string) })),
    graph_positions: qry<{ node_id: string; x: number; y: number }>("SELECT node_id, x, y FROM graph_positions")
      .map(({ node_id, x, y }) => ({ nodeId: node_id, x, y })),
  };
}

const loadBootstrap = () => loadBootstrapCore(false);
const loadBootstrapList = () => loadBootstrapCore(true);
const loadBootstrapRelations = async () => readBootstrapRelations(await getPendingWrites());

/** One page of the attrs maps loadBootstrapList left empty: rows after the
 *  previous page's `next` (0 to start), in storage order; `next` is null on the
 *  last page. Each page is its own request so other requests run between pages. */
async function loadAttributePage(after: number, limit: number): Promise<{ rows: Array<{ node_id: string; key: string; value: string }>; next: number | null }> {
  const page = qry<{ rowid: number; node_id: string; key: string; value: string }>(
    `SELECT rowid, node_id, key, value FROM node_attributes WHERE rowid > ? AND key NOT IN (${DRAWING_KEYS_SQL}) ORDER BY rowid LIMIT ?`,
    [after, limit],
  );
  return { rows: page.map(({ node_id, key, value }) => ({ node_id, key, value })), next: page.length < limit ? null : page[page.length - 1]!.rowid };
}

// The sync cursor only moves forward: a late or repeated write cannot lower it.
const CURSOR_MAX_SQL = "INSERT INTO sync_state (key, value) VALUES ('last_event_id', ?) ON CONFLICT(key) DO UPDATE SET value=CAST(MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)";

async function persistBootstrap(data: Bootstrap): Promise<Bootstrap & { queued?: QueuedTaskEdits; answer_stale?: true; answer_watermark?: string | null; answer_server?: string | null }> {
  // ?nodes=none: the workspace parts only; every node row stays as it is.
  // The same rule as a delta (lib/answerPositions.ts): a bootstrap's head is the event cursor it was read at. A bootstrap
  // from another server identity is that server's whole state: it is taken, and the watermark starts over.
  const verdict = await judgeAnswer(data.last_event_id, data.server_id);
  if (!verdict.changed && !verdict.current) return { ...data, answer_stale: true, answer_watermark: watermark(), answer_server: knownServerId() };
  // Another identity's ?nodes=none is not its whole state: the rows here are the old log's, so a rebuild is owed, and
  // the copy keeps the old identity until a whole bootstrap lands (serverTruth.keepWordsTheRestoreLost compares it).
  const otherLogInPart = verdict.changed && data.nodes_omitted === true;
  if (otherLogInPart) await forgetCopyWatermark();
  else await adoptServerIdentity(data.server_id);
  if (data.nodes_omitted === true) {
    persistBootstrapMetaInto(getDb(), data);
    if (!otherLogInPart && data.last_event_id != null) await raiseWatermark(String(data.last_event_id));
    scheduleSave();
    return data;
  }
  const pending = await getPendingWrites();
  const shown = await withoutTypedRows(pending);
  const drops = data.bodies === "none" ? slimBootstrapNodeDrops(
    new Set(data.nodes.map(n => n.id)), qry<{ id: string }>("SELECT id FROM nodes").map(row => row.id),
  ) : [];
  const served = data.nodes;
  data = { ...data, nodes: [...projectPendingNotes(data.nodes, shown), ...missingPendingNoteCreations(data.nodes, shown)] };
  if (data.attributes) data = { ...data, attributes: projectPendingAttributeList(data.attributes, data.nodes, shown) };
  noteHeldText(served, data.nodes, queuedNoteIds(shown));
  // The remote readable set decides which old mirrors to clear. Only durable
  // creation input supplies missing local notes; never retain the old metadata.
  const withoutText = missingTextCount();
  persistBootstrapInto(getDb(), data, drops);
  pageHoldsNothing = false;
  // The rebuild owed since the server went back (forgetCopyWatermark) is this whole snapshot.
  getDb().run("DELETE FROM sync_state WHERE key='rebuild_owed'");
  // The mark "every body is on this device" (search says so offline: reads.notes.search, bodiesMayBeMissing). A full bootstrap brings every
  // body: set. A slim one takes the mark back ONLY when it left more rows without text than before (new notes, notes whose text changed);
  // the daily idle refresh of a workspace whose bodies are all here changes nothing and keeps it.
  if (data.bodies !== "none") putSyncState(getDb(), "bodies_downloaded", "1");
  else if (missingTextCount() > withoutText) getDb().run("DELETE FROM sync_state WHERE key='bodies_downloaded'");
  // When the mirror last took a whole snapshot (syncEngine: the daily refresh).
  putSyncState(getDb(), "full_refresh_at", String(Date.now()));
  // GAP-249: a mirror with no sync cursor yet now holds this payload, so its
  // event sync may start where the payload is current instead of since=0. An
  // existing cursor is never moved: the mirror may still lack changes between
  // it and the payload (a slim bootstrap merges, it does not replay deletes).
  if (data.last_event_id != null && /^\d+$/.test(data.last_event_id)) {
    getDb().run(
      // An older payload than the cursor (a slow download that landed after
      // newer deltas) rewinds it: it replaced newer rows, and replaying the
      // deltas from its own position is idempotent. A newer one never moves it.
      "INSERT INTO sync_state (key, value) VALUES ('last_event_id', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(excluded.value AS INTEGER) < CAST(value AS INTEGER)",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      [data.last_event_id] as any,
    );
    await raiseWatermark(String(data.last_event_id));
  }
  // Replay can acknowledge a write already included in this snapshot without
  // another event. Re-read the rows once their local edits leave the queue.
  retainTaskReads(getDb(), queuedTaskIds(pending));
  scheduleSave();
  return { ...data, queued: { writes: pending, dayStartHour: data.workspace.day_start_hour } };
}

/** The page refused an answer this copy had already applied (its own watermark rose while the copy worked): the cursor
 *  goes back to where that request started, so the next request carries everything again for the page as well. */
async function rewindCursor(to: string): Promise<void> {
  if (!/^\d+$/.test(to)) return;
  run("UPDATE sync_state SET value=? WHERE key='last_event_id' AND CAST(value AS INTEGER) > CAST(? AS INTEGER)", [to, to]);
  scheduleSave();
}

// A rejected PATCH creates no event. Keep the need to reread its task with
// the copy, before clearing the queued write, even across an interrupted reconnect.
const holdRejectedTask = (id: string) => holdReread("task_read:", id);

// The same for a note a refused write left drawn in another place (writeQueue.settleReplayedPlaces).
const holdPlaceRead = (id: string) => holdReread("place_read:", id);
async function holdReread(prefix: string, id: string): Promise<void> {
  const sql = "INSERT OR IGNORE INTO sync_state (key, value) VALUES (? || ?, ?)";
  run(sql, [prefix, id, id]);
  await makeDurable({ t: "sql", stmts: [[sql, [prefix, id, id]]] });
}
const getPlaceReads = async () => qry<{ value: string }>("SELECT value FROM sync_state WHERE key GLOB 'place_read:*'").map(row => row.value);
// Not journalled: it goes to disk in the same snapshot as the row read from the server, so a lost snapshot keeps the mark.
async function donePlaceRead(id: string): Promise<void> {
  run("DELETE FROM sync_state WHERE key=?", ["place_read:" + id]);
  scheduleSave();
}

function retainTaskReads(copy: Database, ids: string[]): void {
  if (ids.length) copy.run(
    `INSERT OR IGNORE INTO sync_state (key, value) SELECT 'task_read:' || id, id FROM tasks WHERE id ${IN_JSON_LIST}`,
    [JSON.stringify(ids)],
  );
}

function heldTaskIds(): string[] {
  return qry<{ value: string }>("SELECT value FROM sync_state WHERE key GLOB 'task_read:*'").map(row => row.value);
}

/** What the page learns on load and before a sync, including unfinished repairs. */
async function getWatermark(): Promise<CopyWatermark> {
  // Another tab's raises and owed rebuild first (best effort, as judgeAnswer).
  await catchUpWithOtherTabs().catch((error: unknown) => console.warn("[onden] could not read other tabs' changes before the watermark", error));
  const tasksToRead = heldTaskIds();
  return { position: watermark(), server: knownServerId(), ...(tasksToRead.length ? { tasksToRead } : {}), rebuildOwed: qry("SELECT 1 FROM sync_state WHERE key='rebuild_owed'").length > 0 };
}

/** A single note read from the server. `head`: where it was read (READ_HEAD_HEADER): judged like any answer
 *  (lib/answerPositions.ts); a read from before what this copy knows is not stored (`answer_stale`). */
async function persistRemoteNode(node: ContentNode, head?: string, serverId?: string): Promise<ContentNode & { answer_stale?: true; answer_watermark?: string | null; answer_server?: string | null }> {
  const verdict = head === undefined ? null : await judgeAnswer(head, serverId);
  if (verdict?.changed) await forgetCopyWatermark(); // another identity: a rebuild is owed, as applySync
  if (verdict && !verdict.current) {
    // Read again later, from this copy's own list (held_text: it goes with the snapshot to a reload and to other tabs);
    // the next read that is taken takes it off (noteHeldText).
    const held = heldNoteIds();
    if (!held.has(node.id)) { held.add(node.id); writeHeldText(held); }
    return { ...node, answer_stale: true, answer_watermark: watermark(), answer_server: knownServerId() };
  }
  const pending = await withoutTypedRows(await getPendingWrites());
  const [projected] = projectPendingNotes([node], pending);
  await upsertNode(projected);
  // The read a held note waited for: no later delta brings these values again, so the copy takes them here.
  if (projected.attrs && heldNoteIds().has(node.id)) replaceListedAttributes(node.id, projected.attrs);
  if (head !== undefined) await raiseWatermark(head);
  noteHeldText([node], [projected], queuedNoteIds(pending));
  return projected;
}

// Notes whose stored text or attribute values are queued ones kept over a NEWER server row (a bootstrap, a delta or a single read that
// came while a write of the note was queued: pendingNoteProjection). The cursor moved past the server's version, so
// no later delta brings it again: once nothing is queued for the note, the page reads it again
// (syncEngine.releaseHeldNotes). Kept in the copy (sync_state), so it goes with the snapshot to the next page load and
// to other tabs: the write is often sent by another page than the one that took the server row.
const HELD_TEXT = "held_text";
function heldNoteIds(): Set<string> {
  try { return new Set(JSON.parse(syncValue(HELD_TEXT) ?? "[]") as string[]); }
  catch { return new Set(); }
}
function writeHeldText(held: Set<string>): void {
  putSyncState(getDb(), HELD_TEXT, JSON.stringify([...held]));
  scheduleSave();
}
/** The copy's listed attributes of one note become `attrs`; a row that stays keeps its type, flag and source. */
function replaceListedAttributes(nodeId: string, attrs: Record<string, string>): void {
  const d = getDb();
  const rows = qry<{ key: string; value: string }>(`SELECT key, value FROM node_attributes WHERE node_id = ? AND key NOT IN (${DRAWING_KEYS_SQL})`, [nodeId]);
  const stored = new Map(rows.map((row) => [row.key, row.value]));
  for (const key of stored.keys()) if (!Object.hasOwn(attrs, key)) run("DELETE FROM node_attributes WHERE node_id = ? AND key = ?", [nodeId, key]);
  for (const [key, value] of Object.entries(attrs)) {
    if (UNLISTED_ATTRS.includes(key) || stored.get(key) === value) continue;
    if (stored.has(key)) run("UPDATE node_attributes SET value = ? WHERE node_id = ? AND key = ?", [value, nodeId, key]);
    else upsertAttributeInto(d, { node_id: nodeId, key, value });
  }
}

/** `stored[i]` is what the copy now holds for the server's `served[i]`. A note with a write still queued stays held: an
 *  answer that does not carry what was kept says nothing about it. */
function noteHeldText(served: ContentNode[], stored: ContentNode[], queued: Set<string>): void {
  const held = heldNoteIds();
  let changed = false;
  served.forEach((row, i) => {
    const kept = stored[i] && (stored[i]!.title !== row.title || stored[i]!.markdown !== row.markdown || stored[i]!.attrs !== row.attrs);
    if (kept && !held.has(row.id)) { held.add(row.id); changed = true; }
    else if (!kept && !queued.has(row.id) && held.delete(row.id)) changed = true;
  });
  if (changed) writeHeldText(held);
}
/** Held notes nothing is queued for any more: the server's row is to be read again. Notes gone from the copy are forgotten. */
async function heldNotesNowSent(): Promise<string[]> {
  const held = heldNoteIds();
  if (held.size === 0) return [];
  const present = new Set(qry<{ id: string }>(`SELECT id FROM nodes WHERE id IN (${[...held].map(() => "?").join(",")})`, [...held]).map((row) => row.id));
  if ([...held].some((id) => !present.has(id))) writeHeldText(new Set([...held].filter((id) => present.has(id))));
  const queued = queuedNoteIds(await getPendingWrites());
  return [...held].filter((id) => present.has(id) && !queued.has(id));
}

/** Resolve `replace_for` against the local mirror: an edge touching a listed
 * node and absent from the authoritative set is deleted. Queued edge writes are
 * the user's own unsent input, so a pending create is kept and a pending
 * delete is not revived by the server's older row. */
function replaceTouchingEdges(edges: SyncDelta["edges"], pending: PendingWrite[]): SyncDelta["edges"] {
  const { replace_for: scope, ...explicit } = edges;
  const queued = queuedEdgeWrites(pending);
  const upsert = explicit.upsert.filter(edge => !queued.deleted.has(edge.id));
  if (!scope?.length) return { ...explicit, upsert };
  const shipped = new Set(explicit.upsert.map(edge => edge.id));
  const stale = qry<{ id: string }>(
    `SELECT id FROM edges WHERE source_node_id ${IN_JSON_LIST}
       OR target_node_id ${IN_JSON_LIST}`,
    [JSON.stringify(scope), JSON.stringify(scope)],
  ).map(row => row.id).filter(id => !shipped.has(id) && !queued.created.has(id));
  return { upsert, delete: [...new Set([...explicit.delete, ...stale])] };
}

function queuedEdgeWrites(pending: PendingWrite[]): { created: Set<string>; deleted: Set<string> } {
  const created = new Set<string>(), deleted = new Set<string>();
  for (const write of pending) {
    const into = write.method === "POST" ? created : write.method === "DELETE" ? deleted : null;
    if (!into) continue;
    for (const target of writeTargets(write)) if (target.kind === "edge" && target.part === undefined) into.add(target.id);
  }
  return { created, deleted };
}

/** Notes (tags too: they are nodes) with a queued write on them or a part of
 *  them, including their own queued create. A write that only mentions a note
 *  (an edge to it, a link in a body) does not count. */
function queuedNoteIds(pending: PendingWrite[]): Set<string> {
  return new Set(pending.flatMap((write) => [...targetIds(write, "node"), ...targetIds(write, "tag")]));
}

/** Resolve pointer `replace_for` against the mirror into explicit deletes.
 * Pointer writes are online-only (never queued), so there is no pending input
 * to protect, unlike edges. */
function replaceTouchingPointers(pointers: NonNullable<SyncDelta["pointers"]>): NonNullable<SyncDelta["pointers"]> {
  const { replace_for: scope, ...explicit } = pointers;
  if (!scope?.length) return explicit;
  const shipped = new Set(explicit.upsert.map(pointer => pointer.id));
  const stale = qry<{ id: string }>(
    `SELECT id FROM pointers WHERE parent_id ${IN_JSON_LIST}
       OR target_id ${IN_JSON_LIST}`,
    [JSON.stringify(scope), JSON.stringify(scope)],
  ).map(row => row.id).filter(id => !shipped.has(id));
  return { upsert: explicit.upsert, delete: [...new Set([...explicit.delete, ...stale])] };
}

/** Resolve the membership `replace_for` (D98) against the mirror into
 * explicit deletes: a held membership whose note or canvas is listed and
 * that the server no longer ships is gone. The result carries no
 * replace_for, so the store applies exactly what the mirror did. */
function replaceTouchingMemberships(memberships: NonNullable<SyncDelta["canvas_memberships"]>): CanvasMembershipChange {
  const { replace_for: scope, upsert } = memberships;
  const explicit = memberships.delete ?? [];
  if (!scope?.length) return { upsert, delete: explicit };
  const shipped = new Set(upsert.map(m => `${m.canvas_id}\u0000${m.node_id}`));
  const stale = qry<{ canvas_id: string; node_id: string }>(
    `SELECT canvas_id, node_id FROM canvas_memberships WHERE node_id ${IN_JSON_LIST}
       OR canvas_id ${IN_JSON_LIST}`,
    [JSON.stringify(scope), JSON.stringify(scope)],
  ).filter(m => !shipped.has(`${m.canvas_id}\u0000${m.node_id}`));
  return { upsert, delete: [...explicit, ...stale] };
}

/** The server identity this copy's cursor and watermark count in (lib/answerPositions.ts), null before any answer said. */
function knownServerId(): string | null {
  return syncValue("server_id") ?? null;
}

/** The highest position this copy knows of for its server (lib/answerPositions.ts), null for none. */
function watermark(): string | null {
  return syncValue("answer_watermark") ?? null;
}

const FORGET_WATERMARK = "DELETE FROM sync_state WHERE key='answer_watermark'";
const RAISE_WATERMARK_SQL = `INSERT INTO sync_state (key, value) VALUES ('answer_watermark', ?) ON CONFLICT(key) DO UPDATE SET
  value = CASE WHEN CAST(excluded.value AS INTEGER) > CAST(value AS INTEGER) THEN excluded.value ELSE value END`;

/** Raise the watermark to `position` (never lower it). Journaled, so another tab on this copy takes it in before it
 *  applies an answer (catchUpWithOtherTabs), and a reload keeps it. */
async function raiseWatermark(position: string): Promise<void> {
  if (!/^\d+$/.test(position) || higherPosition(watermark(), position) === watermark()) return;
  run(RAISE_WATERMARK_SQL, [position]);
  await makeDurable({ t: "sql", stmts: [[RAISE_WATERMARK_SQL, [position]]] }, { critical: false });
}

/** The server went back (lib/data/writePositions.ts serverWentBack), or answers under another identity (applySync,
 *  a ?nodes=none persistBootstrap): the watermark starts over, and a rebuild is owed until a whole bootstrap is stored
 *  (persistBootstrap), across reloads. Returns whether it was owed already (the person
 *  is told once per going back). Durable before it returns: a failure throws. */
async function forgetCopyWatermark(): Promise<{ alreadyOwed: boolean }> {
  const alreadyOwed = qry("SELECT 1 FROM sync_state WHERE key='rebuild_owed'").length > 0;
  const stmts: Array<[string, unknown[]]> = [
    [FORGET_WATERMARK, []],
    ["INSERT INTO sync_state (key, value) VALUES ('rebuild_owed', '1') ON CONFLICT(key) DO NOTHING", []],
  ];
  for (const [sql, params] of stmts) run(sql, params);
  await makeDurable({ t: "sql", stmts }, { critical: true });
  return { alreadyOwed };
}

/** Another server identity: another event log. Its positions say nothing about what this copy knew, so the watermark
 *  starts over; returns whether it changed. Journaled like a raise. */
async function adoptServerIdentity(id: string | undefined): Promise<boolean> {
  if (id === undefined) return false;
  const known = knownServerId();
  if (known === id) return false;
  const stmts: Array<[string, unknown[]]> = [
    [PUT_SYNC_STATE, ["server_id", id]],
    ...(known === null ? [] : [[FORGET_WATERMARK, []] as [string, unknown[]]]),
  ];
  for (const [sql, params] of stmts) run(sql, params);
  await makeDurable({ t: "sql", stmts }, { critical: false });
  return known !== null;
}

/** One answer that carries rows, before it is applied: another tab's raises are taken in first. `changed`: another
 *  server identity (the engine rebuilds from a whole bootstrap); `current`: it may be applied. */
async function judgeAnswer(head: string | number | undefined, serverId: string | undefined): Promise<{ changed: boolean; current: boolean }> {
  // Best effort: storage that cannot be read now leaves this tab judging by what it knows itself (its own raises are
  // always in), which is what it did before any other tab wrote.
  await catchUpWithOtherTabs().catch((error: unknown) => console.warn("[onden] could not read other tabs' changes before an answer", error));
  if (serverId !== undefined && knownServerId() !== null && knownServerId() !== serverId) return { changed: true, current: false };
  return { changed: false, current: isCurrentAnswer(head, watermark()) };
}

async function applySync(delta: SyncDelta): Promise<AppliedSyncDelta> {
  // The one rule (lib/answerPositions.ts): an answer read before what this copy knows is not applied at all.
  const verdict = await judgeAnswer(delta.head_event_id, delta.server_id);
  if (verdict.changed) { await forgetCopyWatermark(); return { ...emptyDeltaOf(delta), serverChanged: true }; } // a rebuild is owed
  if (!verdict.current) return { ...emptyDeltaOf(delta), stale: true, answer_watermark: watermark(), answer_server: knownServerId() };
  await adoptServerIdentity(delta.server_id);
  const pending = await getPendingWrites();
  const catalogTouched = delta.tags !== undefined || delta.nodes.delete.length > 0
    || delta.nodes.upsert.some(node => isTag(node));
  // Legacy snapshots have no independent catalog; loadBootstrap supplies the
  // old readable-node fallback exactly once before the new cache is written.
  let previousTags: Tag[] | undefined;
  if (catalogTouched && delta.tags === undefined) {
    const stored = syncValue("tags_json");
    previousTags = stored === undefined ? (await loadBootstrap())?.tags : restoreTagCatalog(stored, []);
  }
  const shown = await withoutTypedRows(pending);
  const projected = projectPendingNotes(delta.nodes.upsert, shown);
  noteHeldText(delta.nodes.upsert, projected, queuedNoteIds(shown));
  const { held: heldValues, ...attributes } = projectPendingAttributeRows(delta.attributes ?? { upsert: [], delete: [] }, shown);
  if (heldValues.length) writeHeldText(new Set([...heldNoteIds(), ...heldValues]));
  const heldText = [...new Set([...projected.filter((node, i) => node.title !== delta.nodes.upsert[i]!.title || node.markdown !== delta.nodes.upsert[i]!.markdown).map((node) => node.id), ...heldValues])];
  delta = { ...delta, nodes: { ...delta.nodes, upsert: projected },
    ...(delta.attributes ? { attributes } : {}),
    edges: replaceTouchingEdges(delta.edges, pending),
    ...(delta.pointers ? { pointers: replaceTouchingPointers(delta.pointers) } : {}),
    ...(delta.canvas_memberships ? { canvas_memberships: replaceTouchingMemberships(delta.canvas_memberships) } : {}) };
  // A settings change of this device's still waiting in the queue: keep the
  // local design rather than the server's older one (the queued change
  // arrives with a later delta). Dropped from the result too, so the store
  // keeps it as well.
  if (delta.site_config !== undefined && pending.some(write => write.path === "/api/workspace/config")) {
    delta = { ...delta, site_config: undefined, chrome: undefined };
  }
  let pendingCreations: ContentNode[] = [];
  const d = getDb();
  d.run("BEGIN");
  try {
    if (catalogTouched) persistTagCatalogInto(d, applyTagCatalog(previousTags, delta) ?? []);
    for (const n of delta.nodes.upsert) upsertNodeInto(d, n, { from: "server" });
    for (const e of delta.edges.upsert) upsertEdgeInto(d, e);
    for (const id of delta.edges.delete) {
      d.run("DELETE FROM edges WHERE id = ?", [id] as any); // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    // A correction or an ordinary event can carry a task whose edit is still queued.
    // Keep its local row on both surfaces and reread it once the queue settles.
    const queued = new Set(queuedTaskIds(pending));
    retainTaskReads(d, delta.tasks.upsert.map(row => row.id).filter(id => queued.has(id)));
    const heldTasks = new Set(heldTaskIds());
    const upsert = delta.tasks.upsert.filter(task => !heldTasks.has(task.id) || !queued.has(task.id));
    delta = { ...delta, tasks: { ...delta.tasks, upsert } };
    for (const t of delta.tasks.upsert) {
      upsertTaskInto(d, t);
    }
    for (const p of delta.pointers?.upsert ?? []) upsertPointerInto(d, p);
    for (const id of delta.pointers?.delete ?? []) {
      d.run("DELETE FROM pointers WHERE id = ?", [id] as any); // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    if (delta.canvas_memberships) applyCanvasMembershipChangeInto(d, { upsert: delta.canvas_memberships.upsert, delete: delta.canvas_memberships.delete ?? [] });
    if (delta.note_anchors) applyNoteAnchorDeltaInto(d, delta.note_anchors);
    if (delta.note_link_bindings) applyLinkBindingDeltaInto(d, delta.note_link_bindings);
    for (const id of delta.tasks.delete) {
      d.run("DELETE FROM tasks WHERE id = ?", [id] as any); // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    // Attribute deltas — mirror the (node_id, key) compound key. Defensive
    // optional chain because older backends won't include this field.
    if (delta.attributes) {
      for (const a of delta.attributes.upsert) upsertAttributeInto(d, a);
      for (const a of delta.attributes.delete) {
        d.run("DELETE FROM node_attributes WHERE node_id = ? AND key = ?", [a.node_id, a.key] as any); // eslint-disable-line @typescript-eslint/no-explicit-any
      }
    }
    if (delta.workspace) {
      const w = delta.workspace;
      d.run("UPDATE workspace SET name=?, slug=?, home_node_id=?, modules=?, modules_to_confirm=?, time_zone=?, day_start_hour=?, line_words=?", [w.name, w.slug, w.home_node_id ?? null, writeWorkspaceModules(w.modules), writeWorkspaceModules(w.modules_to_confirm), w.time_zone ?? null, w.day_start_hour ?? 0, writeLineWords(w.line_words)] as any); // eslint-disable-line @typescript-eslint/no-explicit-any
    }
    if (delta.site_config !== undefined) updateWorkspaceSettingsInto(d, { site_config: delta.site_config, chrome: delta.chrome ?? null });
    // Delete after every remote channel so a same-batch edge/task/attribute
    // cannot revive revoked data. Recreate only the user's own queued input.
    for (const id of delta.nodes.delete) dropNodeFromMirror(d, id);
    // Remove the marker in the same transaction as the confirmed row, never on a failed or stale read.
    if (heldTasks.size) {
      for (const task of delta.tasks.upsert) if (heldTasks.has(task.id)) {
        d.run("DELETE FROM sync_state WHERE key=?", ["task_read:" + task.id]);
      }
      d.run("DELETE FROM sync_state WHERE key GLOB 'task_read:*' AND value NOT IN (SELECT id FROM tasks)");
    }
    pendingCreations = missingPendingNoteCreations([], pending)
      .filter(note => qry<{ id: string }>("SELECT id FROM nodes WHERE id = ?", [note.id]).length === 0);
    for (const note of pendingCreations) await upsertNode(note);
    d.run(
      CURSOR_MAX_SQL,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      [String(delta.last_event_id)] as any
    );
    d.run("COMMIT");
  } catch (e) {
    d.run("ROLLBACK");
    throw e;
  }
  scheduleSave();
  // Always derive this field locally; ignore any same-named wire property.
  // Applied: what it carried is known at its head, so an answer read earlier and arriving later is refused too.
  if (delta.head_event_id !== undefined) await raiseWatermark(delta.head_event_id);
  return { ...delta, pendingCreations, ...(heldText.length ? { heldText } : {}) };
}

/** An answer with every channel empty and its cursor fields kept: what applySync returns when it applies nothing. */
function emptyDeltaOf(delta: SyncDelta): SyncDelta {
  return {
    last_event_id: delta.last_event_id, ...(delta.head_event_id !== undefined ? { head_event_id: delta.head_event_id } : {}),
    nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] },
    attributes: { upsert: [], delete: [] }, workspace: null,
  };
}

async function upsertAttribute(
  nodeId: string, key: string, value: string, valueType = "text",
  isInheritable = false, source = "ui",
): Promise<void> {
  upsertAttributeInto(getDb(), { node_id: nodeId, key, value, value_type: valueType, is_inheritable: isInheritable, source });
  scheduleSave();
}

async function removeAttribute(nodeId: string, key: string): Promise<void> {
  const d = getDb();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  d.run("DELETE FROM node_attributes WHERE node_id = ? AND key = ?", [nodeId, key] as any);
  scheduleSave();
}

/** Read one mirrored attribute value — the offline cold-start fallback for the
 *  ink hosts, whose primary read is a network GET of /attributes. A drawing
 *  made offline and reloaded WHILE STILL OFFLINE lives only in this mirror;
 *  without this read the network GET fails and the strokes look lost. Returns
 *  null when the node/key isn't mirrored. */
async function getNodeAttribute(nodeId: string, key: string): Promise<string | null> {
  return (await getNodeAttributeRecord(nodeId, key))?.value ?? null;
}

async function getNodeAttributeRecord(nodeId: string, key: string): Promise<NodeAttribute | null> {
  const row = qry<Omit<NodeAttribute, "is_inheritable"> & { is_inheritable: number }>(
    "SELECT key, value, value_type, is_inheritable, source FROM node_attributes WHERE node_id = ? AND key = ?",
    [nodeId, key],
  )[0];
  return row ? { ...row, is_inheritable: !!row.is_inheritable } : null;
}

/** Advance ONLY the sync cursor — for deltas whose 500-event window carried
 *  nothing the frontend projects (governance/audit events). Audit #3: the
 *  empty-delta early return skipped applySync, so the cursor never moved and
 *  the client refetched the same batch forever. */
async function setLastEventId(id: number | string): Promise<void> {
  const d = getDb();
  d.run(
    CURSOR_MAX_SQL,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [String(id)] as any,
  );
  scheduleSave();
}

function eventCursorIn(database: Database): number | null {
  const value = database.exec("SELECT value FROM sync_state WHERE key = 'last_event_id'")[0]?.values[0]?.[0];
  return typeof value === "string" && /^\d+$/.test(value) ? Number(value) : null;
}

/** Set when this tab took in a stored copy older than its own (adoptStoredSnapshot): the cursor the next sync request
 *  starts from. Any read sees it (the lower of it and the stored cursor); only the read that starts a sync request
 *  (`startingSync`) spends it, so it does not matter which of the cursor's readers asks first. */
let adoptedCursor: number | null = null;

async function getLastEventId({ startingSync = false }: { startingSync?: boolean } = {}): Promise<number> {
  const rows = qry<{ value: string }>("SELECT value FROM sync_state WHERE key = 'last_event_id'");
  const stored = rows.length > 0 ? parseInt(rows[0].value, 10) : 0;
  if (adoptedCursor === null || stored <= adoptedCursor) {
    if (startingSync) adoptedCursor = null;
    return stored;
  }
  const floor = adoptedCursor;
  if (!startingSync) return floor;
  adoptedCursor = null;
  run("UPDATE sync_state SET value=? WHERE key='last_event_id'", [String(floor)]);
  scheduleSave();
  return floor;
}

// The membership epoch the client last reconciled to (Step B). Separate cursor
// from last_event_id: the event cursor advances on every write, the membership
// epoch only on permission changes — the client reconciles membership ONLY when
// this lags the server's epoch. Persisted so a cold start doesn't re-reconcile.
async function setMembershipEpoch(epoch: number): Promise<void> {
  putSyncState(getDb(), "membership_epoch", String(epoch));
  scheduleSave();
}

/** Of these ids (a JSON array), the notes and tasks this device holds. */
function heldAmong(idsJson: string): Set<string> {
  return new Set(qry<{ id: string }>(
    `SELECT id FROM nodes WHERE id ${IN_JSON_LIST} UNION SELECT id FROM tasks WHERE id ${IN_JSON_LIST}`,
    [idsJson, idsJson],
  ).map((r) => r.id));
}

/** Keep a copy of server attribute values this device lacks (localDbPersist.fillAttributesInto). */
async function fillNodeAttributes(nodeId: string, rows: Array<{ key: string; value: string; value_type?: string; is_inheritable?: boolean; source?: string }>): Promise<void> {
  await fillAttributeRows(rows.map((row) => ({ ...row, node_id: nodeId })));
}

/** The same for rows of several notes (the offline drawing download). Rows
 *  of notes this device does not hold are skipped. A mirror change: the
 *  coalesced snapshot saves it (scheduleSave), never a save of its own. */
async function fillAttributeRows(rows: Array<{ node_id: string; key: string; value: string; value_type?: string; is_inheritable?: boolean; source?: string }>): Promise<number> {
  const held = heldAmong(JSON.stringify(rows.map((r) => r.node_id)));
  const kept = rows.filter((r) => held.has(r.node_id));
  if (kept.length === 0) return 0;
  fillAttributesInto(getDb(), kept);
  scheduleSave();
  return kept.length;
}

/** Of these (note, key) pairs, the notes this device holds without a copy of
 *  that value (the offline drawing download's to-do list). */
/** SHA-256 hex of a UTF-8 string, or null where Web Crypto is missing (the
 *  download then fetches only missing copies, never replaces one). */
async function sha256HexOrNull(text: string): Promise<string | null> {
  return (await webCryptoSha256()?.(text)) ?? null;
}

/** Notes with a queued write to their attributes: their copies are the
 *  person's own input, never replaced from the server. */
async function notesWithQueuedAttributes(): Promise<Set<string>> {
  const out = new Set<string>();
  for (const write of await getPendingWrites()) {
    for (const target of writeTargets(write)) {
      if (target.kind === "node" && target.part?.split("/")[0] === "attributes") out.add(target.id);
    }
  }
  return out;
}

/** The offline drawing download's to-do list (localDbPersist.planDrawingDownload). */
async function planDrawings(index: DrawingIndexEntry[]): Promise<ReturnType<typeof planDrawingDownload>> {
  const ids = JSON.stringify([...new Set(index.map((e) => e.node_id))]);
  const held = heldAmong(ids);
  const keys = JSON.stringify([...new Set(index.map((e) => e.key))]);
  const local = new Map<string, LocalDrawingCopy>();
  for (const row of qry<{ node_id: string; key: string; value: string; updated_at: string | null }>(
    `SELECT node_id, key, value, updated_at FROM node_attributes WHERE node_id ${IN_JSON_LIST} AND key ${IN_JSON_LIST}`, [ids, keys],
  )) local.set(drawingCopyKey(row.node_id, row.key), { hash: await sha256HexOrNull(row.value), updated_at: row.updated_at });
  return planDrawingDownload(index, held, local, await notesWithQueuedAttributes(), Date.now());
}

/** Replace copies the plan found stale with the server's value — each only if
 *  it still has the hash it was planned with and no attribute write of its
 *  note is queued (the person drew meanwhile: their copy wins). */
async function replaceStaleAttributeRows(rows: Array<{ node_id: string; key: string; value: string; value_type?: string; is_inheritable?: boolean; source?: string; expected_hash: string }>): Promise<number> {
  const replaced = await replaceStaleCopiesInto(getDb(), rows, await notesWithQueuedAttributes(), sha256HexOrNull);
  if (replaced) scheduleSave();
  return replaced;
}

/** A note with a body to read that this device does not hold (one test for missingBodyIds, storeDownloadedBodies and the mark). */
const NO_BODY_YET_SQL = "markdown = '' AND (body_len IS NULL OR body_len > 0) AND node_type <> 'class_tag'";
function missingTextCount(): number {
  return Number(qry<{ n: number }>(`SELECT count(*) AS n FROM nodes WHERE ${NO_BODY_YET_SQL}`)[0]?.n ?? 0);
}
async function bodiesDownloaded(): Promise<boolean> {
  return qry<{ value: string }>("SELECT value FROM sync_state WHERE key='bodies_downloaded'")[0]?.value === "1";
}
async function markBodiesDownloaded(done: boolean): Promise<void> {
  if (done) putSyncState(getDb(), "bodies_downloaded", "1");
  else getDb().run("DELETE FROM sync_state WHERE key='bodies_downloaded'");
  scheduleSave();
}
/** The page asked this worker for the copy, got none, and has taken no whole bootstrap since. A copy that arrives from
 *  another tab (adoptStoredSnapshot) brings that tab's cursor and download stamp, and deltas from that cursor never
 *  bring this page the rows it does not show. */
let pageHoldsNothing = false;

/** When persistBootstrap last stored a whole snapshot (ms since epoch), 0 if never, or if this page holds none of it:
 *  its next reconnect then downloads the whole workspace (syncEngine.refreshIfStale). */
async function getLastFullRefresh(): Promise<number> {
  if (pageHoldsNothing) return 0;
  const rows = qry<{ value: string }>("SELECT value FROM sync_state WHERE key = 'full_refresh_at'");
  const at = rows.length > 0 ? Number(rows[0].value) : 0;
  return Number.isFinite(at) ? at : 0;
}

/** A list the server last answered, kept with the copy's sync state under `key` ("spaces", "views:<kind>:<id>" for
 *  lib/ownerViews.ts): it goes with the snapshot and a wipe drops it. Null: none kept, or what is kept is not a list. */
async function loadKeptList(key: string): Promise<unknown[] | null> {
  const raw = syncValue(key);
  if (!raw) return null;
  try { const list: unknown = JSON.parse(raw); return Array.isArray(list) ? list : null; } catch { return null; }
}

async function storeKeptList(key: string, list: unknown[]): Promise<void> {
  putSyncState(getDb(), key, JSON.stringify(list));
  scheduleSave();
}

/** The caller's spaces as the server last listed them (lib/spaces.ts), so an offline start knows the personal space.
 *  A new MIRROR_SCHEMA_VERSION drops them (localDbSchema stampMirrorSchema): the server has renumbered spaces before
 *  (its migration 201). */
async function loadSpaces(): Promise<unknown[] | null> { return loadKeptList("spaces"); }
async function storeSpaces(spaces: unknown[]): Promise<void> { return storeKeptList("spaces", spaces); }

async function getMembershipEpoch(): Promise<number> {
  const rows = qry<{ value: string }>("SELECT value FROM sync_state WHERE key = 'membership_epoch'");
  return rows.length > 0 ? parseInt(rows[0].value, 10) : 0;
}

/** The node ids the client currently holds (its CVR / "known" set). Sent on
 *  sync so the backend can diff them against the current read set and emit
 *  deletes for any that left it via a permission change — those carry no
 *  node-targeted event, so this membership diff is the only way the client
 *  learns to drop the now-unreadable stale copy (HIGH gap #2). */
async function getAllNodeIds(): Promise<string[]> {
  return qry<{ id: string }>("SELECT id FROM nodes").map((r) => r.id);
}

// The COMPLETE local membership set for the CVR / reconciliation diff: node ids
// UNION task ids. Task nodes are part of readableNodeIdSet() server-side but live
// in the local `tasks` table, not `nodes` — so a nodes-only `known` made every
// task look perpetually newly-readable AND made a task-only revocation
// impossible to detect (the revoked task id was never in `known`).
async function getAllMembershipIds(): Promise<string[]> {
  return qry<{ id: string }>("SELECT id FROM nodes UNION SELECT id FROM tasks").map((r) => r.id);
}

async function upsertNode(n: ContentNode): Promise<void> {
  // A slim row keeps this device's stored body; a local row keeps the
  // server's space (lib/localMirror.ts).
  upsertNodeInto(getDb(), n, { from: "local" });
  scheduleSave();
}

// Journalled like the queue row's removal that follows it (clearPendingWrite), and before it: a page killed between
// two saves of the whole copy must not come back with neither the row nor the text.
async function keepSentText(id: string, { title, markdown }: { title?: string; markdown?: string }): Promise<void> {
  const db = getDb();
  const record = recordingRun(db);
  record.run(
    "UPDATE nodes SET title = COALESCE(?, title), markdown = COALESCE(?, markdown), body_len = COALESCE(?, body_len) WHERE id = ?",
    [title ?? null, markdown ?? null, markdown?.length ?? null, id],
  );
  if (!db.getRowsModified()) return;
  const [row] = qry<{ title: string; markdown: string }>("SELECT title, markdown FROM nodes WHERE id = ?", [id] as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  if (row && (markdown !== undefined || row.markdown)) reindexNodeText(record, id, row.title, row.markdown);
  await makeDurable({ t: "sql", stmts: record.stmts }, { critical: false });
}

/** The server answered a save of the note "already done" (a replay of a key it had committed): its text is not
 *  written, as the copy may already hold newer text from a sync. The note is read again instead, once nothing is
 *  queued for it (the held_text list: syncEngine.releaseHeldNotes). A note the copy does not hold is left alone. */
async function readNoteAgain(id: string): Promise<void> {
  if (!qry<{ id: string }>("SELECT id FROM nodes WHERE id = ?", [id]).length) return;
  const held = heldNoteIds();
  if (held.has(id)) return;
  const record = recordingRun(getDb());
  putSyncState(record, HELD_TEXT, JSON.stringify([...held.add(id)]));
  await makeDurable({ t: "sql", stmts: record.stmts }, { critical: false });
}

/** Offline copy (large workspaces): the next notes whose body this device has
 *  not downloaded, most recently updated first (the likeliest to be opened).
 *  `cursor` is the opaque `next` of the previous page ("" to start); `next` is
 *  null when this page is the last. Legacy rows (body_len NULL) with no text
 *  are included once; a fetched empty body records 0. */
async function missingBodyIds(cursor: string, limit: number): Promise<{ ids: string[]; next: string | null }> {
  const [afterUpdated, afterId] = cursor ? (JSON.parse(cursor) as [string, string]) : [null, null];
  const rows = qry<{ id: string; updated: string }>(
    `SELECT id, COALESCE(updated_at, '') AS updated FROM nodes
      WHERE ${NO_BODY_YET_SQL}
        AND (? IS NULL OR (COALESCE(updated_at, ''), id) < (?, ?))
      ORDER BY COALESCE(updated_at, '') DESC, id DESC LIMIT ?`,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [afterUpdated, afterUpdated, afterId, limit] as any,
  );
  const last = rows[rows.length - 1];
  return { ids: rows.map((row) => row.id), next: rows.length === limit && last ? JSON.stringify([last.updated, last.id]) : null };
}

/** Store downloaded bodies in the local database only. A row that already has
 *  text (a newer sync delta, or a local edit), a row known to be empty
 *  (body_len 0: emptied while the download was in flight) and a note with
 *  queued writes are left alone — the download never replaces anything newer.
 *  Only a row that still lacks its body (same test as missingBodyIds) is
 *  written, and only then is the search index updated. */
async function storeDownloadedBodies(bodies: Array<{ id: string; markdown: string }>): Promise<number> {
  const queued = queuedNoteIds(await getPendingWrites());
  const d = getDb();
  let stored = 0;
  for (const body of bodies) {
    if (queued.has(body.id)) continue;
    d.run(
      "UPDATE nodes SET markdown = ?, body_len = ? WHERE id = ? AND markdown = '' AND (body_len IS NULL OR body_len > 0)",
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      [body.markdown, body.markdown.length, body.id] as any,
    );
    if (d.getRowsModified() === 0) continue;
    stored++;
    const title = qry<{ title: string }>("SELECT title FROM nodes WHERE id = ?", [body.id] as any)[0]?.title ?? ""; // eslint-disable-line @typescript-eslint/no-explicit-any
    reindexNodeText(d, body.id, title, body.markdown);
  }
  if (stored > 0) scheduleSave();
  return stored;
}

/** The locally stored body of one note, or null when this device has none
 *  (not downloaded yet). Used to open a note offline. */
async function getStoredBody(id: string): Promise<string | null> {
  const row = qry<{ markdown: string; body_len: number | null }>("SELECT markdown, body_len FROM nodes WHERE id = ?", [id] as any)[0]; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!row) return null;
  return row.markdown !== "" || row.body_len === 0 ? row.markdown : null;
}

/** Drop one note's stored body (the row stays, slim) after the server refused
 *  to serve it, so this device stops showing it offline. Unsent local writes
 *  (an edit, or the note's own queued create) keep their body: their replay
 *  will be refused and recovered. */
async function forgetBody(id: string): Promise<boolean> {
  if (queuedNoteIds(await getPendingWrites()).has(id)) return false;
  getDb().run("UPDATE nodes SET markdown = '', body_len = NULL WHERE id = ?", [id] as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const held = heldNoteIds();
  if (held.delete(id)) writeHeldText(held);
  const changed = getDb().getRowsModified() > 0;
  if (changed) scheduleSave();
  return changed;
}

async function removeNode(id: string): Promise<void> {
  const d = recordingRun(getDb());
  const storedTags = syncValue("tags_json");
  if (storedTags !== undefined) {
    persistTagCatalogInto(d, restoreTagCatalog(storedTags, []).filter(tag => tag.id !== id));
  }
  // The node and its dependents (tasks, edges, pointers, attributes), the same
  // cascade as a sync delete: one definition in localDbPersist.
  dropNodeFromMirror(d, id);
  // "deleted note comes back on refresh" (mobile): a delete only scheduleSave()'d
  // the mirror snapshot on the 2s debounce. Refreshing/closing within that window
  // — common on mobile, where the unload-flush relay is itself best-effort — left
  // the PRE-delete snapshot on disk, so the next cold start re-painted the node
  // from the stale mirror (and an offline/flaky-LAN boot never reaches a server
  // bootstrap to correct it). A delete is rare and feels irreversible, so make it
  // durable NOW instead of debounced: flush the snapshot synchronously and await
  // the write so the dropped row can never be resurrected from a stale mirror.
  // The journal record of these statements is that durable write.
  await makeDurable({ t: "sql", stmts: d.stmts });
}

async function upsertEdge(e: NodeEdge): Promise<void> {
  upsertEdgeInto(getDb(), e);
  scheduleSave();
}

async function removeEdge(id: string): Promise<void> {
  run("DELETE FROM edges WHERE id = ?", [id]);
  scheduleSave();
}

async function upsertWorkspace(workspace: Workspace, settings: WorkspaceSettings): Promise<void> {
  upsertWorkspaceInto(getDb(), workspace, settings);
  scheduleSave();
}

async function upsertTask(t: NodeTask): Promise<void> {
  upsertTaskInto(getDb(), t);
  scheduleSave();
}

async function removeTask(id: string): Promise<void> {
  run("DELETE FROM tasks WHERE id = ?", [id]);
  scheduleSave();
}

/** Upsert a canvas into the offline mirror. `data` is optional: a list-row sync
 *  (GET /api/canvases → CanvasMeta) carries no layout, so pass it undefined and
 *  the existing layout blob is KEPT (COALESCE) rather than nulled. A full
 *  canvas (select / create / save) passes `data` to overwrite the layout. */
async function upsertCanvas(c: { id: string; title: string; created_at?: string | null; updated_at?: string | null; data?: CanvasData | null }): Promise<void> {
  const dataJson = c.data === undefined ? null : JSON.stringify(c.data);
  run(
    `INSERT INTO canvases (id, title, data, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title=COALESCE(NULLIF(excluded.title, ''), canvases.title),
       data=COALESCE(excluded.data, canvases.data),
       created_at=COALESCE(excluded.created_at, canvases.created_at),
       updated_at=COALESCE(excluded.updated_at, canvases.updated_at)`,
    [c.id, c.title, dataJson, c.created_at ?? null, c.updated_at ?? null]
  );
  scheduleSave();
}

async function removeCanvas(id: string): Promise<void> {
  const d = recordingRun(getDb());
  d.run("DELETE FROM canvases WHERE id = ?", [id]);
  // A canvas delete is rare and feels irreversible — make it durable NOW (not
  // debounced) so a cold start within the 2s save window can't resurrect it
  // from a stale snapshot, exactly like removeNode.
  await makeDurable({ t: "sql", stmts: d.stmts });
}

/** Set which of `nodeIds` the mirror holds on canvas `canvasId`: exactly the
 *  rows of `present` (canvasWriter's mirror step, from the store's current
 *  memberships; D98). Other notes and canvases are left alone. */
async function putCanvasMemberships(canvasId: string, nodeIds: string[], present: CanvasMembership[]): Promise<void> {
  const kept = new Set(present.map(m => m.node_id));
  applyCanvasMembershipChangeInto(getDb(), {
    upsert: present.filter(m => m.canvas_id === canvasId && nodeIds.includes(m.node_id)),
    delete: nodeIds.filter(id => !kept.has(id)).map(node_id => ({ canvas_id: canvasId, node_id })),
  });
  scheduleSave();
}

/** One note's hand-placed global-graph position, or none (graphPositionWriter). */
async function putGraphPosition(nodeId: string, position: { x: number; y: number } | null): Promise<void> {
  putGraphPositionInto(getDb(), nodeId, position);
  scheduleSave();
}

/** The canvas LIST (CanvasMeta[]) for cold-start / offline — mirrors
 *  GET /api/canvases (id/title/created_at/updated_at, newest first). */
async function loadCanvases(): Promise<CanvasMeta[]> {
  return qry<CanvasMeta>(
    // Tag boards (a tag's canvas lens) share this table under 'tag-board:<id>'.
    "SELECT id, title, created_at, updated_at FROM canvases WHERE id NOT LIKE 'tag-board:%' ORDER BY updated_at DESC NULLS LAST"
  );
}

/** One canvas WITH its layout (Canvas) for offline selectCanvas — mirrors
 *  GET /api/canvases/:id. Returns null when the layout was never fetched
 *  (data IS NULL) so the caller keeps trying the network rather than showing
 *  an empty board. */
async function loadCanvas(id: string): Promise<Canvas | null> {
  const rows = qry<{ id: string; title: string; data: string | null; created_at: string | null; updated_at: string | null }>(
    "SELECT id, title, data, created_at, updated_at FROM canvases WHERE id = ?", [id]
  );
  const row = rows[0];
  if (!row || row.data == null) return null;
  return {
    id: row.id,
    title: row.title,
    data: JSON.parse(row.data) as CanvasData,
    created_at: row.created_at ?? "",
    updated_at: row.updated_at ?? "",
  };
}

// Which queuing of its key a row is (`queued_at`): microseconds, by this worker's clock, when the row is made. The same
// key can be queued again (a retry after storage refused it), with the same hand-over and the same place in the queue, so
// neither of those says whether an end or a journal record is of this row or of an earlier one. A rewrite keeps it.
let lastQueuing = 0;
function newQueuing(): number {
  const seen = qry<{ at: number | null }>(
    "SELECT MAX(at) AS at FROM (SELECT MAX(queued_at) AS at FROM pending_writes UNION ALL SELECT MAX(queued_at) FROM ended_writes)")[0]?.at ?? 0;
  // The part below the millisecond keeps two tabs' rows of one millisecond apart.
  lastQueuing = Math.max(lastQueuing + 1, seen + 1, Date.now() * 1000 + (Math.floor(performance.now() * 1000) % 1000));
  return lastQueuing;
}

/** A new queued row's `made_at`: the queue's order (getPendingWrites). `handed`: when the page handed the save over
 *  (`handed_at`, lib/saveOrder.ts; every call of the app says it; without one, this worker's clock). Every save is a row
 *  from the moment it is made (writeQueue.recordWrite), and the rows of several tabs meet in one queue when one tab takes
 *  in another's journal (a closed tab's save is adopted by the next page). Each copy numbers its rows itself, so by id the
 *  other tab's older save would come after this tab's newer one: its text would be projected over the newer and sent
 *  after it. A row written late (its save went out without one and is queued when the send fails) goes before the rows
 *  of saves handed over after it, so it is sent before what was typed on it: one less than the first of them, a tie with
 *  the row before being settled by id. Otherwise after every row this copy holds, also those of an older build, which say
 *  no hand-over: the clock may have stepped back since they were written. */
function queuedAt(handed?: number): number {
  const later = handed === undefined ? null : qry<{ at: number | null }>("SELECT MIN(made_at) AS at FROM pending_writes WHERE handed_at > ?", [handed])[0]?.at;
  if (later != null) return later - 1;
  const newest = qry<{ at: number | null }>("SELECT MAX(made_at) AS at FROM pending_writes")[0]?.at ?? 0;
  return Math.max(newest + 1, handed ?? Date.now() * 1000);
}

async function addPendingWrite(method: string, path: string, body: string | null, idemKey?: string | null, handed?: number): Promise<void> {
  // Client-minted idempotency key: the reconnect drain sends it as the
  // Idempotency-Key header so a replay (lost response, a second tab/device
  // draining the same queue) can't double-apply server-side. The caller may
  // supply one (sync-protocol §7 step 2: it's reused as the minted event_id so
  // the event can be marked synced when this write drains); otherwise mint one.
  const key = idemKey ?? randomUUID();
  // A key names one queued write. The server answers every later request under it as a repeat of the first, so a
  // second record of the key (two saves of one key overlapping, an attempt sent again, the day's note started from
  // two places with different seeds) is that write, already queued and durable. Journal replay folds rows by key
  // the same way (localDbJournal replayPut); a refusal and a removal find the one row by its key (queuedRowOf).
  if (queuedRowOf(key)) return;
  // Which entities it acts on is read once, now; readers never parse the request.
  const targets = JSON.stringify(writeTargets({ method, path, body }));
  run("INSERT INTO pending_writes (method, path, body, idem_key, targets, made_at, handed_at, queued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [method, path, body ?? null, key, targets, queuedAt(handed), handed ?? null, newQueuing()]);
  // A queued write is durability-critical: while offline it is the ONLY copy of
  // the user's change (the server hasn't seen it). The 2s debounce leaves a
  // window where a crash/kill loses it, so AWAIT its durable record (M14)
  // before resolving: a journal record of the row, not a whole-database save.
  const row = qry<JournalRow>(`${PENDING_ROW} WHERE id = last_insert_rowid()`)[0];
  try { await makeDurable({ t: "pw.put", row }, { refuseWhileBackingOff: true }); }
  catch (error) {
    // Not kept (a full disk): the caller is told, and keeps the write itself (sends it, or puts it in recovery). A row
    // left here would be a second holder nobody was told of: the lane would take it for older work ahead of the
    // caller's own write, and a later snapshot could still send it after the caller reported it failed.
    removeRow(row);
    throw error;
  }
  writtenHere.add(key);
}

/** The body of a queued write that has not been sent yet, replaced in place (its key, place in the queue and attempts
 *  stay): a drawing kept on the device from pen-up holds the newest strokes until its save goes out under the same key
 *  (lib/data/keptWrites keepUnsentWrite). One journal record, like the row's own (journal replay folds by key). Queued
 *  under the key when no row holds it (its first record failed, or it was cleared). */
async function replacePendingWrite(method: string, path: string, body: string | null, idemKey: string, handed?: number): Promise<void> {
  const row = queuedRowOf(idemKey);
  if (!row) return addPendingWrite(method, path, body, idemKey, handed);
  if (row.method === method && row.path === path && row.body === body) return;
  const targets = JSON.stringify(writeTargets({ method, path, body }));
  run("UPDATE pending_writes SET method = ?, path = ?, body = ?, targets = ? WHERE id = ?", [method, path, body ?? null, targets, row.id]);
  const updated = qry<JournalRow>(`${PENDING_ROW} WHERE id = ?`, [row.id])[0]!;
  try { await makeDurable({ t: "pw.put", row: updated }, { refuseWhileBackingOff: true }); }
  catch (error) {
    // Not kept: the row goes back to what was durable, and the caller is told.
    const [where, params] = sameRow(updated);
    run(`UPDATE pending_writes SET method = ?, path = ?, body = ?, targets = ? WHERE ${where}`, [row.method, row.path, row.body, row.targets, ...params]);
    throw error;
  }
  writtenHere.add(idemKey);
}

/** When the oldest queued write was queued (SQLite UTC, no zone), or null. */
async function getOldestPendingWriteAt(): Promise<string | null> {
  return qry<{ at: string | null }>("SELECT MIN(created_at) AS at FROM pending_writes WHERE rejection IS NULL")[0]?.at ?? null;
}

async function getPendingWrites(): Promise<PendingWrite[]> {
  return withTargets(qry<StoredWrite>(`SELECT ${WRITE_COLUMNS}, targets, made_at, handed_at FROM pending_writes WHERE rejection IS NULL ORDER BY COALESCE(made_at, 0) ASC, id ASC`));
}

/** A queued or refused write as the page reads it (not the journal's whole row: PENDING_ROW). */
const WRITE_ROW = `SELECT ${WRITE_COLUMNS}, rejection, targets, made_at, handed_at FROM pending_writes`;
type StoredWrite = Omit<PendingWrite, "targets"> & { targets: string | null };
/** A row queued before targets were recorded has none: writeTargets decodes it. */
function withTargets<T extends StoredWrite>(rows: T[]): Array<Omit<T, "targets"> & { targets?: WriteTarget[] }> {
  return rows.map(({ targets, ...row }) => {
    // A row of an older build has neither time: the fields are left out, not null.
    const times = row as { made_at?: number | null; handed_at?: number | null };
    if (times.made_at === null) delete times.made_at;
    if (times.handed_at === null) delete times.handed_at;
    const recorded = parseStoredTargets(targets);
    return recorded ? { ...row, targets: recorded } : row;
  });
}

/** A row is found by its key when it has one: its id is only its number in this copy, and taking in another tab's
 *  snapshot can give that number to another write (each tab numbers its own rows). */
function rowOf(id: number, idemKey?: string | null): JournalRow | undefined {
  return idemKey ? queuedRowOf(idemKey) : pendingRow(id);
}
/** The queued (not refused) row of a key: one at most (addPendingWrite). */
function queuedRowOf(idemKey: string): JournalRow | undefined {
  return qry<JournalRow>(`${PENDING_ROW} WHERE idem_key = ? AND rejection IS NULL ORDER BY id LIMIT 1`, [idemKey])[0];
}

/** `replaced`: the keys of older rows the sent one replaced (queuedRelations.ts). They leave in ONE journal record with
 *  it: a replay has all of them or none, never an older value left to be sent over the newer one. */
async function clearPendingWrite(id: number, idemKey?: string | null, replaced: string[] = [], takenBack = false): Promise<void> {
  const row = rowOf(id, idemKey);
  if (takenBack) {
    // Out of the queue to make room under its key, not ended: no mark, so no copy drops its own for it.
    if (row?.idem_key && row.rejection === null) await endWrites([[DELETE_ENDED, [row.idem_key, queuingOf(row)]]], { critical: false });
    return;
  }
  if (!replaced.length) {
    // Sent: losing this record only replays a request the server deduplicates.
    if (row && row.rejection === null) await endWrites(endStatements(row), { critical: false });
    return;
  }
  const keys = row?.idem_key ? [row.idem_key, ...replaced] : replaced;
  await endWrites(keys.flatMap((key) => {
    const held = queuedRowOf(key);
    return held ? endStatements(held) : [];
  }), { critical: false });
}

/** One row's end (sent, replaced, thrown away by the person): it leaves the queue, and it is marked ended. */
function endStatements(row: Pick<JournalRow, "id" | "idem_key" | "rejection" | "made_at" | "queued_at">): Array<[string, unknown[]]> {
  const { id, idem_key: key, rejection } = row;
  const still = rejection === null ? "rejection IS NULL" : "rejection IS NOT NULL";
  if (key === null) return [[`DELETE FROM pending_writes WHERE id = ? AND idem_key IS NULL AND ${still}`, [id]]];
  if (rejection === null) return [endedWrite(key, queuingOf(row)), [DELETE_ENDED, [key, queuingOf(row)]]];
  // A card of a copy from before rows had a time cannot be told apart from another of its key in another copy: no mark.
  if ((row.queued_at ?? row.made_at) == null) return [["DELETE FROM pending_writes WHERE id = ? AND idem_key = ? AND rejection IS NOT NULL", [id, key]]];
  return [endedWrite(key, queuingOf(row), true), [`${DELETE_DISMISSED} AND ${still}`, [key, queuingOf(row)]]];
}
/** In ONE journal record: a replay has every row and its mark, or none. */
async function endWrites(stmts: Array<[string, unknown[]]>, options?: { critical: boolean }): Promise<void> {
  if (!stmts.length) return;
  for (const [sql, params] of stmts) run(sql, params as string[]);
  await makeDurable({ t: "sql", stmts }, options);
}

async function getRejectedWrites(): Promise<RejectedWrite[]> {
  return withTargets(qry<StoredWrite & { rejection: string }>(`${WRITE_ROW} WHERE rejection IS NOT NULL ORDER BY id ASC`));
}

async function storeRejectedWrite(request: RejectedRequest, reason: string): Promise<RejectedWrite> {
  if (!request.idem_key?.trim() || !reason.trim()) throw new Error("A rejected request needs its original key and reason");
  const byKey = `SELECT ${WRITE_COLUMNS} FROM pending_writes WHERE idem_key=?`;
  // The server refused the key: the write it names (its one queued row) goes to recovery with its text.
  const queued = qry<PendingWrite>(`${byKey} AND rejection IS NULL`, [request.idem_key])[0];
  if (queued) {
    const kept = await rejectPendingWrite(queued, reason);
    if (sameQueuedRequest(queued, { ...queued, ...request })) return kept;
    // The refused request carries other text than that row (a second record of the key kept the first row): its own
    // text is kept as well, below.
  } else {
    // Nothing of the key queued: the same request refused before is that copy; another request under it is an error.
    const matches = qry<PendingWrite>(byKey, [request.idem_key]);
    if (matches.length > 0) {
      const row = matches[0];
      if (matches.length !== 1 || !sameQueuedRequest(row, { ...row, ...request })) {
        throw new Error("The recovery key belongs to a different request");
      }
      return rejectPendingWrite(row, reason);
    }
  }
  run("INSERT INTO pending_writes(method,path,body,idem_key,rejection,targets,made_at,handed_at,queued_at) VALUES(?,?,?,?,?,?,?,?,?)",
    [request.method, request.path, request.body, request.idem_key, reason, JSON.stringify(writeTargets(request)), queuedAt(request.handed_at), request.handed_at ?? null, newQueuing()]);
  const row = withTargets(qry<StoredWrite & { rejection: string }>(`${WRITE_ROW} WHERE id=last_insert_rowid()`))[0];
  const made = pendingRow(row.id)!;
  try { await makeDurable({ t: "pw.put", row: made }); }
  catch (error) { removeRow(made); throw error; }
  return row;
}

type QueuedRequest = Pick<PendingWrite, "id" | "method" | "path" | "body" | "idem_key">;
function sameQueuedRequest(row: QueuedRequest, expected: QueuedRequest): boolean {
  return (["id", "method", "path", "body", "idem_key"] as const).every(key => row[key] === expected[key]);
}

async function rejectPendingWrite(expected: PendingWrite, reason: string): Promise<RejectedWrite> {
  const id = expected.id;
  const row = qry<StoredWrite & { rejection: string | null }>(`${WRITE_ROW} WHERE id=?`, [id])[0];
  if (!row || !sameQueuedRequest(row, expected) || !reason.trim()) throw new Error("The queued request changed before rejection could be preserved");
  run("UPDATE pending_writes SET rejection=? WHERE id=?", [reason, id]);
  // RPCs and exports share databaseWork, so no intervening operation can
  // observe this state or be undone while its durable save is pending.
  const refused = pendingRow(id)!;
  try { await makeDurable({ t: "pw.put", row: refused }); }
  catch (error) {
    const [where, params] = sameRow(refused);
    run(`UPDATE pending_writes SET rejection=? WHERE ${where}`, [row.rejection, ...params]);
    throw error;
  }
  return withTargets([{ ...row, rejection: reason }])[0];
}

async function dismissRejectedWrite(expected: RejectedWrite): Promise<void> {
  const id = expected.id;
  const row = qry<StoredWrite & { rejection: string; created_at: string; made_at: number | null; handed_at: number | null; queued_at: number | null }>("SELECT * FROM pending_writes WHERE id=? AND rejection IS NOT NULL", [id])[0];
  if (!row) return;
  if (!sameQueuedRequest(row, expected)) throw new Error("The recovery copy changed before removal");
  try { await endWrites(endStatements(row)); }
  catch (error) {
    // Not kept: the row is back, so it did not end.
    run("DELETE FROM ended_writes WHERE idem_key=? AND queued_at=? AND dismissed=1", [row.idem_key, queuingOf(row)]);
    // Under another number where a copy taken in meanwhile gave this one to another write.
    run("INSERT INTO pending_writes(id,method,path,body,idem_key,attempts,rejection,created_at,targets,made_at,handed_at,queued_at) VALUES((SELECT ? WHERE NOT EXISTS (SELECT 1 FROM pending_writes WHERE id=?)),?,?,?,?,?,?,?,?,?,?,?)",
      [row.id,row.id,row.method,row.path,row.body,row.idem_key,row.attempts,row.rejection,row.created_at,row.targets,row.made_at,row.handed_at,row.queued_at]);
    throw error;
  }
}

// Count transient failures so replay can warn without deleting queued work.
async function bumpPendingWriteAttempt(id: number, idemKey?: string | null): Promise<number> {
  const at = rowOf(id, idemKey)?.id;
  if (at === undefined) return 0;
  run("UPDATE pending_writes SET attempts = attempts + 1 WHERE id = ?", [at]);
  scheduleSave();
  const rows = qry<{ attempts: number }>("SELECT attempts FROM pending_writes WHERE id = ?", [at]);
  return rows[0]?.attempts ?? 0;
}

/** Notes whose text boxes (page_text) hold every term, after the notes found by
 *  title or body. The stored value is JSON, so a LIKE only narrows the rows;
 *  the terms must occur in the boxes' own text (not in the format's key names). */
function pageTextHits(terms: readonly string[], within: Within): LocalSearchHit[] {
  const likes = terms.slice(0, 16).map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const rows = qry<{ node_id: string; value: string }>(
    `SELECT a.node_id, a.value FROM node_attributes a JOIN nodes n ON n.id = a.node_id
      WHERE a.key = 'page_text' AND ${likes.map(() => "a.value LIKE ? ESCAPE '\\'").join(" AND ")}${within.and("a.node_id")} LIMIT 200`,
    [...likes, ...within.params],
  );
  const hits: LocalSearchHit[] = [];
  for (const row of rows) {
    const text = pageTextPlain(row.value);
    const lower = text.toLowerCase();
    if (terms.every((term) => lower.includes(term.toLowerCase()))) hits.push({ id: row.node_id, text, terms: [...terms] });
  }
  return hits;
}

/** The text is stored as written, so a title typed with a combining accent (NFD) and one typed
 *  as a single character (NFC) only match each other when the query is tried in both forms.
 *  Most queries have one form (ASCII, CJK) and run once. */
/** The notes a search is narrowed to, as SQL: `and(column)` goes after the other conditions, `params` after theirs. */
type Within = { and: (column: string) => string; params: string[] };
function withinNotes(ids: readonly string[] | null | undefined): Within {
  if (!ids) return { and: () => "", params: [] };
  return { and: (column) => ` AND ${column} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(ids)] };
}

async function searchNodes(query: string, ids?: readonly string[] | null): Promise<LocalSearchHit[]> {
  const within = withinNotes(ids);
  const forms = [...new Set([query, query.normalize("NFC"), query.normalize("NFD")])];
  if (forms.length === 1) return searchOneForm(query, within);
  const merged = new Map<string, LocalSearchHit>();
  for (const form of forms) for (const hit of await searchOneForm(form, within)) if (merged.size < LOCAL_INDEX_LIMIT && !merged.has(hit.id)) merged.set(hit.id, hit);
  return [...merged.values()];
}

async function searchOneForm(query: string, within: Within): Promise<LocalSearchHit[]> {
  const found = await searchTitlesAndBodies(query, within);
  const q = query.trim();
  if (!q) return found;
  const seen = new Set(found.map((hit) => hit.id));
  const terms = queryTerms(q);
  const more = pageTextHits(terms.length ? terms : [q], within).filter((hit) => !seen.has(hit.id));
  return more.length === 0 ? found : [...found, ...more].slice(0, LOCAL_INDEX_LIMIT);
}

async function searchTitlesAndBodies(query: string, within: Within): Promise<LocalSearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  // No FTS5 snippet() markup: it quoted raw markdown and let a note's own `<mark>` text highlight itself (D76).
  const terms = queryTerms(q);
  // A title equal to the typed text, then one starting with it, come before
  // the FTS rank: typing a note's exact name finds it first however often
  // other notes repeat the word. (substr, not LIKE: the text may hold % or _.)
  const titleFirst = `(lower(title) = lower(?)) DESC, (substr(lower(title), 1, length(?)) = lower(?)) DESC`;
  // The contract of the server's search (backend TextSearchEngine.build) holds here too: ANY text of one grapheme or more finds the
  // notes that contain it as a substring, whatever its length. The FTS prefix match (each token with a trailing *, "comp" ranks
  // "computer" from the index) is the fast, well-ranked part and comes first; the substring scan adds what a prefix cannot see
  // ("ab" inside "cab"). Quoting (with "" escaping) neutralises FTS5 operator chars so arbitrary input never throws a syntax error.
  const ftsQuery = q.split(/\s+/).filter(Boolean)
    .map((tok) => `"${tok.replace(/"/g, '""')}"*`).join(" ");
  let ranked: Array<{ id: string; markdown: string | null }> = [];
  try {
    ranked = qry<{ id: string; markdown: string | null }>(
      `SELECT id, markdown FROM nodes_fts WHERE nodes_fts MATCH ?${within.and("id")} ORDER BY ${titleFirst}, rank LIMIT ${LOCAL_INDEX_LIMIT}`,
      [ftsQuery, ...within.params, q, q, q]
    );
  } catch { /* FTS is best-effort; ignore when the virtual table is unavailable */ }
  // Every term must occur (title or body), as on the server: "kafka streams"
  // finds a note with both words apart, not only the exact phrase.
  const words = (terms.length ? terms : [q]).slice(0, 16);
  const likes = words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const rows = qry<{ id: string; markdown: string | null }>(
    `SELECT id, markdown FROM nodes WHERE ${likes.map(() => "(title LIKE ? ESCAPE '\\' OR markdown LIKE ? ESCAPE '\\')").join(" AND ")}${within.and("id")} ORDER BY ${titleFirst} LIMIT ${LOCAL_INDEX_LIMIT}`,
    [...likes.flatMap((like) => [like, like]), ...within.params, q, q, q]
  );
  const merged = new Map(ranked.map((row) => [row.id, row]));
  for (const row of rows) if (merged.size < LOCAL_INDEX_LIMIT && !merged.has(row.id)) merged.set(row.id, row);
  return [...merged.values()].map((r) => ({ id: r.id, text: r.markdown, terms }));
}

// The export returns the raw bytes; the main-thread shim wraps them in a File
// (a File can't be constructed off-window in every runtime, and the bytes are
// what's cheap to transfer back).
async function exportDatabase(): Promise<ArrayBuffer> {
  const data = getDb().export();
  return data.buffer as ArrayBuffer;
}

function namesAnOwner(database: Database): boolean {
  return !!database.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='local_account'")[0]?.values.length;
}
function markOwner(database: Database): void {
  database.run("CREATE TABLE local_account (scope TEXT NOT NULL)");
  database.run("INSERT INTO local_account VALUES (?)", [storageScope!]);
}
/** A copy kept under this account's own key (or a new one): one that names no owner is this account's, so mark it;
 *  anyone else's is refused. An imported file is not such a copy (verifySnapshotOwner alone). */
function claimSnapshot(database: Database): void {
  if (storageScope !== null && !namesAnOwner(database)) markOwner(database);
  verifySnapshotOwner(database);
}

// Owner metadata travels with exports. Reject legacy/unowned web imports and
// other accounts even when they share a workspace; queued writes belong to the
// account that authored them. This is a local guard, not a signed identity.
function verifySnapshotOwner(candidate: Database): void {
  const owners = namesAnOwner(candidate) ? candidate.exec("SELECT scope FROM local_account")[0]?.values ?? [] : [];
  if (storageScope === null ? owners.length !== 0 : owners.length !== 1 || owners[0][0] !== storageScope) {
    throw new LocalDbError("backup_foreign_account", "The backup must belong to the current account and server");
  }
}

async function importDatabase(data: ArrayBuffer): Promise<void> {
  const S = await getSql();
  const imported = new S.Database(new Uint8Array(data));
  let applied: JournalApplied = {};
  try {
    // Migrations can create missing tables, so validate identity first. A
    // random SQLite file must not become an empty, apparently valid vault.
    const tables = imported.exec("SELECT name FROM sqlite_master WHERE type = 'table'")[0]?.values.flat() ?? [];
    if (!tables.includes("workspace") || !tables.includes("nodes")) throw new Error("Not an Onden local backup");
    if (imported.exec("PRAGMA quick_check")[0]?.values[0]?.[0] !== "ok") throw new Error("Damaged local backup");
    const workspaces = imported.exec("SELECT id FROM workspace")[0]?.values ?? [];
    const currentWorkspace = getDb().exec("SELECT id FROM workspace LIMIT 1")[0]?.values[0]?.[0];
    if (workspaces.length !== 1 || (currentWorkspace && workspaces[0][0] !== currentWorkspace)) {
      throw new Error("The backup must belong to the current workspace");
    }
    verifySnapshotOwner(imported);
    prepareLocalDatabase(imported);
    // A file without a single note never replaces a copy that has notes.
    const holdsNotes = (database: Database) => Number(database.exec("SELECT EXISTS (SELECT 1 FROM nodes)")[0]?.values[0]?.[0]) === 1;
    if (!holdsNotes(imported) && holdsNotes(getDb())) throw new LocalDbError("backup_empty", "The file has no notes");
    // The backup replaces the queue too: every journal record so far, of any
    // session, must not replay onto it.
    applied = await everyJournalRecord();
    stampJournalApplied(imported, applied);
    putSyncState(imported, COPY_ID, REPLACED_COPY + randomUUID());
    // Keep both the active instance and its disk snapshot intact on failure.
    // The successful IDB transaction is the replacement's commit point.
    await writeTail;
    await idbSave(imported.export().buffer as ArrayBuffer, storageScope!, { replace: true });
  }
  catch (error) { imported.close(); throw error; }
  const previous = db;
  db = imported;
  previous?.close();
  persist.cancel();
  compact.cancel();
  journalApplied = applied;
  unjournaled.clear();
  handedOver.clear();
  journalRecordsSinceSnapshot = 0;
  journalCharsSinceSnapshot = 0;
  largestRecordSinceSnapshot = 0;
  await dropJournalUpTo(applied);
}

/** This session's records and every other session's in the journal. */
async function everyJournalRecord(): Promise<JournalApplied> {
  return mergeApplied(journalOn ? latestBySession(await journalRead(journalKey())) : {}, appliedNow());
}

/** Access revoked (lib/accessRevoked.ts): drop every row this account holds
 *  for the workspace — content, structure, queued and rejected writes, sync
 *  cursors — so nothing from it stays readable on this device. */
async function wipeWorkspaceMirror(): Promise<void> {
  for (const table of ["workspace", "nodes", "edges", "tasks", "canvases", "pointers", "suggestions",
    "node_attributes", "canvas_memberships", "graph_positions", "note_anchors", "note_link_bindings", "pending_writes", "ended_writes", "sync_state"]) {
    run(`DELETE FROM ${table}`);
  }
  try { run("DELETE FROM nodes_fts"); } catch { /* FTS is best-effort; ignore when the virtual table is unavailable */ }
  putSyncState(getDb(), COPY_ID, REPLACED_COPY + randomUUID());
  // Queued writes in the journal are this workspace's too: none may replay.
  try { journalApplied = await everyJournalRecord(); }
  catch (error) { console.warn("[onden] local journal read failed while wiping", error); }
  await saveSnapshot(true);
  if (journalOn) await journalClear(journalKey());
}

// ── RPC dispatch ───────────────────────────────────────────────────────────
// The dispatch table maps the op name (= the public function name in
// localDb.ts) to its implementation. Args arrive as a tuple; the result (or a
// serialised error) is posted back keyed by the request id.
const ensureReady = createInitializationGate(initLocalDb);
const ops = {
  initLocalDb: ensureReady,
  loadBootstrap,
  loadBootstrapList,
  loadBootstrapRelations,
  loadAttributePage,
  persistBootstrap,
  persistRemoteNode,
  missingBodyIds,
  storeDownloadedBodies,
  getStoredBody,
  forgetBody,
  heldNotesNowSent,
  applySync,
  holdRejectedTask,
  holdPlaceRead,
  getPlaceReads,
  donePlaceRead,
  raiseWatermark,
  rewindCursor,
  getWatermark,
  forgetCopyWatermark,
  upsertAttribute,
  removeAttribute,
  getNodeAttribute,
  getNodeAttributeRecord,
  setLastEventId,
  getLastEventId,
  setMembershipEpoch,
  getMembershipEpoch,
  loadSpaces,
  storeSpaces,
  loadKeptList,
  storeKeptList,
  getLastFullRefresh,
  bodiesDownloaded,
  markBodiesDownloaded,
  fillNodeAttributes,
  fillAttributeRows,
  planDrawings,
  replaceStaleAttributeRows,
  getAllNodeIds,
  getAllMembershipIds,
  upsertNode,
  keepSentText,
  readNoteAgain,
  removeNode,
  upsertEdge,
  removeEdge,
  upsertTask,
  upsertWorkspace,
  removeTask,
  upsertCanvas,
  removeCanvas,
  loadCanvases,
  loadCanvas,
  putCanvasMemberships,
  putGraphPosition,
  addPendingWrite,
  replacePendingWrite,
  getPendingWrites,
  getOldestPendingWriteAt,
  clearPendingWrite,
  rejectPendingWrite,
  storeRejectedWrite,
  getRejectedWrites,
  dismissRejectedWrite,
  bumpPendingWriteAttempt,
  searchNodes,
  exportDatabase,
  importDatabase,
  flushLocalDbSync,
  saveLocalCopyNow,
  retrySnapshotSave,
  catchUpWithOtherTabs,
  wipeWorkspaceMirror,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as Record<string, (...args: any[]) => Promise<unknown>>;

export type LocalDbRequest = { id: number; op: string; args: unknown[]; storageScope: string | null; adoptLegacy?: boolean; /** A temporary session: keep nothing (see memoryOnly). */ temporary?: boolean };
export type LocalDbResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; code?: LocalDbErrorCode };

port.onmessage = (ev: MessageEvent<LocalDbRequest | LocalDbPing>) => {
  // The page's liveness check (lib/localDb LOCAL_DB_PING_MS): answered ahead of the queue, so a worker whose thread
  // runs answers it even while a long call waits on storage.
  if ("ping" in ev.data) { port.postMessage({ pong: ev.data.ping } satisfies LocalDbPong); return; }
  const request = ev.data;
  void enqueueDatabaseWork(async () => {
    const { id, op, args } = request;
    const fn = ops[op];
    if (!fn) {
      const res: LocalDbResponse = { id, ok: false, error: `Unknown localDb op: ${op}` };
      port.postMessage(res);
      return;
    }
    try {
      const incoming = request.storageScope;
      if (incoming !== null && (typeof incoming !== "string" || !incoming)) throw new Error("Missing local storage account");
      if (storageScope === undefined) {
        storageScope = incoming; adoptLegacy = request.adoptLegacy === true;
        if (request.temporary === true) { memoryOnly = true; journalOn = false; adoptLegacy = false; }
      }
      if (storageScope !== incoming) throw new Error("Local storage account changed; reload the page");
      await ensureReady();
      if (newerCopySeen) throw copyTooNewError();
      const result = await fn(...args);
      const res: LocalDbResponse = { id, ok: true, result };
      port.postMessage(res);
    } catch (e) {
      const res: LocalDbResponse = { id, ok: false, error: e instanceof Error ? e.message : String(e), code: e instanceof LocalDbError ? e.code : undefined };
      port.postMessage(res);
    }
  });
};
