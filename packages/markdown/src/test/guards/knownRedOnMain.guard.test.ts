// The known-red list (scripts/ci/known-red-on-main.json) and what feeds it: the guard lane's check of each entry, the rule that a
// listed test green on main must go, the area an entry covers, and the per-test results ci.yml writes and uploads. Each rule has
// its negative control here: an entry that breaks it must be refused (take the check out of knownRedLib.mjs and that case goes red).
// Design: docs/architecture/proposals/known-red-on-main-2026-12-03.md.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  KNOWN_RED_FILE, POSTGRES_SHARDS, ciResultsProblems, entryArea, expiredEntries, freshStatus, judgeRedRun, normalizeSeeds, parseList, postgresShardProblems, unitShardProblems, replayCwd, runReplays, sameRun,
  stillListedButPassed, taipeiToday, testArea, touched, validateList,
} from "../../../../../scripts/ci/knownRedLib.mjs";
import { fixedCase } from "../../../../../scripts/lib/testSeed.mjs";
import { RESULTS_ENV, TestResultsReporter, testResultsReporters } from "../../../../../scripts/lib/testResultsReporter.mjs";

const root = join(import.meta.dirname, "../../../../..");
const ORDER = fixedCase(7, "an order seed as vitest's config holds it, to see the report record it");
const TEST = "packages/backend/src/test/properties/localDayAgreement.property.integration.test.ts > calendar day: SQL = JS = frontend > S1";
const good = {
  test: TEST,
  jobs: ["Backend — real Postgres"],
  issue: "https://github.com/oandy-rgb/Onden/issues/2286",
  area: ["packages/backend/src/localDay.ts"],
  signature: "expected \\{ sqlDay: '2027-03-1\\d'",
  evidence: "main 上重放：`PROPS_SEED=20261023 PROPS_RUNS=200 npx vitest run src/test/properties/localDayAgreement.property.integration.test.ts` → 同一個反例紅",
  added: "2026-12-02",
  until: "2026-12-09",
};
const without = (field: string) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== field));
const check = (entries: object[], base: object[] = []) => validateList(entries, { base, today: "2026-12-03", exists: () => true });

