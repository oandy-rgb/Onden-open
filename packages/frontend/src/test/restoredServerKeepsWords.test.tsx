// A server restored from a backup answers under a new identity and names the ids it had before (`former_servers`).
// The sync engine over the real local-copy worker: what only this device holds goes to recovery before the copy is
// replaced, the person is told, and nothing is written back to the server.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Bootstrap, ContentNode } from "../lib/api";
import { openWorker, rpc } from "./helpers/localDbWorkerHarness";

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
/** The engine's local copy is the real worker: the calls that judge, store and move the cursor go to it. */
const REAL = ["getWatermark", "forgetCopyWatermark", "raiseWatermark", "rewindCursor", "persistBootstrap", "applySync",
  "getLastEventId", "setLastEventId", "getPendingWrites", "getAllMembershipIds", "getMembershipEpoch", "setMembershipEpoch",
  "persistRemoteNode", "loadBootstrap", "loadBootstrapList", "getStoredBody", "storeRejectedWrite", "getRejectedWrites",
  "addPendingWrite", "clearPendingWrite", "replacePendingWrite", "bumpPendingWriteAttempt", "holdRejectedTask", "holdPlaceRead",
  "getPlaceReads", "donePlaceRead",
  "removeNode", "upsertNode"] as const;
vi.mock("../lib/localDb", () => ({
  ...Object.fromEntries(REAL.map((op) => [op, (...args: unknown[]) => rpc(op, ...args)])),
  initLocalDb: vi.fn(async () => null),
  openLocalCopy: vi.fn(async () => {}), reopenStalledLocalCopy: vi.fn(async () => true),
  loadBootstrapRelations: vi.fn(async () => ({ edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] })),
  loadAttributePage: vi.fn(async () => ({ rows: [], next: null })),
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
const note = (id: string, markdown: string, updated_at: string) =>
  ({ id, source_type: "manual", node_type: "content", title: id, slug: id, markdown, body_len: markdown.length, updated_at, parent_id: null, hidden: false, order_key: "a0" }) as ContentNode;
const boot = (nodes: ContentNode[], last: string, identity: Identity) => ({
  workspace: { id: "w", name: "W", slug: "w", home_node_id: null }, actor_role: "editor", nodes,
  edges: [], tasks: [], suggestions: [], events: [], pointers: [], last_event_id: last, ...identity,
});
const BEFORE = "2026-12-01T00:00:00.000Z", BACKUP = "2026-12-10T00:00:00.000Z", AFTER = "2026-12-20T00:00:00.000Z";
const RESTORED = { server_id: "server-2", former_servers: [{ server_id: "server-1", through: BACKUP }] };

type Identity = { server_id: string; former_servers?: { server_id: string; through?: string }[] };
let sent: string[] = [];
let bootstrapFails = false;
/** The server at the same address after a restore (or another one): a new identity, the backup's notes. As the real one
 *  (backend app.ts), it does nothing for a request that expects the identity it had before the restore. */
function answering(nodes: ContentNode[], identity: Identity) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = url.slice(url.indexOf("/api/"));
    const method = init?.method ?? "GET";
    const expected = new Headers(init?.headers).get("X-Onden-Expected-Server");
    const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
    if (expected && identity.former_servers?.some((f) => f.server_id === expected))
      return json({ error: "server_restored" }, 503, { "X-Onden-Server-Restored": expected });
    if (method !== "GET" && path !== "/api/sync") sent.push(`${method} ${path}`);
    if (path === "/api/sync") {
      const since = Number(JSON.parse(String(init?.body)).since);
      return json({
        last_event_id: Math.max(since, 120), head_event_id: "120", ...identity, nodes: { upsert: [], delete: [] },
        edges: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null,
      });
    }
    if (path.startsWith("/api/bootstrap")) {
      if (bootstrapFails) throw new TypeError("Failed to fetch");
      return json(boot(nodes, "120", identity));
    }
    if (path.startsWith("/api/canvases")) return json([]);
    const id = /^\/api\/nodes\/([^/?]+)/.exec(path)?.[1];
    if (id) {
      const row = nodes.find((n) => n.id === id);
      if (!row) return json({ error: "not_found" }, 404);
      return json(method === "PATCH" ? { ...row, ...JSON.parse(String(init?.body)) as object } : row);
    }
    return json({});
  });
}
async function syncOnce(expected = true) {
  const { bindAccountStorage } = await import("../lib/accountStorage");
  bindAccountStorage("u", "");
  const { dataSync } = await import("../lib/data");
  const { getAppState } = await import("../lib/appStore");
  expect((await dataSync.sync()).ok).toBe(expected);
  const kept = await rpc<Array<{ method: string; path: string; body: string }>>("getRejectedWrites");
  return {
    kept: kept.map((w) => ({ request: `${w.method} ${w.path}`, ...JSON.parse(w.body) as { title: string; markdown: string } })),
    warnings: getAppState().toasts.filter((t) => t.kind === "warning").map((t) => t.message),
  };
}

beforeEach(async () => {
  disk.bytes = null;
  sent = [];
  bootstrapFails = false;
  localStorage.clear();
  await openWorker();
  await rpc("persistBootstrap", boot([
    note("edited", "old words and words typed after the backup", AFTER),
    note("new", "a note made after the backup", AFTER),
    note("same", "untouched", BEFORE),
  ], "9000", { server_id: "server-1" }));
});

