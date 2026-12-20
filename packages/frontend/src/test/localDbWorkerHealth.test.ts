// The main-thread client of the local DB worker (lib/localDb.ts): a worker that
// hangs or dies is replaced instead of leaving every call pending, and a copy
// that cannot be opened leaves a memory-only page that writes straight to the
// server.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_DB_CALL_TIMEOUT_MS, _resetLocalDbForTests, getPendingWrites, initLocalDb,
  loadBootstrapList, openLocalCopy, persistBootstrap, reopenStalledLocalCopy,
} from "../lib/localDb";
import { _resetLocalCopyForTests, getLocalCopyState, subscribeLocalCopy, type LocalCopyState } from "../lib/localCopyState";
import { localDbErrorCode } from "../lib/localDbErrors";
import { bindAccountStorage } from "../lib/accountStorage";
import type { Bootstrap } from "@onden/contract";

/** lib/localDb's liveness limit (LOCAL_DB_UNRESPONSIVE_MS, not exported): no answer for this long ends a worker. */
const LOCAL_DB_UNRESPONSIVE_MS = 20_000;

class FakeWorker {
  static all: FakeWorker[] = [];
  terminated = false;
  sent: Array<{ id: number; op: string }> = [];
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor() { FakeWorker.all.push(this); }
  postMessage(req: { id: number; op: string }) { this.sent.push(req); }
  terminate() { this.terminated = true; }
  reply(result: unknown, index = this.sent.length - 1) { this.onmessage?.({ data: { id: this.sent[index]!.id, ok: true, result } }); }
  fail(error: string, index = this.sent.length - 1) { this.onmessage?.({ data: { id: this.sent[index]!.id, ok: false, error } }); }
  /** The calls it was sent (not the liveness pings). */
  get ops() { return this.sent.filter((m) => m.op).map((m) => m.op); }
}

/** The copy cannot be opened (the worker answers so): the page goes memory-only. */
async function memoryOnly(): Promise<void> {
  const opening = openLocalCopy();
  FakeWorker.all.at(-1)!.fail("IndexedDB blocked");
  await opening;
}

