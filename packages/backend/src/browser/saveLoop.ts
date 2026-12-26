// When the worker saves its database to its store, and what that costs the person.
//
// The database lives in memory; a save is (1) shortly after the last change, (2) at the latest MAX_UNSAVED_MS after the first
// change not yet saved, (3) as soon as MAX_UNSAVED_CHANGES changes are not saved, (4) when the page is hidden or closing.
// A save is usually a CHANGE: the bytes the database's files changed since the last save (databaseFiles.ts), a few KB for an
// edit, taken in a moment inside the queue and written to the store after the queue has moved on. Now and then it is an
// IMAGE, every file at once (snapshotStore `imageDue`): when there is none yet, after a record was lost, or when the records
// have grown big — that one waits for a quiet moment (COMPACT_IDLE_MS without a change), since it holds the queue while it
// is written. So a closed tab loses nothing, and a killed one (a phone that drops the page in the background, a crash)
// loses at most what the journal had not yet put on disk (docs/architecture/browser-app.md §4).
//
// Every save made by a timer or by the count limit goes AHEAD of the requests still waiting in the queue (`runNext`):
// at the back of the queue it would wait for all of them, and a page that keeps 300 requests outstanding saw no copy at all
// for 80 s (2026-11-12). Only the request already running is waited for. A change takes milliseconds there.

import type { BridgeSaveState } from "@onden/markdown";
import type { SerialQueue } from "./queue.js";
import { imageDue, type CopyMeta, type SnapshotStore } from "./snapshotStore.js";
import type { DatabaseFiles } from "./databaseFiles.js";

export const IDLE_BEFORE_SAVE_MS = 500;
export const MAX_UNSAVED_MS = 2_000;
/** Also bounds the write-ahead log: a reopen replays at most this many entries (about 0.1–0.4 s each, journal.ts). */
export const MAX_UNSAVED_CHANGES = 20;
/** A whole image that is due "soon" is written after this long without a change. */
export const COMPACT_IDLE_MS = 5_000;

export type SaveLoopDeps = {
  queue: SerialQueue;
  store: SnapshotStore;
  /** The database's files: what changed since the last save, or all of them. Read inside the queue. */
  files: Pick<DatabaseFiles, "pendingBytes" | "takeChange" | "image">;
  /** Changes whenever a transaction wrote something (txid_snapshot_xmax). Runs inside the queue. */
  writeMark: () => Promise<string>;
  report: (state: BridgeSaveState) => void;
  /** What the save about to be made will say about itself (the last logged write that has finished running, the schema).
   *  Runs inside the same queue job as the save is taken in, so nothing is half-in. */
  meta: () => CopyMeta;
  /** A save with this `meta` is durable: whatever it covers no longer needs to be kept elsewhere (the journal trims). */
  onDurable?: (meta: CopyMeta) => void | Promise<void>;
  /** Runs `take` while nothing else can use the database (the worker holds the pool's connection). Default: just runs it. */
  hold?: <T>(take: () => Promise<T>) => Promise<T>;
  /** Runs inside `hold` right before a whole image is taken (the worker checkpoints, so the image holds little log). */
  beforeImage?: () => Promise<void>;
};

export type SaveLoop = {
  /** Call at the end of a queued job that may have written. */
  afterJob(): Promise<void>;
  /** The database holds something the store does not (a first open: the sample notes), whatever the write mark says. */
  markUnsaved(): void;
  /** Save now if anything is unsaved (page hidden or closing). */
  flush(): Promise<void>;
  /** The same, for a caller that is ALREADY running inside a queue job (queue.run would wait for itself): the copy is made
   *  in that job and this resolves once the store has it. A restore ends with this, so "done" is said only when the
   *  restored notes are in the browser's storage and not in memory alone. */
  flushInJob(): Promise<void>;
  state(): BridgeSaveState;
  /** The journal's part of the state (it is not the loop's business, but the page reads one object). */
  setJournal(update: Partial<Pick<BridgeSaveState, "journal" | "journalSkipped">>): void;
  /** Never write a copy again, and wait for the one being written to finish; a save already waiting for its turn in the queue writes nothing either.
   *  "Start over" calls this before it erases the store: a copy that finished after the erase would put the old notes back (or leave a pointer to a file that
   *  is gone). A file the screen said was not kept calls it too (worker.ts joinFile): what is in memory then must never reach the store, not even by the
   *  flush of a page being hidden, or the next load would have what the screen said is not there.
   *  `"damaged"` (integrityWatch.ts: the database in use is damaged, the stored copy must not be replaced): the page keeps
   *  working, so the state goes on telling the truth: `failed` from now on, and every later change is `unsaved`. Nothing that
   *  waits for a copy (a restore, a file taken in) can then read "kept" (`memoryIsStored`) for something that is in memory only. */
  stop(why?: "erase" | "damaged"): Promise<void>;
};

