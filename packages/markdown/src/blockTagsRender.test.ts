// Block `{tag}` marks in the rendered page (remarkBlockId): cut from the
// text by the same reading as blocks.ts, the block tagged data-block-tags.
import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import { ondenMarkdown } from "./full.js";
import { bestRatio, MAX_RATIO } from "./linearTiming.testing.js";

function html(markdown: string, blockAnchors: Array<{ id: string; from: number; to: number }> = []): string {
  const md = ondenMarkdown({ profile: "published", blockAnchors });
  return String(unified().use(remarkParse).use(md.remarkPlugins).use(remarkRehype, md.remarkRehypeOptions)
    .use(md.rehypePlugins).use(rehypeStringify).processSync(md.prepare(markdown)));
}

describe("block {tag} marks in rendered output", () => {
  it("hides a task line's tag and tags the list item", () => {
    const out = html("- [ ] 編譯器作業 {task}\n");
    expect(out).not.toContain("{task}");
    expect(out).toContain('data-block-tags="task"');
    expect(out).toContain("編譯器作業");
    expect(out).not.toMatch(/編譯器作業\s+</);
  });

  it("hides the tags of a heading, a quote and a paragraph", () => {
    const out = html("## Title {a}\n\n> quoted {b}\n\nplain {c, d}\n");
    expect(out).not.toMatch(/\{[a-d, ]+\}/);
    expect(out).toContain('data-block-tags="a"');
    expect(out).toContain('data-block-tags="b"');
    expect(out).toContain('data-block-tags="c,d"');
  });

  it("hides the `{a, b}` and tags the block with its anchor's id", () => {
    const body = "para {a, b}\n";
    const out = html(body, [{ id: "pid", from: 0, to: body.length }]);
    expect(out).not.toContain("{a, b}");
    expect(out).toContain('data-block-tags="a,b"');
    expect(out).toContain('data-block-id="pid"');
    expect(html(body)).not.toContain("data-block-id");
  });

  it("a `^id` typed in the text is shown as text and makes the line no longer end with its tags", () => {
    const out = html("para {a, b} ^pid\n");
    expect(out).toContain("para {a, b} ^pid");
    expect(out).not.toContain("data-block-tags");
    expect(out).not.toContain("data-block-id");
  });

  it("keeps escaped, code, empty and key: value braces as written", () => {
    expect(html("keep \\{t\\}\n")).toContain("{t}");
    expect(html("run `x {t}`\n")).toContain("x {t}");
    expect(html("empty {}\n")).toContain("{}");
    expect(html("attr {k: v}\n")).toContain("{k: v}");
    expect(html("keep \\{t\\}\n")).not.toContain("data-block-tags");
    expect(html("attr {k: v}\n")).not.toContain("data-block-tags");
  });

  it.each([
    ["a link on the second line", "> 甲 {a}\n> 乙 [l](http://q.w) 尾 {b}\n"],
    ["plain lines", "> 甲 {a}\n> 尾 {b}\n"],
    ["only the first line", "> 甲 {a}\n> 乙 **粗** 尾\n"],
    ["only the last line", "> 甲 **粗**\n> 尾 {b}\n"],
    ["the middle of three lines", "> 甲 {a}\n> 乙 {b}\n> 丙 {a}\n"],
    ["a callout's two body lines", "> [!note]\n> 甲 {a}\n> 尾 {b}\n"],
    ["a later paragraph's first line", "> 甲\n>\n> 乙 {a}\n> 尾 {b}\n"],
    ["a list in a quote", "> - 甲 {a}\n>   乙 {b}\n"],
    ["a callout", "> [!quote] 題 {a}\n> 乙 [l](http://q.w)\n> 尾 {b}\n"],
  ])("shows no {tag} mark in a quote of several lines: %s", (_, body) => {
    const out = html(body);
    expect(out).not.toMatch(/\{[ab]\}/);
    expect(out).toContain(body.includes("甲") ? "甲" : "題");
    expect(out).toMatch(/[尾乙]/);
  });

  it("keeps a multi-line quote's text and line breaks, tagged by its first line only", () => {
    const out = html("> {a}\n> 乙 {x} 中\n> 尾 {b}\n");
    expect(out).toContain('data-block-tags="a"');
    expect(out).not.toContain('data-block-tags="b"');
    expect(out).toContain("<p>乙 {x} 中<br>\n尾</p>");
  });

  it("leaves a line's braces of numbers alone in a quote, where they are not the block's tags", () => {
    expect(html("> 集合\n> A = {1, 2}\n> 尾\n")).toContain("A = {1, 2}");
    expect(html("> 甲 {a}\n> A = {1, 2}\n")).toContain("A = {1, 2}");
    expect(html("> 甲\n> 記 {私人, 2026}\n")).not.toContain("私人");
  });

  it("takes time in proportion to a long quote's length", () => {
    const render = (lines: number) => {
      const body = "> 甲 {a}\n".repeat(lines);
      return () => void html(body);
    };
    expect(bestRatio(render(1500), render(6000)).ratio).toBeLessThan(MAX_RATIO);
  }, 60_000);
});
