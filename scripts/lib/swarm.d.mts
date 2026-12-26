import type fc from "fast-check";

export type SwarmOptions<K extends string> = { always?: readonly K[]; needs?: Partial<Record<K, readonly K[]>> };
export function swarmOn<K extends string>(kinds: readonly K[], draws: readonly number[], options?: SwarmOptions<K>): K[];
export function swarmArbitrary<K extends string>(fastCheck: typeof fc, kinds: readonly K[], options?: SwarmOptions<NoInfer<K>>): fc.Arbitrary<K[]>;
export type Tally = {
  hit(name: string, n?: number): void;
  count(name: string): number;
  table(required?: readonly string[]): string;
  assertTouched(required: readonly string[], replay: string): void;
};
export function createTally(title: string): Tally;
