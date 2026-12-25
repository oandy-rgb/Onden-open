// A card being edited keeps its own text on screen while another device or the AI changes the note. What is typed
// next was typed onto that text, not onto the newer one: sent with the newer text as its base, the server reads the
// other writer's lines as deleted here and drops them.
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardNode } from "../components/CardNode";
import { GraphCallbacksContext } from "../components/graphCallbacks";

afterEach(cleanup);

async function editingCard(content: string) {
  const save = vi.fn(async (_id: string, _text: string, _options: { base: string }) => {});
  const callbacks = { onNodeUpdate: save, onNodeEditStart: () => () => {} } as unknown as React.ContextType<typeof GraphCallbacksContext>;
  const tree = (shown: string) => {
    const props = { id: "n1", type: "card", selected: true, data: { label: "Card", content: shown } } as unknown as Parameters<typeof CardNode>[0];
    return <ReactFlowProvider><GraphCallbacksContext.Provider value={callbacks}><CardNode {...props} /></GraphCallbacksContext.Provider></ReactFlowProvider>;
  };
  const { container, rerender } = render(tree(content));
  fireEvent.doubleClick(container.querySelector(".card-node")!);
  await waitFor(() => expect(container.querySelector(".cm-editor")).not.toBeNull());
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  return {
    save,
    changedElsewhere: (next: string) => rerender(tree(next)),
    type: (text: string) => act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: text } })),
    /** The save chord's effect: leaving the body sends what is unsent. */
    send: () => act(async () => { fireEvent.blur(container.querySelector(".card-node-body")!, { relatedTarget: null }); }),
  };
}

const sent = (save: Awaited<ReturnType<typeof editingCard>>["save"]) => save.mock.calls.map(([, text, { base }]) => ({ base, text }));

describe("a card edited while the note changes elsewhere", () => {
  it("builds the typed text on the editor's text, not on the newer note", async () => {
    const card = await editingCard("mine");
    card.changedElsewhere("theirs\n\nmine");
    card.type(" more");
    await card.send();
    expect(sent(card.save)).toEqual([{ base: "mine", text: "mine more" }]);
  });

  it("sends an untouched note's own string as the base, line endings and all", async () => {
    const card = await editingCard("one\r\ntwo");
    card.type(" more");
    await card.send();
    expect(sent(card.save)).toEqual([{ base: "one\r\ntwo", text: "one\ntwo more" }]);
  });

  it("does so again after a save whose merge brought the other lines into the note", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const card = await editingCard("mine");
      card.type(" one");
      await act(() => vi.advanceTimersByTimeAsync(2000)); // autosave, still editing
      card.changedElsewhere("theirs\n\nmine one");
      card.type(" two");
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(sent(card.save)).toEqual([
        { base: "mine", text: "mine one" },
        { base: "mine one", text: "mine one two" },
      ]);
    } finally { vi.useRealTimers(); }
  });
});
