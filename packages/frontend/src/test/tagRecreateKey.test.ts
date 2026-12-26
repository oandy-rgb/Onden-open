// A tag's id is derived from its place and name, so a tag made again after it was deleted asks for the same id. The request
// key must not be that id: the server keeps a key 30 days and answers a repeated one {deduped:true} without running the
// route (backend app.ts), so the second creation would be reported as done and make nothing.
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: mocks.api }));
vi.mock("../lib/localDb", () => ({
  upsertNode: vi.fn(), removeNode: vi.fn(), addPendingWrite: vi.fn(), getPendingWrites: vi.fn(async () => []),
}));
import { noWorkspaceData, type Bootstrap } from "../lib/api";
import { makeTagWriter } from "../lib/data/tagWriter";
import type { DataCtx } from "../lib/data/types";

function ctxOf(): DataCtx {
  let state: Bootstrap = { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace!, id: "11111111-1111-4111-8111-111111111111" }, actor_id: "22222222-2222-4222-8222-222222222222" };
  return {
    get data() { return state; }, online: true,
    setData: (update) => { state = typeof update === "function" ? update(state) : update; },
    addToast: vi.fn(), scheduleUserFolderSync: vi.fn(), refresh: vi.fn(async () => {}),
  };
}
beforeEach(() => { mocks.api.mockReset(); mocks.api.mockResolvedValue({}); });

describe("making a tag again after it was deleted", () => {
  it("asks for the same id under a new request key", async () => {
    await makeTagWriter(ctxOf()).create("閱讀");
    await makeTagWriter(ctxOf()).create("閱讀"); // the first one has been deleted: this copy no longer holds it
    const sent = mocks.api.mock.calls.filter(([path]) => path === "/api/tags").map(([, init]) => ({
      id: (JSON.parse(init.body) as { id: string }).id, key: init.headers["Idempotency-Key"] as string,
    }));
    expect(sent).toHaveLength(2);
    expect(sent[1]!.id).toBe(sent[0]!.id);
    expect(sent[1]!.key).not.toBe(sent[0]!.key);
  });
});