const restored = [note("edited", "old words", BEFORE), note("same", "untouched", BEFORE)];
const BOTH = [["PATCH /api/nodes/edited", "old words and words typed after the backup"], ["PATCH /api/nodes/new", "a note made after the backup"]];
const words = (kept: { request: string; markdown: string }[]) => kept.map((w) => [w.request, w.markdown]).sort();

describe("a server restored from a backup (it answers with a new identity and names the old one)", () => {
  it("keeps the words only this device has in recovery, says so, and sends nothing back", async () => {
    answering(restored, RESTORED);
    const after = await syncOnce();
    expect(after.kept).toEqual([
      { request: "PATCH /api/nodes/edited", title: "edited", markdown: "old words and words typed after the backup" },
      { request: "PATCH /api/nodes/new", title: "new", markdown: "a note made after the backup" },
    ]);
    expect(after.warnings).toHaveLength(1);
    expect(sent).toEqual([]);
    expect((await rpc<Bootstrap>("loadBootstrap")).nodes.find((n) => n.id === "edited")?.markdown).toBe("old words");
  });

  it("another server, not this one restored: nothing is kept as if it were", async () => {
    answering(restored, { server_id: "server-2" });
    const after = await syncOnce();
    expect([after.kept, after.warnings]).toEqual([[], []]);
  });

  it("a change queued while the server was down does not hide the words typed after the backup", async () => {
    await rpc("addPendingWrite", "PATCH", "/api/nodes/edited", JSON.stringify({ title: "renamed" }), "queued-rename");
    await syncsBeforeTheRestore();
    answering(restored, RESTORED);
    await syncOnce();
    const after = await syncOnce();
    expect(sent).toEqual(["PATCH /api/nodes/edited"]); // once, and only after the words were kept
    expect(words(after.kept)).toEqual(BOTH);
  });

  it("the whole download failing, with a ?nodes=none refresh in between, still keeps the words when it lands", async () => {
    answering(restored, RESTORED);
    bootstrapFails = true;
    for (let i = 0; i < 2; i++) {
      await syncOnce(false);
      await rpc("persistBootstrap", { ...boot([], "120", RESTORED), nodes_omitted: true });
    }
    bootstrapFails = false;
    const after = await syncOnce();
    expect(after.kept.map((w) => w.request)).toEqual(["PATCH /api/nodes/edited", "PATCH /api/nodes/new"]);
  });

  it("a note untouched since the backup that the server no longer lists (revoked, or deleted before) is not kept", async () => {
    answering([restored[0]!], RESTORED);
    const after = await syncOnce();
    expect(after.kept.map((w) => w.request)).toEqual(["PATCH /api/nodes/edited", "PATCH /api/nodes/new"]);
  });

  it("a move of a note made after the backup, queued while the server was down: the note is kept, not removed by the 404", async () => {
    await syncsBeforeTheRestore();
    await rpc("addPendingWrite", "PATCH", "/api/nodes/new", JSON.stringify({ parent_id: "same" }), "queued-move");
    answering(restored, RESTORED);
    await syncOnce();
    const after = await syncOnce(); // the queue goes once the copy counts in the restored server
    expect(words(after.kept).filter(([, markdown]) => markdown)).toEqual(BOTH);
  });

  it("a rename sent before this page's first sync does not put the old text over the words typed after the backup", async () => {
    await syncsBeforeTheRestore();
    answering(restored, RESTORED);
    const { api } = await import("../lib/api");
    const { bindAccountStorage } = await import("../lib/accountStorage");
    bindAccountStorage("u", "");
    await expect(api("/api/nodes/edited", { method: "PATCH", body: JSON.stringify({ title: "renamed" }) })).rejects.toMatchObject({ status: 503, code: "server_restored" });
    expect(sent).toEqual([]);
  });

  it("keeping again (the whole download did not land, then a reload) makes no second card, and newer words get their own", async () => {
    const keepAfterReload = async () => {
      vi.resetModules();
      answering(restored, RESTORED);
      const { bindAccountStorage } = await import("../lib/accountStorage");
      bindAccountStorage("u", "");
      const { keepWordsTheRestoreLost } = await import("../lib/data/serverTruth");
      await keepWordsTheRestoreLost(boot(restored, "120", RESTORED) as unknown as Bootstrap);
      return words((await rpc<Array<{ method: string; path: string; body: string }>>("getRejectedWrites"))
        .map((w) => ({ request: `${w.method} ${w.path}`, ...JSON.parse(w.body) as { markdown: string } })));
    };
    expect(await keepAfterReload()).toEqual(BOTH);
    expect(await keepAfterReload()).toEqual(BOTH);
    await rpc("upsertNode", note("new", "a note made after the backup, and more", AFTER));
    expect(await keepAfterReload()).toEqual([...BOTH, ["PATCH /api/nodes/new", "a note made after the backup, and more"]].sort());
  });

  it("each former identity has its own end of backup: a device stopped at the first keeps what the second backup is newer than", async () => {
    answering(restored, { server_id: "server-3", former_servers: [{ server_id: "server-1", through: BACKUP }, { server_id: "server-2", through: "2026-12-22T00:00:00.000Z" }] });
    const after = await syncOnce();
    expect(words(after.kept)).toEqual(BOTH);
  });
});

/** One sync with the server as it was: what a device that used it before the restore remembers. */
async function syncsBeforeTheRestore() {
  answering([], { server_id: "server-1" });
  const { bindAccountStorage } = await import("../lib/accountStorage");
  bindAccountStorage("u", "");
  const { rememberCopyServer } = await import("../lib/copyServer");
  rememberCopyServer("server-1"); // as the sync and the bootstrap do (lib/data/syncEngine.ts)
}
