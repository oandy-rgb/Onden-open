// Whether two paragraphs are one paragraph, edited: the one definition, for this merge and for whatever else tells a moved paragraph.
import { bigrams } from "@onden/markdown";
import { unitDice, type Unit } from "../eventLog/index.js";

const SAME_EDITED = 0.65;

/** The same kind of block, and Dice over character pairs of at least SAME_EDITED. */
export const sameParagraph = (a: Unit, b: Unit): boolean => a.kind === b.kind && unitDice(a, b) >= SAME_EDITED;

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