describe("the list's entries (guard lane: node scripts/ci/knownRed.mjs check)", () => {
  it("a complete entry within its term is valid, and so is the list on this branch", () => {
    expect(check([good])).toEqual([]);
    const entries = parseList(readFileSync(join(root, KNOWN_RED_FILE), "utf8"));
    expect(validateList(entries, { today: taipeiToday(), exists: (p: string) => { try { readFileSync(join(root, p)); return true; } catch { return false; } } })).toEqual([]);
  });

  it("every entry needs an issue of this repository, a signature that is a regular expression, and evidence from main", () => {
    expect(check([without("issue")]).join()).toMatch(/缺 issue/);
    expect(check([{ ...good, issue: "https://github.com/someone/else/issues/1" }]).join()).toMatch(/issue 要是本 repo/);
    expect(check([{ ...good, signature: "" }]).join()).toMatch(/signature 要是/);
    expect(check([{ ...good, signature: "(unclosed" }]).join()).toMatch(/不是有效的正規表示式/);
    expect(check([{ ...good, evidence: "" }]).join()).toMatch(/evidence 要證明/);
    for (const f of ["signature", "evidence", "area", "jobs", "until"]) expect(check([without(f)]).join()).toMatch(new RegExp(`缺 ${f}`));
    expect(check([{ ...good, evidence: "我看過，跟這班車無關" }]).join()).toMatch(/evidence 要證明/);
    expect(check([{ ...good, evidence: "https://github.com/oandy-rgb/Onden-open/actions/runs/46841169509 main 上也紅" }])).toEqual([]);
  });

  it("names a test the way vitest prints it, in a required job that has per-test results", () => {
    expect(check([{ ...good, test: "localDayAgreement" }]).join()).toMatch(/檔案路徑 > 測試名稱/);
    expect(validateList([good], { today: "2026-12-03", exists: () => false }).join()).toMatch(/測試檔 .* 不存在/);
    expect(check([{ ...good, jobs: ["Guard lane"] }]).join()).toMatch(/不是有逐則結果的必跑工作/);
    expect(check([{ ...good, jobs: [] }]).join()).toMatch(/jobs 要列出/);
    expect(check([{ ...good, jobs: ["Backend — real Postgres (4/12)"] }])).toEqual([]);
    // The job names of the four-shard days, and a shard that does not exist, name no required job.
    expect(check([{ ...good, jobs: ["Backend — real Postgres (4/4)"] }]).join()).toMatch(/不是有逐則結果的必跑工作/);
    expect(check([{ ...good, jobs: ["Backend — real Postgres (13/12)"] }]).join()).toMatch(/不是有逐則結果的必跑工作/);
    expect(check([good, good]).join()).toMatch(/列了兩次/);
  });

  it("ends at most 7 days after it was added; one extension, with the owner's link, adds 7 more", () => {
    expect(check([{ ...good, until: "2026-12-10" }]).join()).toMatch(/until 最多是 added 加 7 天/);
    expect(check([{ ...good, until: "2026-12-01" }]).join()).toMatch(/早於 added/);
    expect(check([{ ...good, added: "2026-12-04", until: "2026-12-05" }]).join()).toMatch(/在今天 2026-12-03 之後/);
    const extended = { ...good, until: "2026-12-16", extended: "https://github.com/oandy-rgb/Onden/issues/2286#issuecomment-1" };
    expect(check([extended], [good])).toEqual([]);
    expect(check([{ ...extended, extended: "擁有者口頭同意" }], [good]).join()).toMatch(/extended 要是擁有者同意延期的連結/);
    expect(check([{ ...extended, until: "2026-12-17" }], [good]).join()).toMatch(/延期一次最多到/);
  });

  it("compared with main's copy: the added date cannot move, and an extended entry cannot be extended again", () => {
    expect(check([{ ...good, added: "2026-12-03", until: "2026-12-10" }], [good]).join()).toMatch(/added 不能改/);
    const once = { ...good, until: "2026-12-12", extended: "https://github.com/oandy-rgb/Onden/issues/2286#issuecomment-1" };
    expect(check([{ ...once, until: "2026-12-16" }], [once]).join()).toMatch(/已經延期過一次/);
    expect(check([{ ...once, extended: "https://github.com/oandy-rgb/Onden/issues/2286#issuecomment-2" }], [once]).join()).toMatch(/已經延期過一次/);
    expect(check([once], [once])).toEqual([]);
  });

  it("holds at most 5 entries", () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => ({ ...good, test: `${TEST}${n}` }));
    expect(check(six).join()).toMatch(/最多 5 筆/);
    expect(check(six.slice(0, 5))).toEqual([]);
  });

  it("refuses a field it does not know and a file that is not the list", () => {
    expect(check([{ ...good, reason: "unrelated" }]).join()).toMatch(/不認得的欄位 reason/);
    expect(() => parseList("[]")).toThrow(/entries/);
    expect(() => parseList("{")).toThrow(/不是有效的 JSON/);
  });
});

const report = (tests: { file: string; titles: string[]; status: string; messages?: string[] }[]) => ({
  testResults: tests.map((t) => ({
    name: `/home/runner/work/Onden-open/Onden-open/${t.file}`,
    assertionResults: [{ ancestorTitles: t.titles.slice(0, -1), title: t.titles.at(-1), status: t.status, failureMessages: t.messages ?? [] }],
  })),
});
const [file, ...titles] = TEST.split(" > ");

describe("a listed test green on main must go (ci.yml known-red-fresh: node scripts/ci/knownRed.mjs fresh)", () => {
  it("asks to delete an entry whose test passed, and only that", () => {
    expect(stillListedButPassed([good], [report([{ file, titles, status: "passed" }])]).join()).toMatch(/刪掉/);
    expect(stillListedButPassed([good], [report([{ file, titles, status: "failed" }])])).toEqual([]);
    expect(stillListedButPassed([good], [report([{ file: "packages/x/other.test.ts", titles: ["t"], status: "passed" }])])).toEqual([]);
    // Passed in one shard's report and failed in another's (one test file, two runs): still red.
    expect(stillListedButPassed([good], [report([{ file, titles, status: "passed" }]), report([{ file, titles, status: "failed" }])])).toEqual([]);
  });
});

