import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const loaded: string[] = [];
const remember = vi.fn();
let newerPageWaits = true;
vi.mock("../lib/rememberLoadedFiles", () => ({
  rememberLoadedFiles: async (...args: unknown[]) => { remember(...args); },
  newerShellWaiting: async () => newerPageWaits,
}));
const startWorker = vi.fn(async () => { loaded.push("dbWorker"); });
vi.mock("../lib/data", () => ({ localCopy: { loadWorker: () => startWorker() } }));

describe("useWorkspaceChunks", () => {
  beforeEach(() => {
    loaded.length = 0;
    remember.mockReset();
    vi.resetModules();
    // doMock, not mock: each test starts with the modules not yet evaluated, so what loads is what this test caused.
    for (const [path, name] of [["OverviewEditorHost", "editor"], ["NodeInspector", "inspector"], ["KnowledgeWorkspace", "board"], ["BoardController", "boardController"]] as const) {
      vi.doMock(`../components/${path}`, () => { loaded.push(name); return { default: () => null }; });
    }
  });
  afterEach(() => { vi.useRealTimers(); });

  it("opens on the note editor without the board's code, which follows once the page is idle", async () => {
    const { useWorkspaceChunks } = await import("../components/workspace/bootHooks");
    const { result } = renderHook(() => useWorkspaceChunks(false));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(loaded).toEqual(expect.arrayContaining(["editor", "inspector"]));
    expect(loaded).not.toContain("board");
    expect(result.current.settled).toBe(false);
    await waitFor(() => expect(result.current.settled).toBe(true), { timeout: 8_000 });
    expect(loaded).toEqual(expect.arrayContaining(["board", "boardController"]));
    // Every screen's code is here: the service worker may make this build its offline shell (public/sw.js).
    expect(remember).toHaveBeenCalledWith({ ran: true });
  }, 15_000);

  // The new build writes the local copy in its own protocol, which the older offline shell refuses to open: the
  // worker must hear that this build runs before the workspace (and so the copy) starts, board or no board.
  it("before the workspace mounts, a build with a newer page waiting reports itself without the board's code", async () => {
    vi.doMock("../components/BoardController", () => new Promise(() => {}));
    vi.doMock("../components/KnowledgeWorkspace", () => new Promise(() => {}));
    newerPageWaits = true;
    const { confirmBuildRuns } = await import("../components/workspace/bootHooks");
    await confirmBuildRuns();
    expect(loaded).toEqual(expect.arrayContaining(["editor", "inspector", "dbWorker"]));
    expect(remember).toHaveBeenCalledWith({ ran: true });
  });

  it("with no newer page waiting, mounting the workspace waits for nothing", async () => {
    newerPageWaits = false;
    const { confirmBuildRuns } = await import("../components/workspace/bootHooks");
    await confirmBuildRuns();
    expect(loaded).toEqual([]);
    expect(remember).not.toHaveBeenCalled();
    newerPageWaits = true;
  });

  it("a screen whose code did not load leaves the offline shell as it was", async () => {
    vi.doMock("../components/BoardController", () => { throw new Error("offline"); });
    const { useWorkspaceChunks } = await import("../components/workspace/bootHooks");
    const { result } = renderHook(() => useWorkspaceChunks(false));
    await waitFor(() => expect(result.current.settled).toBe(true), { timeout: 8_000 });
    expect(remember).not.toHaveBeenCalled();
  }, 15_000);

  it("a page that opens on the board waits for the board and loads the editor after", async () => {
    const { useWorkspaceChunks } = await import("../components/workspace/bootHooks");
    const { result } = renderHook(() => useWorkspaceChunks(true));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(loaded).toEqual(expect.arrayContaining(["board", "boardController"]));
    expect(loaded).not.toContain("editor");
    await act(async () => {});
  });
});
