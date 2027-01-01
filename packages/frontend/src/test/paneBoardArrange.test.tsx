// @vitest-environment jsdom
// The palette's 整理白板／排成樹 reach the board in the pane that takes commands (lib/paneCommands),
// through the same arrangement the toolbar runs: the board's positions are recorded first, so undo
// on that board puts them back, and the other side's board is not touched.
import { createRef, type ComponentProps } from "react";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@xyflow/react", async importOriginal => ({
  ...await importOriginal<typeof import("@xyflow/react")>(),
  ReactFlow: () => <div />,
}));
vi.mock("../components/CardNode", () => ({ CardNode: () => null }));
vi.mock("../components/SectionNode", () => ({ SectionNode: () => null }));
import KnowledgeWorkspace from "../components/KnowledgeWorkspace";
import { BoardPane } from "../hooks/useBoardPane";
import { PaneCommandsActive } from "../lib/paneCommands";
import { resetAppState } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";
import type { Canvas } from "../lib/api";

type Arrange = (kind: "tidy" | "tree") => void;
const boardOf = (id: string, cards: Array<{ nodeId: string; x: number; y: number }>) =>
  ({ id, title: id, created_at: "", updated_at: "", data: { nodes: cards } }) as unknown as Canvas;

function side(canvas: Canvas, active: boolean, arrange: React.RefObject<Arrange | null>, reuse?: ComponentProps<typeof KnowledgeWorkspace>["actions"]) {
  const unused = vi.fn();
  const actions = reuse ?? {
    onApplyPositions: vi.fn(async () => {}), onTidyCanvas: vi.fn(async () => canvas.data.nodes.map(({ nodeId }) => ({ nodeId, x: 900, y: 900 }))),
    onArrangeTree: vi.fn(async () => []),
    onSelectNode: unused, onImportCanvas: unused, onAddToCanvas: unused, onGroupSelection: unused, onSetNodesColor: unused,
    onGraphDrop: unused, onInsertImages: async () => {}, onToggleTagEdges: unused, onNodeUpdate: unused, onNodeResized: unused,
    onSectionResized: unused, onRemoveSections: async () => null, onSectionTitleChange: unused, onNodeTitleChange: unused,
    onResetCardSize: unused, onOpenSubCanvas: unused, onToggleBranch: unused, onCenterBoard: unused, onOpenCard: unused,
    onShowMoreChildren: unused, onConnect: unused, onParentConnect: unused, onEdgeDeleted: unused, onRemoveCards: unused,
    onNodeContextMenu: unused, onPaneContextMenu: unused, onEdgeContextMenu: unused, onDoubleClickCanvas: unused, onCreateSection: unused,
  } satisfies ComponentProps<typeof KnowledgeWorkspace>["actions"];
  const board: ComponentProps<typeof KnowledgeWorkspace>["board"] = {
    displayGraphNodes: [], displayGraphEdges: [], canvasSearch: "", graphLocalMode: false, showTagEdges: false, parentMode: false,
    display: { settings: {}, set: unused }, setGraphLocalMode: unused, setCanvasSearch: unused, setParentMode: unused,
  };
  const pane = { canvas, selectedId: null, current: () => canvas, open: unused };
  const element = (
    <PaneCommandsActive.Provider value={active}>
      <BoardPane.Provider value={pane}>
        <div data-testid={canvas.id}>
          <KnowledgeWorkspace arrange={arrange} board={board} actions={actions} mobileView="graph" onClickWikilink={unused} />
        </div>
      </BoardPane.Provider>
    </PaneCommandsActive.Provider>
  );
  return { actions, element };
}

const left = boardOf("left", [{ nodeId: "a", x: 0, y: 0 }]);
const right = boardOf("right", [{ nodeId: "b", x: 10, y: 20 }, { nodeId: "c", x: 300, y: 40 }]);

beforeEach(() => {
  setLocalePref("en");
  resetAppState({ activeCanvas: left });
});
afterEach(cleanup);

it("the palette's tidy and tree arrange only the board in the pane taking commands, and that board's undo restores it", async () => {
  const arrange = createRef<Arrange>() as React.RefObject<Arrange | null>;
  const a = side(left, false, arrange), b = side(right, true, arrange);
  const view = render(<>{a.element}{b.element}</>);

  await act(async () => { arrange.current?.("tidy"); });
  expect(b.actions.onTidyCanvas).toHaveBeenCalledOnce();
  expect(a.actions.onTidyCanvas).not.toHaveBeenCalled();
  act(() => arrange.current?.("tree"));
  expect(b.actions.onArrangeTree).toHaveBeenCalledOnce();
  expect(a.actions.onArrangeTree).not.toHaveBeenCalled();

  // The arrangement was recorded on the right board only: its undo puts the stored positions back.
  expect(within(view.getByTestId("left")).getByRole("button", { name: "Undo" })).toHaveProperty("disabled", true);
  expect(b.actions.onApplyPositions).toHaveBeenLastCalledWith(right.data.nodes.map(({ nodeId }) => ({ nodeId, x: 900, y: 900 })));
  // The write lands: the right board now shows the arrangement.
  view.rerender(<>{a.element}{side(boardOf("right", right.data.nodes.map(({ nodeId }) => ({ nodeId, x: 900, y: 900 }))), true, arrange, b.actions).element}</>);
  const undo = within(view.getByTestId("right")).getByRole("button", { name: "Undo" });
  expect(undo).toHaveProperty("disabled", false);
  await act(async () => { undo.click(); });
  expect(b.actions.onApplyPositions).toHaveBeenCalledWith(right.data.nodes, []);
  expect(a.actions.onApplyPositions).not.toHaveBeenCalled();
});

it("the palette follows the side that takes commands when it changes", () => {
  const arrange = createRef<Arrange>() as React.RefObject<Arrange | null>;
  const view = render(<>{side(left, false, arrange).element}{side(right, true, arrange).element}</>);
  const a = side(left, true, arrange), b = side(right, false, arrange);
  view.rerender(<>{a.element}{b.element}</>);
  act(() => arrange.current?.("tidy"));
  expect(a.actions.onTidyCanvas).toHaveBeenCalledOnce();
  expect(b.actions.onTidyCanvas).not.toHaveBeenCalled();
});
