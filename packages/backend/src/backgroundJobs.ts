// ── Periodic background jobs ─────────────────────────────────────────────
// The one place that schedules recurring server work (pruning, sweeps, retries).
// Every job gets the same behaviour so a new one can't forget a piece:
//   • a failing run is logged under the job's name and never escapes as an
//     unhandled rejection; the next tick still runs;
//   • the timer is unref'd, so a job never keeps the process (or a script / test
//     that merely imported the module) alive;
//   • `exclusive: true` runs a pass only on the instance that wins a session-level
//     advisory lock (key = hashtext(name)), so N replicas don't all do the same
//     sweep; a losing instance skips that pass. The lock dies with its connection;
//   • a job name is started once per process — starting it again returns the
//     running one, and `stop()` / `stopAllPeriodicJobs()` clear the timers.
//
//   startPeriodicJob({ name: "rss", everyMs: 60_000, exclusive: true }, sweepRss);
//
// The timer itself comes from ticker.ts, the one owner of `setInterval(` (guards/dup-b2-infra.guard.test.ts).

import { withLeaderLock } from "./db.js";
import { onBeforePoolEnd } from "./dbClose.js";
import { log } from "./logger.js";
import { startTicker } from "./ticker.js";

export interface PeriodicJobOptions {
  /** Log tag and advisory-lock identity; unique per job. */
  name: string;
  everyMs: number;
  /** Run once this long after start (0 = right away). Omitted: wait one interval. */
  runFirstAfterMs?: number;
  /** Only one instance runs each pass (advisory lock). Default false. */
  exclusive?: boolean;
  /** The pass puts each of its own database steps through the host itself (runOnHost), and is not run through the host as a whole: a pass that waits on
   *  the network between its steps (a device's exchange with its centre, services/peerSchedule.ts) must not hold the browser worker's one queue while it
   *  waits. On Node it changes nothing. Default false. */
  ownSteps?: boolean;
}

export interface PeriodicJob {
  stop(): void;
}

/** One turn of the event loop (a macrotask): long work calls it between two pieces so that a request waiting is served (PGlite in memory answers
 *  without one). */
export const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const running = new Map<string, PeriodicJob>();
/** Passes that have started and not yet finished. */
const passesInFlight = new Set<Promise<void>>();

type JobRunner = (job: () => Promise<void>) => Promise<void>;
let runJob: JobRunner = (job) => job();
/** A host that serialises all its work (the browser worker: one queue for requests and jobs,
 *  docs/architecture/portable-backend.md §3) runs every pass through its queue. */
export function useJobRunner(next: JobRunner): void {
  runJob = next;
}

/** Run `job` the way this host runs its work: straight on Node, through the browser worker's one queue there. For the database steps of a pass started
 *  with `ownSteps` (and only those: a pass without it already runs through the host, and the queue would wait for itself).
 *    await runOnHost(() => readRow()) */
export function runOnHost<T>(job: () => Promise<T>): Promise<T> {
  let result!: T;
  return runJob(async () => { result = await job(); }).then(() => result);
}

type WorkStarter = (work: () => Promise<unknown>) => void;
let startWork: WorkStarter = (work) => { void work(); };
/** A host that must not overlap flows (the browser worker, browser/hostQueue.ts) holds started work until the request that
 *  started it has ended. */
export function useWorkStarter(next: WorkStarter): void {
  startWork = next;
}

/** Start work that goes on after the request (or job) that asked for it, without waiting for it: a restore, an effect's
 *  first delivery, a cascade left for later. On Node it starts at once. The browser app's request context is a stack
 *  (requestContext.ts), so there it starts only once the request's last transaction is over. Never `void` such work
 *  yourself: there it would run inside the request's transaction. `work` reports its own failures.
 *    startAfterRequest(() => runJob(id)) */
export function startAfterRequest(work: () => Promise<unknown>): void {
  startWork(work);
}

async function runExclusive(name: string, run: () => Promise<void> | void): Promise<void> {
  await withLeaderLock({ name: `onden-job:${name}` }, async () => run());
}

export function startPeriodicJob(opts: PeriodicJobOptions, run: () => Promise<void> | void): PeriodicJob {
  const existing = running.get(opts.name);
  if (existing) return existing;

  const runPass = (): Promise<void> => (opts.ownSteps ? (pass: () => Promise<void>) => pass() : runJob)(async () => {
    try {
      if (opts.exclusive) await runExclusive(opts.name, run);
      else await run();
    } catch (e) {
      log.error(opts.name, "periodic job failed", { err: e });
    }
  });
  const pass = (): Promise<void> => {
    const started = runPass().finally(() => passesInFlight.delete(started));
    passesInFlight.add(started);
    return started;
  };

  let first: ReturnType<typeof setTimeout> | null = null;
  if (opts.runFirstAfterMs !== undefined) {
    if (opts.runFirstAfterMs <= 0) void pass();
    else first = setTimeout(() => void pass(), opts.runFirstAfterMs).unref();
  }
  const stopTimer = startTicker(opts.everyMs, () => void pass());

  const job: PeriodicJob = {
    stop() {
      if (first) clearTimeout(first);
      stopTimer();
      if (running.get(opts.name) === job) running.delete(opts.name);
    },
  };
  running.set(opts.name, job);
  return job;
}

/** Clear every timer (graceful shutdown, tests). */
export function stopAllPeriodicJobs(): void {
  for (const job of [...running.values()]) job.stop();
}

// Closing the database (dbClose.ts): no new passes start, the ones running finish while the pool is still open.
onBeforePoolEnd("periodic-jobs", {
  pending: () => passesInFlight.size,
  drain: async () => {
    stopAllPeriodicJobs();
    await Promise.all([...passesInFlight]);
  },
});