describe("the area an entry covers (proposal §6.2)", () => {
  const files: Record<string, string> = {
    "packages/backend/package.json": "{}",
    "packages/markdown/package.json": JSON.stringify({ exports: { ".": { types: "./src/index.ts" }, "./slug": { types: "./src/slug.ts" } } }),
    "packages/backend/vitest.config.ts": 'export default { test: { setupFiles: ["src/test/setup.ts"], globalSetup: ["src/test/globalSetup.ts"] } };',
    "packages/backend/src/test/setup.ts": 'import "./helpers/fromSetup.js";',
    "packages/backend/src/test/helpers/fromSetup.ts": "",
    "packages/backend/src/test/globalSetup.ts": "",
    "packages/backend/src/test/a.test.ts": 'import { day } from "../localDay.js";\nimport { slug } from "@onden/markdown/slug";\nimport { h } from "./helpers/shared.js";\nconst lib = await import(resolve(here, "../../../frontend/src/lib/localDate.ts"));',
    "packages/backend/src/localDay.ts": 'import { offset } from "./tz/offset";',
    "packages/backend/src/tz/offset.ts": "",
    "packages/backend/src/test/helpers/shared.ts": "",
    "packages/backend/src/test/helpers/unused.ts": "",
    "packages/markdown/src/slug.ts": "",
    "packages/frontend/src/lib/localDate.ts": "",
    "packages/frontend/src/lib/other.ts": "",
  };
  const tree = { has: (p: string) => p in files, read: (p: string) => files[p] ?? null };

  it("is the test file's import closure, its package's setup files, and for a database test the migrations and schema.sql", () => {
    const area = testArea("packages/backend/src/test/a.test.ts", tree);
    for (const f of ["packages/backend/src/localDay.ts", "packages/backend/src/tz/offset.ts", "packages/markdown/src/slug.ts",
      "packages/backend/src/test/helpers/shared.ts", "packages/backend/src/test/setup.ts", "packages/backend/src/test/helpers/fromSetup.ts",
      "packages/backend/src/test/globalSetup.ts", "packages/frontend/src/lib/localDate.ts", "packages/backend/db/schema.sql", "package-lock.json"]) {
      expect(area.files, f).toContain(f);
    }
    expect(area.prefixes).toContain("packages/backend/db/migrations/");
    expect(area.files).not.toContain("packages/backend/src/test/helpers/unused.ts");
    expect(area.files).not.toContain("packages/frontend/src/lib/other.ts");
  });

  it("a change touches it through a transitive import, a migration, a shared helper or a file the issue names; anything else does not", () => {
    const area = entryArea({ test: "packages/backend/src/test/a.test.ts > t", area: ["packages/frontend/src/lib/other.ts"] }, tree);
    expect(touched(area, ["packages/backend/src/tz/offset.ts"])).toEqual(["packages/backend/src/tz/offset.ts"]);
    expect(touched(area, ["packages/backend/db/migrations/300_x.sql"])).toHaveLength(1);
    expect(touched(area, ["packages/backend/src/test/helpers/shared.ts"])).toHaveLength(1);
    expect(touched(area, ["packages/frontend/src/lib/other.ts"])).toHaveLength(1);
    expect(touched(area, ["packages/backend/src/test/helpers/unused.ts", "docs/deploy-log.md", ".github/workflows/ci.yml"])).toEqual([]);
  });

  it("trainL's shape: the localDayAgreement entry is not touched by what #2292 and #2294 changed", () => {
    const real = { has: (p: string) => { try { readFileSync(join(root, p)); return true; } catch { return false; } }, read: (p: string) => { try { return readFileSync(join(root, p), "utf8"); } catch { return null; } } };
    const area = entryArea(good, real);
    expect(area.files).toContain("packages/frontend/src/lib/localDate.ts");
    expect(area.files).toContain("packages/backend/src/localDay.ts");
    const train = [".github/workflows/ci.yml", "docs/architecture/models/tree.qnt", "docs/architecture/models/tree_runs.qnt",
      "docs/architecture/proposals/sync-exchange-properties-2026-12-01.md", "packages/backend/src/test/helpers/stampedSim/tree.ts",
      "packages/backend/src/test/helpers/stampedSim/world.ts", "packages/backend/src/test/mergeCrossFieldSim.test.ts",
      "packages/backend/src/test/stampedExhaustive.test.ts", "docs/deploy-log.md"];
    expect(touched(area, train)).toEqual([]);
    expect(touched(area, [...train, "packages/backend/src/localDay.ts"])).toEqual(["packages/backend/src/localDay.ts"]);
  });
});

