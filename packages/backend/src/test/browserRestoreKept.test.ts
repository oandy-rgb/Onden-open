// Issue #2028: in the browser version a restore is said to be done only once the browser stored the copy that holds it
// (browser/restoreKept.ts, the worker's relay for restore requests; the same judgement as taking a file from another device,
// saveLoop.ts mayBeSaidDone). Only a temporary session is excused from having to store it.
// Driven as the worker drives it: the backend's answers as real Responses, a save loop whose last save stores or fails.
import { describe, expect, it } from "vitest";
import type { BridgeSaveState } from "@onden/markdown";
import { createRestoreRelay } from "../browser/restoreKept.js";
import { createHostQueue } from "../browser/hostQueue.js";
import { startAfterRequest } from "../backgroundJobs.js";

const stored: BridgeSaveState = { store: "opfs", lastSavedAt: 1, lastCopyMs: 5, lastCopyBytes: 10, unsaved: false, changes: 1, failed: false, journal: true, journalSkipped: 0 };
const full: BridgeSaveState = { ...stored, failed: true, unsaved: true };
const noStore: BridgeSaveState = { ...stored, store: "none", lastSavedAt: null };

/** A save loop whose flush ends in `afterFlush`; `now` is what it says at any moment. */
function fakeSaveLoop(afterFlush: BridgeSaveState) {
  const loop = {
    now: { ...stored, unsaved: true } as BridgeSaveState,
    calls: [] as string[],
    state: () => loop.now,
    afterJob: async () => { loop.calls.push("afterJob"); },
    flushInJob: async () => { loop.calls.push("flushInJob"); loop.now = afterFlush; },
  };
  return loop;
}

const json = (status: number, value: unknown) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", "content-length": String(JSON.stringify(value).length) } });
const read = (body: ArrayBuffer) => JSON.parse(new TextDecoder().decode(body)) as { job: Record<string, unknown> };
const job = (status: string) => ({ job: { id: "j1", status, phase: status === "done" ? "done" : "notes", event_id: "42", error: null, error_status: null, rolled_back: false, result: status === "done" ? { notes: 3 } : null, retryable: false } });

/** Start a restore, let it end with the save ending in `afterFlush`, then poll the job as the page does. */
async function restoreThenPoll(afterFlush: BridgeSaveState, temporarySession = false) {
  const loop = fakeSaveLoop(afterFlush);
  const waited: string[] = [];
  const relay = createRestoreRelay({ saveLoop: loop, temporary: temporarySession, startHeld: async () => { waited.push("ran"); } });
  const started = await relay.relay("POST", "/api/backup/restore/u1/apply", json(202, job("running")));
  expect(started.restoreJob).toBe("j1");
  await relay.afterRestore(started.restoreJob!);
  const poll = await relay.relay("GET", "/api/backup/restore/jobs/j1", json(200, job("done")));
  return { relay, loop, waited, poll };
}

describe("a restore the browser did not store is not said to be done", () => {
  it("the save after the restore failed (storage full): the poll says restore_not_kept, with no retry from the upload", async () => {
    const { loop, waited, poll } = await restoreThenPoll(full);
    expect(waited).toEqual(["ran"]);
    expect(loop.calls).toEqual(["afterJob", "flushInJob"]);
    expect(poll.status).toBe(200);
    expect(read(poll.body).job).toMatchObject({ id: "j1", status: "failed", error: "restore_not_kept", error_status: 507, retryable: false, result: null });
    // the length header is the backend's, not the rewritten body's: dropped
    expect(poll.headers.some(([name]) => name === "content-length")).toBe(false);
  });

  it("negative control: the save stored the copy, so the poll says done, unchanged", async () => {
    const { poll } = await restoreThenPoll(stored);
    expect(read(poll.body).job).toMatchObject({ status: "done", result: { notes: 3 } });
  });

  it("a temporary session (a store that never keeps a copy) is no failed save: the restore is done, as everything there is", async () => {
    const { poll } = await restoreThenPoll(noStore, true);
    expect(read(poll.body).job).toMatchObject({ status: "done", error: null });
  });

  it("a browser with nowhere to keep anything, outside a temporary session: not done, as with a file from another device", async () => {
    const { poll } = await restoreThenPoll(noStore);
    expect(read(poll.body).job).toMatchObject({ status: "failed", error: "restore_not_kept" });
  });

  it("a restore that failed part way and left changes is also not stored: the poll does not send the person to History for them", async () => {
    const { relay } = await restoreThenPoll(full);
    const left = await relay.relay("GET", "/api/backup/restore/jobs/j1", json(200, { job: { ...job("failed").job, error: "restore_failed" } }));
    expect(read(left.body).job).toMatchObject({ status: "failed", error: "restore_not_kept" });
    // taken back, or nothing committed: the backend's words are true either way
    for (const fields of [{ rolled_back: true }, { event_id: null }]) {
      const answer = await relay.relay("GET", "/api/backup/restore/jobs/j1", json(200, { job: { ...job("failed").job, error: "restore_failed", ...fields } }));
      expect(read(answer.body).job.error).toBe("restore_failed");
    }
  });

  it("the copy is saved only once the restore's work has ended, however long it takes", async () => {
    const host = createHostQueue();
    const loop = fakeSaveLoop(stored);
    let end!: () => void;
    const relay = createRestoreRelay({ saveLoop: loop, temporary: false, startHeld: host.startHeld });
    const done = host.queue.run(async () => {
      startAfterRequest(() => new Promise<void>((resolve) => { end = resolve; }));
      await relay.afterRestore("j1");
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(loop.calls).toEqual([]);
    end();
    await done;
    expect(loop.calls).toEqual(["afterJob", "flushInJob"]);
  });

  it("a later save that stored everything: the poll says done again, and stays so", async () => {
    const { relay, loop } = await restoreThenPoll(full);
    loop.now = stored;
    expect(read((await relay.relay("GET", "/api/backup/restore/jobs/j1", json(200, job("done")))).body).job.status).toBe("done");
    loop.now = full;
    expect(read((await relay.relay("GET", "/api/backup/restore/jobs/j1", json(200, job("done")))).body).job.status).toBe("done");
  });

  it("another job, a job still running, a refusal, or any other request: the backend's answer as it is", async () => {
    const { relay } = await restoreThenPoll(full);
    const other = await relay.relay("GET", "/api/backup/restore/jobs/j2", json(200, { job: { ...job("done").job, id: "j2" } }));
    expect(read(other.body).job.status).toBe("done");
    expect(read((await relay.relay("GET", "/api/backup/restore/jobs/j1", json(200, job("running")))).body).job.status).toBe("running");
    expect(JSON.parse(new TextDecoder().decode((await relay.relay("GET", "/api/backup/restore/jobs/j1", json(404, { error: "job_not_found" }))).body))).toEqual({ error: "job_not_found" });
    const note = await relay.relay("POST", "/api/nodes", json(201, { id: "n1" }));
    expect(note.restoreJob).toBeUndefined();
    expect(note.headers.some(([name]) => name === "content-length")).toBe(true);
  });

  it("a 'started' answer that names no job is said once and not waited for", async () => {
    let said = 0;
    const relay = createRestoreRelay({ saveLoop: fakeSaveLoop(stored), temporary: false, startHeld: async () => {}, onNoJob: () => { said++; } });
    expect((await relay.relay("POST", "/api/backup/restore/u1/apply", new Response("not json", { status: 202 }))).restoreJob).toBeUndefined();
    expect(said).toBe(1);
  });
});
