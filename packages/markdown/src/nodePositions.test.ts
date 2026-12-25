// The GFM autolinker rewrites text it finds a bare URL or address in (where the tokenizer did not take it: after
// full-width punctuation, inside an unclosed `[`), and the nodes it makes carry no position. Every reader of the
// drawn tree goes by positions.

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import { ondenMarkdown } from "./full.js";
import { remarkNodePositions } from "./remarkNodePositions.js";
import { PROPS_RUNS, PROPS_SEED } from "./test/helpers/propsConfig.js";

function draw(markdown: string, anchors: ReadonlyArray<{ id: string; from: number; to: number }> = [], profile: "app" | "published" = "published"): string {
  const md = ondenMarkdown({ profile, blockAnchors: anchors });
  const processor = unified().use(remarkParse).use(md.remarkPlugins).use(remarkRehype, md.remarkRehypeOptions).use(md.rehypePlugins).use(rehypeStringify);
  return String(processor.processSync(md.prepare(markdown)));
}

describe("bare URLs the autolinker finds after parsing", () => {
  it.each([
    "官網：www.example.com {待辦}",
    "[來源 https://a.com] {閱讀}",
    "- 官網：www.example.com {待辦}",
    "> [!note] 官網：www.example.com {待辦}",
    "## 官網：www.example.com {待辦}",
    "官網：a@example.com {待辦}",
    "官網：www.example.com\\_x &amp; http://a.com {待辦}",
    "官網：www.example.com\n第二行 {待辦}",
  ])("draws %j, with the tag mark hidden and the link kept", (markdown) => {
    const html = draw(markdown);
    expect(html).toContain("data-block-tags");
    expect(html).not.toContain("{");
    expect(html).toContain("<a ");
  });

  it.each([
    "## 官網：www.example.com\n\n```js\nf() {\n}\n```",
    "# ::www.",
    "# ：www.a.com\n\nkey:: v",
    "官網：www.example.com\nkey:: v\n---",
  ])("draws %j", (markdown) => {
    expect(() => draw(markdown)).not.toThrow();
    expect(() => draw(markdown, [{ id: "a", from: 0, to: markdown.length }], "app")).not.toThrow();
  });

  it("draws any text (random pieces around bare URLs)", () => {
    const piece = fc.constantFrom(
      "www.", "www.a.com", "https://a.com", "http://", "a@b.com", "@", "：", "（", "。", ".", "_", "~", "~~", "*", "**", "`", "$", "$$", "\\",
      "&amp;", "&#123;", "[", "]", "(", ")", "![", "[[", "]]", "<", "{", "}", "{t}", "^id", "#", "# ", "## ", "> ", "> [!note] ", "- ", "- [ ] ",
      "1. ", "|", "---", "===", "```", "::", "key:: ", "字", "a", " ", "  ", "\n", "\n\n",
    );
    const text = fc.array(piece, { minLength: 1, maxLength: 24 }).map((p) => p.join(""));
    fc.assert(fc.property(text, fc.nat(), fc.boolean(), (markdown, from, app) => {
      const at = from % (markdown.length + 1);
      draw(markdown, [{ id: "a", from: 0, to: markdown.length }, { id: "b", from: at, to: markdown.length }], app ? "app" : "published");
    }), { numRuns: Math.max(PROPS_RUNS, 1500), seed: PROPS_SEED });
  }, 120_000);
});

// The words drawn, not only that drawing does not throw: a position on the wrong line makes the reader that hides
// `key:: value` lines hide the line with the link instead.
const words = (html: string) => html.replace(/<[^>]*>/g, "");

describe("the words drawn around a `key::` line", () => {
  it.each([
    ['&quot;官網&quot;：www.a.com\nowner:: "x"\n後面', ['"官網"：', "www.a.com", "後面"]],
    ["甲 &lt; 乙：www.a.com 見\n中間的字\nowner:: 1 < 2", ["甲 &#x3C; 乙：", "www.a.com", "見", "中間的字"]],
    ['甲 &quot;乙：www.a.com 見\r\nowner:: "x"\r\n後面', ["www.a.com", "見", "後面"]],
  ])("keeps %j", (markdown, kept) => {
    const drawn = words(draw(markdown));
    for (const part of kept) expect(drawn).toContain(part);
    expect(drawn).not.toContain("owner::");
  });

});

