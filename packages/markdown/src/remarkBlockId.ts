// remark plugin that tags each block a paragraph anchor starts (`data-block-id="id"`: the scroll target of a link to
// the paragraph and the badge of how many notes cite it) and hides the block's `{tag, …}` mark from rendered output.
// The anchors are block_anchors rows of the note being rendered (the text carries no `^id`), passed as the plugin's
// option; blocks.ts reads the tree remark already parsed, so the page, the block preview (extractBlock) and block
// nodes agree on which block an anchor is: a paragraph, heading, list item, quote, list or table.
//
// The `{a, b}` at the end of a block's line is cut by the same scan (blocks.ts treeMarks: escaped, in code or a link,
// empty and `{key: value}` braces stay as written), and the block gets `data-block-tags="a,b"` for styling. The
// names are not shown: a published site must not expose a private tag. The marks stay in the markdown source (so
// round-trip is safe); only the visible HTML omits them.

import type { Plugin } from "unified";
import type { Root, Parent, RootContent, Text } from "mdast";
import { childAt, treeAnchorTargets, treeMarks } from "./blocks.js";
import type { Span } from "./blocks.js";
import { trailingGroups } from "./blockId.js";

type HProps = { data?: { hProperties?: Record<string, unknown> } };
// mdast's types leave out the hast data path; remark-rehype reads it
// (`<li data-block-id="xxx">`).
function setProps(target: Parent, props: Record<string, string>): void {
  const holder = target as HProps;
  const data = (holder.data ??= {});
  data.hProperties = { ...(data.hProperties ?? {}), ...props };
}

export type BlockAnchorRange = { id: string; from: number; to: number };

export const remarkBlockId: Plugin<[{ anchors?: readonly BlockAnchorRange[] }?], Root> = (options) => (tree, file) => {
  const source = String(file.value ?? "");
  for (const { id, target } of treeAnchorTargets(tree, source, options?.anchors ?? [])) setProps(target, { "data-block-id": id });
  const { tagMarks } = treeMarks(tree, source);
  const cuts = new Map<Text, Cut>();
  for (const { tags, mark, target, markIn } of tagMarks) {
    if (tags.length > 0) setProps(target, { "data-block-tags": tags.join(",") });
    cutMark(cuts, markIn, mark, source);
  }
  for (const [text, cut] of cuts) applyCut(text, cut);
};

/** A text node being cut: its lines (null once nothing is left of one), the
 *  offsets in the source where each but the first starts, and the path to it
 *  from the container of its marks. Split and joined once however many of its
 *  lines carry a mark: a long quote has one per line. */
type Cut = { lines: (string | null)[]; breaks: number[]; path: Parent[] };

/** Cut the `{…}` at `mark` out of the text that holds it, inside
 *  `container`. It ends its line of the source, but not always its text node:
 *  a quote's or a list item's first line is followed by more of the same
 *  paragraph. */
function cutMark(cuts: Map<Text, Cut>, container: Parent, mark: Span, source: string): void {
  const path: Parent[] = [];
  let node: Parent | RootContent = container;
  while (node.type !== "text") {
    const hit = childAt(node, mark.from);
    if (!hit) return;
    path.push(node as Parent);
    node = hit;
  }
  const text = node as Text;
  let cut = cuts.get(text);
  if (!cut) {
    const from = text.position!.start.offset!;
    const breaks: number[] = [];
    const written = source.slice(from, text.position!.end.offset!);
    for (let i = written.indexOf("\n"); i >= 0; i = written.indexOf("\n", i + 1)) breaks.push(from + i);
    cut = { lines: text.value.split("\n"), breaks, path };
    cuts.set(text, cut);
  }
  let at = 0, high = cut.breaks.length;
  while (at < high) {
    const mid = (at + high) >> 1;
    if (cut.breaks[mid]! < mark.from) at = mid + 1; else high = mid;
  }
  const line = cut.lines[at]?.trimEnd();
  // The same scan finds the run in the text as drawn.
  const open = line === undefined ? undefined : trailingGroups(line, 0, line.length)[0]?.from;
  if (open === undefined) return;
  cut.lines[at] = line!.slice(0, open).trimEnd() || null;
}

/** Put the cut lines back. A paragraph left empty (a marker on its own line)
 *  goes too. */
function applyCut(text: Text, { lines, path }: Cut): void {
  const container = path[0];
  text.value = lines.filter((line) => line !== null).join("\n");
  // Drop what the cut left empty, up to the first container still holding
  // something (never `container` itself, a block that is tagged).
  let empty: Parent | RootContent = text;
  for (let i = path.length - 1; i >= 0; i--) {
    const parent = path[i]!;
    const isEmpty = empty.type === "text" ? (empty as Text).value === "" : (empty as Parent).children.length === 0;
    if (!isEmpty || (empty.type !== "text" && empty.type !== "paragraph")) return;
    parent.children.splice(parent.children.indexOf(empty as never), 1);
    empty = parent;
    if (parent === container) return;
  }
}
