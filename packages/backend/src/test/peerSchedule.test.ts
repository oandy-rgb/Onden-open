// When a device exchanges with its centre by itself (services/peerSchedule.ts; docs/architecture/proposals/own-node-transport-2026-11-22.md §2.4, §2.5): the backoff's
// timetable, what each kind of outcome means for the next exchange, and the looks of the schedule on a clock of the test's own (no database: the `hub` row and the
// exchange are stand-ins that keep what the real ones keep, services/peerJoin.ts hubScheduleDeps).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stopAllPeriodicJobs } from "../backgroundJobs.js";
import { closeDatabase } from "../dbClose.js";
import { log } from "../logger.js";
import { hubSyncOf, scheduleAfter, startPeerSchedule, type HubScheduleRow, type ScheduleDeps } from "../services/peerSchedule.js";
import type { ExchangeOutcome } from "../services/peerExchange.js";

const S = 1000;
const MIN = 60 * S;
// the timetable of §2.4 and §2.5, as the owner reads it
const PULL_EVERY_MS = 2 * MIN;
const WRITE_QUIET_MS = 5 * S;
const WRITE_AT_MOST_MS = 30 * S;
const stops = (code: string) => scheduleAfter(refusal(code), 0, 0).nextTryAt === null;
const refusal = (code: string): ExchangeOutcome => ({ done: false, step: "have", code });
const DONE: ExchangeOutcome = { done: true, pulled: { stored: 0, advanced: {} }, pushed: { stored: 0, advanced: {} }, centreHolds: {} };

describe("the backoff's timetable (§2.5)", () => {
  it("30 s, 1, 2, 4, 8, 16 minutes, then 30 minutes at most, however long it goes on", () => {
    const after = (failures: number) => scheduleAfter(refusal("peer_unreachable"), failures - 1, 0).nextTryAt!.getTime();
    expect([1, 2, 3, 4, 5, 6, 7, 8, 50, 10_000].map(after)).toEqual([30 * S, 1 * MIN, 2 * MIN, 4 * MIN, 8 * MIN, 16 * MIN, 30 * MIN, 30 * MIN, 30 * MIN, 30 * MIN]);
  });

  it("no answer counts a failure each time and waits longer; one that goes through puts the count back to 0 and the next is on the clock", () => {
    const t = 1_000_000;
    let failures = 0;
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      const next = scheduleAfter(refusal("peer_unreachable"), failures, t);
      waits.push(next.nextTryAt!.getTime() - t);
      failures = next.failures;
    }
    expect(waits).toEqual([30 * S, 1 * MIN, 2 * MIN, 4 * MIN, 8 * MIN, 16 * MIN, 30 * MIN, 30 * MIN]);
    expect(scheduleAfter(DONE, failures, t)).toEqual({ nextTryAt: new Date(t + PULL_EVERY_MS), failures: 0 });
    // a fault that is no refusal (thrown) is counted like no answer
    expect(scheduleAfter(null, 2, t)).toEqual({ nextTryAt: new Date(t + 2 * MIN), failures: 3 });
  });

  it("each refusal of §2.5 has its kind: busy is a minute and not counted, what may end by itself is asked on the clock, the rest stops until the owner acts", () => {
    const t = 0;
    expect(scheduleAfter(refusal("peer_busy"), 3, t)).toEqual({ nextTryAt: new Date(60 * S), failures: 3 });
    for (const code of ["peer_clock_apart", "peer_assumption_members", "peer_assumption_scope", "peer_assumption_tables"]) {
      expect(scheduleAfter(refusal(code), 1, t), code).toEqual({ nextTryAt: new Date(PULL_EVERY_MS), failures: 1 });
    }
    const stopping = ["peer_revoked", "peer_unknown", "unauthorized", "bundle_unknown_sender", "peer_hub_changed", "peer_hub_restored", "peer_clone_suspected",
      "peer_device_restored", "bundle_gap", "peer_assumption_full_resend", "bundle_data_shape", "bundle_stamp_clash", "bundle_malformed", "a_code_from_a_later_batch"];
    for (const code of stopping) {
      expect(stops(code), code).toBe(true);
      expect(scheduleAfter(refusal(code), 2, t), code).toEqual({ nextTryAt: null, failures: 2 });
    }
    // the new kinds this batch adds stop too (the device or the server kept its node id at a restore: join again, or restore the server again)
    for (const code of ["peer_device_id_kept", "peer_hub_id_kept"]) expect(stops(code), code).toBe(true);
  });

  it("a bundle one end could not take because of a fault in its code (bundle_derivation_failed) is offered again with the backoff, never stopped for good: an update of that end lets the next offer through (A71)", () => {
    for (const step of ["take", "push"] as const) {
      const outcome: ExchangeOutcome = { done: false, step, code: "bundle_derivation_failed" };
      expect(scheduleAfter(outcome, 0, 0), step).toEqual({ nextTryAt: new Date(30 * S), failures: 1 });
      expect(scheduleAfter(outcome, 9, 0), step).toEqual({ nextTryAt: new Date(30 * MIN), failures: 10 });
    }
    const row: HubScheduleRow = { joined_from: "c", last_success_at: null, last_attempt_at: new Date(1), last_refusal_code: "bundle_derivation_failed", last_refusal_at: new Date(1), next_try_at: new Date(30 * S), failures: 1 };
    expect(hubSyncOf(row).standing).toBe("retrying");
  });

  it("a browser that could not keep its copy (peer_copy_not_kept: its storage full for now) is asked again with the backoff, never stopped for good", () => {
    const outcome: ExchangeOutcome = { done: false, step: "have", code: "peer_copy_not_kept" };
    expect(stops("peer_copy_not_kept")).toBe(false);
    expect(scheduleAfter(outcome, 0, 0)).toEqual({ nextTryAt: new Date(30 * S), failures: 1 });
    const row: HubScheduleRow = { joined_from: "c", last_success_at: null, last_attempt_at: new Date(1), last_refusal_code: "peer_copy_not_kept", last_refusal_at: new Date(1), next_try_at: new Date(30 * S), failures: 1 };
    expect(hubSyncOf(row).standing).toBe("retrying");
  });
});

