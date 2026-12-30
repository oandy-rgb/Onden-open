// The texts a person's choice between versions writes, and what each leaves out (services/noteConflicts.ts). Pure.
// A paragraph is a run of lines between blank lines; a fenced code or formula block stays whole, and each top-level list item counts as its own paragraph
// (a list with one changed item gains that item, not a second list), and so does each heading, though no blank line parts it from the line above
// or below (a merge can leave "- item\n## Heading"); where paragraphs are put together again, what stood tight under a heading stays tight under one.
// The frontmatter block is not a paragraph: it is merged key by key and stays on top.
//
// Contract:
//   paragraphUnion(shown, other)          → `shown` with each paragraph only `other` has placed where it stands in `other`, after what `shown` has there.
//                                           `shown` comes back unchanged when `other` has none of its own. No three-way merge: nothing is taken out.
//   noteWith(base, version, shown)        → `shown` with what `version` changed since `base`: `version`'s text where both changed something, or `version`
//                                           as it is where that would tear a paragraph. A code or formula block is taken whole, and a stretch `shown`
//                                           made fewer paragraphs of is `version`'s when it changed one of them.
//   wordsOfBoth(shown, versions)          → what "keep both" writes: where one side changed something that change, where both did both; one frontmatter
//                                           block, `shown`'s value where both gave a key another. No words are moved from one paragraph into another.
//                                           A paragraph one side left as it was, in place or dragged, is not repeated beside the one the other side joined
//                                           it into; what cannot be told apart stays. The same words written once more, by either side, stay as
//                                           often as that side wrote them (asOftenAsWritten).
//   withoutRepeats(text, versions)        → `text` with no paragraph more often than the one of `versions` holding it most (once where none holds it).
//                                           The first of `versions` says which occurrences stay. EVERY text a choice writes goes through this.
//   leftOut(result, screens)              → the paragraphs and frontmatter entries `result` has fewer of than one of `screens` does, each once per copy
//                                           it is short: what a choice says.
// Example: paragraphUnion("a\n\nb1\n", "a\n\nb2\n") === "a\n\nb1\n\nb2\n"
import { readFrontmatter, writeFrontmatter, type FrontmatterEntry } from "@onden/markdown";
import { lineHunks, splitUnits } from "./eventLog/index.js";
import { inWordsOf, mergeSavedText, withStretchesBack } from "./noteMerge/index.js";
import { joinedAway, LIST_MARK, memo, movedFrom, originalIn, placesOf, type Piece } from "./paragraphOriginals.js";

const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/;

const breaksIn = (text: string) => text.split("\n").length - 1;

/** The merge's units, those no blank line parts put together, except at a top-level list item and on both sides of a heading (a `#` line inside a code
 *  block is not one). */
function piecesOf(markdown: string): Piece[] {
  const { lead, units } = splitUnits(markdown);
  const runs: Array<{ raw: string; spaced: boolean; heading: boolean; under: boolean; from: number }> = [];
  let at = breaksIn(lead), before = lead ? 2 : 0; // the line the next unit begins on, the line breaks before it
  for (const u of units) {
    const last = runs.at(-1), heading = u.kind === "heading";
    if (!last || before > 1 || LIST_ITEM.test(u.text) || heading || last.heading) runs.push({ raw: "", spaced: before > 1, heading, under: before === 1 && !!last?.heading, from: at });
    runs.at(-1)!.raw += u.text + u.gap;
    before = breaksIn(u.gap);
    at += breaksIn(u.text) + before;
  }
  return runs.map(({ raw, from, ...run }) => {
    const text = raw.replace(/(?:\r?\n[ \t]*)+$/, "");
    return { ...run, text, from, to: from + breaksIn(text) + 1 };
  });
}

export const noteWith = (base: string, version: string, shown: string): string =>
  mergeSavedText(base, version, withStretchesBack(base, version, shown), { by: "person" }).merged;

export function paragraphUnion(shown: string, other: string): string {
  const held = new Set(piecesOf(shown).map((p) => p.text));
  return placedFrom(shown, other, ({ text }) => !held.has(text) && !!held.add(text));
}

/** `shown` with the paragraphs `take` picks among those `other` has and `shown` has not at that place, each after what `shown` has there; `at`: the
 *  paragraph's place in `other`. */
