// Property tests for the `$$` tidying of an AI's answer (lib/aiAnswerMath.ts). DB-free; seed and runs from PROPS_SEED / PROPS_RUNS.
//
// The rule: tidying must never leave the answer reading worse than as written. "Read" is the note's own parser (the app profile's
// remark chain): a link put after the answer is still a link when the text before it ends all its `$$` blocks.

import { describe, it, expect, vi } from "vitest";
import fc from "fast-check";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import rehypeStringify from "rehype-stringify";
import { drawnWikilinks } from "@onden/markdown";
import { ondenMarkdown } from "@onden/markdown/full";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";
import { aiAnswerMath } from "../../lib/aiAnswerMath";

// Each run parses the text a few times; a long PROPS_RUNS needs more than the default 5 s.
vi.setConfig({ testTimeout: 10 * 60_000 });
const fcOpts = { seed: PROPS_SEED, numRuns: PROPS_RUNS };
// The chain the AI panel draws an answer with (MarkdownRenderer, profile "published", KaTeX included): the red formulas on screen.
const pipeline = ondenMarkdown({ profile: "published" });
const drawing = unified().use(remarkParse).use(pipeline.remarkPlugins).use(remarkRehype, { allowDangerousHtml: true }).use(pipeline.rehypePlugins).use(rehypeStringify, { allowDangerousHtml: true });
const redFormulas = (markdown: string) => (String(drawing.processSync(markdown)).match(/class="katex-error"/g) ?? []).length;
const MARK = "AFTER-THE-ANSWER";
const endsItsBlocks = (text: string) => drawnWikilinks(`${text}\n\n[[${MARK}]]`).some((link) => link.body === MARK);

// Lines a model writes around a formula, badly and well: fences alone and with the formula, text that is or is not
// indented, quote marks, list items (numbered from 1 and not), code fences, prices.
const LINE = fc.constantFrom(
  "$$", "$$\\begin{aligned}", "$$a", "$$a &= b", "a &= b \\\\", "\\end{aligned}$$", "\\end{aligned}", "b$$", "b$$ 後面", "$$ x $$", "$$x$$ 後",
  "  $$", "   $$a", "  a &= b", "   b$$", "    $$x",
  "> $$", "> $$a", "> a &= b", "> b$$", "> 引言",
  "- 項目", "- $$a", "1. 步驟", "1. $$a", "10. $$ ", "2. $$", "   $$", "   $$\\begin{aligned}", "   \\end{aligned}$$",
  "說明 **x**", "說明 b$$", "", "", "```", "~~~", "`$$`", "$5 與 $10", "| a | $$x$$ |", "\t$$a", "\\[ a \\]",
);
const answer = fc.array(LINE, { minLength: 1, maxLength: 9 }).map((lines) => lines.join("\n"));

