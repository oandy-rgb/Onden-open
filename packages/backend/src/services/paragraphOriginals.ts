// Which paragraphs of the text two versions come from each of them still has, and which it joined into one (paragraphUnion.ts, keeping both). PURE.
import { lineHunks, splitUnits, unitDice, type Unit } from "./eventLog/index.js";
import { sameParagraph } from "./noteMerge/index.js";
import { finderOf, type Findable } from "./paragraphFinder.js";

/** Under what `sameParagraph` accepts (paragraphUnion.test.ts holds that): whom it is asked about. */
const ALIKE_AT_LEAST = 0.6;

/** A paragraph, whether a blank line stood before it (list items of one list have none), whether it is a heading, whether it stood on the line right
 *  under one, and the lines it stands on: [from, to). */
export type Piece = { text: string; spaced: boolean; heading: boolean; under: boolean; from: number; to: number };

/** For each of `pieces`, the place in `from` of the paragraph it stands as by the line diff; undefined where it does not stand where `from` has it. */
function standingAs(from: string[], pieces: readonly Piece[]): Array<number | undefined> {
  const as = Array<number | undefined>(pieces.length).fill(undefined);
  let at = 0, done = 0;
  const same = (until: number) => { while (done < until) as[at++] = done++; };
  for (const hunk of lineHunks(from, pieces.map((p) => p.text))) {
    same(hunk.start);
    done = hunk.end;
    at += hunk.lines.length;
  }
  same(from.length);
  return as;
}

/** The places in `pieces` of the paragraphs that do not stand where the paragraphs `from` have them. */
export function movedFrom(from: string[], pieces: readonly Piece[]): Set<number> {
  return new Set(standingAs(from, pieces).flatMap((i, at) => (i === undefined ? [at] : [])));
}

export const LIST_MARK = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+/;

/** What may stand between two paragraphs joined into one: no letter and no digit. */
const BETWEEN = /^[^\p{L}\p{N}]*$/u;

/** `read`, worked out once per place. */
export function memo<K, T>(read: (at: K) => T): (at: K) => T {
  const known = new Map<K, T>();
  return (at) => {
    if (!known.has(at)) known.set(at, read(at));
    return known.get(at)!;
  };
}

/** A paragraph as the finder reads it. */
const findable = ({ text }: Piece): Findable => ({ text, words: text.replace(LIST_MARK, ""), unit: splitUnits(text).units[0]! });

/**
 * The paragraphs of `base` that `side` joined into one: none stands in `side` any more, and one paragraph it wrote holds two or more that stood next to
 * each other in `base`, each whole and in that order. Anything less certain (a paragraph rewritten on the way in) is no join.
 */
export function joinedAway(base: readonly Piece[], side: readonly Piece[]): Array<{ into: string; paragraphs: string[] }> {
  const was = new Set(base.map((p) => p.text)), inSide = placesOf(side), inBase = placesOf(base);
  // where `side` has the words less often than `base`, any of their places may be the one joined away: the run below tells which
  const fewer = (text: string) => (inSide.get(text)?.length ?? 0) < inBase.get(text)!.length;
  const gone = base.flatMap((p, i) => (fewer(p.text) ? [i] : [])), among = finderOf(gone.map((i) => findable(base[i]!)));
  // what a paragraph was joined from depends on its text alone
  const joins = memo((text: string) => {
    const found: Array<{ into: string; paragraphs: string[] }> = [];
    let run: string[] = [], end = 0, last = -1;
    const close = () => { if (run.length > 1) found.push({ into: text, paragraphs: run }); run = []; end = 0; };
    // only those whose words the text has, in the order of `base`: any other between two of them ends a run
    for (const k of among.within(text)) {
      const i = gone[k]!, p = base[i]!, words = p.text.replace(LIST_MARK, "");
      if (i !== last + 1) close();
      last = i;
      let start = text.indexOf(words, end);
      if (run.length && (start < 0 || !BETWEEN.test(text.slice(end, start)))) {
        close();
        start = text.indexOf(words);
      }
      if (start < 0) continue;
      run.push(p.text);
      end = start + words.length;
    }
    close();
    return found;
  });
  return side.filter((p) => !was.has(p.text)).flatMap(({ text }) => joins(text));
}

/** The places of each text. */
export function placesOf(pieces: readonly Piece[]): Map<string, number[]> {
  const places = new Map<string, number[]>();
  pieces.forEach(({ text }, at) => (places.get(text) ?? places.set(text, []).get(text)!).push(at));
  return places;
}

/**
 * The one answer to "which paragraph of `across` is `base`'s paragraph `i`, as it was": the one in its place, or the only copy when it was dragged.
 * Undefined: used up (edited, joined, deleted), or it cannot be told, and then nothing is taken for it. A paragraph written elsewhere reads like the
 * original, so a copy out of place is the original only where `across` wrote nothing new that no other paragraph accounts for. Deleted and written
 * elsewhere reads as dragged.
 */
