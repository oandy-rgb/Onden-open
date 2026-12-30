import { describe, expect, it } from "vitest";
import { excerptHead, firstParagraph, withoutFootnoteMarks } from "./noteCuts.js";

const first = (markdown: string) => firstParagraph({ title: "T", markdown });

describe("firstParagraph", () => {
  it("does not start inside a block that holds a blank line", () => {
    for (const [open, close] of [["```md", "```"], ["~~~", "~~~"], ["$$", "$$"], ["<!--", "-->"]]) {
      const block = `${open}\n# x\n\nwords\n${close}`;
      expect(first(`## How\n${block}\n\nafter`)).toBe("after");
      expect(first(`intro\n${block}`)).toBe(`intro\n${block}`);
      expect(first(block)).toBe(block);
    }
  });
  it("leaves indented code as code", () => {
    expect(first("## h\n\n    words")).toBe("    words");
  });
});

describe("withoutFootnoteMarks", () => {
  it("takes a mark out whatever its name holds, and leaves the start of a footnote's own words", () => {
    for (const [text, without] of [
      ["a[^1] b[^註]。", "a b。"], ["x[^a[b]y", "xy"], ["x[^a[^b]y", "xy"], ["[^a]: words", "[^a]: words"], ["[^a[^b]: words[^c]", "[^a[^b]: words"],
      ["[^a b] [^] [^a", "[^a b] [^] [^a"], ["[^a [^b]", "[^a "], [`x[^${"a".repeat(3000)}]y`, "xy"],
    ]) expect([text, withoutFootnoteMarks(text!)]).toEqual([text, without]);
  });
  it("says what the plain rule for it says, for any run of its characters", () => {
    for (let i = 0; i < 8 ** 5; i++) {
      const text = Array.from({ length: 5 }, (_, k) => ["[^", "[", "]", ":", " ", "a", "^", "[^"][Math.floor(i / 8 ** k) % 8]).join("");
      expect([text, withoutFootnoteMarks(text)]).toEqual([text, text.replace(/\[\^[^\]\s]+\](?!:)/g, "")]);
    }
  });
});

describe("excerptHead", () => {
  it("closes a fence it cut through", () => {
    const body = `\`\`\`\n${"a\n".repeat(30)}\`\`\``;
    expect(excerptHead(body).text.endsWith("\n```")).toBe(true);
  });
});
