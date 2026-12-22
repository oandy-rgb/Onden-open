// When the browser app checks its database for damage (integrityCheck.ts), and what it does when it finds some.
//
// When: at most once every CHECK_EVERY_MS, and only once the page has sent no request for QUIET_BEFORE_CHECK_MS (the first
// look is FIRST_LOOK_AFTER_MS after the start, so the start itself is never slower). When the last check was is kept in the
// browser (`IntegrityMarks`), so a page opened every day is checked once a day, not once per visit.
//
// On damage, in this order:
//   1. Nothing is saved to the browser's storage again in this page (`stopSaving`): what is stored there now is never
//      replaced by the damaged database. The write-ahead log (journal.ts) is no longer trimmed, so it keeps every change
//      made since the stored copy, and the changes made from now on.
//   2. "Suspect" is written down, so the next start re-checks before it saves anything (worker.ts boot).
//   3. The stored copy is opened apart from the app's database and checked the same way: the page is told whether it is
//      sound (then a reload goes back to it and replays the log on top) or damaged too (then only a download keeps anything).
//
// What this cannot promise: a copy saved before the damage was found may already hold it (the damage may be older than the
// last check). That is why step 3 checks the stored copy instead of assuming it is good.

import type { BridgeSaveState } from "@onden/markdown";
import { onBeforePoolEnd } from "../dbClose.js";
import { idbCommitted, idbRequest } from "./idb.js";

type BridgeDamage = NonNullable<BridgeSaveState["damage"]>;
import type { IntegrityVerdict } from "./integrityCheck.js";

export const CHECK_EVERY_MS = 24 * 60 * 60_000;
export const FIRST_LOOK_AFTER_MS = 60_000;
export const QUIET_BEFORE_CHECK_MS = 5_000;
/** How often a page that stays open looks whether a check is due (cheap: it only compares two times). */
export const LOOK_EVERY_MS = 60_000;

/** How a restore or a file taken in is refused once damage was found (worker.ts; sentences in frontend lib/serverSentences.ts).
 *  "Start over" deletes the copy kept in this browser, so it is the advice only once that copy was checked and found damaged
 *  too. Otherwise (it was found sound, or its check has not finished) reloading goes back to it and loses nothing: a reload
 *  over a copy that turns out damaged is checked again before anything is saved (step 2 above). */
export function damageRefusal(damage: BridgeDamage | undefined): { error: string; detail: string } {
  return damage === "saved-copy-damaged"
    ? { error: "browser_copy_damaged", detail: "damage was found here and in the kept copy; nothing can be kept in this browser until it starts over" }
    : { error: "browser_copy_damaged_reload", detail: "damage was found here; reloading goes back to the kept copy" };
}

/** What the browser remembers between visits. `suspect`: a check found damage and no later check found the database sound. */
export type IntegrityMark = { lastCheckedAt: number | null; suspect: boolean };
export const NO_MARK: IntegrityMark = { lastCheckedAt: null, suspect: false };

export type IntegrityMarks = {
  read(): Promise<IntegrityMark>;
  write(mark: IntegrityMark): Promise<void>;
  /** "Start over" forgets it with the notes. */
  clear(): Promise<void>;
};

/** Whether a check is due at `now`. A clock set back (last check "in the future") counts as due. */
export function checkIsDue(mark: IntegrityMark, now: number): boolean {
  return mark.suspect || mark.lastCheckedAt === null || now - mark.lastCheckedAt >= CHECK_EVERY_MS || mark.lastCheckedAt > now;
}

export type IntegrityWatchDeps = {
  check: () => Promise<IntegrityVerdict>;
  marks: IntegrityMarks;
  /** Never write to the browser's storage again in this page (saveLoop.stop). Resolves once a write in flight is done. */
  stopSaving: () => Promise<void>;
  /** Check the copy the browser's storage holds now, apart from the database in use: "sound", "damaged", or "none" stored. */
  checkStoredCopy: () => Promise<"sound" | "damaged" | "none">;
  /** The page is told (it reads it with the save state). */
  report: (damage: BridgeDamage) => void;
  /** Milliseconds since the page's last request. */
  quietForMs: () => number;
  log: (line: string) => void;
  now?: () => number;
};

export type IntegrityWatch = {
  /** Check now, whether due or not (a start after damage was found, and the tests). Resolves with the verdict; one check at a time. */
  checkNow(): Promise<IntegrityVerdict>;
  /** Look every LOOK_EVERY_MS whether a check is due and the page is quiet, from FIRST_LOOK_AFTER_MS on. */
  start(): void;
  stop(): void;
  /** What was found in this page, if anything. */
  damage(): BridgeDamage | undefined;
};

