// @vitest-environment jsdom
// The real boot (useAppData → syncEngine runBoot) behind the real loading screen (BootScreen → BootWatchdog), with the
// real request path (lib/api apiFetch: build and protocol headers). Only `fetch` and the local database are faked.
// - A bootstrap that never answers: the card at 12 s, the offline start at the read deadline (15 s), and a slim read
//   that ran out of time is not retried as the larger full one.
// - Slim refused without a cached copy: the full bootstrap the boot then waits on has the same deadline.
// - A server on a newer build (X-Onden-Build on a boot response): the page reloads once by itself.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, act, cleanup } from "@testing-library/react";

vi.mock("../lib/localDb", () => ({
  getWatermark: async () => ({ position: null, server: null }), raiseWatermark: async () => {}, rewindCursor: async () => {}, forgetCopyWatermark: async () => ({ alreadyOwed: false }),
  initLocalDb: vi.fn(async () => null),
  openLocalCopy: vi.fn(async () => {}), reopenStalledLocalCopy: vi.fn(async () => true),
  loadBootstrapList: vi.fn(async () => null),
  loadBootstrapRelations: vi.fn(async () => ({ edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] })),
  loadAttributePage: vi.fn(async () => ({ rows: [], next: null })),
  persistBootstrap: vi.fn(async (data) => data),
  persistRemoteNode: vi.fn(async (node) => node),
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
}));
vi.mock("../lib/fileSystemStorage", () => ({
  getStoragePref: () => "opfs",
  getStoredDirHandle: vi.fn(async () => null),
  requestDirPermission: vi.fn(async () => false),
  readDbFromDir: vi.fn(async () => null),
  writeDbToDir: vi.fn(async () => {}),
}));
vi.mock("../lib/data/syncStatus", () => ({ refreshPendingCount: vi.fn(), bumpPending: vi.fn() }));
vi.mock("../lib/lazyWithReload", async (orig) => ({ ...(await orig<typeof import("../lib/lazyWithReload")>()), BUILD_ID: "build-a" }));

import { useAppData } from "../lib/useAppData";
import { resetAppState, setData } from "../lib/appStore";
import { setNewVersionAvailable } from "../lib/newVersion";
import { bindAccountStorage } from "../lib/accountStorage";
import { resetProtocolGate } from "../lib/protocolGate";
import { setServerBuildListener, setClientTooOldListener } from "../lib/api";
import { chunkReloadPage, resetChunkReloadForTests } from "../lib/lazyWithReload";
import { __resetSyncEngineForTests } from "../lib/data/syncEngine";
import BootScreen from "../components/BootScreen";

/** What the workspace shows while it boots (BuilderWorkspace: BootScreen until bootstrapped). */
function Boot() {
  const { firstRead, online } = useAppData();
  return firstRead === "current" ? <p>{online ? "workspace online" : "workspace offline"}</p> : <BootScreen failed={firstRead === "failed"} />;
}

type Answer = (path: string) => Promise<Response>;
const asked: string[] = [];
function serve(answer: Answer) {
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname + new URL(String(input), "http://localhost").search;
    asked.push(path);
    return answer(path);
  }));
}
const never = () => new Promise<Response>(() => {});
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const fullBootstrapAsks = () => asked.filter((p) => p.startsWith("/api/bootstrap") && !p.includes("bodies=none"));

beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  sessionStorage.clear();
  resetAppState();
  setNewVersionAvailable(false);
  resetProtocolGate();
  resetChunkReloadForTests();
  bindAccountStorage("u", "");
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(16_000); // a boot still waiting ends at its deadline
  await __resetSyncEngineForTests();
  setServerBuildListener(null);
  setClientTooOldListener(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a bootstrap that never answers", () => {
  it("shows the reload card at 12 s, then starts offline at the read deadline without asking for the full bootstrap", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    serve((path) => path.startsWith("/api/bootstrap") ? never() : Promise.resolve(new Response("{}", { status: 503 })));
    render(<Boot />);
    await advance(11_000);
    expect(screen.queryByText("This is taking longer than expected")).toBeNull();
    await advance(1_500);
    expect(screen.getByText("This is taking longer than expected")).toBeTruthy();
    await act(async () => { screen.getByRole("button", { name: "Reload page" }).click(); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    await advance(3_000);
    expect(screen.getByText("Couldn't load your notes")).toBeTruthy();
    expect(screen.queryByText(/^workspace/)).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(asked.some((p) => p.includes("bodies=none"))).toBe(true);
    expect(fullBootstrapAsks()).toEqual([]);
  });
});

describe("a slim bootstrap refused without a cached copy", () => {
  it("waits on the full bootstrap only up to the same read deadline, then starts offline", async () => {
    serve((path) => {
      if (path.includes("bodies=none")) return Promise.reject(new TypeError("Failed to fetch"));
      if (path.startsWith("/api/bootstrap")) return never();
      return Promise.resolve(new Response("{}", { status: 503 }));
    });
    render(<Boot />);
    await advance(1_000);
    expect(fullBootstrapAsks().length).toBe(1);
    await advance(13_000);
    expect(screen.queryByText(/^workspace/)).toBeNull();
    await advance(2_000);
    expect(screen.getByText("Couldn't load your notes")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
    // Even an empty copy is a valid first read, independently of the connection.
    act(() => setData((prev) => ({ ...prev, workspace: { ...prev.workspace, id: "workspace" } })));
    expect(screen.getByText("workspace offline")).toBeTruthy();
  });
});

describe("a server on a newer build, heard on a boot response (X-Onden-Build)", () => {
  it("reloads the page once by itself; after that reload, only the button", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    serve(() => never());
    // The answer's headers arrive (with the server's build); its body is still downloading.
    const newerBuild = () => serve((path) => path.startsWith("/api/bootstrap")
      ? Promise.resolve(new Response(new ReadableStream({ start() {} }), { headers: { "X-Onden-Build": "build-b" } }))
      : never());
    newerBuild();
    render(<Boot />);
    await advance(100);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("A new version is out. Reloading…")).toBeTruthy();

    // The page after that reload, still on the old build: no second automatic reload, the button instead.
    await advance(16_000); // (the first boot ends at its deadline)
    cleanup();
    await __resetSyncEngineForTests();
    resetChunkReloadForTests();
    resetAppState();
    newerBuild();
    render(<Boot />);
    await advance(100);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("A new version is out")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeTruthy();
  });
});
