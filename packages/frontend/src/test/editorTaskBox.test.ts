import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo, undoDepth } from "@codemirror/commands";
import { blockTaskWords, editorBlocks, taskNotice } from "../lib/editorBlocks";
import { insertBlockTag, insertBlockTags } from "../lib/editorParagraphActions";
import { applyCompletion } from "../lib/editorCompletion";

// Applying the task tag gives the line its checkbox in the same edit (one undo), by every route:
// paragraph menu / phone bar, the `{` picker, a typed closing `}`. The tag is known by the name the
// editor was told (the reserved tag, whatever it is titled), not by the word `task`.

const pickTag = (view: EditorView, triggerStart: number, name: string) =>
  applyCompletion(view, { type: "blocktag", triggerStart }, { id: name, name } as never);

const views: EditorView[] = [];
let told: Parameters<Parameters<typeof taskNotice.of>[0]>[0][] = [];
function open(doc: string, caret = 0, taskTag: string | null = "任務") {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, selection: { anchor: caret }, extensions: [history(), editorBlocks, blockTaskWords.of(taskTag ? [taskTag] : []), taskNotice.of((n) => told.push(n))] }),
  });
  views.push(view);
  return { view, text: () => view.state.doc.toString() };
}
afterEach(() => { told = []; views.splice(0).forEach((v) => { v.dom.parentElement?.remove(); v.destroy(); }); });

describe("the task tag adds the checkbox", () => {
  it("menu / phone bar: a paragraph, a bullet and a numbered item", () => {
    const e = open("給你可以\n\n- 買牛奶\n\n1. 交報告", 0);
    insertBlockTag(e.view, 0, "任務");
    insertBlockTag(e.view, e.text().indexOf("買牛奶"), "任務");
    insertBlockTag(e.view, e.text().indexOf("交報告"), "任務");
    expect(e.text()).toBe("- [ ] 給你可以 {任務}\n\n- [ ] 買牛奶 {任務}\n\n1. [ ] 交報告 {任務}");
  });

  it("is one undo step with the tag, and a selection tags and boxes every line", () => {
    const e = open("甲\n\n乙", 0);
    insertBlockTag(e.view, 0, "任務");
    expect(undoDepth(e.view.state)).toBe(1);
    undo(e.view);
    expect(e.text()).toBe("甲\n\n乙");
    insertBlockTags(e.view, 0, e.text().length, "任務");
    expect(e.text()).toBe("- [ ] 甲 {任務}\n\n- [ ] 乙 {任務}");
  });

  it("a heading or a quote takes no task tag at all (and says so); other tags never add a box", () => {
    const e = open("# 標題\n\n> 引用\n\n段落", 0);
    insertBlockTag(e.view, 0, "任務");
    insertBlockTag(e.view, e.text().indexOf("引用"), "任務");
    insertBlockTag(e.view, e.text().indexOf("段落"), "idea");
    expect(e.text()).toBe("# 標題\n\n> 引用\n\n段落 {idea}");
    expect(told).toEqual([{ refused: "heading" }, { refused: "quote" }]);
  });

  it("does nothing when the editor knows no task tag", () => {
    const e = open("段落", 0, null);
    insertBlockTag(e.view, 0, "任務");
    expect(e.text()).toBe("段落 {任務}");
  });

  it("the picker: {ta → task}", () => {
    const e = open("買牛奶 {ta", 7);
    pickTag(e.view, 5, "任務");
    expect(e.text()).toBe("- [ ] 買牛奶 {任務}");
  });

  it("typed: the box appears when the closing } is typed, and removing the tag keeps it", () => {
    const e = open("買牛奶 {任務", 7);
    e.view.dispatch({ changes: { from: 7, insert: "}" }, selection: { anchor: 8 }, userEvent: "input.type" });
    expect(e.text()).toBe("- [ ] 買牛奶 {任務}");
    e.view.dispatch({ changes: { from: e.text().indexOf(" {任務}"), to: e.text().length, insert: "" }, userEvent: "delete.backward" });
    expect(e.text()).toBe("- [ ] 買牛奶");
  });

  it("typed with an IME: nothing changes until the composition ends", () => {
    const e = open("買牛奶 {任務", 7);
    e.view.contentDOM.dispatchEvent(new Event("compositionstart"));
    e.view.dispatch({ changes: { from: 7, insert: "}" }, selection: { anchor: 8 }, userEvent: "input.type.compose" });
    expect(e.text()).toBe("買牛奶 {任務}");
    e.view.contentDOM.dispatchEvent(new Event("compositionend"));
    expect(e.text()).toBe("- [ ] 買牛奶 {任務}");
  });

  it("a pasted or loaded line that already has {任務} is not touched", () => {
    const e = open("", 0);
    e.view.dispatch({ changes: { from: 0, insert: "買牛奶 {任務}" }, userEvent: "input.paste" });
    expect(e.text()).toBe("買牛奶 {任務}");
  });
});

