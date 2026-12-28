// What a transcluding embed shows (`![[Note#^id]]`, `![[Note#Heading]]`): the
// part of the source note's Markdown it names, as text for the normal
// renderer. Pure over the source text, so the app (lib/embeds.ts) and any
// later server step read the same part. Both are null when the note has no
// such block / heading — or is over BLOCK_PARSE_MAX, where block structure
// is not read (blocks.ts) — and the caller shows "not found".

import { anchoredBlocks, blockSpans, type AnchorAt } from "./blocks.js";

/** An anchor of the note read: its id and its block's start and end (block_anchors from_utf16 / to_utf16). */
type NoteAnchor = AnchorAt & { to: number };
import { headingSections } from "./headingAnchors.js";
import { frontmatterLength, stripFrontmatter } from "./frontmatter.js";
import { normalizeText } from "./word.js";

/** The block anchor `id` names, as Markdown: a paragraph, a list item with its nested items, a quote, a list or
 *  table, or a heading with its section. `anchors`: the note's anchors (a block's identity is not in its text).
 *  Null when no anchor of that id starts at a block of `markdown`. */
export function extractBlock(markdown: string, id: string, anchors: readonly NoteAnchor[]): string | null {
  const anchor = anchoredBlocks(markdown, anchors).find((a) => a.id === id);
  if (!anchor) return null;
  const { start, end } = anchor;
  // A `> ^id` last line left a bare `>` behind in old notes; one an author wrote stays theirs.
  const trimmed = markdown.slice(start, end).replace(/\s+$/, "");
  return trimmed === "" ? null : dedent(trimmed, lineIndent(markdown, start));
}

/** The section a heading names: the heading line through the line before the
 *  next heading of the same or a higher level (or the end). Named by its
 *  text, case-insensitive, or by its id (`goals-1`), as `[[Note#Heading]]`
 *  is; the first match wins. */
export function extractSection(markdown: string, heading: string): string | null {
  const found = findSection(markdown, heading);
  return found ? markdown.slice(found.start, found.end).replace(/\s+$/, "") : null;
}

/** Where that section is in `markdown`, frontmatter included. */
function findSection(markdown: string, heading: string): { start: number; end: number } | null {
  const wanted = normalizeText(heading).replace(/\s+/g, " ").trim();
  if (!wanted) return null;
  const { source, sections } = headingSections(markdown);
  const key = wanted.toLowerCase();
  const found = sections.find((s) => s.text.toLowerCase() === key) ?? sections.find((s) => s.id === wanted);
  const shift = markdown.length - source.length;
  return found ? { start: found.start + shift, end: found.end + shift } : null;
}

/** The whitespace before `at` on its line (what a nested item's lines carry). */
function lineIndent(text: string, at: number): number {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const before = text.slice(lineStart, at);
  return /^[ \t]*$/.test(before) ? before.length : 0;
}

/** Remove up to `n` leading spaces from each continuation line, so a nested
 *  list item or quote renders as a top-level one. */
export function dedent(text: string, n: number): string {
  if (n === 0) return text;
  const strip = new RegExp(`^[ \\t]{0,${n}}`);
  return text.split("\n").map((line, i) => (i === 0 ? line : line.replace(strip, ""))).join("\n");
}

/** The part of a note an embed shows, edited in place. `text` is what the embed
 *  shows (extractBlock / extractSection / the body) and `markdown` the whole note
 *  holding it. The part keeps its own place, so a second edit replaces exactly
 *  what the first one wrote, whatever that did to the words the embed names it
 *  by (its heading, the first words its anchor is checked against). */
export type EmbedEditable = {
  markdown: string;
  text: string;
  /** The same part after the edit; its `markdown` is the whole note to save.
   *  An edit that empties the part writes nothing (a block without text cannot
   *  carry its `^id`). */
  apply(edited: string): EmbedEditable;
  /** This part in another version of the note: where it was, else its one other
   *  occurrence, and either way whole lines at the same quote depth (indentation
   *  aside). Null when its words changed there, or it cannot be told apart: the
   *  note already held the same words twice. */
  foundIn(markdown: string): EmbedEditable | null;
  /** This part as a newer version of the note has it, for a box that shows it: the same words when they are still
   *  there (a section with what was added at its end), else what its heading or anchor names now. Null when it cannot
   *  be followed: what is named now is another part (a twin heading or paragraph), or only the first of several this
   *  one holds. `anchors`: those of `markdown`. */
  followIn(markdown: string, anchors: readonly NoteAnchor[]): EmbedEditable | null;
};

type Target = { blockId?: string | null; heading?: string | null };

/** Edit what `![[Note#^id]]` (`target.blockId`), `![[Note#Heading]]`
 *  (`target.heading`) or `![[Note]]` shows. Null when the note has no such
 *  part.
 *
 *  A block keeps its `^id`: on the first line of a multi-line block (a list
 *  item with children, a heading) or at the end of its first paragraph,
 *  so an edit that splits the block leaves the id on the first piece. An id on
 *  its own line below a list / table / quote stays where it is. */
