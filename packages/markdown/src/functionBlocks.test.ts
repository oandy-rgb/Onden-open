import { describe, it, expect } from "vitest";
import { parseBlocks } from "./blocks.js";
import { functionBlocks, withoutBlockFunction } from "./functionBlocks.js";

describe("skill and memory marks", () => {
  it("are functions in English and Chinese, never tags", () => {
    expect(parseBlocks("a {{skill}} {{memory}}")[0]).toMatchObject({ functions: ["skill", "memory"], tags: [] });
    expect(parseBlocks("a {{技能}} {{記憶}}")[0]!.functions).toEqual(["skill", "memory"]);
  });
  it("lists each marked block with its words, code left out", () => {
    const md = "交作業用 LaTeX {{memory}}\n\n```\nx {{memory}}\n```\n\n`{{memory}}`\n\n- 喝水 {{記憶}}";
    expect(functionBlocks(md, "memory").map((b) => b.text)).toEqual(["交作業用 LaTeX", "- 喝水"]);
  });
  it("takes one block's mark away and keeps its words", () => {
    const md = "a {{memory}}\n\nb {t} {{memory}} {{task}}";
    const second = functionBlocks(md, "memory")[1]!;
    expect(withoutBlockFunction(md, "memory", second.start)).toBe("a {{memory}}\n\nb {t} {{task}}");
  });
  it("takes every mark away, and the line that was only a mark", () => {
    expect(withoutBlockFunction("{{skill}}\n\n步驟一 {{技能}}\n", "skill")).toBe("步驟一\n");
    expect(withoutBlockFunction("步驟\n\n{{skill}}", "skill")).toBe("步驟\n");
    expect(withoutBlockFunction("x\n\n`{{skill}}` 是字", "skill")).toBe("x\n\n`{{skill}}` 是字");
  });
});
