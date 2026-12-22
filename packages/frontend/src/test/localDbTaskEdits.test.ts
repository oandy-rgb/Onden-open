// The database worker hands task rows as stored, with the queued edits beside them; lib/localDb is the one door that
// lays them on. A reader that skipped it would show an unsent tick or rename as reverted after a reload.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";

const task = { id: "read", node_id: "n1", title: "Read", status: "todo" };
const queued = {
  writes: [{ id: 1, method: "PATCH", path: "/api/tasks/read", body: '{"status":"done","title":"Read tonight"}', target_id: "read" }],
  dayStartHour: 0,
};

class AnsweringWorker {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage(message: { id?: number }) {
    if (message.id === undefined) return;
    queueMicrotask(() => this.onmessage?.({ data: { id: message.id, ok: true, result: { tasks: [task], queued } } }));
  }
  terminate() {}
}

afterEach(() => { vi.unstubAllGlobals(); });

describe("task rows from the local database", () => {
  it("come with the queued edits on them from every read that carries tasks", async () => {
    vi.stubGlobal("Worker", AnsweringWorker);
    bindAccountStorage("acct", location.origin);
    const db = await import("../lib/localDb");
    const reads = [await db.loadBootstrap(), await db.loadBootstrapRelations(),
      await db.persistBootstrap({ tasks: [task] } as unknown as Bootstrap)];
    for (const read of reads) {
      expect(read!.tasks).toEqual([expect.objectContaining({ status: "done", title: "Read tonight" })]);
      expect(read).not.toHaveProperty("queued");
    }
  });
});