export function embedEditable(
  markdown: string, target: Target, anchors: readonly NoteAnchor[] = [],
): EmbedEditable | null {
  if (target.blockId) {
    const found = anchoredBlocks(markdown, anchors).find((a) => a.id === target.blockId);
    if (!found || extractBlock(markdown, target.blockId, anchors) === null) return null;
    return part(markdown, found.start, shownEnd(markdown, found.start, found.end), lineIndent(markdown, found.start), target);
  }
  if (target.heading) {
    const found = findSection(markdown, target.heading);
    return found && part(markdown, found.start, shownEnd(markdown, found.start, found.end), 0, target);
  }
  const front = frontmatterLength(markdown);
  const body = stripFrontmatter(markdown);
  const text = body.trim();
  const from = front + (text ? body.indexOf(text) : body.length);
  return part(markdown, from, from + text.length, 0, target);
}

/** Where the shown text of [start, end) stops: a block or section runs on over
 *  the blank lines after it, which are not shown and so are not replaced. */
function shownEnd(markdown: string, start: number, end: number): number {
  return start + markdown.slice(start, end).replace(/\s+$/, "").length;
}

/** Where `raw` stands as whole lines of `text`, indentation and quote marks aside (the same words inside a longer
 *  line are not the part), with how many quotes deep each place is. */
function placesOf(text: string, raw: string): { at: number; depth: number }[] {
  const places: { at: number; depth: number }[] = [];
  for (let at = text.indexOf(raw); at >= 0; at = at < text.length ? text.indexOf(raw, at + 1) : -1) {
    const before = text.slice(text.lastIndexOf("\n", at - 1) + 1, at);
    const end = text.indexOf("\n", at + raw.length);
    if (/^[ \t>]*$/.test(before) && text.slice(at + raw.length, end < 0 ? text.length : end).trim() === "") {
      places.push({ at, depth: before.split(">").length - 1 });
    }
  }
  return places;
}

/** The sections of `markdown`, placed in it (frontmatter included). */
function sectionsOf(markdown: string) {
  const { source, sections } = headingSections(markdown);
  const shift = markdown.length - source.length;
  return sections.map((s) => ({ ...s, start: s.start + shift, end: s.end + shift }));
}

/** The part at [from, to) of `markdown`, its continuation lines `indent` deep, named by `target`. */
function part(markdown: string, from: number, to: number, indent: number, target: Target): EmbedEditable {
  const raw = markdown.slice(from, to);
  /** Where these very words are in `other` (EmbedEditable.foundIn), or null. */
  const placeIn = (other: string): number | null => {
    if (other === markdown) return from;
    // Words the note held twice cannot say which of the two is left.
    const here = placesOf(markdown, raw);
    const own = here.find((p) => p.at === from);
    if (here.length !== 1 || !own) return null;
    const there = placesOf(other, raw).filter((p) => p.depth === own.depth);
    return (there.find((p) => p.at === from) ?? (there.length === 1 ? there[0] : undefined))?.at ?? null;
  };
  const self: EmbedEditable = {
    markdown,
    text: dedent(raw, indent),
    apply(edited) {
      const body = edited.replace(/\s+$/, "");
      if (body === "") return self;
      const written = body.split("\n").map((line, i) => (i > 0 && line !== "" ? " ".repeat(indent) + line : line)).join("\n");
      // The block's anchor starts where the block does, and its first characters are where the edit begins: it stays.
      return part(markdown.slice(0, from) + written + markdown.slice(to), from, from + written.length, indent, target);
    },
    foundIn(other) {
      if (other === markdown) return self;
      const at = placeIn(other);
      return at === null ? null : part(other, at, at + raw.length, indent, target);
    },
    followIn(other, anchors) {
      if (other === markdown) return self;
      if (!target.blockId && !target.heading) return embedEditable(other, target);
      const own = sectionsOf(self.text);
      const first = own[0]?.start === 0 ? own[0] : undefined; // the part starts with a heading
      const at = placeIn(other);
      if (at !== null) {
        const sections = first ? sectionsOf(other).filter((c) => c.start >= at && c.start < at + raw.length) : [];
        if (first && target.heading && sections[0]?.start !== at) return null; // no longer a heading there
        return part(other, at, Math.max(at + raw.length, ...sections.map((c) => shownEnd(other, c.start, c.end))), indent, target);
      }
      // Its words changed. A part holding a second section cannot be named by its first.
      if (first && own.some((s) => s.start > 0 && s.depth <= first.depth)) return null;
      if (target.heading) {
        if (!first) return null;
        const named = (text: string) => sectionsOf(text).filter((s) => s.text.toLowerCase() === first.text.toLowerCase());
        const before = named(markdown), after = named(other);
        const nth = before.findIndex((s) => s.start === from);
        const found = nth >= 0 && after.length === before.length ? after[nth] : undefined;
        return found && found.depth === first.depth ? part(other, found.start, shownEnd(other, found.start, found.end), 0, target) : null;
      }
      const next = embedEditable(other, target, anchors);
      // The same words somewhere they were not found: a twin. Fewer blocks than it holds: only the start of it.
      if (!next || next.text === self.text.replace(/\s+$/, "")) return null;
      return first || blockSpans(next.text).length >= blockSpans(self.text).length ? next : null;
    },
  };
  return self;
}
