// An AI's answer as 「放進筆記」 writes it into the note: the `$$` fences of a formula the model wrote on the formula's own line
// (`$$\begin{aligned}` … `\end{aligned}$$`) moved onto lines of their own, as remark-math needs them (aiAnswerMath.ts says why and
// how). Nothing else changes, and whatever is unsure stays as the AI wrote it: this text is written into the person's note for good.
//
// The answer is given back as written when
// - it is longer than ANSWER_TIDY_MAX_CHARS;
// - a `$$` block of it is never closed (nothing is added to close it: its end is the AI's to say);
// - the note's parser, reading the tidied text in front of text that may come after it in the note, reads that text differently
//   from how it reads it behind the answer as written (and from how it reads it alone): see `readsLikeBefore`.

import { parseExportTree } from "@onden/markdown";
import { ANSWER_TIDY_MAX_CHARS, tidyAnswerFences } from "./aiAnswerMath";

type Node = { type: string; value?: string; position?: { start: { offset?: number } }; children?: Node[] };

// What may follow the answer in the note: the note's own text after the caret. The editor's caret is not known here (the
// editor puts the text in), so the text is a set of ordinary Markdown of each kind — a paragraph with inline math, a heading,
// a list, a quote, a code fence, a math block, a table, an indented line — read together, each set off from the one before by
// a thematic break (one reading of the lot, as one parse of a long answer is the cost).
const AFTERS = [
  "使用者後文 **t**",
  "之後 $$ y $$ 與 **t**",
  "# 使用者標題\n\n後文",
  "- 使用者項目\n- 二",
  "1. 一\n2. 二",
  "> 使用者原有引言",
  "```\ncode\n```",
  "$$\nx\n$$\n\n後文",
  "| a | b |\n| - | - |\n| 1 | 2 |",
  "    縮排的一行",
];
const BREAK = "\n\n***\n\n";
const ALL_AFTER = AFTERS.join(BREAK);
// What joins the answer: the first text only (the rest is set off by the break). Each kind that behaves differently joined.
const JOINED_AFTERS = [AFTERS[0]!, AFTERS[1]!, AFTERS[2]!, AFTERS[5]!, AFTERS[6]!].map((first) => [first, ...AFTERS.filter((x) => x !== first && !x.startsWith(" "))].join(BREAK));
const JOINED = ["\n\n", "\n"];
const APART = "\n\n***\n\n";
const endsInText = (text: string) => {
  const last = text.trimEnd().split("\n").pop() ?? "";
  return last !== "" && !/^[ >]*\$*[ \t]*$/.test(last) && !/`{3}|~{3}/.test(last);
};
const END = "ONDEN-END-OF-THE-ANSWER";

/** The kinds of the blocks and inline nodes that start at or after `from`, with the formula and code they hold. Lists and their items
 *  are left out: the text after may join a list the answer ends in, and that is not the answer being read worse. A leading line keeps
 *  the text from being read as a frontmatter, which would shift the offsets. */
function shapeFrom(text: string, from: number): string[] {
  const lead = ".\n\n";
  const shape: string[] = [];
  const walk = (node: Node) => {
    if ((node.position?.start.offset ?? 0) >= from + lead.length && node.type !== "root" && node.type !== "list" && node.type !== "listItem") {
      shape.push(/math|code|html/i.test(node.type) ? `${node.type}:${node.value ?? ""}` : node.type);
    }
    node.children?.forEach(walk);
  };
  walk(parseExportTree(lead + text) as unknown as Node);
  return shape;
}

const shapeAlone = (after: string) => shapeFrom(after, 0);
const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

const LEAD = ".\n\n";
type Root = Node & { children: Node[] };

/** The answer's last top-level block (or the last item of the list that is), from the start of its first line (a block read alone is read the same: the blocks before it
 *  decide nothing about the text after, once each of their `$$` blocks is closed), so the text after is read without the whole answer. */
function lastBlock(text: string, tree: Root): string {
  // The last block that starts before the END paragraph (or holds it, when a block of the answer ran on to it).
  const endAt = `${LEAD}${text}\n\n`.length;
  let last = tree.children.filter((child) => (child.position?.start.offset ?? 0) < endAt).pop();
  // A list is read from its last item: the items before it decide nothing about what follows.
  if (last?.type === "list") last = last.children?.[last.children.length - 1] ?? last;
  const at = (last?.position?.start.offset ?? LEAD.length) - LEAD.length;
  return text.slice(text.lastIndexOf("\n", at - 1) + 1);
}

/** Does the note's parser (the one the exports and the renderer read with) read the tidied answer well? Every `$$` block of it
 *  closes inside it, and the text that may follow is read as it is read alone, or as it is read behind the answer as written
 *  (which is no worse: the answer's own doing), apart from the answer and joined to it. */
function readsLikeBefore(written: string, tidied: string): boolean {
  const tree = parseExportTree(`${LEAD}${tidied}\n\n${END}`) as unknown as Root;
  const swallowed = (node: Node): boolean => (node.type === "math" && (node.value ?? "").includes(END)) || (node.children?.some(swallowed) ?? false);
  if (swallowed(tree)) return false;
  const tail = lastBlock(tidied, tree);
  // The answer as written is read in full only when the text after is read differently from how it is read alone.
  let writtenTail: string | undefined;
  const reads = (after: string, gap: string) => {
    const read = shapeFrom(tail + gap + after, tail.length + gap.length);
    if (same(read, shapeAlone(after))) return true;
    writtenTail ??= lastBlock(written, parseExportTree(`${LEAD}${written}\n\n${END}`) as unknown as Root);
    return same(read, shapeFrom(writtenTail + gap + after, writtenTail.length + gap.length));
  };
  if (!reads(ALL_AFTER, APART)) return false;
  return JOINED_AFTERS.every((after) => JOINED.every((gap) => (gap === "\n\n" || !endsInText(tidied)) ? reads(after, gap) : true));
}

/** `answer` as it is written into a note (see the top of this file). */
export function aiAnswerForNote(answer: string): string {
  if (!answer.includes("$$") || answer.length > ANSWER_TIDY_MAX_CHARS) return answer;
  const tidied = tidyAnswerFences(answer, false);
  return tidied === null || tidied === answer || !readsLikeBefore(answer, tidied) ? answer : tidied;
}
