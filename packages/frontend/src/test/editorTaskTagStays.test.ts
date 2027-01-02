import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { history, undo } from "@codemirror/commands";
import { markdown as lang } from "@codemirror/lang-markdown";
import { parseBlocks } from "@onden/markdown";
import { blockTaskWords, editorBlocks } from "../lib/editorBlocks";
import { noteEditorCore } from "../lib/noteEditorCore";
import { PROPS_RUNS, PROPS_SEED } from "./helpers/propsConfig";

// Words typed after a task line's `{task}`, or on the line under it: the tag only counts at the end of the item's
// first paragraph, so the editor keeps it there. What counts is what the server's parser reads from the text.

const views: EditorView[] = [];
function open(doc: string, caret = doc.length) {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, selection: { anchor: caret }, extensions: [lang(), history(), editorBlocks, blockTaskWords.of(["task"])] }),
  });
  views.push(view);
  let at = caret;
  return {
    view,
    text: () => view.state.doc.toString(),
    /** One key at a time, at the caret. */
    type(words: string) {
      for (const ch of words) {
        const from = view.state.selection.main.head;
        view.dispatch({ changes: { from, insert: ch }, selection: { anchor: from + 1 }, userEvent: "input.type" });
      }
      at = view.state.selection.main.head;
      return at;
    },
    tasks: () => parseBlocks(view.state.doc.toString()).filter((b) => b.checkbox && b.tags.includes("task")),
  };
}
afterEach(() => { views.splice(0).forEach((v) => { v.dom.parentElement?.remove(); v.destroy(); }); });

const LINE = "- [ ] 交作業 {task}";

