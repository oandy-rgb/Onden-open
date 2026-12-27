// The Stryker config of the changed-lines mutation gate (scripts/mutationGate.mjs, docs/agents/testing.md).
// It has no `mutate` list on purpose: the gate passes `--mutate file:from-to` for the lines a branch changed in the hot
// files (scripts/mutation-hot-files.json). Not a score: a surviving mutant on a changed line is what fails the job.
//
//   npx stryker run stryker.changedLines.config.mjs --mutate src/spine/stampedMerge/unit.ts:10-20
import base from "./stryker.config.mjs";

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  ...base,
  vitest: { configFile: "vitest.mutation.changedLines.config.ts" },
  mutate: [],
  concurrency: 4,
  // fresh run each time: the gate's answer must not depend on an earlier incremental file
  incremental: false,
  reporters: ["clear-text", "json"],
  jsonReporter: { fileName: "reports/mutation-changedLines/mutation.json" },
  // What a mutant gets on top of timeoutFactor × its tests' own time. A mutant that loops costs this whole wait, and there were
  // dozens of them in one branch's diff: at 60 s they alone filled the job's 15 minutes.
  timeoutMS: 10000,
};
