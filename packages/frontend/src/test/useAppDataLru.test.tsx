// ④ hydrated-body LRU: a slim session keeps in-memory full bodies within
// HYDRATED_BODY_BUDGET (their size, not their count); eviction returns rows to their slim shape (markdown ""
// with body_len kept → nodeNeedsBody stays true, re-open re-hydrates).
// Full-bootstrap sessions are NEVER evicted — emptying a full-mode row would
// read as the real body (the wipe hazard).
import { evenOrderKey } from "@onden/markdown/contract";
import { describe, it, expect, vi, beforeEach, onTestFinished } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

vi.mock("../lib/localDb", () => ({
  getWatermark: async () => ({ position: null, server: null }), raiseWatermark: async () => {}, rewindCursor: async () => {}, forgetCopyWatermark: async () => ({ alreadyOwed: false }),
  initLocalDb: vi.fn(async () => null),
  openLocalCopy: vi.fn(async () => {}), reopenStalledLocalCopy: vi.fn(async () => true),
  loadBootstrapList: vi.fn(async () => null),
  loadBootstrapRelations: vi.fn(async () => ({ edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] })),
  loadAttributePage: vi.fn(async () => ({ rows: [], next: null })),
  persistBootstrap: vi.fn(async (data) => data),
  persistRemoteNode: vi.fn(async (node) => node),
  getStoredBody: vi.fn(async () => null),
  applySync: vi.fn(async (delta) => delta),
  getLastEventId: vi.fn(async () => 0),
  getMembershipEpoch: vi.fn(async () => 0),
  setLastEventId: vi.fn(async () => {}),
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
  getPlaceReads: vi.fn(async () => []),
}));
vi.mock("../lib/fileSystemStorage", () => ({
  getStoragePref: () => "opfs",
  getStoredDirHandle: vi.fn(async () => null),
  requestDirPermission: vi.fn(async () => false),
  readDbFromDir: vi.fn(async () => null),
  writeDbToDir: vi.fn(async () => {}),
}));
vi.mock("../lib/data/syncStatus", async (orig) => ({ ...(await orig() as object), refreshPendingCount: vi.fn(), bumpPending: vi.fn() }));

const apiMock = vi.fn();
vi.mock("../lib/api", async (orig) => {
  const real = await orig() as Record<string, unknown>;
  return { ...real, api: (...a: unknown[]) => apiMock(...a) };
});

import { useAppData } from "../lib/useAppData";
import { dataSync } from "../lib/data";

const { HYDRATED_BODY_BUDGET } = dataSync;
/** Three of these are over the budget, two are not. */
const HUGE = "x".repeat(Math.floor(HYDRATED_BODY_BUDGET / 3) + 1);
/** More notes than the count the cache once kept, all of them far under the budget. */
const MANY = 400;
import { nodeNeedsBody } from "../lib/api";
import { setAppState, setData } from "../lib/appStore";
import { bodyVersionOf, rememberBodyVersion } from "../lib/data/bodyVersions";
import { useShownBodies } from "../hooks/useShownBodies";
import { useDayNote } from "../modules/daily/day/useDayNote";
import { useBoardWorkspace } from "../hooks/useBoardWorkspace";
import { useGraphViewState } from "../hooks/useGraphViewState";
import { resetDraftForNode, __resetDraftStateForTests } from "../lib/data/draftActions";
import { noteUnconfirmed, settleUnconfirmed } from "../lib/data/syncStatus";

const N = MANY;
const slimNode = (i: number) => ({
  id: `n${i}`, title: `Note ${i}`, slug: `n-${i}`, markdown: "",
  body_len: 50, node_type: "content", source_type: "manual",
  parent_id: null as string | null, hidden: false, order_key: evenOrderKey(i),
});
const slimBoot = {
  bodies: "none",
  workspace: { id: "ws", name: "T", slug: "default", home_node_id: null },
  nodes: Array.from({ length: N }, (_, i) => slimNode(i)),
  edges: [], tasks: [], suggestions: [], events: [], actor_role: "admin",
  tags: [],
};

beforeEach(() => { apiMock.mockReset(); });

