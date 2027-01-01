// The blocks that carry a `{{function}}` (blockFunctions.ts): listing them, and taking the word out again. A subpath of
// its own (`@onden/markdown/function-blocks`); what a function is stays blocks.ts's parse.

import { blockFunctionNames, type BlockFunction } from "./blockFunctions.js";
import { trailingGroups, withoutLineTrailers } from "./blockId.js";
import { blockTagSlotsIn, parseBlocks, type BlockKind } from "./blocks.js";

/** One block that carries a `{{function}}`: its scope, and what it reads as (marks and ids left off). */
type FunctionBlock = { kind: BlockKind; start: number; end: number; text: string };

/** Every block that carries `{{fn}}`, in document order. Empty for a body over BLOCK_PARSE_MAX, as parseBlocks. */
export function functionBlocks(markdown: string, fn: BlockFunction): FunctionBlock[] {
  if (!mayWrite(markdown, fn)) return [];
  return parseBlocks(markdown)
    .filter((block) => block.functions.includes(fn))
    .map(({ kind, start, end }) => ({ kind, start, end, text: withoutLineTrailers(markdown.slice(start, end)).trim() }));
}

/** Whether `text` has the letters of a `{{fn}}` at all: the parse is not worth it otherwise. */
function mayWrite(text: string, fn: BlockFunction): boolean {
  const lower = text.toLowerCase();
  return blockFunctionNames(fn).some((name) => lower.includes(name)) && (text.includes("{{") || text.includes("｛｛"));
}

/** `markdown` without the `{{fn}}` marks: of the block that starts at `start`, or of every block. The words stay; a
 *  line that was the mark alone goes with it. */
export function withoutBlockFunction(markdown: string, fn: BlockFunction, start?: number): string {
  if (!mayWrite(markdown, fn)) return markdown;
  const runs = blockTagSlotsIn(markdown, 0, markdown.length)
    .filter((slot) => slot.functions.includes(fn) && (start === undefined || slot.start === start))
    .flatMap((slot) => (slot.run ? [slot.run] : []))
    .sort((a, b) => b.from - a.from);
  let out = markdown;
  for (const run of runs) {
    const lineStart = out.lastIndexOf("\n", run.to - 1) + 1;
    // From the end, so that each group's offsets still hold.
    for (const group of trailingGroups(out, lineStart, run.to).reverse()) {
      if (group.fn !== fn) continue;
      let from = group.from, to = group.to;
      while (from > lineStart && (out[from - 1] === " " || out[from - 1] === "\t")) from--;
      if (from === lineStart) while (out[to] === " " || out[to] === "\t") to++;
      out = out.slice(0, from) + out.slice(to);
    }
    const nl = out.indexOf("\n", lineStart);
    const end = nl === -1 ? out.length : nl;
    if (out.slice(lineStart, end).trim() === "") {
      // The mark's own line: drop it, and one of the blank lines it leaves doubled.
      let from = lineStart, to = nl === -1 ? out.length : nl + 1;
      if ((from === 0 || out.slice(0, from).endsWith("\n\n")) && out[to] === "\n") to++;
      else if (to === out.length && out.slice(0, from).endsWith("\n\n")) from--;
      out = out.slice(0, from) + out.slice(to);
    }
  }
  return out;
}
