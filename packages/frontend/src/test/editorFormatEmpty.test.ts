// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { stepOutOfClosingMark, toggleWrap } from "../lib/editorFormat";
import { editorMarkdownLanguage } from "../lib/editorMarkdownLanguage";

const views: EditorView[] = [];
afterEach(() => { views.splice(0).forEach((v) => v.destroy()); document.body.innerHTML = ""; });
function viewOf(doc: string, at = doc.length) {
  const view = new EditorView({ state: EditorState.create({ doc, selection: { anchor: at }, extensions: [editorMarkdownLanguage()] }), parent: document.body });
  views.push(view);
  return view;
}
function typeText(view: EditorView, text: string) {
  for (const ch of text) {
    const { from, to } = view.state.selection.main;
    view.dispatch({ changes: { from, to, insert: ch }, selection: { anchor: from + ch.length }, userEvent: "input.type" });
  }
}

describe("沒有選字時按格式鈕", () => {
  it("粗體：游標落在兩組星號中間，接著打字得到 **bold**", () => {
    const view = viewOf("hi ");
    const { from, to } = view.state.selection.main;
    toggleWrap(view, from, to, "**", "**");
    expect(view.state.doc.toString()).toBe("hi ****");
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.selection.main.head).toBe(5);
    typeText(view, "bold");
    expect(view.state.doc.toString()).toBe("hi **bold**");
  });

  it("斜體：中間打字後按 Enter，結尾的 * 留在同一行", () => {
    const view = viewOf("");
    toggleWrap(view, 0, 0, "*", "*");
    typeText(view, "it");
    expect(view.state.doc.toString()).toBe("*it*");
    expect(view.state.selection.main.head).toBe(3);
    // Enter: the caret first steps over the closing mark, so the break goes after it.
    expect(stepOutOfClosingMark(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(4);
    expect(stepOutOfClosingMark(view)).toBe(false);
  });

  it("Enter 只在剩下的都是結尾標記、且前面開過同一種標記時才跳出去", () => {
    const view = viewOf("a b*c", 2);
    expect(stepOutOfClosingMark(view)).toBe(false);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "**bold**" }, selection: { anchor: 6 } });
    expect(stepOutOfClosingMark(view)).toBe(true);
    expect(view.state.selection.main.head).toBe(8);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "x</u>" }, selection: { anchor: 1 } });
    expect(stepOutOfClosingMark(view)).toBe(false);
  });

  it("程式碼區塊裡、或不是格式標記的星號與反引號：Enter 不跳，照游標處斷行", () => {
    const js = "```js\nconst s = `ab`\n```";
    const view = viewOf(js, js.indexOf("`\n```"));
    expect(stepOutOfClosingMark(view)).toBe(false);
    const py = "```py\nx = 2**\n```";
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: py }, selection: { anchor: py.indexOf("*") + 1 } });
    expect(stepOutOfClosingMark(view)).toBe(false);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "a * b *" }, selection: { anchor: 6 } });
    expect(stepOutOfClosingMark(view)).toBe(false);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "x = 2**" }, selection: { anchor: 6 } });
    expect(stepOutOfClosingMark(view)).toBe(false);
  });

  it("真的格式標記仍會跳：行內程式碼、刪除線、底線", () => {
    for (const [text, at] of [["`code`", 5], ["~~gone~~", 6], ["<u>under</u>", 8]] as const) {
      const view = viewOf(text, at);
      expect(stepOutOfClosingMark(view), text).toBe(true);
      expect(view.state.selection.main.head, text).toBe(text.length);
    }
  });

  it("再按一次（游標還在空的標記中間）把空標記拿掉", () => {
    const view = viewOf("hi ");
    toggleWrap(view, 3, 3, "**", "**");
    toggleWrap(view, 5, 5, "**", "**");
    expect(view.state.doc.toString()).toBe("hi ");
    expect(view.state.selection.main.head).toBe(3);
  });
});
