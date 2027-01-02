import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rewriteFunctionWords, type FunctionOfTag } from "./functionRewrite.js";
import { parseBlocks } from "./blocks.js";

// what the server passes: `task` / `todo` make a checkbox line a task, `review` / `複習` make any block a card
const words: FunctionOfTag = (block, written) => {
  const name = written.replace(/^#/, "").trim().toLowerCase();
  if (name === "review" || name === "複習") return "review";
  return block.checkbox && (name === "task" || name === "todo") ? "task" : null;
};
const rewrite = (text: string) => rewriteFunctionWords(text, words);

describe("rewriting `{task}` as `{{task}}`", () => {
  it.each([
    ["- [ ] 買牛奶 {task}\n", "- [ ] 買牛奶 {{task}}\n"],
    ["- [x] 買牛奶 {Todo}\n", "- [x] 買牛奶 {{task}}\n"],
    ["唸單字 {複習}\n", "唸單字 {{review}}\n"],
    ["- [ ] a {考點, task}\n", "- [ ] a {考點} {{task}}\n"],
    ["- [ ] a {task, 考點, 複習}\n", "- [ ] a {考點} {{task}} {{review}}\n"],
    ["- [ ] a {review} {{task}}\n", "- [ ] a {{review}} {{task}}\n"],
    ["- [ ] a {task} {{task}}\n", "- [ ] a {{task}}\n"],
    ["## 第九章 {review}\r\n內文\r\n", "## 第九章 {{review}}\r\n內文\r\n"],
  ])("%j", (before, after) => expect(rewrite(before)).toBe(after));

  it.each([
    "沒有核取方塊 {task}\n", "- [ ] 只是標籤 {考點}\n", "- [ ] 已經是新的 {{task}}\n", "```\n- [ ] a {task}\n```\n", "`- [ ] a {task}`\n",
    "> - [ ] 引用 {task}\n", "> 引用文字 {review}\n", "> 引用\n懶惰續行 {review}\n", "$$\n\\frac{review}\n$$\n", "- [ ] 跳脫 \\{task}\n", "{{date}} {abc}\n",
  ])("leaves %j", (text) => expect(rewrite(text)).toBeNull());

  it("property: only the counting words move; each block keeps its other tags and gains the functions; twice is once", () => {
    const entry = fc.constantFrom("task", "review", "複習", "考點", "a/b", "todo");
    const line = fc.record({
      lead: fc.constantFrom("", "- ", "- [ ] ", "- [x] ", "## ", "  - [ ] ", "> "),
      words: fc.constantFrom("買牛奶", "a", "`x {task}`", "{{date}}", "$x$"),
      tags: fc.array(entry, { maxLength: 3 }), tail: fc.constantFrom("", " {{task}}", " {{review}}"),
    }).map((l) => `${l.lead}${l.words}${l.tags.length ? ` {${l.tags.join(", ")}}` : ""}${l.tail}`);
    const bare = (text: string) => text.replace(/[ \t]*\{\{(task|review)\}\}|[ \t]*\{(?!\{)[^{}\n]*\}/g, "");
    fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 5 }), fc.constantFrom("\n", "\n\n"), (lines, gap) => {
      const before = lines.join(gap) + "\n";
      const after = rewrite(before);
      if (after === null) return;
      expect(bare(after)).toBe(bare(before));
      expect(rewrite(after)).toBeNull();
      const meaning = (text: string) => parseBlocks(text).map((b) => {
        const made = b.tags.flatMap((t) => words(b, t) ?? []);
        return [b.kind, b.checkbox?.checked, b.tags.filter((t) => !words(b, t)).sort(), [...new Set([...b.functions, ...made])].sort()];
      });
      expect(meaning(after)).toEqual(meaning(before));
    }), { numRuns: 500 });
  });
});
