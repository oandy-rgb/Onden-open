// The browser app's one queue together with the work its requests start (backgroundJobs.ts startAfterRequest). The backend's
// request context there is a stack (requestContext.ts), so such work must not overlap the request that started it: it is
// held, and runs inside the same queue job once the request's own work is over, before the next job.
//
//   const host = createHostQueue();
//   await host.queue.run(async () => { answer(await app.fetch(request)); });   // what it started runs after this, in the queue
//
// `await startHeld()` starts it earlier and resolves when it has ended, for a job that waits for that work itself
// (restoreKept.ts afterRestore): call it only when the request has ended.

import { useWorkStarter } from "../backgroundJobs.js";
import { log } from "../logger.js";
import { createSerialQueue, type SerialQueue } from "./queue.js";

export type HostQueue = {
  queue: SerialQueue;
  startHeld(): Promise<void>;
  /** Called, still inside the queue job, after held work ran (its writes are to be saved). */
  onHeldDone(next: () => Promise<void>): void;
};

export function createHostQueue(): HostQueue {
  const held: Array<() => Promise<unknown>> = [];
  let running: Promise<void> | null = null;
  let ran = false;
  let done: () => Promise<void> = async () => {};

  // One at a time: two of them would overlap each other on the same stack.
  const drain = async (): Promise<void> => {
    for (let work = held.shift(); work; work = held.shift()) {
      ran = true;
      try { await work(); } catch (error) { log.error("background", "work started by a request failed", { err: error }); }
    }
  };
  const startHeld = (): Promise<void> => {
    if (!running && held.length) running = drain().finally(() => { running = null; });
    return running ?? Promise.resolve();
  };
  const finishHeld = async (): Promise<void> => {
    while (held.length || running) {
      await startHeld();
    }
    if (ran) {
      ran = false;
      await done();
    }
  };

  useWorkStarter((work) => { held.push(work); });
  const serial = createSerialQueue();
  const after = <T>(job: () => Promise<T>) => async (): Promise<T> => {
    try { return await job(); } finally { await finishHeld(); }
  };
  return {
    queue: { run: (job) => serial.run(after(job)), runNext: (job) => serial.runNext(after(job)) },
    startHeld,
    onHeldDone: (next) => { done = next; },
  };
}
