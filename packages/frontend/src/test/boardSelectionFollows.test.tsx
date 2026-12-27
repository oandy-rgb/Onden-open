// The selected card's bar acts on the card that is highlighted: a card picked up
// without a click (dragged, boxed, pasted, keyed) takes over from the card opened before it.

// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import type { ComponentProps } from "react";
import type { Node, ReactFlowProps } from "@xyflow/react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const flow = vi.hoisted(() => ({ props: {} as ReactFlowProps }));
const clipboard = vi.hoisted(() => ({ beginPaste: () => (_ids: string[]) => {}, onPasted: (ids: string[]) => clipboard.beginPaste()(ids) }));
vi.mock("../hooks/useBoardClipboard", () => ({
  useBoardClipboard: (options: { beginPaste: () => (ids: string[]) => void }) => { clipboard.beginPaste = options.beginPaste; return { placeClip: () => false }; },
}));
vi.mock("@xyflow/react", async importOriginal => ({
  ...await importOriginal<typeof import("@xyflow/react")>(),
  ReactFlow: function MockFlow(props: ReactFlowProps) {
    flow.props = props;
    return <div className="react-flow__node" tabIndex={0} data-testid="node" />;
  },
}));
vi.mock("../components/CardNode", () => ({ CardNode: () => null }));
import KnowledgeWorkspace from "../components/KnowledgeWorkspace";
import { resetAppState, setAppState } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";

const board = { id: "board", title: "Board", created_at: "", updated_at: "", data: { nodes: [
  { nodeId: "a", x: 0, y: 0 }, { nodeId: "b", x: 400, y: 0 },
] } };
const cards: Node[] = board.data.nodes.map(({ nodeId, x, y }) => ({ id: nodeId, type: "card", position: { x, y }, data: {} }));
const card = (id: string) => cards.find(n => n.id === id)!;
const event = {} as never;

function mount({ graphLocalMode = false } = {}) {
  const onOpenCard = vi.fn();
  const onSelectNode = vi.fn((id: string | null) => setAppState({ selectedId: id }));
  const unused = vi.fn();
  const props = {
    board: {
      displayGraphNodes: cards, displayGraphEdges: [], canvasSearch: "",
      graphLocalMode, showTagEdges: false, parentMode: false, display: { settings: {}, set: () => {} },
      setGraphLocalMode: unused, setCanvasSearch: unused, setParentMode: unused,
    },
    actions: new Proxy({ onOpenCard, onSelectNode, onApplyPositions: vi.fn(async () => {}) },
      { get: (target, key) => (target as Record<string | symbol, unknown>)[key] ?? unused }),
    mobileView: "graph", onClickWikilink: unused,
  } as unknown as ComponentProps<typeof KnowledgeWorkspace>;
  render(<KnowledgeWorkspace {...props} />);
  return { onOpenCard, onSelectNode };
}
/** What React Flow reports when a press or a box makes these the selected cards. */
const select = (ids: string[]) => act(() => flow.props.onNodesChange?.(cards.map(n => ({ type: "select", id: n.id, selected: ids.includes(n.id) }))));
const click = (id: string) => { select([id]); act(() => flow.props.onNodeClick?.(event, card(id))); };
const ctrlClick = (id: string) => act(() => flow.props.onNodeClick?.({ ctrlKey: true } as React.MouseEvent, card(id)));
const highlighted = () => flow.props.nodes!.filter(n => n.selected).map(n => n.id);
/** A press on a card React Flow has not selected yet, moved by (dx, dy) and let go. No click follows a drag. */
function drag(id: string, dx: number, dy: number) {
  const from = card(id);
  act(() => flow.props.onNodeDragStart?.(event, from, [from]));
  select([id]);
  const to = { ...from, position: { x: from.position.x + dx, y: from.position.y + dy } };
  act(() => flow.props.onNodeDragStop?.(event, to, [to]));
}
const openFromBar = () => act(() => { fireEvent.click(screen.getByRole("button", { name: "Open card" })); });

