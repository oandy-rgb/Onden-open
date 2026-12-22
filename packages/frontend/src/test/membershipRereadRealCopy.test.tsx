// #3098: a delta read under another membership version than the copy holds is not taken; the check saves the version first
// and the same cursor is asked again. Before, a device that could not read a space moved its cursor with the delta of that
// time (it lacked the space's notes), its membership check never finished (offline / lost answer), so the notes stayed; once
// access came back the check found nothing to fetch (every id held) and the changes made in between never arrived. The sync engine over the REAL local copy (lib/localDbWorker).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap, ContentNode } from "../lib/api";
import { openWorker, reopen, rpc } from "./helpers/localDbWorkerHarness";

const disk = vi.hoisted(() => ({ bytes: null as ArrayBuffer | null }));
vi.mock("../lib/indexedDbStorage", () => ({
  idbLoad: async () => disk.bytes,
  idbSave: async (bytes: ArrayBuffer) => { disk.bytes = bytes; },
  idbIsStale: async () => false,
}));
vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  return { default: () => real.default() };
});
const REAL = ["getWatermark", "forgetCopyWatermark", "raiseWatermark", "rewindCursor", "persistBootstrap", "applySync",
  "getLastEventId", "setLastEventId", "getPendingWrites", "getAllMembershipIds", "getMembershipEpoch", "setMembershipEpoch",
  "persistRemoteNode", "loadBootstrap"] as const;
vi.mock("../lib/localDb", () => ({
  ...Object.fromEntries(REAL.map((op) => [op, vi.fn((...args: unknown[]) => rpc(op, ...args))])),
  initLocalDb: vi.fn(async () => null),
  openLocalCopy: vi.fn(async () => {}), reopenStalledLocalCopy: vi.fn(async () => true),
  loadBootstrapList: vi.fn(async () => null),
  loadBootstrapRelations: vi.fn(async () => ({ edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] })),
  loadAttributePage: vi.fn(async () => ({ rows: [], next: null })),
  getStoredBody: vi.fn(async () => null),
  clearPendingWrite: vi.fn(async () => {}),
  catchUpWithOtherTabs: vi.fn(async () => {}),
  getOldestPendingWriteAt: vi.fn(async () => null),
  getLastFullRefresh: vi.fn(async () => Date.now()),
  installUnloadFlush: vi.fn(() => () => {}),
  flushLocalDbSync: vi.fn(async () => {}),
  loadCanvases: vi.fn(async () => []),
  upsertCanvas: vi.fn(async () => {}),
  removeCanvas: vi.fn(async () => {}),
  loadCanvas: vi.fn(async () => null),
}));
vi.mock("../lib/fileSystemStorage", () => ({
  getStoragePref: vi.fn(() => "opfs"),
  getStoredDirHandle: vi.fn(async () => null),
  requestDirPermission: vi.fn(async () => false),
  readDbFromDir: vi.fn(async () => null),
  writeDbToDir: vi.fn(async () => {}),
}));
vi.mock("../lib/data/syncStatus", () => ({ refreshPendingCount: vi.fn(), bumpPending: vi.fn() }));
const apiMock = vi.hoisted(() => vi.fn());
vi.mock("../lib/api", async (orig) => {
  const real = await orig() as Record<string, unknown>;
  return { ...real, api: (...a: unknown[]) => apiMock(...a) };
});

const SERVER = "server-1";
const note = (markdown: string) =>
  ({ id: "n1", source_type: "manual", node_type: "content", title: "n1", slug: "n1", markdown, parent_id: null, hidden: false, order_key: "a0" }) as ContentNode;
const task = (status: string) => ({ id: "t1", node_id: "n1", title: "Read", status });
const attr = (value: string) => ({ node_id: "n1", key: "status", value, value_type: "text", is_inheritable: false, source: "explicit" });
const boot = {
  workspace: { id: "w", name: "W", slug: "w", home_node_id: null }, actor_role: "editor", nodes: [note("before")],
  edges: [], tasks: [task("todo")], suggestions: [], events: [], pointers: [], server_id: SERVER, last_event_id: "100",
};

/** The server: the space is unreadable to this device while `readable` is false (its delta carries nothing of it, but its
 *  cursor moves); the note, its property and its task changed at event 130, while the device could not read them. */
const server = { readable: false, epoch: 2, head: 150, checkDown: false, page: Infinity };
const answer = (last: number, upsert: unknown) => ({
  last_event_id: last, head_event_id: String(server.head), server_id: SERVER, membership_epoch: server.epoch, ...(upsert as object),
});
beforeEach(async () => {
  disk.bytes = null;
  Object.assign(server, { readable: false, epoch: 2, head: 150, checkDown: false, page: Infinity });
  apiMock.mockReset();
  await openWorker();
  await rpc("persistBootstrap", boot);
  await rpc("applySync", { last_event_id: 100, head_event_id: "100", server_id: SERVER, nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] },
    tasks: { upsert: [], delete: [] }, attributes: { upsert: [attr("old")], delete: [] }, workspace: null });
  await rpc("setMembershipEpoch", 1); // the version this copy was last confirmed under
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (path === "/api/sync") {
      const since = Number(JSON.parse(String(init?.body)).since);
      const changes = server.readable && since < 130
        ? { nodes: { upsert: [note("after")], delete: [] }, tasks: { upsert: [task("done")], delete: [] }, attributes: { upsert: [attr("new")], delete: [] } }
        : {};
      return answer(Math.min(Math.max(since, since + server.page), server.head), { nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] },
        tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null, ...changes });
    }
    if (path.startsWith("/api/sync/membership")) {
      if (server.checkDown) throw new TypeError("Failed to fetch");
      return path.includes("/digest") ? { epoch: server.epoch, event_cursor: String(server.head) }
        : { ids: ["n1", "t1"], next_cursor: null, epoch: server.epoch, event_cursor: String(server.head) };
    }
    if (path.startsWith("/api/canvases")) return [];
    return {};
  });
});

