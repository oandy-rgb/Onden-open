// The Stryker config of the changed-lines mutation gate (scripts/mutationGate.mjs, docs/agents/testing.md).
// No `mutate` list on purpose: the gate passes `--mutate file:from-to` for the lines a branch changed in the hot files
// (scripts/mutation-hot-files.json). A surviving mutant on a changed line is what fails the job, not a score.
import base from "./stryker.config.mjs";

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  ...base,
  vitest: { configFile: "vitest.mutation.changedLines.config.ts" },
  mutate: [],
  coverageAnalysis: "perTest",
  concurrency: 4,
  timeoutMS: 10000, // the same allowance as the other two packages (packages/backend/stryker.changedLines.config.mjs)
  // fresh run each time: the gate's answer must not depend on an earlier incremental file
  incremental: false,
  reporters: ["clear-text", "json"],
  jsonReporter: { fileName: "reports/mutation-changedLines/mutation.json" },
};
