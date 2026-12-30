// The pieces a screen cuts out of a note's text and draws on their own (slides cut theirs in slidePages.ts). What a note
// loads from outside is read from the text as written (outsideContent.ts), so it does not depend on these cuts.
// Its own entry (@onden/markdown/note-cuts).

import type { Nodes } from "mdast";
import { fenceScanner } from "./fences.js";
import { parseGfmTree } from "./gfmTree.js";
import { parserFor } from "./parsers.js";
import { bodyAfterTitle } from "./summary.js";

/** Where `body` holds a block a blank line does not end: code, `$$` math, raw HTML. */
function unbrokenSpans(body: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const walk = (node: Nodes): void => {
    if (node.type === "code" || node.type === "math" || node.type === "html") spans.push([node.position!.start.offset!, node.position!.end.offset!]);
    if ("children" in node) node.children.forEach(walk);
  };
  walk(parserFor("anchors").parse(body));
  return spans;
}

/** `body` cut at its blank lines, a code, math or HTML block kept whole. */
function blankSeparated(body: string): string[] {
  const spans = unbrokenSpans(body);
  const pieces: string[] = [];
  let from = 0;
  for (const gap of body.matchAll(/\n[ \t]*\n/g)) {
    if (spans.some(([start, end]) => start < gap.index && gap.index + gap[0].length < end)) continue;
    pieces.push(body.slice(from, gap.index));
    from = gap.index + gap[0].length;
  }
  return [...pieces, body.slice(from)];
}

/** The first paragraph of a note's body (under its title): the first block that is prose. */
export function firstParagraph(note: { markdown: string; title: string }): string {
  return firstProse(bodyAfterTitle(note.markdown, note.title));
}

function firstProse(body: string): string {
  const first = blankSeparated(body).find((piece) => piece.trim() !== "" && !/^(#{1,6}\s|!\[|---|\|)/.test(piece.trim())) ?? "";
  // An indented code block stays one: trimmed, its words would be drawn as Markdown.
  const shown = /^\s*?\n?( {4}|\t)/.test(first) ? first.replace(/^([ \t]*\n)+/, "").trimEnd() : first.trim();
  // The paragraph is shown without the footnote definitions, so a reference to one would print as `[^a]`.
  return withoutFootnoteMarks(shown);
}

/** A paragraph up to the end of its first sentence. */
export function firstSentence(paragraph: string): string {
  const match = /^[\s\S]*?(?:[。！？]|[.!?](?=\s|$))/.exec(paragraph.trim());
  return (match ? match[0] : paragraph).trim();
}

/** How many of a note's first lines an embed of the whole note shows before it is opened. */
const NOTE_EXCERPT_LINES = 20;

/** The first lines of a note's body as an embed shows them, and whether more follows. */
export function excerptHead(body: string): { text: string; more: boolean } {
  const lines = body.split("\n");
  if (lines.length <= NOTE_EXCERPT_LINES) return { text: body, more: false };
  const head = lines.filter((_line, at) => at < NOTE_EXCERPT_LINES);
  // A cut inside a code fence would swallow the rest of the page: close it.
  const states = head.map(fenceScanner());
  const open = states[states.length - 1] === "open" || states[states.length - 1] === "inside";
  return { text: head.join("\n") + (open ? "\n```" : ""), more: true };
}

/** `body` without the paragraph that is only its cover picture (a published article draws the cover above it). */
export function withoutCover(body: string, image: string | undefined): string {
  if (!image) return body;
  for (const block of parseGfmTree(body).children) {
    if (block.type !== "paragraph" || block.children.length !== 1 || !block.position) continue;
    const picture = block.children[0];
    if (picture?.type !== "image" || picture.url !== image) continue;
    const { start, end } = block.position;
    if (start.offset === undefined || end.offset === undefined) continue;
    return (body.slice(0, start.offset) + body.slice(end.offset)).replace(/^\s*\n/, "");
  }
  return body;
}

const FOOTNOTE_NAME_END = /[\]\s]/g;
/** `text` without its footnote marks (`[^name]`, not the `[^name]:` a footnote's words start with). A name runs to the
 *  first `]`, whatever else is in it, so every start before that ends there too: each part is read once. Also what a
 *  direct write is compared with (outsideContent.ts): the words beside a mark meet when it goes. */
export function withoutFootnoteMarks(text: string): string {
  let kept = "";
  let from = 0;
  for (let at = text.indexOf("[^"); at >= 0;) {
    FOOTNOTE_NAME_END.lastIndex = at + 2;
    const end = FOOTNOTE_NAME_END.exec(text)?.index ?? text.length;
    if (text[end] === "]" && text[end + 1] !== ":" && end > at + 2) {
      kept += text.slice(from, at);
      from = end + 1;
    }
    at = text.indexOf("[^", Math.max(end, at + 2));
  }
  return kept + text.slice(from);
}