describe("a task line stays a task", () => {
  it.each(["明天", " 明天", " tomorrow.", " {重要}", " `碼`", " [[筆記]]"])("words typed after the tag: %j", (words) => {
    const e = open(LINE);
    e.type(words);
    expect(e.tasks()).toHaveLength(1);
    expect(e.text().startsWith("- [ ] 交作業")).toBe(true);
    expect(e.text().endsWith(" {task}")).toBe(true);
  });

  it.each(["記得附上封面", "  記得附上封面", "2026-12-31", "0912-345-678", "100", "->", "<!-- 備註 -->", "<div>", "[^1]: 出處", "- 買牛奶", "-5 分", "1. 第一"])(
    "a line under it leaves the tag on its line: %j", (words) => {
      const e = open(LINE);
      e.type("\n" + words);
      expect(e.text().split("\n")[0]).toBe(LINE);
      expect(e.text().endsWith(words.trimStart())).toBe(true);
      expect(e.tasks()).toHaveLength(1);
    });

  // 「先選 {{task}} 再打標題」: the line has no words yet, and the blank after its box (or bullet) is what makes it one.
  it.each(["- [ ] {{task}}", "- [ ] {task}", "  - [ ] {{task}}", "1. [ ] {{task}}", "- {{task}}", "- [ ] {{task}} "])("a title typed after the tag of an empty item keeps the marks' blank: %j", (doc) => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [lang(), editorBlocks, blockTaskWords.of(["task"])] }) });
    views.push(view);
    for (const ch of " 買 牛奶".trimStart()) {
      const from = view.state.selection.main.head;
      view.dispatch({ changes: { from, insert: ch }, selection: { anchor: from + 1 }, userEvent: "input.type" });
    }
    const tag = doc.trim().endsWith("{{task}}") ? "{{task}}" : "{task}";
    const lead = doc.slice(0, doc.indexOf(tag));
    expect(view.state.doc.toString()).toBe(`${lead}買 牛奶 ${tag}`);
    expect(view.state.selection.main.head).toBe(`${lead}買 牛奶`.length);
    expect(parseBlocks(view.state.doc.toString()).filter((b) => b.functions.includes("task") || b.tags.includes("task"))).toHaveLength(1);
  });

  it("a space typed first is not doubled", () => {
    const e = open("- [ ] {task}");
    e.type(" 買牛奶");
    expect(e.text()).toBe("- [ ] 買牛奶 {task}");
    expect(e.tasks()).toHaveLength(1);
  });

  it("a description is set apart by a blank line", () => {
    const e = open(LINE);
    e.type("\n記得附上封面");
    expect(e.text()).toBe(`${LINE}\n\n記得附上封面`);
  });

  it("taking the bullet off the next line does not hand it the task", () => {
    const e = open(`${LINE}\n- 下一件`);
    e.view.dispatch({ changes: { from: LINE.length + 1, to: LINE.length + 3 }, userEvent: "delete.forward" });
    expect(e.text()).toBe(`${LINE}\n\n下一件`);
    expect(e.tasks().map((t) => t.label)).toEqual(["交作業"]);
  });

  it("two carets: both task lines stay tasks", () => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const doc = `${LINE}\n- [ ] 讀書 {task}`;
    const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [editorBlocks, blockTaskWords.of(["task"])] }) });
    views.push(view);
    view.dispatch({ changes: [{ from: LINE.length, insert: "甲" }, { from: doc.length, insert: "乙" }], userEvent: "input.type" });
    expect(view.state.doc.toString()).toBe("- [ ] 交作業甲 {task}\n- [ ] 讀書乙 {task}");
  });

  it("whatever is typed after it, the person's words and the one tag are all still there", () => {
    const piece = fc.constantFrom("a", " ", "字", "\n", "-", "1.", "`", "*", "{x}", "#", "[[", "$$", "\\", ">", "<b>", "|", "^ab");
    fc.assert(fc.property(fc.array(piece, { minLength: 1, maxLength: 8 }), (pieces) => {
      const e = open(LINE);
      e.type(pieces.join(""));
      const chars = (text: string) => [...text.replace(/\s/g, "")].sort().join("");
      expect(chars(e.text())).toBe(chars(LINE + pieces.join("")));
      expect(e.text().split("{task}")).toHaveLength(2);
    }), { seed: PROPS_SEED, numRuns: Math.min(PROPS_RUNS, 200) });
  });

  it("one undo takes back the words and the move together", () => {
    const e = open(LINE);
    e.view.dispatch({ changes: { from: LINE.length, insert: " 明天\n帶筆電" }, userEvent: "input.paste" });
    expect(e.text()).toBe("- [ ] 交作業 明天 {task}\n\n帶筆電");
    undo(e.view);
    expect(e.text()).toBe(LINE);
  });

  it.each([
    ["Delete across the blank line", "\n\n", LINE.length, LINE.length + 2, "delete.forward"],
    ["the next item's line break alone", "\n- ", LINE.length, LINE.length + 1, "delete.backward"],
  ])("a line is not joined onto it: %s", (_name, gap, from, to, userEvent) => {
    const e = open(`${LINE}${gap}帶筆電`);
    e.view.dispatch({ changes: { from, to }, userEvent });
    expect(e.text()).toBe(`${LINE}${gap}帶筆電`);
    expect(e.view.state.selection.main.head).toBe(LINE.length);
  });

  it("deleting the next item's line break and bullet takes only the bullet", () => {
    const e = open(`${LINE}\n- 帶筆電`);
    e.view.dispatch({ changes: { from: LINE.length, to: LINE.length + 3 }, userEvent: "delete.forward" });
    expect(e.text()).toBe(`${LINE}\n\n帶筆電`);
    expect(e.tasks().map((t) => t.label)).toEqual(["交作業"]);
  });

  it("typing over the line break writes on the next line", () => {
    const e = open(`${LINE}\n\n帶筆電`);
    e.view.dispatch({ changes: { from: LINE.length, to: LINE.length + 2, insert: "和" }, userEvent: "input.type" });
    expect(e.text()).toBe(`${LINE}\n\n和帶筆電`);
    expect(e.view.state.selection.main.head).toBe(`${LINE}\n\n和`.length);
  });

  it("another edit's text, undo, and tags of other kinds are left alone", () => {
    const remote = open(LINE);
    remote.view.dispatch({ changes: { from: LINE.length, insert: " 明天" } });
    expect(remote.text()).toBe(`${LINE} 明天`);
    const other = open("- [ ] 讀書 {idea}");
    other.type(" 明天");
    expect(other.text()).toBe("- [ ] 讀書 {idea} 明天");
    // Already written mid-line: the person's text, not a tag that was in place.
    const mid = open("- [ ] 看 {task} 的說明");
    mid.type("。");
    expect(mid.text()).toBe("- [ ] 看 {task} 的說明。");
  });

  it("nothing moves while an IME composes; it does when the composition ends", () => {
    const e = open(LINE);
    e.view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart"));
    e.type("ㄇㄧㄥˊ");
    expect(e.text()).toBe(`${LINE}ㄇㄧㄥˊ`);
    e.view.dispatch({ changes: { from: LINE.length, to: e.view.state.doc.length, insert: "明" }, selection: { anchor: LINE.length + 1 }, userEvent: "input.type.compose" });
    e.view.contentDOM.dispatchEvent(new CompositionEvent("compositionend"));
    expect(e.text()).toBe("- [ ] 交作業明 {task}");
    expect(e.view.state.selection.main.head).toBe("- [ ] 交作業明".length);
  });
});

