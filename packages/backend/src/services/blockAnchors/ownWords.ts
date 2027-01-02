// Which block of one text is which block of the next, told by the block's own words: what it says without its list marker and box, its `{…}` tags and its `^id`.
// A character diff takes a long tag two paragraphs share for text that stayed, so an anchor follows the tag to the other paragraph; the words do not.
// Pure functions of the texts, like the rest of the mover: every node places the same anchors (mapping.ts moveAnchorFacts).

import { checklistLine, parseLineTime, stripLineMarker } from "@onden/markdown";
import { blockFunctionNamed } from "@onden/markdown/block-functions";
import { lineTrailerTags, withoutLineTrailers } from "@onden/markdown/block-id";
import { writtenTagName } from "../lineWordRules.js";
import { dice, KEEP_MOVED, onlyExactLines, type Span } from "./similarity.js";

const ownLine = (line: string) => stripLineMarker(withoutLineTrailers(line));
const firstLine = (text: string) => text.split("\n", 1)[0]!;
// a function counts the same however it is written (`{任務}`, `{{task}}`): rewriting one is not losing it
const tagsOf = (text: string) => lineTrailerTags(text).map((tag) => blockFunctionNamed(writtenTagName(tag)) ?? writtenTagName(tag).toLowerCase());
/** A checkbox line that ends in tags: the lines a task is made from. */
const isTaggedBox = (line: string) => checklistLine(line) !== null && withoutLineTrailers(line) !== line;

/** Whether a block that reads `text` can be the one that read `quote`: it has every tag the quote has (a tag makes a task, a card…, so with
 *  one gone it may be another kind of thing), and a box where a tagged quote had one. */
function canCarry(quote: string): (text: string) => boolean {
  const tags = tagsOf(quote);
  const box = isTaggedBox(firstLine(quote));
  return (text) => {
    if (box && checklistLine(firstLine(text)) === null) return false;
    const now = new Set(tagsOf(text));
    return tags.every((tag) => now.has(tag));
  };
}

export function ownWords(text: string): string {
  return text.split("\n").map((line) => ownLine(line).replace(/\s+/g, "")).join("");
}

/** The two say the same, say something, and `b` can still be the block `a` was (canCarry: every tag, and the box of a tagged box): a tag added
 *  to a short line leaves little of the quote's text alike, but the words are all there; the same words in a line with a tag gone are another
 *  kind of thing. The one test of "the same block by its words", for the lookup and for following the positions alike. */
export function sameWords(a: string, b: string): boolean {
  const words = ownWords(a);
  return words !== "" && ownWords(b) === words && canCarry(a)(b);
}

/** A checkbox line without the clock time its text starts with; any other text as it is. */
const withoutTime = (text: string): string => {
  const box = checklistLine(firstLine(text));
  return box ? box.prefix + parseLineTime(text.slice(box.prefix.length)).rest : text;
};

/** sameWords() for two texts at ONE place: there a task line that only got, lost or changed its time is the same line, however
 *  short its title (the time is over half of `- [ ] 15:00–16:00 買牛奶`). Not for finding a line elsewhere: two lines may differ
 *  by their time alone. */
export const sameWordsButTime = (a: string, b: string): boolean => sameWords(withoutTime(a), withoutTime(b));

/** Whether `b`, standing where the editor says the task line `a` still starts and ends, is that line with other words: a title
 *  selected and typed over leaves the box and the tags. Only on the editor's word — in a derived change the old line may as well
 *  have been deleted and another written in its place. */
export const retitled = (a: string, b: string): boolean =>
  !a.includes("\n") && !b.includes("\n") && isTaggedBox(a) && isTaggedBox(b) && canCarry(a)(b);

/** A span starts after its line's indent, as an anchor does. */
const spanOfLines = (lines: string, lineStart: number): Span => ({ from: lineStart + lines.length - lines.trimStart().length, to: lineStart + lines.length });

/** Where a block with the quote's own words stands in `text`, if exactly one does. Only the places holding the quote's longest stretch of its first
 *  line are read, not the whole note: a save moves every anchor of the note, and the one being typed in asks this on every save. */
