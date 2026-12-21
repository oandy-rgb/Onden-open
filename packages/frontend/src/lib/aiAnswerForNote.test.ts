import { describe, expect, it } from "vitest";
import { parseExportTree } from "@onden/markdown";
import { ANSWER_TIDY_MAX_CHARS } from "./aiAnswerMath";
import { aiAnswerForNote } from "./aiAnswerForNote";

type Node = { type: string; value?: string; children?: Node[] };
/** The math blocks the note's parser finds, wherever they sit. */
function mathBlocks(markdown: string): string[] {
  const found: string[] = [];
  const walk = (n: Node): void => { if (n.type === "math") found.push(n.value ?? ""); n.children?.forEach(walk); };
  walk(parseExportTree(markdown) as unknown as Node);
  return found;
}
const kinds = (markdown: string, ...of: string[]) => {
  const found: string[] = [];
  const walk = (n: Node): void => { if (of.includes(n.type)) found.push(n.type); n.children?.forEach(walk); };
  walk(parseExportTree(markdown) as unknown as Node);
  return found;
};

describe("aiAnswerForNote: the fences of a formula on its own line", () => {
  it("moves the opening and closing `$$` onto lines of their own, and nothing else", () => {
    const answer = "前\n\n$$\\begin{aligned}\na &= b\n\\end{aligned}$$ 所以 **x**";
    const tidied = aiAnswerForNote(answer);
    expect(tidied).toBe("前\n\n$$\n\\begin{aligned}\na &= b\n\\end{aligned}\n$$\n所以 **x**");
    expect(mathBlocks(tidied)).toEqual(["\\begin{aligned}\na &= b\n\\end{aligned}"]);
    expect(tidied.replace(/[\s$]/g, "")).toBe(answer.replace(/[\s$]/g, ""));
    expect(aiAnswerForNote(tidied)).toBe(tidied);
  });
  it("keeps the `>` and the indent of the container the formula is in", () => {
    expect(aiAnswerForNote("> $$a\n> b$$ 之後")).toBe("> $$\n> a\n> b\n> $$\n> 之後");
    expect(aiAnswerForNote("- 項目\n\n  $$a\n  b$$")).toBe("- 項目\n\n  $$\n  a\n  b\n  $$");
    expect(aiAnswerForNote("- 外\n  - 內\n\n    $$a\n    b$$ 後\n\n  外層 **z**")).toBe("- 外\n  - 內\n\n    $$\n    a\n    b\n    $$\n    後\n\n  外層 **z**");
    expect(aiAnswerForNote("前\r\n\r\n$$a\r\nb$$\r\n")).toBe("前\r\n\r\n$$\r\na\r\nb\r\n$$\r\n");
  });
  it("leaves what is right already, code, inline code, single dollars and one-line formulas", () => {
    for (const same of ["$$\na\n$$", "$$a=b$$ 所以", "```\n$$a\nb$$\n```", "用 `$$x` 與 $5", "| x |\n| - |\n| $$a$$ |", "沒有公式"]) expect(aiAnswerForNote(same)).toBe(same);
  });
});

// The reading of the text that may follow the answer (`readsLikeBefore`) has three steps; each of these answers is tidied by
// `tidyAnswerFences` and then refused (written as the AI wrote it) by the step named. Taking the step out gives the tidied text,
// which is a worse note (the next `$$` block of the note is read as code, or a fence that was a formula is shown).
describe("aiAnswerForNote: what each step of reading the text after the answer refuses", () => {
  it("text that joins the answer's last line with no blank line (the `\\n` joint): a list item next to a `$$` opening", () => {
    const answer = "  $$\n$$ x $$\n- $$a\n    $$";
    expect(aiAnswerForNote(answer)).toBe(answer);
  });
  it("text apart from the answer (a break) and text after a blank line: two readings of the same kind, each enough alone — together they are needed", () => {
    for (const answer of ["$$a\n$$a\n```\n> > $$a\n> $$a", "b$$ 後\n---\n$$\n   $$a\n~~~\nb$$\n"]) expect(aiAnswerForNote(answer)).toBe(answer);
  });
  it("a closing fence that would turn the note's own next `$$` block into the content of a code fence", () => {
    const answer = "$$\n$$ a\n~~~\n   b$$ 後";
    expect(aiAnswerForNote(answer)).toBe(answer);
  });
});

// A known gap (the note's text before the caret is not known here, so it is not read): when the caret sits in a `$$` block the person
// left open, the answer's first `$$` closes it, with or without the tidying. The tidying does not help there, and does not make it
// worse by more than the shape of the formulas: the text stays the same but for spaces, `$` and `>`, and the note's own text after
// the caret is inside a formula either way.
describe("aiAnswerForNote: the caret is inside a `$$` block the person has not closed", () => {
  const answer = "推導如下：\n\n$$\\begin{aligned}\nL(f) &= 3\n\\end{aligned}$$\n\n所以 **x**";
  const note = (inserted: string) => `$$\nx = 1\n\n${inserted}\n\n後文 **t**`;
  const mathText = (markdown: string) => {
    const found: string[] = [];
    const walk = (n: Node): void => { if (n.type === "math") found.push(n.value ?? ""); n.children?.forEach(walk); };
    walk(parseExportTree(markdown) as unknown as Node);
    return found.join("\n");
  };
  it("changes no character, and the text after the caret is in a formula as it is when the answer is written as the AI wrote it", () => {
    const tidied = aiAnswerForNote(answer);
    expect(tidied).not.toBe(answer);
    const squeeze = (t: string) => t.replace(/[\s$>]/g, "");
    expect(squeeze(note(tidied))).toBe(squeeze(note(answer)));
    expect(mathText(note(answer))).toContain("後文 **t**");
    expect(mathText(note(tidied))).toContain("後文 **t**");
  });
});

