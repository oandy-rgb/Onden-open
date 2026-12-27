// What the save says it moved (lib/editorChangeLog `moves`), through the real editor: a block moved by the keys, then typed
// around, moved again, undone, edited. `from` is in the text the save starts from, `at` in the one it sends.
import "./helpers/offlineNetwork";
import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import MarkdownEditor from "../components/MarkdownEditor";
import { restoreEditorChanges, takeEditorChanges } from "../lib/editorChangeLog";

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const BASE = "alpha\n\nbravo\n\ncharlie";

function setup(value = BASE) {
  const utils = render(
    <MarkdownEditor nodeKey="n1" noteTitle="My note" value={value} onChange={vi.fn()} nodes={[]} workspaceTags={[]}
      onMediaInsert={vi.fn(async () => null)} />,
  );
  const view = EditorView.findFromDOM(utils.container.querySelector(".cm-editor") as HTMLElement)!;
  act(() => { view.contentDOM.focus(); });
  const text = () => view.state.doc.toString();
  const move = (word: string, direction: "up" | "down") => {
    act(() => { view.dispatch({ selection: { anchor: text().indexOf(word) } }); });
    act(() => { fireEvent.keyDown(view.contentDOM, { key: direction === "up" ? "PageUp" : "PageDown", altKey: true }); });
  };
  const type = (after: string, insert: string) => act(() => {
    view.dispatch({ changes: { from: text().indexOf(after) + after.length, insert }, userEvent: "input.type" });
  });
  /** The moves of a save from `base` to the editor's text, without their time, after checking each against both texts. */
  const moves = (base = value) => {
    const sent = takeEditorChanges("n1", base.length, text().length)?.body.moves ?? [];
    return sent.map(({ movedAt, ...m }) => {
      expect(movedAt).toBeGreaterThan(0);
      return { ...m, block: [base.slice(m.from, m.from + m.len), text().slice(m.at, m.at + m.len)] };
    });
  };
  return { view, text, move, type, moves };
}
const charlie = (at: number, from = 14) => ({ from, len: 7, at, kind: "block", block: ["charlie", "charlie"] });

describe("the moves a save sends", () => {
  it("say where the block was and where it is, after typing elsewhere", () => {
    const { move, type, moves } = setup();
    type("alpha", "!");
    move("charlie", "up");
    move("charlie", "up");
    type("alpha!", "?");
    move("alpha", "down");
    // alpha was edited before it moved: only charlie's
    expect(moves()).toEqual([charlie(0)]);
  });

  it("are one record for a block moved twice", () => {
    const { move, moves } = setup();
    move("charlie", "up");
    move("charlie", "up");
    expect(moves()).toEqual([charlie(0)]);
  });

  it("keep an earlier move's place when another block moves past it", () => {
    const { move, moves, text } = setup();
    move("charlie", "up");
    move("charlie", "up");
    move("alpha", "down");
    expect(text()).toBe("charlie\n\nbravo\n\nalpha");
    expect(moves()).toEqual([charlie(0), { from: 0, len: 5, at: 16, kind: "block", block: ["alpha", "alpha"] }]);
  });

  it("call a heading's move a section's", () => {
    const { move, moves } = setup("# A\n\none\n\n# B\n\ntwo");
    move("# B", "up");
    expect(moves()).toEqual([{ from: 10, len: 8, at: 0, kind: "section", block: ["# B\n\ntwo", "# B\n\ntwo"] }]);
  });

  it("are none after undo, or for a block edited before or after it moved", () => {
    const undone = setup();
    undone.move("charlie", "up");
    act(() => { undo(undone.view); });
    undone.type("alpha", "!");
    expect(undone.moves()).toEqual([]);
    const after = setup();
    after.move("charlie", "up");
    after.type("char", "x");
    expect(after.moves()).toEqual([]);
    const before = setup();
    before.type("char", "x");
    before.move("charxlie", "up");
    expect(before.moves()).toEqual([]);
  });

  it("survive a save that did not go out, with what was moved since", () => {
    const { move, type, moves, text } = setup();
    move("charlie", "up");
    const first = takeEditorChanges("n1", BASE.length, text().length)!;
    type("bravo", "!");
    move("charlie", "up");
    restoreEditorChanges("n1", first.taken);
    expect(moves()).toEqual([charlie(0)]);
  });
});
