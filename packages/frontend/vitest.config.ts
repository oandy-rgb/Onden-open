import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { SkipGateReporter } from "../../scripts/lib/skipGateReporter.mjs";
import { testResultsReporters } from "../../scripts/lib/testResultsReporter.mjs";
import { pinRunSeed } from "../../scripts/lib/testSeed.mjs";
import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";

pinRunSeed();

const GUARD_TIMEOUT_SETUP = fileURLToPath(new URL("../../scripts/lib/guardTimeoutSetup.mjs", import.meta.url));

const SKIP_GATE = new SkipGateReporter({ strict: "gated", isGated: (_file: string, text: string) => text.includes("process.env.DATABASE_URL") });

export default defineConfig({
  plugins: [react()],
  // The @onden/* packages are read from source.
  resolve: { alias: workspaceSourceAliases() },
  test: {
    // happy-dom starts several times faster than jsdom per test file, and per-file start-up, not the tests, was most
    // of a run (2026-11-08: the full suite 1052 s → 589 s with 4 workers). The files that need what only jsdom
    // emulates (focus order, selection, layout, pointer events) say so on their first line: // @vitest-environment jsdom.
    environment: "happy-dom",
    // CSS is empty in tests unless listed here: the print window style is read as text (lib/noteExportPrint.ts).
    css: { include: [/print-export\.css/] },
    globals: true,
    // A test file that needs Postgres (syncFaultSimulation.integration.property.test.ts) skips itself without a `_test`
    // DATABASE_URL; this fails the run for that instead of passing it, unless it was started as a no-database run
    // (`npm run test:no-db`). Details and modes: scripts/lib/skipGateReporter.mjs.
    // ONDEN_TEST_RESULTS=<file> also writes the per-test results (scripts/lib/testResultsReporter.mjs; CI uploads them).
    reporters: ["default", new BareItFailsReporter(), SKIP_GATE, ...testResultsReporters(SKIP_GATE)],
    // This machine has 16 cores and 7 GB RAM: vitest's default (one worker per
    // core) starts ~15 workers and two sessions running the suite at once used
    // 4 GB. Four workers peak near 2 GB (2026-11-08) and take about half the
    // time of two; beyond that the per-file start-up competes and gains little
    // (six: −12 % more for +0.5 GB). Narrow it for one run with --maxWorkers=N.
    maxWorkers: 4,
    // Tests must not depend on order: files and the tests in each file run
    // shuffled. vitest prints the seed at the top of every run ("Running
    // tests with seed …"); rerun that order with --sequence.seed=<seed>, or
    // turn shuffling off for one run with --sequence.shuffle=false.
    sequence: { shuffle: { files: true, tests: true } },
    // Only unit tests under src/. The e2e/ Playwright specs (*.spec.ts) import
    // @playwright/test and must NOT be swept into vitest (they fail to load).
    include: ["src/**/*.{test,spec}.{ts,tsx}"],
    // *.fuzz.test.ts run by `npm run test:fuzz` (vitest.fuzz.config.ts).
    exclude: ["e2e/**", "node_modules/**", "dist/**", "src/**/*.fuzz.test.{ts,tsx}"],
    setupFiles: ["./src/test/setup.ts", GUARD_TIMEOUT_SETUP],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/test/**", "src/pages/**", "src/env.d.ts"],
    },
  },
});
