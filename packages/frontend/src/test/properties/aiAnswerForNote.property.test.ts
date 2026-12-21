// Property tests for 「放進筆記」 tidying an AI's answer (lib/aiAnswerForNote.ts). DB-free; seed and runs from PROPS_SEED / PROPS_RUNS.
//
// The rule: what the note holds after the answer is read, behind the tidied answer, no worse than behind the answer as written —
// whatever the answer and whatever follows. "Read" is the note's own parser (the exports' tree: GFM, math, wikilinks). The text
// after is ordinary Markdown; the answer is any line soup of what models write around formulas. There is no "only when the answer
// as written swallowed nothing" condition: where it swallowed, the tidied one may not swallow more.

import { describe, it, expect, vi } from "vitest";
import fc from "fast-check";
import { parseExportTree } from "@onden/markdown";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig";
import { aiAnswerForNote } from "../../lib/aiAnswerForNote";

// Each run parses the text a few times; a long PROPS_RUNS needs more than the default 5 s.
vi.setConfig({ testTimeout: 10 * 60_000 });
const fcOpts = { seed: PROPS_SEED, numRuns: PROPS_RUNS };
type Node = { type: string; value?: string; position?: { start: { offset?: number } }; children?: Node[] };

/** The nodes that start at or after `from`, as kinds, with the formula and code they hold (lists and items left out: the text after may join one). */
function blocksFrom(text: string, from: number): string[] {
  const lead = ".\n\n";
  const shape: string[] = [];
  const walk = (n: Node) => {
    if ((n.position?.start.offset ?? 0) >= from + lead.length && n.type !== "root" && n.type !== "list" && n.type !== "listItem") shape.push(/math|code|html/i.test(n.type) ? `${n.type}:${n.value ?? ""}` : n.type);
    n.children?.forEach(walk);
  };
  walk(parseExportTree(lead + text) as unknown as Node);
  return shape;
}
const endsInText = (t: string) => { const last = t.trimEnd().split("\n").pop() ?? ""; return last !== "" && !/^[ >]*\$*[ \t]*$/.test(last) && !/`{3}|~{3}/.test(last); };

// Lines a model writes around a formula, badly and well: fences alone and with the formula, text that is or is not
// indented, quote marks, list items (numbered from 1 and not), code fences, html, prices.
const LINE = fc.constantFrom(
  "$$", "$$\\begin{aligned}", "$$a", "$$a &= b", "a &= b \\\\", "\\end{aligned}$$", "\\end{aligned}", "b$$", "b$$ 後面", "$$ x $$", "$$x$$ 後",
  "  $$", "   $$a", "  a &= b", "   b$$", "    $$x",
  "> $$", "> $$a", "> a &= b", "> b$$", "> 引言",
  "- 項目", "- $$a", "1. 步驟", "1. $$a", "10. $$ ", "2. $$", "   $$", "   $$\\begin{aligned}", "   \\end{aligned}$$",
  "說明 **x**", "說明 b$$", "", "", "```", "~~~", "`$$`", "$5 與 $10", "| a | $$x$$ |", "\t$$a", "\\[ a \\]", "<div>", "</div>",
);
const answer = fc.array(LINE, { minLength: 1, maxLength: 9 }).map((lines) => lines.join("\n"));
// Ordinary Markdown the note may already hold after the place the answer goes in (not the list the implementation tries).
const AFTER = fc.constantFrom(
  "使用者後文 **t**", "# 使用者標題", "- 使用者項目\n- 二", "* 星號項目", "> 使用者原有引言", "```\ncode\n```", "~~~\nx\n~~~", "$$\nx\n$$", "1. 一\n2. 二", "| a | b |\n| - | - |\n| 1 | 2 |",
  "$$ y $$", "後文 $z$ 與 **t**", "之後 $$ y $$ 與 **t** $$ w $$", "---", "[[連結]] 與 `碼`", "<div>html</div>", "## 小標題\n\n- a",
);
const after = fc.array(AFTER, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("\n\n"));
const gap = fc.constantFrom("\n\n", "\n");

describe("aiAnswerForNote", () => {
  it("leaves the text after the answer read as it was read alone, or as it is read behind the answer as written", () => {
    fc.assert(fc.property(answer, after, gap, (a, s, between) => {
      const tidied = aiAnswerForNote(a);
      fc.pre(tidied !== a);
      // A line of text right behind a line of text is one paragraph, answer or not.
      fc.pre(between === "\n\n" || !endsInText(tidied));
      const read = blocksFrom(`${tidied}${between}${s}`, tidied.length + between.length);
      const readAlone = blocksFrom(s, 0);
      const readWritten = blocksFrom(`${a}${between}${s}`, a.length + between.length);
      expect(read.join("\u0000") === readAlone.join("\u0000") || read.join("\u0000") === readWritten.join("\u0000")).toBe(true);
    }), fcOpts);
  });
  it("is the same the second time", () => {
    fc.assert(fc.property(answer, (a) => {
      const once = aiAnswerForNote(a);
      expect(aiAnswerForNote(once)).toBe(once);
    }), fcOpts);
  });
  it("adds not a character: with space, `$` and `>` taken out the answer is what it was", () => {
    fc.assert(fc.property(answer, (a) => {
      const squeeze = (t: string) => t.replace(/[\s$>]/g, "");
      const tidied = aiAnswerForNote(a);
      expect(squeeze(tidied)).toBe(squeeze(a));
      expect(tidied.split("$").length).toBe(a.split("$").length);
    }), fcOpts);
  });
  it("gives back, as it is, a text with no `$$`", () => {
    fc.assert(fc.property(answer, (a) => {
      const plain = a.replace(/\$\$/g, "$ $");
      expect(aiAnswerForNote(plain)).toBe(plain);
    }), fcOpts);
  });
  it("does not change what a code fence holds", () => {
    fc.assert(fc.property(answer, (a) => {
      const code = "```latex\n$$\\begin{aligned}\nx\n\\end{aligned}$$\n$$a\nb\n```\n\n";
      expect(aiAnswerForNote(code + a).startsWith(code)).toBe(true);
    }), fcOpts);
  });
  it("every math block of a text it changed ends inside the text", () => {
    fc.assert(fc.property(answer, (a) => {
      const tidied = aiAnswerForNote(a);
      fc.pre(tidied !== a);
      const END = "ONDEN-END";
      const swallowed = (n: Node): boolean => (n.type === "math" && (n.value ?? "").includes(END)) || (n.children?.some(swallowed) ?? false);
      expect(swallowed(parseExportTree(`.\n\n${tidied}\n\n${END}`) as unknown as Node)).toBe(false);
    }), fcOpts);
  });
});