function placedFrom(shown: string, other: string, take: (p: Piece, at: number) => boolean): string {
  const a = piecesOf(shown), b = piecesOf(other);
  const texts = (pieces: Piece[]) => pieces.map((p) => p.text);
  const out: Piece[] = [];
  let added = false;
  // the same paragraphs at the start and at the end need no comparing
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && a[head]!.text === b[head]!.text) head++;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail]!.text === b[b.length - 1 - tail]!.text) tail++;
  // between them, the line diff the body merge uses, with a paragraph as its line (memory grows with the number of paragraphs, not its square)
  const theirs = b.slice(head, b.length - tail);
  let done = 0, i = 0, j = 0; // done: paragraphs of `a` written out; `i`, `j`: where the diff stands in the two middles
  for (const hunk of lineHunks(texts(a.slice(head, a.length - tail)), texts(theirs))) {
    j += hunk.start - i;
    i = hunk.end;
    while (done < head + hunk.end) out.push(a[done++]!);
    for (let n = 0; n < hunk.lines.length; n++, j++) if (take(theirs[j]!, head + j)) { out.push(theirs[j]!); added = true; }
  }
  while (done < a.length) out.push(a[done++]!);
  if (!added) return shown;
  // tight where it was: an item under an item of its list, and whatever stood right under a heading, while a heading is still above it
  const tight = (p: Piece, above: Piece) => !p.spaced && ((p.under && above.heading) || (LIST_ITEM.test(p.text) && LIST_ITEM.test(above.text)));
  const joined = out.map((p, n) => (n === 0 ? "" : tight(p, out[n - 1]!) ? "\n" : "\n\n") + p.text).join("");
  return shown.endsWith("\n") || other.endsWith("\n") ? `${joined}\n` : joined;
}

/** A text's frontmatter entries, the block as written (`top`), and the rest. */
function apart(text: string): { entries: FrontmatterEntry[]; top: string; body: string } {
  const front = readFrontmatter(text);
  return front ? { entries: front.entries, top: text.slice(0, text.length - front.body.length), body: front.body } : { entries: [], top: "", body: text };
}

/** `apart` for texts of one note: where one has paragraphs between two dividers at its top, naming nothing, no such block is frontmatter in any of them. */
function apartTogether(texts: readonly string[]): typeof apart {
  const dividers = (text: string) => { const { entries } = apart(text); return entries.some((e) => written(e)?.trim()) && entries.every((e) => e.key === null); };
  return texts.some(dividers) ? (text) => ({ entries: [], top: "", body: text }) : apart;
}

/** An entry by what names it, and as written. */
const byKey = (entries: readonly FrontmatterEntry[]) => new Map(entries.map((e) => [e.key ?? e.lines.join("\n"), e] as const));
const written = (entry: FrontmatterEntry | undefined) => entry?.lines.join("\n");

/** `kept`'s entries with `other`'s: a key only `other` changed since `base` as `other` has it (gone when it took it out), one both changed as `kept` has
 *  it. With no base, every key of either, `kept`'s value where both have one. */
function mergeEntries(kept: FrontmatterEntry[], other: readonly FrontmatterEntry[], base: readonly FrontmatterEntry[] | null): FrontmatterEntry[] {
  const out = byKey(kept), theirs = byKey(other), from = base && byKey(base);
  for (const key of new Set([...out.keys(), ...theirs.keys()])) {
    const mine = out.get(key), their = theirs.get(key), was = from ? written(from.get(key)) : undefined;
    if (written(mine) === written(their) || (from && written(their) === was)) continue;
    if (from ? written(mine) !== was : mine !== undefined) continue;
    if (their) out.set(key, their);
    else out.delete(key);
  }
  return [...out.values()];
}

/** A version beside the shown text: how the note would read with it, the version's own text (undefined: the stored one) and what both come from. */
type Side = { text: string; body?: string; base: string | null };

