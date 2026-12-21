import { describe, expect, it } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import { ondenMarkdown } from "@onden/markdown/full";
import { drawnWikilinks } from "@onden/markdown";
import { aiAnswerMath } from "./aiAnswerMath";

// How the panel reads the text (the app profile's remark chain), as the math blocks it finds, wherever they sit.
const parser = unified().use(remarkParse).use(ondenMarkdown({ profile: "app" }).remarkPlugins);
// Does a link put after the text still read as a link (not as part of a `$$` block that ran on)?
const textAfterSurvives = (text: string) => drawnWikilinks(`${text}\n\n[[AFTER]]`).some((l) => l.body === "AFTER");

function mathBlocks(markdown: string): string[] {
  const found: string[] = [];
  const walk = (n: { type: string; value?: string; children?: unknown[] }): void => {
    if (n.type === "math") found.push(n.value ?? "");
    (n.children as typeof n[] | undefined)?.forEach(walk);
  };
  walk(parser.parse(markdown) as never);
  return found;
}

// The text it gives back, line by line. That the drawn answer then has no red error is test/aiAnswerMath.test.tsx.

describe("aiAnswerMath: `$$` fences the models write on the formula's line", () => {
  it("opening and closing fences both share a line with the formula", () => {
    expect(aiAnswerMath("前\n\n$$\\begin{aligned}\na &= b\n\\end{aligned}$$\n\n後")).toBe("前\n\n$$\n\\begin{aligned}\na &= b\n\\end{aligned}\n$$\n\n後");
  });
  it("only the opening fence shares a line", () => {
    expect(aiAnswerMath("$$\\begin{aligned}\na\n\\end{aligned}\n$$")).toBe("$$\n\\begin{aligned}\na\n\\end{aligned}\n$$");
  });
  it("only the closing fence shares a line", () => {
    expect(aiAnswerMath("$$\n\\begin{aligned}\na\n\\end{aligned}$$")).toBe("$$\n\\begin{aligned}\na\n\\end{aligned}\n$$");
  });
  it("prose after the closing `$$` becomes a line of its own", () => {
    expect(aiAnswerMath("$$\na\n$$ 所以 **x**")).toBe("$$\na\n$$\n所以 **x**");
  });
  it("an indent of up to three spaces is kept on the lines split off the opening fence", () => {
    expect(aiAnswerMath("  $$a\nb\n$$")).toBe("  $$\n  a\nb\n$$");
  });
  it("a longer fence (`$$$`) closes only on a run at least as long", () => {
    expect(aiAnswerMath("$$$a\nb$$ c\nd$$$ e")).toBe("$$$\na\nb$$ c\nd\n$$$\ne");
  });
  it("two formulas back to back", () => {
    expect(aiAnswerMath("$$a\nb$$\n\n$$c\nd$$")).toBe("$$\na\nb\n$$\n\n$$\nc\nd\n$$");
  });
  it("changes no character of a formula and is the same the second time", () => {
    const input = "$$\\begin{aligned}\na &= b \\\\\n&= c\n\\end{aligned}$$\n\n$$x\ny$$ z";
    const once = aiAnswerMath(input);
    expect(once.replace(/[\n$ ]/g, "")).toBe(input.replace(/[\n$ ]/g, ""));
    expect(aiAnswerMath(once)).toBe(once);
  });
});

describe("aiAnswerMath: a block that is never closed", () => {
  it("ends at the next blank line, so the rest of the answer is text", () => {
    expect(aiAnswerMath("$$\na = b\n\n後面 **粗體**")).toBe("$$\na = b\n$$\n\n後面 **粗體**");
    expect(aiAnswerMath("$$\\begin{aligned}\na &= b\n\n後面")).toBe("$$\n\\begin{aligned}\na &= b\n$$\n\n後面");
  });
  it("one still being written (no blank line after it) stays as written, whether or not its opening line holds the formula", () => {
    for (const written of ["前面\n\n$$\\begin{aligned}\na &= b \\\\", "$$\na", "$$\\begin{aligned}", "- $$a &= b", "> $$a\n> b"]) {
      expect(aiAnswerMath(written)).toBe(written);
    }
  });
  it("one whose opening line has just ended (only line ends, an indent or a `>` after it so far) stays as written too", () => {
    for (const written of ["推導如下：\n\n$$\\begin{aligned}\n", "$$\\begin{aligned}\n\n", "1. $$\\begin{aligned}\n", "   $$\\begin{aligned}\n   ", "> $$\\begin{aligned}\n>", "前\r\n\r\n$$a\r\n"]) {
      expect(aiAnswerMath(written)).toBe(written);
    }
    expect(aiAnswerMath("$$\\begin{aligned}\n\n後")).toBe("$$\n\\begin{aligned}\n$$\n\n後");
  });
  it("a finished block before a block still being written is tidied, the unfinished one is not", () => {
    expect(aiAnswerMath("$$a\nb$$ 後\n\n$$\\begin{aligned}\nc &=")).toBe("$$\na\nb\n$$\n後\n\n$$\\begin{aligned}\nc &=");
  });
  it("every stage of an answer being written reads no worse than as written", () => {
    const answer = "推導如下：\n\n$$\\begin{aligned}\nL(f) &= \\int_0^2 f \\\\\n&= 3\n\\end{aligned}$$\n\n所以 $x$ 是 **粗體**\n\n- 項目\n\n  $$a\n  b$$ 後\n\n結尾";
    for (let end = 1; end <= answer.length; end++) {
      const part = answer.slice(0, end);
      if (textAfterSurvives(part)) expect(textAfterSurvives(aiAnswerMath(part))).toBe(true);
    }
  });
});

