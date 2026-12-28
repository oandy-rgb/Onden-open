// How one side's replaced stretch is cut into the smallest ones, so that what another side does to one paragraph says nothing about its neighbours.
// Nobody else knows the rule. PURE, and in time that grows with the length of the stretch: nothing here is timed.
import { bigrams, stripLineMarker } from "@onden/markdown";
import type { Unit } from "../eventLog/index.js";
import { keyCounts, tally } from "./check.js";
import { sameParagraph } from "./same.js";

/**
 * Base paragraphs [from, to) replaced by `units`; from = to: `units` inserted before paragraph `from`. A side's stretches are in the order of `from`,
 * then `to`: an insertion comes before the replacement that begins where it stands.
 */
export type Stretch = { from: number; to: number; units: Unit[] };

/** `was` paragraphs of the base replaced by `now`, one of a run of such pieces that cover the stretch in order. */
type Piece = { was: readonly Unit[]; now: readonly Unit[] };
/** With the base paragraph it begins at. */
type Placed = Piece & { from: number };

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

/** Runs of letters and digits (a clause or a word; \p{Co} is an icon font's letters): what a split, a join or a cut and paste carries from one paragraph to another. */
const carried = (units: readonly Unit[]) => tally(units.flatMap((u) => bare(u).match(/[\p{L}\p{N}\p{Co}]+/gu) ?? []));

/** `read`, worked out once per paragraph: a check compares each changed paragraph with every other. */
export function oncePer<T>(read: (u: Unit) => T): (u: Unit) => T {
  const known = new WeakMap<Unit, { value: T }>();
  return (u) => {
    let found = known.get(u);
    if (!found) known.set(u, (found = { value: read(u) }));
    return found.value;
  };
}

/** A paragraph's letters, digits and pictures alone: a join or a split may add punctuation, or none. */
export const letters = oncePer((u) => bare(u).replace(/[^\p{L}\p{N}\p{So}\p{Co}]/gu, ""));
/** Character pairs from which half of a text found in another paragraph is taken as that text: it was joined or split, and edited on the way. */
const PART_FROM = 6, PART = 0.5;

/** The character pairs within each paragraph's letters, all together. */
const pairCounts = (units: readonly Unit[]) => tally(units.flatMap((u) => { const chars = [...letters(u)]; return chars.slice(1).map((c, k) => chars[k]! + c); }));

const SIGNATURE_WORDS = 8;
/** Which of 256 buckets a text's character pairs fall in. A bucket a text needs and a paragraph lacks is a pair the paragraph lacks. */
function signature(text: string): Int32Array {
  const bits = new Int32Array(SIGNATURE_WORDS);
  for (let i = 1; i < text.length; i++) {
    const at = (text.charCodeAt(i - 1) * 31 + text.charCodeAt(i)) & 255;
    bits[at >> 5]! |= 1 << (at & 31);
  }
  return bits;
}

/** Whether more than `allowed` of the buckets of `want` are not in `has`. */
function lacksMoreThan(has: Int32Array, want: Int32Array, allowed: number): boolean {
  let lacking = 0;
  for (let w = 0; w < SIGNATURE_WORDS; w++) {
    for (let left = want[w]! & ~has[w]!; left; left &= left - 1) if (++lacking > allowed) return true;
  }
  return false;
}

