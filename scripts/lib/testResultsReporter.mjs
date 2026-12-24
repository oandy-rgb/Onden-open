// Per-test results of a vitest run, for the merge gate's known-red list (docs/architecture/proposals/known-red-on-main-2026-12-03.md §2.4).
// Off unless ONDEN_TEST_RESULTS names a file: then the run also writes vitest's JSON report there, with one more field, `onden`,
// for what the report itself does not show and a red run may only be let through without:
//   unhandledErrors   errors outside any test (vitest prints them and fails the run; the JSON has no test for them)
//   unexpectedSkips   the skip gate's findings (scripts/lib/skipGateReporter.mjs). It fails a run only when every test passed,
//                     so in a red run they would otherwise stay unseen.
//   reason            vitest's end reason: "passed", "failed" or "interrupted"
//   seeds, db         PROPS_SEED, vitest's order seed and the kind of database (pglite, postgres, none): what the replay on the
//                     merge base needs (scripts/ci/mainsOwn.mjs)
//   runId, sha        GITHUB_RUN_ID and GITHUB_SHA of the run that wrote it (null outside Actions): knownRed.mjs fresh reads only the
//                     results of its own run and commit, never a reused run's
// Readers: scripts/ci/knownRedLib.mjs (the list's checks) and the merge gate. CI uploads the files as artifacts (ci.yml).
import { JsonReporter } from "vitest/node";

export const RESULTS_ENV = "ONDEN_TEST_RESULTS";

export class TestResultsReporter extends JsonReporter {
  /** @param {string} outputFile @param {{ problems?: string[] } | undefined} skipGate */
  constructor(outputFile, skipGate) {
    super({ outputFile });
    this.skipGate = skipGate;
    this.onden = null;
  }

  // Listed after the skip gate in `reporters`: vitest calls each reporter's hook in order, and the skip gate's is synchronous,
  // so its findings are there when this one runs.
  onTestRunEnd(testModules, unhandledErrors = [], reason = "passed") {
    this.onden = { reason, unhandledErrors: unhandledErrors.length, unexpectedSkips: this.skipGate?.problems?.length ?? 0,
      runId: process.env.GITHUB_RUN_ID ?? null, sha: process.env.GITHUB_SHA ?? null,
      seeds: { props: Number(process.env.PROPS_SEED) || null, order: this.ctx?.config?.sequence?.seed ?? null },
      db: process.env.ONDEN_DB_DRIVER === "pglite" ? "pglite" : process.env.DATABASE_URL ? "postgres" : "none" };
    return super.onTestRunEnd(testModules);
  }

  writeReport(report) {
    const parsed = JSON.parse(report);
    delete parsed.coverageMap;
    parsed.onden = this.onden;
    return super.writeReport(JSON.stringify(parsed));
  }
}

/**
 * The reporters to append to a vitest config: none, or the results writer when ONDEN_TEST_RESULTS is set.
 *   reporters: ["default", skipGate, ...testResultsReporters(skipGate)]
 */
export function testResultsReporters(skipGate) {
  const file = process.env[RESULTS_ENV];
  return file ? [new TestResultsReporter(file, skipGate)] : [];
}