const isFull = (error: unknown) => (error as { name?: unknown } | null)?.name === "QuotaExceededError";

/** The database in memory is what the next load of this page has: the browser keeps a copy (not a private window), the last write did not fail, and nothing changed
 *  since (a page that changed nothing since it opened has the copy it opened from). A store of kind "none" never writes and never says "failed", so "not failed"
 *  alone would call a copy kept that is gone at the next load. The one judgement behind "your notes are here" after a file (worker.ts joinFile): a screen may ask
 *  this database what it holds only when it is true. */
export function memoryIsStored(state: BridgeSaveState): boolean {
  return state.store !== "none" && !state.failed && !state.unsaved;
}

/** Whether a screen may say that what was just taken in (a restore, a device file) is done: it is stored, or this is a temporary session, which is meant to keep
 *  nothing and says so itself. A browser that merely has nowhere to keep anything is not excused. The one rule for both (worker.ts joinFile, restoreKept.ts). */
export function mayBeSaidDone(state: BridgeSaveState, temporary: boolean): boolean {
  return temporary || memoryIsStored(state);
}

/** The worker's runner for background jobs (backgroundJobs.ts useJobRunner): each job through the one queue, and its writes counted like a request's
 *  (`afterJob`), so they are saved shortly after and a page closed meanwhile saves them on its way out. Without the count a job's write (the dispatcher, recurring
 *  tasks, an exchange with the owner's server) waited for the next request to be noticed, and a page closed first found nothing unsaved.
 *    useJobRunner(savingJobRunner(queue, saveLoop)); */
export function savingJobRunner(queue: SerialQueue, loop: Pick<SaveLoop, "afterJob">): (job: () => Promise<void>) => Promise<void> {
  return (job) => queue.run(async () => { try { await job(); } finally { await loop.afterJob(); } });
}

