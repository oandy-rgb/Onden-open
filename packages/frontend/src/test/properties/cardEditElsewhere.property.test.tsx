// A card being edited keeps its own text on screen while another device or the AI adds lines to the note. Whatever the
// order of typing, those changes and the card's own saves, no line added elsewhere may go and nothing typed may be lost.
// Real: CardNode, its CodeMirror editor, useCardDraft. Faked: the server, which applies a save as the lines the save
// changed from its base (what the three-way merge does when the two sides touch different lines).
import { EditorView } from "@codemirror/view";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardNode } from "../../components/CardNode";
import { GraphCallbacksContext } from "../../components/graphCallbacks";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";

afterEach(() => { cleanup(); vi.useRealTimers(); });

type Op = "type" | "elsewhere" | "pause";
const op = fc.constantFrom<Op>("type", "elsewhere", "pause");

async function play(ops: readonly Op[], endings: string): Promise<void> {
  vi.useFakeTimers();
  let server = ["first", "mine"].join(endings);
  const added: string[] = [];
  let typed = "";
  const save = vi.fn(async (_id: string, text: string, { base }: { base: string }) => {
    const lines = (s: string) => s.split(/\r?\n/);
    const before = lines(base), after = lines(text);
    const kept = lines(server).filter((line) => !(before.includes(line) && !after.includes(line)));
    server = [...kept, ...after.filter((line) => !before.includes(line) && !kept.includes(line))].join("\n");
  });
  const callbacks = { onNodeUpdate: save, onNodeEditStart: () => () => {} } as unknown as React.ContextType<typeof GraphCallbacksContext>;
  const tree = () => {
    const props = { id: "n1", type: "card", selected: true, data: { label: "Card", content: server } } as unknown as Parameters<typeof CardNode>[0];
    return <ReactFlowProvider><GraphCallbacksContext.Provider value={callbacks}><CardNode {...props} /></GraphCallbacksContext.Provider></ReactFlowProvider>;
  };
  const { container, rerender } = render(tree());
  fireEvent.doubleClick(container.querySelector(".card-node")!);
  await act(() => vi.advanceTimersByTimeAsync(50));
  const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
  const pause = () => act(() => vi.advanceTimersByTimeAsync(5_000));
  let n = 0;
  for (const next of ops) {
    n++;
    if (next === "type") {
      typed += ` t${n}`;
      await act(async () => { view.dispatch({ changes: { from: view.state.doc.length, insert: ` t${n}` } }); });
    } else if (next === "elsewhere") {
      added.push(`e${n}`);
      server = `e${n}\n${server}`;
      rerender(tree());
    } else {
      await pause();
      rerender(tree()); // the accepted save's text reaches the card
    }
  }
  await pause();
  const lines = server.split(/\r?\n/);
  expect({ missing: added.filter((line) => !lines.includes(line)), server }).toEqual({ missing: [], server });
  // the line typed on is there once, with everything typed: an older copy of it left beside would be words doubled
  expect(lines.filter((line) => line.startsWith("mine")), server).toEqual([`mine${typed}`]);
  cleanup();
  vi.useRealTimers();
}

describe("a card edited while the note changes elsewhere, in any order", () => {
  it("keeps every line added elsewhere and everything typed", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(op, { minLength: 2, maxLength: 10 }), fc.constantFrom("\n", "\r\n"), play),
      { seed: PROPS_SEED, numRuns: Math.ceil(PROPS_RUNS / 5) },
    );
  }, 60_000);
});

describe("a card whose line is rewritten elsewhere while it is being edited", () => {
  it("saves against the text it was typed onto, so the server asks about the line", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async (_id: string, _text: string, _options: { base: string }) => {});
    const callbacks = { onNodeUpdate: save, onNodeEditStart: () => () => {} } as unknown as React.ContextType<typeof GraphCallbacksContext>;
    const tree = (content: string) => {
      const props = { id: "n1", type: "card", selected: true, data: { label: "Card", content } } as unknown as Parameters<typeof CardNode>[0];
      return <ReactFlowProvider><GraphCallbacksContext.Provider value={callbacks}><CardNode {...props} /></GraphCallbacksContext.Provider></ReactFlowProvider>;
    };
    const { container, rerender } = render(tree("mine"));
    fireEvent.doubleClick(container.querySelector(".card-node")!);
    await act(() => vi.advanceTimersByTimeAsync(50));
    const view = EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!;
    rerender(tree("theirs"));
    await act(async () => { view.dispatch({ changes: { from: view.state.doc.length, insert: " typed" } }); });
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(save.mock.calls[0]!.slice(1)).toEqual(["mine typed", expect.objectContaining({ base: "mine" })]);
  });
});