async function page() {
  const { bindAccountStorage } = await import("../lib/accountStorage");
  bindAccountStorage("u", "");
  const { dataSync } = await import("../lib/data");
  return dataSync;
}
const held = async () => {
  const b = await rpc<Bootstrap & { attributes?: Record<string, Record<string, string>> }>("loadBootstrap");
  return {
    body: b.nodes.find((n) => n.id === "n1")?.markdown,
    task: (b.tasks as Array<{ id: string; status: string }>).find((t) => t.id === "t1")?.status,
    property: await rpc<string | null>("getNodeAttribute", "n1", "status"),
  };
};

const sinces = () => apiMock.mock.calls.filter(([p]) => p === "/api/sync").map(([, init]) => Number(JSON.parse(String((init as RequestInit).body)).since));
const checks = () => apiMock.mock.calls.filter(([p]) => String(p).startsWith("/api/sync/membership")).length;

describe("a delta read under another membership version is not taken (#3098)", () => {
  it("read while the space was unreadable, its check lost: the cursor stays, and after access returns the body, property and task changes of that time arrive", async () => {
    const sync = await page();
    server.checkDown = true; // unreadable now, and the membership check never finishes
    expect((await sync.sync()).ok).toBe(false);
    expect(await rpc("getLastEventId")).toBe(100); // nothing taken, the cursor not moved
    expect(await held()).toEqual({ body: "before", task: "todo", property: "old" });
    server.readable = true; server.epoch = 3; server.checkDown = false; // access is back
    expect(await sync.sync()).toEqual({ ok: true });
    expect(await held()).toEqual({ body: "after", task: "done", property: "new" });
    expect(await rpc("getMembershipEpoch")).toBe(3);
  });

  it("another tab, reloaded over the copy the first one left, gets them too", async () => {
    const first = await page();
    server.checkDown = true;
    expect((await first.sync()).ok).toBe(false);
    await reopen(); // the other tab (or a reload): a fresh worker over the stored copy, fresh page modules
    server.readable = true; server.epoch = 3; server.checkDown = false;
    const other = await page();
    expect(await other.sync()).toEqual({ ok: true });
    expect(await held()).toEqual({ body: "after", task: "done", property: "new" });
  });

  it("another tab brings the shared copy to the new version while this one is about to check: the pass goes on and gets them", async () => {
    const sync = await page();
    server.readable = true;
    expect(await sync.sync()).toEqual({ ok: true }); // the session's own first check is done
    server.epoch = 3; server.head = 160;
    const localDb = await import("../lib/localDb");
    vi.mocked(localDb.getMembershipEpoch).mockImplementationOnce(async () => {
      const before = await rpc<number>("getMembershipEpoch");
      await rpc("setMembershipEpoch", 3); // the other tab, right after this one read the old version
      return before;
    });
    expect(await sync.sync()).toEqual({ ok: true });
    expect(await rpc("getLastEventId")).toBe(160);
  });

  it("an ordinary version change asks the same cursor again after the check, not from the start", async () => {
    const sync = await page();
    server.readable = true; server.epoch = 3; server.head = 180;
    expect(await sync.sync()).toEqual({ ok: true });
    expect(sinces()[0]).toBe(100);
    expect(sinces()[1]).toBe(100); // the same cursor, now under the version the copy holds
    expect(Math.min(...sinces())).toBe(100);
    expect(checks()).toBeGreaterThan(0);
    expect(await rpc("getLastEventId")).toBe(180);
  });

  it("the version changing on every answer ends at the hop cap as partial; it does not spin", async () => {
    const sync = await page();
    server.readable = true;
    let epoch = 2;
    const serve = apiMock.getMockImplementation()!;
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => { if (path === "/api/sync") server.epoch = ++epoch; return serve(path, init); });
    const result = await sync.sync();
    expect(result).toMatchObject({ ok: false, partial: true });
    expect(sinces().length).toBeLessThanOrEqual(20);
    expect(await rpc("getLastEventId")).toBe(100);
  });

  it("a backlog of more than 10,000 events and a version change: the check is done once, every pass moves the cursor on", async () => {
    const sync = await page();
    server.readable = true; server.epoch = 3; server.head = 25_000; server.page = 500;
    const cursors: number[] = [];
    let result = await sync.sync();
    for (let pass = 0; pass < 6 && !result.ok; pass++) {
      expect(result).toMatchObject({ ok: false, partial: true });
      cursors.push(await rpc<number>("getLastEventId"));
      result = await sync.sync();
    }
    expect(result).toEqual({ ok: true });
    expect(cursors.length).toBeGreaterThanOrEqual(2);
    expect(cursors.every((c, i) => c > (cursors[i - 1] ?? 100))).toBe(true);
    expect(await rpc("getLastEventId")).toBe(25_000);
    expect(await held()).toEqual({ body: "after", task: "done", property: "new" });
    expect(checks()).toBeLessThanOrEqual(3); // the version check, not one per pass
  });
});
