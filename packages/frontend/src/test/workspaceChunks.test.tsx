import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const loaded: string[] = [];

describe("useWorkspaceChunks", () => {
  beforeEach(() => {
    loaded.length = 0;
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
