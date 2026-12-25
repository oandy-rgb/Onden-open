// What the texts alone say is wrong with a paragraph merge's answer. It reads nothing of how compose.ts paired paragraphs, so a pairing that is
// wrong cannot also pass here.
import type { Unit } from "../eventLog/index.js";

export const tally = <T>(xs: Iterable<T>): Map<T, number> => {
  const counts = new Map<T, number>();
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1);
  return counts;
};
export const keyCounts = (units: readonly Unit[]) => tally(units.map((u) => u.key));

const counted = (units: readonly Unit[], what: RegExp) => tally(units.flatMap((u) => u.key.match(what) ?? []));

/** Letters, digits and symbols, one by one: finer than words, since a cut may go through one. */
export const marks = (units: readonly Unit[]) => counted(units, /[\p{L}\p{N}\p{S}]/gu);
/** Runs of letters and digits, and each symbol: a word put twice is seen here when the deletion of another word hides its letters in marks. */
const words = (units: readonly Unit[]) => counted(units, /[\p{L}\p{N}]+|\p{S}/gu);

/**
 * Whether `merged` (what is shown) over `base` and the differing versions `sides` is wrong whatever was meant. `offered`: what the conflicts hold
 * beside what is shown, null for an answer that would be said merged (a conflict may offer nothing: the other side removed the paragraph).
 *  - a paragraph every side holds is shown less often than all of them hold it;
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
      if ((shown.get(key) ?? 0) < Math.min(n, ...held.map((o) => o.get(key) ?? 0))) return true;
    }
  }
  return offered === null && [marks, words].some((count) => {
    const before = count(base);
    const gained = new Map<string, number>();
    for (const side of sides) for (const [one, n] of count(side)) {
      const more = n - (before.get(one) ?? 0);
      if (more > 0) gained.set(one, (gained.get(one) ?? 0) + more);
    }
    return [...count(merged)].some(([one, n]) => n > (before.get(one) ?? 0) + (gained.get(one) ?? 0));
  });
}
