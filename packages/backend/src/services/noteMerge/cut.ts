// How one side's replaced stretch is cut into the smallest ones, so that what another side does to one paragraph says nothing about its neighbours.
// Nobody else knows the rule. PURE, and in time that grows with the length of the stretch: nothing here is timed.
import { bigrams, stripLineMarker } from "@onden/markdown";
import type { Unit } from "../eventLog/index.js";
import { keyCounts, tally } from "./check.js";

/**
 * Base paragraphs [from, to) replaced by `units`; from = to: `units` inserted before paragraph `from`. A side's stretches are in the order of `from`,
 * then `to`: an insertion comes before the replacement that begins where it stands.
 */
export type Stretch = { from: number; to: number; units: Unit[] };

/** `was` paragraphs of the base replaced by `now`, one of a run of such pieces that cover the stretch in order. */
type Piece = { was: readonly Unit[]; now: readonly Unit[] };

/** How far ahead a paragraph's other version is looked for, paragraphs of both texts together. */
const REACH = 8;
/** Dice over character pairs from which two paragraphs are the same one edited. */
const SAME = 0.5;
/** A paragraph of HELD_FROM character pairs or more that the other keeps this much of (SAME / HELD) is the same one too. */
const HELD = 0.65, HELD_FROM = 3;


/** A paragraph's words: without a list, quote or heading mark, and a checkbox. */
const bare = (u: Unit) => stripLineMarker(u.key);

function alikeness(): (a: Unit, b: Unit) => number {
  const known = new Map<Unit, Map<string, number>>();
  const pairs = (u: Unit) => {
    let found = known.get(u);
    if (!found) {
      known.set(u, (found = bigrams(bare(u).replace(/\s+/g, ""))));
    }
    return found;
  };
  return (a, b) => {
    if (a.key === b.key) return 1;
    const [x, y] = [pairs(a), pairs(b)];
    let shared = 0, mine = 0, theirs = 0;
    for (const n of x.values()) mine += n;
    for (const n of y.values()) theirs += n;
    for (const [pair, n] of x) shared += Math.min(n, y.get(pair) ?? 0);
    if (!mine || !theirs) return 0;
    // a paragraph that grew or shrank by a sentence keeps nearly all of the shorter one, however long the longer
    const held = Math.min(mine, theirs) < HELD_FROM ? 0 : HELD * (shared / Math.min(mine, theirs));
    return Math.max((2 * shared) / (mine + theirs), held);
  };
}

/** Each paragraph beside its edited version. Those that look like none of the others stand for each other in order when as many are left on both sides,
 *  kind for kind (a code block is not rewritten into a sentence), are each removed or added when one side has none, and stay one piece otherwise. */
function lineUp(was: readonly Unit[], now: readonly Unit[]): Piece[] {
  const alike = alikeness();
  const score = (i: number, j: number) => (i < was.length && j < now.length ? alike(was[i]!, now[j]!) : 0);
  // two in a row from here: skipping is taken only where it beats going on in order, so one look-alike does not shift the rest
  const run = (i: number, j: number) => score(i, j) + score(i + 1, j + 1);
  const out: Piece[] = [];
  let i = 0, j = 0, gi = 0, gj = 0; // gi, gj: where the paragraphs not yet paired begin
  const flush = () => {
    const [x, y] = [was.slice(gi, i), now.slice(gj, j)];
    if (x.length === y.length && x.every((u, k) => u.kind === y[k]!.kind)) x.forEach((u, k) => out.push({ was: [u], now: [y[k]!] }));
    else if (!y.length) for (const u of x) out.push({ was: [u], now: [] });
    else out.push({ was: x, now: y });
  };
  while (i < was.length && j < now.length) {
    const here = score(i, j);
    // where one text has more left, its next paragraph may be the better match: one was added or removed here
    const extra = now.length - j - (was.length - i);
    const better = extra > 0 ? score(i, j + 1) > here : extra < 0 && score(i + 1, j) > here;
    let skip: [number, number] | null = here >= SAME && !better ? [0, 0] : null;
    for (let d = 1; !skip && d <= REACH; d++) {
      let best = SAME;
      for (let di = 0; di <= d; di++) {
        const s = score(i + di, j + d - di);
        if (s >= best && run(i + di, j + d - di) > run(i, j)) [best, skip] = [s, [di, d - di]];
      }
    }
    if (!skip) { i++; j++; continue; }
    [i, j] = [i + skip[0], j + skip[1]];
    flush();
    out.push({ was: [was[i]!], now: [now[j]!] });
    [i, j] = [i + 1, j + 1];
    [gi, gj] = [i, j];
  }
  [i, j] = [was.length, now.length];
  flush();
  return out;
}

