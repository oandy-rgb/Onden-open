// patches/hast-util-raw+9.2.2.patch: hast-util-raw hands parse5 the start tag
// and the text directly, past the tokenizer callback that clears parse5's
// "skip the newline right after <pre>" flag. That rule is about HTML source;
// a hast text node has no such newline, so without the patch the blank first
// line of a code block or a $$ block is missing from the page.

import { describe, it, expect } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import rehypeRaw from "rehype-raw";
import rehypeStringify from "rehype-stringify";
import { ondenMarkdown } from "./full.js";

function render(profile: "app" | "published", text: string): string {
  const md = ondenMarkdown({ profile, math: false, wikilinkHref: () => "" });
  return String(unified().use(remarkParse).use(md.remarkPlugins).use(remarkRehype, md.remarkRehypeOptions).use(md.rehypePlugins).use(rehypeStringify).processSync(md.prepare(text)));
}
const raw = (html: string) =>
  String(unified().use(remarkParse).use(remarkRehype, { allowDangerousHtml: true }).use(rehypeRaw).use(rehypeStringify).processSync(html));

describe("a code block keeps its blank first line", () => {
  it.each(["app", "published"] as const)("%s", (profile) => {
    expect(render(profile, "```\n\nfoo\n```")).toMatch(/<code[^>]*>\nfoo\n<\/code>/);
  });

  it("through the raw-HTML pass alone", () => {
    expect(raw("```\n\nfoo\n```")).toBe("<pre><code>\nfoo\n</code></pre>");
  });

  it("while the newline after a <pre> written as HTML is still dropped", () => {
    expect(raw("<pre>\nfoo</pre>")).toBe("<pre>foo</pre>");
  });
});
