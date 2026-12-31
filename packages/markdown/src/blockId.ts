// The `^id` grammar (Obsidian's block id), in one place: which characters an
// id has, how long it may be, and how a line ends with one. A note's text no
// longer carries `^id` marks (a block's identity is its anchor, block_anchors,
// whose id follows this grammar); what still reads the marks — the old
// `[[Note#^id]]` links (index.ts), the code that moves old marks out of the
// text (legacyBlockIds.ts, blocks.ts readLegacyIds) and the summaries that cut
// them from old text — uses these, so they cannot disagree on what an id is.

import { blockFunctionNamed, type BlockFunction } from "./blockFunctions.js";
import { isTagList } from "./text.js";

/** The characters of an id, as a RegExp character-class body. */
export const BLOCK_ID_CHARS = "a-zA-Z0-9-";
export const BLOCK_ID_MAX = 64;
/** An id (without its caret) as a RegExp source, for building patterns such
 *  as `#\^(id)$`. Bounded, so a pattern built on it stays linear. */
export const BLOCK_ID_PATTERN = `[${BLOCK_ID_CHARS}]{1,${BLOCK_ID_MAX}}`;
/** A whole string that is an id. */
export const BLOCK_ID = new RegExp(`^${BLOCK_ID_PATTERN}$`);

/** A fresh id for a block that has none: 12 hex characters (48 random bits), random (the app and
 *  the server both write ids this way, so neither invents its own length). Ids made before 2026-11-17
 *  have 6 (24 bits) and keep them: an id is never rewritten. 48 bits because two nodes now mint ids
 *  offline and an anchor id is a row key across nodes (anchors proposal 2026-11-16 step 3): with 24
 *  bits two nodes that each mint a thousand would share one about 6% of the time, with 48 about 1 in
 *  280 million. Two that still share one: spine/stampedMerge/README.md. */
