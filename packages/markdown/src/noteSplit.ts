// 「拆成幾則」: a very large note cut into child notes (docs/architecture/proposals/split-large-note-2026-12-05.md).
// Pure over the text, so the app (the hint and the preview) and the server (the one event that writes it) read the
// same parts from the same text.
//
//   noteSplitParts      where the cuts fall: at headings of one level (`#` or `##`), or every N lines;
//   suggestedNoteSplit  the way that cuts most evenly (the preview's first choice);
//   noteSplitText       the parent's new text (a contents list of `[[…]]`, or its first part kept) and each child's;
//   brokenOwnLinks / linksIntoNote  the links a split would leave pointing at nothing — the first version refuses
//                       to split while there are any (the proposal's 「引用有影響就警告不拆」).
//
// Linear on purpose: the notes this is for are far over BLOCK_PARSE_MAX (micromark is superlinear on some long
// paragraphs), so nothing here parses Markdown. Lines are read with the one fence reader (fences.ts): a `#` line in
// fenced code is code, not a heading. Inline code is not told apart from text — a `[[#x]]` inside backticks counts
// as a link here, which can only refuse a split, never let a broken one through.

import { fenceScanner } from "./fences.js";
import { frontmatterLength } from "./frontmatter.js";
import { parseEmbed } from "./embeds.js";
import { linkPathReadings } from "./blockLink.js";
import { scanWikilinks, hasLinkPath } from "./text.js";
import { plainInline } from "./plainText.js";
import { normalizeText } from "./word.js";
import { cutToGraphemes } from "./graphemes.js";

// The two facts the app's boot code needs (when to show the hint, the note's mark that turns it off) live in sharedContract.ts,
// so the boot JS does not carry this file.
export { NOTE_SPLIT_SUGGEST_CHARS, SPLIT_HINT_OFF_ATTR } from "./sharedContract.js";

/** How many lines a part has when a note without headings is cut by lines. */
const NOTE_SPLIT_LINES = 1000;

/** How to cut: at headings of `level` and above (a `#` heading also starts a part when cutting at `##`), or every
 *  `size` lines. */
export type NoteSplitBy = { kind: "heading"; level: 1 | 2 } | { kind: "lines"; size: number };

/** What stays in the note itself: only a contents list of the new child notes, or its first part and the list. */
export type NoteSplitKeep = "toc" | "first";

type NoteSplitPart = {
  /** Offsets into the note (from inclusive): the part's text is `markdown.slice(from, to)`. */
  from: number;
  to: number;
  /** The heading's words, safe inside `[[…]]`; "" for a part with no heading (it gets 「第 N 段」). */
  title: string;
  lines: number;
  /** What `[[#Heading]]` calls each heading inside the part (lowercase words): a local link to one of them still
   *  finds it once the part is a note of its own. */
  headings: string[];
};

/** The most characters of a heading a child's title takes (the same as a block moved into a child note). */
const TITLE_MAX = 50;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;

type Line = { start: number; end: number; level: number; text: string; fenced: boolean };

