// The note editor and `{{function}}`: the icon it shows as, the box a typed `{{task}}` gives its line, full-width
// braces written half-width, and the list `{{` opens.
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Check } from "lucide-react";
import { blockCardsOff, blockTaskWords, editorBlocks } from "../lib/editorBlocks";
import { applyCompletion, detectPopupTrigger, getCompletions, type FunctionItem } from "../lib/editorCompletion";

const views: EditorView[] = [];
afterEach(() => { views.splice(0).forEach((v) => { v.dom.parentElement?.remove(); v.destroy(); }); });

function editor(doc: string, at = doc.length, off: { tasks?: boolean; cards?: boolean } = {}): EditorView {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({ parent, state: EditorState.create({ doc, selection: { anchor: at }, extensions: [editorBlocks, blockTaskWords.of(off.tasks ? [] : ["task"]), blockCardsOff.of(!!off.cards)] }) });
  views.push(view);
  return view;
}
const type = (view: EditorView, text: string) => {
  for (const ch of text) {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: ch }, selection: { anchor: at + ch.length }, userEvent: "input.type" });
  }
};
const icons = (view: EditorView) => [...view.dom.querySelectorAll(".cm-block-task-icon")].map((i) => i.getAttribute("aria-label"));

describe("{{function}} in the editor", () => {
  it("shows as the function's icon, not as a tag chip", () => {
    const view = editor("- [ ] a {{task}}\n\nb {{review}}\n\nplain", "- [ ] a {{task}}\n\nb {{review}}\n\nplain".length);
    expect(icons(view)).toEqual(["Task", "Review"]);
    expect(view.dom.querySelector(".cm-block-tag")).toBeNull();
  });

  it("with its module off a function reads as written", () => {
    const doc = "- [ ] a {{task}}\n\nb {{review}}\n\nplain";
    const view = editor(doc, doc.length, { tasks: true, cards: true });
    expect(icons(view)).toEqual([]);
    expect(view.dom.textContent).toContain("{{task}}");
    expect(view.dom.textContent).toContain("{{review}}");
  });

  it("a typed {{task}} gives its line a box and keeps every brace", () => {
    const view = editor("買牛奶 ");
    type(view, "{{task}}");
    expect(view.state.doc.toString()).toBe("- [ ] 買牛奶 {{task}}");
  });

  it("full-width braces of a function become half-width; others stay", () => {
    const view = editor("- [ ] 甲 ");
    type(view, "｛｛task｝｝");
    expect(view.state.doc.toString()).toBe("- [ ] 甲 {{task}}");
    const other = editor("乙 ");
    type(other, "｛｛abc｝｝ ｛丙｝");
    expect(other.state.doc.toString()).toBe("乙 ｛｛abc｝｝ ｛丙｝");
  });

  it("a typed full-width ｛｛task｝｝ on a plain paragraph gives its line a box too", () => {
    for (const mark of ["｛｛任務｝｝", "｛｛task｝｝"]) {
      const view = editor("全形 ");
      type(view, mark);
      expect(view.state.doc.toString(), mark).toBe(`- [ ] 全形 ${mark.replace(/｛/g, "{").replace(/｝/g, "}")}`);
    }
  });

  it("`{{` asks for a function, `{` for a topic", () => {
    expect(detectPopupTrigger("甲 {{")).toMatchObject({ type: "blockfn", query: "" });
    expect(detectPopupTrigger("甲 ｛｛任")).toMatchObject({ type: "blockfn", query: "任" });
    expect(detectPopupTrigger("甲 {考")).toMatchObject({ type: "blocktag", query: "考" });
    expect(detectPopupTrigger("甲 \\{{")).toBeNull();
    const functions: FunctionItem[] = [{ __fn: "task", title: "Tasks", Icon: Check }, { __fn: "review", title: "Review", Icon: Check }];
    const offered = (query: string) => getCompletions({ type: "blockfn", query }, { nodes: [], tags: [], attrClassTags: [], canSetAttr: false, canInsertPage: false, canCreateNote: false, functions })
      .map((item) => (item as FunctionItem).__fn);
    expect(offered("")).toEqual(["task", "review"]);
    expect(offered("複")).toEqual(["review"]);
    expect(offered("date")).toEqual([]);
  });

  it("choosing a function writes its English name and the closing braces that are missing", () => {
    for (const [doc, caret] of [["甲 {{", 4], ["甲 {{}}", 4], ["甲 {{ta}", 6]] as const) {
      const view = editor(doc, caret);
      applyCompletion(view, { type: "blockfn", triggerStart: 4 }, { __fn: "task", title: "Tasks", Icon: Check });
      expect(view.state.doc.toString().replace("- [ ] ", ""), doc).toBe("甲 {{task}}");
    }
  });
});
