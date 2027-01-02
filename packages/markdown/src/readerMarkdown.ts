// A note's markdown without what its writer hides from readers: the property
// block at its top (but for the two keys the site itself reads, SITE_KEYS), HTML
// comments and the standalone `key:: value` attribute lines (attributeLines.ts). The one
// rule for every place a note's words leave it: the published site's text (and
// so its pages, feed, description and search index), the HTML export and every
// one-line summary (summary.ts). The stored note is never changed.
//
// What is hidden is decided by the tree the renderer's own parser reads, so
// `<!--` or `key:: v` in code, math or after a backslash is text and stays. A
// comment is one in HTML, in an image's alt text or in a link's title. It runs
// to its `-->`; past the HTML it opens in only when it starts its line, and
// otherwise (or never closed) to that HTML's end.

import { visit } from "unist-util-visit";
import { standaloneAttributeLines } from "./attributeLines.js";
import { BLOCK_ID_PATTERN } from "./blockId.js";
import { firstImage } from "./firstImage.js";
import { entryFor, entryValue, frontmatterLength, readFrontmatter, writeFrontmatter, type FrontmatterValue } from "./frontmatter.js";
import { parseExportTree } from "./gfmTree.js";
import { parseInkRegion } from "./inkRegion.js";
import { scanWikilinks, splitWikilink, wikilinkTarget } from "./text.js";

/** A cut out of a text, `[from, to)`; lists of them are sorted and apart. */
type Span = readonly [from: number, to: number];

type ReaderMarkdown = {
  markdown: string;
  /** Where an offset into the given text is in `markdown` (one inside a cut: where the cut was). */
  offsetOf: (offset: number) => number;
};

/** readerMarkdown, for a caller that holds offsets into the text (a published page's part anchors).
 *  Comments are cut first, from the text as stored (the property block included); the block is then cut down
 *  from what is left, and attribute lines last. offsetOf goes through the same steps in the same order. */
export function readerView(stored: string): ReaderMarkdown {
  const comments = commentSpans(stored);
  const uncommented = leadIfNewFrontmatter(stored, cut(stored, comments));
  const block = publicBlock(uncommented.text);
  const lines = attributeLineSpans(block.markdown);
  const shown = leadIfNewFrontmatter(block.markdown, cut(block.markdown, lines));
  return {
    markdown: shown.text,
    offsetOf: (offset) => shown.lead + offsetAfter(lines, block.offsetOf(uncommented.lead + offsetAfter(comments, offset))),
  };
}

/** The property block is the writer's filing, not the note's words. The site's own two settings stay, in a block
 *  holding nothing else: the summary (summary.ts), and `cover` only when its value holds an image the way the site
 *  finds a page's picture (firstImage); any other cover value is shown nowhere, so it is not sent. */
const SITE_KEYS = new Set(["description", "cover"]);

function siteValue(key: string, value: FrontmatterValue | undefined): FrontmatterValue | undefined {
  if (value === undefined || (Array.isArray(value) && value.length === 0)) return undefined;
  if (key === "cover" && firstImage(Array.isArray(value) ? value.join("\n") : value) === undefined) return undefined;
  return value;
}

/** `markdown` with its property block cut down to SITE_KEYS. A second cut changes nothing. */
function publicBlock(markdown: string): ReaderMarkdown {
  const front = readFrontmatter(markdown);
  if (!front) return { markdown, offsetOf: (offset) => offset };
  const kept = front.entries.flatMap((entry) => {
    const key = entry.key?.toLowerCase();
    const value = key && SITE_KEYS.has(key) ? siteValue(key, entryValue(entry)) : undefined;
    return value === undefined ? [] : [entryFor(entry.key!, value)];
  });
  // With nothing kept, a body that itself opens like a block gets a blank first line: it is words, and stays.
  const head = writeFrontmatter(kept) || (readFrontmatter(front.body) ? "\n" : "");
  const was = markdown.length - front.body.length;
  return { markdown: head + front.body, offsetOf: (offset) => head.length + Math.max(0, offset - was) };
}

