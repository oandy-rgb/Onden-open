// Moving a block inside its note. Markdown is the stored text and its own syntax
// is what marks a block: nothing is written into the note to make one, and a move
// only changes which lines a block is on.
//
//   const block = movableBlockAt(markdown, pos);     // the block at a position, or null
//   const places = dropPlaces(markdown, block);      // where it could go
//   const moved = moveBlockTo(markdown, block, place); // the edits, or null
//
// What a block is:
//   - a top-level paragraph, quote/callout, code fence, `$$` block, table, HTML
//     block, thematic break, definition… (a picture or `![[…]]` alone in its
//     paragraph is named so);
//   - a heading with its whole section (up to the next heading of the same or a
//     higher level). Headings inside a list or quote belong to that block;
//   - a list item with its children. A list is not a block of its own.
//
// Where it can go (dropPlaces):
//   - a list item: before or after any list item whose marker is in the same
//     column, and — for an item in column 0 — between any two top-level blocks.
//     Its text never changes, so it is never re-indented;
//   - a heading's section: before another top-level heading of the same or a
//     higher level, or at the end, so it takes in nothing it did not have;
//   - anything else: between top-level blocks (never inside a list).
//
// A move swaps the block with the run of lines between it and the place; the
// blank lines around keep their positions, so moving back gives the same bytes.
// Where the new neighbours would read as one block, one blank line is added at
// that seam (and stays after moving back — the only case where the bytes
// differ). moveBlockTo reads the result again and answers null unless every block
// is the same block as before (kind, text, list depth) with only the moved one
// elsewhere, and the front matter is untouched: an unclosed fence or an
// indented block that would swallow its new neighbour is never moved there.

import type { List, ListItem, Paragraph, Root, RootContent } from "mdast";
import { blankFrontmatter, blocksParsable } from "./blocks.js";
import { stripCalloutMarker } from "./callouts.js";
import { embedLine } from "./embeds.js";
import { frontmatterLength } from "./frontmatter.js";
import { isImageName } from "./mediaTypes.js";
import { parserFor } from "./parsers.js";
import { stripLineMarker } from "./plainText.js";

type MovableBlockKind =
  | "paragraph" | "heading" | "listItem" | "quote" | "code" | "math" | "table" | "picture" | "embed" | "html" | "other";

/** Source offsets: `from` is the start of the block's first line, `to` the end of its last (before the newline). */
export type MovableBlock = { from: number; to: number; kind: MovableBlockKind };

/** The block goes before the line starting at `at`; `markdown.length` is the end of the note. */
export type Place = { at: number };

type BlockChange = { from: number; to: number; insert: string };

export type BlockMoveResult = {
  /** Edits on the present text, in order, not overlapping (CodeMirror's `changes`). */
  changes: BlockChange[];
  /** The stretches of the old text that now start elsewhere: the moved block first, then the run it passed.
   *  Whatever is attached to a position inside one belongs at `at` + (position − from) afterwards. */
  shifted: Array<{ from: number; to: number; at: number }>;
};

/** A top-level node of the note; `level` is a heading's. */
type Top = { from: number; to: number; kind: MovableBlockKind | "list"; level: number };
type Item = { from: number; to: number; column: number };
/** One block as the check compares it: list items at every depth, each without its sub-lists. */
type Entry = { from: number; kind: MovableBlockKind; depth: number; text: string };
type Shape = { top: Top[]; items: Item[]; entries: Entry[] };

const lineStartOf = (text: string, pos: number): number => (pos <= 0 ? 0 : text.lastIndexOf("\n", pos - 1) + 1);

/** The end of the last line with something on it before `pos` (its newline left out), or -1. */
function lastLineEnd(text: string, pos: number): number {
  let at = pos;
  while (at > 0 && /\s/.test(text[at - 1]!)) at--;
  if (at === 0) return -1;
  const newline = text.indexOf("\n", at);
  const end = newline === -1 || newline > pos ? pos : newline;
  return text[end - 1] === "\r" ? end - 1 : end;
}

/** The start of the first line with something on it after `pos`, or the text's length. */
function nextLineStart(text: string, pos: number): number {
  let at = pos;
  while (at < text.length && /\s/.test(text[at]!)) at++;
  return at === text.length ? at : lineStartOf(text, at);
}

/** A node's whole lines, or null when something else opens its first line (`- - a`). */
function linesOf(text: string, node: RootContent): { from: number; to: number } | null {
  const start = node.position!.start.offset!;
  const from = lineStartOf(text, start);
  if (text.slice(from, start).trim() !== "") return null;
  const end = node.position!.end.offset!;
  const newline = text.indexOf("\n", Math.max(from, lastContent(text, end) - 1));
  let to = newline === -1 ? text.length : newline;
  if (text[to - 1] === "\r") to--;
  return { from, to };
}

function lastContent(text: string, end: number): number {
  while (end > 0 && /\s/.test(text[end - 1]!)) end--;
  return end;
}