export function wordsOfBoth(shown: string, versions: readonly Side[]): string {
  const parted = apartTogether([shown, ...versions.flatMap((v) => [v.body ?? v.text, ...(v.base === null ? [] : [v.base])])]), start = parted(shown);
  let { entries, body: kept } = start;
  for (const v of versions) {
    const theirs = parted(v.body ?? v.text), base = v.base === null ? null : parted(v.base);
    if (v.body === undefined || base === null) {
      entries = mergeEntries(entries, theirs.entries, null);
      kept = paragraphUnion(kept, theirs.body);
    } else {
      entries = mergeEntries(entries, theirs.entries, base.entries);
      const beside = (version: string, other: string) => inWordsOf(other, base.body, noteWith(base.body, version, other));
      kept = asOftenAsWritten(paragraphUnion(beside(kept, theirs.body), beside(theirs.body, kept)), base.body, [kept, theirs.body]);
    }
  }
  const same = entries.length === start.entries.length && entries.every((e, i) => e === start.entries[i]);
  return `${same ? start.top : writeFrontmatter(entries)}${kept}`;
}

export function withoutRepeats(text: string, versions: readonly string[]): string {
  const { top, body } = apart(text);
  const most = new Map<string, number>();
  const bodies = versions.map((v) => piecesOf(apart(v).body).map((p) => p.text));
  for (const paragraphs of bodies) {
    const count = new Map<string, number>();
    for (const p of paragraphs) count.set(p, (count.get(p) ?? 0) + 1);
    for (const [p, n] of count) most.set(p, Math.max(n, most.get(p) ?? 0));
  }
  const pieces = piecesOf(body);
  // the paragraphs standing where the first version has them keep their place; the rest are counted after those
  const elsewhere = movedFrom(bodies[0] ?? [], pieces);
  const order = pieces.map((_, i) => i).sort((x, y) => Number(elsewhere.has(x)) - Number(elsewhere.has(y)) || x - y);
  const seen = new Map<string, number>();
  const extra = order.filter((i) => {
    const p = pieces[i]!.text, n = (seen.get(p) ?? 0) + 1;
    seen.set(p, n);
    return n > Math.max(1, most.get(p) ?? 0);
  });
  return extra.length === 0 ? text : `${top}${without(body, pieces, extra)}`;
}

/** The frontmatter entries and paragraphs of a text, each as it reads. */
const partsOf = (text: string) => { const { entries, body } = apart(text); return [...entries.map((e) => e.lines.join("\n")), ...piecesOf(body).map((p) => p.text)]; };

/** How often each part stands in a text. */
const counted = (parts: readonly string[]) => parts.reduce((all, part) => all.set(part, (all.get(part) ?? 0) + 1), new Map<string, number>());

/**
 * The one answer to "how often does keeping both hold a paragraph". The same words may stand several times: what each side has beyond the originals it
 * still has (originalIn) it wrote, and all of the side that wrote more is kept, beside the originals neither side used up.
 *   removed: the originals of the paragraphs one side joined into another, where the joined one is in `union`; never under that count
 *   added:   a side's copies that the steps before left out, up to the originals that stay plus what it has over `base` (a paragraph that stands no
 *            more often than in `base` may be an original that could not be told, and is not brought back), each where that side has it
 */