/** Runs of letters and digits (a clause or a word): what a split, a join or a cut and paste carries from one paragraph to another. */
const carried = (units: readonly Unit[]) => tally(units.flatMap((u) => bare(u).match(/[\p{L}\p{N}]+/gu) ?? []));

/** A paragraph's letters, digits and pictures alone: a join or a split may add punctuation, or none. */
const letters = (u: Unit) => bare(u).replace(/[^\p{L}\p{N}\p{So}]/gu, "");
/** Character pairs from which half of a text found in another paragraph is taken as that text: it was joined or split, and edited on the way. */
const PART_FROM = 6, PART = 0.5;

/** Whether a paragraph of `units` holds `text`: all of it, or (a longer one) PART of its character pairs. */
function holding(): (units: readonly Unit[], text: string) => boolean {
  const known = new Map<Unit, { text: string; pairs: Map<string, number> }>();
  const of = (u: Unit) => {
    let found = known.get(u);
    if (!found) {
      const text = letters(u);
      known.set(u, (found = { text, pairs: bigrams(text) }));
    }
    return found;
  };
  const wanted = new Map<string, Map<string, number>>();
  return (units, text) => {
    let want = wanted.get(text);
    if (!want) wanted.set(text, (want = bigrams(text)));
    const all = text.length - 1;
    return units.some((u) => {
      const has = of(u);
      if (has.text.includes(text)) return true;
      if (all < PART_FROM) return false;
      let shared = 0;
      for (const [pair, n] of want) shared += Math.min(n, has.pairs.get(pair) ?? 0);
      return shared >= PART * all;
    });
  };
}

/**
 * Where a paragraph's text left one piece and stands inside a paragraph of another, as [left, arrived]: a join or a split, which the runs of `carried`
 * miss when no punctuation parts the two texts. Looked for up to REACH paragraphs on either side of the piece, from both ends: the old paragraph
 * inside a new one (a join), the new one inside an old one (a split).
 */
