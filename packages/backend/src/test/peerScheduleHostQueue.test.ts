// The device's schedule on a host that runs everything through one queue (the browser version's worker, browser/queue.ts): while an exchange waits for the
// owner's server, the page's requests go on (backgroundJobs.ts `ownSteps`, runOnHost; services/peerSchedule.ts starts its job with it). Before batch 11 the
// whole pass ran as one queue job, so a request waited behind an exchange for as long as the server took to answer (up to a call's time limit).
import { afterEach, describe, expect, it } from "vitest";
import { runOnHost, startPeriodicJob, stopAllPeriodicJobs, useJobRunner } from "../backgroundJobs.js";
import { createSerialQueue } from "../browser/queue.js";
import { startPeerSchedule, type HubScheduleRow, type ScheduleDeps } from "../services/peerSchedule.js";

afterEach(() => {
  stopAllPeriodicJobs();
  useJobRunner((job) => job());
});

const deferred = () => { let open!: () => void; const p = new Promise<void>((ok) => { open = ok; }); return { p, open }; };
const settles = async <T>(p: Promise<T>, ms = 200): Promise<boolean> => Promise.race([p.then(() => true), new Promise<boolean>((ok) => setTimeout(() => ok(false), ms))]);

describe("a pass that waits on the network, on a host with one queue", () => {
  it("runs its database steps through the queue and lets a request through while it waits (ownSteps)", async () => {
    const queue = createSerialQueue();
    const inQueue: string[] = [];
    useJobRunner((job) => queue.run(async () => { inQueue.push("job"); await job(); }));
    const network = deferred();
    const order: string[] = [];
    startPeriodicJob({ name: "t-own-steps", everyMs: 60_000, runFirstAfterMs: 0, ownSteps: true }, async () => {
      await runOnHost(async () => { order.push("read"); });
      await network.p;
      await runOnHost(async () => { order.push("write"); });
    });
    // the page's request, queued while the pass waits for the network
    expect(await settles(queue.run(async () => { order.push("request"); }))).toBe(true);
    expect(order).toEqual(["read", "request"]);
    network.open();
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(["read", "request", "write"]);
    // each step was one job of the host; the pass itself was not
    expect(inQueue).toEqual(["job", "job"]);
  });

  it("the device's schedule: a request is answered while a scheduled exchange waits for the server", async () => {
    const queue = createSerialQueue();
    useJobRunner((job) => queue.run(job));
    const server = deferred();
    const row: HubScheduleRow = { joined_from: "hub", last_success_at: null, last_attempt_at: null, last_refusal_code: null, last_refusal_at: null, next_try_at: null, failures: 0 };
    let exchanging = false;
    const deps: ScheduleDeps = {
      on: () => true,
      readRow: () => runOnHost(async () => row),
      writeCounter: () => runOnHost(async () => 1),
      // the exchange's first step, then the call to the server, which has not answered yet
      exchange: async () => { await runOnHost(async () => { exchanging = true; }); await server.p; return { done: true, pulled: { stored: 0, advanced: {} }, pushed: { stored: 0, advanced: {} }, centreHolds: {} }; },
      noteFault: async () => {},
      now: () => Date.now(),
    };
    startPeerSchedule(deps);
    for (let i = 0; i < 50 && !exchanging; i++) await new Promise((r) => setTimeout(r, 5));
    expect(exchanging, "the schedule's first look started an exchange").toBe(true);
    expect(await settles(queue.run(async () => "answered")), "a page request waited behind the exchange").toBe(true);
    server.open();
  });
});