describe("aiAnswerMath: what it leaves as it is", () => {
  const same = (markdown: string) => expect(aiAnswerMath(markdown)).toBe(markdown);
  it("a block already written with `$$` on lines of their own", () => {
    same("$$\n\\begin{aligned}\na &= b\n\\end{aligned}\n$$\n\n所以 **x**");
  });
  it("a one-line `$$ a=b $$`, with text after it or not", () => {
    same("$$ a=b $$\n\n所以");
    same("$$a=b$$ 所以");
  });
  it("fenced code, backtick or tilde or in a list, with `$$` lines in it", () => {
    same("```latex\n$$\\begin{aligned}\na\n\\end{aligned}$$\n```\n\n$$\\alpha$$ x");
    same("~~~\n$$ x\n~~~\n");
    same("- ```\n  $$ x\n  ```\n");
  });
  it("`$$` inside inline code", () => {
    same("用 `$$x$$` 或 `$$` 包起來,例如 `$$\\begin{aligned}` 開頭\n\n$$\na\n$$");
  });
  it("inline code in a formula that is never closed is not cut in two", () => {
    same("* $$\n  `$$` ");
  });
  it("single dollars: prices and inline math", () => {
    same("它賣 $5 到 $10,而 $x$ 是變數\n\n$5 起\n");
  });
  it("indented code that starts like a fence", () => {
    same("    $$\\begin{aligned}\n");
    same("段落\n\n    $$a\n    b$$\n");
  });
  it("`\\[ … \\]` and `\\( … \\)`, which the reader does not read as math", () => {
    same("\\[ a=b \\]\n\n\\( c=d \\) 後面");
  });
  it("a `$$` a backslash escapes inside a block", () => {
    same("$$\na \\$$ b\n$$");
  });
  it("a table cell", () => {
    same("| x |\n| - |\n| $$a$$ |\n");
  });
  it("text without any `$$`", () => {
    same("# 標題\n\n- 一\n- 二\n");
  });
  it("a numbered line that is not the start of a list is text, not the opening of a formula", () => {
    // `10.` cannot interrupt a paragraph: this `$$` pairs with the one before it, as inline math
    same("說明 b$$\n10. $$ ");
    same("說明 b$$\n10. $$ \n之後 $$ y $$ 與 **t**");
  });
});