// ── the looks, on the test's clock ──────────────────────────────────────────────────────────────────────────────────

/** A joined device: its `hub` row, its write counter, and an exchange whose outcome the test sets; the exchange keeps its outcome on the row the way
 *  services/peerJoin.ts noteOnHubRow does. Its schedule runs on fake timers (`run` moves the clock); `since(t0)` lists the exchanges after t0. */
function device(start: { outcome?: ExchangeOutcome | "throws"; seq?: number } = {}) {
  const row: HubScheduleRow = { joined_from: "centre", last_success_at: null, last_attempt_at: null, last_refusal_code: null, last_refusal_at: null, next_try_at: null, failures: 0 };
  const box = { outcome: start.outcome ?? DONE, seq: start.seq ?? 5, exchanges: [] as number[], on: true };
  const note = (outcome: ExchangeOutcome | null) => {
    const now = new Date();
    const next = scheduleAfter(outcome, row.failures, now.getTime());
    Object.assign(row, { last_attempt_at: now, next_try_at: next.nextTryAt, failures: next.failures },
      outcome?.done ? { last_success_at: now } : { last_refusal_code: outcome?.code ?? "peer_unreachable", last_refusal_at: now });
  };
  const deps: ScheduleDeps = {
    on: () => box.on,
    readRow: async () => ({ ...row }),
    writeCounter: async () => box.seq,
    exchange: async () => {
      box.exchanges.push(Date.now());
      if (box.outcome === "throws") throw new Error("a fault");
      note(box.outcome);
      return box.outcome;
    },
    noteFault: async () => note(null),
    now: () => Date.now(),
  };
  const t0 = Date.now();
  return {
    row, box, deps, t0,
    start: () => startPeerSchedule(deps),
    run: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    since: (from: number = t0) => box.exchanges.map((t) => t - from).filter((t) => t >= 0),
  };
}

beforeEach(() => { vi.useFakeTimers({ now: 10_000_000 }); });
afterEach(() => { stopAllPeriodicJobs(); vi.useRealTimers(); });

