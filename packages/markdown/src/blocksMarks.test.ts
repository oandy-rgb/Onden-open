// What ends a line as marks (blocks.ts markRun) and who reads it: the block's fields, the marks taken off a drawn page,
// where a heading's text ends, and adding a mark.
import { describe, expect, it } from "vitest";
import { addBlockTag, blockTagSlot, headingTextEnd, parseBlocks, parseLegacyBlocks, treeMarks } from "./blocks.js";
import { parserFor } from "./parsers.js";

type Tree = Parameters<typeof treeMarks>[0];
const tree = (markdown: string) => parserFor("blocks").parse(markdown) as Tree;

/** The marks a drawn page takes off, as [what is cut, its tags]. */
const cut = (markdown: string) => treeMarks(tree(markdown), markdown).tagMarks
  .map((m) => [markdown.slice(m.mark.from, m.mark.to), m.tags]);

describe("what a block says about its marks", () => {
  it("is written in braces, and gives where an old `^id` would have gone", () => {
    expect(parseBlocks("甲 {考點}")).toMatchObject([{ tagSource: "braces", idAt: { offset: "甲 {考點}".length, form: "inline" } }]);
  });

  it("an Obsidian `#tag ^id` block has no function", () => {
    expect(parseLegacyBlocks("甲 #考點 ^ab12")).toMatchObject([{ tagSource: "hashtags", tags: ["考點"], functions: [] }]);
  });

  it("a block with no mark has no function", () => {
    expect(blockTagSlot("甲", 0)).toMatchObject({ functions: [], tags: [], braces: null, run: null });
  });

  it("an escaped closing brace leaves the braces as words", () => {
    expect(parseBlocks("甲 {考點\\}")).toEqual([]);
  });
});

describe("the marks a drawn page takes off", () => {
  it("takes a tagged block's mark", () => {
    expect(cut("甲 {考點}")).toEqual([["{考點}", ["考點"]]]);
  });

  it("takes a later line of a quote too, without reading it as a tag", () => {
    const markdown = "> 第一行 {甲}\n> 第二行 {乙}";
    expect(cut(markdown)).toEqual([["{甲}", ["甲"]], ["{乙}", []]]);
    const paragraph = expect.objectContaining({ type: "paragraph" });
    expect(treeMarks(tree(markdown), markdown).tagMarks[1]).toEqual({ tags: [], mark: { from: markdown.indexOf("{乙}"), to: markdown.length }, target: paragraph, markIn: paragraph });
  });

  it("takes a function alone on a later line of a quote", () => {
    expect(cut("> 第一行\n> 第二行 {{task}}")).toEqual([["{{task}}", []]]);
  });

  it("leaves a set of numbers in a quote as written", () => {
    for (const set of ["{1}", "{1, 2}", "{12}"]) expect(cut(`> 第一行\n> A = ${set}`), set).toEqual([]);
  });

  it("takes a later line's mark when any of its names is not a number", () => {
    for (const set of ["{1, 甲}", "{a1}", "{1a}", "{abc}"]) expect(cut(`> 第一行\n> 乙 ${set}`), set).toEqual([[set, []]]);
  });
});

describe("where a heading's text ends", () => {
  const text = (markdown: string) => markdown.slice(0, headingTextEnd(markdown, tree(markdown).children[0] as Parameters<typeof headingTextEnd>[1]));

  it("comes before a tag and before a function", () => {
    expect(text("# 章 {考點}")).toBe("# 章");
    expect(text("# 章 {{task}}")).toBe("# 章");
    expect(text("# 章 {{task}} {考點}")).toBe("# 章");
  });

  it("keeps braces that say nothing", () => {
    expect(text("# 章 { }")).toBe("# 章 { }");
  });

  it("is the whole line of a heading with no mark", () => {
    expect(text("# 章")).toBe("# 章");
  });
});

describe("adding a mark", () => {
  it("does nothing where there is no block", () => {
    expect(addBlockTag("```\ncode\n```", 5, "考點")).toBeNull();
    expect(addBlockTag("```\ncode\n```", 5, "{{task}}")).toBeNull();
  });

  it("ignores spaces, braces and one leading # around the name", () => {
    expect(addBlockTag("甲", 0, " {{task}} ")).toBe("甲 {{task}}");
    expect(addBlockTag("甲", 0, " #考點 ")).toBe("甲 {考點}");
    expect(addBlockTag("甲", 0, "{考點}")).toBe("甲 {考點}");
  });

  it("refuses a name with a # inside it", () => {
    expect(addBlockTag("甲", 0, "C#")).toBeNull();
  });

  it("writes a function at its block, not at the end of the note", () => {
    expect(addBlockTag("甲\n\n乙", 0, "{{task}}")).toBe("甲 {{task}}\n\n乙");
  });
});