describe("aiAnswerForNote: an answer is written as the AI wrote it when the tidying is not sure", () => {
  // Each of these is a shape the earlier readings of this feature got wrong: the tidied text would have ended its list item or
  // quote early, or opened a block of its own that swallows what the note holds after the answer.
  const asWritten = [
    ["a list item whose formula lines are less indented than its text", "1. 步驟\n\n   $$\\begin{aligned}\na &= b\n\\end{aligned}$$\n\n說明 **x**"],
    ["a quote whose later line lost its `>`", "> $$\\begin{aligned}\n> a &= b\n說明 **x**"],
    ["an opening that is not closed, then a `$$ x $$` line", "> $$a\n$$ x $$"],
    ["a closing fence that would show a code fence the block was hiding", "$$\nb$$\n~~~\n> $$a"],
    ["a `$$` in a block of a container that ended", "- $$a\n> $$\n  $$\n\n$$\n> 引言"],
    ["a numbered line that is not the start of a list (`10.` cannot interrupt a paragraph)", "說明 b$$\n10. $$ "],
    ["a block that is never closed", "前\n\n$$\\begin{aligned}\na &= b\n\n後面 **粗體**"],
    ["two blocks never closed, one after the other (the second is known not to close)", "$$\\begin{aligned}\n\n$$\\begin{aligned}\n\n| 1 | 2 |"],
    ["two forgotten closings, each followed by text", "前文\n\n$$\\begin{aligned}\nx\n\n文字一\n\n$$\\begin{aligned}\ny\n\n文字二"],
    ["blank lines only at the end after a block never closed", "說明\n\n$$\\begin{aligned}\n\n\n"],
    ["a block that is never closed inside a list item", "- 項\n\n  $$\n  a"],
    ["a block that is never closed behind an HTML block", "<div>\n$$\na\n</div>"],
    ["inline code inside a block that is never closed", "* $$\n  `$$` "],
    ["indented code", "段落\n\n    $$a\n    b$$\n"],
  ] as const;
  for (const [name, answer] of asWritten) {
    it(`${name}: no character moved, none added`, () => {
      expect(aiAnswerForNote(answer)).toBe(answer);
    });
  }
  it("a closing `$$` is never added to a block that is not closed", () => {
    for (const answer of ["推導\n\n$$\\begin{aligned}\na &= b", "$$a\nb", "> $$\n> a", "- $$a\n  b"]) expect(aiAnswerForNote(answer)).toBe(answer);
  });
  it("the text the note holds after the answer is still read as text: the cases above, with text behind them", () => {
    for (const [, answer] of asWritten) {
      const tidied = aiAnswerForNote(answer);
      expect(kinds(`${tidied}\n\n***\n\n之後 $$ y $$ 與 **t**`, "inlineMath", "strong")).toEqual(kinds(`${answer}\n\n***\n\n之後 $$ y $$ 與 **t**`, "inlineMath", "strong"));
    }
  });
  it("a numbered line behind text keeps the note's own `$$ y $$` after it a formula (the pairing is not shifted)", () => {
    const tidied = aiAnswerForNote("說明 b$$\n10. $$ ");
    expect(kinds(`${tidied}\n之後 $$ y $$ 與 **t**`, "strong")).toEqual(["strong"]);
  });
});

describe("aiAnswerForNote: a long answer", () => {
  const filler = (paragraphs: number) => Array.from({ length: paragraphs }, (_, i) => `第 ${i} 段，一些說明文字。`).join("\n\n");
  const formula = "$$\\begin{aligned}\na &= b\n\\end{aligned}$$ 後";
  it("is tidied up to the limit, and written as it is past it", () => {
    const text = `${formula}\n\n${filler(300)}`;
    expect(text.length).toBeLessThan(ANSWER_TIDY_MAX_CHARS);
    expect(aiAnswerForNote(text)).not.toBe(text);
    const long = `${formula}\n\n${filler(1500)}`;
    expect(long.length).toBeGreaterThan(ANSWER_TIDY_MAX_CHARS);
    expect(aiAnswerForNote(long)).toBe(long);
  });
  it("one call near the limit takes seconds at most, the worst shape (a formula in every step) included", () => {
    const step = "1. 步驟\n\n   $$a\n   b$$ 後\n\n";
    const text = step.repeat(Math.ceil(ANSWER_TIDY_MAX_CHARS / step.length)).slice(0, ANSWER_TIDY_MAX_CHARS - 20);
    const start = performance.now();
    aiAnswerForNote(text);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