function mockApi(opts: { fullBootstrapFails: boolean; body?: (id: string) => string; boot?: typeof slimBoot }) {
  const bodyOf = opts.body ?? ((id: string) => `hydrated ${id}`);
  apiMock.mockImplementation(async (path: string) => {
    const p = String(path);
    if (p.startsWith("/api/bootstrap?bodies=none")) return structuredClone(opts.boot ?? slimBoot);
    if (p.startsWith("/api/bootstrap")) {
      if (opts.fullBootstrapFails) throw new Error("full blocked for test");
      return { ...structuredClone(slimBoot), bodies: "full", nodes: slimBoot.nodes.map((n) => ({ ...n, markdown: `full body ${n.id}` })) };
    }
    if (p.startsWith("/api/canvases")) return [];
    if (p.startsWith("/api/sync")) return { last_event_id: 0, nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null };
    const m = p.match(/^\/api\/nodes\/(n\d+)$/);
    // A cache that evicts what a view shows re-reads for ever: stop answering, so the test fails and does not hang.
    if (m && serverReads().length > 1000) return new Promise(() => {});
    if (m) return { ...(opts.boot ?? slimBoot).nodes[Number(m[1]!.slice(1))]!, markdown: bodyOf(m[1]!) };
    throw new Error("unexpected " + p);
  });
}

async function slimSession(body?: (id: string) => string, boot?: typeof slimBoot) {
  mockApi({ fullBootstrapFails: true, ...(body ? { body } : {}), ...(boot ? { boot } : {}) });
  const { result } = renderHook(() => useAppData());
  await waitFor(() => expect(result.current.data.nodes.length).toBe(N));
  const row = (id: string) => result.current.data.nodes.find((n) => n.id === id)!;
  const open = async (...ids: string[]) => { await act(async () => { for (const id of ids) await result.current.hydrateNode(id); }); };
  return { row, open, result };
}
const serverReads = () => apiMock.mock.calls.map((c) => String(c[0])).filter((p) => /^\/api\/nodes\/n\d+$/.test(p));
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 100)); });
const dropped = (row: { markdown?: string; body_len?: number }) => row.markdown === "" && nodeNeedsBody(row);

