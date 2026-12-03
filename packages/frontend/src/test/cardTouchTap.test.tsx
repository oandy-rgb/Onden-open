// A finger tap on a whiteboard card selects it. The controls a card shows while it is selected or hovered
// appear during that tap, under the finger, and the click that ends the tap used to land on them: the header's
// "create nested whiteboard" gave the note a whiteboard tab and opened it (found on the Tab S9, 2026-12-03).
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";
vi.mock("@xyflow/react", () => ({
  useUpdateNodeInternals: () => () => {},
  useStore: (sel: (s: { transform: [number, number, number] }) => unknown) => sel({ transform: [0, 0, 1] }),
  Handle: () => null,
  NodeResizer: () => null,
  Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
}));
vi.mock("../lib/mediaQuery", async (original) => ({ ...await original<typeof import("../lib/mediaQuery")>(), isCoarsePointer: () => true }));
import { CardNode } from "../components/CardNode";
import { GraphCallbacksContext } from "../components/graphCallbacks";

function setup() {
  const onOpenSubCanvas = vi.fn();
  const callbacks = { onNodeEditStart: () => {}, onNodeResized: () => {}, onSectionResized: () => {}, onSectionRemove: () => {}, onSectionTitleChange: () => {},
    onNodeTitleChange: () => {}, onSetFolded: () => {}, onFocusCard: () => {}, onOpenCard: () => {}, onOpenSubCanvas, onToggleBranch: () => {},
    onShowMoreChildren: () => {}, onNodeUpdate: async () => {}, onClickWikilink: () => {} };
  const tree = (selected: boolean) => (
    <GraphCallbacksContext.Provider value={callbacks as never}>
      <CardNode {...({ id: "n1", type: "card", selected, data: { label: "Card", content: "body" } } as unknown as Parameters<typeof CardNode>[0])} />
    </GraphCallbacksContext.Provider>
  );
  const view = render(tree(false));
  return { ...view, onOpenSubCanvas, rerender: (selected: boolean) => view.rerender(tree(selected)) };
}
const createButton = (container: HTMLElement) => container.querySelector<HTMLElement>(".card-node-subcanvas-btn--create");

describe("a finger tap on a whiteboard card", () => {
  it("is not a hover: the hover-only controls stay hidden", () => {
    const { container } = setup();
    const card = container.querySelector(".card-node")!;
    // What a browser sends for a tap: the touch's own pointer events, then mouse events made up from it.
    fireEvent.pointerEnter(card, { pointerType: "touch" });
    fireEvent.mouseEnter(card);
    fireEvent.mouseOver(card);
    expect(createButton(container)).toBeNull();
    // A mouse still hovers.
    fireEvent.pointerEnter(container.querySelector(".card-node")!, { pointerType: "mouse" });
    expect(createButton(container)).not.toBeNull();
  });

  it("that selects the card does not press the control it reveals; a tap on the selected card does", () => {
    const { container, rerender, onOpenSubCanvas } = setup();
    const header = container.querySelector(".card-node-header")!;
    // The selecting tap: the press begins on a card not yet selected, React Flow selects it before the click.
    fireEvent.pointerDown(header, { pointerType: "touch" });
    rerender(true);
    fireEvent.click(createButton(container)!);
    expect(onOpenSubCanvas).not.toHaveBeenCalled();
    // The next tap, on the button of the card now selected, is meant for it.
    fireEvent.pointerDown(createButton(container)!, { pointerType: "touch" });
    fireEvent.click(createButton(container)!);
    expect(onOpenSubCanvas).toHaveBeenCalledWith("n1");
  });
});
