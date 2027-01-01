// Run count, seed and known-case switch of the randomized tests: one source for every package
// (scripts/lib/testSeed.mjs, where the variables are listed), re-exported here so a test imports it from its own package;
// plus `check`/`checkAsync`, fc.assert with that seed whose failure names the seed to replay, e.g.
//   PROPS_SEED=123 PROPS_RUNS=5000 npm -w packages/backend exec vitest -- run src/test/properties/bodyMerge.property.test.ts

import fc from "fast-check";

import { PROPS_RUNS, PROPS_SEED } from "../../../../../scripts/lib/testSeed.mjs";

export { INCLUDE_KNOWN, PROPS_RUNS, PROPS_SEED, dailyOr, fixedCase, knownClassSeed, seedFrom } from "../../../../../scripts/lib/testSeed.mjs";
// Swarm testing and its tally (which operations a run has on, and what the runs reached): scripts/lib/swarm.mjs.
export { createTally, swarmArbitrary, swarmOn, type Tally } from "../../../../../scripts/lib/swarm.mjs";

/** A listed known-class seed is not PROPS_SEED: PROPS_ALL_FRESH=1 makes the listed test take PROPS_SEED, so the replay works for both. */
function withReplay(error: unknown, runs: number, seed: number): Error {
  const detail = error instanceof Error ? error.message : String(error);
  const how = seed === PROPS_SEED ? `PROPS_SEED=${seed}` : `PROPS_ALL_FRESH=1 PROPS_SEED=${seed}`;
  return new Error(`${detail}\n\nreplay: ${how} PROPS_RUNS=${runs}`, { cause: error });
}

/** fc.assert with the run's seed (or a listed known-class seed, `knownClassSeed(…)`) and run count; failures name the seed to replay. */
export function check<T>(property: fc.IProperty<T>, maxRuns = Infinity, seed = PROPS_SEED): void {
  const runs = Math.min(PROPS_RUNS, maxRuns);
  try {
    fc.assert(property, { seed, numRuns: runs });
  } catch (error) {
    throw withReplay(error, runs, seed);
  }
}

/** What failed, with the two values of an `expect` in full (its message cuts long ones short). */
function failureText(error: unknown): string {
  const { expected, actual } = (error ?? {}) as { expected?: unknown; actual?: unknown };
  return expected === undefined && actual === undefined ? String(error) : `${String(error)}\nexpected: ${fc.stringify(expected)}\nactual:   ${fc.stringify(actual)}`;
}

/** `check` for async properties; `maxRuns` caps slow (database) properties. */
export async function checkAsync<T>(property: fc.IAsyncProperty<T>, maxRuns = Infinity, seed = PROPS_SEED): Promise<void> {
  const runs = Math.min(PROPS_RUNS, maxRuns);
  try {
    // The first failing case is printed before it is made smaller: that can take longer than the test may, and a test that runs out of time says nothing.
    const first = await fc.check(property, { seed, numRuns: runs, endOnFailure: true });
    if (!first.failed) return;
    console.error(`first failing case, not yet made smaller (PROPS_SEED=${seed}, path ${first.counterexamplePath}):\n${fc.stringify(first.counterexample)}\n${failureText(first.errorInstance)}`);
    await fc.assert(property, { seed, numRuns: runs, path: first.counterexamplePath! });
  } catch (error) {
    throw withReplay(error, runs, seed);
  }
}
