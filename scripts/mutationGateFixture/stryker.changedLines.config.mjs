// The fixture package of scripts/mutationGate.selftest.mjs: the same shape as a real package's gate config.
export default {
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  vitest: { configFile: "vitest.config.ts" },
  mutate: [],
  coverageAnalysis: "perTest",
  incremental: false,
  inPlace: true,
  reporters: ["json"],
  jsonReporter: { fileName: "reports/mutation-changedLines/mutation.json" },
};
