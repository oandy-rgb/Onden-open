import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { caretInText } from "./editorCaretInText";

// jsdom shows the state the browser can leave behind, not Safari's reordering; CodeMirror itself writes the selection
// here, so the tests hand the listener an edit after putting the selection where the browser left it (e2e/browser-app/typeAfterNewlines.mjs types in a real browser).
const views: EditorView[] = [];
function mount(doc: string, head = doc.length) {
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({ parent, state: EditorState.create({ doc, selection: { anchor: head }, extensions: [caretInText] }) });
  views.push(view);
  view.focus();
  expect(view.hasFocus).toBe(true);
  return view;
}
afterEach(() => { views.splice(0).forEach((v) => { v.destroy(); v.dom.parentElement?.remove(); }); });

/** The selection on the line element, after its only child. */
const strand = (view: EditorView) => {
  const line = view.contentDOM.querySelector(".cm-line")!;
  getSelection()!.collapse(line, line.childNodes.length);
};

/** Runs the editor's listeners as after an edit; true when the selection was written into the text. */
function movedIntoText(view: EditorView): boolean {
  const before = getSelection()!.anchorNode;
  for (const listener of view.state.facet(EditorView.updateListener)) listener({ docChanged: true, view } as ViewUpdate);
  return getSelection()!.anchorNode !== before;
}

describe("a caret left beside a line's first character", () => {
  it.each(["巡", "a", "𠮷"])("is put inside the text: %s", (doc) => {
    const view = mount(doc);
    strand(view);
    expect(movedIntoText(view)).toBe(true);
    expect(getSelection()!.anchorNode!.textContent).toBe(doc);
    expect(getSelection()!.anchorOffset).toBe(doc.length);
  });

  it("is left alone on a longer line, with a range and while composing", () => {
    const longer = mount("巡檢");
    strand(longer);
    expect(movedIntoText(longer)).toBe(false);

    const range = mount("a");
    range.dispatch({ selection: { anchor: 0, head: 1 } });
    expect(movedIntoText(range)).toBe(false);

    const composing = mount("巡");
    composing.contentDOM.dispatchEvent(new CompositionEvent("compositionstart"));
    expect(composing.compositionStarted).toBe(true);
    strand(composing);
    expect(movedIntoText(composing)).toBe(false);
  });

  it("is nothing to do when the caret is already in the text", () => {
    const view = mount("a");
    getSelection()!.collapse(view.contentDOM.querySelector(".cm-line")!.firstChild!, 1);
    expect(movedIntoText(view)).toBe(false);
  });
});
