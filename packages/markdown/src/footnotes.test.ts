import { describe, expect, it } from "vitest";
import { footnoteKey, readFootnotes } from "./footnotes.js";

const at = (markdown: string) => readFootnotes(markdown).map((r) => [markdown.slice(r.from, r.to), r.key]);

describe("readFootnotes", () => {
  it("finds the numbers the reader draws: not in code or math, not without a definition, not the definition's own mark", () => {
    const text = "甲[^1] `[^1]` $[^1]$ 乙[^無] 丙[^中文]\n\n```\n[^1]\n```\n\n[^1]: 一\n[^中文]: 二";
    expect(at(text)).toEqual([["[^1]", "1"], ["[^中文]", "中文"]]);
  });

  it("counts offsets from the start of the text, frontmatter included", () => {
    expect(at("---\ntags: a\n---\n甲[^1]\n\n[^1]: 一")).toEqual([["[^1]", "1"]]);
  });

  it("gives a footnote written before its number, every number of the same name, and one inside a footnote", () => {
    expect(at("[^a]: 先寫[^b]\n\n甲[^a] 乙[^a]\n\n[^b]: 後")).toHaveLength(3);
  });

  it("leaves out a footnote that says nothing", () => {
    expect(at("甲[^1]\n\n[^1]:")).toEqual([]);
  });

  it("matches the label a drawn number's address carries", () => {
    expect(footnoteKey("ABC")).toBe("abc");
    expect(footnoteKey(encodeURIComponent("中文"))).toBe("中文");
    expect(footnoteKey("50%")).toBe("50%");
  });
});