describe("aiAnswerMath", () => {
  it("is the same the second time", () => {
    fc.assert(fc.property(answer, (a) => {
      const once = aiAnswerMath(a);
      expect(aiAnswerMath(once)).toBe(once);
    }), fcOpts);
  });
  it("adds only `$`, `>` and spaces (a fence on a line of its own, a closing fence, the prefix of its container), and never changes a character of the answer", () => {
    fc.assert(fc.property(answer, (a) => {
      const squeeze = (t: string) => t.replace(/[\s$>]/g, "");
      expect(squeeze(aiAnswerMath(a))).toBe(squeeze(a));
    }), fcOpts);
  });
  it("gives back, as it is, a text with no `$$`", () => {
    fc.assert(fc.property(answer, (a) => {
      const plain = a.replace(/\$\$/g, "$ $");
      expect(aiAnswerMath(plain)).toBe(plain);
    }), fcOpts);
  });
  it("does not change what a code fence holds", () => {
    fc.assert(fc.property(answer, (a) => {
      const code = "```latex\n$$\\begin{aligned}\nx\n\\end{aligned}$$\n$$a\nb\n```\n\n";
      expect(aiAnswerMath(code + a).startsWith(code)).toBe(true);
    }), fcOpts);
  });
  it("reads no worse than as written: when the answer as written ends its blocks, tidied it does too", () => {
    fc.assert(fc.property(answer, (a) => {
      fc.pre(endsItsBlocks(a));
      expect(endsItsBlocks(aiAnswerMath(a))).toBe(true);
    }), fcOpts);
  });
  it("reads no worse at any point of an answer being written", () => {
    fc.assert(fc.property(answer, (a) => {
      for (let end = 1; end <= a.length; end++) {
        const part = a.slice(0, end);
        if (endsItsBlocks(part)) expect(endsItsBlocks(aiAnswerMath(part))).toBe(true);
      }
    }), { ...fcOpts, numRuns: Math.ceil(PROPS_RUNS / 4) });
  });
  // The panel draws the answer as it streams in. For every prefix of an answer made of formulas that are good TeX when finished
  // (written the way models write them), the formulas drawn red must not be more than as written. Counted on the page's own chain
  // (KaTeX's `.katex-error`), not on a stand-in link after the text.
  // No formula here has a blank line inside it, on purpose: a block that is not closed ends at its next blank line, so a prefix that stops
  // after a blank line inside a formula (`$$\begin{aligned}`, `x = 1`, an empty line, `y`) is drawn red where as written it was not (a known gap, only while
  // the answer is still coming in; PR #3029).
  const FORMULA = fc.constantFrom(
    "$$\\begin{aligned}\na &= b \\\\\n&= c\n\\end{aligned}$$", "$$\n\\begin{aligned}\na &= b\n\\end{aligned}\n$$", "$$x = \\alpha^2$$", "$$ x = 1 $$ 所以",
    "$$x = 1\n$$", "$$\nx = 1$$ 後面", "1. 步驟\n\n   $$\\begin{aligned}\n   a &= b\n   \\end{aligned}$$", "> $$\\begin{aligned}\n> a &= b\n> \\end{aligned}$$",
    "- $$\\begin{aligned}\n  a &= b\n  \\end{aligned}$$ 後", "$$\\begin{aligned}\na &= b\n\\end{aligned}$$ 其中 $x$",
  );
  const PROSE = fc.constantFrom("推導如下：", "所以 **粗體** 結尾", "第二步", "- 項目", "1. 項目");
  const GAP = fc.constantFrom("\n\n", "\n", "\n\n\n");
  const finishedAnswer = fc.array(fc.tuple(fc.oneof(FORMULA, PROSE), GAP), { minLength: 1, maxLength: 4 }).map((parts) => parts.map(([text, gap]) => text + gap).join(""));
  it("draws no more red formulas than as written, at any point of an answer being written", () => {
    fc.assert(fc.property(finishedAnswer, (a) => {
      for (let end = 1; end <= a.length; end++) {
        const part = a.slice(0, end);
        const tidied = aiAnswerMath(part);
        if (tidied !== part) expect(redFormulas(tidied), JSON.stringify(part)).toBeLessThanOrEqual(redFormulas(part));
      }
    }), { ...fcOpts, numRuns: Math.ceil(PROPS_RUNS / 4) });
  });

  // Blocks that are never closed, one after the other (a model that forgot the closing `$$` of several formulas).
  const UNIT = fc.tuple(
    fc.constantFrom("$$\\begin{aligned}", "$$a", "$$ b", "$$", "> $$a", "- $$a", "1. $$a", "  $$a"),
    fc.array(fc.constantFrom("x &= y", "y", "$$ 結尾 $$", "   z", "> w"), { maxLength: 2 }),
    fc.constantFrom("", "\n\n", "\n"),
    fc.constantFrom("", "文字", "| 1 | 2 |", "> 引言", "   縮排"),
  ).map(([opening, body, gap, after]) => [opening, ...body].join("\n") + (gap === "" ? "\n" : gap + "\n") + after + "\n");
  const FORGOTTEN = fc.tuple(fc.array(UNIT, { minLength: 2, maxLength: 4 }), fc.constantFrom("", "\n", "\n\n")).map(([units, end]) => units.join("") + end);
  it("a block known never to be closed gives the same result as reading it to the end (the shortcut changes nothing)", () => {
    fc.assert(fc.property(fc.oneof({ weight: 1, arbitrary: answer }, { weight: 3, arbitrary: FORGOTTEN }), (a) => {
      expect(aiAnswerMath(a), JSON.stringify(a)).toBe(aiAnswerMath(a, false));
    }), { ...fcOpts, numRuns: PROPS_RUNS * 5 });
  });
  it("is the same the second time, for blocks never closed one after the other", () => {
    fc.assert(fc.property(FORGOTTEN, (a) => {
      const once = aiAnswerMath(a);
      expect(aiAnswerMath(once)).toBe(once);
    }), { ...fcOpts, numRuns: PROPS_RUNS * 5 });
  });
});
