// What the texts alone say is wrong with a paragraph merge's answer. It reads nothing of how compose.ts paired paragraphs, so a pairing that is
// wrong cannot also pass here.
import { bigrams, stripLineMarker } from "@onden/markdown";
import type { Unit } from "../eventLog/index.js";
import { editedFrom, framesAmong, sameFrame } from "./same.js";

export const tally = <T>(xs: Iterable<T>): Map<T, number> => {
  const counts = new Map<T, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  return counts;
};
export const keyCounts = (units: readonly Unit[]) => tally(units.map((u) => u.key));

/**
 * The fewest times an answer may show one thing (a paragraph, a word) that stands `was` times in the base and `held[k]` times in version k: what the
 * base has, less what every version took out (two may each have taken another of its copies), and what all of them added. Counts alone cannot tell
 * whether two versions took the same copy, so where they did this is lower than the truth by that much.
 * `placesTell`: false once a version has moved something. Where a copy stands then says nothing of which one was taken, so what every version holds
 * is shown.
 */
export function fewestShown(was: number, held: readonly number[], placesTell = true): number {
  if (!placesTell) return Math.min(...held);
  const left = held.reduce((n, m) => n - Math.max(0, was - m), was);
  return Math.max(0, left) + Math.max(0, Math.min(...held) - was);
}

// a list mark and a checkbox are not text: ticking a box writes no `x`
const counted = (units: readonly Unit[], what: RegExp) => tally(units.flatMap((u) => stripLineMarker(u.key).match(what) ?? []));

/** Letters, digits and symbols (\p{Co}: an icon font's letters), one by one: finer than words, since a cut may go through one. */
export const marks = (units: readonly Unit[]) => counted(units, /[\p{L}\p{N}\p{S}\p{Co}]/gu);
/**
 * What a cut and paste from `base` can be followed by: a Latin word or a number, two neighbouring characters of a script written without spaces, a
 * symbol, and a single character that stands only once in `base` (or alone as a word). A list mark and a checkbox are not text. A character the note
 * uses again and again (`的`), in the middle of a longer word, says nothing: it is typed everywhere.
 */
export function travellersOf(base: readonly Unit[]): (units: readonly Unit[]) => Map<string, number> {
  let often: Map<string, number> | undefined;
  return (units) => tally(units.flatMap((u) =>
    (stripLineMarker(u.key).match(/[\p{Script=Latin}\p{M}\p{N}]+|(?:(?![\p{Script=Latin}\p{N}])[\p{L}\p{Co}])+|\p{S}/gu) ?? []).flatMap((run) => {
      const chars = /^[\p{Script=Latin}\p{N}]/u.test(run) ? [run] : [...run];
      if (chars.length < 2) return chars;
      const counts = (often ??= marks(base));
      return [...chars.slice(1).map((c, k) => chars[k]! + c), ...chars.filter((c) => counts.get(c) === 1)];
    })));
}

/** Runs of letters and digits, and each symbol: a word put twice is seen here when the deletion of another word hides its letters in marks. */
export const words = (units: readonly Unit[]) => counted(units, /[\p{L}\p{N}\p{Co}]+|\p{S}/gu);

/** The paragraphs of `text` that `base` does not have, and those of `base` it does not, copy for copy. */
function apartFrom(base: readonly Unit[], text: readonly Unit[]): { only: Unit[]; missing: Unit[] } {
  const spare = keyCounts(base);
  const only = text.filter((u) => {
    const left = spare.get(u.key);
    if (left) spare.set(u.key, left - 1);
    return !left;
  });
  const missing = base.filter((u) => {
    const left = spare.get(u.key);
    if (left) spare.set(u.key, left - 1);
    return !!left;
  });
  return { only, missing };
}

/**
 * Whether `merged` (what is shown) over `base` and the differing versions `sides` is wrong whatever was meant. `offered`: what the conflicts hold
 * beside what is shown, null for an answer that would be said merged (a conflict may offer nothing: the other side removed the paragraph).
 *  - a paragraph is shown less often than fewestShown (one the sides took different copies of may be gone);
 *  - a paragraph a side added (holds more often than the base) is neither shown nor offered;
 *  - a mark or a word stands more often than the base's copies plus what the sides each gained: something was put twice (moved by two, say).
 *    Asked only of an answer said merged: what a conflict shows may rightly keep what another side took out.
 */
