import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { testResultsReporters } from "../../scripts/lib/testResultsReporter.mjs";
import { pinRunSeed } from "../../scripts/lib/testSeed.mjs";
import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";
const GUARD_TIMEOUT_SETUP = fileURLToPath(new URL("../../scripts/lib/guardTimeoutSetup.mjs", import.meta.url));

// One seed for the whole run, fresh unless PROPS_SEED is set, printed once; the workers inherit it (scripts/lib/testSeed.mjs).
pinRunSeed();

// Two workers and shuffled order, as in the markdown package.
export default defineConfig({
  // The @onden/* packages are read from source.
  resolve: { alias: workspaceSourceAliases() },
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
