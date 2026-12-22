// Warm boot step 3 (perf F4): the cached list paints from loadBootstrapList
// alone; the edges, tasks and attrs are read when idle, in separate requests,
// and merged. An offline warm boot gets them too. A whole server bootstrap that
// lands first makes the cached rest stale, so it is not merged.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { getAppState, resetAppState } from "../lib/appStore";
import { loadBootstrapRelations, loadAttributePage, getLastFullRefresh } from "../lib/localDb";
import { __resetSyncEngineForTests, forgetWorkspace, hydrateFullBootstrap, retryLocalRest } from "../lib/data/syncEngine";

const cachedNodes = [
  { id: "n1", title: "Cached", slug: "cached", markdown: "", node_type: "content", source_type: "manual", parent_id: null, hidden: false, order_key: "a0" },
  { id: "n2", title: "Other", slug: "other", markdown: "", node_type: "content", source_type: "manual", parent_id: null, hidden: false, order_key: "a1" },
];
const cached = {
  bodies: "full",
  workspace: { id: "ws", name: "T", slug: "default", home_node_id: null },
  nodes: cachedNodes,
  edges: [], tasks: [], suggestions: [], events: [], actor_role: "admin", tags: [],
};

vi.mock("../lib/localDb", () => ({
  getWatermark: async () => ({ position: null, server: null }), raiseWatermark: async () => {}, rewindCursor: async () => {}, forgetCopyWatermark: async () => ({ alreadyOwed: false }),
  wipeWorkspaceMirror: vi.fn(async () => {}),
  initLocalDb: vi.fn(async () => null),
  openLocalCopy: vi.fn(async () => {}), reopenStalledLocalCopy: vi.fn(async () => true),
  loadBootstrapList: vi.fn(async () => structuredClone(cached)),
  loadBootstrapRelations: vi.fn(async () => ({ edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] })),
  loadAttributePage: vi.fn(async () => ({ rows: [], next: null })),
  persistBootstrap: vi.fn(async (data) => data),
  persistRemoteNode: vi.fn(async (node) => node),
  applySync: vi.fn(async (delta) => delta),
  getLastEventId: vi.fn(async () => 7),
  setLastEventId: vi.fn(async () => {}),
  getMembershipEpoch: vi.fn(async () => 0),
  getLastFullRefresh: vi.fn(async () => 0),
  setMembershipEpoch: vi.fn(async () => {}),
  getAllMembershipIds: vi.fn(async () => []),
  getPendingWrites: vi.fn(async () => []),
  clearPendingWrite: vi.fn(async () => {}),
  exportDatabase: vi.fn(),
  importDatabase: vi.fn(),
  installUnloadFlush: vi.fn(() => () => {}),
  flushLocalDbSync: vi.fn(async () => {}),
  loadCanvases: vi.fn(async () => []),
  upsertCanvas: vi.fn(async () => {}),
  removeCanvas: vi.fn(async () => {}),
  loadCanvas: vi.fn(async () => null),
  missingBodyIds: vi.fn(async () => ({ ids: [], next: null })),
}));
vi.mock("../lib/fileSystemStorage", () => ({
  getStoragePref: () => "opfs",
  getStoredDirHandle: vi.fn(async () => null),
  requestDirPermission: vi.fn(async () => false),
  readDbFromDir: vi.fn(async () => null),
  writeDbToDir: vi.fn(async () => {}),
}));
vi.mock("../lib/data/syncStatus", () => ({ refreshPendingCount: vi.fn(), bumpPending: vi.fn(), usePendingWriteList: () => [] }));

const apiMock = vi.fn();
vi.mock("../lib/api", async (orig) => {
  const real = await orig() as Record<string, unknown>;
  return { ...real, api: (...a: unknown[]) => apiMock(...a) };
});

import { useTasksRead, useWorkspaceTasksRead } from "../lib/data/tasksRead";
import { useAppData } from "../lib/useAppData";