function kindOf(text: string, node: RootContent): Top["kind"] {
  switch (node.type) {
    case "paragraph": return paragraphKind(text, node);
    case "heading": case "code": case "math": case "table": case "html": case "list": return node.type;
    case "blockquote": return "quote";
    default: return "other";
  }
}

function paragraphKind(text: string, node: Paragraph): MovableBlockKind {
  if (node.children.every((child) => child.type === "image" || (child.type === "text" && !child.value.trim()))) return "picture";
  const embed = embedLine(text.slice(node.position!.start.offset!, node.position!.end.offset!));
  if (!embed) return "paragraph";
  return isImageName(embed.target) || embed.target.toLowerCase().endsWith(".excalidraw") ? "picture" : "embed";
}

/** Every list item of `list` and of the lists directly inside them, with the lines each has to itself. */
function readList(text: string, list: List, depth: number, items: Item[], entries: Entry[]): void {
  for (const item of list.children as ListItem[]) {
    const lines = linesOf(text, item);
    const lists = item.children.filter((child): child is List => child.type === "list");
    if (lines) {
      items.push({ ...lines, column: item.position!.start.offset! - lines.from });
      const own: string[] = [];
      let at = lines.from;
      for (const sub of lists) {
        const span = linesOf(text, sub);
        if (!span) continue;
        own.push(text.slice(at, span.from).trimEnd());
        at = span.to;
      }
      own.push(text.slice(at, lines.to).trimEnd());
      entries.push({ from: lines.from, kind: "listItem", depth, text: own.filter(Boolean).join("\n") });
    }
    for (const sub of lists) readList(text, sub, depth + 1, items, entries);
  }
}

let last: { markdown: string; shape: Shape } | null = null;

/** One parse per text: hovering and dragging ask about the same note again and again. */
function shapeOf(markdown: string): Shape {
  if (last?.markdown === markdown) return last.shape;
  const source = blankFrontmatter(markdown);
  const tree = parserFor("anchors").parse(source) as Root;
  const shape: Shape = { top: [], items: [], entries: [] };
  for (const node of tree.children) {
    const lines = linesOf(source, node);
    if (!lines) continue;
    // A setext heading under a link definition is reported as starting at the definition: it starts after it.
    const before = shape.top[shape.top.length - 1];
    if (before && lines.from <= before.to) {
      lines.from = nextLineStart(source, before.to);
      if (lines.from > lines.to) continue;
      const entry = shape.entries[shape.entries.length - 1];
      if (entry && entry.from === lines.from) continue;
    }
    const kind = kindOf(source, node);
    shape.top.push({ ...lines, kind, level: node.type === "heading" ? node.depth : 0 });
    if (node.type === "list") readList(source, node, 0, shape.items, shape.entries);
    else shape.entries.push({ from: lines.from, kind: kind as MovableBlockKind, depth: 0, text: source.slice(lines.from, lines.to) });
  }
  last = { markdown, shape };
  return shape;
}

/** The block `pos` is in: the innermost list item, a heading's section when `pos` is on the heading itself, else
 *  the top-level block. Null on a blank line, in front matter, and in a note too long to read (BLOCK_PARSE_MAX). */
export function movableBlockAt(markdown: string, pos: number): MovableBlock | null {
  if (!blocksParsable(markdown)) return null;
  const { top, items } = shapeOf(markdown);
  const holds = (b: { from: number; to: number }) => pos >= b.from && pos <= b.to;
  const item = items.filter(holds).sort((a, b) => a.to - a.from - (b.to - b.from))[0];
  if (item) return { from: item.from, to: item.to, kind: "listItem" };
  const index = top.findIndex(holds);
  const node = top[index];
  if (!node || node.kind === "list") return null;
  if (node.kind !== "heading") return { from: node.from, to: node.to, kind: node.kind };
  let next = index + 1;
  while (next < top.length && !(top[next]!.kind === "heading" && top[next]!.level <= node.level)) next++;
  return { from: node.from, to: top[next - 1]!.to, kind: "heading" };
}

/** Where `block` may be put, in document order. A place that would change what any block is (moveBlockTo reads the
 *  result) is only refused there; a place next to the block itself changes nothing. */
export function dropPlaces(markdown: string, block: MovableBlock): Place[] {
  if (!blocksParsable(markdown)) return [];
  const { top, items } = shapeOf(markdown);
  const at = new Set<number>();
  const betweenBlocks = () => { for (const node of top) at.add(node.from); at.add(markdown.length); };
  if (block.kind === "listItem") {
    const column = items.find((item) => item.from === block.from)?.column;
    if (column === undefined) return [];
    for (const item of items) {
      if (item.column !== column) continue;
      at.add(item.from);
      at.add(nextLineStart(markdown, item.to));
    }
    if (column === 0) betweenBlocks();
  } else if (block.kind === "heading") {
    const level = top.find((node) => node.from === block.from)?.level ?? 0;
    for (const node of top) if (node.kind === "heading" && node.level <= level) at.add(node.from);
    at.add(markdown.length);
  } else betweenBlocks();
  return [...at].filter((pos) => pos < block.from || pos > block.to).sort((a, b) => a - b).map((pos) => ({ at: pos }));
}

