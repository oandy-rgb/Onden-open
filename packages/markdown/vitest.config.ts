import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { testResultsReporters } from "../../scripts/lib/testResultsReporter.mjs";
import { pinRunSeed } from "../../scripts/lib/testSeed.mjs";
const GUARD_TIMEOUT_SETUP = fileURLToPath(new URL("../../scripts/lib/guardTimeoutSetup.mjs", import.meta.url));

// One seed for the whole run, fresh unless PROPS_SEED is set, printed once; the workers inherit it (scripts/lib/testSeed.mjs).
pinRunSeed();

// Two workers, as in the frontend and backend configs: vitest's default is one
// per core (16 here) on a 7 GB machine. Widen with --maxWorkers=N.
export default defineConfig({
  test: {
    // Fuzz suites run by `npm run test:fuzz` (vitest.fuzz.config.ts).
    exclude: ["**/node_modules/**", "**/dist/**", "**/*.fuzz.test.ts"],
    maxWorkers: 2,
    // ONDEN_TEST_RESULTS=<file> also writes the per-test results: the guard lane reads which test files were red (scripts/ci/guardTiers.mjs lane).
    reporters: ["default", new BareItFailsReporter(), ...testResultsReporters()],
    // Repo-scanning guards get a longer time limit (scripts/lib/guardTimeout.mjs).
    setupFiles: [GUARD_TIMEOUT_SETUP, "src/test/seedFastCheck.ts"],
    // Files and tests run shuffled; the seed is printed at the top of every
    // run. Rerun an order with --sequence.seed=<seed> (see the frontend config).
    sequence: { shuffle: { files: true, tests: true } },
  },
});
