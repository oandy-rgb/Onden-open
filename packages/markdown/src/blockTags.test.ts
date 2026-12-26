import { describe, expect, it } from "vitest";
import { renameBlockTags } from "./blockTags.js";

const rename = (written: string) => (written.toLowerCase() === "old" ? "new" : null);

describe("renameBlockTags", () => {
  it("renames in every kind of block and keeps the rest of the text", () => {
    expect(renameBlockTags("# h {old}\n\n- item {OLD, x}\n  - inner {old}\n\n> quote {old}\n\npara {old}\n", rename))
      .toBe("# h {new}\n\n- item {new, x}\n  - inner {new}\n\n> quote {new}\n\npara {new}\n");
  });

  it("writes a name once and keeps `key: value` entries", () => {
    expect(renameBlockTags("p {old, new, k: v}", rename)).toBe("p {new, k: v}");
  });

  it("leaves braces that are only text, and a body with nothing to rename, as they are", () => {
    const text = "`code {old}`\n\n```\n{old}\n```\n\n\\{old}\n\nother {keep,  spaced}";
    expect(renameBlockTags(text, rename)).toBe(text);
  });

  it("keeps the old name when the new one cannot sit in braces", () => {
    expect(renameBlockTags("p {old}", () => "a, b")).toBe("p {old}");
  });
});
