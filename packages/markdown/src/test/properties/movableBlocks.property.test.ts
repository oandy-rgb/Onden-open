// Property tests for moving blocks (movableBlocks.ts) through the package entry. DB-free; seed and run count from
// PROPS_SEED / PROPS_RUNS. Notes are random mixes of every kind of block, joined tight or loose, so that the hard
// neighbours (a paragraph under a list, `---` under a paragraph, an unclosed fence) turn up.

import { describe, it, expect } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { dropPlaces, movableBlockAt, moveBlockTo, type MovableBlock } from "../../movableBlocks.js";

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

const fcOpts = { seed: PROPS_SEED, numRuns: PROPS_RUNS };
console.log(`[movableBlocks properties] seed ${PROPS_SEED} (replay with PROPS_SEED=${PROPS_SEED}), runs ${PROPS_RUNS}`);

const word = fc.constantFrom("alpha", "beta", "中文", "😀", "x y", "a b {tag}", "see [r]", "note[^f]", "`code`", "two  ");
const blockText = fc.oneof(
  word,
  fc.tuple(word, word).map(([a, b]) => `${a}\n${b}`),
  fc.tuple(fc.constantFrom("# ", "## ", "### "), word).map(([h, w]) => h + w),
  word.map((w) => `${w}\n===`),
  fc.array(fc.tuple(fc.constantFrom("- ", "* ", "1. ", "- [ ] ", "  - ", "    - "), word), { minLength: 1, maxLength: 4 })
    .map((items) => items.map(([m, w]) => m + w).join("\n")),
  word.map((w) => `> ${w}`),
  word.map((w) => `> [!note] ${w}\n> more`),
  word.map((w) => "```\n" + w + "\n\n# not a heading\n```"),
  fc.constantFrom("```\nunclosed", "    indented code", "$$\n# x\n$$", "---", "***", "<div>\nhtml\n</div>", "<!-- c -->"),
  word.map((w) => `| a | b |\n| - | - |\n| 1 | ${w} |`),
  fc.constantFrom("![p](/api/media/1.png)", "![[photo.png]]", "![[Another note]]", "[r]: https://example.com", "[^f]: a footnote\n    second line"),
);
const note = fc.record({
  blocks: fc.array(fc.tuple(blockText, fc.constantFrom("\n\n", "\n\n", "\n", "\n\n\n")), { maxLength: 9 }),
  front: fc.boolean(),
  crlf: fc.boolean(),
  lastNewline: fc.boolean(),
}).map(({ blocks, front, crlf, lastNewline }) => {
  let text = blocks.map(([b, gap], i) => (i < blocks.length - 1 ? b + gap : b)).join("");
  if (front) text = `---\ntitle: t\n---\n\n${text}`;
  if (lastNewline && text) text += "\n";
  return crlf ? text.replace(/\n/g, "\r\n") : text;
});

/** Every block of the note, at each line it can be asked for. */
function blocksOf(markdown: string): MovableBlock[] {
  const found = new Map<string, MovableBlock>();
  for (let pos = 0; pos <= markdown.length; pos++) {
    if (pos > 0 && markdown[pos - 1] !== "\n") continue;
    let at = pos;
    while (markdown[at] === " " || markdown[at] === "\t") at++;
    const block = movableBlockAt(markdown, at);
    if (block) found.set(`${block.from}:${block.to}`, block);
  }
  return [...found.values()];
}

const anyMove = fc.record({ markdown: note, which: fc.nat(), where: fc.nat() }).map(({ markdown, which, where }) => {
  const blocks = blocksOf(markdown);
  const block = blocks.length ? blocks[which % blocks.length]! : null;
  const places = block ? dropPlaces(markdown, block) : [];
  const moves = block ? places.map((p) => moveBlockTo(markdown, block, p)).filter((m) => m !== null) : [];
  return { markdown, block, move: moves.length ? moves[where % moves.length]! : null };
});

const textOf = (markdown: string, block: { from: number; to: number }) => markdown.slice(block.from, block.to);
/** The note's lines that hold something, sorted. */
const lines = (markdown: string) => markdown.split(/\r?\n/).filter((l) => l.trim() !== "").sort();

describe("moving a block", () => {
  it("changes no character but which lines things are on", () => {
    fc.assert(fc.property(anyMove, ({ markdown, move }) => {
      if (!move) return;
      const after = applyBlockChanges(markdown, move.changes);
      expect(lines(after)).toEqual(lines(markdown));
      expect(after.endsWith("\n")).toBe(markdown.endsWith("\n"));
      if (markdown.includes("\r\n")) expect(/(^|[^\r])\n/.test(after)).toBe(false);
      if (markdown.startsWith("---\ntitle")) expect(after.startsWith("---\ntitle: t\n---\n")).toBe(true);
      expect(/(\r?\n){4}/.test(after) && !/(\r?\n){4}/.test(markdown)).toBe(false);
      for (const run of move.shifted) expect(after.slice(run.at, run.at + run.to - run.from)).toBe(markdown.slice(run.from, run.to));
    }), fcOpts);
  });

  it("is found again at its new place with the same kind and text", () => {
    fc.assert(fc.property(anyMove, ({ markdown, block, move }) => {
      if (!block || !move) return;
      const after = applyBlockChanges(markdown, move.changes);
      const at = move.shifted[0]!.at;
      let pos = at;
      while (after[pos] === " " || after[pos] === "\t") pos++;
      const again = movableBlockAt(after, pos);
      expect(again).toEqual({ from: at, to: at + block.to - block.from, kind: block.kind });
      expect(textOf(after, again!)).toBe(textOf(markdown, block));
    }), fcOpts);
  });

  it("moved back, gives the same text; only blank lines added at a seam may stay", () => {
    fc.assert(fc.property(anyMove, ({ markdown, block, move }) => {
      if (!block || !move) return;
      const after = applyBlockChanges(markdown, move.changes);
      const moved = { from: move.shifted[0]!.at, to: move.shifted[0]!.at + block.to - block.from, kind: block.kind };
      // Where it came from: before the run that took its place, or (it moved up) after that run.
      const passed = move.shifted[1]!;
      const down = moved.from > block.from;
      let place = passed.at;
      if (!down) {
        place = passed.at + (passed.to - passed.from);
        while (place < after.length && /\s/.test(after[place]!)) place++;
        if (place < after.length) place = after.lastIndexOf("\n", place - 1) + 1;
      }
      const back = moveBlockTo(after, moved, { at: place });
      expect(back, JSON.stringify({ markdown, after })).not.toBeNull();
      const again = applyBlockChanges(after, back!.changes);
      const added = after.length - markdown.length;
      if (added === 0) expect(again).toBe(markdown);
      else expect(again.replace(/(\r?\n)+/g, "\n")).toBe(markdown.replace(/(\r?\n)+/g, "\n"));
    }), fcOpts);
  });

  it("keeps every other block, in order", () => {
    fc.assert(fc.property(anyMove, ({ markdown, block, move }) => {
      if (!block || !move || block.kind === "heading" || block.kind === "listItem") return;
      const after = applyBlockChanges(markdown, move.changes);
      // Leaf blocks only: a heading's section and an item's subtree are expected to gain or lose what passed them.
      const others = (md: string, from: number) => blocksOf(md)
        .filter((b) => b.kind !== "heading" && b.kind !== "listItem" && b.from !== from)
        .map((b) => `${b.kind}|${textOf(md, b)}`);
      expect(others(after, move.shifted[0]!.at)).toEqual(others(markdown, block.from));
    }), fcOpts);
  });
});
