// @vitest-environment jsdom
// Offline, a device can lack the file of the board's hooks (BoardController, mounted beside every note): the note stays.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import BuilderWorkspace from "../components/BuilderWorkspace";
import { noWorkspaceData } from "../lib/api";
import { getAppState, resetAppState, setAppState } from "../lib/appStore";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";

vi.mock("../lib/accountSession", () => ({ useAccountSession: () => null }));
vi.mock("../components/BoardController", () => ({
  default: () => { throw new TypeError("Failed to fetch dynamically imported module: /_astro/BoardController.js"); },
}));

await loadNoteFunctionModules();

const note = { id: "a", title: "期中複習", slug: "a", markdown: "第一章", source_type: "manual", node_type: "content", hidden: false };

const bootWorkspace = { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "w" }, nodes: [note] };

beforeEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/?view=notes&node=a&lens=editor");
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/bootstrap")) {
      return new Response(JSON.stringify(bootWorkspace), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
  resetAppState({ data: bootWorkspace as never, online: true, selectedId: "a" });
});
afterEach(() => { vi.restoreAllMocks(); resetAppState(); window.history.replaceState(null, "", "/"); });

describe("the board's code did not load", () => {
  it("keeps the workspace and the note on screen", async () => {
    const { container } = render(<BuilderWorkspace />);
    await waitFor(() => expect(container.querySelector(".workspace-grid")).not.toBeNull(), { timeout: 5000 });
    // The offline boot above replaced the workspace data; the note arrives now.
    act(() => setAppState({ data: { ...getAppState().data, nodes: [note] } as never, selectedId: "a" }));
    await waitFor(() => expect(container.textContent).toContain("第一章"), { timeout: 5000 });
  }, 12_000);
});
