import { describe, expect, it } from "vitest";
import { addBlockTag, parseBlocks } from "./blocks.js";

const tags = (markdown: string) => parseBlocks(markdown).flatMap((b) => b.tags);

describe("formulas hold no tags", () => {
  it.each([
    ["still being typed", "推導\n$$\n\\frac{a}{7}"],
    ["still being typed, after an empty line", "推導\n$$\n\\sum_{2}\n\n\\frac{a}{7}"],
    ["closed, with an empty line in it", "推導\n$$\n\\frac{a}{7}\n\nx_{2}\n$$\n"],
    ["in a quote", "> $$\n> x\n>\n> \\frac{a}{7}\n> $$"],
    ["in a list item", "- 推導\n\n  $$\n  x\n\n  \\frac{a}{7}"],
    ["in a heading's section", "## 式子\n\n$$\n\n\\frac{a}{7}"],
  ])("%s", (_name, markdown) => expect(tags(markdown)).toEqual([]));

  it("reads the tags around a closed formula", () => {
    expect(tags("前 {a}\n\n$$\n\\frac{x}{7}\n\n$$\n\n後 {b}\n\n$y$ 是 {c}")).toEqual(["a", "b", "c"]);
  });

  // Tags, tasks and cards below a `$$` that is open or closes somewhere unexpected are read as without the formula.
  it.each([
    ["closing on the last line of the formula", "$$\\begin{aligned}\na &= b\n\\end{aligned}$$"],
    ["a closing `$$` after text", "$$\nx = 1 $$"],
    ["a line that only starts with `$$`", "$$ 很貴"],
    ["typed halfway", "$$\n\\frac{a}{7}"],
    ["just opened", "$$"],
  ])("%s keeps the lines below", (_name, formula) => {
    const below = "\n\n- [ ] 交作業 {task}\n- [ ] 沒有空格{task}\n\n背這個 {review}";
    for (const later of ["", "\n\n$$\ny\n$$"]) expect(tags(formula + below + later)).toEqual(["task", "task", "review"]);
  });

  // A task line is a task, not a formula, even where its words look like LaTeX before the tag.
  it.each([
    ["a backslash word earlier in the line", "- [ ] 備份 C:\\Users 的 {甲}{task}", ["task"]],
    ["an underscore glued to the tag", "- [ ] 整理 old_{task}", ["task"]],
    ["a backslash word glued to the tag", "- [ ] 備份 C:\\Users{task}", ["task"]],
    ["a numbered task", "1. [ ] 整理 old_{task}", ["task"]],
  ])("under an open `$$`, a task line keeps its tag: %s", (_name, line, expected) => {
    expect(tags(`$$ 很貴\n\n${line}`)).toEqual(expected);
  });

  // The tag is on the task's second line: the block is still a task, whatever the line holding the braces starts with.
  it.each([
    ["an underscore glued to the tag", "- [ ] 整理\n  old_{task}"],
    ["a backslash word glued to the tag", "- [ ] 備份\n  C:\\Users{task}"],
    ["a numbered task", "1. [ ] 整理\n   old_{task}"],
    ["in a quote", "> - [ ] 整理\n>   old_{task}"],
  ])("under an open `$$`, a task written over two lines keeps its tag: %s", (_name, task) => {
    expect(tags(`$$ 很貴\n\n${task}`)).toEqual(["task"]);
  });

  it("after a command's argument, only more arguments count as the command's", () => {
    expect(tags("$$ 很貴\n\n\\textbf{粗} 的 {甲}{review}")).toEqual(["review"]);
    expect(tags("推導\n$$\n\\frac{a^{2}}{b}[c]{7}")).toEqual([]);
  });

  it("keeps a tag written after a formula, and a spaced one inside it", () => {
    expect(tags("$$\nx\n$$ {式}\n\n後 {b}")).toEqual(["式", "b"]);
    expect(addBlockTag("$$\nx\n$$", 0, "t")).toBe("$$\nx\n$$ {t}");
    expect(tags("$$\n\nx {t}\n\n$$")).toEqual(["t"]);
  });
});
