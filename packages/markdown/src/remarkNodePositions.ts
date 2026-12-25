// Every node of the drawn tree has a position. GFM's autolinker rewrites a text after parsing wherever the tokenizer
// had not taken a bare URL or address itself (`官網：www.a.com`, or one inside an unclosed `[`): the pieces it makes
// carry none, and the readers after it (tag marks, heading ids) go by positions. A reader that only skipped such a
// node would miss the `{tag}` in it and draw it on a published page. This runs first in the pipeline and puts them back.
//
// HOW A POSITION IS WORKED OUT. A piece's text is the source read token by token: a character reference (`&gt;`) or
// a backslash escape is one token and writes what it decodes to, any other character writes itself (NUL: U+FFFD). Each character of
// the piece is taken from the first token at or after the previous one that writes it, between the neighbours that do
// have positions; tokens that write something else (line prefixes, markers) are passed over, and only a line break
// leads to another line. So a `&gt;` is never looked for as a `>` further on. A line break written as `&#10;` starts
// no source line, so the piece is cut after it: readers count a text's lines by its breaks.
// One walk of the tree; the source is read forwards only.
import type { Plugin } from "unified";
import type { Root, RootContent, Parent, Literal, Text } from "mdast";
import { decodeString } from "micromark-util-decode-string";

type Point = { line: number; column: number; offset: number };

// The two forms decodeString reads (CommonMark escapes and character references); it leaves an unknown name as written.
const WRITTEN = /\\[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]|&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[\da-zA-Z]{1,31});/y;

export const remarkNodePositions: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file.value ?? "");
  let lineStarts: number[] | null = null;
  const point = (offset: number): Point => {
    lineStarts ??= [0, ...Array.from(source.matchAll(/\r\n?|\n/g), (m) => m.index + m[0].length)];
    let low = 0, high = lineStarts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (lineStarts[mid]! <= offset) low = mid;
      else high = mid - 1;
    }
    return { line: low + 1, column: offset - lineStarts[low]! + 1, offset };
  };
  // Gives `node` and everything under it positions inside [from, to). Returns what stands for it (more than one
  // node where a text is cut) and where that ends.
  const place = (node: RootContent, from: number, to: number): { nodes: RootContent[]; end: number } => {
    let start = -1, cursor = from;
    const cuts: Array<{ value: number; source: number }> = [];
    if ("children" in node) {
      const children: RootContent[] = [];
      for (const child of (node as Parent).children as RootContent[]) {
        const placed = place(child, cursor, to);
        cursor = placed.end;
        for (const piece of placed.nodes) children.push(piece);
        start = start < 0 ? children[0]!.position!.start.offset! : start;
      }
      (node as Parent).children = children;
    } else {
      const value = (node as Literal).value ?? "";
      for (let i = 0, at = from; i < value.length && at < to;) {
        WRITTEN.lastIndex = at;
        let token = WRITTEN.exec(source)?.[0] ?? source[at]!;
        let writes = token.length > 1 ? decodeString(token) : token === "\0" ? "\uFFFD" : token;
        // An unknown name stays as written, and the autolinker may cut inside it.
        if (token.length > 1 && writes === token) writes = token = source[at]!;
        if (value.startsWith(writes, i)) {
          start = start < 0 ? at : start;
          i += writes.length;
          cursor = at + token.length;
          if (token.length > 1 && (writes === "\n" || writes === "\r")) cuts.push({ value: i, source: cursor });
        } else if ((token === "\n" || token === "\r") && value[i] !== "\n" && value[i] !== "\r") break;
        at += token.length;
      }
    }
    const first = start < 0 ? from : start;
    if (node.type !== "text" || cuts.length === 0) {
      node.position = { start: point(first), end: point(cursor) };
      return { nodes: [node], end: cursor };
    }
    const nodes: Text[] = [];
    let taken = 0, begin = first;
    for (const cut of [...cuts, { value: node.value.length, source: cursor }]) {
      if (cut.value === taken) continue;
      nodes.push({ type: "text", value: node.value.slice(taken, cut.value), position: { start: point(begin), end: point(cut.source) } });
      taken = cut.value;
      begin = cut.source;
    }
    return { nodes, end: cursor };
  };

  // An explicit stack: deeply nested quotes must not overflow. A parent on it always has its position.
  const stack: Parent[] = [tree];
  while (stack.length) {
    const parent = stack.pop()!;
    const kids = parent.children as RootContent[];
    for (let i = 0; i < kids.length;) {
      const child = kids[i]!;
      if (child.position) {
        if ("children" in child) stack.push(child as Parent);
        i++;
        continue;
      }
      let next = i + 1;
      while (next < kids.length && !kids[next]!.position) next++;
      let cursor = kids[i - 1]?.position!.end.offset ?? parent.position?.start.offset ?? 0;
      const to = kids[next]?.position!.start.offset ?? parent.position?.end.offset ?? source.length;
      const pieces: RootContent[] = [];
      for (let j = i; j < next; j++) {
        const placed = place(kids[j]!, cursor, to);
        cursor = placed.end;
        for (const piece of placed.nodes) pieces.push(piece);
      }
      kids.splice(i, next - i, ...pieces);
      i += pieces.length;
    }
  }
};
