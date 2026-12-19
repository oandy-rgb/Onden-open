// Run count and seed for the randomized property tests (src/test/properties).
// The same two variables, read once, in packages/backend/src/test/helpers/propsConfig.ts:
//
//   PROPS_RUNS  runs per property (default 200)
//   PROPS_SEED  fast-check seed (default fixed, so a merge run is deterministic)
//
// The nightly run sets a fresh PROPS_SEED; a failure prints fast-check's seed
// and shrunk counterexample, replay with the same two variables.

export { PROPS_RUNS, PROPS_SEED } from "../../../../backend/src/test/helpers/propsConfig";
