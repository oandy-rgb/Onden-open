import { describe, it, expect } from "vitest";
import { BLOCK_PARSE_MAX } from "./blocks.js";
import { blockWordLines, dropPlaces, movableBlockAt, moveBlockTo, moveBlockStep } from "./movableBlocks.js";

/** The note after a move's edits, as an editor applies them. */
function applyBlockChanges(markdown: string, changes: readonly { from: number; to: number; insert: string }[]): string {
  let out = "";
  let at = 0;
  for (const change of changes) {
    out += markdown.slice(at, change.from) + change.insert;
    at = change.to;
  }
  return out + markdown.slice(at);
}

/** The note after moving the block holding `word` one step, or null. */
const step = (markdown: string, word: string, direction: -1 | 1): string | null => {
  const block = movableBlockAt(markdown, markdown.indexOf(word));
  if (!block) throw new Error(`no block at ${word}`);
  const moved = moveBlockStep(markdown, block, direction);
  return moved && applyBlockChanges(markdown, moved.changes);
};
const kindAt = (markdown: string, word: string) => movableBlockAt(markdown, markdown.indexOf(word))?.kind;

describe("what a block is", () => {
  it("names each kind", () => {
    const md = "text\n\n# Head\n\n- item\n\n> [!note] quoted\n\n```\ncode\n```\n\n$$\nmath\n$$\n\n| t |\n| - |\n\n![p](x.png)\n\n![[photo.png]]\n\n![[Note]]\n\n<div>\nhtml\n</div>\n\n---\n";
    expect(["text", "Head", "item", "quoted", "code", "math", "| t |", "![p]", "photo", "Note]]", "html", "---"].map((w) => kindAt(md, w)))
      .toEqual(["paragraph", "heading", "listItem", "quote", "code", "math", "table", "picture", "picture", "embed", "html", "other"]);
  });

  it("is nothing on a blank line, in front matter, or in a note too long to read", () => {
    const md = "---\ntitle: a\n---\n\nbody";
    expect(movableBlockAt(md, 5)).toBeNull();
    expect(movableBlockAt("a\n\nb", 2)).toBeNull();
    const long = `${"a".repeat(BLOCK_PARSE_MAX)}\n\nb`;
    expect(movableBlockAt(long, 0)).toBeNull();
    expect(dropPlaces(long, { from: 0, to: 1, kind: "paragraph" })).toEqual([]);
    expect(moveBlockTo(long, { from: 0, to: 1, kind: "paragraph" }, { at: long.length })).toBeNull();
  });
});

describe("naming a block", () => {
  it("keeps the words and drops what only says the kind", () => {
    const words = (md: string) => blockWordLines(md).split("\n").map((line) => line.trim()).filter(Boolean);
    expect(words("> [!note] Title\n> body")).toEqual(["Title", "body"]);
    expect(words("```js\nconst a = 1;\n```")).toEqual(["const a = 1;"]);
    expect(words("| a | b |\n| - | - |\n| 1 | 2 |").map((line) => line.replace(/\s+/g, " "))).toEqual(["a b", "1 2"]);
  });
});

describe("moving", () => {
  it("swaps two paragraphs and leaves the blank lines where they were", () => {
    expect(step("one\n\ntwo\n\n\nthree", "one", 1)).toBe("two\n\none\n\n\nthree");
  });

  it("changes nothing at the ends of the note", () => {
    expect(step("one\n\ntwo", "one", -1)).toBeNull();
    expect(step("one\n\ntwo", "two", 1)).toBeNull();
  });

  it("keeps a missing last newline, and CRLF", () => {
    expect(step("one\r\n\r\ntwo", "two", -1)).toBe("two\r\n\r\none");
  });

  it("adds a blank line only where two blocks would merge", () => {
    expect(step("# H\ntext\n\nmore", "more", -1)).toBe("# H\nmore\n\ntext");
    expect(step("text\n- a", "text", 1)).toBe("- a\n\ntext");
    expect(step("a\n\n---\n\nb", "---", -1)).toBe("---\n\na\n\nb");
    expect(step("one\n\n| a |\n| - |\n\ntwo\n# H\nthree", "three", -1)).toContain("three");
  });

  it("does not let a list absorb a paragraph, or a table a line", () => {
    const md = "| a |\n| - |\n| 1 |\n\nx\n\ny";
    expect(step(md, "x", -1)).toBe("x\n\n| a |\n| - |\n| 1 |\n\ny");
  });

  it("keeps front matter first", () => {
    expect(step("---\ntitle: a\n---\n\none\n\ntwo", "two", -1)).toBe("---\ntitle: a\n---\n\ntwo\n\none");
    // A thematic break at the top of a note would open front matter with the next one.
    expect(step("a\n\n---\n\nb\n\n---", "---", -1)).toBeNull();
  });

  it("moves a heading with its whole section, past sections of its level or higher", () => {
    const md = "# A\n\na\n\n## A1\n\na1\n\n# B\n\nb";
    expect(step(md, "# B", -1)).toBe("# B\n\nb\n\n# A\n\na\n\n## A1\n\na1");
    expect(step(md, "## A1", 1)).toBe(md.replace("## A1\n\na1\n\n# B\n\nb", "# B\n\nb\n\n## A1\n\na1"));
  });

  it("moves a list item with its children, among items in the same column", () => {
    const md = "- a\n  - a1\n- b\n- c";
    expect(step(md, "- b", -1)).toBe("- b\n- a\n  - a1\n- c");
    expect(step(md, "- a\n", 1)).toBe("- b\n- a\n  - a1\n- c");
    expect(step("- a\n  - x\n  - y", "- y", -1)).toBe("- a\n  - y\n  - x");
    // The only child has nowhere to go: its text would have to be indented differently.
    expect(step("- a\n  - x", "- x", -1)).toBeNull();
  });

  it("lets a top-level item leave its list, but no paragraph into one", () => {
    const md = "- a\n- b\n\ntext";
    expect(step(md, "- b", 1)).toBe("- a\n\ntext\n\n- b");
    expect(step(md, "text", -1)).toBe("text\n\n- a\n- b");
  });

  it("takes the {tag} marks along", () => {
    expect(step("one {考點}\n\ntwo", "one", 1)).toBe("two\n\none {考點}");
  });

  it("keeps footnotes and link definitions working", () => {
    expect(step("see[^1]\n\n[^1]: note", "[^1]: note", -1)).toBe("[^1]: note\n\nsee[^1]");
  });

  it("leaves an unclosed fence where it is, and nothing moves past it into it", () => {
    const md = "a\n\n```\nopen";
    expect(step(md, "```", -1)).toBeNull();
    expect(step(md, "a", 1)).toBeNull();
  });

  it("a setext heading under a link definition is its own block", () => {
    const md = "[r]: https://e.com\nalpha\n===\n\nz";
    expect(movableBlockAt(md, md.indexOf("alpha"))).toMatchObject({ from: md.indexOf("alpha"), kind: "heading" });
  });

  it("goes to any offered place and reports where both runs went", () => {
    const md = "a\n\nb\n\nc";
    const block = movableBlockAt(md, 0)!;
    expect(dropPlaces(md, block).map((p) => p.at)).toEqual([3, 6, md.length]);
    expect(moveBlockTo(md, block, { at: md.length })!.shifted).toEqual([{ from: 0, to: 1, at: 6 }, { from: 3, to: 7, at: 0 }]);
    expect(moveBlockTo(md, block, { at: 3 })).toBeNull();
  });
});
