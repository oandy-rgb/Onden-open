// Run count, seed and known-case switch of the randomized tests: one source for every package
// (scripts/lib/testSeed.mjs, where the variables are listed). Re-exported here so a test imports it from its own package.
export { INCLUDE_KNOWN, PROPS_RUNS, PROPS_SEED, fixedCase, knownClassSeed, seedFrom } from "../../../../../scripts/lib/testSeed.mjs";
// Swarm testing and its tally (which operations a run has on, and what the runs reached): scripts/lib/swarm.mjs.
export { createTally, swarmArbitrary } from "../../../../../scripts/lib/swarm.mjs";
