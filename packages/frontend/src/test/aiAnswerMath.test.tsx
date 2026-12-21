// The AI panel's answer (AiAnswer) with the `$$` formulas models write: the fences on the formula's own lines
// (`$$\begin{aligned}` … `\end{aligned}$$`). Read as written, remark-math takes everything from there to the end of the answer
// as one formula and KaTeX paints it red; the answer must come out as a formula plus the text after it.

import "./helpers/offlineNetwork";
import type React from "react";
import { describe, it, expect } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { AiAnswer } from "../components/markdownSurfaces";
import MarkdownRenderer from "../components/MarkdownRenderer";

const TAIL = "所以它同時 $\\alpha$ 且 **粗體** 結尾";
const drawn = (markdown: string) => render(<AiAnswer nodes={[]}>{markdown}</AiAnswer>).container;

describe("AiAnswer with a formula whose `$$` fences share a line with it", () => {
  it("draws the formula and the text after it, with no red error", async () => {
    const md = `先看第一式 $x$:\n\n$$\\begin{aligned}\nL(\\alpha f+\\beta g) &= \\int_0^2 f \\\\\n&= 3\n\\end{aligned}$$\n\n${TAIL}`;
    const box = drawn(md);
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect(box.querySelector("strong")?.textContent).toBe("粗體");
    expect(box.textContent).toContain("結尾");
  });

  it("a closing `$$` on the formula's last line, the opening one alone", async () => {
    const box = drawn(`$$\n\\begin{aligned}\na &= b\n\\end{aligned}$$\n\n${TAIL}`);
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect(box.querySelector("strong")?.textContent).toBe("粗體");
  });

  it("a one-line `$$ a=b $$` still draws", async () => {
    const box = drawn(`$$ a=b $$\n\n${TAIL}`);
    await waitFor(() => expect(box.querySelector(".katex")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect(box.querySelector("strong")?.textContent).toBe("粗體");
  });

  it("a formula that is wrong on its own spoils only that formula, not the text after it", async () => {
    const box = drawn(`$$\n\\begin{aligned\n\n${TAIL}`);
    await waitFor(() => expect(box.querySelector(".katex-error")).not.toBeNull());
    expect(box.querySelectorAll(".katex-error")).toHaveLength(1);
    expect(box.querySelector("strong")?.textContent).toBe("粗體");
  });

  // Models write formulas inside numbered steps and bullets, indented under the item.
  it("a formula inside a list item stays in the item, and the text after the list is text", async () => {
    const box = drawn("- 項目\n\n  $$\\begin{aligned}\n  a &= b\n  \\end{aligned}$$\n\n  文字 **x**\n\n- 第二 **y**");
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect(box.querySelectorAll(".katex-display")).toHaveLength(1);
    expect([...box.querySelectorAll("strong")].map((e) => e.textContent)).toEqual(["x", "y"]);
  });

  it("a closing `$$` behind the formula in a list item does not pull the text after the list into it", async () => {
    const box = drawn("1. 步驟\n\n   $$\n   a\n   b$$ 後\n\n之後 **z**");
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect([...box.querySelectorAll("strong")].map((e) => e.textContent)).toEqual(["z"]);
  });

  it("a formula in a list item that is never closed spoils only that paragraph of the item", async () => {
    const box = drawn("- 項目\n\n  $$\n  a\n\n  文字 **x**\n\n- 第二 **y**");
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect([...box.querySelectorAll("strong")].map((e) => e.textContent)).toEqual(["x", "y"]);
  });

  it("a formula in a quote is drawn, and the text after the quote is text", async () => {
    const box = drawn("> $$\\begin{aligned}\n> a &= b\n> \\end{aligned}$$\n\n之後 **z**");
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect([...box.querySelectorAll("strong")].map((e) => e.textContent)).toEqual(["z"]);
  });

  it("an answer with CRLF line ends is drawn the same", async () => {
    const box = drawn(`前\r\n\r\n$$\\begin{aligned}\r\na &= b\r\n\\end{aligned}$$\r\n\r\n${TAIL}`);
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect(box.querySelector("strong")?.textContent).toBe("粗體");
  });

  // Lines that are not indented as far as the list item they follow: moving the fences would end the item at the first
  // short line, so the answer is drawn as it came.
  it("a numbered step whose formula lines are not all indented keeps the text after it as text", async () => {
    const box = drawn("1. 步驟\n\n   $$\\begin{aligned}\na &= b\n\\end{aligned}$$\n\n說明 **x**");
    await waitFor(() => expect(box.querySelector("strong")).not.toBeNull());
    expect([...box.querySelectorAll("strong")].map((e) => e.textContent)).toEqual(["x"]);
    expect(box.querySelectorAll(".katex-display").length).toBeLessThanOrEqual(1);
  });

  it("a formula that starts on the bullet's own line is drawn inside the item", async () => {
    const box = drawn("- $$\\begin{aligned}\n  a &= b\n  \\end{aligned}$$\n\n後 **x**");
    await waitFor(() => expect(box.querySelector(".katex-display")).not.toBeNull());
    expect(box.querySelector(".katex-error")).toBeNull();
    expect([...box.querySelectorAll("strong")].map((e) => e.textContent)).toEqual(["x"]);
  });
});

// An answer streams in a character at a time and is drawn after each one. Tidied, no point of it may show more red
// formulas than the same text drawn as written (with AiAnswer's own props, but not tidied): in particular the moment the
// opening line and its line end have arrived, and nothing else yet.
describe("AiAnswer while an answer streams in", () => {
  const reds = (box: HTMLElement) => box.querySelectorAll(".katex-error").length;
  const redsOf = (ui: React.ReactElement) => {
    const { container, unmount } = render(ui);
    const n = reds(container);
    unmount();
    return n;
  };
  const tidiedReds = (markdown: string) => redsOf(<AiAnswer nodes={[]}>{markdown}</AiAnswer>);
  const writtenReds = (markdown: string) => redsOf(<MarkdownRenderer nodes={[]} profile="published" linkStyle="editor">{markdown}</MarkdownRenderer>);
  const ANSWERS = [
    "推導如下：\n\n$$\\begin{aligned}\nL(f) &= 1 \\\\\n&= 2\n\\end{aligned}$$\n\n所以 **x**",
    "1. $$\\begin{aligned}\n   a &= b\n   \\end{aligned}$$\n\n後 **x**",
    "   $$\\begin{aligned}\n   a &= b\n   \\end{aligned}$$\n\n後",
    "> $$\\begin{aligned}\n> a &= b\n> \\end{aligned}$$\n\n後",
    "前\r\n\r\n$$\\begin{aligned}\r\na &= b\r\n\\end{aligned}$$\r\n\r\n後",
  ];

  it("is never redder than the text as written, at any point", async () => {
    const warm = drawn("$$\na\n$$");
    await waitFor(() => expect(warm.querySelector(".katex-display")).not.toBeNull());
    const redder: string[] = [];
    for (const answer of ANSWERS) {
      for (let end = 1; end <= answer.length; end++) {
        const part = answer.slice(0, end);
        if (tidiedReds(part) > writtenReds(part)) redder.push(JSON.stringify(part));
      }
    }
    expect(redder).toEqual([]);
  }, 120_000);

  it("the opening line and its line end alone: drawn as written", async () => {
    const warm = drawn("$$\na\n$$");
    await waitFor(() => expect(warm.querySelector(".katex-display")).not.toBeNull());
    expect(tidiedReds("推導如下：\n\n$$\\begin{aligned}\n")).toBe(0);
    expect(tidiedReds("推導如下：\n\n$$\\begin{aligned}\n\n")).toBe(0);
  });
});

