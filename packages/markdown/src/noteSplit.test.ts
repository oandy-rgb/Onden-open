import { describe, expect, it } from "vitest";
import {
  brokenOwnLinks, linksIntoNote, movedParts, noteSplitChoices, noteSplitParts, noteSplitText, suggestedNoteSplit,
} from "./noteSplit.js";
import { noteNamer } from "./blockChild.js";

/** NOTE_SPLIT_LINES: how many lines a part has when a note without headings is cut by lines. */
const NOTE_SPLIT_LINES = 1000;

const isBig = noteNamer({ id: "11111111-1111-4111-8111-111111111111", title: "書籤", slug: "書籤", aliases: ["bookmarks"] });
const texts = (md: string, by: Parameters<typeof noteSplitParts>[1]) => noteSplitParts(md, by).map((p) => md.slice(p.from, p.to));

describe("noteSplitParts", () => {
  it("cuts at headings of the chosen level, a higher heading also starts a part", () => {
    const md = "前言\n\n# 一\na\n## 一之一\nb\n# 二\nc\n";
    expect(texts(md, { kind: "heading", level: 1 })).toEqual(["前言\n", "# 一\na\n## 一之一\nb", "# 二\nc\n"]);
    expect(texts(md, { kind: "heading", level: 2 })).toEqual(["前言\n", "# 一\na", "## 一之一\nb", "# 二\nc\n"]);
    const parts = noteSplitParts(md, { kind: "heading", level: 1 });
    expect(parts.map((p) => p.title)).toEqual(["", "一", "二"]);
    expect(parts.map((p) => p.lines)).toEqual([2, 4, 3]);
    expect(parts[1]!.headings).toEqual(["一", "一之一"]);
  });

  it("a # line inside fenced code is code, not a heading", () => {
    const md = "# A\n```sh\n# comment\n```\n# B\nb";
    expect(texts(md, { kind: "heading", level: 1 })).toEqual(["# A\n```sh\n# comment\n```", "# B\nb"]);
  });

  it("leaves the frontmatter out of every part", () => {
    const md = "---\ntags: a\n---\n# A\na\n# B\nb";
    const parts = noteSplitParts(md, { kind: "heading", level: 1 });
    expect(parts.every((p) => p.from >= md.indexOf("# A"))).toBe(true);
    expect(parts).toHaveLength(2);
  });

  it("titles are safe inside [[…]] and short", () => {
    const md = `# [[連結]] | a#b^c **粗**\nx\n# ${"字".repeat(80)}\ny`;
    const [first, second] = noteSplitParts(md, { kind: "heading", level: 1 });
    expect(first!.title).not.toMatch(/[[\]|#^]/);
    expect(first!.title).toContain("粗");
    expect(second!.title.length).toBeLessThanOrEqual(51);
    expect(second!.title.endsWith("…")).toBe(true);
  });

  it("cuts by lines, but never inside fenced code", () => {
    const md = ["a", "b", "```", "c", "d", "```", "e", "f"].join("\n");
    expect(texts(md, { kind: "lines", size: 3 })).toEqual(["a\nb\n```\nc\nd\n```", "e\nf"]);
    expect(noteSplitParts(md, { kind: "lines", size: 3 }).every((p) => p.title === "")).toBe(true);
  });

  it("drops blank stretches; no heading at a level gives one part (nothing to cut)", () => {
    expect(noteSplitParts("\n\n\n# A\na", { kind: "heading", level: 1 })).toHaveLength(1);
    expect(noteSplitParts("just text\nmore", { kind: "heading", level: 1 })).toHaveLength(1);
    expect(noteSplitParts("", { kind: "lines", size: 10 })).toHaveLength(0);
  });

  it("parts cover the note in order and lose nothing but blank lines between them", () => {
    const md = "前言\n\n# 一\na\n\n## 一之一\nb\n\n# 二\nc\n\n```\n# x\n```\n";
    for (const by of [{ kind: "heading", level: 1 }, { kind: "heading", level: 2 }, { kind: "lines", size: 2 }] as const) {
      const parts = noteSplitParts(md, by);
      for (let i = 1; i < parts.length; i++) expect(parts[i]!.from).toBeGreaterThan(parts[i - 1]!.to);
      const joined = parts.map((p) => md.slice(p.from, p.to)).join("\n");
      expect(joined.replace(/\s+/g, "")).toBe(md.replace(/\s+/g, ""));
    }
  });
});

describe("suggestedNoteSplit / noteSplitChoices", () => {
  it("picks the heading level whose parts are closest to one size", () => {
    // `#` makes one huge part and one tiny; `##` makes four equal ones.
    const section = (n: number) => `## s${n}\n${"x\n".repeat(50)}`;
    const md = `# big\n${section(1)}${section(2)}${section(3)}# small\n${"x\n".repeat(50)}`;
    expect(suggestedNoteSplit(md)).toEqual({ kind: "heading", level: 2 });
    const even = `# a\n${"x\n".repeat(50)}# b\n${"x\n".repeat(50)}`;
    expect(suggestedNoteSplit(even)).toEqual({ kind: "heading", level: 1 });
  });

  it("falls back to lines when no heading cuts the note in two", () => {
    const md = "line\n".repeat(NOTE_SPLIT_LINES * 2 + 5);
    expect(suggestedNoteSplit(md)).toEqual({ kind: "lines", size: NOTE_SPLIT_LINES });
    expect(noteSplitChoices(md)).toEqual([{ by: { kind: "lines", size: NOTE_SPLIT_LINES }, parts: 3 }]);
  });

  it("a short note without headings has no choice", () => {
    expect(noteSplitChoices("a\nb")).toEqual([]);
  });

  it("stays fast on a note of 600,000 characters (linear: no Markdown parse)", () => {
    const section = (n: number) => `## 分類 ${n}\n${"- [網站](https://example.com/page) 說明文字\n".repeat(120)}`;
    let md = "";
    for (let n = 0; md.length < 600_000; n++) md += section(n);
    const started = performance.now();
    const by = suggestedNoteSplit(md);
    const parts = noteSplitParts(md, by);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(by).toEqual({ kind: "heading", level: 2 });
    expect(parts.length).toBeGreaterThan(50);
  });
});

describe("noteSplitText", () => {
  const md = "---\nk: v\n---\n# A\na\n\n# B\nb\n\n# C\nc\n";
  const parts = noteSplitParts(md, { kind: "heading", level: 1 });

  it("toc: every part becomes a child; the note keeps its frontmatter and a list of links", () => {
    const out = noteSplitText(md, parts, "toc", ["A", "B", "C"]);
    expect(out.children).toEqual([{ title: "A", body: "# A\na" }, { title: "B", body: "# B\nb" }, { title: "C", body: "# C\nc" }]);
    expect(out.parent).toBe("---\nk: v\n---\n- [[A]]\n- [[B]]\n- [[C]]\n");
  });

  it("first: the first part stays above the list", () => {
    const out = noteSplitText(md, parts, "first", ["B", "C"]);
    expect(out.children.map((c) => c.title)).toEqual(["B", "C"]);
    expect(out.parent).toBe("---\nk: v\n---\n# A\na\n\n- [[B]]\n- [[C]]\n");
    expect(movedParts(parts, "first")).toHaveLength(2);
  });

  it("refuses a title list that does not match the moved parts", () => {
    expect(() => noteSplitText(md, parts, "toc", ["A"])).toThrow();
  });
});

describe("links a split would break", () => {
  it("counts links of another note into a heading, a paragraph or a part of the note; not plain links", () => {
    const other = [
      "[[書籤]] [[bookmarks|書]]",            // the whole note: still there
      "[[書籤#工具]]", "![[書籤#^k3f9]]",       // a heading, a paragraph
      "[[書籤/開頭幾個字]]",                    // a part
      "[[別的筆記#工具]]",                      // another note
      "```\n[[書籤#程式碼裡]]\n```",            // code
    ].join("\n");
    expect(linksIntoNote(other, isBig)).toBe(3);
    // A heading that stays (the first part kept) is still found.
    expect(linksIntoNote(other, isBig, ["工具"])).toBe(2);
  });

  it("counts the note's own links whose place ends up in another note", () => {
    const md = "# 一\n看 [[#一]] 與 [[#二]]\n# 二\n[[#^abc]] [[/開頭]] [[書籤#一]] [[#不存在]] [[外面]]\n";
    const parts = noteSplitParts(md, { kind: "heading", level: 1 });
    // [[#二]] (from 一), [[/開頭]], [[書籤#一]]; not [[#一]] (same part), [[#不存在]] and [[#^abc]] (never there), [[外面]].
    expect(brokenOwnLinks(md, parts, isBig, "toc")).toBe(3);
  });

  it("negative control: a note whose links all stay findable breaks none", () => {
    const md = "# 一\n[[#一]] [[外面]] [[書籤]]\n# 二\n[[#二]] https://example.com\n";
    const parts = noteSplitParts(md, { kind: "heading", level: 1 });
    expect(brokenOwnLinks(md, parts, isBig, "toc")).toBe(0);
    expect(brokenOwnLinks(md, parts, isBig, "first")).toBe(0);
  });

  it("keep first: a link in the kept part to the note's own kept heading still works", () => {
    const md = "# 一\n[[書籤#一]]\n# 二\nb\n";
    const parts = noteSplitParts(md, { kind: "heading", level: 1 });
    expect(brokenOwnLinks(md, parts, isBig, "first")).toBe(0);
    expect(brokenOwnLinks(md, parts, isBig, "toc")).toBe(1);
  });
});