export function newBlockId(): string {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(6)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const ID_CHAR = new RegExp(`[${BLOCK_ID_CHARS}]`);
const isSpace = (c: string | undefined) => c !== undefined && /\s/.test(c);

/** The `^id` ending `text` between `from` and `to` (trailing whitespace
 *  ignored): the caret either at `from` (an id alone on its line) or after
 *  whitespace. `start` is the caret's offset, `end` the id's end. A scan back
 *  from `to` of at most 65 characters, so a caller may run it once per line. */
export function trailingBlockId(text: string, from = 0, to = text.length): { id: string; start: number; end: number } | null {
  let end = to;
  while (end > from && isSpace(text[end - 1])) end--;
  let i = end;
  while (i > from && end - i <= BLOCK_ID_MAX && ID_CHAR.test(text[i - 1]!)) i--;
  if (end - i < 1 || end - i > BLOCK_ID_MAX || i - 1 < from || text[i - 1] !== "^") return null;
  const caret = i - 1;
  if (caret > from && !isSpace(text[caret - 1])) return null;
  return { id: text.slice(i, end), start: caret, end };
}

// What the app writes after the words of a block, at a line's end: the `{tag}`
// slot (`{考點, 複習}`; blocks.ts owns the full grammar), the `{{function}}`s
// (blockFunctions.ts) and the `^id`.

/** One group of the run that ends a line: a `{{function}}`, or (`fn` null) the one `{…}` tag slot. */
type TrailingGroup = { from: number; to: number; fn: BlockFunction | null };

const isOpen = (c: string | undefined) => c === "{" || c === "｛";
const isClose = (c: string | undefined) => c === "}" || c === "｝";
const isBrace = (c: string | undefined) => isOpen(c) || isClose(c);

/** The `{{name}}` closing exactly at `end` (full-width braces count too), when the name is a function. */
function functionGroup(text: string, lineStart: number, end: number): TrailingGroup | null {
  if (!isClose(text[end - 1]) || !isClose(text[end - 2])) return null;
  let i = end - 3;
  while (i >= lineStart && !isBrace(text[i]) && text[i] !== "\n") i--;
  if (i - 1 < lineStart || !isOpen(text[i]) || !isOpen(text[i - 1]) || (i - 2 >= lineStart && isOpen(text[i - 2]))) return null;
  const fn = blockFunctionNamed(text.slice(i + 1, end - 2));
  return fn && { from: i - 1, to: end, fn };
}

/** The `{…}` closing exactly at `end` with no brace or newline inside, when it holds tag entries. */
function tagGroup(text: string, lineStart: number, end: number): TrailingGroup | null {
  if (text[end - 1] !== "}") return null;
  for (let i = end - 2; i >= lineStart; i--) {
    const c = text[i];
    // `{{task}` is a function half typed, not the tag `{task}` after a stray brace.
    if (c === "{") return isTagList(text.slice(i + 1, end - 1)) && !(isOpen(text[i - 1]) && i > lineStart && blockFunctionNamed(text.slice(i + 1, end - 1)))
      ? { from: i, to: end, fn: null } : null;
    if (c === "}" || c === "\n") return null;
  }
  return null;
}

/** The `{{function}}`s and the `{…}` that end the line `[lineStart, end)`, in the order written: at most one `{…}`, any
 *  number of functions, blanks between them allowed. Read from the end, so whatever is none of these (an unknown
 *  `{{abc}}`, program text in braces) ends the run and stays text, with all that precedes it. Linear. */
export function trailingGroups(text: string, lineStart: number, end: number): TrailingGroup[] {
  const groups: TrailingGroup[] = [];
  let at = end;
  let tagged = false;
  for (;;) {
    const group: TrailingGroup | null = functionGroup(text, lineStart, at) ?? (tagged ? null : tagGroup(text, lineStart, at));
    if (!group) return groups.reverse();
    tagged ||= group.fn === null;
    groups.push(group);
    at = group.from;
    while (at > lineStart && (text[at - 1] === " " || text[at - 1] === "\t")) at--;
  }
}

const TAG_SLOT_MAX = 200;

const isBlank = (c: string | undefined) => c === " " || c === "\t";

/** One line without what ends it: the run (trailingGroups) and an `^id` after it, or an `^id` alone, each with the
 *  blanks before. With `glued` false a run or id written against a word stays (program text, not a mark). */
function cutLine(line: string, glued: boolean): { kept: string; groups: TrailingGroup[] } {
  let end = line.length;
  while (end > 0 && isBlank(line[end - 1])) end--;
  const id = trailingBlockId(line, 0, end);
  let at = end;
  if (id && isBlank(line[id.start - 1] ?? " ")) {
    at = id.start;
    while (at > 0 && isBlank(line[at - 1])) at--;
  }
  const all = trailingGroups(line, 0, at);
  // `{}` and a `{…}` longer than a tag list ever is (TAG_SLOT_MAX) are words shown as written, and so is what precedes them.
  let kept = all.length;
  while (kept > 0 && (all[kept - 1]!.fn || (all[kept - 1]!.to - all[kept - 1]!.from > 2 && all[kept - 1]!.to - all[kept - 1]!.from <= TAG_SLOT_MAX + 2))) kept--;
  const groups = all.slice(kept);
  let from = groups.length ? groups[0]!.from : at;
  if (groups.length === 0 && at === end) return { kept: line, groups };
  if (!glued && groups.length && from > 0 && !isBlank(line[from - 1])) return { kept: line, groups: [] };
  while (from > 0 && isBlank(line[from - 1])) from--;
  return { kept: line.slice(0, from), groups };
}

/** `text` without the `{tag}`, `{{function}}` and `^id` that end any of its lines
 *  (`買牛奶 {{task}} ^ffb6f7` → `買牛奶`). For text shown as prose (summaries,
 *  snippets, backlink previews), never for editing. One pass, linear. */
export function withoutLineTrailers(text: string): string {
  // A `{…}` that does not hold tags (program text) is words of the line: it stays.
  return text.split("\n").map((line) => {
    // a CRLF line: its marks end before the `\r`, which stays
    const cr = line.endsWith("\r") ? "\r" : "";
    return cutLine(cr ? line.slice(0, -1) : line, false).kept + cr;
  }).join("\n");
}

/** withoutLineTrailers of one line that may write its marks against the last word (`考點{a}`): for a title or a label. */
export function withoutTrailingRun(line: string): string {
  return cutLine(line, true).kept;
}

/** The tags named between the braces of a `{…}` that isTagList accepts. */
export function splitTags(inner: string): string[] {
  // `key: value` entries are block attributes (later); tags are the rest.
  return [...new Set(inner.split(",").map((t) => t.trim()).filter((t) => t && !t.includes(":")))];
}

/** The tags and functions (by their English name) written at the end of any line of `text`: a cheap string read, like
 *  withoutLineTrailers, not a parse. */
export function lineTrailerTags(text: string): string[] {
  return text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line)).flatMap((line) => cutLine(line, false).groups
    .flatMap((g) => (g.fn ? [g.fn] : splitTags(line.slice(g.from + 1, g.to - 1)))));
}