function swallowed(pieces: readonly Piece[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const holds = holding();
  for (const [from, into] of [["was", "now"], ["now", "was"]] as const) {
    const others = pieces.flatMap((p, k) => p[into].map((unit) => ({ unit, k })));
    let start = 0; // where this piece's own paragraphs begin among `others`
    pieces.forEach((piece, k) => {
      const end = start + piece[into].length;
      const near = [...others.slice(Math.max(0, start - REACH), start), ...others.slice(end, end + REACH)];
      start = end;
      for (const u of piece[from]) {
        const text = letters(u);
        // an edited paragraph its own piece still holds has not left; asked only of a short piece, so that a long one is not read once per paragraph
        if (!text || (piece[into].length <= REACH && holds(piece[into], text))) continue;
        for (const other of near) {
          if (!holds([other.unit], text)) continue;
          const [left, arrived] = from === "was" ? [k, other.k] : [other.k, k];
          if (holds(pieces[left]!.was, text) && !holds(pieces[left]!.now, text) && holds(pieces[arrived]!.now, text) && !holds(pieces[arrived]!.was, text)) out.push([left, arrived]);
        }
      }
    });
  }
  return out;
}

/** Whether a text stands in both, a different number of times: which copy was removed or is new cannot be told, so pairing any would be a guess. */
function copiesUntold(was: readonly Unit[], now: readonly Unit[]): boolean {
  const after = keyCounts(now);
  return [...keyCounts(was)].some(([key, n]) => (after.get(key) ?? n) !== n);
}

/** The pieces of one side's replaced stretch, with where each stands in the base. */
function piecesOf(base: readonly Unit[], stretch: Stretch): Array<Piece & { from: number }> {
  const was = base.slice(stretch.from, stretch.to);
  if (copiesUntold(was, stretch.units)) return [{ was, now: stretch.units, from: stretch.from }];
  let from = stretch.from;
  return lineUp(was, stretch.units).map((p) => ({ ...p, from: (from += p.was.length) - p.was.length }));
}

/** `pieces`, those words travelled between made one. A split (words into a new paragraph right beside) always, so nothing lands between its halves.
 *  A join or a cut and paste where `others` changed where the words left or arrived: taken apart, what they changed there would stand beside the
 *  travelled words. Changes only in between bind nothing. */
function bound(pieces: ReadonlyArray<Piece & { from: number }>, others: ReadonlySet<number>): Stretch[] {
  const lost = new Map<string, number[]>(), came = new Map<string, number[]>(); // the pieces, in order
  const note = (at: Map<string, number[]>, word: string, k: number) => {
    const list = at.get(word);
    if (list) list.push(k);
    else at.set(word, [k]);
  };
  pieces.forEach((piece, k) => {
    const [before, after] = [carried(piece.was), carried(piece.now)];
    for (const [word, n] of before) if (n > (after.get(word) ?? 0)) note(lost, word, k);
    for (const [word, n] of after) if (n > (before.get(word) ?? 0)) note(came, word, k);
  });
  const changedByOthers = pieces.map((p) => p.was.some((_, i) => others.has(p.from + i)));
  const reach = pieces.map((_, k) => k); // the furthest piece bound to this one
  const travels: Array<[number[], number[]]> = swallowed(pieces).map(([left, arrived]) => [[left], [arrived]]);
  for (const [word, from] of lost) {
    const to = came.get(word);
    if (to) travels.push([from, to]);
  }
  for (const [from, to] of travels) {
    const [first, last] = [Math.min(from[0]!, to[0]!), Math.max(from.at(-1)!, to.at(-1)!)];
    const split = last - first === 1 && !pieces[last]!.was.length;
    const touched = (k: number) => changedByOthers[k];
    if (split || from.some(touched) || to.some(touched)) reach[first] = Math.max(reach[first]!, last);
  }
  const out: Stretch[] = [];
  for (let k = 0; k < pieces.length; ) {
    let end = reach[k]!;
    for (let m = k + 1; m <= end; m++) end = Math.max(end, reach[m]!);
    const run = pieces.slice(k, end + 1);
    const from = run[0]!.from;
    out.push({ from, to: from + run.reduce((n, p) => n + p.was.length, 0), units: run.flatMap((p) => p.now) });
    k = end + 1;
  }
  return out;
}

/**
 * Each side's replaced stretches as the smallest ones that each tell the whole story of their paragraphs: one paragraph and its edited version, one
 * removed, some added. Paragraphs that do not stand one for one are one stretch, and so are those words travelled between where another side changed
 * one of them.
 */
export function cutStretches(base: readonly Unit[], sides: ReadonlyArray<readonly Stretch[]>): Stretch[][] {
  const pieces = sides.map((stretches) => stretches.map((s) => piecesOf(base, s)));
  const changed = pieces.map((side) => side.flat().flatMap((p) => p.was.flatMap((u, i) => (p.now.length === 1 && p.was.length === 1 && p.now[0]!.key === u.key ? [] : [p.from + i]))));
  return pieces.map((side, k) => {
    const others = new Set(changed.filter((_, o) => o !== k).flat());
    return side.flatMap((stretch) => bound(stretch, others));
  });
}
