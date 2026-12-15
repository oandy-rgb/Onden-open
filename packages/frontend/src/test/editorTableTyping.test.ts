// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { editorEmbeds, embedEditorFocus } from "../lib/editorEmbeds";
import { tabInTable } from "../lib/editorTables";
import { editorRendered } from "../lib/editorRendered";
import { parseView } from "./helpers/editorState";

const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const context = () => ({ nodes: [], from: null });
const views: EditorView[] = [];
afterEach(() => { views.splice(0).forEach((v) => v.destroy()); document.body.innerHTML = ""; });

function viewOf(doc: string): EditorView {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc, selection: { anchor: doc.length },
      extensions: [markdown({ base: markdownLanguage }), editorRendered(editorEmbeds(context), context)],
    }),
  });
  views.push(view);
  view.dispatch({ effects: embedEditorFocus.of(true) });
  return view;
}

/** One key at a time at the caret, as typing does (a newline is the Enter key's plain break). */
function typeText(view: EditorView, text: string, { parseEvery = 0 } = {}) {
  let n = 0;
  for (const ch of text) {
    const head = view.state.selection.main.head;
    view.dispatch({ changes: { from: head, insert: ch }, selection: { anchor: head + ch.length }, userEvent: "input.type" });
    if (parseEvery && ++n % parseEvery === 0) parseView(view);
  }
}

describe("手打表格", () => {
  const typed = "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |";

  it("逐鍵打完（含分隔列與資料列），文字一個字都不變；之後解析才跟上也不把文字藏起來", () => {
    const view = viewOf("intro\n\n");
    typeText(view, typed);
    parseView(view); // the parse reaches the state in a later transaction, the caret still at the table's end
    expect(view.state.doc.toString()).toBe(`intro\n\n${typed}`);
    expect(view.dom.querySelector(".cm-table")).toBeNull();
  });

  it("解析在輸入途中的每個時間點才跟上，文字都不變、表格都不蓋住正在打的字", () => {
    for (const every of [1, 2, 3, 5, 7]) {
      const view = viewOf("intro\n\n");
      typeText(view, typed, { parseEvery: every });
      expect(view.state.doc.toString()).toBe(`intro\n\n${typed}`);
      expect(view.dom.querySelector(".cm-table")).toBeNull();
      view.destroy();
    }
  });

  it("很長的筆記：打字時解析還沒到表格，解析之後才到，也不把正在打的字藏起來", () => {
    const view = viewOf(`${"一行字 with words\n\n".repeat(40000)}`);
    const start = view.state.doc.length;
    typeText(view, typed);
    parseView(view);
    expect(view.state.doc.sliceString(start)).toBe(typed);
    expect(view.dom.querySelector(".cm-table")).toBeNull();
  });

  it("表格後面接著打字（沒有空行）不會讓表格蓋住它", () => {
    const view = viewOf("intro\n\n");
    typeText(view, typed + "\nabc");
    parseView(view);
    expect(view.state.doc.toString()).toBe(`intro\n\n${typed}\nabc`);
    expect(view.dom.querySelector(".cm-table")).toBeNull();
  });

  it("筆記以表格結尾時，在表格下方的空白按一下，會接出新的一段，可以離開表格", () => {
    const view = viewOf(`intro\n\n${typed}`);
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.dom.querySelector(".cm-table")).not.toBeNull();
    view.contentDOM.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 100000 }));
    const doc = view.state.doc.toString();
    expect(doc).toBe(`intro\n\n${typed}\n\n`);
    expect(view.state.selection.main.head).toBe(doc.length);
    expect(view.dom.querySelector(".cm-table")).not.toBeNull();
  });

  it("Tab 到下一格、Shift+Tab 回上一格，不會把 A Tab B Tab C 打成同一格的 ABC", () => {
    const view = viewOf("intro\n\n| h1 | h2 | h3 |\n| --- | --- | --- |\n| |  |  |");
    parseView(view);
    view.dispatch({ selection: { anchor: view.state.doc.line(5).from + 2 } }); // the first data cell
    typeText(view, "A");
    expect(tabInTable(view, false)).toBe(true);
    typeText(view, "B");
    expect(tabInTable(view, false)).toBe(true);
    typeText(view, "C");
    expect(view.state.doc.line(5).text.split("|").map((c) => c.trim())).toEqual(["", "A", "B", "C", ""]);
  });

  it("Tab 在一列最後一格跳到下一列第一格（跳過分隔列）；在表格最後一格新增一列；Shift+Tab 反向", () => {
    const view = viewOf("| a | b |\n| --- | --- |\n| 1 | 2 |");
    const lineAt = () => view.state.doc.lineAt(view.state.selection.main.head);
    // header cell b -> first body cell
    view.dispatch({ selection: { anchor: 6 }, userEvent: "input.type" });
    expect(tabInTable(view, false)).toBe(true);
    expect(lineAt().number).toBe(3);
    expect(view.state.selection.main.head - lineAt().from).toBe(2);
    // and back over the rule row to header cell b
    expect(tabInTable(view, true)).toBe(true);
    expect(lineAt().number).toBe(1);
    expect(view.state.selection.main.head).toBe(6);
    // last cell of the last row adds a row
    view.dispatch({ selection: { anchor: view.state.doc.line(3).from + 6 }, userEvent: "input.type" });
    expect(tabInTable(view, false)).toBe(true);
    expect(view.state.doc.lines).toBe(4);
    expect(view.state.doc.line(4).text).toBe("| | |");
    expect(lineAt().number).toBe(4);
  });

  it("不在表格裡，Tab 不處理", () => {
    const view = viewOf("plain text");
    expect(tabInTable(view, false)).toBe(false);
  });
});
