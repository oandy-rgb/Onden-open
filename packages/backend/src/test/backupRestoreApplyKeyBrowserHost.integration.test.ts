// The same restore on the browser app's host (browser/worker.ts): one queue for requests and jobs, and a request context that is
// a stack, gone when the request has answered. A job that leaned on the request's context failed here and not on a server.

import "./helpers/browserHost.js"; // first: the context provider is chosen before anything uses it
import { describe, it, vi } from "vitest";
import type { BridgeSaveState } from "@onden/markdown";
import { createSerialQueue } from "../browser/queue.js";
import { createRestoreRelay } from "../browser/restoreKept.js";
import { pool } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { downloadedBackup, restoreAfterAFailure, restoreAndRetry, signedIn } from "./helpers/restoreAsTheScreenDoes.js";

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => (signedIn.externalId ? { user: { id: signedIn.externalId, name: "Restorer", email: "r@restore.test" } } : null)) },
    $context: Promise.resolve({ runMigrations: async () => {}, internalAdapter: { findAccounts: async () => [] } }),
  },
}));
vi.mock("../db.js", async (original) => {
  const { workspaceSwitch } = await import("./helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});
vi.mock("../services/workspaceId.js", async (original) => {
  const { workspaceSwitch } = await import("./helpers/workspaceSwitch.js");
  return { ...await original<typeof import("../services/workspaceId.js")>(), getWorkspaceId: async () => workspaceSwitch.ws };
});

registerShippedModules();
const { app } = await import("../app.js");
// As browser/worker.ts: one queue, and after a restore "started" the queue is held until the job ends (browser/restoreKept.ts,
// the worker's own relay; the copy it saves then is not part of this test).
const queue = createSerialQueue();
const relay = createRestoreRelay({
  saveLoop: { state: () => ({ store: "none" }) as BridgeSaveState, afterJob: async () => {}, flushInJob: async () => {} },
  waitForRestore: async (jobId) => {
    for (let i = 0; i < 600; i++) {
      const { rows } = await pool.query("SELECT status FROM backup_restore_jobs WHERE id = $1", [jobId]);
      if (rows[0]?.status !== "running") return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  },
});
const send = (path: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
  void queue.run(async () => {
    const answer = await relay.relay(init?.method ?? "GET", path.split("?")[0]!, await app.request(path, init));
    resolve(new Response(answer.body, { status: answer.status, headers: answer.headers }));
    if (answer.restoreJob) await relay.afterRestore(answer.restoreJob);
  }).catch(reject);
});

describe.skipIf(!isTestDatabase())("restore a full backup on the browser app's host, as the screen does it", { timeout: 120_000 }, () => {
  for (const mode of ["merge", "empty", "workspace"] as const) {
    it(`${mode}: the notes come back once`, async () => {
      await restoreAndRetry(send, await downloadedBackup(send), mode);
    });
  }
  it("a restore that failed before committing anything works on the next try", async () => {
    await restoreAfterAFailure(send, await downloadedBackup(send));
  });
});