let idleQueue: Array<() => void> = [];
const flushIdle = () => { for (const cb of idleQueue.splice(0)) cb(); };
const emptyDelta = { last_event_id: 7, nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null };
const row = { id: "cached-task", node_id: "n1", title: "From cache", status: "todo" } as const;
const relations = { edges: [], tasks: [row], pointers: [], suggestions: [], graph_positions: [] };
const edge = { id: "e1", source_node_id: "n1", target_node_id: "n2", edge_type: "link", status: "active" };

beforeEach(() => {
  resetAppState();
  apiMock.mockReset();
  vi.mocked(getLastFullRefresh).mockResolvedValue(Date.now()); // the daily refresh is not due
  vi.mocked(loadBootstrapRelations).mockReset().mockResolvedValue({ edges: [edge], pointers: [], tasks: [], suggestions: [], graph_positions: [] });
  vi.mocked(loadAttributePage).mockReset().mockResolvedValue({ rows: [{ node_id: "n1", key: "status", value: "open" }], next: null });
  idleQueue = [];
  (globalThis as Record<string, unknown>).requestIdleCallback = (cb: () => void) => { idleQueue.push(cb); return idleQueue.length; };
  apiMock.mockImplementation(async (path: string) => {
    const p = String(path);
    if (p.startsWith("/api/canvases")) return [];
    if (p.startsWith("/api/sync")) return structuredClone(emptyDelta);
    if (p.startsWith("/api/bootstrap")) return { ...structuredClone(cached), attrs_omitted: undefined };
    throw new Error("unexpected " + p);
  });
});

