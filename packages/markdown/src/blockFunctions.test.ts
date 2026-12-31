// `{{function}}` beside `{topic}` (blockFunctions.ts, blockId.ts trailingGroups): what is read, what stays text.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { addBlockTag, blockTagSlot, parseBlocks, splitTaggedParagraph } from "./blocks.js";
import { lineTrailerTags, withoutLineTrailers } from "./blockId.js";
import { renameBlockTags } from "./blockTags.js";
import { taskBoxEdit } from "./taskBox.js";

const read = (markdown: string) => parseBlocks(markdown).map((b) => ({ tags: b.tags, functions: b.functions }));

describe("{{function}}", () => {
  it("is read by its English or Chinese name, half or full width, never as a tag", () => {
    for (const mark of ["{{task}}", "{{任務}}", "{{ Task }}", "｛｛task｝｝", "｛｛任務｝｝"]) {
      expect(read(`- [ ] 買牛奶 ${mark}`), mark).toEqual([{ tags: [], functions: ["task"] }]);
    }
    expect(read("光合作用 {{複習}}")).toEqual([{ tags: [], functions: ["review"] }]);
    expect(read("## 第一章 {{review}}")).toEqual([{ tags: [], functions: ["review"] }]);
  });

  it("stands beside one topic `{…}`, in either order", () => {
    expect(read("甲 {考點} {{task}}")).toEqual([{ tags: ["考點"], functions: ["task"] }]);
    expect(read("甲 {{task}} {考點, 單字}")).toEqual([{ tags: ["考點", "單字"], functions: ["task"] }]);
    expect(read("甲 {{task}}{{review}}")).toEqual([{ tags: [], functions: ["task", "review"] }]);
  });

  it("an unknown name, a variable, code, an escape and a formula stay text", () => {
    for (const text of ["甲 {{abc}}", "日期 {{date}}", "甲 `{{task}}`", "甲 \\{{task}}", "甲 {{task}} 後面", "甲 {{{task}}}", "甲 {{task}", "```\n{{task}}\n```", "$$\n\\frac{{task}}\n$$"]) {
      expect(read(text), text).toEqual([]);
    }
    // what stands before an unknown mark is text with it
    expect(read("甲 {考點} {{abc}}")).toEqual([]);
  });

  it("is added, kept and cut like the other marks", () => {
    expect(addBlockTag("甲", 0, "{{task}}")).toBe("甲 {{task}}");
    expect(addBlockTag("甲 {考點}", 0, "{{task}}")).toBe("甲 {考點} {{task}}");
    expect(addBlockTag("甲 {{任務}}", 0, "{{task}}")).toBe("甲 {{任務}}");
    expect(addBlockTag("甲 {{task}}", 0, "考點")).toBe("甲 {考點} {{task}}");
    expect(withoutLineTrailers("買牛奶 {考點} {{task}} ^ab12\n範本 {{abc}}")).toBe("買牛奶\n範本 {{abc}}");
    expect(lineTrailerTags("甲 {考點} {{任務}}")).toEqual(["考點", "task"]);
    // CRLF line ends: the marks end before the `\r`, which stays
    expect(withoutLineTrailers("買牛奶 {考點}\r\n乙 {{task}}\r\n丙")).toBe("買牛奶\r\n乙\r\n丙");
    expect(lineTrailerTags("甲 {考點}\r\n乙 {{review}}\r\n")).toEqual(["考點", "review"]);
    expect(blockTagSlot("甲 {{task}}", 0)).toMatchObject({ braces: null, tags: [], functions: ["task"] });
    expect(splitTaggedParagraph("甲 {{task}}", 1)).toEqual({ at: 1, insert: "\n\n", caret: 3 });
  });

  it("a tag rename leaves it alone, whichever side it stands", () => {
    const rename = (written: string) => (written === "task" ? "改名" : null);
    expect(renameBlockTags("甲 {task} {{task}}\n\n乙 {{task}} {task}", rename)).toBe("甲 {改名} {{task}}\n\n乙 {{task}} {改名}");
  });

  it("a paragraph of several lines copies all its marks to each task line", () => {
    const edit = taskBoxEdit("甲\n乙 {考點} {{task}}", 0);
    expect(edit && "markdown" in edit && edit.markdown).toBe("- [ ] 甲 {考點} {{task}}\n- [ ] 乙 {考點} {{task}}");
  });

  it("property: `{task}` and `{{task}}` swapped anywhere leave the same blocks where they were", () => {
    const line = fc.record({
      lead: fc.constantFrom("", "- ", "- [ ] ", "- [x] ", "## ", "> "),
      words: fc.constantFrom("甲", "buy milk", "15:00 報告", "a $x$ b", "`code`"),
      topic: fc.constantFrom("", " {考點}"),
      marked: fc.boolean(),
    });
    fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 6 }), fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }), (lines, swap) => {
      const write = (fn: (i: number) => string) => lines.map((l, i) => `${l.lead}${l.words}${l.marked ? ` ${fn(i)}` : l.topic}`).join("\n\n");
      const shape = (md: string) => parseBlocks(md).filter((b) => b.functions.includes("task") || b.tags.includes("task"))
        .map((b) => ({ kind: b.kind, line: md.slice(0, b.start).split("\n").length, checked: b.checkbox?.checked, label: b.label }));
      expect(shape(write((i) => (swap[i] ? "{{task}}" : "{task}")))).toEqual(shape(write(() => "{task}")));
    }));
  });
});
