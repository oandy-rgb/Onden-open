// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorState, Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { insertNewline } from "@codemirror/commands";
import { imeEnterGuard } from "../lib/editorComposing";

const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const views: EditorView[] = [];
afterEach(() => { views.splice(0).forEach((v) => v.destroy()); document.body.innerHTML = ""; });

/** The editor's Enter handlers sit behind the guard, as in MarkdownEditor. */
function viewOf(doc: string) {
  const view = new EditorView({
    state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [imeEnterGuard, Prec.highest(keymap.of([{ key: "Enter", run: insertNewline }]))] }),
    parent: document.body,
  });
  views.push(view);
  return view;
}
const enter = (view: EditorView, init: KeyboardEventInit) => {
  const e = new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true, ...init });
  view.contentDOM.dispatchEvent(e);
  return e;
};

describe("注音選字的 Enter", () => {
  it("組字中的 Enter（isComposing）不插入換行", () => {
    const view = viewOf("你好");
    view.contentDOM.dispatchEvent(new Event("compositionstart"));
    enter(view, { isComposing: true });
    expect(view.state.doc.toString()).toBe("你好");
    view.contentDOM.dispatchEvent(new Event("compositionend"));
    expect(view.state.doc.toString()).toBe("你好");
  });

  it("compositionend 之後才來的那個 Enter（keyCode 229）也不插入換行", () => {
    const view = viewOf("你好");
    view.contentDOM.dispatchEvent(new Event("compositionstart"));
    view.contentDOM.dispatchEvent(new Event("compositionend"));
    enter(view, { keyCode: 229 });
    expect(view.state.doc.toString()).toBe("你好");
  });

  it("平常的 Enter 照常換行", () => {
    const view = viewOf("你好");
    enter(view, {});
    expect(view.state.doc.toString()).toBe("你好\n");
  });
});
