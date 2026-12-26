import { describe, expect, it } from "vitest";
import { readerMarkdown, readerView, withoutHtmlComments } from "./readerMarkdown.js";
import { stripFrontmatter } from "./frontmatter.js";
import { noteSummary } from "./summary.js";
import { bestRatio, timed, CEILING_MS, FAST_MS, MAX_RATIO } from "./linearTiming.testing.js";

const hidden: Record<string, string> = {
  "inline comment": "a <!-- SECRET --> b",
  "block comment": "<!-- SECRET -->\n\nshown",
  "block over blank lines": "<!--\n\nSECRET\n\n-->\n\nshown",
  "in a list item": "- <!-- SECRET --> shown",
  "in a quote": "> <!--\n> SECRET\n> -->\n> shown",
  "after a title": "# T\n<!-- SECRET -->",
  "never closed": "shown\n\n<!-- SECRET\n\nSECRET",
  "inside a tag": "<div><!-- SECRET --></div>",
  "a div's comment past a blank line": "<div>\n<!--\n\nSECRET -->\n",
  "after a code span": "`code` <!-- SECRET -->",
  "between two list items with a backtick each": "- a `\n- <!-- SECRET --> `",
  "frontmatter description": "---\ndescription: shown <!-- SECRET -->\n---\nbody",
  "attribute line": "key:: SECRET\nshown",
  "attribute line under text": "shown\nkey:: SECRET",
  "image alt text": "![<!-- SECRET -->](x.png)",
  "link title": "[x](u \"<!-- SECRET -->\")",
  "reference title": "[x][a]\n\n[a]: http://x \"<!-- SECRET -->\"",
  "reference image alt text": "![<!-- SECRET -->][a]\n\n[a]: http://x/y.png",
  "after math with a backtick": "cost $`$ <!-- SECRET --> `",
  "after a wikilink with a backtick": "[[a`b]] <!-- SECRET --> `",
  "nested too deep to parse": ">".repeat(8000) + " <!-- SECRET -->",
  "attribute line opening a comment": "key:: v <!--\nSECRET\n-->\nshown",
};

const kept: Record<string, string> = {
  "code span": "write `<!-- note -->` here",
  "fence": "```html\n<!-- note -->\nkey:: v\n```",
  "indented code": "text\n\n    <!-- note -->",
  "escaped": "\\<!-- note -->",
  "never closed inside a line": "a <!-- note",
  "a key line inside a code span": "`code\nkey:: v\ncode`",
  "a key line in math": "$$\nkey:: v\n$$",
  "a key line in raw HTML": "<pre>\nkey:: v\n</pre>",
  "a comment mark in math": "$a <!-- v --> b$",
  "a key in a sentence": "see [key:: v] and foo::bar and - key:: v",
};

describe("readerMarkdown", () => {
  for (const [name, source] of Object.entries(hidden)) {
    it(`hides: ${name}`, () => {
      expect(readerMarkdown(source)).not.toContain("SECRET");
      expect(noteSummary(source, { maxLen: 280 })).not.toContain("SECRET");
    });
  }
  for (const [name, source] of Object.entries(kept)) {
    it(`keeps: ${name}`, () => expect(readerMarkdown(source)).toBe(source));
  }
  it("keeps the words around what it cuts", () => {
    expect(readerMarkdown("one <!-- x --> two\nk:: v\nthree")).toBe("one  two\nthree");
  });
  it("an opener in an HTML attribute takes nothing past that HTML", () => {
    const rest = "\n\nVISIBLE\n\n```mermaid\nA --> B\n```\n\nEND";
    expect(readerMarkdown(`<a title="<!--">link</a>${rest}`)).toContain(rest.trim());
  });
  it("keeps a block's id when its attribute line goes", () => {
    expect(readerMarkdown("para\nkey:: v ^abc\n\nnext")).toBe("para ^abc\n\nnext");
  });
  it("cuts comments only from a value", () => {
    expect(withoutHtmlComments("a:: b <!-- x -->")).toBe("a:: b ");
  });
  // What is cut must not turn the words after it into frontmatter, which the site, feed and export drop.
  for (const [name, source] of Object.entries({
    "attribute line before a rule": "status:: done\n---\nFIRST\n\n---\n\nSECOND",
    "two attribute lines before a rule": "a:: 1\nb:: 2\n---\nFIRST\n\n---\n\nSECOND",
    "comment before a rule on its line": "<!-- x -->---\nFIRST\n\n---\n\nSECOND",
  })) {
    it(`keeps the shown words: ${name}`, () => {
      const view = readerView(source);
      expect(stripFrontmatter(view.markdown)).toContain("FIRST");
      expect(stripFrontmatter(view.markdown)).toContain("SECOND");
      expect(noteSummary(source, { maxLen: 280 })).toContain("FIRST");
      expect(view.markdown.slice(view.offsetOf(source.indexOf("FIRST")))).toMatch(/^FIRST/);
    });
  }
  it("keeps real frontmatter as it was", () => {
    expect(readerMarkdown("---\na: 1\n---\nk:: v\nbody")).toBe("---\na: 1\n---\nbody");
  });
  it("moves an offset with the text", () => {
    const source = "k:: v\na <!-- x --> target";
    const view = readerView(source);
    expect(view.markdown.slice(view.offsetOf(source.indexOf("target")))).toBe("target");
  });
  it("stays linear on runs of openers", () => {
    for (const body of [(n: number) => "a <!--".repeat(n / 6), (n: number) => "a <!--\n".repeat(n / 7), (n: number) => "x -->\n\n" + "a <!--".repeat(n / 6), (n: number) => "a <!-- b --> ".repeat(n / 13), (n: number) => " ".repeat(n / 2) + "<!--".repeat(n / 8) + "-->"]) {
      const big = body(32_000), small = body(8_000);
      if (timed(() => readerMarkdown(big)) < FAST_MS) continue;
      const { ratio, fastestBigMs } = bestRatio(() => readerMarkdown(small), () => readerMarkdown(big));
      if (fastestBigMs < FAST_MS) continue;
      expect(fastestBigMs).toBeLessThan(CEILING_MS);
      expect(ratio).toBeLessThan(MAX_RATIO);
    }
  }, 120_000);
});
