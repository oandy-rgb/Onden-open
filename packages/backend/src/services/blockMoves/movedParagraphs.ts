// Which paragraphs a save moved, read from the two texts alone, for a save that carries no record (proposal §4.2 step 2).
//
//   movedParagraphs(splitUnits(base).units, splitUnits(side).units) -> [base index, side index][], in base order
//
// Only a paragraph found exactly once in each text can be told to have moved: a repeated or an edited one never is. Of
// those, the longest run that kept its order stayed; the rest moved. Among equally long runs the one kept is the one
// whose last paragraph comes latest in the base, then the one before it, and so on. n log n in the paragraph count.

import type { Unit } from "../eventLog/index.js";

/** Where each paragraph that occurs once is. */
function placesOfSingles(units: readonly Unit[]): Map<string, number> {
  const places = new Map<string, number>(); // -1: repeated
  units.forEach((u, i) => places.set(u.key, places.has(u.key) ? -1 : i));
  for (const [key, i] of places) if (i < 0) places.delete(key);
  return places;
}

export function movedParagraphs(base: readonly Unit[], side: readonly Unit[]): Array<[number, number]> {
  const inBase = placesOfSingles(base), inSide = placesOfSingles(side);
  const pairs: Array<[number, number]> = [];
  for (const [key, i] of inBase) {
    const j = inSide.get(key);
    if (j !== undefined) pairs.push([i, j]);
  }
  pairs.sort((a, b) => a[0] - b[0]);
  // Longest increasing run of side places: tails[l] ends the run of length l + 1 that ends lowest.
  const tails: number[] = [];
  const before = pairs.map(() => -1);
  pairs.forEach(([, j], k) => {
    let low = 0, high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[tails[mid]!]![1] < j) low = mid + 1;
      else high = mid;
    }
    before[k] = low > 0 ? tails[low - 1]! : -1;
    tails[low] = k;
  });
  const stayed = new Set<number>();
  for (let k = tails.at(-1) ?? -1; k >= 0; k = before[k]!) stayed.add(k);
  return pairs.filter((_, k) => !stayed.has(k));
}
