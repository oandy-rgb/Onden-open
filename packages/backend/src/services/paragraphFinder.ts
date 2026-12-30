// Finds, among many paragraphs, the few that can be a given one, so that "keep both" does not compare every paragraph with every other. PURE.
// It answers exactly what a scan of all of them answers: a list is passed over only when it cannot hold an answer.
//
//   holding(words)     the paragraphs whose text has `words`
//   within(text)       the paragraphs whose own words `text` has
//   alike(unit, dice)  the paragraphs at least `dice` (over 0) alike `unit` by character pairs
//
// How: a text that holds another has all its character pairs, and two paragraphs at least `dice` alike share so many pairs that one of the rarest few of
// either is among them.
import { bigrams } from "@onden/markdown";
import { unitDice, type Unit } from "./eventLog/index.js";

/** A paragraph to be found: its whole text, the same without the list mark, and the unit it is compared by (its first). */
export type Findable = { text: string; words: string; unit: Unit };

const pairsOf = (text: string) => bigrams(text.replace(/\s+/g, ""));

/** Which items have each character pair, and those pairs rarest first. */
function indexOf(pairs: ReadonlyArray<Map<string, number>>) {
  const holders = new Map<string, number[]>();
  pairs.forEach((own, i) => { for (const pair of own.keys()) listed(holders, pair, i); });
  const holdersOf = (pair: string) => holders.get(pair) ?? [];
  return { holdersOf, rarest: (own: Iterable<string>) => [...own].sort((a, b) => holdersOf(a).length - holdersOf(b).length) };
}

function listed<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function finderOf(items: readonly Findable[]) {
  const whole = indexOf(items.map(({ text }) => pairsOf(text))), first = indexOf(items.map(({ unit }) => pairsOf(unit.key)));
  const all = items.map((_, i) => i);
  // each under the rarest pair of its words; those too short to have one are always compared
  const under = new Map<string, number[]>(), short: number[] = [];
  items.forEach(({ words }, i) => {
    const [pair] = whole.rarest(pairsOf(words).keys());
    if (pair === undefined) short.push(i);
    else listed(under, pair, i);
  });
  return {
    holding(words: string): number[] {
      const [pair] = whole.rarest(pairsOf(words).keys());
      return (pair === undefined ? all : whole.holdersOf(pair)).filter((i) => items[i]!.text.includes(words));
    },
    within(text: string): number[] {
      const found = [...short, ...[...pairsOf(text).keys()].flatMap((pair) => under.get(pair) ?? [])];
      return found.filter((i) => items[i]!.words && text.includes(items[i]!.words)).sort((a, b) => a - b);
    },
    alike(unit: Unit, dice: number): number[] {
      const own = pairsOf(unit.key), total = [...own.values()].reduce((n, k) => n + k, 0);
      let found: number[] = all;
      if (total > 0) {
        // 2·shared / (total + theirs) ≥ dice with shared ≤ theirs: shared is at least this, and one of the pairs past `total - needed` is shared
        const needed = (total * dice) / (2 - dice) - 1e-9, seen = new Set<number>();
        let passed = 0;
        for (const pair of first.rarest(own.keys())) {
          for (const i of first.holdersOf(pair)) seen.add(i);
          passed += own.get(pair)!;
          if (passed > total - needed) break;
        }
        found = [...seen];
      }
      return found.filter((i) => unitDice(unit, items[i]!.unit) >= dice);
    },
  };
}
