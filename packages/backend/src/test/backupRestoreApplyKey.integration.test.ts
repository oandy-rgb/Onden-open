// Restoring a full backup through the real route and middleware, as Settings does it, on a server
// (helpers/restoreAsTheScreenDoes.ts; the browser app's host: backupRestoreApplyKeyBrowserHost.integration.test.ts).

import { describe, it, vi } from "vitest";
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
const send = async (path: string, init?: RequestInit) => app.request(path, init);

describe.skipIf(!isTestDatabase())("restore a full backup on a server, as the screen does it", { timeout: 120_000 }, () => {
  for (const mode of ["merge", "empty", "workspace"] as const) {
    it(`${mode}: the notes come back once`, async () => {
      await restoreAndRetry(send, await downloadedBackup(send), mode);
    });
  }
  it("a restore that failed before committing anything works on the next try", async () => {
    await restoreAfterAFailure(send, await downloadedBackup(send));
  });
});
