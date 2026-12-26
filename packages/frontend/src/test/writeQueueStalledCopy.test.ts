// The local copy stops answering while a write waits in its queue: the queue is still on disk but cannot be read, so a
// newer save must not be sent past it. The REAL page client of the copy (lib/localDb) and the real write queue run over
// a fake worker that either answers like a copy with a queue or never answers at all.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const apiMock = vi.fn();
vi.mock("../lib/api", async (orig) => ({ ...await orig<typeof import("../lib/api")>(), api: (...a: unknown[]) => apiMock(...a) }));

import { _resetLocalDbForTests, getPendingWrites, openLocalCopy } from "../lib/localDb";
import { _resetLocalCopyForTests, getLocalCopyState } from "../lib/localCopyState";
import { bindAccountStorage } from "../lib/accountStorage";
import { stopWriteRetry, submitWrite } from "../lib/data/writeQueue";
import { getRecoveryWrites } from "../lib/data/writeRecovery";

type Row = { id: number; method: string; path: string; body: string | null; idem_key: string | null; attempts: number };
let rows: Row[] = [];
let hung = false;

class FakeWorker {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror = null;
  onmessageerror = null;
  postMessage(msg: { id?: number; op?: string; ping?: number; args?: unknown[] }) {
    if (hung) return;
    queueMicrotask(() => {
      if (msg.ping !== undefined) { this.onmessage?.({ data: { pong: msg.ping } }); return; }
      let result: unknown = null;
      const args = msg.args ?? [];
      if (msg.op === "addPendingWrite") rows.push({ id: rows.length + 1, method: args[0] as string, path: args[1] as string, body: args[2] as string, idem_key: args[3] as string, attempts: 0 });
      if (msg.op === "clearPendingWrite") rows = rows.filter((row) => row.idem_key !== args[1]);
      if (msg.op === "getPendingWrites") result = structuredClone(rows);
      this.onmessage?.({ data: { id: msg.id, ok: true, result } });
    });
  }
  terminate() {}
}

const newer = { method: "PATCH" as const, path: "/api/nodes/n1", body: JSON.stringify({ markdown: "newer" }), idemKey: "newer" };

async function stall(): Promise<void> {
  hung = true;
  _resetLocalDbForTests();
  const opened = openLocalCopy();
  await vi.advanceTimersByTimeAsync(200_000);
  await opened;
  expect(getLocalCopyState()).toBe("unresponsive");
}

async function save(): Promise<unknown> {
  const result = submitWrite(newer).then((value) => value.status, (error: Error) => error.name);
  await vi.advanceTimersByTimeAsync(200_000);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", FakeWorker);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  bindAccountStorage("acct", "http://localhost");
  localStorage.clear();
  rows = [];
  hung = false;
  apiMock.mockReset().mockResolvedValue({ ok: true });
});
afterEach(() => {
  stopWriteRetry();
  _resetLocalDbForTests();
  _resetLocalCopyForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a save while the local copy does not answer", () => {
  it("is not sent past an older write still queued on disk, and is kept for the person", async () => {
    rows = [{ id: 1, method: "PATCH", path: "/api/nodes/n1", body: JSON.stringify({ markdown: "older" }), idem_key: "older", attempts: 0 }];
    await openLocalCopy();
    await getPendingWrites();
    await stall();
    expect(await save()).toBe("WriteStorageError");
    expect(apiMock).not.toHaveBeenCalled();
    expect(getRecoveryWrites().map((write) => write.idemKey)).toContain("newer");
  });

  it("goes out as before when the queue was empty", async () => {
    await openLocalCopy();
    await getPendingWrites();
    await stall();
    expect(await save()).toBe("accepted");
    expect(apiMock).toHaveBeenCalledTimes(1);
  });
});
