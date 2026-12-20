import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { cursorDecorations, setRemoteCursors, type RemoteCursor } from "./cursors";
import { labelCovers } from "./labelPlacement";

let views: EditorView[] = [];
afterEach(() => { views.forEach((v) => v.destroy()); views = []; document.body.innerHTML = ""; });

const cursor = (clientId: string, name: string, head: number, anchor = head): RemoteCursor => ({ clientId, name, slot: 1, anchor, head, stamp: 1 });
function viewOf(doc: string, caret: number) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc, selection: { anchor: caret }, extensions: [cursorDecorations] }) });
  views.push(view);
  return view;
}
const labels = (view: EditorView) => [...view.dom.querySelectorAll(".cm-collab-label")].map((e) => e.getAttribute("data-name"));

describe("other people's carets", () => {
  it("a caret and a tinted selection in the person's colour slot", () => {
    const view = viewOf("hello world", 0);
    view.dispatch({ effects: setRemoteCursors.of([cursor("c1", "Ann", 11, 6)]) });
    expect(view.dom.querySelectorAll(".cm-collab-caret.cm-collab-slot-1")).toHaveLength(1);
    expect(view.dom.querySelector(".cm-collab-selection")!.textContent).toBe("world");
    expect(labels(view)).toEqual(["Ann"]);
    // the name is not text in the editor
    expect(view.contentDOM.textContent).toBe("hello world");
  });

  it("follows the text: typing before a caret moves it with its letter", () => {
    const view = viewOf("hello world", 0);
    view.dispatch({ effects: setRemoteCursors.of([cursor("c1", "Ann", 6)]) });
    view.dispatch({ changes: { from: 0, insert: ">> " } });
    const caret = view.dom.querySelector(".cm-collab-caret")!;
    // the caret sits in front of "world", wherever that now is
    expect(view.state.doc.toString().indexOf("world")).toBe(9);
    expect(caret.nextSibling?.textContent?.startsWith("world")).toBe(true);
  });

  it("a name that would cover the words next to the reader's caret is hidden, however the line wraps; one clear of them stays", () => {
    const mine = { left: 300, right: 301, top: 100, bottom: 120 };
    // above the reader's line, over the words they just typed (the line above a wrapped paragraph, a phone's narrow column)
    expect(labelCovers(mine, { left: 250, right: 320, top: 85, bottom: 100 })).toBe(false); // sits on the line above: not on their words
    expect(labelCovers(mine, { left: 250, right: 320, top: 100, bottom: 118 })).toBe(true); // on their own line, beside the caret
    expect(labelCovers(mine, { left: 40, right: 100, top: 100, bottom: 118 })).toBe(true); // within the stretch they just typed
    expect(labelCovers(mine, { left: 40, right: 50, top: 100, bottom: 118 })).toBe(false); // far to the left on the same line
    expect(labelCovers(mine, { left: 360, right: 420, top: 100, bottom: 118 })).toBe(false); // clear to the right
    expect(labelCovers(mine, { left: 250, right: 320, top: 200, bottom: 218 })).toBe(false); // another line
  });

  it("applies it on the page: the label's class follows where the reader's caret is", async () => {
    const view = viewOf("first\nsecond", 2);
    view.dispatch({ effects: setRemoteCursors.of([cursor("a", "Ann", 8)]) });
    // happy-dom has no layout: give the editor and the label places to be
    vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 100, right: 101, top: 10, bottom: 30 } as DOMRect);
    const label = view.dom.querySelector<HTMLElement>(".cm-collab-label")!;
    const place = (box: Partial<DOMRect>) => vi.spyOn(label, "getBoundingClientRect").mockReturnValue({ left: 0, right: 0, top: 0, bottom: 0, ...box } as DOMRect);
    place({ left: 80, right: 140, top: 12, bottom: 28 }); // over the reader's words
    view.dispatch({ selection: { anchor: 3 } });
    await view.requestMeasure();
    await new Promise((r) => setTimeout(r, 0));
    expect(label.classList.contains("cm-collab-label-hidden")).toBe(true);
    place({ left: 80, right: 140, top: 200, bottom: 216 }); // somewhere else
    view.dispatch({ selection: { anchor: 4 } });
    await new Promise((r) => setTimeout(r, 0));
    expect(label.classList.contains("cm-collab-label-hidden")).toBe(false);
  });

  it("clears when the set is empty", () => {
    const view = viewOf("abc", 0);
    view.dispatch({ effects: setRemoteCursors.of([cursor("c1", "Ann", 2)]) });
    view.dispatch({ effects: setRemoteCursors.of([]) });
    expect(view.dom.querySelector(".cm-collab-caret")).toBeNull();
  });
});
