import { describe, expect, it } from "vitest";
import { readerMarkdown, readerView, withoutHtmlComments } from "./readerMarkdown.js";
import { stripFrontmatter } from "./frontmatter.js";
import { noteSummary } from "./summary.js";
import { bestRatio, timed, CEILING_MS, FAST_MS, MAX_RATIO } from "./linearTiming.testing.js";
import { seedFrom } from "../../../scripts/lib/testSeed.mjs";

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
  it("does not lead a blank line where a real property block stood", () => {
    expect(readerMarkdown("---\ndescription: d\n---\nk:: v\nbody")).toBe("---\ndescription: d\n---\nbody");
    expect(readerMarkdown("---\na: 1\n---\nk:: v\nbody")).toBe("body");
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

describe("the property block", () => {
  const source = "---\nowner-note: SECRET\ndescription: Shown\ncover: SECRET\nlist:\n  - SECRET\n---\n\nBody words.\n";

  it("leaves only the site's two settings, and places still point at the same words", () => {
    const view = readerView(source);
    expect(view.markdown).toBe("---\ndescription: Shown\n---\n\nBody words.\n");
    expect(view.markdown.slice(view.offsetOf(source.indexOf("Body")))).toMatch(/^Body words\./);
    expect(readerMarkdown(view.markdown)).toBe(view.markdown);
  });

  it("keeps a second fenced block as words, however often it is read", () => {
    const once = readerMarkdown("---\nk: SECRET\n---\n---\nkept words\n---\n");
    expect(once).not.toContain("SECRET");
    expect(stripFrontmatter(readerMarkdown(once))).toContain("kept words");
  });
});

describe("the property block, other layouts", () => {
  const cases: Record<string, string> = {
    "layout A": "---\nstatus: draft\n<!--\ndescription: SECRET\n-->\n---\n\nBody.\n",
    "layout B": "---\ndescription: Shown <!-- SECRET\nmore: SECRET -->\n---\n\nBody.\n",
  };
  for (const [name, source] of Object.entries(cases)) {
    it(`carries the body only: ${name}`, () => {
      const view = readerView(source);
      expect(view.markdown).not.toContain("SECRET");
      expect(noteSummary(source, { maxLen: 280 })).not.toContain("SECRET");
      expect(view.markdown.slice(view.offsetOf(source.indexOf("Body")))).toMatch(/^Body\./);
    });
  }

  // Seeded: blocks of random fields, where a comment may open on any line and close on the same or a later one
  // inside the block. Words inside a comment were never sent before the block was cut down; they are not now.
  it("carries the body only, over random blocks", () => {
    let seed = seedFrom("READER_BLOCK_SEED") % 2 ** 31;
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
    const keys = ["description", "cover", "status", "Description", "tags", "note"];
    for (let round = 0; round < 3000; round++) {
      const lines: string[] = [];
      let open = false, n = 0;
      const word = () => (open ? `HID${n++}x` : `SEEN${n++}x`);
      for (let i = 0, count = 1 + rand(5); i < count; i++) {
        let line = rand(4) === 0 && open ? `${word()}` : `${keys[rand(keys.length)]}: ${word()}`;
        if (rand(3) === 0) { line += open ? " -->" : " <!--"; open = !open; line += ` ${word()}`; }
        if (rand(4) === 0 && open) { line += ` --> ${(open = false, word())}`; }
        lines.push(line);
      }
      if (open) lines.push("-->");
      const source = `---\n${lines.join("\n")}\n---\n\nBody ${round}.\n`;
      const view = readerView(source);
      expect(view.markdown, source).not.toMatch(/HID\d+x/);
      expect(readerView(view.markdown).markdown, source).toBe(view.markdown);
      expect(view.markdown.slice(view.offsetOf(source.indexOf("Body"))), source).toMatch(/^Body \d+\./);
    }
  });
});

describe("the site's settings", () => {
  it("keeps a cover only when its value holds a picture", () => {
    expect(readerMarkdown("---\ncover: https://example.com/c.png\n---\nBody")).toBe("Body");
    expect(readerMarkdown('---\ncover: "[[a.png]]"\n---\nBody')).toBe("Body");
    expect(readerMarkdown('---\ncover: "![](https://example.com/c.png)"\n---\nBody')).toBe('---\ncover: "![](https://example.com/c.png)"\n---\nBody');
  });
  it("cuts the same the second time", () => {
    const once = readerMarkdown("---\ndescription: []\n---\nBody");
    expect(readerMarkdown(once)).toBe(once);
  });
});