export function createIntegrityWatch(deps: IntegrityWatchDeps): IntegrityWatch {
  const now = deps.now ?? Date.now;
  let running: Promise<IntegrityVerdict> | undefined;
  let found: BridgeDamage | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  async function onDamage(verdict: Extract<IntegrityVerdict, { kind: "damaged" }>): Promise<void> {
    await deps.stopSaving();
    await deps.marks.write({ lastCheckedAt: now(), suspect: true }).catch(() => {});
    deps.log(`damage found (${verdict.relation}); saving stopped, checking the stored copy`);
    let stored: "sound" | "damaged" | "none";
    try { stored = await deps.checkStoredCopy(); } catch (error) { deps.log(`the stored copy could not be checked: ${String(error)}`); stored = "damaged"; }
    found = stored === "sound" ? "saved-copy-intact" : "saved-copy-damaged";
    deps.log(`stored copy: ${stored}`);
    deps.report(found);
  }

  async function run(): Promise<IntegrityVerdict> {
    deps.log("starting");
    const verdict = await deps.check();
    if (verdict.kind === "sound") {
      deps.log(`sound: ${verdict.relations} steps in ${verdict.slices} slices, ${verdict.totalMs} ms, longest slice ${verdict.longestSliceMs} ms`);
      await deps.marks.write({ lastCheckedAt: now(), suspect: false }).catch(() => {});
    } else if (verdict.kind === "unchecked") {
      // Not damage and not sound: the mark keeps what it said (a suspect copy stays suspect) and the next try is a day later.
      deps.log(`could not finish: ${verdict.reason}`);
      const mark = await deps.marks.read().catch(() => NO_MARK);
      await deps.marks.write({ ...mark, lastCheckedAt: now() }).catch(() => {});
    } else {
      await onDamage(verdict);
    }
    return verdict;
  }

  function checkNow(): Promise<IntegrityVerdict> {
    running ??= run().finally(() => { running = undefined; });
    return running;
  }

  /** Resolves with when to look next: soon when a check is due but the page was busy, else in LOOK_EVERY_MS. */
  async function look(): Promise<number> {
    if (stopped || found || running) return LOOK_EVERY_MS;
    const mark = await deps.marks.read().catch(() => NO_MARK);
    if (!checkIsDue(mark, now())) return LOOK_EVERY_MS;
    // Busy: look again once it could have become quiet. Waiting a whole LOOK_EVERY_MS instead let the page's own once-a-minute
    // polls land just before every look, and the check never ran (seen in Chromium, Pixel 5 window).
    const quiet = deps.quietForMs();
    if (quiet < QUIET_BEFORE_CHECK_MS) return QUIET_BEFORE_CHECK_MS - quiet + 100;
    await checkNow();
    return LOOK_EVERY_MS;
  }

  function schedule(delayMs: number): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void look().then(
        (next) => { if (!found) schedule(next); },
        (error) => { deps.log(`look failed: ${String(error)}`); if (!found) schedule(LOOK_EVERY_MS); },
      );
    }, delayMs);
  }

  // The browser worker never ends its pool; a host that does (a test) stops the looks and waits for a check in progress.
  onBeforePoolEnd("integrity-watch", {
    pending: () => (running ? 1 : 0),
    drain: async () => { stopped = true; clearTimeout(timer); await running?.catch(() => {}); },
  });

  return {
    checkNow,
    start: () => schedule(FIRST_LOOK_AFTER_MS),
    stop: () => { stopped = true; clearTimeout(timer); },
    damage: () => found,
  };
}

/** One turn of the event loop (a macrotask), for checkDatabase between two slices. */
export const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Marks kept in memory only: a temporary session, a browser without IndexedDB, and the tests. */
export function memoryIntegrityMarks(initial: IntegrityMark = NO_MARK): IntegrityMarks {
  let mark = initial;
  return { read: async () => mark, write: async (next) => { mark = next; }, clear: async () => { mark = NO_MARK; } };
}

const IDB_NAME = "onden-browser-integrity";
const IDB_STORE = "marks";
const IDB_KEY = "database";

/** The marks in IndexedDB (beside the journal); in memory when IndexedDB cannot be opened (then every start checks once). */
export async function openIntegrityMarks(): Promise<IntegrityMarks> {
  if (typeof indexedDB === "undefined") return memoryIntegrityMarks();
  try {
    const open = indexedDB.open(IDB_NAME, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore(IDB_STORE); };
    const db = await idbRequest(open);
    const put = async (value: IntegrityMark | undefined) => {
      const transaction = db.transaction(IDB_STORE, "readwrite");
      if (value) transaction.objectStore(IDB_STORE).put(value, IDB_KEY); else transaction.objectStore(IDB_STORE).delete(IDB_KEY);
      await idbCommitted(transaction);
    };
    return {
      read: async () => ({ ...NO_MARK, ...(await idbRequest<IntegrityMark | undefined>(db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(IDB_KEY))) }),
      write: (mark) => put(mark),
      clear: () => put(undefined),
    };
  } catch {
    return memoryIntegrityMarks();
  }
}