export function breaksTheTexts(base: readonly Unit[], sides: ReadonlyArray<readonly Unit[]>, merged: readonly Unit[], offered: readonly Unit[] | null): boolean {
  const [was, shown, beside] = [keyCounts(base), keyCounts(merged), keyCounts(offered ?? [])];
  const held = sides.map(keyCounts);
  for (const side of held) {
    for (const [key, n] of side) {
      if ((shown.get(key) ?? 0) + (beside.get(key) ?? 0) < n - (was.get(key) ?? 0)) return true;
      if ((shown.get(key) ?? 0) < fewestShown(was.get(key) ?? 0, held.map((o) => o.get(key) ?? 0))) return true;
    }
  }
  if (offered !== null) return false;
  // a text holds more of something than the base does only by the paragraphs it does not share with it, so only those are read
  return [marks, words].some((count) => exceeds(moreIn(base, merged, count), sides.map((side) => moreIn(base, side, count))));
}

/** Whether `now`, what `before` became as the others' typing on `base` was written into it, holds a word more often than they typed it: one of two
 *  paragraphs that were joined stands in the other as well, or a line `before` had removed is back. */
export function gainsUntyped(base: readonly Unit[], before: readonly Unit[], now: readonly Unit[], others: ReadonlyArray<readonly Unit[]>): boolean {
  const count = travellersOf(base);
  return exceeds(moreIn(before, now, count), others.map((side) => moreIn(base, side, count)));
}

/** The other way round: whether `now` lacks a word `before` had more often than the others took it out: a line one of them only made a paragraph of its own. */
export function losesUntouched(base: readonly Unit[], before: readonly Unit[], now: readonly Unit[], others: ReadonlyArray<readonly Unit[]>): boolean {
  const count = travellersOf(base);
  return exceeds(moreIn(now, before, count), others.map((side) => moreIn(side, base, count)));
}

/** How many more of each thing `text` holds than `from`. */
function moreIn(from: readonly Unit[], text: readonly Unit[], count: (units: readonly Unit[]) => Map<string, number>): Map<string, number> {
  const { only, missing } = apartFrom(from, text), more = count(only);
  for (const [one, n] of count(missing)) more.set(one, (more.get(one) ?? 0) - n);
  return more;
}

/** Whether `more` holds more of anything than all of `gains` together. */
function exceeds(more: ReadonlyMap<string, number>, gains: ReadonlyArray<ReadonlyMap<string, number>>): boolean {
  const gained = new Map<string, number>();
  for (const side of gains) for (const [one, n] of side) if (n > 0) gained.set(one, (gained.get(one) ?? 0) + n);
  return [...more].some(([one, n]) => n > (gained.get(one) ?? 0));
}

/** What can be moved by itself: a sentence, or a line. */
const sentences = (u: Unit) => stripLineMarker(u.key).split(/[。！？；!?;\n]|\.(?=\s|$)/u).map(pairsOf).filter((pairs) => pairs.size);
const pairsOf = (text: string) => bigrams(text.replace(/[^\p{L}\p{N}]/gu, ""));
/** A sentence stands somewhere when this much of the character pairs no other base paragraph has do, and at least two of them. */
const STANDS = 0.4, STANDS_MIN = 2;
const stands = (found: number, own: number) => found >= Math.max(STANDS_MIN, STANDS * own);

/**
 * The sentences of the base paragraphs `of`, told by the character pairs no other base paragraph (and no other of these sentences) has: how many each
 * has (`own`), and how many of each a text holds (`hits`).
 */
function ownPairs(base: readonly Unit[], of: readonly number[]) {
  const sentenceOf = new Map<string, number>();
  const all: Array<{ was: number; own: number }> = [];
  for (const i of of) {
    for (const pairs of sentences(base[i]!)) {
      for (const pair of pairs.keys()) sentenceOf.set(pair, sentenceOf.has(pair) ? -1 : all.length);
      all.push({ was: i, own: 0 });
    }
  }
  const first = new Map<string, number>();
  base.forEach((u, i) => {
    for (const pair of pairsOf(stripLineMarker(u.key)).keys()) {
      if (!sentenceOf.has(pair)) continue;
      if (!first.has(pair)) first.set(pair, i);
      else if (first.get(pair) !== i) sentenceOf.set(pair, -1);
    }
  });
  for (const s of sentenceOf.values()) if (s >= 0) all[s]!.own++;

  const hits = (units: readonly Unit[]) => {
    const counts = new Map<number, number>(), seen = new Set<string>();
    for (const u of units) {
      for (const pair of pairsOf(stripLineMarker(u.key)).keys()) {
        const s = sentenceOf.get(pair);
        if (s === undefined || s < 0 || seen.has(pair)) continue;
        seen.add(pair);
        counts.set(s, (counts.get(s) ?? 0) + 1);
      }
    }
    return counts;
  };
  return { all, hits };
}