beforeEach(() => {
  FakeWorker.all = [];
  bindAccountStorage("u", "");
  vi.stubGlobal("Worker", FakeWorker);
  vi.useFakeTimers();
});
afterEach(() => {
  _resetLocalDbForTests();
  _resetLocalCopyForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a local DB worker that hangs or dies", () => {
  it("a call that never answers fails after the timeout, the worker is replaced, and the state says so", async () => {
    const states: LocalCopyState[] = [];
    subscribeLocalCopy((s) => states.push(s));
    const stuck = loadBootstrapList();
    const stuckToo = getPendingWrites();
    const failures = Promise.allSettled([stuck, stuckToo]);
    await vi.advanceTimersByTimeAsync(LOCAL_DB_CALL_TIMEOUT_MS);
    const settled = await failures;
    expect(settled.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(FakeWorker.all).toHaveLength(1);
    expect(FakeWorker.all[0]!.terminated).toBe(true);
    expect(getLocalCopyState()).toBe("restarting");

    // The next call starts a new worker; once it answers, the copy is back.
    const next = getPendingWrites();
    expect(FakeWorker.all).toHaveLength(2);
    FakeWorker.all[1]!.reply([]);
    await expect(next).resolves.toEqual([]);
    expect(getLocalCopyState()).toBe("ok");
    expect(states).toEqual(["restarting", "ok"]);
  });

  it("a worker error fails what is in flight at once and starts over on the next call", async () => {
    const inFlight = getPendingWrites();
    const failed = inFlight.catch((e: Error) => e.message);
    FakeWorker.all[0]!.onerror?.({ message: "boom" });
    expect(await failed).toBe("boom");
    expect(FakeWorker.all[0]!.terminated).toBe(true);
    expect(getLocalCopyState()).toBe("restarting");
    void getPendingWrites().catch(() => null);
    expect(FakeWorker.all).toHaveLength(2);
  });

  it("an answer after the timeout (from the terminated worker) is ignored", async () => {
    const stuck = getPendingWrites().catch(() => "failed");
    await vi.advanceTimersByTimeAsync(LOCAL_DB_CALL_TIMEOUT_MS);
    expect(await stuck).toBe("failed");
    FakeWorker.all[0]!.reply([]); // too late
    expect(getLocalCopyState()).toBe("restarting");
  });

  // The fault e2e workerDeath.spec.ts (scenario 7) at this level: a worker that ended itself (`self.close()`, the
  // closest Playwright has to a crash) sends no `error` event; nor does one whose thread is stuck (#2361: a tablet's
  // worker did not even answer the debugger). The page tells "dead" from "busy" (an export can take seconds on a phone)
  // by asking the worker whether its thread runs (LOCAL_DB_PING_MS): the busy fake below answers every other message at
  // once (its thread is free; the call itself waits on storage).
  it("a worker that ended itself is noticed within 30 seconds, and a busy one is left alone for 40", async () => {
    const outcomeOf = (call: Promise<unknown>) => {
      const seen = { value: "waiting" };
      void call.then(() => { seen.value = "answered"; }, () => { seen.value = "failed"; });
      return seen;
    };
    // Dead: it never answers and raises no event.
    const dead = outcomeOf(getPendingWrites());
    await vi.advanceTimersByTimeAsync(30_000);
    const deadResult = { outcome: dead.value, state: getLocalCopyState() };
    _resetLocalDbForTests();
    _resetLocalCopyForTests();

    // Busy: the call is answered after 40 s; anything else it is sent is answered at once.
    const busy = outcomeOf(getPendingWrites());
    const worker = FakeWorker.all.at(-1)!;
    const post = worker.postMessage.bind(worker);
    worker.postMessage = (req) => { post(req); if (worker.sent.length > 1) worker.reply(null); };
    await vi.advanceTimersByTimeAsync(40_000);
    if (!worker.terminated) worker.reply([], 0);
    await vi.advanceTimersByTimeAsync(0);
    const busyResult = { outcome: busy.value, terminated: worker.terminated };

    expect({ dead: deadResult, busy: busyResult }).toEqual({
      dead: { outcome: "failed", state: "restarting" },
      busy: { outcome: "answered", terminated: false },
    });
  });
});

describe("a copy that cannot be opened (memory-only)", () => {
  it("shows the server's data as the projection, has no queue, and refuses the rest with a code", async () => {
    await memoryOnly();
    expect(getLocalCopyState()).toBe("none");
    const workers = FakeWorker.all.length;
    const data = { nodes: [{ id: "n1" }] } as unknown as Bootstrap;
    await expect(persistBootstrap(data)).resolves.toBe(data);
    await expect(getPendingWrites()).resolves.toEqual([]);
    const refused = await loadBootstrapList().catch((e: unknown) => e);
    expect(localDbErrorCode(refused)).toBe("local_copy_unavailable");
    expect(FakeWorker.all).toHaveLength(workers); // nothing reached a worker
  });

  it("a later successful open ends it", async () => {
    await memoryOnly();
    const opening = initLocalDb();
    FakeWorker.all[FakeWorker.all.length - 1]!.reply(undefined);
    await opening;
    expect(getLocalCopyState()).toBe("ok");
  });
});

// #2361: a tablet reloaded with no network stayed on the boot spinner; when the network came back the page said
// "This device has no local copy" and the workspace check could not be passed, though the copy was on disk. The boot
// had taken a worker that did not answer its open for "the copy cannot be opened" (memory-only, for good).
describe("opening the copy for the page (boot)", () => {
  const settle = (p: Promise<unknown>) => { const seen = { done: false }; void p.then(() => { seen.done = true; }); return seen; };

  it("a worker that hangs while opening is replaced within the liveness limit, and the fresh one opens the copy", async () => {
    const opening = settle(openLocalCopy());
    expect(FakeWorker.all[0]!.ops).toEqual(["initLocalDb"]);
    await vi.advanceTimersByTimeAsync(LOCAL_DB_UNRESPONSIVE_MS);
    expect(FakeWorker.all[0]!.terminated).toBe(true);
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all[1]!.ops).toEqual(["initLocalDb"]);
    FakeWorker.all[1]!.reply(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(opening.done).toBe(true);
    expect(getLocalCopyState()).toBe("ok");
  });

  it("two that hang: the page goes on without the copy within 45 seconds, as \"unresponsive\", not \"no copy\"", async () => {
    const opening = settle(openLocalCopy());
    await vi.advanceTimersByTimeAsync(2 * LOCAL_DB_UNRESPONSIVE_MS + 5_000);
    expect(opening.done).toBe(true);
    expect(getLocalCopyState()).toBe("unresponsive");
    expect(FakeWorker.all).toHaveLength(2);
    expect(FakeWorker.all.every((w) => w.terminated)).toBe(true);
    // Every call is refused at once with its own code (the page runs from server data meanwhile), nothing reaches a
    // worker, and the queue reads as empty: nothing is sent from a copy that is not open.
    expect(localDbErrorCode(await loadBootstrapList().catch((e: unknown) => e))).toBe("local_copy_unresponsive");
    await expect(getPendingWrites()).resolves.toEqual([]);
    expect(FakeWorker.all).toHaveLength(2);
  });

  it("a worker that answers the copy cannot be opened leaves memory-only, without a second try", async () => {
    const opening = openLocalCopy();
    FakeWorker.all[0]!.fail("IndexedDB blocked");
    await opening;
    expect(getLocalCopyState()).toBe("none");
    expect(FakeWorker.all).toHaveLength(1);
  });

  it("the workspace check's retry starts a fresh worker for an unresponsive copy, which then serves its queue", async () => {
    const opening = openLocalCopy();
    await vi.advanceTimersByTimeAsync(2 * LOCAL_DB_UNRESPONSIVE_MS + 5_000);
    await opening;
    expect(getLocalCopyState()).toBe("unresponsive");

    const reopened = reopenStalledLocalCopy();
    expect(FakeWorker.all).toHaveLength(3);
    expect(FakeWorker.all[2]!.ops).toEqual(["initLocalDb"]);
    FakeWorker.all[2]!.reply(undefined);
    await expect(reopened).resolves.toBe(true);
    expect(getLocalCopyState()).toBe("ok");
    const queue = getPendingWrites();
    FakeWorker.all[2]!.reply([{ id: 1, method: "PATCH", path: "/api/nodes/n1" }]);
    await expect(queue).resolves.toHaveLength(1);
  });

  it("a retry whose fresh worker hangs too stays unresponsive, and an open copy is not reopened", async () => {
    const opening = openLocalCopy();
    await vi.advanceTimersByTimeAsync(2 * LOCAL_DB_UNRESPONSIVE_MS + 5_000);
    await opening;
    const reopened = reopenStalledLocalCopy();
    await vi.advanceTimersByTimeAsync(LOCAL_DB_UNRESPONSIVE_MS);
    await expect(reopened).resolves.toBe(false);
    expect(getLocalCopyState()).toBe("unresponsive");

    _resetLocalDbForTests();
    _resetLocalCopyForTests();
    const workers = FakeWorker.all.length;
    await expect(reopenStalledLocalCopy()).resolves.toBe(true); // "ok": nothing to do
    expect(FakeWorker.all).toHaveLength(workers);
  });
});