/** A block's source without what only says which kind of block it is (fences, a table's rules and pipes, line and
 *  callout markers): the lines to name it by. */
export function blockWordLines(source: string): string {
  return source.replace(/^\s*(?:(?:```+|~~~+)[\w-]*|\$\$|\|?[-:| ]+\|?)\s*$/gm, "")
    .split("\n").map((line) => stripCalloutMarker(stripLineMarker(line)).replace(/\|/g, " ")).join("\n");
}

/** The text after `changes`. */
function applyBlockChanges(markdown: string, changes: readonly BlockChange[]): string {
  let out = "";
  let at = 0;
  for (const change of changes) {
    out += markdown.slice(at, change.from) + change.insert;
    at = change.to;
  }
  return out + markdown.slice(at);
}

/** Which of the three seams a move makes get one more newline, fewest first. */
const SEAMS: ReadonlyArray<readonly [boolean, boolean, boolean]> = [
  [false, false, false], [false, true, false], [false, false, true], [true, false, false],
  [false, true, true], [true, true, false], [true, false, true], [true, true, true],
];

/** Put `block` at `place`. Null when that leaves the text as it is, or would change what a block is. */
export function moveBlockTo(markdown: string, block: MovableBlock, place: Place): BlockMoveResult | null {
  if (!blocksParsable(markdown) || (place.at >= block.from && place.at <= block.to)) return null;
  const down = place.at > block.to;
  // The run passed over: the lines between the block and the place.
  const passedFrom = down ? nextLineStart(markdown, block.to) : place.at;
  const passedTo = lastLineEnd(markdown, down ? place.at : block.from);
  if (down ? passedFrom >= place.at || passedTo <= passedFrom : passedTo <= passedFrom) return null;
  const [first, second] = down
    ? [block, { from: passedFrom, to: passedTo }]
    : [{ from: passedFrom, to: passedTo }, block];
  const text = markdown.slice(block.from, block.to);
  const gap = markdown.slice(first.to, second.from);
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const before = lastLineEnd(markdown, first.from);
  const after = nextLineStart(markdown, second.to);
  // A seam can take a newline only while it has no blank line, so they never pile up.
  const tight = (from: number, to: number) => from >= 0 && to < markdown.length && markdown.slice(from, to).split("\n").length === 2;
  const can = [tight(before, first.from), tight(first.to, second.from), tight(second.to, after)];

  const { entries } = shapeOf(markdown);
  const moved = entries.filter((e) => e.from >= block.from && e.from < block.to);
  const rest = entries.filter((e) => e.from < block.from || e.from >= block.to);
  const index = rest.filter((e) => e.from < place.at).length;
  const expected = [...rest.slice(0, index), ...moved, ...rest.slice(index)];
  const front = markdown.slice(0, frontmatterLength(markdown));

  for (const seams of SEAMS) {
    if (seams.some((wanted, i) => wanted && !can[i])) continue;
    const [lead, middle, trail] = seams.map((wanted) => (wanted ? newline : "")) as [string, string, string];
    const changes: BlockChange[] = down
      ? [{ from: first.from, to: second.from, insert: lead }, { from: second.to, to: second.to, insert: gap + middle + text + trail }]
      : [{ from: first.from, to: first.from, insert: lead + text + gap + middle }, { from: first.to, to: second.to, insert: trail }];
    const result = applyBlockChanges(markdown, changes);
    if (frontmatterLength(result) !== front.length || !result.startsWith(front) || !sameBlocks(expected, result)) continue;
    const passed = second === block ? first : second;
    const at = down
      ? first.from + lead.length + (passed.to - passed.from) + gap.length + middle.length
      : first.from + lead.length;
    const passedAt = down ? first.from + lead.length : at + text.length + gap.length + middle.length;
    return { changes, shifted: [{ from: block.from, to: block.to, at }, { from: passed.from, to: passed.to, at: passedAt }] };
  }
  return null;
}

/** The next place `block` can go in one direction (-1 up, 1 down), with the move; null at the end of its road.
 *  `open` leaves out places the caller will not use (an editor's folded sections). */
export function moveBlockStep(markdown: string, block: MovableBlock, direction: -1 | 1, open: (at: number) => boolean = () => true): BlockMoveResult | null {
  const places = dropPlaces(markdown, block).filter((place) => (direction < 0 ? place.at < block.from : place.at > block.to) && open(place.at));
  if (direction < 0) places.reverse();
  for (const place of places) {
    const moved = moveBlockTo(markdown, block, place);
    if (moved) return moved;
  }
  return null;
}

function sameBlocks(expected: readonly Entry[], result: string): boolean {
  const { entries } = shapeOf(result);
  return entries.length === expected.length && entries.every((e, i) => {
    const want = expected[i]!;
    return e.kind === want.kind && e.depth === want.depth && e.text === want.text;
  });
}
