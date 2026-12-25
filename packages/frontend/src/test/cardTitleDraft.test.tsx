// A title being typed on a card must reach the note even when the box goes away without a blur (the board zooms out
// to titles only, the board closes, the page is hidden), and a box that was only focused writes nothing.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardNode } from "../components/CardNode";
import { GraphCallbacksContext } from "../components/graphCallbacks";
import { ReactFlowProvider } from "@xyflow/react";
import { BoardZoomContext, createBoardZoomStore } from "../lib/boardZoom";

afterEach(cleanup);

function card(label: string) {
  const rename = vi.fn();
  const zoom = createBoardZoomStore(1);
  const callbacks = { onNodeTitleChange: rename, onNodeEditStart: () => () => {} } as unknown as React.ContextType<typeof GraphCallbacksContext>;
  const tree = (shown: string) => {
    const props = { id: "n1", type: "card", selected: true, data: { label: shown, content: "body" } } as unknown as Parameters<typeof CardNode>[0];
    return <ReactFlowProvider><BoardZoomContext.Provider value={zoom}>
      <GraphCallbacksContext.Provider value={callbacks}><CardNode {...props} /></GraphCallbacksContext.Provider>
    </BoardZoomContext.Provider></ReactFlowProvider>;
  };
  const view = render(tree(label));
  const box = () => view.container.querySelector<HTMLInputElement>(".card-node-title-input")!;
  return {
    rename, box, unmount: view.unmount,
    type: (text: string) => { fireEvent.focus(box()); fireEvent.change(box(), { target: { value: text } }); },
    zoomTo: (next: number) => act(() => zoom.set(next)),
    changedElsewhere: (next: string) => view.rerender(tree(next)),
  };
}

describe("a card title left without a blur", () => {
  it("is saved when the board zooms out to titles only", () => {
    const c = card("Old");
    c.type("New");
    c.zoomTo(0.2);
    expect(c.box()).toBeNull();
    expect(c.rename.mock.calls).toEqual([["n1", "New"]]);
  });

  it("is saved when the card goes away with the board", () => {
    const c = card("Old");
    c.type("New");
    c.unmount();
    expect(c.rename.mock.calls).toEqual([["n1", "New"]]);
  });

  it("is saved when the page is hidden", () => {
    const c = card("Old");
    c.type("New");
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(c.rename.mock.calls).toEqual([["n1", "New"]]);
  });

  it("is saved on blur, trimmed, once; an emptied box writes nothing and shows the title again", async () => {
    const c = card("Old");
    c.type("  New  ");
    await act(async () => { fireEvent.blur(c.box()); });
    expect(c.rename.mock.calls).toEqual([["n1", "New"]]);
    c.type("   ");
    await act(async () => { fireEvent.blur(c.box()); });
    expect(c.rename).toHaveBeenCalledTimes(1);
    expect(c.box().value).toBe("Old");
  });

  it("does not rename back a title changed elsewhere while the box was only focused", async () => {
    const c = card("Old");
    fireEvent.focus(c.box());
    c.changedElsewhere("Renamed elsewhere");
    expect(c.box().value).toBe("Renamed elsewhere");
    await act(async () => { fireEvent.blur(c.box()); });
    expect(c.rename).not.toHaveBeenCalled();
  });
});
