// @vitest-environment jsdom
// The selected note does not wait for the workspace's other panes to download.
// BuilderWorkspace preloads the board and inspector code (useWorkspaceChunks);
// each pane has its own Suspense boundary, so while those downloads hang the
// workspace is already up and the note is open — not the boot screen until the
// read deadline (15 s) gives up on them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import BuilderWorkspace from "../components/BuilderWorkspace";
import { noWorkspaceData } from "../lib/api";
import { getAppState, resetAppState, setAppState } from "../lib/appStore";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";

vi.mock("../lib/accountSession", () => ({ useAccountSession: () => null }));
// Pane chunks that never finish downloading.
vi.mock("../components/BoardController", () => new Promise(() => {}));
vi.mock("../components/NodeInspector", () => new Promise(() => {}));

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

describe("selected note while pane chunks still download", () => {
  it("shows the workspace with the note, not the boot screen", async () => {
    const { container } = render(<BuilderWorkspace />);
    await waitFor(() => expect(container.querySelector(".workspace-grid")).not.toBeNull(), { timeout: 5000 });
    expect(container.querySelector(".app-shell > .app-boot-screen")).toBeNull();
    // The offline boot above replaced the workspace data; the note arrives now, the pane chunks still hang.
    act(() => setAppState({ data: { ...getAppState().data, nodes: [note] } as never, selectedId: "a" }));
    await waitFor(() => expect(container.textContent).toContain("第一章"), { timeout: 5000 });
  }, 12_000);
});
