import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import MarkdownEditor from "../components/MarkdownEditor";
import { PaneReading, type ReadingPlace } from "../hooks/usePageScrollRestore";

// A page that moves to the other pane (the left one closed, the two swapped) is a new editor on the same reading
// place, mounted in the same commit that unmounts the old one. The old editor hands its undo history over as it
// leaves, so the new one must not look for it before then.

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

type Page = { note: string; text: string; place: ReadingPlace };

const onMediaInsert = vi.fn(async () => null);

/** `pages` side by side; a new `commit` mounts every page afresh, in the one commit that unmounts the old editors. */
function workspace(first: Page[]) {
  let pages = first;
  let commit = 0;
  const tree = () => (
    <>
      {pages.map((page) => (
        <PaneReading.Provider key={`${commit}-${page.note}`} value={page.place}>
          <div data-note={page.note}>
            <MarkdownEditor nodeKey={page.note} value={page.text} onChange={(v) => { page.text = v; }} nodes={[]} onMediaInsert={onMediaInsert} />
          </div>
        </PaneReading.Provider>
      ))}
    </>
  );
  const utils = render(tree());
  const view = (note: string) => EditorView.findFromDOM(utils.container.querySelector(`[data-note="${note}"] .cm-editor`) as HTMLElement)!;
  return {
    view,
    text: (note: string) => view(note).state.doc.toString(),
    move(next: (current: Page[]) => Page[]) { pages = next(pages); commit++; utils.rerender(tree()); },
  };
}

const page = (note: string, text: string): Page => ({ note, text, place: {} });
const type = (view: EditorView, insert: string, at = view.state.doc.length) =>
  view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, userEvent: "input.type" });
const undoAll = (view: EditorView) => { while (undo(view)) { /* each step */ } };

describe("undo after a page moves to another editor", () => {
  it("the left page closed: the page that takes over its place can undo what was deleted", () => {
    const w = workspace([page("left", "other"), page("right", "one\ntwo\nthree")]);
    w.view("right").dispatch({ changes: { from: 0, to: w.view("right").state.doc.length }, userEvent: "delete.selection" });
    w.move(([, right]) => [right]);
    expect(undo(w.view("right"))).toBe(true);
    expect(w.text("right")).toBe("one\ntwo\nthree");
  });

  it("the two pages swapped: each can still undo its own typing", () => {
    const w = workspace([page("a", "alpha"), page("b", "beta")]);
    type(w.view("a"), " mine");
    type(w.view("b"), " yours");
    w.move(([a, b]) => [b, a]);
    expect(undo(w.view("a"))).toBe(true);
    expect(undo(w.view("b"))).toBe(true);
    expect(w.text("a")).toBe("alpha");
    expect(w.text("b")).toBe("beta");
  });

  it("random edits, swaps and hand-overs: undo always gets back to the text first shown", () => {
    let seed = 20261224;
    const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let round = 0; round < 15; round++) {
      const w = workspace([page("a", "alpha\nbeta"), page("b", "gamma\ndelta")]);
      let open = ["a", "b"];
      for (let step = 0; step < 12; step++) {
        const note = open[random(open.length)]!;
        const view = w.view(note);
        const length = view.state.doc.length;
        const kind = random(5);
        if (kind === 0) type(view, "x", random(length + 1));
        else if (kind === 1 && length) view.dispatch({ changes: { from: random(length), to: length }, userEvent: "delete.selection" });
        else if (kind === 2 && open.length === 2) w.move(([first, second]) => [second!, first!]);
        else if (kind === 3 && open.length === 2) { w.move((pages) => pages.filter((p) => p.note === note)); open = [note]; }
        else type(view, "y");
      }
      w.move((pages) => [...pages].reverse());
      for (const note of open) {
        undoAll(w.view(note));
        expect(w.text(note), `round ${round}, note ${note}`).toBe(note === "a" ? "alpha\nbeta" : "gamma\ndelta");
      }
    }
  });
});