function onlySameWords(quote: string, text: string, wordsOf: (window: string) => string): Span | null {
  const lines = quote.split("\n").length;
  const probe = ownLine(quote.split("\n")[0]!).split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), "");
  if (!probe) return null;
  const words = ownWords(quote);
  let only: Span | null = null;
  for (let at = text.indexOf(probe); at !== -1; ) {
    const start = at === 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1;
    let end = start - 1;
    for (let i = 0; i < lines && end < text.length; i++) {
      const next = text.indexOf("\n", end + 1);
      end = next === -1 ? text.length : next;
    }
    const window = text.slice(start, end);
    if (wordsOf(window) === words) {
      if (only) return null;
      only = spanOfLines(window, start);
    }
    const nextLine = text.indexOf("\n", at);
    at = nextLine === -1 ? -1 : text.indexOf(probe, nextLine + 1);
  }
  return only;
}

/** The task lines of a text by their own words; null where two say the same. */
function taskLines(text: string): Map<string, Span | null> {
  const out = new Map<string, Span | null>();
  let start = 0;
  for (const line of text.split("\n")) {
    if (isTaggedBox(line)) {
      const words = ownWords(line);
      if (words) out.set(words, out.has(words) ? null : spanOfLines(line, start));
    }
    start += line.length + 1;
  }
  return out;
}

/** One write's two texts. */
export function bodyPair(before: string, after: string) {
  let tasks: { old: Map<string, Span | null>; now: Map<string, Span | null> } | null = null;
  // Many anchors read the same windows when many lines share their longest stretch: each is taken apart once.
  const seen = new Map<string, string>();
  const wordsOf = (window: string) => {
    let words = seen.get(window);
    if (words === undefined) seen.set(window, words = ownWords(window));
    return words;
  };

  return {
    /** Where the block that read `quote` stands now, when nothing but the place can be meant: the quoted text once before and once after, else
     *  its own words once before and once after. The one place before must be `stood`, where this block stood: lines are counted whole, so a
     *  line in a quote box (`> `) is not counted, and the same words outside it would be taken for this block's.
     *  `there` is the text the positions of this write led to: words that still match it keep it. */
    sameBlock(quote: string, stood: Span, there: string | null, claimed: readonly Span[] = []): Span | null {
      if (there === quote) return null;
      const here = (span: Span | null) => span !== null && span.from === stood.from;
      // The quote's words can also stand in a line that is something else, and there the task or card would be lost.
      const carries = canCarry(quote);
      const free = (span: Span | null) => (span && carries(after.slice(span.from, span.to))
        && !claimed.some((c) => span.from < c.to && c.from < span.to) ? span : null);
      const exact = free(onlyExactLines(quote, after));
      if (exact && here(onlyExactLines(quote, before))) return exact;
      if (there !== null && sameWords(quote, there)) return null;
      const found = free(onlySameWords(quote, after, wordsOf));
      return found && here(onlySameWords(quote, before, wordsOf)) ? found : null;
    },

    /** A task line that was moved and edited in one write: its words are gone, and exactly one task line that is new in this write holds them with
     *  words added or left out. Only task lines: a task whose line is not found goes to the trash, a paragraph only loses its links' place. */
    editedTaskLine(quote: string, claimed: readonly Span[]): Span | null {
      if (quote.includes("\n") || !isTaggedBox(quote)) return null;
      const words = ownWords(quote);
      tasks ??= { old: taskLines(before), now: taskLines(after) };
      if (!words || tasks.now.has(words)) return null;
      const found: Span[] = [];
      for (const [w, span] of tasks.now) {
        if (!span || tasks.old.has(w) || !(holdsInOrder(w, words) || holdsInOrder(words, w)) || dice(words, w) < KEEP_MOVED) continue;
        if (!claimed.some((c) => span.from < c.to && c.from < span.to)) found.push(span);
      }
      return found.length === 1 ? found[0]! : null;
    },
  };
}

/** Every character of `part` is in `whole`, in this order. */
function holdsInOrder(whole: string, part: string): boolean {
  let at = 0;
  for (const ch of whole) if (part.startsWith(ch, at)) at += ch.length;
  return at === part.length;
}