describe("the lines added carry the prefix of a list item or quote the formula sits in", () => {
  const cases: Array<[string, string, string[]]> = [
    ["a bullet item", "- 項目\n\n  $$\\begin{aligned}\n  a &= b\n  \\end{aligned}$$\n\n  文字 **x**\n\n- 第二 **y**", ["\\begin{aligned}\na &= b\n\\end{aligned}"]],
    ["an ordered item (content starts three columns in)", "1. 步驟\n\n   $$a\n   b$$ 後\n\n之後 **z**", ["a\nb"]],
    ["a nested item (content starts four columns in)", "- 外\n  - 內\n\n    $$a\n    b$$ 後\n\n  外層 **z**", ["a\nb"]],
    ["a quote inside a list item", "- 項目\n\n  > $$a\n  > b$$ 後\n\n- 第二", ["a\nb"]],
    ["a quote", "> $$a\n> b$$ 之後\n\n外面", ["a\nb"]],
    ["a bullet right in front of the `$$`", "- $$\\begin{aligned}\n  a &= b\n  \\end{aligned}$$\n\n後 **x**", ["\\begin{aligned}\na &= b\n\\end{aligned}"]],
    ["a number right in front of the `$$`", "1. $$a\n   b$$ 後", ["a\nb"]],
  ];
  for (const [name, input, blocks] of cases) {
    it(`${name}: one math block, in place, the same the second time`, () => {
      const tidied = aiAnswerMath(input);
      expect(mathBlocks(tidied)).toEqual(blocks);
      expect(aiAnswerMath(tidied)).toBe(tidied);
    });
  }
  it("the lines added are indented as far as the item's text", () => {
    expect(aiAnswerMath("1. $$a\n   b$$ 後")).toBe("1. $$\n   a\n   b\n   $$\n   後");
    expect(aiAnswerMath("> $$a\n> b$$ 之後\n\n外面")).toBe("> $$\n> a\n> b\n> $$\n> 之後\n\n外面");
    expect(aiAnswerMath("- 項目\n\n  $$a\n  b$$ 之後\n")).toBe("- 項目\n\n  $$\n  a\n  b\n  $$\n  之後\n");
  });
  it("a block in a list item that never closes ends at the item's next blank line, with the item's indent", () => {
    const shown = aiAnswerMath("- 項目\n\n  $$\n  a\n\n  文字 **x**\n\n- 第二 **y**");
    expect(shown).toBe("- 項目\n\n  $$\n  a\n  $$\n\n  文字 **x**\n\n- 第二 **y**");
    expect(mathBlocks(shown)).toEqual(["a"]);
  });
  it("a block in a quote that never closes ends at the quote's next blank line", () => {
    expect(aiAnswerMath("> $$\n> a\n>\n> 文字")).toBe("> $$\n> a\n> $$\n>\n> 文字");
  });
  it("a CRLF answer is read like a LF one and keeps its line ends", () => {
    expect(aiAnswerMath("前\r\n\r\n$$a\r\nb$$ 後\r\n")).toBe("前\r\n\r\n$$\r\na\r\nb\r\n$$\r\n後\r\n");
    const same = "$$\r\na\r\n$$\r\n";
    expect(aiAnswerMath(same)).toBe(same);
  });
});

describe("tidying never leaves the answer reading worse than as written", () => {
  // Formulas whose lines are not all indented as far as the list item or quote they start in: moving the fences
  // would end the item at the first short line and open a block of its own at the `$$` after it.
  const SHAPES = [
    "1. 步驟\n\n   $$\\begin{aligned}\na &= b\n\\end{aligned}$$\n\n說明 **x**",
    "1. 步驟\n   $$\\begin{aligned}\n   a &= b\n\\end{aligned}$$",
    "- 項目\n\n  $$\\begin{aligned}\n  a &= b\n\\end{aligned}$$ 後",
    "- $$\\begin{aligned}\na &= b\n\\end{aligned}$$",
    "> $$\\begin{aligned}\na &= b\n\\end{aligned}$$",
    "$$\\begin{aligned}\na &= b\n\\end{aligned}$$",
    "- 外\n  - 內\n\n    $$a\nb$$ 後",
    "> $$\\begin{aligned}\n> a &= b\n說明 **x**",
    "> $$a\n$$ x $$",
    "$$\nb$$\n~~~\n> $$a",
  ];
  for (const shape of SHAPES) {
    it(JSON.stringify(shape).slice(0, 60), () => {
      const tidied = aiAnswerMath(shape);
      if (textAfterSurvives(shape)) expect(textAfterSurvives(tidied)).toBe(true);
      expect(aiAnswerMath(tidied)).toBe(tidied);
    });
  }
  it("gives the text back as it came when moving the fences would swallow what follows", () => {
    const short = "1. 步驟\n\n   $$\\begin{aligned}\na &= b\n\\end{aligned}$$\n\n說明 **x**";
    expect(aiAnswerMath(short)).toBe(short);
  });
});

describe("aiAnswerMath: where a line of text ends and a closing fence is told from the next opening", () => {
  it("the end of the last line is no blank line: a block that has only its opening line so far stays as written", () => {
    for (const text of ["推導如下：\n\n$$\\begin{aligned}\n", "1. $$\\begin{aligned}\n", "   $$\\begin{aligned}\n   ", "> $$\\begin{aligned}\n>", "$$\\begin{aligned}\r\n"]) {
      expect(aiAnswerMath(text)).toBe(text);
    }
  });
  it("a block with its text so far, and a blank line only at the end, stays as written", () => {
    const text = "$$\\begin{aligned}\na &= b\n\n";
    expect(aiAnswerMath(text)).toBe(text);
  });
  it("a `$$` in front of a word or a symbol closes the block (`$$ \\alpha` is not the next formula when no blank line is before it)", () => {
    expect(aiAnswerMath("$$\na\n$$ \\alpha\n\n之後 **t**")).toBe("$$\na\n$$\n\\alpha\n\n之後 **t**");
  });
  it("a `$$` in front of TeX after a blank line is the next formula's opening, not the closing of the block before it", () => {
    const text = "文字 **t**\n$$ 所以\n\n$$ \\alpha\n$$\n結尾 **x**";
    expect(aiAnswerMath(text)).toBe("文字 **t**\n$$\n所以\n\n$$ \\alpha\n$$\n結尾 **x**");
  });
  it("a closing fence behind formula text and in front of prose with inline math is split off", () => {
    expect(aiAnswerMath("$$\\begin{aligned}\na &= b\n\\end{aligned}$$ 其中 $x$ 是\n\n結尾 **t**")).toBe("$$\n\\begin{aligned}\na &= b\n\\end{aligned}\n$$\n其中 $x$ 是\n\n結尾 **t**");
  });
  it("a numbered line that cannot start a list after a line of text is text: its `$$a` is not the opening of a formula", () => {
    const text = "說明\n10. $$a\n\n結尾 b$$\n";
    expect(aiAnswerMath(text)).toBe(text);
    // after a blank line it is a list item, and its `$$a` is
    expect(aiAnswerMath("說明\n\n10. $$a\n    b\n    $$\n")).toBe("說明\n\n10. $$\n    a\n    b\n    $$\n");
  });
});

