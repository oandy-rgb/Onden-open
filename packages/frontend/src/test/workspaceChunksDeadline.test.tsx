// @vitest-environment jsdom
// The workspace's heavy chunks are preloaded behind the boot screen; a download that never ends counts as a failure
// after the read deadline (readWithDeadline, 15 s) (they retry on use), so the boot screen does not wait on it forever.
import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("../components/KnowledgeWorkspace", () => new Promise(() => {}));
vi.mock("../components/BoardController", () => ({ default: () => null }));
vi.mock("../components/OverviewEditorHost", () => ({ default: () => null }));
vi.mock("../components/NodeInspector", () => ({ default: () => null }));

import { useWorkspaceChunks } from "../components/workspace/bootHooks";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";

await loadNoteFunctionModules();

describe("useWorkspaceChunks", () => {
  it("is ready once a chunk that never downloads has used up its deadline", async () => {
    vi.useFakeTimers();
    try {
      const { result } = renderHook(() => useWorkspaceChunks());
      await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
      expect(result.current).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(result.current).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});