beforeEach(() => {
  setLocalePref("en");
  resetAppState({ activeCanvas: board });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the selected card's bar", () => {
  it("acts on the card just dragged, not the one clicked before", () => {
    const { onOpenCard } = mount();
    click("b");
    drag("a", 120, 40);
    openFromBar();
    expect(onOpenCard).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("goes by the card that was dragged, whatever was selected", () => {
    const { onOpenCard } = mount();
    click("b");
    const from = card("a");
    act(() => flow.props.onNodeDragStart?.(event, from, [from]));
    act(() => flow.props.onNodeDragStop?.(event, { ...from, position: { x: 50, y: 50 } }, [from]));
    openFromBar();
    expect(onOpenCard).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("acts on the card left selected when Ctrl-click takes the other out", () => {
    const { onOpenCard } = mount();
    click("a");
    ctrlClick("b");
    ctrlClick("b");
    openFromBar();
    expect(onOpenCard).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("acts on the one card a paste or a duplicate made", () => {
    const { onOpenCard } = mount();
    click("a");
    act(() => clipboard.onPasted(["b"]));
    openFromBar();
    expect(onOpenCard).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("keeps the card opened while a paste was saving: the paste does not take it over when it finishes", () => {
    const { onSelectNode } = mount();
    click("a");
    const finishPaste = clipboard.beginPaste();
    click("b");
    onSelectNode.mockClear();
    act(() => finishPaste(["c"]));
    expect(onSelectNode).not.toHaveBeenCalled();
  });

  it("acts on the card Enter selected", () => {
    const { onOpenCard } = mount();
    click("a");
    select(["b"]);
    act(() => { fireEvent.keyUp(screen.getByTestId("node"), { key: "Enter" }); });
    openFromBar();
    expect(onOpenCard).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("while only neighbours are shown, a drag or a paste moves nothing out of sight", () => {
    const { onSelectNode } = mount({ graphLocalMode: true });
    click("a");
    onSelectNode.mockClear();
    drag("b", 120, 40);
    act(() => clipboard.onPasted(["b"]));
    expect(onSelectNode).not.toHaveBeenCalled();
    act(() => flow.props.onNodeDragStart?.(event, card("b"), [card("b")]));
    select(["b"]);
    act(() => flow.props.onNodeDragStop?.(event, { ...card("b"), position: { x: 50, y: 50 } }, [card("b")]));
    expect(highlighted()).toEqual([]); // the opened card keeps its own highlight from the layout
  });

  it("a press that does not move changes nothing by itself", () => {
    const { onSelectNode } = mount();
    click("b");
    onSelectNode.mockClear();
    drag("a", 0, 0);
    expect(onSelectNode).not.toHaveBeenCalled();
  });

  it("dragging several selected cards keeps the opened card", () => {
    const { onSelectNode } = mount();
    click("b");
    select(["a", "b"]);
    onSelectNode.mockClear();
    act(() => flow.props.onNodeDragStart?.(event, card("a"), cards));
    act(() => flow.props.onNodeDragStop?.(event, { ...card("a"), position: { x: 50, y: 50 } }, cards));
    expect(onSelectNode).not.toHaveBeenCalled();
  });

  it("acts on the one card a box selected", () => {
    const { onOpenCard } = mount();
    act(() => flow.props.onInit?.({ getZoom: () => 1, screenToFlowPosition: (p: { x: number; y: number }) => p, getNodes: () => cards, getViewport: () => ({ x: 0, y: 0, zoom: 1 }), getNode: card, fitView: vi.fn(), setViewport: vi.fn(), setCenter: vi.fn() } as never));
    click("b");
    act(() => flow.props.onSelectionStart?.({ clientX: 0, clientY: 0 } as React.MouseEvent));
    select(["a"]);
    act(() => flow.props.onSelectionEnd?.({ clientX: 100, clientY: 100 } as React.MouseEvent));
    openFromBar();
    expect(onOpenCard).toHaveBeenCalledExactlyOnceWith("a");
  });
});