// Chrome on Android: CodeMirror reads input through an EditContext, whose composition events never reach the editor's
// DOM. What it does there, as far as the editor's state can tell: the composing counter is up while the IME writes,
// the first edit is marked `input.type.compose.start`, the rest `input.type.compose`, and the end is an event on the
// context (or nothing, when CodeMirror itself decides the composition is over).
function editContextIme(view: EditorView) {
  const context = new EventTarget();
  (view.contentDOM as unknown as { editContext: EventTarget }).editContext = context;
  const input = (view as unknown as { inputState: { composing: number } }).inputState;
  let first = true;
  return {
    /** The IME's text so far, replacing `from`..`to` (the composition's range, or the selection it starts on). */
    write(from: number, to: number, text: string) {
      input.composing = Math.max(input.composing, 0) + 1;
      view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: first ? "input.type.compose.start" : "input.type.compose" });
      first = false;
    },
    async end(event = true) {
      input.composing = -1;
      if (event) context.dispatchEvent(new Event("compositionend"));
      else view.dispatch({ selection: view.state.selection });
      await Promise.resolve();
    },
  };
}

describe("an IME through an EditContext", () => {
  it("typing at the end of a task line: the tag holds still until the candidate is chosen", async () => {
    const e = open(LINE);
    const ime = editContextIme(e.view);
    ime.write(LINE.length, LINE.length, "ㄇ");
    ime.write(LINE.length, LINE.length + 1, "ㄇㄧ");
    expect(e.text()).toBe(`${LINE}ㄇㄧ`);
    ime.write(LINE.length, LINE.length + 2, "明");
    await ime.end();
    expect(e.text()).toBe("- [ ] 交作業明 {task}");
    expect(e.tasks()).toHaveLength(1);
  });

  it("a composition CodeMirror ends without an event lets go of the tag too", async () => {
    const e = open(LINE);
    const ime = editContextIme(e.view);
    ime.write(LINE.length, LINE.length, "tomo");
    await ime.end(false);
    expect(e.text()).toBe("- [ ] 交作業tomo {task}");
  });

  it("starting on a selection from the task line into the next paragraph keeps the task and a line break", async () => {
    const doc = `${LINE}\n\n附上封面`;
    const e = open(doc);
    const ime = editContextIme(e.view);
    ime.write(LINE.length, LINE.length + 2, "ㄇ");
    ime.write(LINE.length, LINE.length + 1, "ㄇㄧ");
    expect(e.text()).toBe(`${LINE}ㄇㄧ附上封面`);
    ime.write(LINE.length, LINE.length + 2, "明");
    await ime.end();
    expect(e.text()).toBe(`${LINE}\n\n明附上封面`);
    expect(e.tasks()).toHaveLength(1);
  });
});

describe("a selection from the task line's end over whole paragraphs", () => {
  const DOC = `${LINE}\n\n第一段要刪\n\n第二段要刪\n\n留下這段`;
  const to = DOC.indexOf("留下這段");
  it.each([["delete.forward", ""], ["delete.cut", ""], ["input.type", "和"], ["input.paste", "貼上的"]])("%s takes the paragraphs, the task line keeps its line break", (userEvent, insert) => {
    const e = open(DOC);
    e.view.dispatch({ changes: { from: LINE.length, to, insert }, userEvent });
    expect(e.text()).toBe(`${LINE}\n\n${insert}留下這段`);
    expect(e.tasks()).toHaveLength(1);
  });
});

describe("Enter just before the task's icon", () => {
  it.each([[LINE, `${LINE}\n- `], ["- [ ] 交作業\n  記得 {task}", "- [ ] 交作業\n  記得 {task}"]])("the tag stays on its line: %j", (doc, kept) => {
    const parent = document.createElement("div");
    document.body.append(parent);
    const view = new EditorView({
      parent,
      state: EditorState.create({ doc, selection: { anchor: doc.indexOf(" {task}") }, extensions: [noteEditorCore({ embeds: () => ({}) as never, taskWords: ["task"] })] }),
    });
    views.push(view);
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(view.state.doc.toString().startsWith(kept)).toBe(true);
    expect(parseBlocks(view.state.doc.toString()).filter((b) => b.tags.includes("task"))).toHaveLength(1);
  });
});
