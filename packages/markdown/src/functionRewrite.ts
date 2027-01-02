// `@onden/markdown/function-rewrite`: the old way of writing a function (`{task}`, a word of the `{…}`) rewritten the
// new way (`{{task}}`). Only the words the caller says count are moved; everything else stays, character for character.

import type { BlockFunction } from "./blockFunctions.js";
import { functionWord } from "./blockFunctions.js";
import { parseBlocks, type ParsedBlock } from "./blocks.js";

/** Which function the word `written` in `block`'s `{…}` makes the block, or null when it is just a tag there. */
export type FunctionOfTag = (block: Pick<ParsedBlock, "checkbox">, written: string) => BlockFunction | null;

const lineAt = (text: string, offset: number): string => text.slice(text.lastIndexOf("\n", offset - 1) + 1, offset);
/** Quoted text is left alone: a quote's own line, and any block that starts or ends on a `>` line. */
const quoted = (text: string, block: ParsedBlock): boolean =>
  block.kind === "quote" || [block.start, block.marks.tagSlot!.from].some((at) => /^[ \t]*>/.test(lineAt(text, at)));

const sorted = (words: readonly string[]) => [...words].sort().join("\u0000");

/** `markdown` with every counting word of a `{…}` written as its `{{function}}`, or null when there is none. Also null
 *  when the result would not read as the same blocks with the same tags and functions: such a note stays as written. */
export function rewriteFunctionWords(markdown: string, functionOfTag: FunctionOfTag): string | null {
  const blocks = parseBlocks(markdown);
  let out = markdown;
  const expected = blocks.map((b) => ({ tags: b.tags, functions: b.functions as readonly string[] }));
  // back to front, so the places still to do stay true
  const order = blocks.map((block, index) => ({ block, index })).filter(({ block }) => block.marks.tagSlot)
    .sort((a, b) => b.block.marks.tagSlot!.from - a.block.marks.tagSlot!.from);
  for (const { block, index } of order) {
    if (quoted(markdown, block)) continue;
    const { from, to } = block.marks.tagSlot!;
    const moved: BlockFunction[] = [];
    const movedWords = new Set<string>();
    const kept = markdown.slice(from + 1, to - 1).split(",").filter((entry) => {
      const written = entry.trim();
      const fn = written === "" || written.includes(":") ? null : functionOfTag(block, written);
      if (!fn) return true;
      moved.push(fn);
      movedWords.add(written);
      return false;
    });
    if (moved.length === 0) continue;
    const added = [...new Set(moved)].filter((fn) => !block.functions.includes(fn)).map(functionWord).join(" ");
    const slot = kept.some((entry) => entry.trim() !== "") ? `{${kept.join(",").trimStart()}}` : "";
    const written = [slot, added].filter(Boolean).join(" ");
    // nothing left to write (`{task} {{task}}`): the blanks before the `{…}` go with it
    let start = from;
    if (written === "") while (out[start - 1] === " " || out[start - 1] === "\t") start--;
    out = out.slice(0, start) + written + out.slice(to);
    expected[index] = { tags: block.tags.filter((t) => !movedWords.has(t)), functions: [...new Set([...block.functions, ...moved])] };
  }
  if (out === markdown) return null;
  const now = parseBlocks(out);
  const same = now.length === blocks.length && now.every((b, i) => b.kind === blocks[i]!.kind && b.checkbox?.checked === blocks[i]!.checkbox?.checked
    && sorted(b.tags) === sorted(expected[i]!.tags) && sorted(b.functions) === sorted(expected[i]!.functions));
  return same ? out : null;
}
