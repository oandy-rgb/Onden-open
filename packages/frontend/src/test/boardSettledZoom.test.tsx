// The whiteboard reads its own settled zoom: the corner percentage, the far look of the lines and the section
// headings' screen size all follow the camera once it stops. The workspace draws the zoom Provider itself, so it
// must read its own store, not the context (which, above the Provider, is the default store stuck at 1).
import { useEffect, type ComponentProps, type ReactNode } from "react";
import type { Node, ReactFlowProps } from "@xyflow/react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const flow = vi.hoisted(() => {
  const state = { props: {} as ReactFlowProps, instance: {} as never };
  state.instance = { fitView: () => {}, zoomIn: () => {}, zoomOut: () => {}, getZoom: () => 1, getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setViewport: () => {}, setCenter: () => {}, getNode: () => undefined } as never;
  return state;
});
vi.mock("@xyflow/react", async (original) => ({
  ...await original<typeof import("@xyflow/react")>(),
  ReactFlow: function MockFlow(props: ReactFlowProps & { children?: ReactNode }) {
    flow.props = props;
    useEffect(() => { props.onInit?.(flow.instance); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, like React Flow
    return <div data-testid="flow">{props.children}</div>;
  },
  Background: () => null,
  MiniMap: () => null,
}));
vi.mock("../components/CardNode", () => ({ CardNode: () => null }));
vi.mock("../components/SectionNode", () => ({ SectionNode: () => null }));
vi.mock("../components/CanvasInkLayer", () => ({ default: () => null }));
import KnowledgeWorkspace from "../components/KnowledgeWorkspace";
import { resetAppState } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";

const board = { id: "board", title: "Board", created_at: "", updated_at: "", data: { nodes: [] } };
const section: Node = { id: "s1", type: "section", position: { x: 0, y: 0 }, style: { width: 600, height: 400 }, data: {} };

function mount() {
  const unused = vi.fn();
  const props = {
    board: {
      displayGraphNodes: [section], displayGraphEdges: [], canvasSearch: "", graphLocalMode: false, showTagEdges: false, parentMode: false,
      setGraphLocalMode: unused, setCanvasSearch: unused, setParentMode: unused, inkEnabled: true,
      display: { settings: {}, set: unused },
    },
    actions: new Proxy({}, { get: () => unused }),
    mobileView: "graph", createOpen: false, draftTitle: "", setCreateOpen: unused, setDraftTitle: unused, onCreateNode: unused, onClickWikilink: unused,
  } as unknown as ComponentProps<typeof KnowledgeWorkspace>;
  return render(<KnowledgeWorkspace {...props} onScreen />);
}
const headingScale = () => (flow.props.nodes?.find(n => n.id === "s1")?.data as { heading?: { scale: number } } | undefined)?.heading?.scale;

beforeEach(() => { setLocalePref("en"); localStorage.clear(); resetAppState({ activeCanvas: board }); vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("the board's settled zoom", () => {
  it("drives the corner percentage, the far look and the section heading size once the camera stops", () => {
    const view = mount();
    const wrap = () => view.container.querySelector(".kw-canvas-wrap");
    expect(screen.getByTitle("Zoom")).toHaveTextContent("100%");
    expect(wrap()).not.toHaveClass("kw-canvas-wrap--far");
    expect(headingScale()).toBe(1);

    act(() => { flow.props.onMoveStart?.(null as never, { x: 0, y: 0, zoom: 0.2 }); });
    act(() => { flow.props.onMoveEnd?.(null as never, { x: 0, y: 0, zoom: 0.2 }); });
    act(() => { vi.advanceTimersByTime(100); });

    expect(screen.getByTitle("Zoom")).toHaveTextContent("20%");
    expect(wrap()).toHaveClass("kw-canvas-wrap--far");
    expect(headingScale()).toBeCloseTo(5);
  });
});