describe("hydrated-body LRU (④): a budget by size", () => {
  it("a few very long notes are over the budget: the one used longest ago goes back to slim, and opening it reads it again", async () => {
    const { row, open } = await slimSession(() => HUGE);
    await open("n0", "n1", "n2");
    expect(dropped(row("n0"))).toBe(true);
    expect(row("n1").markdown).toBe(HUGE);
    expect(row("n2").markdown).toBe(HUGE); // the newest always stays
    await open("n0");
    expect(row("n0").markdown).toBe(HUGE);
    expect(dropped(row("n1"))).toBe(true); // now the oldest
  }, 30_000);

  it("many short notes are under the budget: none goes, however many", async () => {
    const { row, open } = await slimSession();
    const ids = Array.from({ length: MANY }, (_, i) => `n${i}`);
    await open(...ids);
    expect(ids.filter((id) => row(id).markdown !== `hydrated ${id}`)).toEqual([]);
  }, 30_000);

  it("the note open in the editor stays, over the budget or not", async () => {
    const { row, open } = await slimSession(() => HUGE);
    await open("n0");
    act(() => { resetDraftForNode(row("n0")); });
    await open("n1", "n2", "n3");
    expect(row("n0").markdown).toBe(HUGE);
    expect(dropped(row("n1"))).toBe(true);
    __resetDraftStateForTests();
  }, 30_000);

  it("a note with a write the server has not confirmed stays; once confirmed it can go", async () => {
    const { row, open } = await slimSession(() => HUGE);
    await open("n0");
    act(() => { noteUnconfirmed({ idemKey: "k", method: "PATCH", path: "/api/nodes/n0", body: JSON.stringify({ title: "t" }) }); });
    await open("n1", "n2", "n3");
    expect(row("n0").markdown).toBe(HUGE);
    expect(dropped(row("n1"))).toBe(true);
    act(() => { settleUnconfirmed("k"); });
    await open("n4");
    expect(dropped(row("n0"))).toBe(true);
  }, 30_000);

  it("a day note and its captures on screen, over the budget together: each is read once and all stay", async () => {
    const date = "2026-10-01";
    const boot = { ...slimBoot, nodes: slimBoot.nodes.map((n, i) => i === 0 ? { ...n, title: date } : i < 4 ? { ...n, parent_id: "n0" } : n) };
    const { row } = await slimSession(() => HUGE, boot);
    renderHook(() => useDayNote(date));
    await settle();
    await settle();
    expect(["n0", "n1", "n2", "n3"].filter((id) => row(id).markdown !== HUGE)).toEqual([]);
    expect(serverReads().length).toBeLessThanOrEqual(4);
  }, 30_000);

  it("the cards of an open board stay, however long together", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } })));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { row } = await slimSession(() => HUGE);
    const ids = ["n0", "n1", "n2", "n3"];
    act(() => { setAppState({ online: true, activeCanvas: { id: "board", title: "Board", created_at: "", updated_at: "", data: { nodes: ids.map((nodeId, i) => ({ nodeId, x: i * 10, y: 0 })) } } }); });
    renderHook(() => useBoardWorkspace({
      ui: { mode: "notes", notesView: "canvas", setNotesView: vi.fn() },
      focus: { selectedNode: null, openBoardId: null, selectInWorkspace: vi.fn(), settleCardRemoval: vi.fn(), createBoard: vi.fn() },
      menus: { canvasNavStack: [], setCanvasNavStack: vi.fn(), setCtxMenu: vi.fn() },
      createNodeRaw: vi.fn(), assignToGroup: vi.fn(), refresh: vi.fn(async () => {}),
      graphView: useGraphViewState(),
    } as unknown as Parameters<typeof useBoardWorkspace>[0]));
    await settle();
    await settle();
    expect(ids.filter((id) => row(id).markdown !== HUGE)).toEqual([]);
  }, 30_000);

  it("an evicted body is not kept alive by the versions remembered for it", async () => {
    const { row, open } = await slimSession(() => HUGE);
    await open("n0");
    rememberBodyVersion("n0", HUGE, "v:one");
    await open("n1", "n2");
    expect(dropped(row("n0"))).toBe(true);
    expect(bodyVersionOf("n0", HUGE)).toBeUndefined();
  }, 30_000);

  it("a row that still says body_len 0 (the note was empty when it came) is returned to slim with its real length", async () => {
    const { row, open } = await slimSession(() => HUGE);
    await open("n0");
    act(() => { setData((prev) => ({ ...prev, nodes: prev.nodes.map((n) => n.id === "n0" ? { ...n, body_len: 0 } : n) })); });
    await open("n1", "n2");
    expect(dropped(row("n0"))).toBe(true);
    expect(row("n0").body_len).toBe(HUGE.length);
  }, 30_000);

  it("a body a view shows stays until the view lets go, and counts as used then", async () => {
    const { row, open } = await slimSession(() => HUGE);
    await open("n0", "n1");
    const view = renderHook(() => useShownBodies(["n0"]));
    await open("n2", "n3");
    expect(row("n0").markdown).toBe(HUGE);
    expect(dropped(row("n1"))).toBe(true);
    view.unmount();
    // n0 was on screen after n2 and n3 were read: it is not the one to go.
    await open("n4");
    expect(row("n0").markdown).toBe(HUGE);
    expect(dropped(row("n2"))).toBe(true);
  }, 30_000);

  it("full-bootstrap session: hydration never evicts (wipe hazard guard)", async () => {
    mockApi({ fullBootstrapFails: false, body: () => HUGE });
    const { result } = renderHook(() => useAppData());
    // `bodies` is "full" before anything loaded too (no workspace): wait for the notes themselves.
    await waitFor(() => { expect(result.current.data.nodes.length).toBe(N); expect(result.current.data.bodies).toBe("full"); });

    await act(async () => {
      for (let i = 0; i < 4; i++) await result.current.hydrateNode(`n${i}`);
    });
    const emptied = result.current.data.nodes.filter((n) => n.markdown === "");
    expect(emptied).toEqual([]); // every body intact
  }, 30_000);
});