describe("the schedule's looks (§2.4)", () => {
  it("at start, then every two minutes while nothing is written", async () => {
    const d = device();
    d.start();
    await d.run(5 * MIN);
    expect(d.since()).toEqual([0, 2 * MIN, 4 * MIN]);
  });

  it("after a write: once it has been quiet for 5 seconds; while writes keep coming, at least every 30 seconds", async () => {
    const d = device();
    d.start();
    await d.run(5 * S);
    d.box.seq += 1; // one write just after the look at 5 s, seen at the look at 10 s
    await d.run(15 * S);
    expect(d.since()).toEqual([0, 10 * S + WRITE_QUIET_MS]);

    // typing: a write before every look for 70 seconds; the first waiting write is held at most 30 seconds, then the next one starts its own count
    const t1 = Date.now();
    for (let i = 0; i < 14; i++) { d.box.seq += 1; await d.run(5 * S); }
    expect(d.since(t1)).toEqual([5 * S + WRITE_AT_MOST_MS, 5 * S + WRITE_AT_MOST_MS + 5 * S + WRITE_AT_MOST_MS]);
  });

  it("an exchange that numbered nothing of this node's asks for no other; one whose take sent rows again (numbered here) asks for one more, which ends it", async () => {
    const quiet = device();
    quiet.start();
    await quiet.run(90 * S);
    expect(quiet.since()).toEqual([0]);
    stopAllPeriodicJobs();

    const resending = device();
    const exchange = resending.deps.exchange;
    let first = true;
    // the first take sends rows again (allocateMergeStamp numbers them during the exchange); the next numbers nothing
    resending.deps.exchange = async () => { if (first) { resending.box.seq += 2; first = false; } return exchange(); };
    resending.start();
    await resending.run(90 * S);
    expect(resending.since()).toEqual([0, 5 * S + WRITE_QUIET_MS]);
  });

  it("the server does not answer: the backoff's timetable, and a write waits for it; once it answers, every two minutes again", async () => {
    const d = device({ outcome: refusal("peer_unreachable") });
    d.start();
    await d.run(4 * MIN);
    d.box.seq += 1; // a write in the backoff asks for nothing sooner
    await d.run(4 * MIN);
    // 0, +30 s, +1 min, +2 min, +4 min (each on the next 5-second look)
    expect(d.since()).toEqual([0, 30 * S, 90 * S, 210 * S, 450 * S]);
    expect(hubSyncOf(d.row).standing).toBe("retrying");
    d.box.outcome = DONE;
    await d.run(9 * MIN);
    expect(d.since().find((t) => t > 450 * S)).toBe(450 * S + 8 * MIN);
    expect(hubSyncOf(d.row).standing).toBe("synced");
    expect(d.row.failures).toBe(0);
  });

  it("an exchange slower than the job's period is not run twice at once, and its failure is counted once", async () => {
    const d = device({ outcome: refusal("peer_unreachable") });
    const exchange = d.deps.exchange;
    let running = 0, most = 0;
    // each exchange takes 30 seconds of the clock before it notes its outcome
    d.deps.exchange = async () => {
      running += 1; most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 30 * S));
      try { return await exchange(); } finally { running -= 1; }
    };
    d.start();
    await d.run(3 * MIN);
    expect(most).toBe(1);
    // started at 0, 60 (30 s run + 30 s wait) and 150 (30 s run + 1 min wait), each noted 30 s later with one failure. Without the guard, the looks while the
    // second one runs read the backoff that came due at 60 s and start another
    expect(d.since()).toEqual([30 * S, 90 * S, 180 * S]);
    expect(d.row.failures).toBe(3);
  });

  it("a server that is busy for a while (its workspace lock, too many requests) is asked again in a minute and not counted", () => {
    for (const code of ["workspace_busy", "rate_limited"]) expect(scheduleAfter(refusal(code), 2, 0), code).toEqual({ nextTryAt: new Date(60 * S), failures: 2 });
  });

  it("a fault that is thrown is a failure like no answer", async () => {
    const d = device({ outcome: "throws" });
    d.start();
    await d.run(2 * MIN);
    expect(d.since()).toEqual([0, 30 * S, 90 * S]);
    expect(d.row.failures).toBe(3);
  });

  it("a refusal the owner has to act on (removed): nothing runs by itself any more, writes or clock; the screen says it stopped", async () => {
    const d = device({ outcome: refusal("peer_revoked") });
    d.start();
    await d.run(MIN);
    d.box.seq += 3;
    await d.run(30 * MIN);
    expect(d.since()).toEqual([0]);
    expect(hubSyncOf(d.row)).toMatchObject({ standing: "stopped", refusal: "peer_revoked" });
  });

  it("a refusal that may end by itself (the clocks apart) is asked on the clock, and the schedule goes on once it holds again", async () => {
    const d = device({ outcome: refusal("peer_clock_apart") });
    d.start();
    await d.run(3 * MIN);
    expect(hubSyncOf(d.row).standing).toBe("waiting");
    d.box.outcome = DONE;
    await d.run(3 * MIN);
    expect(d.since()).toEqual([0, 2 * MIN, 4 * MIN, 6 * MIN]);
    expect(hubSyncOf(d.row).standing).toBe("synced");
  });

  it("not joined, or the switch off: nothing at all", async () => {
    const off = device();
    off.box.on = false;
    off.start();
    await off.run(10 * MIN);
    stopAllPeriodicJobs();
    const notJoined = device();
    notJoined.row.joined_from = null;
    notJoined.start();
    await notJoined.run(10 * MIN);
    expect([off.box.exchanges, notJoined.box.exchanges]).toEqual([[], []]);
  });
});

describe("one exchange as Onden closes (§2.4 關掉之前)", () => {
  // the last test of the file: closing the database is once per process (dbClose.ts), and every case below is decided by the one close
  it("closing the database stops the schedule and runs one exchange, waited for at most 3 seconds; the pool then ends", async () => {
    const d = device();
    d.start();
    await d.run(30 * S); // the start's exchange
    const before = d.box.exchanges.length;
    const exchange = d.deps.exchange;
    let started = 0;
    let finish: () => void = () => undefined;
    // the exchange before closing answers only when the test says (after its 3 seconds)
    d.deps.exchange = () => { started += 1; return new Promise((resolve) => { finish = () => void exchange().then(resolve); }); };
    let ended = false;
    const warn = vi.spyOn(log, "warn");
    const closing = closeDatabase(async () => { ended = true; });
    await vi.advanceTimersByTimeAsync(2 * S);
    expect(started).toBe(1);
    expect(ended).toBe(false); // still within its 3 seconds
    await vi.advanceTimersByTimeAsync(1_500);
    await closing;
    expect(ended).toBe(true); // past its time: left, and the pool ended
    // the exchange is one closing starts, not work this file left running: the test run's note of work left behind does not name it
    expect(warn.mock.calls.filter(([, line]) => /waited for \d+ background job/.test(String(line)))).toEqual([]);
    warn.mockRestore();
    finish();
    // the schedule is stopped: no look runs any more
    await d.run(10 * MIN);
    expect([started, d.box.exchanges.length]).toEqual([1, before + 1]);
  });
});