describe("ci.yml writes and uploads the per-test results of every required vitest job", () => {
  const yaml = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");

  it("does today", () => {
    expect(ciResultsProblems(yaml)).toEqual([]);
  });

  it("is refused without a results file, with a later step that a red test step skips, or without the upload", () => {
    expect(ciResultsProblems(yaml.replace("          ONDEN_TEST_RESULTS: ${{ github.workspace }}/test-results/backend-postgres.json\n", "")).join())
      .toMatch(/Suite on real Postgres \(shard 1 of 12\)」沒有設 ONDEN_TEST_RESULTS/);
    expect(ciResultsProblems(yaml.replace("      - name: Build\n        if: success() || failure()\n", "      - name: Build\n")).join())
      .toMatch(/「Build」測試紅了就不會跑/);
    expect(ciResultsProblems(yaml.replace("name: test-results-frontend\n", "name: results\n")).join()).toMatch(/artifact 要叫 test-results-frontend/);
    const noAlways = yaml.replace(/(- name: Keep the per-test results\n)( {8}if: always\(\)\n)(( {8}.*\n){6}\n {2}backend:)/, "$1$3");
    expect(noAlways).not.toBe(yaml);
    expect(ciResultsProblems(noAlways).join()).toMatch(/Pairing and relay.*if: always\(\)/);
  });
});

describe("the real-Postgres shards: ci.yml, the shard count and the required-job count agree (postgresShardProblems)", () => {
  const yaml = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  const green = readFileSync(join(root, "scripts/ci/greenRunLib.sh"), "utf8");
  const swap = (text: string, from: string | RegExp, to: string) => { const out = text.replace(from, to); expect(out).not.toBe(text); return out; };

  it("does today: twelve shards, each asking for its own list out of twelve, and GREEN_RUN_WANT counts the jobs the workflow starts", () => {
    expect(POSTGRES_SHARDS).toBe(12);
    expect(postgresShardProblems(yaml, green)).toEqual([]);
  });

  it("is refused with a shard missing from the matrix (its files would run nowhere, and the run would count one job less)", () => {
    const problems = postgresShardProblems(swap(yaml, "shard: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]", "shard: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]"), green).join();
    expect(problems).toMatch(/matrix\.shard 要列出 1 到 12/);
    expect(problems).toMatch(/啟動的必跑工作有 24 個，greenRunLib\.sh 的 GREEN_RUN_WANT 是 25/);
  });

  it("is refused when the suite step does not hand the shard's own plan to vitest: another count, a `--shard` or filter left in, a skipped step", () => {
    const plan = "files=$(node ../../scripts/ci/pgShardPlan.mjs ${{ matrix.shard }} 12)";
    expect(postgresShardProblems(swap(yaml, plan, plan.replace(" 12)", " 4)")), green).join()).toMatch(/pgShardPlan\.mjs .*12.*現在是 \/4/);
    expect(postgresShardProblems(swap(yaml, "          npx vitest run $files\n", "          npx vitest run --shard=${{ matrix.shard }}/12\n"), green).join()).toMatch(/剛好跑一次「npx vitest run \$files」/);
    expect(postgresShardProblems(swap(yaml, "          npx vitest run $files\n", "          npx vitest run $files src/test/guards\n"), green).join()).toMatch(/剛好跑一次「npx vitest run \$files」/);
    expect(postgresShardProblems(swap(yaml, plan, "files=$(echo src/test/a.test.ts)"), green).join()).toMatch(/要用 pgShardPlan\.mjs/);
    expect(postgresShardProblems(swap(yaml, "        run: |\n          files=$(node ../../scripts/ci/pgShardPlan.mjs ${{", "        if: matrix.shard != 5\n        run: |\n          files=$(node ../../scripts/ci/pgShardPlan.mjs ${{"), green).join()).toMatch(/不能有 if:/);
  });

  it("is refused with the frontend database step on another shard", () => {
    expect(postgresShardProblems(swap(yaml, "failure()) && matrix.shard == 1", "failure()) && matrix.shard == 2"), green).join()).toMatch(/matrix\.shard == 1.*現在是 2/);
  });

  it("is refused with a GREEN_RUN_WANT that is not the count of required jobs (smaller would let a missing shard pass; larger would never find a green run)", () => {
    expect(postgresShardProblems(yaml, swap(green, "GREEN_RUN_WANT=25", "GREEN_RUN_WANT=20")).join()).toMatch(/有 25 個，greenRunLib\.sh 的 GREEN_RUN_WANT 是 20/);
    expect(postgresShardProblems(yaml, swap(green, "GREEN_RUN_WANT=25", "GREEN_RUN_WANT=26")).join()).toMatch(/有 25 個，greenRunLib\.sh 的 GREEN_RUN_WANT 是 26/);
  });

  it("is refused with a ci.yml that no longer names its shards the way the gate counts them", () => {
    expect(postgresShardProblems(swap(yaml, "name: Backend — real Postgres (${{ matrix.shard }}/12)", "name: Postgres (${{ matrix.shard }}/12)"), green).join()).toMatch(/啟動的必跑工作有 13 個/);
    expect(ciResultsProblems(swap(yaml, "name: Backend — real Postgres (${{ matrix.shard }}/12)", "name: Backend — real Postgres (${{ matrix.shard }}/4)")).join()).toMatch(/沒有「Backend — real Postgres \(1\/12\)」這個工作/);
  });
});