export function createSaveLoop(deps: SaveLoopDeps): SaveLoop {
  const state: BridgeSaveState = { store: deps.store.kind, lastSavedAt: null, lastCopyMs: null, lastCopyBytes: null, unsaved: false, changes: 0, failed: false, journal: false, journalSkipped: 0 };
  let lastMark: string | null = null;
  let firstUnsavedAt = 0;
  /** Counts changes seen; a save covers the changes up to the count it was taken at. */
  let changes = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let compactTimer: ReturnType<typeof setTimeout> | undefined;
  /** Writes of changes still on their way to the store, in the order they were taken. */
  let writing: Promise<void> = Promise.resolve();
  /** The whole image being written, if one is (inside a queue job). */
  let imageWriting: Promise<void> = Promise.resolve();
  let stopped = false;
  /** Stopped because the database is damaged: changes are still counted (unsaved) but never saved. */
  let refusing = false;
  /** `changes` as of the last save the store holds. */
  let savedChanges = 0;
  /** `changes` as of the last save that was tried, written or not: a store that refuses (it is full) is asked again a moment after
   *  the next change and after another MAX_UNSAVED_CHANGES changes, not after every single change. */
  let triedChanges = 0;
  /** A save started by a timer or the count limit is queued or running: another one would only pile up behind it. */
  let autoSaving = false;

  const publish = () => deps.report({ ...state });
  const hold = deps.hold ?? (<T>(take: () => Promise<T>) => take());

  function arm(): void {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { idleTimer = undefined; autoSave(); }, IDLE_BEFORE_SAVE_MS);
    // A timer that has fired forgets itself: one that fired while a save was being written (and so did nothing) must not
    // stop the next one from being set.
    if (!maxTimer) maxTimer = setTimeout(() => { maxTimer = undefined; autoSave(); }, Math.max(0, firstUnsavedAt + MAX_UNSAVED_MS - Date.now()));
  }

  /** A whole image is due "soon": write it once the page has been quiet for COMPACT_IDLE_MS (every change starts the wait again). */
  function armCompact(): void {
    clearTimeout(compactTimer);
    compactTimer = undefined;
    if (stopped || imageDue(deps.store.sizes(), 0) !== "soon") return;
    compactTimer = setTimeout(() => {
      compactTimer = undefined;
      if (autoSaving) { armCompact(); return; }
      autoSaving = true;
      void save({ image: true }).finally(() => { autoSaving = false; });
    }, COMPACT_IDLE_MS);
  }

  function autoSave(): void {
    if (autoSaving) return;
    autoSaving = true;
    void save({ front: true }).finally(() => { autoSaving = false; });
  }

  function disarm(): void {
    clearTimeout(idleTimer);
    clearTimeout(maxTimer);
    idleTimer = undefined;
    maxTimer = undefined;
  }

  /** Bookkeeping once the store holds a save that covers `covers` changes. */
  function landed(covers: number, startedAt: number, startedWall: number, bytes: number): void {
    state.lastSavedAt = Date.now();
    state.lastCopyMs = Math.round(performance.now() - startedAt);
    state.lastCopyBytes = bytes;
    state.failed = refusing;
    delete state.full;
    // "Saved" only once the store has it, and only if nothing changed while it was being written.
    savedChanges = Math.max(savedChanges, covers);
    // Changes made after this save was taken wait at most MAX_UNSAVED_MS more: counted from this save, not from the old first change.
    if (covers === changes) { state.unsaved = false; firstUnsavedAt = 0; } else firstUnsavedAt = startedWall;
  }

  /** `front`: ahead of the waiting requests; `inJob`: the caller is already inside a queue job; `image`: a whole image even
   *  when nothing is unsaved (folding the records into a new image). */
  async function save({ front = false, inJob = false, image = false }: { front?: boolean; inJob?: boolean; image?: boolean } = {}): Promise<void> {
    disarm();
    if (stopped || deps.store.kind === "none" || (!state.unsaved && !image)) return;
    const run = inJob ? <T>(job: () => Promise<T>) => job() : front ? deps.queue.runNext : deps.queue.run;
    const startedAt = performance.now();
    const startedWall = Date.now();
    let covers = 0;
    let meta!: CopyMeta;
    let taken: { kind: "image"; bytes: number } | { kind: "change"; appended: Promise<number> };
    try {
      taken = await run(async () => {
        // stop() may have been called while this save waited for its turn (a flush queued behind the job that stopped the loop)
        if (stopped) throw new Error("stopped");
        covers = changes;
        meta = deps.meta();
        lastMark = await deps.writeMark();
        const whole = image || imageDue(deps.store.sizes(), deps.files.pendingBytes()) === "now";
        // Changes taken earlier reach the store first: an image must not race a record of the image before it.
        if (whole) await writing;
        return hold(async () => {
          if (whole) {
            await deps.beforeImage?.();
            // stop() may have come during the awaits above (the damage check stops the loop from outside the queue). Nothing is awaited
            // between here and `imageWriting` being set, so a later stop() waits for this image instead.
            if (stopped) throw new Error("stopped");
            const parts = deps.files.image();
            const written = deps.store.writeImage(parts, meta);
            imageWriting = written.catch(() => {});
            await written;
            return { kind: "image" as const, bytes: parts.bytes };
          }
          // Chained here, inside the job: records reach the store in the order they were taken (a later change written before
          // an earlier one would put older bytes over newer ones).
          const change = deps.files.takeChange();
          // a change taken before stop() but not yet written stays out of the store too
          const appended = writing.then(() => { if (stopped) throw new Error("stopped"); return deps.store.appendChange(change, meta); });
          writing = appended.then(() => {}, () => {});
          return { kind: "change" as const, appended };
        });
      });
    } catch (error) {
      if (stopped) return;
      triedChanges = changes;
      state.failed = true;
      if (isFull(error)) state.full = true;
      publish();
      return;
    }
    triedChanges = Math.max(triedChanges, covers);
    try {
      const bytes = taken.kind === "image" ? taken.bytes : await taken.appended;
      landed(covers, startedAt, startedWall, bytes);
      await Promise.resolve(deps.onDurable?.(meta)).catch(() => {});
    } catch (error) {
      if (stopped) return;
      // The store is now "broken": the next save writes a whole image, which holds this change too.
      state.failed = true;
      if (isFull(error)) state.full = true;
    }
    publish();
    if (!stopped && state.unsaved && !state.failed) { firstUnsavedAt ||= Date.now(); arm(); }
    armCompact();
  }

  function markUnsaved(): void {
    if (refusing) {
      changes++;
      state.changes = changes;
      if (!state.unsaved) { state.unsaved = true; publish(); }
      return;
    }
    if (stopped) return;
    changes++;
    state.changes = changes;
    const wasUnsaved = state.unsaved;
    state.unsaved = true;
    firstUnsavedAt ||= Date.now();
    arm();
    if (compactTimer) armCompact();
    if (changes - Math.max(savedChanges, triedChanges) >= MAX_UNSAVED_CHANGES) autoSave();
    // A session that keeps no copy never goes back to "saved": its page follows every change instead (BridgeSaveState.changes).
    if (!wasUnsaved || deps.store.kind === "none") publish();
  }

  return {
    markUnsaved,
    async afterJob() {
      const mark = await deps.writeMark();
      if (lastMark === null) { lastMark = mark; return; }
      if (mark === lastMark) return;
      lastMark = mark;
      markUnsaved();
    },
    flush: () => save({ front: true }),
    flushInJob: () => save({ front: true, inJob: true }),
    async stop(why = "erase") {
      stopped = true;
      disarm();
      clearTimeout(compactTimer);
      await imageWriting;
      await writing;
      if (why === "damaged" && !refusing) {
        refusing = true;
        state.failed = true;
        publish();
      }
    },
    state: () => ({ ...state }),
    setJournal(update) { Object.assign(state, update); publish(); },
  };
}