// A character written as `&…;` can stand as written further along the same line: a position that lands there steps
// over the `{`, and the reader that hides tag marks no longer finds it.
describe("a character written as `&…;` before a bare URL", () => {
  it.each([
    ["甲 &gt; 乙：www.a.com -> 丙 {todo}", ["甲", "www.a.com", "丙"]],
    ['&quot;官網&quot;：www.a.com "x" {todo}', ["官網", "www.a.com", '"x"']],
    ["甲&#125;：www.a.com {todo}", ["甲}：", "www.a.com"]],
    ["甲 {a}\n乙&#125;www.a.com 見 {b}", ["甲", "乙}", "www.a.com", "見"]],
    ["甲&#10;乙：www.a.com 見\nowner:: x\n後面", ["甲", "乙：", "www.a.com", "見", "後面"]],
    ["甲 }www.a.com&no; 乙 {todo}", ["甲", "www.a.com", "乙"]],
    ["甲\0：www.a.com {todo}", ["甲", "www.a.com"]],
  ])("draws %j with the last mark hidden and every word", (markdown, kept) => {
    const drawn = words(draw(markdown));
    for (const part of kept) expect(drawn).toContain(part);
    // A mark that does not end its paragraph's last line is text.
    expect(drawn).not.toMatch(/\{(todo|b)\}|owner::/);
  });
});

// What the pipeline drew before positions were put back: it throws where a reader met a node without one.
function drawWithout(markdown: string): string | null {
  const md = ondenMarkdown({ profile: "published" });
  const plugins = md.remarkPlugins.filter((plugin) => plugin !== remarkNodePositions);
  const processor = unified().use(remarkParse).use(plugins).use(remarkRehype, md.remarkRehypeOptions).use(md.rehypePlugins).use(rehypeStringify);
  try {
    return String(processor.processSync(md.prepare(markdown)));
  } catch {
    return null;
  }
}

describe("against the drawing without the positions (random lines)", () => {
  const piece = fc.constantFrom(
    "www.a.com", "https://a.com", "a@b.com", "：", "（", "\0", "&quot;", "&lt;", "&gt;", "&amp;", "&#125;", "&#x6f;", "\\&gt;", "&no;",
    '"', "-> ", "< ", "& ", "o", "}", " ", "字",
  );
  const body = fc.array(piece, { maxLength: 8 }).map((p) => p.join(""));
  const line = fc.record({ prefix: fc.constantFrom("", "", "> ", "- "), body });
  // Blocks apart, the mark on each block's last line: a mark further up a paragraph is text, and a quote or list item
  // reads its first line only, so those are a block of one line.
  const block = fc.record({ key: fc.option(body, { nil: null }), lines: fc.array(line, { minLength: 1, maxLength: 3 }) });

  it("draws what was drawn before; where nothing was, every word and no tag mark", () => {
    fc.assert(fc.property(fc.array(block, { minLength: 1, maxLength: 3 }), (blocks) => {
      const marked: Array<{ head: string; tail: string }> = [];
      const markdown = blocks.map((b, i) => {
        const [{ prefix }] = b.lines as [{ prefix: string }];
        marked.push({ head: `頭${i}`, tail: `尾${i}` });
        const text = b.lines.map((l, j) => `${b.lines.length === 1 ? prefix : ""}${j === 0 ? `頭${i} ` : ""}${l.body.trimStart()}`).join("\n");
        return `${b.key === null ? "" : `owner:: v ${b.key}\n`}${text} 尾${i} {todo}`;
      }).join("\n\n");
      const html = draw(markdown);
      const drawn = words(html);
      const before = drawWithout(markdown);
      // Without the positions, a mark or a `key::` line inside the autolinker's pieces stayed (partly) as written.
      if (before !== null && blocks.every((b) => b.key === null) && !before.includes("{todo}")) expect(drawn).toBe(words(before));
      expect(drawn).not.toMatch(/\{todo\}|owner::/);
      for (const { head, tail } of marked) {
        expect(drawn).toContain(head);
        expect(drawn).toContain(tail);
      }
    }), { numRuns: Math.max(PROPS_RUNS, 3000), seed: PROPS_SEED });
  }, 120_000);
});

describe("the positions put back", () => {
  it("are the source spans of the pieces the autolinker made", () => {
    const markdown = "> 官網：www.a.com/\\_x\r\n> 見 {t}";
    const processor = unified().use(remarkParse).use(remarkGfm).use(remarkNodePositions);
    const tree = processor.runSync(processor.parse(markdown), markdown);
    const found: Array<[string, string, number]> = [];
    const walk = (node: { type: string; value?: string; children?: unknown[]; position?: { start: { offset?: number; line: number }; end: { offset?: number } } }) => {
      expect(node.position, node.type).toBeDefined();
      if (node.type === "text" || node.type === "link") {
        found.push([node.type, markdown.slice(node.position!.start.offset, node.position!.end.offset), node.position!.start.line]);
      }
      for (const child of node.children ?? []) walk(child as Parameters<typeof walk>[0]);
    };
    walk(tree as Parameters<typeof walk>[0]);
    expect(found.slice(0, 2)).toEqual([["text", "官網：", 1], ["link", "www.a.com/\\_x", 1]]);
  });
});