/** `cut` with a blank first line (`lead`: 1) when cutting made its start a
 *  frontmatter block the source did not have (`k:: v` above a `---` rule):
 *  readers drop frontmatter, so the words up to the next rule would go too. */
function leadIfNewFrontmatter(source: string, cut: string): { text: string; lead: number } {
  return frontmatterLength(cut) > 0 && frontmatterLength(source) === 0 ? { text: `\n${cut}`, lead: 1 } : { text: cut, lead: 0 };
}

export function readerMarkdown(markdown: string): string {
  return readerView(markdown).markdown;
}

/** `text` without its HTML comments only: for a value or label that is not a
 *  note's body (a table cell, a block's label), where `a:: b` is its own words. */
export function withoutHtmlComments(text: string): string {
  return cut(text, commentSpans(text));
}

/** A link to a note readers cannot open: its target as written, and what they see instead. */
export type InertLink = { target: string; shownAs: string };

/** `markdown` with every link to a note that `opens` refuses as plain words: the link's own label, else `privateText`.
 *  `onInert` hears each. */
export function withInertLinks(markdown: string, opens: (target: string) => boolean, privateText: string, onInert?: (link: InertLink) => void): string {
  if (!markdown.includes("[[")) return markdown;
  let out = "", last = 0;
  for (const m of scanWikilinks(markdown)) {
    // The note part only, as edges resolve it: `#Heading` and `#^block`
    // point inside the note. `[[#Heading]]` stays in this note.
    const target = wikilinkTarget(m.body);
    if (target === "" || opens(target)) continue;
    const alias = splitWikilink(m.body).alias?.trim();
    // A quoted region of a drawing (`|ink=頁@x,y,w,h`) is no label: it never shows.
    const shownAs = alias && !parseInkRegion(alias) ? alias : privateText;
    onInert?.({ target, shownAs });
    // An embed (`![[…]]`) of it reads the same, without its `!`.
    const start = m.start > 0 && markdown[m.start - 1] === "!" ? m.start - 1 : m.start;
    out += markdown.slice(last, start) + shownAs;
    last = m.end;
  }
  return last === 0 ? markdown : out + markdown.slice(last);
}

function commentSpans(source: string): Span[] {
  if (!source.includes("<!--")) return [];
  const front = source.slice(0, frontmatterLength(source));
  const body = source.slice(front.length);
  const spans: Span[] = [];
  let done = 0;
  const openers = lineOpeners(source);
  /** The comments opening in `[from, to)` of `source`. `html`: that range is HTML, so one not closed in it still counts. */
  const take = (from: number, to: number, html: boolean) => {
    for (let at = source.indexOf("<!--", from); at !== -1 && at < to;) {
      const close = source.indexOf("-->", at + 2);
      const inside = close !== -1 && close + 3 <= to;
      if (!inside && !html) return;
      const end = close !== -1 && (inside || openers.has(at)) ? close + 3 : to;
      if (at >= done) spans.push([at, done = end]);
      at = source.indexOf("<!--", end);
    }
  };
  // Frontmatter is not markdown: its comments are the closed ones inside the block.
  take(0, front.length, false);
  try {
    visit(parseExportTree(withoutDeadOpeners(body)), (node) => {
      const at = node.position;
      if (!at) return;
      const to = front.length + at.end.offset!;
      if (node.type === "html") take(front.length + at.start.offset!, to, true);
      else if (node.type === "image" || node.type === "imageReference" || node.type === "definition") take(front.length + at.start.offset!, to, false);
      // A link's words are read as nodes of their own; only what follows them is its address and title.
      else if (node.type === "link") take(front.length + (node.children.at(-1)?.position?.end.offset ?? at.start.offset!), to, false);
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    take(front.length, source.length, true); // nested too deep to read: every comment-like run goes
  }
  return spans.sort((a, b) => a[0] - b[0]);
}

/** Where each `<!--` that starts its line (after quote marks and list bullets) is. */
function lineOpeners(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(/^[ \t]*(?:(?:>|[-+*]|\d{1,9}[.)])[ \t]*)*<!--/gm)) out.add(m.index + m[0].length - 4);
  return out;
}