describe("aiAnswerMath: blocks that are never closed, one after the other", () => {
  // After the first block found no closing `$$`, the next ones are not read to the end again; the result must be the one of reading on.
  const CASES: Array<[string, string]> = [
    ["$$\\begin{aligned}\n\n$$\\begin{aligned}\n\n| 1 | 2 |", "$$\n\\begin{aligned}\n$$\n\n$$\n\\begin{aligned}\n$$\n\n| 1 | 2 |"],
    ["前文\n\n$$\\begin{aligned}\nx\n\n文字一\n\n$$\\begin{aligned}\ny\n\n文字二", "前文\n\n$$\n\\begin{aligned}\nx\n$$\n\n文字一\n\n$$\n\\begin{aligned}\ny\n$$\n\n文字二"],
  ];
  for (const [written, tidied] of CASES) {
    it(`both of two forgotten closings end at their blank line: ${JSON.stringify(written.slice(0, 24))}…`, () => {
      expect(aiAnswerMath(written)).toBe(tidied);
      expect(aiAnswerMath(written, false)).toBe(tidied);
      expect(aiAnswerMath(tidied)).toBe(tidied);
    });
  }
  it("blank lines only at the end of the answer, more than one, are not the line the block ends at", () => {
    const text = "說明\n\n$$\\begin{aligned}\n\n\n";
    expect(aiAnswerMath(text)).toBe(text);
    expect(aiAnswerMath(text, false)).toBe(text);
  });
});

const ANSWER_TIDY_MAX_CHARS = 12_000; // the limit of aiAnswerMath

describe("a long answer", () => {
  const filler = (paragraphs: number) => Array.from({ length: paragraphs }, (_, i) => `第 ${i} 段，一些說明文字。`).join("\n\n");
  const formula = "$$\\begin{aligned}\na &= b\n\\end{aligned}$$ 後";
  it("is tidied up to the limit, wherever the formula is", () => {
    const text = `${formula}\n\n${filler(300)}`;
    expect(text.length).toBeLessThan(ANSWER_TIDY_MAX_CHARS);
    expect(aiAnswerMath(text)).not.toBe(text);
    const behind = `${filler(300)}\n\n${formula}`;
    expect(aiAnswerMath(behind)).not.toBe(behind);
  });
  it("is drawn as written past the limit", () => {
    const text = `${formula}\n\n${filler(1500)}`;
    expect(text.length).toBeGreaterThan(ANSWER_TIDY_MAX_CHARS);
    expect(aiAnswerMath(text)).toBe(text);
  });
  // The worst shapes: many small blocks, each of them a block to open, read and close. The time is not asserted tightly (a CI machine
  // is slow); that it is bounded is the limit above, and that the work is a few reads of the text, not one per block.
  const SHAPES: Array<[string, string]> = [
    ["many small formulas", "$$a\nb$$\n"],
    ["many small quoted formulas", "> $$a\n> b$$\n\n"],
    ["many formulas never closed", "$$a\nb\n\n"],
    ["many list steps with a formula", "1. 步驟\n\n   $$a\n   b$$ 後\n\n"],
    ["many formulas never closed, each after a line of text", "文字\n\n$$a &= b\n\n"],
  ];
  for (const [name, unit] of SHAPES) {
    it(`${name}: one call at the limit takes seconds at most`, () => {
      const text = unit.repeat(Math.ceil(ANSWER_TIDY_MAX_CHARS / unit.length)).slice(0, ANSWER_TIDY_MAX_CHARS);
      const start = performance.now();
      aiAnswerMath(text);
      expect(performance.now() - start).toBeLessThan(5_000);
    });
  }
});
