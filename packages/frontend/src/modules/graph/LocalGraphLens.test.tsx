// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
type GraphProps = { nodes: ContentNode[]; focus?: { centerId: string; roles: Record<string, string> }; arrows?: boolean; selectedNodeId: string | null; onNodeClick: (id: string) => void };
const graph = vi.hoisted(() => ({ props: {} as GraphProps, mounts: 0 }));
/** Both graphs stand in as this one: what each was handed, and how many times one was started. */
const standIn = vi.hoisted(() => (use: typeof import("react").useState) => function Graph(props: GraphProps) {
  graph.props = props;
  use(() => ++graph.mounts);
  return <div data-testid="graph" />;
});
vi.mock("./AllCardsGraph", async () => ({ default: standIn((await import("react")).useState) }));
vi.mock("./WorkspaceGraph", async () => ({ default: standIn((await import("react")).useState) }));
import LocalGraphLens from "./LocalGraphLens";
import { PanePageContext } from "../../lib/moduleAddress";
import { useSplitView } from "../../hooks/useSplitView";
import { applyUrlRight } from "../../lib/splitViewStore";
import { readRightFromUrl, setGraphFocus, useGraphFocus, locationToSearch, recenterGraph, useUrlSync } from "../../hooks/useUrlLocation";
import type { ContentNode, NodeEdge } from "../../lib/api";

const mk = (id: string, extra: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title: id.toUpperCase(), slug: id, markdown: "", node_type: "content", source_type: "manual", ...extra }) as ContentNode;
const nodes = [mk("me", { parent_id: "up" }), mk("up"), mk("to"), mk("from"), mk("kid", { parent_id: "me" }), mk("far")];
const edges: NodeEdge[] = [
  { id: "1", source_node_id: "me", target_node_id: "to", edge_type: "knowledge_link", status: "active", origin: "manual" },
  { id: "2", source_node_id: "from", target_node_id: "me", edge_type: "knowledge_link", status: "active", origin: "manual" },
];
const lens = (onSelectNode = vi.fn()) =>
  render(<LocalGraphLens selectedNodeId={null} nodes={nodes} edges={edges} tags={[]} onSelectNode={onSelectNode} />);

beforeEach(() => { window.history.replaceState(null, "", "/?view=graph"); setGraphFocus(null); });
afterEach(cleanup);

// The centre as a component would read it now.
const focusNow = () => { const h = renderHook(() => useGraphFocus()); h.unmount(); return h.result.current; };

describe("the graph page", () => {
  it("centres and follows neighbours independently in a second pane", () => {
    setGraphFocus("far");
    const change = vi.fn();
    render(<PanePageContext.Provider value={{ page: { kind: "page", mode: "graph", focusId: "me" }, change }}>
      <LocalGraphLens selectedNodeId={null} nodes={nodes} edges={edges} tags={[]} onSelectNode={vi.fn()} />
    </PanePageContext.Provider>);
    expect(graph.props.focus?.centerId).toBe("me");
    act(() => graph.props.onNodeClick("kid"));
    expect(change).toHaveBeenCalledWith({ kind: "page", mode: "graph", focusId: "kid" });
    expect(focusNow()).toBe("far");
  });
  it("without focus draws the whole workspace, as before", () => {
    lens();
    expect(graph.props.nodes).toHaveLength(nodes.length);
    expect(graph.props.focus).toBeUndefined();
    expect(graph.props.arrows).toBeUndefined();
    expect(screen.queryByRole("button", { name: "Back to note" })).toBeNull();
  });

  it("starts a new graph when the whole workspace turns into one note's relations, and back", () => {
    lens();
    const whole = graph.mounts;
    act(() => setGraphFocus("me"));
    expect(graph.mounts).toBe(whole + 1);
    act(() => setGraphFocus("to"));
    expect(graph.mounts).toBe(whole + 1);
    act(() => setGraphFocus(null));
    expect(graph.mounts).toBe(whole + 2);
  });

  describe("with focus", () => {
    beforeEach(() => { setGraphFocus("me"); });

    it("draws that note's neighbourhood with arrows, centred and with roles", () => {
      lens();
      expect(graph.props.nodes.map((n: ContentNode) => n.id).sort()).toEqual(["from", "kid", "me", "to", "up"]);
      expect(graph.props.arrows).toBe(true);
      expect(graph.props.selectedNodeId).toBe("me");
      expect(graph.props.focus).toEqual({ centerId: "me", roles: { up: "parent", to: "out", from: "in", kid: "child" } });
      expect(screen.getByRole("heading", { name: "Relations · ME" })).toBeInTheDocument();
    });

    it("includes the centre note's tags, placed in their own role", () => {
      setGraphFocus("me");
      const tagged = [...nodes.map((n) => n.id === "me" ? { ...n, class_tag_ids: ["t1"] } : n), mk("t1", { node_type: "class_tag" })];
      render(<LocalGraphLens selectedNodeId={null} nodes={tagged} edges={edges} tags={[{ id: "t1", name: "windows", color: null, schema_id: null } as never]} onSelectNode={vi.fn()} />);
      expect(graph.props.nodes.map((n: ContentNode) => n.id)).toContain("t1");
      expect(graph.props.focus?.roles.t1).toBe("tag");
    });

    it("goes back to the note, or opens it, from the header", () => {
      const onSelectNode = vi.fn();
      lens(onSelectNode);
      fireEvent.click(screen.getByRole("button", { name: "Back to note" }));
      fireEvent.click(screen.getByRole("button", { name: "Open this one" }));
      expect(onSelectNode.mock.calls).toEqual([["me"], ["me"]]);
    });

    it("re-centres on a clicked node with a new history entry, and Back returns", () => {
      // useUrlSync owns the one popstate listener.
      const noop = () => {};
      renderHook(() => useUrlSync("graph", null, "editor", noop, noop, noop));
      lens();
      const before = window.history.length;
      act(() => graph.props.onNodeClick("to"));
      expect(focusNow()).toBe("to");
      expect(window.location.search).toBe("?view=graph&focus=to");
      expect(window.history.length).toBe(before + 1);
      expect(graph.props.focus!.centerId).toBe("to");
      act(() => { window.history.replaceState(null, "", "/?view=graph&focus=me"); window.dispatchEvent(new PopStateEvent("popstate")); });
      expect(graph.props.focus!.centerId).toBe("me");
    });

    it("falls back to the whole workspace when the note is gone", () => {
      setGraphFocus("deleted");
      lens();
      expect(graph.props.focus).toBeUndefined();
      expect(graph.props.nodes).toHaveLength(nodes.length);
    });
  });
});

