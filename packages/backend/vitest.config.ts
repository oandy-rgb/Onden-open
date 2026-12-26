import { BareItFailsReporter } from "../../scripts/lib/bareItFailsReporter.mjs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { SkipGateReporter } from "../../scripts/lib/skipGateReporter.mjs";
import { testResultsReporters } from "../../scripts/lib/testResultsReporter.mjs";
import { pinRunSeed } from "../../scripts/lib/testSeed.mjs";
import { LongestFirstSequencer } from "./src/test/helpers/longestFirstSequencer";
import { PGLITE_SKIPS, POSTGRES_SKIPS } from "./src/test/helpers/pgliteSkipList";
import { testWorkers } from "./src/test/helpers/workerDatabase";
import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";

pinRunSeed();

const WORKERS = testWorkers();

const GUARD_TIMEOUT_SETUP = fileURLToPath(new URL("../../scripts/lib/guardTimeoutSetup.mjs", import.meta.url));

// Ends every run with how many tests ran and how many skipped, and fails it when DB-gated tests (or, on PGlite,
// anything) skipped without the run being an explicit no-database run: `npm run test:no-db`. The modes, and the
// skip lists a driver may use, are in scripts/lib/skipGateReporter.mjs and src/test/helpers/pgliteSkipList.ts.
const SKIP_GATE = new SkipGateReporter({
  strict: "all",
  // A test file is DB-gated when it names one of the gates (helpers/testDatabase.ts, helpers/pgliteSkips.ts).
  isGated: (_file: string, text: string) => /\bisTestDb\b|\bisTestDatabase\(|process\.env\.DATABASE_URL|\bdbName\b|\bdbDriver\b|\bONDEN_DB_DRIVER\b|\bneeds(SecondConnection|PostgresServer|Pgroonga)\b/.test(text),
  expected: { pglite: PGLITE_SKIPS, postgres: POSTGRES_SKIPS },
});

// Limit vitest discovery to src/. Without this, compiled JS under dist/test/
// gets picked up alongside the source TS, causing duplicate (and stale)
// test runs against an out-of-date snapshot of the codebase.
export default defineConfig({
  // The @onden/* packages are read from source.
  resolve: { alias: workspaceSourceAliases() },
  test: {
    include: ["src/**/*.test.ts"],
    // *.fuzz.test.ts run by `npm run test:fuzz` (vitest.fuzz.config.ts); *.lean.test.ts by `npm run test:lean`
    // (vitest.lean.config.ts: they need the Lean model's executable, built only in CI's weekly job); *.longrun.test.ts by
    // `npm run test:longrun` (vitest.longrun.config.ts: minutes of writes, run weekly by `npm run bench`).
    exclude: ["dist/**", "node_modules/**", "src/**/*.fuzz.test.ts", "src/**/*.lean.test.ts", "src/**/*.longrun.test.ts"],
    // Integration files write to their database and leave their rows behind, so two files never run on one database at the
    // same time. On a real Postgres each worker has a database and a working directory of its own and several files run at
    // once (src/test/helpers/workerDatabase.ts; ONDEN_TEST_WORKERS=1 for one at a time). PGlite and a run without a
    // database stay one file at a time.
    fileParallelism: WORKERS > 1,
    // Order-independent by contract: files and the tests inside each file run
    // in a random order every run. The seed is printed at the start of the run
    // (src/test/globalSetup.ts); `--sequence.seed=<n>` replays that order.
    // With several workers the long files start first (helpers/longestFirstSequencer.ts).
    sequence: { shuffle: { files: true, tests: true }, ...(WORKERS > 1 ? { sequencer: LongestFirstSequencer } : {}) },
    // Rebuilds the one shared test database from db/schema.sql (keep it with
    // ONDEN_TEST_DB_KEEP=1) and prints the shuffle seed.
    globalSetup: ["src/test/globalSetup.ts"],
    // ONDEN_TEST_RESULTS=<file> also writes the per-test results (scripts/lib/testResultsReporter.mjs; CI uploads them).
    reporters: ["default", new BareItFailsReporter(), SKIP_GATE, ...testResultsReporters(SKIP_GATE)],
    // Report-only: ONDEN_REPORT_CORE_WRITES=<file> lists core writes outside mutate()/withEventTransaction().
    // stampedEndingSetup.ts: every bundle, join and unit merge a test makes is recorded for the ending every such test has (src/test/helpers/stampedEnding.ts).
    setupFiles: ["src/test/workerSetup.ts", "src/test/reportCoreWrites.ts", "src/test/stampedEndingSetup.ts", GUARD_TIMEOUT_SETUP, "src/test/dbDefinitionsGuard.ts", "src/test/seedFastCheck.ts"],
    // Without fileParallelism vitest runs one file whatever this says.
    maxWorkers: WORKERS > 1 ? WORKERS : 2,
    // A time limit is there to catch a test that hangs, not to measure speed. On a hosted 2-core runner with a real
    // Postgres (fsync on every commit) ordinary integration tests passed 5 s: four or five different ones each run
    // on 2026-11-15, never the same set. CI gets room; a laptop keeps the default so a slow test is still seen.
    // Files that run at once share the machine's cores, so the same test takes longer by up to that many times: with
    // several workers both limits, a laptop's too, are multiplied by their number.
    testTimeout: (process.env.CI ? 30_000 : 5_000) * WORKERS,
    hookTimeout: (process.env.CI ? 60_000 : 10_000) * WORKERS,
    // Integration files register several users against one app; the deployed
    // default (first account only) would refuse the second (see auth.ts).
    env: { ONDEN_SIGNUP: "open", ONDEN_FORBID_POOL_QUERY_IN_TRANSACTION: "1", ONDEN_FORBID_UNSTAMPED_WRITES: "1" },
  },
});
