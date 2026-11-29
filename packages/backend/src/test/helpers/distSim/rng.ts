/** Small deterministic generator (mulberry32): the seed alone reproduces a run. */
export type Rng = { next(): number; int(n: number): number; pick<T>(xs: readonly T[]): T; chance(p: number): boolean };
export function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, int: (n) => Math.floor(next() * n), pick: (xs) => xs[Math.floor(next() * xs.length)]!, chance: (p) => next() < p };
}

/**
 * Rows read back from a database, in an order the seed alone decides, for a seeded choice to pick from: sorted by `keyOf`, a key the run itself
 * decided (a name the world or the generator wrote, such as a note's title or a feed's title, or an id the generator made from its rng), compared
 * as code units so Postgres and PGlite agree. Never an id the server or `randomUUID` made: then one seed picks different rows on two runs, and a red
 * seed cannot be replayed or pinned. Two rows with one key are refused, since nothing the seed decided tells them apart.
 *
 *   const tag = rng.pick(inSeedOrder(tagRows, (t) => t.title));
 */
export function inSeedOrder<T>(rows: readonly T[], keyOf: (row: T) => string): T[] {
  const keyed = rows.map((row) => ({ row, key: keyOf(row) })).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  for (let i = 1; i < keyed.length; i++) {
    if (keyed[i]!.key === keyed[i - 1]!.key) throw new Error(`two rows share the key ${JSON.stringify(keyed[i]!.key)}: a seeded choice cannot tell them apart`);
  }
  return keyed.map((k) => k.row);
}