/** The lines after the frontmatter, each with where it starts and, for a heading outside code, its level and words. */
function readLines(markdown: string): Line[] {
  const out: Line[] = [];
  const fence = fenceScanner();
  let at = frontmatterLength(markdown);
  while (at <= markdown.length) {
    const nl = markdown.indexOf("\n", at);
    const end = nl === -1 ? markdown.length : nl;
    const raw = markdown.slice(at, end).replace(/\r$/, "");
    const fenced = fence(raw) !== "outside";
    const m = fenced ? null : HEADING.exec(raw);
    out.push({ start: at, end, level: m ? m[1]!.length : 0, text: m ? (m[2] ?? "").replace(/[ \t]+#+$/, "") : "", fenced });
    if (nl === -1) break;
    at = nl + 1;
  }
  return out;
}

/** A heading's words as a note title: no Markdown, none of the characters `[[title]]` cannot hold, at most TITLE_MAX. */
function titleOf(heading: string): string {
  const text = normalizeText(plainInline(heading).replace(/[[\]|#^\\=]/g, " ").replace(/\s+/g, " ").trim());
  const cut = cutToGraphemes(text, TITLE_MAX);
  return cut === text ? text : `${cut.trimEnd()}…`;
}

const headingKey = (words: string): string => normalizeText(words).replace(/\s+/g, " ").trim().toLowerCase();

/** The parts of `markdown` cut `by` headings or lines. Blank stretches are no part; the frontmatter is in none (it
 *  stays the note's). One part (or none) means there is nothing to cut that way. */
export function noteSplitParts(markdown: string, by: NoteSplitBy): NoteSplitPart[] {
  const lines = readLines(markdown);
  const starts: number[] = [];
  if (by.kind === "heading") {
    lines.forEach((l, i) => { if (i === 0 || (l.level > 0 && l.level <= by.level)) starts.push(i); });
  } else {
    const size = Math.max(1, Math.floor(by.size));
    for (let i = 0; i < lines.length; ) {
      starts.push(i);
      let next = i + size;
      // A cut inside fenced code would leave half a code block in each note: the part runs on to the fence's end.
      while (next < lines.length && lines[next]!.fenced && lines[next - 1]!.fenced) next++;
      i = next;
    }
  }
  const parts: NoteSplitPart[] = [];
  starts.forEach((first, k) => {
    const last = (starts[k + 1] ?? lines.length) - 1;
    const own = lines.slice(first, last + 1);
    if (own.every((l) => l.start === l.end || markdown.slice(l.start, l.end).trim() === "")) return;
    const lead = lines[first]!;
    parts.push({
      from: lead.start, to: lines[last]!.end, lines: own.length,
      title: by.kind === "heading" && lead.level > 0 ? titleOf(lead.text) : "",
      headings: own.filter((l) => l.level > 0).map((l) => headingKey(l.text)),
    });
  });
  return parts;
}

/** The ways this note can be cut, each with how many parts it makes: heading levels that make two or more, and
 *  always by lines (when the note has more lines than one part). */
export function noteSplitChoices(markdown: string): Array<{ by: NoteSplitBy; parts: number }> {
  const out: Array<{ by: NoteSplitBy; parts: number }> = [];
  for (const level of [1, 2] as const) {
    const n = noteSplitParts(markdown, { kind: "heading", level }).length;
    if (n >= 2) out.push({ by: { kind: "heading", level }, parts: n });
  }
  const byLines = noteSplitParts(markdown, { kind: "lines", size: NOTE_SPLIT_LINES }).length;
  if (byLines >= 2) out.push({ by: { kind: "lines", size: NOTE_SPLIT_LINES }, parts: byLines });
  return out;
}

/** The first choice the preview shows: the heading level whose parts are closest to one size (the smallest spread
 *  of part lengths against their mean; fewer parts on a tie), or by lines when no level cuts the note in two. */
export function suggestedNoteSplit(markdown: string): NoteSplitBy {
  let best: { by: NoteSplitBy; spread: number; parts: number } | null = null;
  for (const level of [1, 2] as const) {
    const parts = noteSplitParts(markdown, { kind: "heading", level });
    if (parts.length < 2) continue;
    const sizes = parts.map((p) => p.to - p.from);
    const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    const spread = Math.sqrt(sizes.reduce((a, s) => a + (s - mean) ** 2, 0) / sizes.length) / (mean || 1);
    if (!best || spread < best.spread - 1e-9 || (Math.abs(spread - best.spread) <= 1e-9 && parts.length < best.parts)) {
      best = { by: { kind: "heading", level }, spread, parts: parts.length };
    }
  }
  return best?.by ?? { kind: "lines", size: NOTE_SPLIT_LINES };
}

/** The parts that become child notes: all of them, or all but the first when the note keeps its first part. */
export function movedParts(parts: readonly NoteSplitPart[], keep: NoteSplitKeep): NoteSplitPart[] {
  return keep === "first" ? parts.slice(1) : [...parts];
}

/** The texts after the split: each moved part as a child (titled `titles[i]`, in order), and the note itself — its
 *  frontmatter, its first part when `keep` is "first", then a list of `[[title]]` links to the children.
 *
 *  noteSplitText("# A\na\n# B\nb", parts, "toc", ["A", "B"]) → { parent: "- [[A]]\n- [[B]]\n", children: [{ title: "A", body: "# A\na" }, …] } */
export function noteSplitText(
  markdown: string, parts: readonly NoteSplitPart[], keep: NoteSplitKeep, titles: readonly string[],
): { parent: string; children: Array<{ title: string; body: string }> } {
  const moved = movedParts(parts, keep);
  if (titles.length !== moved.length) throw new Error("one title per moved part");
  const body = (p: NoteSplitPart) => markdown.slice(p.from, p.to).replace(/^(?:[ \t]*\r?\n)+/, "").replace(/\s+$/, "");
  const children = moved.map((p, i) => ({ title: titles[i]!, body: body(p) }));
  const front = markdown.slice(0, frontmatterLength(markdown));
  const kept = keep === "first" && parts[0] ? `${body(parts[0])}\n\n` : "";
  const toc = children.map((c) => `- [[${c.title}]]`).join("\n");
  return { parent: `${front}${kept}${toc}\n`, children };
}

/** What stands in the way of a split (the server's answer; all zero / empty means none). */
export type SplitBlockers = {
  /** Other notes with a link into a heading, paragraph or part of the note (named when the reader may read them). */
  links: { notes: Array<{ id: string; title: string }>; hidden_count: number };
  /** Links written in the note itself that would point at nothing. */
  own_links: number;
  /** Paragraphs of the note with their own `{tags}`, task or review card (they hang on the note). */
  paragraphs: number;
  /** The note keeps pages, a drawing or slides beside its text. */
  pages: boolean;
};

/** Whether anything stands in the way: the one reading the server refuses by and the preview draws. */
export function splitBlocked(b: SplitBlockers): boolean {
  return b.links.notes.length + b.links.hidden_count + b.own_links + b.paragraphs > 0 || b.pages;
}

type LinkSeen = { target: string; heading: string | null; blockId: string | null };

/** The `[[…]]` / `![[…]]` of `text` outside fenced code, read as target and anchor. */
function linksOf(text: string): LinkSeen[] {
  const fence = fenceScanner();
  const out: LinkSeen[] = [];
  let at = 0;
  while (at <= text.length) {
    const nl = text.indexOf("\n", at);
    const line = text.slice(at, nl === -1 ? text.length : nl);
    if (fence(line) === "outside" && line.includes("[[")) {
      for (const m of scanWikilinks(line)) {
        const ref = parseEmbed(m.body);
        out.push({ target: ref.target, heading: ref.heading, blockId: ref.blockId });
      }
    }
    if (nl === -1) break;
    at = nl + 1;
  }
  return out;
}

/** Whether a link reaches into a place of the note (`isNote` names it), not the note as a whole: a heading or
 *  paragraph anchor after `#`, or a part after `/` (`[[筆記/開頭幾個字]]`). Those are what a split moves away. */
function reachesInto(link: LinkSeen, isNote: (target: string) => boolean): boolean {
  if (link.target === "") return false;
  if (isNote(link.target)) return link.heading !== null || link.blockId !== null;
  return hasLinkPath(link.target) && linkPathReadings(link.target).some((r) => r.note !== "" && isNote(r.note));
}

/** How many links of another note's `text` point into a place of the note `isNote` names (see reachesInto). A
 *  heading that stays in the note (`kept`: the first part's headings when it is kept) is still found there. */
export function linksIntoNote(text: string, isNote: (target: string) => boolean, kept: readonly string[] = []): number {
  const stays = new Set(kept);
  return linksOf(text).filter((l) => reachesInto(l, isNote) && !(l.blockId === null && l.heading !== null && stays.has(headingKey(l.heading)))).length;
}

/** How many links written in the note itself would point at nothing after the split: a local `[[#Heading]]` whose
 *  heading ends up in another note than the link, a local paragraph or part link (`[[#^id]]`, `[[/開頭]]`: a
 *  paragraph's anchor stays with the note, not with its text), or a link that names the note with an anchor. */
export function brokenOwnLinks(markdown: string, parts: readonly NoteSplitPart[], isNote: (target: string) => boolean, keep: NoteSplitKeep): number {
  const moved = new Set(movedParts(parts, keep));
  const keptHeadings = keep === "first" ? parts[0]?.headings ?? [] : [];
  let broken = 0;
  for (const part of parts) {
    const own = new Set(part.headings);
    const elsewhere = (heading: string) => { const key = headingKey(heading); return !own.has(key) && parts.some((p) => p !== part && p.headings.includes(key)); };
    for (const link of linksOf(markdown.slice(part.from, part.to))) {
      if (link.target === "") {
        if (link.blockId !== null) broken++;
        // A heading the note does not have was not found before the split either: not one the split breaks.
        else if (link.heading !== null && elsewhere(link.heading)) broken++;
      } else if (link.target.startsWith("/") && hasLinkPath(link.target)) {
        broken++;
      } else if (reachesInto(link, isNote)) {
        // `[[ThisNote#Heading]]` from a part that stays, to a heading that stays, still finds it.
        const staysHere = !moved.has(part) && link.blockId === null && link.heading !== null && keptHeadings.includes(headingKey(link.heading));
        if (!staysHere) broken++;
      }
    }
  }
  return broken;
}
