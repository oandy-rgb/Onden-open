import { describe, expect, it } from "vitest";
import { taskBoxEdit } from "./taskBox.js";
import { taskStatusBox, withTaskBoxes } from "./sharedContract.js";

/** The paragraph at `offset` with taskBoxEdit's edit applied, or unchanged. */
const withTaskBox = (markdown: string, offset: number): string => {
  const edit = taskBoxEdit(markdown, offset);
  return edit && "markdown" in edit ? edit.markdown : markdown;
};

const box = (md: string, needle = "text") => withTaskBox(md, md.indexOf(needle));

describe("taskBoxEdit", () => {
  it("adds a box to a plain paragraph", () => expect(box("給你可以 text {task}")).toBe("- [ ] 給你可以 text {task}"));
  it("adds it after the marker of bullets and numbers, keeping indent", () => {
    expect(box("- text {task}")).toBe("- [ ] text {task}");
    expect(box("* text {task}")).toBe("* [ ] text {task}");
    expect(box("1. text {task}")).toBe("1. [ ] text {task}");
    expect(box("- a\n  - text {task}")).toBe("- a\n  - [ ] text {task}");
  });
  it("keeps a quote prefix on a list item", () => expect(box("> - text {task}")).toBe("> - [ ] text {task}"));
  it("leaves headings, tables, code and quotes alone", () => {
    for (const md of ["# text {task}", "| text {task} |\n| - |", "```\ntext {task}\n```", "> text {task}", "> first\n> text {task}"]) {
      expect(box(md)).toBe(md);
    }
  });
  it("leaves a boxed line alone and is idempotent", () => {
    expect(box("- [x] text {task}")).toBe("- [x] text {task}");
    const once = box("text {task}");
    expect(withTaskBox(once, once.indexOf("text"))).toBe(once);
    expect(taskBoxEdit("- [ ] text {task}", 8)).toBeNull();
  });
});

describe("a paragraph of several lines: one task per line", () => {
  it("boxes and tags every line", () => {
    expect(box("買牛奶\n交報告\n讀第九章 {task}", "買")).toBe("- [ ] 買牛奶 {task}\n- [ ] 交報告 {task}\n- [ ] 讀第九章 {task}");
    expect(taskBoxEdit("a\nb\nc {task}", 0)).toMatchObject({ tasks: 3 });
  });
  it("works from any line of the paragraph, and gives the same result", () => {
    const md = "甲\n乙 {task}";
    for (const needle of ["甲", "乙"]) expect(box(md, needle)).toBe("- [ ] 甲 {task}\n- [ ] 乙 {task}");
  });
  it("copies the paragraph's other tags to each line", () => expect(box("a\nb {idea, task}", "a")).toBe("- [ ] a {idea, task}\n- [ ] b {idea, task}"));
  it("keeps full-width punctuation, trims line ends and starts, handles \\r\\n", () => {
    expect(box("買牛奶，快！  \n  交報告：明天。 {task}", "買")).toBe("- [ ] 買牛奶，快！ {task}\n- [ ] 交報告：明天。 {task}");
    expect(box("a\r\nb {task}", "a")).toBe("- [ ] a {task}\r\n- [ ] b {task}");
  });
  it("keeps the indent on every line", () => {
    expect(box("  a\n  b {task}", "a")).toBe("  - [ ] a {task}\n  - [ ] b {task}");
  });
  it("leaves other blocks around it alone", () => {
    expect(box("前\n\n- x\n\n一\n二 {task}\n\n後", "一")).toBe("前\n\n- x\n\n- [ ] 一 {task}\n- [ ] 二 {task}\n\n後");
  });
  it("is idempotent: boxed lines are lists, not a paragraph", () => {
    const once = box("a\nb {task}", "a");
    expect(withTaskBox(once, once.indexOf("a"))).toBe(once);
    expect(taskBoxEdit(once, once.indexOf("b"))).toBeNull();
  });
  it("a last line with only the tag: every line above takes it and the tag line goes", () => {
    expect(box("買牛奶\n交報告\n{task}", "買")).toBe("- [ ] 買牛奶 {task}\n- [ ] 交報告 {task}");
    expect(taskBoxEdit("買牛奶\n交報告\n{task}", 0)).toMatchObject({ tasks: 2 });
    expect(box("first\n{task}", "first")).toBe("- [ ] first {task}");
    expect(box("a\r\nb\r\n{idea, task}", "a")).toBe("- [ ] a {idea, task}\r\n- [ ] b {idea, task}");
    expect(box("  a\n  {task}", "a")).toBe("  - [ ] a {task}");
  });
  it("a line that already starts with a box gets only the list mark", () => {
    expect(box("[ ] 買牛奶\n交報告 {task}", "交")).toBe("- [ ] 買牛奶 {task}\n- [ ] 交報告 {task}");
    expect(box("a\n[x] b {task}", "a")).toBe("- [ ] a {task}\n- [x] b {task}");
  });
  it("a several-line paragraph with no tag takes nothing", () => expect(taskBoxEdit("a\nb", 0)).toBeNull());
});

describe("what cannot become a task", () => {
  it("a heading and a quote are refused, not silently skipped", () => {
    expect(taskBoxEdit("# h {task}", 2)).toEqual({ refused: "heading" });
    expect(taskBoxEdit("> q {task}", 3)).toEqual({ refused: "quote" });
  });
  it("what can, a table and code are not refused", () => {
    for (const md of ["a {task}", "- a {task}", "x\ny {task}"]) expect(taskBoxEdit(md, 0)).not.toHaveProperty("refused");
    expect(taskBoxEdit("```\nc\n```", 5)).toBeNull();
  });
});

describe("the box a task line shows is its task's status (§2.14 甲)", () => {
  it("done ticks, every other open status unticks, cancelled and no task leave the written box", () => {
    expect([taskStatusBox("done"), taskStatusBox("todo"), taskStatusBox("doing"), taskStatusBox("waiting")]).toEqual([true, false, false, false]);
    expect([taskStatusBox("cancelled"), taskStatusBox(null), taskStatusBox(undefined)]).toEqual([null, null, null]);
  });
  it("rewrites only the box character, keeping every offset", () => {
    const md = "- [x] milk {task}\n- [ ] eggs {task}\n- [X] bread\n";
    const out = withTaskBoxes(md, [{ at: 3, checked: false }, { at: 21, checked: true }]);
    expect(out).toBe("- [ ] milk {task}\n- [x] eggs {task}\n- [X] bread\n");
    expect(out.length).toBe(md.length);
    expect(withTaskBoxes(md, [{ at: 3, checked: true }])).toBe(md); // already showing it
  });
  it("leaves a place that is no box as it is", () => {
    expect(withTaskBoxes("- milk", [{ at: 2, checked: true }])).toBe("- milk");
  });
});