describe("the focus in the URL", () => {
  it("is written for the graph view only", () => {
    expect(locationToSearch({ view: "graph", nodeId: null, lens: "editor" }, "me")).toBe("?view=graph&focus=me");
    expect(locationToSearch({ view: "graph", nodeId: null, lens: "editor" })).toBe("?view=graph");
    expect(locationToSearch({ view: "notes", nodeId: "me", lens: "editor" }, "me")).toBe("?view=notes&node=me&lens=editor");
  });
  it("recenterGraph keeps the view and swaps the focus", () => {
    const noop = () => {};
    renderHook(() => useUrlSync("graph", null, "editor", noop, noop, noop));
    act(() => recenterGraph("x"));
    expect(window.location.search).toBe("?view=graph&focus=x");
  });
});

describe("useUrlSync with a focus", () => {
  it("keeps the swapped note in the outer URL when the graph moves and retraces its centres", async () => {
    setGraphFocus("me");
    const noop = () => {};
    const { result, unmount } = renderHook(() => {
      const panes = useSplitView({ mode: "graph", selectedId: null, notesView: "editor", viewTab: null,
        openNote: noop, selectTab: noop, setMode: noop, openModuleScreen: noop });
      useUrlSync("graph", null, "editor", noop, noop, noop, null, noop, undefined,
        panes.split.right, false, panes.paneStep, panes.swapped);
      return panes;
    });
    const traverse = async (go: () => void) => act(async () => {
      const popped = new Promise<void>(resolve => window.addEventListener("popstate", () => resolve(), { once: true }));
      go();
      await popped;
    });
    const check = (note: string, focus: string) => {
      const outer = new URLSearchParams(window.location.search);
      expect(outer.get("view")).toBe("notes");
      expect(outer.get("node")).toBe(note);
      expect(outer.has("focus")).toBe(false);
      expect(readRightFromUrl()).toEqual({ kind: "page", mode: "graph", focusId: focus });
      expect(result.current.split.right).toMatchObject({ kind: "note", id: note });
      expect(focusNow()).toBe(focus);
    };
    try {
      act(() => { result.current.openRight({ kind: "note", id: "up", tab: "content" }); });
      act(() => result.current.swap());
      check("up", "me");
      lens();
      const depth = window.history.state.ondenDepth;
      act(() => graph.props.onNodeClick("to"));
      check("up", "to");
      expect(window.history.state.ondenDepth).toBe(depth + 1);
      // The latest browser entry belongs to the other host. Returning in
      // the graph must keep the new note, even though the old URL names "up".
      act(() => { result.current.openRight({ kind: "note", id: "kid", tab: "content" }); });
      await traverse(() => window.history.back());
      check("kid", "me");
      await traverse(result.current.history.goForward);
      check("kid", "to");
    } finally {
      unmount();
      applyUrlRight(null, true);
    }
  });
  it("pushes ?view=graph&focus= when the view becomes the graph, and drops it on leaving", async () => {
    window.history.replaceState(null, "", "/?view=notes&node=me&lens=editor");
    const noop = () => {};
    setGraphFocus("me");
    const { rerender } = renderHook(({ view }) => useUrlSync(view, "me", "editor", noop, noop, noop), { initialProps: { view: "notes" as const as "notes" | "graph" } });
    // Focus belongs to the graph view: the notes URL carries none.
    expect(window.location.search).toBe("?view=notes&node=me&lens=editor");
    act(() => setGraphFocus("me"));
    rerender({ view: "graph" });
    expect(window.location.search).toBe("?view=graph&node=me&focus=me");
    rerender({ view: "notes" });
    expect(focusNow()).toBeNull();
    expect(window.location.search).toBe("?view=notes&node=me&lens=editor");
  });
});