/** Whether a paragraph of `units` holds `text`: all of it, or (a longer one) PART of its character pairs. */
export function holding(): (units: readonly Unit[], text: string) => boolean {
  const known = new Map<Unit, { text: string; bits: Int32Array; pairs?: Map<string, number> }>();
  const of = (u: Unit) => {
    let found = known.get(u);
    if (!found) {
      const text = letters(u);
      known.set(u, (found = { text, bits: signature(text) }));
    }
    return found;
  };
  const wanted = new Map<string, { bits: Int32Array; pairs: Map<string, number> }>();
  return (units, text) => {
    let want = wanted.get(text);
    if (!want) wanted.set(text, (want = { bits: signature(text), pairs: bigrams(text) }));
    const all = text.length - 1;
    // how many of its pairs may be missing: none of a text taken whole only, the rest beyond PART of a longer one
    const spare = all < PART_FROM ? 0 : all - Math.ceil(PART * all);
    return units.some((u) => {
      const has = of(u);
      if (lacksMoreThan(has.bits, want.bits, spare)) return false;
      if (has.text.includes(text)) return true;
      if (all < PART_FROM) return false;
      const pairs = (has.pairs ??= bigrams(has.text));
      let shared = 0;
      for (const [pair, n] of want.pairs) shared += Math.min(n, pairs.get(pair) ?? 0);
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
function piecesOf(base: readonly Unit[], stretch: Stretch): Placed[] {
  const was = base.slice(stretch.from, stretch.to);
  if (copiesUntold(was, stretch.units)) return [{ was, now: stretch.units, from: stretch.from }];
  let from = stretch.from;
  return lineUp(was, stretch.units).map((p) => ({ ...p, from: (from += p.was.length) - p.was.length }));
}

const nothingWas = (p: Piece) => p.was.length === 0;

/** `side` with what it added at one place as one piece. */
function addedOnce(side: readonly Placed[]): Placed[] {
  const out: Placed[] = [];
  for (const p of side) {
    const last = out.at(-1);
    if (last && nothingWas(last) && nothingWas(p) && last.from === p.from) out[out.length - 1] = { ...last, now: [...last.now, ...p.now] };
    else out.push(p);
  }
  return out;
}

/**
 * `side` with the paragraphs another side added at the edge of a replaced piece, and this one holds there too, cut off it where the rest then stands one
 * for one: typing beside a paragraph the screen already showed is that paragraph and an edit, not another version of the two. `lineUp` cuts there too
 * where the edited paragraph is told by its text; one of a few characters is not.
 */
function cutAtShared(side: readonly Placed[], others: ReadonlyArray<ReadonlyMap<number, readonly Placed[]>>): Placed[] {
  return addedOnce(side.flatMap((piece) => {
    const { was, now, from } = piece, to = from + was.length;
    if (!was.length || now.length <= was.length) return [piece];
    const added = (at: number) => others.map((other) => (other.get(at) ?? []).filter(nothingWas).flatMap((p) => p.now)).filter((units) => units.length);
    const same = (units: readonly Unit[], at: number) => units.every((u, k) => now[at + k]?.key === u.key);
    const longest = (runs: readonly Unit[][]) => Math.max(0, ...runs.map((units) => units.length).filter((n) => n < now.length));
    const head = longest(added(from).filter((units) => same(units, 0)));
    const tail = longest(added(to).filter((units) => units.length < now.length - head && same(units, now.length - units.length)));
    if (now.length - head - tail !== was.length) return [piece];
    return [{ was: [], now: now.slice(0, head), from }, { was, now: now.slice(head, now.length - tail), from }, { was: [], now: now.slice(now.length - tail), from: to }]
      .filter((p) => p.was.length || p.now.length);
  }));
}

/**
 * `side`, a piece that holds all another side wrote for the same paragraphs, as it stands there, and more before or after it, cut as that side is with
 * the rest added around it: a save of the same typing one paragraph later is that typing and one more paragraph, not another version of it.
 */
function cutAsHeld(side: readonly Placed[], others: ReadonlyArray<ReadonlyMap<number, readonly Placed[]>>): Placed[] {
  return side.flatMap((piece) => {
    const { was, now, from } = piece, to = from + was.length;
    if (!was.length || now.length <= was.length) return [piece];
    for (const other of others) {
      const theirs: Placed[] = [];
      for (let i = from; i < to; i++) theirs.push(...(other.get(i) ?? []).filter((p) => i > from || !nothingWas(p)));
      let covered = from; // theirs must be cut out of exactly these paragraphs: one that begins later or runs past the end speaks of others
      for (const p of theirs) covered = p.from === covered ? covered + p.was.length : NaN;
      if (covered !== to) continue;
      const wrote = theirs.flatMap((p) => p.now);
      if (wrote.length < was.length || wrote.length >= now.length) continue;
      const at = now.findIndex((_, i) => wrote.every((u, k) => now[i + k]?.key === u.key));
      if (at < 0) continue;
      let next = at; // its own paragraphs, cut where the other's are: the gaps after them are its own
      const alike = theirs.map((p) => ({ ...p, now: now.slice(next, (next += p.now.length)) }));
      return [{ was: [], now: now.slice(0, at), from }, ...alike, { was: [], now: now.slice(next), from: to }].filter((p) => p.was.length || p.now.length);
    }
    return [piece];
  });
}

/** The pieces of one side by the base paragraph they begin at. */
function byPlace(side: readonly Placed[]): Map<number, Placed[]> {
  const at = new Map<number, Placed[]>();
  for (const p of side) {
    const here = at.get(p.from);
    if (here) here.push(p);
    else at.set(p.from, [p]);
  }
  return at;
}

/** The character pairs `units` have more often than `than`. */
function pairsOver(units: readonly Unit[], than: readonly Unit[]): Map<string, number> {
  const over = pairCounts(units);
  for (const [pair, n] of pairCounts(than)) over.set(pair, (over.get(pair) ?? 0) - n);
  return new Map([...over].filter(([, n]) => n > 0));
}
const total = (counts: ReadonlyMap<string, number>) => [...counts.values()].reduce((sum, n) => sum + n, 0);

/** Whether PART of the character pairs that left one of two neighbours, or came to the other, went from the one to the other: a paragraph cut off or
 *  joined on, and edited on the way. Between neighbours a few characters tell this; `swallowed` looks further and asks for a longer text. */
function halfWent(from: Piece, to: Piece): boolean {
  const left = pairsOver(from.was, from.now), came = pairsOver(to.now, to.was);
  const went = [...left].reduce((sum, [pair, n]) => sum + Math.min(n, came.get(pair) ?? 0), 0);
  return went > 0 && went >= PART * Math.min(total(left), total(came));
}

/** `pieces`, those words travelled between made one. A split (words into a new paragraph right beside) always, so nothing lands between its halves.
 *  A join or a cut and paste where `others` changed where the words left or arrived: taken apart, what they changed there would stand beside the
 *  travelled words. Also where another side moved a paragraph in between the two (`movedIn`): taken apart, its move would be said done around a text
 *  that is one paragraph now. Other changes only in between bind nothing. */
function bound(pieces: readonly Placed[], others: ReadonlySet<number>, movedIn: (from: number, to: number) => readonly Unit[], boundAround: Unit[]): Stretch[] {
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
  const reach = pieces.map((_, k) => k); // the furthest piece bound to this one
  const travels: Array<[number[], number[]]> = swallowed(pieces).map(([left, arrived]) => [[left], [arrived]]);
  for (const [word, from] of lost) {
    const to = came.get(word);
    if (to) travels.push([from, to]);
  }
  pieces.forEach((p, k) => { if (k && (halfWent(pieces[k - 1]!, p) || halfWent(p, pieces[k - 1]!))) travels.push([[k - 1], [k]]); });
  // a piece bound to one that others changed is answered together with it, so the words that left or reached it are bound as well
  const touched = new Set(pieces.flatMap((p, k) => (p.was.some((_, i) => others.has(p.from + i)) ? [k] : [])));
  const between = travels.map(([from, to]) => ({ first: Math.min(from[0]!, to[0]!), last: Math.max(from.at(-1)!, to.at(-1)!), ends: [...from, ...to] }));
  const endingAt = new Map<number, number[]>();
  between.forEach(({ ends }, t) => { for (const k of ends) { const at = endingAt.get(k); if (at) at.push(t); else endingAt.set(k, [t]); } });
  const reached = new Set<number>();
  for (const k of touched) { // a Set is walked through what is added to it
    for (const t of endingAt.get(k) ?? []) {
      if (reached.has(t)) continue;
      reached.add(t);
      for (let m = between[t]!.first; m <= between[t]!.last; m++) touched.add(m);
    }
  }
  between.forEach(({ first, last }, t) => {
    const whole = reached.has(t) || (last - first === 1 && (!pieces[first]!.was.length || !pieces[last]!.was.length)); // or a split
    const around = whole ? [] : movedIn(pieces[first]!.from, pieces[last]!.from + pieces[last]!.was.length);
    boundAround.push(...around);
    if (whole || around.length) reach[first] = Math.max(reach[first]!, last);
  });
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

/** Pairs more paragraphs than this hold tell nothing apart. */
const TELLING = 32;

/** For each side, what it inserted strictly inside the base paragraphs [from, to) that it moved there from outside them, edited. */
function movedBetween(base: readonly Unit[], pieces: ReadonlyArray<readonly Placed[]>): Array<(from: number, to: number) => Unit[]> {
  const inBase = new Set(base.map((u) => u.key));
  return pieces.map((side) => {
    const inserted = side.filter((p) => !p.was.length);
    let lacked: Map<string, number[]> | undefined; // the base paragraphs the side no longer holds, by character pair
    const known = new Map<Unit, number[]>(); // where an inserted paragraph was, edited
    const origins = (unit: Unit): number[] => {
      let found = known.get(unit);
      if (found) return found;
      if (!lacked) {
        const held = new Set(side.flatMap((p) => p.now.map((u) => u.key)));
        lacked = new Map();
        for (const p of side) {
          for (const [k, u] of p.was.entries()) {
            if (held.has(u.key)) continue;
            for (const pair of bigrams(u.key).keys()) {
              const at = lacked.get(pair);
              if (!at) lacked.set(pair, [p.from + k]);
              else if (at.length <= TELLING) at.push(p.from + k);
            }
          }
        }
      }
      const near = new Set([...bigrams(unit.key).keys()].flatMap((pair) => { const at = lacked!.get(pair); return at && at.length <= TELLING ? at : []; }));
      known.set(unit, (found = inBase.has(unit.key) ? [] : [...near].filter((i) => sameParagraph(base[i]!, unit))));
      return found;
    };
    return (from, to) => inserted.flatMap((p) => (p.from > from && p.from < to ? p.now.filter((u) => origins(u).some((i) => i < from || i >= to)) : []));
  });
}

/** Each replaced stretch of each side as pieces in which every base paragraph stands beside its edited version: the reading cutStretches cuts from. */
function lineUpSides(base: readonly Unit[], sides: ReadonlyArray<readonly Stretch[]>): Placed[][][] {
  const alone = sides.map((stretches) => stretches.map((s) => piecesOf(base, s))), places = alone.map((side) => byPlace(side.flat()));
  return alone.map((side, k) => side.map((stretch) => cutAtShared(stretch, places.filter((_, o) => o !== k))));
}

/**
 * Each side's replaced stretches as the smallest ones that each tell the whole story of their paragraphs: one paragraph and its edited version, one
 * removed, some added. Paragraphs that do not stand one for one are one stretch, and so are those words travelled between where another side changed
 * one of them or moved a paragraph in between (`boundAround`: those moved paragraphs, which the answer must show or offer the whole text).
 * `lined`: what they were cut from.
 */
export function cutStretches(base: readonly Unit[], sides: ReadonlyArray<readonly Stretch[]>): { lined: Placed[][][]; stretches: Stretch[][]; boundAround: Unit[] } {
  const lined = lineUpSides(base, sides), places = lined.map((side) => byPlace(side.flat()));
  const pieces = lined.map((side, k) => side.map((stretch) => cutAsHeld(stretch, places.filter((_, o) => o !== k))));
  const changed = pieces.map((side) => side.flat().flatMap((p) => p.was.flatMap((u, i) => (p.now.length === 1 && p.was.length === 1 && p.now[0]!.key === u.key ? [] : [p.from + i]))));
  const moved = movedBetween(base, pieces.map((side) => side.flat()));
  const boundAround: Unit[] = [];
  const stretches = pieces.map((side, k) => {
    const others = new Set(changed.filter((_, o) => o !== k).flat());
    const movedIn = (from: number, to: number) => moved.flatMap((between, o) => (o !== k ? between(from, to) : []));
    return side.flatMap((stretch) => bound(stretch, others, movedIn, boundAround));
  });
  return { lined, stretches, boundAround };
}
