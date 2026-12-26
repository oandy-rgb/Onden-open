// Whether two paragraphs are one paragraph, edited: the one definition, for this merge and for whatever else tells a moved paragraph.
import { bigrams, stripLineMarker } from "@onden/markdown";
import { unitDice, type Unit } from "../eventLog/index.js";

const SAME_EDITED = 0.65;

/** The same kind of block, and Dice over character pairs of at least SAME_EDITED. */
export const sameParagraph = (a: Unit, b: Unit): boolean => a.kind === b.kind && unitDice(a, b) >= SAME_EDITED;

/** A frame is at least this many characters, and this share of the longer paragraph. */
const FRAME = 4, FRAMED = 0.5;

const charsIn = (u: Unit) => [...stripLineMarker(u.key)];

/**
 * Whether two paragraphs are one sentence with other words in it (`上台報告：○○`, `記得問老師○○要怎麼準備`): the same kind, and what they begin and
 * end with alike is most of both. Looser than sameParagraph, which short lines of one pattern fall under. The texts cannot tell such a line rewritten
 * from another one typed, so this is grounds to ask and never to pair or join paragraphs.
 */
export function sameFrame(a: Unit, b: Unit): boolean {
  if (a.kind !== b.kind) return false;
  const [x, y] = [charsIn(a), charsIn(b)];
  const short = Math.min(x.length, y.length);
  let head = 0, tail = 0;
  while (head < short && x[head] === y[head]) head++;
  while (tail < short - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  return head + tail >= Math.max(FRAME, FRAMED * Math.max(x.length, y.length));
}

/** A frame of FRAME characters has at least half of them at one end, so only paragraphs that share an end are compared. */
const endsOf = (u: Unit) => {
  const chars = charsIn(u);
  const end = (from: number) => chars.filter((_, i) => i >= from && i < from + FRAME / 2).join("");
  return [`^${end(0)}`, `$${end(Math.max(0, chars.length - FRAME / 2))}`];
};

/** How many paragraphs sharing one end are compared with a frame; past them a rewrite is not told, and the merge says merged as before. */
const FRAMES_COMPARED = 64;

/**
 * Takes, from the base paragraphs `among`, the first in the same frame as `of`: each is taken once. At most FRAMES_COMPARED are compared at each end,
 * so that a long list of one pattern is not read once per paragraph.
 */
export function framesAmong(base: readonly Unit[], among: readonly number[]): (of: Unit) => number | undefined {
  const ends = new Map<string, number[]>();
  for (const i of among) {
    for (const end of endsOf(base[i]!)) {
      const list = ends.get(end);
      if (list) list.push(i);
      else ends.set(end, [i]);
    }
  }
  return (of) => {
    for (const end of endsOf(of)) {
      const at = ends.get(end) ?? [];
      let found: number | undefined;
      for (let k = 0; found === undefined && k < at.length && k < FRAMES_COMPARED; k++) if (sameFrame(base[at[k]!]!, of)) found = at[k];
      if (found === undefined) continue;
      for (const its of endsOf(base[found]!)) {
        const list = ends.get(its)!;
        list.splice(list.indexOf(found), 1);
      }
      return found;
    }
    return undefined;
  };
}

/** How far from its own place a paragraph's earlier self is looked for whatever its words. */
const NEAR = 8;
/** A character pair more paragraphs than this hold does not point at any of them. */
const TELLING = 64;

const pairsIn = (u: Unit) => bigrams(u.key.replace(/\s+/g, "")).keys();

/**
 * For each paragraph of `now` that `base` does not have, the one of the base paragraphs `among` it is, edited: the most alike. Not every pair is
 * compared: those near where it stands, and those that share a pair few others hold.
 */
export function editedFrom(base: readonly Unit[], now: readonly Unit[], among: readonly number[]): Map<Unit, number> {
  const found = new Map<Unit, number>();
  if (!among.length) return found;
  const at = new Map(base.map((u, i) => [u.key, i]));
  const wanted = new Set(among);
  let holders: Map<string, number[]> | undefined;
  let place = 0; // where in the base the next new paragraph stands: after the last one that was there
  for (const unit of now) {
    const kept = at.get(unit.key);
    if (kept !== undefined) {
      place = kept + 1;
      continue;
    }
    if (!holders) {
      holders = new Map();
      for (const i of among) {
        for (const pair of pairsIn(base[i]!)) {
          const list = holders.get(pair);
          if (!list) holders.set(pair, [i]);
          else if (list.length <= TELLING) list.push(i);
        }
      }
    }
    const candidates = new Set<number>();
    for (let i = place - NEAR; i <= place + NEAR; i++) if (wanted.has(i)) candidates.add(i);
    for (const pair of pairsIn(unit)) {
      const list = holders.get(pair);
      if (list && list.length <= TELLING) for (const i of list) candidates.add(i);
    }
    let best = -1, score = 0;
    for (const i of candidates) {
      if (base[i]!.kind !== unit.kind) continue;
      const alike = unitDice(base[i]!, unit);
      if (alike >= SAME_EDITED && alike > score) [best, score] = [i, alike];
    }
    if (best >= 0) found.set(unit, best);
  }
  return found;
}
