// @vitest-environment jsdom
// The workspace preloads heavy chunks for later use and offline warm-up; a
// download that never ends counts as a failure after the read deadline. The
// workspace itself has pane Suspense boundaries and does not wait for them.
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
      const { result } = renderHook(() => useWorkspaceChunks(true));
      await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
      expect(result.current.ready).toBe(false);
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
      expect(result.current.ready).toBe(true);
    } finally { vi.useRealTimers(); }
  });
});