function asOftenAsWritten(union: string, base: string, sides: readonly [string, string]): string {
  const from = piecesOf(base), pieces = piecesOf(union), inBase = placesOf(from), there = placesOf(pieces);
  const read = sides.map((side) => {
    const its = piecesOf(side), places = placesOf(its);
    let original: ((i: number) => number | undefined) | undefined;
    /** Where this side has `p` as `base` had it. */
    const asWas = memo((p: string) => new Set((inBase.get(p) ?? []).map((i) => (original ??= originalIn(from, its))(i)).filter((at) => at !== undefined)));
    return { side, its, places, asWas, count: (p: string) => places.get(p)?.length ?? 0 };
  });
  const stood = (p: string) => Math.min(...read.map((r) => r.asWas(p).size));
  /** The originals an added copy stands beside: all of them where neither side has the words less often than `base` or wrote them into another
   *  paragraph, told apart or not. */
  const stays = (p: string) => {
    const before = inBase.get(p)?.length ?? 0, words = p.replace(LIST_MARK, "");
    if (before === 0) return 0;
    const untouched = read.every((r) => r.count(p) >= before && !r.its.some((q) => !inBase.has(q.text) && q.text.includes(words)));
    return untouched ? before : stood(p);
  };
  const gone = new Map<string, number>(); // how many of each go
  const joins: Array<{ into: string; paragraphs: string[] }> = [];
  for (const [{ its }, across] of [[read[0]!, read[1]!], [read[1]!, read[0]!]]) {
    const own = joinedAway(from, its).filter((j) => there.has(j.into));
    // the same join comes back once for each copy of what it went into (counted below); the order after the loop asks only which joins there are
    for (const j of new Set(own)) joins.push(j);
    const joined = counted(own.flatMap((j) => j.paragraphs));
    for (const [p, n] of joined) {
      const keep = stood(p) + Math.max(...read.map((r) => r.count(p) - r.asWas(p).size));
      gone.set(p, Math.max(gone.get(p) ?? 0, Math.min(n, across.asWas(p).size, (there.get(p)?.length ?? 0) - keep)));
    }
  }
  // those standing beside what they were joined into go first (they are the ones joined away), then those in their place, before any elsewhere
  const moved = movedFrom(from.map((p) => p.text), pieces);
  const paragraphsJoined = new Set(joins.flatMap((j) => j.paragraphs));
  const byJoined = (at: number) => joins.some(({ into, paragraphs }) => [-1, 1].some((step) => {
    for (let k = at + step; k >= 0 && k < pieces.length; k += step) {
      if (pieces[k]!.text === into) return true;
      if (!paragraphs.includes(pieces[k]!.text)) return false;
    }
    return false;
  }));
  const rank = memo((at: number) => (paragraphsJoined.has(pieces[at]!.text) && byJoined(at) ? 0 : moved.has(at) ? 2 : 1));
  const order = pieces.map((_, i) => i).sort((x, y) => rank(x) - rank(y) || x - y);
  const left = new Map(gone);
  let out = without(union, pieces, order.filter((i) => {
    const n = left.get(pieces[i]!.text) ?? 0;
    if (n > 0) left.set(pieces[i]!.text, n - 1);
    return n > 0;
  }));

  for (const writer of read) {
    const has = counted(piecesOf(out).map((p) => p.text)), missing = new Map<string, number>();
    for (const p of writer.places.keys()) {
      const before = inBase.get(p)?.length ?? 0, over = writer.count(p) - before, now = has.get(p) ?? 0;
      // words `base` had not, and the union has none of: they went into other words, and are not put beside them
      if (over <= 0 || (before === 0 && now === 0) || now >= stays(p) + over) continue;
      missing.set(p, stays(p) + over - now);
    }
    if (missing.size === 0) continue;
    const wanted = (p: Piece) => {
      const n = missing.get(p.text) ?? 0;
      if (n > 0) missing.set(p.text, n - 1);
      return n > 0;
    };
    // first from where this side wrote them, then, for any still short, from wherever else it has them
    out = placedFrom(out, writer.side, (p, at) => !writer.asWas(p.text).has(at) && wanted(p));
    if ([...missing.values()].some((n) => n > 0)) out = placedFrom(out, writer.side, wanted);
  }
  return out;
}

/** `body` without the paragraphs of it at `out`. */
function without(body: string, pieces: readonly Piece[], out: readonly number[]): string {
  if (out.length === 0) return body;
  const lines = body.split("\n");
  const gone = new Set<number>(), parted = new Set<number>(); // `parted`: lines of `gone` that stay as blank ones
  for (const i of out) {
    const { from, to, spaced, heading } = pieces[i]!;
    for (let n = from; n < to; n++) gone.add(n);
    // a heading tight on both sides leaves a blank line, or the words under it would go on the paragraph above
    if (heading && !spaced && pieces[i + 1]?.under) parted.add(from);
    // with the blank lines after it, when it had its own before it (or starts the text): an item set tight under the one above leaves those lines, or
    // what followed it would join the list
    if (spaced || i === 0) for (let n = to; n < lines.length && lines[n]!.trim() === ""; n++) gone.add(n);
  }
  const rest = lines.flatMap((line, n) => (parted.has(n) ? [""] : gone.has(n) ? [] : [line])).join("\n").replace(/\n+$/, "");
  return `${rest}${body.endsWith("\n") ? "\n" : ""}`;
}

export function leftOut(result: string, screens: readonly string[]): string[] {
  const most = new Map<string, number>();
  for (const screen of screens) for (const [part, n] of counted(partsOf(screen))) most.set(part, Math.max(n, most.get(part) ?? 0));
  const there = counted(partsOf(result));
  return [...most].flatMap(([part, n]) => Array<string>(Math.max(0, n - (there.get(part) ?? 0))).fill(part));
}