/** A sentence of base paragraph `was` that side `remover` took out of the text, standing in `key`, a paragraph side `mover` wrote. */
type Returned = { was: number; key: string; remover: number; mover: number };

/**
 * The removals `shown` does not carry out: one side holds nothing of a base sentence, and it is shown all the same, in a paragraph another side made
 * after taking the base paragraph out of its place (a move, a join; a copy leaves the original where it was). Read off the texts alone. `listed`: the
 * base paragraphs a conflict already names.
 */
export function removedYetShown(base: readonly Unit[], sides: ReadonlyArray<readonly Unit[]>, shown: readonly Unit[], listed: ReadonlySet<Unit>,
  grown: ReadonlyArray<ReadonlySet<Unit>>): Returned[] {
  const inBase = new Set(base.map((u) => u.key));
  const onScreen = new Set(shown.map((u) => u.key));
  const held = sides.map((side) => new Set(side.map((u) => u.key)));
  const made = sides.map((side) => side.filter((u) => !inBase.has(u.key) && onScreen.has(u.key)));
  // only a paragraph two sides changed can be: the mover took it out of its place and the remover holds none of it
  const lacked = base.flatMap((u, i) => {
    if (listed.has(u)) return [];
    let lacking = 0, mover = false;
    held.forEach((keys, m) => {
      if (keys.has(u.key) || grown[m]!.has(u)) return;
      lacking++;
      mover ||= made[m]!.length > 0;
    });
    return lacking > 1 && mover ? [i] : [];
  });
  if (!lacked.length) return [];

  const { all, hits } = ownPairs(base, lacked);
  // asked only of the sentences found in what a side made: a side's whole text is read once, and only when there are any
  const kept: Array<Map<number, number> | undefined> = [];
  const out: Returned[] = [];
  const done = new Set<number>();
  // and by whole paragraphs (same.ts): among lines of one pattern the words that are a paragraph's own can all be the ones that were rewritten
  const origins: Array<Map<Unit, number> | undefined> = [];
  const originsOf = (k: number) => (origins[k] ??= editedFrom(base, sides[k]!, lacked.filter((i) => !held[k]!.has(base[i]!.key))));
  made.forEach((units, mover) => {
    for (const unit of units) {
      const was = originsOf(mover).get(unit);
      if (was === undefined || done.has(was)) continue;
      const remover = sides.findIndex((_, k) => k !== mover && !held[k]!.has(base[was]!.key) && !grown[k]!.has(base[was]!) && ![...originsOf(k).values()].includes(was));
      if (remover < 0) continue;
      done.add(was);
      out.push({ was, key: unit.key, remover, mover });
    }
  });
  // a short line of one pattern with its words swapped is under both measures (sameFrame)
  made.forEach((units, mover) => {
    const framed = framesAmong(base, lacked.filter((i) => !done.has(i) && !held[mover]!.has(base[i]!.key) && !grown[mover]!.has(base[i]!)));
    for (const unit of units) {
      if (originsOf(mover).has(unit)) continue;
      const was = framed(unit);
      if (was === undefined) continue;
      const remover = sides.findIndex((_, k) => k !== mover && !held[k]!.has(base[was]!.key) && !grown[k]!.has(base[was]!) && !made[k]!.some((u) => sameFrame(base[was]!, u)));
      if (remover < 0) continue;
      done.add(was);
      out.push({ was, key: unit.key, remover, mover });
    }
  });
  made.forEach((units, mover) => {
    for (const unit of units) {
      for (const [s, found] of hits([unit])) {
        const { was, own } = all[s]!;
        if (done.has(was) || !stands(found, own) || held[mover]!.has(base[was]!.key)) continue;
        const remover = sides.findIndex((side, k) => k !== mover && !held[k]!.has(base[was]!.key) && !stands((kept[k] ??= hits(side)).get(s) ?? 0, own));
        if (remover < 0) continue;
        done.add(was);
        out.push({ was, key: unit.key, remover, mover });
      }
    }
  });
  return out;
}