describe("the results reporter (scripts/lib/testResultsReporter.mjs)", () => {
  const saved = process.env[RESULTS_ENV];
  afterEach(() => { if (saved === undefined) delete process.env[RESULTS_ENV]; else process.env[RESULTS_ENV] = saved; });

  it("is on only when ONDEN_TEST_RESULTS names a file", () => {
    delete process.env[RESULTS_ENV];
    expect(testResultsReporters()).toEqual([]);
    process.env[RESULTS_ENV] = "/tmp/x.json";
    expect(testResultsReporters()).toHaveLength(1);
  });

  it("writes vitest's report plus what a red run may not be let through with: unhandled errors and the skip gate's findings", async () => {
    const dir = mkdtempSync(join(tmpdir(), "results-"));
    try {
      const reporter = new TestResultsReporter(join(dir, "r.json"), { problems: ["src/test/a.test.ts: 1 skipped, none listed"] });
      Object.assign(reporter, { ctx: { config: { root: dir, passWithNoTests: false, sequence: { seed: ORDER } }, snapshot: { summary: {} }, logger: { log() {}, warn() {} } }, start: 0 });
      await reporter.onTestRunEnd([], [new Error("late")], "failed");
      const written = JSON.parse(readFileSync(join(dir, "r.json"), "utf8"));
      expect(written.onden).toEqual({ reason: "failed", unhandledErrors: 1, unexpectedSkips: 1, runId: process.env.GITHUB_RUN_ID ?? null, sha: process.env.GITHUB_SHA ?? null,
        seeds: { props: Number(process.env.PROPS_SEED) || null, order: ORDER }, db: expect.stringMatching(/^(none|pglite|postgres)$/) });
      expect(written).toHaveProperty("testResults");
      expect(written).not.toHaveProperty("coverageMap");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("the merge gate's judgement of a red run (judgeRedRun; the whole gate: scripts/merge-gate-selftest.sh)", () => {
  const SHARD = "Backend — real Postgres (4/12)";
  const MSG = "AssertionError: expected { sqlDay: '2027-03-14' } to deeply equal { sqlDay: '2027-03-13' }";
  const jobs = (conclusion = "failure", step = "Suite on real Postgres (shard 4 of 12)") => [
    { name: "Guard lane", conclusion: "success", steps: [] },
    { name: SHARD, conclusion, steps: [{ name: step, conclusion: "failure" }] },
  ];
  const red = (extra: object = {}, messages = [MSG], id = TEST) => {
    const [f, ...t] = id.split(" > ");
    return { numFailedTestSuites: t.length, testResults: [{ name: `/w/${f}`, message: "", assertionResults: [{ ancestorTitles: t.slice(0, -1), title: t.at(-1), status: "failed", failureMessages: messages }] }],
      onden: { reason: "failed", unhandledErrors: 0, unexpectedSkips: 0 }, ...extra };
  };
  const tree = { has: () => false, read: () => null };
  const judge = (over: Partial<Parameters<typeof judgeRedRun>[0]> = {}, report: object | null = red()) =>
    judgeRedRun({ entries: [{ ...good, until: "2099-01-01" }], jobs: jobs(), results: (a: string, f: string) => (a === "test-results-backend-postgres-4" && f === "backend-postgres.json" ? report : null),
      changed: ["docs/deploy-log.md"], tree, today: "2026-12-03", ...over });

  it("lets through a listed red with its signature in a train that does not touch its area, and names its issue", () => {
    expect(judge()).toEqual({ refusals: [], released: [{ test: TEST, job: SHARD, issue: good.issue }], mustFix: [] });
  });

  it("refuses an unhandled error, an unexpected skip, an interrupted run, a file error and a hook error, even beside a listed red", () => {
    expect(judge({}, red({ onden: { reason: "failed", unhandledErrors: 1, unexpectedSkips: 0 } })).refusals.join()).toMatch(/測試以外的錯誤/);
    expect(judge({}, red({ onden: { reason: "failed", unhandledErrors: 0, unexpectedSkips: 2 } })).refusals.join()).toMatch(/略過/);
    expect(judge({}, red({ onden: { reason: "interrupted", unhandledErrors: 0, unexpectedSkips: 0 } })).refusals.join()).toMatch(/中斷/);
    expect(judge({}, red({ onden: undefined })).refusals.join()).toMatch(/沒有 onden/);
    const fileError = red(); fileError.testResults.push({ name: "/w/packages/backend/src/test/b.test.ts", message: "Cannot find module", assertionResults: [] });
    expect(judge({}, fileError).refusals.join()).toMatch(/整個檔案出錯/);
    expect(judge({}, red({ numFailedTestSuites: 9 })).refusals.join()).toMatch(/測試以外的失敗/);
    expect(judge({}, null).refusals.join()).toMatch(/沒有逐則結果/);
  });

  it("refuses a red that is not a test's, a job not on the entry's list, and a jobs answer with nothing red", () => {
    expect(judge({ jobs: jobs("cancelled") }).refusals.join()).toMatch(/cancelled/);
    expect(judge({ jobs: jobs("failure", "Install dependencies") }).refusals.join()).toMatch(/不是測試步驟/);
    expect(judge({ jobs: [{ name: "Repeat changed tests (5 runs, random seeds)", conclusion: "failure", steps: [] }] }).refusals.join()).toMatch(/沒有逐則測試結果/);
    expect(judge({ entries: [{ ...good, jobs: ["Backend — lint · typecheck · unit"], until: "2099-01-01" }] }).refusals.join()).toMatch(/不在 main 已知紅清單上/);
    expect(judge({ jobs: [{ name: SHARD, conclusion: "success", steps: [] }] }).refusals.join()).toMatch(/前後讀到的不一致/);
  });

  it("a red shard under a name ci.yml no longer has (the four-shard days) has no results to judge by and is refused, even with a listed red", () => {
    const old = judge({ jobs: jobs().map((j) => (j.name === SHARD ? { ...j, name: "Backend — real Postgres (4/4)" } : j)) });
    expect(old.released).toEqual([]);
    expect(old.refusals.join()).toMatch(/Backend — real Postgres \(4\/4\)」紅了，它沒有逐則測試結果/);
  });

  it("an expired entry refuses every run, and released reds are only reported when nothing is refused", () => {
    expect(expiredEntries([{ ...good, until: "2026-12-02" }], "2026-12-03").join()).toMatch(/到期/);
    expect(expiredEntries([{ ...good, until: "2026-12-03" }], "2026-12-03")).toEqual([]);
    const out = judge({ entries: [{ ...good, until: "2026-12-02" }] });
    expect(out.refusals.join()).toMatch(/到期/);
    expect(out.released).toEqual([]);
  });
});

describe("a test whose name carries its random seed (normalizeSeeds: only the seed numbers are ignored)", () => {
  const SHARD = "Backend — real Postgres (1/12)";
  const FILE = "packages/backend/src/test/stampedSawThreeNodes.integration.test.ts";
  const name = (seed: number, round = "round 3/11") => `${FILE} > saw on three nodes > seed ${seed} (replay: ONDEN_SAW_SEED=${seed - 1}): ${round}`;
  const MSG = "AssertionError: B 10 的 parent 兩台不同";
  const listed = { ...good, test: name(0, "round 3/11").replace("seed 0", "seed *").replace("SEED=-1", "SEED=*"), jobs: ["Backend — real Postgres"],
    signature: "parent 兩台不同", until: "2099-01-01" };
  const red = (id: string, messages = [MSG]) => {
    const [f, ...t] = id.split(" > ");
    return { numFailedTestSuites: t.length, testResults: [{ name: `/w/${f}`, message: "", assertionResults: [{ ancestorTitles: t.slice(0, -1), title: t.at(-1), status: "failed", failureMessages: messages }] }],
      onden: { reason: "failed", unhandledErrors: 0, unexpectedSkips: 0 } };
  };
  const judge = (id: string, messages?: string[]) => judgeRedRun({
    entries: [listed], jobs: [{ name: SHARD, conclusion: "failure", steps: [{ name: "Suite on real Postgres (shard 1 of 12)", conclusion: "failure" }] }],
    results: (a: string, f: string) => (a === "test-results-backend-postgres-1" && f === "backend-postgres.json" ? red(id, messages) : null),
    changed: ["docs/deploy-log.md"], tree: { has: () => false, read: () => null }, today: "2026-12-03" });

  it("rewrites only `seed <n>` and `<UPPER>_SEED=<n>`; other words and numbers stay", () => {
    expect(normalizeSeeds("a > seed 431709 (replay: ONDEN_SAW_SEED=431708): round 3/11")).toBe("a > seed * (replay: ONDEN_SAW_SEED=*): round 3/11");
    expect(normalizeSeeds("PROPS_SEED=7 MERGE_INVARIANT_SEED=12 seed 5")).toBe("PROPS_SEED=* MERGE_INVARIANT_SEED=* seed *");
    expect(normalizeSeeds("seed * (replay: ONDEN_SAW_SEED=*)")).toBe("seed * (replay: ONDEN_SAW_SEED=*)");
    expect(normalizeSeeds("seeded 5 times, reseed 9, ratio 3/11, lowercase_seed=4")).toBe("seeded 5 times, reseed 9, ratio 3/11, lowercase_seed=4");
  });

  it("an entry written with `seed *` is valid, and catches the run's `seed 431709` red", () => {
    expect(check([listed]).join()).not.toMatch(/test 要寫成/);
    expect(judge(name(431709))).toEqual({ refusals: [], released: [{ test: name(431709), job: SHARD, issue: good.issue }], mustFix: [] });
    expect(judge(name(9000001)).refusals).toEqual([]);
  });

  it("does not let through a red of another name, another message, or another non-seed number", () => {
    expect(judge(name(431709).replace("saw on three nodes", "saw on two nodes")).refusals.join()).toMatch(/不在 main 已知紅清單上/);
    expect(judge(name(431709), ["AssertionError: something else broke"]).refusals.join()).toMatch(/signature 不同/);
    expect(judge(name(431709, "round 4/11")).refusals.join()).toMatch(/不在 main 已知紅清單上/);
  });

  it("the entry is not asked to go by a green seed (only its replay decides, see below), and stays when one seed failed", () => {
    const passed = (id: string, status: string) => { const [f, ...t] = id.split(" > "); return { testResults: [{ name: `/w/${f}`, assertionResults: [{ ancestorTitles: t.slice(0, -1), title: t.at(-1), status, failureMessages: [] }] }] }; };
    expect(stillListedButPassed([listed], [passed(name(5), "passed")])).toEqual([]);
    expect(stillListedButPassed([listed], [passed(name(5), "passed"), passed(name(6), "failed")])).toEqual([]);
    expect(stillListedButPassed([listed], [passed(name(5, "round 4/11"), "passed")])).toEqual([]);
  });
});

describe("a seed-wildcard entry is not fixed by one green seed (freshStatus, replayCwd, runReplays, sameRun)", () => {
  const FILE = "packages/backend/src/test/stampedSawThreeNodes.integration.test.ts";
  const seedName = (seed: number) => `${FILE} > saw > seed ${seed} (replay: ONDEN_SAW_SEED=${seed - 1}): t`;
  const REPLAY = "ONDEN_SAW_SEED=431708 npm run test:pglite -- src/test/stampedSawThreeNodes.integration.test.ts";
  const wild = { ...good, test: `${FILE} > saw > seed * (replay: ONDEN_SAW_SEED=*): t`, replay: REPLAY };
  const one = (id: string, status: string) => { const [f, ...t] = id.split(" > "); return report([{ file: f, titles: t, status }]); };

  it("a wildcard entry whose test is green under this run's seed: not asked to go, said to be undecided", () => {
    expect(stillListedButPassed([wild], [one(seedName(5), "passed")])).toEqual([]);
    expect(freshStatus([wild], [one(seedName(5), "passed")])[0].state).toBe("green-seed");
  });

  it("a wildcard entry that is red here is still red", () => {
    expect(freshStatus([wild], [one(seedName(5), "failed")])[0].state).toBe("red");
  });

  it("an entry with a fixed name that is green is still asked to go", () => {
    expect(stillListedButPassed([good], [report([{ file, titles, status: "passed" }])]).join()).toMatch(/刪掉/);
    expect(freshStatus([good], [report([{ file, titles, status: "passed" }])])[0].state).toBe("green");
  });

  it("no result for the entry's test (the job did not run) is `not run`, neither red nor green", () => {
    expect(freshStatus([wild, good], [])).toEqual([{ entry: wild, state: "not-run" }, { entry: good, state: "not-run" }]);
    expect(stillListedButPassed([wild, good], [])).toEqual([]);
  });

  it("a wildcard entry needs a replay that names a seed and its test file", () => {
    expect(check([Object.fromEntries(Object.entries(wild).filter(([k]) => k !== "replay"))]).join()).toMatch(/種子萬用.*replay/);
    expect(check([{ ...wild, replay: "npm test" }]).join()).toMatch(/replay 要是/);
    expect(check([{ ...wild, replay: "ONDEN_SAW_SEED=1 npm test -- other.test.ts" }]).join()).toMatch(/replay 要是/);
    expect(check([wild])).toEqual([]);
    expect(check([{ ...good, replay: 5 }]).join()).toMatch(/replay 要是/);
  });

  it("fixed only when the replay of the recorded seed goes green; it runs in the test's package folder", () => {
    expect(replayCwd(wild)).toBe("packages/backend");
    const calls: string[][] = [];
    const run = (code: number) => (cmd: string, cwd: string) => { calls.push([cmd, cwd]); return code; };
    expect(runReplays([wild, good], run(0)).stale.join()).toMatch(/刪掉/);
    expect(calls).toEqual([[REPLAY, "packages/backend"]]);
    expect(runReplays([wild], run(1))).toEqual({ stale: [], stillRed: [wild.test] });
  });

  it("results of another run or another commit are not used", () => {
    const mine = { runId: "47535319476", sha: "abc" };
    const of = (onden: object | undefined) => ({ ...one(seedName(5), "passed"), onden });
    expect(sameRun(of({ runId: "47535319476", sha: "abc" }), mine)).toBe(true);
    expect(sameRun(of({ runId: "47000000000", sha: "abc" }), mine)).toBe(false);
    expect(sameRun(of({ runId: "47535319476", sha: "def" }), mine)).toBe(false);
    expect(sameRun(of(undefined), mine)).toBe(false);
  });
});

describe("the backend unit shards: ci.yml and the shard count agree (unitShardProblems)", () => {
  const yaml = readFileSync(join(import.meta.dirname, "../../../../../.github/workflows/ci.yml"), "utf8");
  const green = readFileSync(join(import.meta.dirname, "../../../../../scripts/ci/greenRunLib.sh"), "utf8");
  const changed = (from: string, to: string) => { expect(yaml).toContain(from); return yaml.replace(from, to); };

  it("does today, and the five backend jobs are all required ones", () => {
    expect(unitShardProblems(yaml)).toEqual([]);
    const pattern = new RegExp(/^GREEN_RUN_REQUIRED='([^']*)'/m.exec(green)![1]);
    for (const n of [1, 2, 3, 4]) expect(pattern.test(`Backend — lint · typecheck · unit (${n}/4)`)).toBe(true);
    expect(pattern.test("Backend — lint · typecheck · PGlite")).toBe(true);
  });

  it("refuses a shard taken out of the matrix, another denominator, a hand-picked file list, or a step that may be skipped", () => {
    expect(unitShardProblems(changed("        shard: [1, 2, 3, 4]\n", "        shard: [1, 2, 3]\n")).join()).toMatch(/要列出 1 到 4/);
    expect(unitShardProblems(changed("pgShardPlan.mjs unit ${{ matrix.shard }} 4)", "pgShardPlan.mjs unit ${{ matrix.shard }} 5)")).join()).toMatch(/現在是 \/5/);
    expect(unitShardProblems(changed("npm run test:no-db -- $files", "npm run test:no-db -- src/test/a.test.ts")).join()).toMatch(/剛好跑一次/);
    expect(unitShardProblems(changed("        run: |\n          files=$(node ../../scripts/ci/pgShardPlan.mjs unit", "        if: matrix.shard != 2\n        run: |\n          files=$(node ../../scripts/ci/pgShardPlan.mjs unit")).join()).toMatch(/不能有 if:/);
    expect(unitShardProblems(changed("  backend-unit:\n", "  backend-units:\n"))).toEqual(["ci.yml 沒有 backend-unit 這個工作"]);
  });
});
