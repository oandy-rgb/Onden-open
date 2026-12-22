import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { testResultsReporters } from "../../scripts/lib/testResultsReporter.mjs";
import { pinRunSeed } from "../../scripts/lib/testSeed.mjs";
const GUARD_TIMEOUT_SETUP = fileURLToPath(new URL("../../scripts/lib/guardTimeoutSetup.mjs", import.meta.url));

// One seed for the whole run, fresh unless PROPS_SEED is set, printed once; the workers inherit it (scripts/lib/testSeed.mjs).
pinRunSeed();

// Two workers and shuffled order, as in the markdown package.
export default defineConfig({
  resolve: {
    // @onden/markdown is read from source (its dist exists only in the backend image).
    alias: {
      "@onden/markdown/block-id": fileURLToPath(new URL("../markdown/src/blockId.ts", import.meta.url)),
      "@onden/markdown": fileURLToPath(new URL("../markdown/src/index.ts", import.meta.url)),
    },
  },
  esbuild: { jsx: "automatic" },
  test: {
    maxWorkers: 2,
    // ONDEN_TEST_RESULTS=<file> also writes the per-test results: the guard lane reads which test files were red (scripts/ci/guardTiers.mjs lane).
    reporters: ["default", new BareItFailsReporter(), ...testResultsReporters()],
    // Repo-scanning guards get a longer time limit (scripts/lib/guardTimeout.mjs).
    setupFiles: [GUARD_TIMEOUT_SETUP],
    sequence: { shuffle: { files: true, tests: true } },
  },
});
