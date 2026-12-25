import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { setRight } from "../lib/splitViewStore";
import BuilderWorkspace from "../components/BuilderWorkspace";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState, setAppState } from "../lib/appStore";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";

await loadNoteFunctionModules();

// History rows read the session; the real store keeps a 1 s unmount timer that can outlive the test environment.
vi.mock("../lib/accountSession", () => ({ useAccountSession: () => null }));

// 任務 is a full page: the workspace shows neither the note sidebar nor the
// info panel beside it (hooks/shellNavigation pageLayout).
vi.mock("../modules/tasks/TasksMode", () => ({ default: () => <section className="tasks-mode">tasks page</section> }));

const bootWorkspace = { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "w" }, nodes: [] };
vi.mock("../modules/graph/LocalGraphLens", () => ({
  default: ({ selectedNodeId }: { selectedNodeId: string | null }) => <div data-graph={selectedNodeId ?? "none"} />,
}));

// The workspace's own lazy screens, loaded here: their cold load does not spend the first test's time limit.
beforeAll(() => Promise.all([import("../components/KnowledgeWorkspace"), import("../components/BoardController"), import("../components/OverviewEditorHost"), import("../components/NodeInspector")]));

beforeEach(() => {
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    return this.classList.contains("split-root") ? new DOMRect(0, 0, 1280, 800) : measure.call(this);
  });
  localStorage.clear();
  window.history.replaceState(null, "", "/?view=tasks");
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes("/api/bootstrap")) {
      return new Response(JSON.stringify(bootWorkspace), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
  resetAppState({ data: bootWorkspace, online: true });
});
afterEach(() => { vi.restoreAllMocks(); resetAppState(); window.history.replaceState(null, "", "/"); });

describe("function pages", () => {
  it("keeps graph selections separate through swap, address and close", { timeout: 15000 }, async () => {
    const nodes = ["a", "b"].map(id => ({ id, title: id, slug: id, markdown: "", node_type: "content", parent_id: null }) as ContentNode);
    window.history.replaceState(null, "", "/?view=graph");
    const { container, findByLabelText } = render(<BuilderWorkspace />);
    const graphs = () => Array.from(container.querySelectorAll("[data-graph]"), el => el.getAttribute("data-graph"));
    await waitFor(() => expect(graphs()).toHaveLength(1), { timeout: 5000 });
    act(() => setAppState({ selectedId: "a", data: { ...bootWorkspace, nodes } }));
    await waitFor(() => expect(graphs()).toEqual(["a"]), { timeout: 5000 });
    act(() => setRight({ kind: "page", mode: "graph" }));
    await waitFor(() => expect(graphs()).toEqual(["a", "none"]));
    act(() => setRight({ kind: "page", mode: "graph", nodeId: "b" }));
    expect(graphs()).toEqual(["a", "b"]);
    fireEvent.click(await findByLabelText("Swap sides"));
    const url = new URLSearchParams(location.search);
    expect(url.get("node")).toBe("b");
    expect(new URLSearchParams(url.get("right")!).get("node")).toBe("a");
    // ✕ closes the page in use: still the first one (a), which the swap put on the right.
    fireEvent.click(await findByLabelText("Close Graph"));
    await waitFor(() => expect(graphs()).toEqual(["b"]));
  });

  it("keeps the current page mounted and offers the same draggable name on either side only while split", async () => {
    const { container, findByText } = render(<BuilderWorkspace />);
    const original = await findByText("tasks page", {}, { timeout: 5000 });
    const names = () => [...container.querySelectorAll(".center-lens-bar .split-pane-name[draggable=true]")];
    expect(names()).toHaveLength(0);
    act(() => setRight({ kind: "page", mode: "tasks" }));
    await waitFor(() => expect(container.querySelectorAll(".tasks-mode")).toHaveLength(2), { timeout: 3000 });
    expect(names()).toHaveLength(2);
    expect(names().map(el => el.closest("[data-pane-id]")?.getAttribute("data-pane-id"))).toEqual(["A", "B"]);
    expect(names()[0]?.textContent).toBe(names()[1]?.textContent);
    expect(original.isConnected).toBe(true);
    act(() => setRight(null));
    expect(names()).toHaveLength(0);
    expect(original.isConnected).toBe(true);
  });

  it("shows no note sidebar and no info panel", async () => {
    const { container } = render(<BuilderWorkspace />);
    // The whole workspace mounts here: under a full parallel run that takes longer than waitFor's 1 s default.
    await waitFor(() => expect(container.querySelector(".workspace-grid")?.classList.contains("full-page")).toBe(true), { timeout: 5000 });
    expect(container.querySelector(".obsidian-sidebar")).toBeNull();
    expect(container.querySelector(".workspace-grid > .overview-activity, .workspace-grid > .node-inspector")).toBeNull();
  });
});