describe("a paragraph of several lines becomes one task per line", () => {
  const THREE = "買牛奶\n交報告\n讀第九章";
  const AFTER = "- [ ] 買牛奶 {任務}\n- [ ] 交報告 {任務}\n- [ ] 讀第九章 {任務}";

  it("menu / phone bar: the paragraph, one undo, and the person is told how many", () => {
    const e = open(THREE, 0);
    insertBlockTag(e.view, 0, "任務");
    expect(e.text()).toBe(AFTER);
    expect(told).toEqual([{ created: 3 }]);
    expect(undoDepth(e.view.state)).toBe(1);
    undo(e.view);
    expect(e.text()).toBe(THREE);
  });

  it("a selection over the lines gives the same text", () => {
    const e = open(THREE, 0);
    insertBlockTags(e.view, 0, e.text().length, "任務");
    expect(e.text()).toBe(AFTER);
  });

  it("typed: the closing } gives the same text", () => {
    const e = open("買牛奶\n交報告\n讀第九章 {任務", 0);
    const end = e.text().length;
    e.view.dispatch({ changes: { from: end, insert: "}" }, selection: { anchor: end + 1 }, userEvent: "input.type" });
    expect(e.text()).toBe(AFTER);
  });

  it("typed: the tag alone on a new last line gives each line above the tag, one undo", () => {
    const e = open("買牛奶\n交報告\n讀第九章\n{任務", 0);
    const end = e.text().length;
    e.view.dispatch({ changes: { from: end, insert: "}" }, selection: { anchor: end + 1 }, userEvent: "input.type" });
    expect(e.text()).toBe(AFTER);
    expect(told).toEqual([{ created: 3 }]);
    undo(e.view);
    expect(e.text()).toBe("買牛奶\n交報告\n讀第九章\n{任務");
  });

  it("the picker gives the same text", () => {
    const e = open("買牛奶\n交報告\n讀第九章 {ta", 16);
    pickTag(e.view, e.text().indexOf("{") + 1, "任務");
    expect(e.text()).toBe(AFTER);
  });

  it("a mixed selection: the lines, a list item and a single line each become what they should", () => {
    const e = open("甲\n乙\n\n- 丙\n\n丁", 0);
    insertBlockTags(e.view, 0, e.text().length, "任務");
    expect(e.text()).toBe("- [ ] 甲 {任務}\n- [ ] 乙 {任務}\n\n- [ ] 丙 {任務}\n\n- [ ] 丁 {任務}");
    expect(told).toEqual([{ created: 4 }]);
    undo(e.view);
    expect(e.text()).toBe("甲\n乙\n\n- 丙\n\n丁");
  });

  it("a selection with a heading skips the heading, tags the rest and says why", () => {
    const e = open("# 標題\n\n甲\n乙", 0);
    insertBlockTags(e.view, 0, e.text().length, "任務");
    expect(e.text()).toBe("# 標題\n\n- [ ] 甲 {任務}\n- [ ] 乙 {任務}");
    expect(told).toContainEqual({ refused: "heading" });
  });

  it("a typed } on a heading stays as typed and says why; the picker on a heading writes nothing", () => {
    const typed = open("# 標題 {任務", 0);
    typed.view.dispatch({ changes: { from: typed.text().length, insert: "}" }, userEvent: "input.type" });
    expect(typed.text()).toBe("# 標題 {任務}");
    expect(told).toEqual([{ refused: "heading" }]);
    told = [];
    const picked = open("# 標題 {ta", 8);
    pickTag(picked.view, picked.text().indexOf("{") + 1, "任務");
    expect(picked.text()).toBe("# 標題 {ta");
    expect(told).toEqual([{ refused: "heading" }]);
  });

  it("other tags and a single line say nothing", () => {
    const e = open("甲\n乙\n\n丙", 0);
    insertBlockTag(e.view, 0, "idea");
    insertBlockTag(e.view, e.text().indexOf("丙"), "任務");
    expect(e.text()).toBe("甲\n乙 {idea}\n\n- [ ] 丙 {任務}");
    expect(told).toEqual([]);
  });
});