export function originalIn(base: readonly Piece[], across: readonly Piece[]): (i: number) => number | undefined {
  const was = new Set(base.map((p) => p.text)), as = standingAs(base.map((p) => p.text), across);
  const moved = new Set(as.flatMap((i, at) => (i === undefined ? [at] : []))), diffed = new Map(as.flatMap((i, at) => (i === undefined ? [] : [[i, at] as const])));
  const units = new Map<string, Unit>();
  const unit = ({ text }: Piece) => units.get(text) ?? units.set(text, splitUnits(text).units[0]!).get(text)!;
  const copiesIn = placesOf(across), inBase = placesOf(base);
  const stands = new Set(across.map((p) => p.text));
  const typed = across.flatMap((p, at) => (was.has(p.text) ? [] : [at]));
  const gone = base.flatMap((p, i) => (stands.has(p.text) ? [] : [i]));
  const written = finderOf(typed.map((at) => findable(across[at]!))), taken = finderOf(gone.map((i) => findable(base[i]!)));
  /** `now` was made of `old`, being like it (the other way is holding its words, which the finder answers). */
  const alikeOf = (now: Piece, old: Piece) => !!old.text.replace(LIST_MARK, "") && sameParagraph(unit(now), unit(old));
  /** The typed paragraphs made of `p`, as places in `across`. */
  const madeOf = memo((text: string) => {
    const { unit: its, words } = findable({ text } as Piece);
    if (!words) return [];
    const like = written.alike(its, ALIKE_AT_LEAST).filter((k) => alikeOf(across[typed[k]!]!, { text } as Piece));
    return [...new Set([...written.holding(words), ...like])].sort((a, b) => a - b).map((k) => typed[k]!);
  });
  /** Whether any typed paragraph is made of `p`. Holding its words is the cheap half of madeOf, and enough to say so. */
  const used = memo((text: string) => {
    const words = text.replace(LIST_MARK, "");
    return (!!words && written.holding(words).length > 0) || madeOf(text).length > 0;
  });
  /** Where `across` holds `base`'s paragraph `j`: as it was, or else made into another. */
  const images = memo((j: number) => (stands.has(base[j]!.text) ? copiesIn.get(base[j]!.text)! : madeOf(base[j]!.text)));
  /** How alike the new paragraph at `at` is to the most alike one, gone from its own place, that it is made of. */
  const best = memo((at: number) => {
    const now = across[at]!, its = unit(now);
    const like = taken.alike(its, ALIKE_AT_LEAST).filter((k) => alikeOf(now, base[gone[k]!]!));
    const made = new Set([...taken.within(now.text), ...like]);
    return Math.max(-1, ...[...made].map((k) => unitDice(its, unit(base[gone[k]!]!))));
  });
  /** Whether what `across` has at `at` is new writing where `p` stood: not made of another paragraph gone from its own place, more than of `p`. */
  const newWords = (at: number, p: Piece) => {
    const now = across[at];
    return !!now && !was.has(now.text) && !(best(at) > unitDice(unit(now), unit(p)));
  };
  // the new writing that is made of nothing gone counts for every paragraph; the rest only for those it is as alike
  let owned: { some: boolean; least: number } | undefined;
  const anyNewWords = (p: Piece) => {
    owned ??= { some: typed.some((at) => best(at) <= 0), least: Math.min(1, ...typed.map(best)) };
    return typed.length > 0 && (owned.some || written.alike(unit(p), owned.least).some((k) => newWords(typed[k]!, p)));
  };
  /** Where the nearest paragraph of `base` that way still in `across` stands; else the note's own start or end. */
  const beside = (i: number, step: 1 | -1) => {
    for (let j = i + step; j >= 0 && j < base.length; j += step) if (images(j).length) return images(j);
    return [step < 0 ? -1 : across.length];
  };
  /** A copy of words `base` has more than once that the diff paired with none, taken in order by the originals it paired with none. */
  const spares = memo((text: string) => {
    const paired = new Set(inBase.get(text)!.flatMap((i) => (diffed.has(i) ? [diffed.get(i)!] : [])));
    return { left: inBase.get(text)!.filter((i) => !diffed.has(i)), copies: (copiesIn.get(text) ?? []).filter((at) => !paired.has(at)) };
  });
  const spareFor = (i: number) => { const { left, copies } = spares(base[i]!.text); return copies[left.indexOf(i)]; };
  // many paragraphs stand beside the same ones: each list is made a set once
  const placesIn = memo((places: number[]) => new Set(places));
  return (i) => {
    const p = base[i]!, copies = copiesIn.get(p.text) ?? [];
    // where `base` has the words more than once, neighbours with the same words cannot tell which copy is which, and writing them into another uses
    // up one of them, not every one: the line diff pairs each copy still in its place with one original; one it paired with none is the original
    // only where the words were written into no other paragraph
    if (inBase.get(p.text)!.length > 1) return diffed.get(i) ?? (used(p.text) ? undefined : spareFor(i));
    if (used(p.text)) return undefined;
    const above = placesIn(beside(i, -1)), below = placesIn(beside(i, 1));
    const inPlace = copies.find((at) => !moved.has(at) && (above.has(at - 1) || (below.has(at + 1) && at + 1 < across.length && !newWords(at - 1, p))));
    if (inPlace !== undefined) return inPlace;
    // dragged, or rewritten and moved too far from its words to be known: any new writing may be that rewrite
    if (anyNewWords(p)) return undefined;
    return copies.length === 1 && inBase.get(p.text)!.length === 1 ? copies[0] : undefined;
  };
}