/** The same length of text, without the `<!--` that can open nothing: inside a
 *  line, with no `-->` before the next blank line. The parser reads on to the
 *  paragraph's end from each one, seconds for a pasted run of them. What stands
 *  in for it must not end in a space: at a line's end the parser moves the rest
 *  of the paragraph's tokens for every such space. */
function withoutDeadOpeners(text: string): string {
  const openers = lineOpeners(text);
  let start = 0;
  return text.split(/(\n[ \t\r]*\n)/).map((paragraph) => {
    const from = start;
    start += paragraph.length;
    const lastClose = paragraph.lastIndexOf("-->");
    return paragraph.replace(/<!--/g, (opener, at: number) => at + 2 <= lastClose || openers.has(from + at) ? opener : "‹!--");
  }).join("");
}

const BLOCK_MARK = new RegExp(String.raw`[ \t]\^${BLOCK_ID_PATTERN}[ \t]*$`);

/** The lines the renderer hides, each with its line ending. One ending in a
 *  block's `^id` leaves the id on the line above, which is the same block. */
function attributeLineSpans(markdown: string): Span[] {
  if (!markdown.includes("::")) return [];
  const hidden = hiddenLines(markdown);
  if (hidden.size === 0) return [];
  const parts = markdown.split(/(\r\n?|\n)/); // [line, ending, line, ending, …, line]
  const spans: Span[] = [];
  let at = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i]!;
    const next = at + line.length + (parts[i + 1]?.length ?? 0);
    if (hidden.has(i / 2 + 1) && next > at) {
      const mark = BLOCK_MARK.exec(line);
      const above = mark && i > 0 && !hidden.has(i / 2) && parts[i - 2]!.trim() !== "";
      spans.push(above ? [at - parts[i - 1]!.length, at + mark.index] : [at, next]);
    }
    at = next;
  }
  return spans;
}

/** The standalone attribute lines (attributeLines.ts) that are a paragraph's or
 *  heading's own text, as remarkInlineAttrs hides them: not one in HTML, math
 *  or the middle of a code span. */
function hiddenLines(markdown: string): Set<number> {
  const lines = standaloneAttributeLines(markdown);
  // Without these marks there is no such thing to be inside, and no need to parse.
  if (lines.size === 0 || !/[`$<]/.test(markdown)) return lines;
  const front = markdown.slice(0, frontmatterLength(markdown));
  const before = front.split(/\r\n?|\n/).length - 1;
  const shown = new Set<number>();
  const text = new Set<number>();
  try {
    visit(parseExportTree(markdown), (node) => {
      if (!node.position) return;
      const from = before + node.position.start.line, to = before + node.position.end.line;
      if (node.type === "paragraph" || node.type === "heading") for (let l = from; l <= to; l++) text.add(l);
      else if (node.type === "inlineCode" || node.type === "inlineMath") for (let l = from + 1; l <= to; l++) shown.add(l);
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return lines;
  }
  return new Set([...lines].filter((l) => text.has(l) && !shown.has(l)));
}

function cut(text: string, spans: readonly Span[]): string {
  if (spans.length === 0) return text;
  let out = "", from = 0;
  for (const [start, end] of spans) {
    out += text.slice(from, start);
    from = end;
  }
  return out + text.slice(from);
}

function offsetAfter(spans: readonly Span[], offset: number): number {
  let removed = 0;
  for (const [start, end] of spans) {
    if (start >= offset) break;
    removed += Math.min(end, offset) - start;
  }
  return offset - removed;
}
