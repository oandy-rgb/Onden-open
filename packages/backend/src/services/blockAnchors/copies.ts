// Paragraphs that read alike. Two copies of a paragraph have one quote, so no lookup can tell them apart: only where each stands in the two
// texts of a write can. Pure, like the rest of the mover: every node places the same anchors.

import type { ChangeSet } from "@codemirror/state";
import { MapMode } from "@codemirror/state";
import { diffArrays } from "diff";
import { lineAt, lineTable, type Span } from "./similarity.js";

export type Copies = {
  /** Places in the new text that read the quote and stayed from another copy: never this anchor's. */
  others: Span[];
  /** Where this anchor's own copy stayed untouched; null when it was changed or removed. */
  stays: Span | null;
};

/** Lines added plus removed beyond which the lines between the untouched start and end are not diffed: none of them is known to have stayed. */
const LINE_BUDGET = 2000;

/** Where a quote stands as whole lines of `text` (onlyExactLines' places, all of them), from one index of the lines: every anchor of the note
 *  asks on every save, so the note is not scanned once per anchor. */
function placesIn(text: string): (quote: string) => Span[] {
  const starts = new Map<string, number[]>();
  const ended = `${text}\n`; // so that every line has an end to look for
  for (let at = 0, end; (end = ended.indexOf("\n", at)) >= 0; at = end + 1) {
    // read by hand, and no list call per question below: this runs on every line and every anchor of the note, on each save
    let from = at;
    while (text[from] === " " || text[from] === "\t") from++;
    const words = text.slice(from, end);
    const same = starts.get(words);
    if (same) same.push(from); else starts.set(words, [from]);
  }
  return (quote) => {
    const found = starts.get(quote.split("\n", 1)[0]!);
    if (!found) return [];
    const places: Span[] = [];
    for (const from of found) {
      const to = from + quote.length;
      if (text.startsWith(quote, from) && (to === text.length || text[to] === "\n")) places.push({ from, to });
    }
    return places;
  };
}

/** How many lines from the start the two read alike. */
function sharedStart(a: readonly string[], b: readonly string[]): number {
  // the null past the end reads like no line, so there is always a first difference
  return [...a, null].findIndex((line, i) => line !== b[i]);
}

/** For each line of `before`, the line of `after` it stayed as, or -1. The lines the write left alone at the start and the end stayed
 *  whatever its size (a paste or import of thousands of lines in one place); only what lies between them is diffed, within the budget. */
function keptLines(before: readonly string[], after: readonly string[]): number[] {
  const head = sharedStart(before, after);
  const old = before.slice(head), now = after.slice(head);
  const tail = sharedStart([...old].reverse(), [...now].reverse());
  const kept = before.map((_, i) => (i < head ? i : i >= before.length - tail ? i - before.length + after.length : -1));
  const parts = diffArrays(old.slice(0, old.length - tail), now.slice(0, now.length - tail), { maxEditLength: LINE_BUDGET });
  if (!parts) return kept;
  let a = head, b = head;
  for (const p of parts) {
    const n = p.value.length;
    if (p.added) b += n;
    else if (p.removed) a += n;
    else for (let i = 0; i < n; i++) kept[a++] = b++;
  }
  return kept;
}

/** Where a place of `before` stayed in the new text, or null. */
type Reading = (copy: Span) => Span | null;

/** The reading of a write: the editor's own ChangeSet, else a line diff, which pairs the copies that stayed with the copies left in order.
 *  Where the texts allow more than one pairing (a paragraph moved past a copy, one of two copies removed with what stood between them) the
 *  words of every pairing are the same: the order is taken rather than calling it unclear, which would cost each copy its anchor (and a task
 *  line its task and date). */
function readingOf(before: string, after: string, editorChanges: ChangeSet | null): Reading {
  if (editorChanges) {
    return (copy) => {
      const from = editorChanges.mapPos(copy.from, 1, MapMode.TrackDel), to = editorChanges.mapPos(copy.to, -1, MapMode.TrackDel);
      // an end the editor took (null) slices to nothing, which no copy reads
      return from !== null && after.slice(from, to!) === before.slice(copy.from, copy.to) ? { from, to: to! } : null;
    };
  }
  const old = lineTable(before), now = lineTable(after);
  const kept = keptLines(old.lines, now.lines);
  return (copy) => {
    const first = lineAt(old.starts, copy.from), last = lineAt(old.starts, copy.to - 1);
    const at = kept[first]!;
    if (at < 0) return null;
    for (let i = first + 1; i <= last; i++) if (kept[i] !== at + i - first) return null;
    const from = now.starts[at]! + copy.from - old.starts[first]!;
    return { from, to: from + copy.to - copy.from };
  };
}

/** One write's answer for a quote: `own` is where the anchor stood in `before`, or null when it stood nowhere there. Answers null when
 *  there is no copy to tell it from. */
export function copyTeller(before: string, after: string, editorChanges: ChangeSet | null): (quote: string, own: number | null) => Copies | null {
  let reading: Reading | undefined;
  let inBefore: ReturnType<typeof placesIn> | undefined, inAfter: ReturnType<typeof placesIn> | undefined;
  return (quote, own) => {
    const copies = (inBefore ??= placesIn(before))(quote);
    const mine = copies.find((c) => c.from === own);
    if (own === null ? copies.length === 0 : !mine || copies.length < 2) return null;
    // An anchor that stood nowhere takes a copy only when the write made one: with no more of them than before, a copy that now stands
    // somewhere else was moved there, and was another paragraph all along.
    const now = () => (inAfter ??= placesIn(after))(quote);
    if (own === null && now().length <= copies.length) return { others: now(), stays: null };
    const read = (reading ??= readingOf(before, after, editorChanges));
    const kept = copies.map((c) => read(c));
    // A whole-text write that leaves no fewer copies does not say which went where: those the diff did not keep (a large paste can make
    // the diff take the short copies out and put them back, or lie beyond its budget) are paired in order with the copies left that none
    // of them stayed as.
    const left = now();
    if (!editorChanges && left.length >= copies.length) {
      const free = left.filter((l) => !kept.some((k) => k?.from === l.from));
      for (let i = 0; i < kept.length; i++) kept[i] ??= free.shift() ?? null;
    }
    const others = copies.flatMap((c, i) => (c === mine ? [] : kept[i] ?? []));
    return { others, stays: mine ? kept[copies.indexOf(mine)]! : null };
  };
}