describe("warm boot, two phases", () => {
  it("paints the list without reading the rest, then merges it when idle", async () => {
    const { result } = renderHook(() => useAppData());
    await waitFor(() => expect(result.current.bootstrapped).toBe(true));
    await waitFor(() => expect(getAppState().membershipGated).toBe(false));
    expect(result.current.data.nodes.map((n) => n.title)).toEqual(["Cached", "Other"]);
    expect(loadBootstrapRelations).not.toHaveBeenCalled();
    expect(loadAttributePage).not.toHaveBeenCalled();
    expect(result.current.data.edges).toEqual([]);
    flushIdle();
    await waitFor(() => expect(getAppState().data.edges).toHaveLength(1));
    await waitFor(() => expect(getAppState().data.nodes[0]!.attrs).toEqual({ status: "open" }));
  });

  it("does not confirm an empty task list until the cached relations arrive, even if no rows change", async () => {
    vi.mocked(loadBootstrapRelations).mockResolvedValueOnce({ edges: [], tasks: [], pointers: [], suggestions: [], graph_positions: [] });
    renderHook(() => useAppData());
    const { result } = renderHook(() => [useTasksRead({ noteId: "n1" }).status, useWorkspaceTasksRead().status]);
    await waitFor(() => expect(getAppState()).toMatchObject({ bootstrapped: true, membershipGated: false }));
    expect(result.current).toEqual(["loading", "loading"]);
    flushIdle();
    await waitFor(() => expect(result.current).toEqual(["current", "current"]));
  });

  it("a local read that keeps failing leaves loading for an unreadable status, and a retry reads it again", async () => {
    vi.mocked(loadBootstrapRelations).mockReset().mockRejectedValue(new Error("idb gone"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    renderHook(() => useAppData());
    const { result } = renderHook(() => useWorkspaceTasksRead());
    await waitFor(() => expect(idleQueue.length).toBeGreaterThan(0));
    expect(result.current.status).toBe("loading");
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      flushIdle();
      await vi.advanceTimersByTimeAsync(5000); // the two waits between the three attempts
    } finally { vi.useRealTimers(); }
    expect(loadBootstrapRelations).toHaveBeenCalledTimes(3);
    expect(getAppState()).toMatchObject({ cachedRelationsPending: false, cachedRelationsUnreadable: true });
    expect(result.current.status).toBe("unreadable");

    vi.mocked(loadBootstrapRelations).mockResolvedValue(relations);
    act(() => retryLocalRest());
    expect(result.current.status).toBe("loading");
    await waitFor(() => expect(result.current).toMatchObject({ value: [row], status: "current" }));
    expect(getAppState().cachedRelationsUnreadable).toBe(false);
  });

  it("reads the attributes page by page, each page its own request", async () => {
    vi.mocked(loadAttributePage)
      .mockResolvedValueOnce({ rows: [{ node_id: "n1", key: "a", value: "1" }], next: 11 })
      .mockResolvedValueOnce({ rows: [{ node_id: "n2", key: "b", value: "2" }], next: null });
    renderHook(() => useAppData());
    await waitFor(() => expect(idleQueue.length).toBeGreaterThan(0));
    flushIdle();
    await waitFor(() => expect(getAppState().data.nodes[1]!.attrs).toEqual({ b: "2" }));
    expect(vi.mocked(loadAttributePage).mock.calls.map(([after]) => after)).toEqual([0, 11]);
    expect(getAppState().data.nodes[0]!.attrs).toEqual({ a: "1" });
  });

  it("offline warm boot gets the rest too", async () => {
    vi.mocked(loadBootstrapRelations).mockResolvedValueOnce({ ...relations, edges: [edge] });
    apiMock.mockImplementation(async () => { throw new TypeError("Failed to fetch"); });
    renderHook(() => useAppData());
    const { result } = renderHook(() => useWorkspaceTasksRead());
    await waitFor(() => expect(getAppState().online).toBe(false));
    await waitFor(() => expect(idleQueue.length).toBeGreaterThan(0));
    expect(result.current.status).toBe("loading");
    flushIdle();
    await waitFor(() => expect(result.current).toMatchObject({ value: [row], status: "current" }));
    expect(getAppState().data.edges).toHaveLength(1);
    await waitFor(() => expect(getAppState().data.nodes[0]!.attrs).toEqual({ status: "open" }));
  });

  it.each(["whole bootstrap", "revocation", "reset"])("ignores a late cached task after %s", async (replacement) => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(loadBootstrapRelations).mockImplementationOnce(async () => { await pending; return relations; });
    renderHook(() => useAppData());
    const { result } = renderHook(() => useWorkspaceTasksRead());
    await waitFor(() => expect(idleQueue.length).toBeGreaterThan(0));
    flushIdle();
    await waitFor(() => expect(loadBootstrapRelations).toHaveBeenCalled());
    expect(result.current.status).toBe("loading");
    await act(async () => {
      if (replacement === "whole bootstrap") await hydrateFullBootstrap();
      else if (replacement === "revocation") forgetWorkspace();
      else { await __resetSyncEngineForTests(); resetAppState(); }
    });
    expect(result.current.status).toBe(replacement === "whole bootstrap" ? "current" : "loading");
    await act(async () => { release(); await pending; });
    expect(getAppState().data.tasks).toEqual([]);
    expect(getAppState().cachedRelationsPending).toBe(false);
  });

  it("a whole server bootstrap that lands first is not overwritten by the older cached rest", async () => {
    const { result } = renderHook(() => useAppData());
    await waitFor(() => expect(result.current.bootstrapped).toBe(true));
    await waitFor(() => expect(getAppState().membershipGated).toBe(false));
    // The server says: no edges, status already changed.
    apiMock.mockImplementation(async (p: string) => String(p).startsWith("/api/bootstrap")
      ? { ...structuredClone(cached), nodes: cachedNodes.map((n) => ({ ...n, attrs: { status: "done" } })), edges: [] } : []);
    await hydrateFullBootstrap();
    flushIdle();
    await new Promise((r) => setTimeout(r, 20));
    expect(loadBootstrapRelations).not.toHaveBeenCalled();
    expect(getAppState().data.edges).toEqual([]);
    expect(getAppState().data.nodes[0]!.attrs).toEqual({ status: "done" });
  });

  it("a text edit made before the rest arrived is kept", async () => {
    const { result } = renderHook(() => useAppData());
    await waitFor(() => expect(result.current.bootstrapped).toBe(true));
    const { setData } = await import("../lib/appStore");
    setData((prev) => ({ ...prev, nodes: prev.nodes.map((n) => n.id === "n1" ? { ...n, title: "Retitled", attrs: { status: "mine" } } : n) }));
    flushIdle();
    await waitFor(() => expect(getAppState().data.edges).toHaveLength(1));
    expect(getAppState().data.nodes[0]).toMatchObject({ title: "Retitled", attrs: { status: "mine" } });
  });
});
