// The Stryker config of the changed-lines mutation gate (scripts/mutationGate.mjs, docs/agents/testing.md).
// No `mutate` list on purpose: the gate passes `--mutate file:from-to` for the lines a branch changed in the hot files
// (scripts/mutation-hot-files.json). A surviving mutant on a changed line is what fails the job, not a score.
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
  timeoutMS: 10000,
};
