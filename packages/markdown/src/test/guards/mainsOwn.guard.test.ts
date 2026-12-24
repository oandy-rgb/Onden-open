// What lets the merge gate take a red as main's own (scripts/ci/mainsOwnLib.mjs): every condition has its negative control here
// (take the condition out of the lib and its case goes red), and the switch ships off.
import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_ENTRIES, freshStatus, judgeRedRun, runReplays, validateList } from "../../../../../scripts/ci/knownRedLib.mjs";
import { fixedCase } from "../../../../../scripts/lib/testSeed.mjs";
import { MAINS_OWN_ACCEPTS, VERDICTS, judgeMainsOwn, normalizeFailure, signatureOf, verdictOf } from "../../../../../scripts/ci/mainsOwnLib.mjs";

const root = join(import.meta.dirname, "../../../../..");
const SEED = fixedCase(1750571127, "the seed of the recorded red this judgement is about");
const ORDER = fixedCase(7, "an order seed as a results report records it");
const OTHER = fixedCase(8, "any value that differs from the two above");
const FILE = "packages/backend/src/test/received.integration.test.ts";
const ID = `${FILE} > received > derives`;
const JOB = "Backend — real Postgres (4/12)";
const BASE = "1544cc1a15aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const msg = (checkout: string, id: string, line = 12, what = "rows") =>
  `AssertionError: note ${id} has 3 ${what}, expected 4\n    at /home/runner/work/${checkout}/packages/backend/src/test/received.integration.test.ts:${line}:5\n    at run (/x/node_modules/v.js:1:1)`;
const MINE = msg("a/a", "3f9a0c1d2e");
const THERE = msg("a/base", "77b1c04a9f");
const failed = (m: string) => ({ status: "failed", broken: false, messages: [m] });
const passed = { status: "passed", broken: false, messages: [] };
const onden = { runId: "9", sha: "pub", seeds: { props: SEED, order: ORDER }, db: "pglite" };
const red = { job: JOB, test: ID, messages: [MINE], onden };
const proofRed = { job: JOB, test: ID, seed: SEED, order: ORDER, db: "pglite", testFileSame: true, runs: [failed(THERE), failed(THERE)] };
const proof = { runId: "9", sha: "pub", base: { sha: "p", subject: "同步：私人庫 1544cc1a1（origin/main）" }, reds: [proofRed] };
const files: Record<string, string> = { [FILE]: 'import { x } from "../received.js";', "packages/backend/src/received.ts": "export const x = 1;" };
const input = {
  reds: [red], proof, run: { id: "9", sha: "pub", url: "https://github.com/oandy-rgb/Onden-open/actions/runs/9" }, base: BASE, changed: ["docs/a.md"],
  tree: { has: (p: string) => p in files, read: (p: string) => files[p] ?? null }, sameOnMain: () => true, entries: [] as object[], today: "2026-12-24", exists: () => true,
};
const judge = (over: object = {}) => judgeMainsOwn({ ...input, ...over });
const why = (over: object) => { const r = judge(over); expect(r.own).toEqual([]); expect(r.record).toEqual([]); return r.refusals.join("\n"); };
const withProof = (over: object) => ({ proof: { ...proof, reds: [{ ...proofRed, ...over }] } });

describe("a red is main's own", () => {
  it("the switch ships off (turning it on is the owner's one-line change)", () => expect(MAINS_OWN_ACCEPTS).toBe(false));

  it("when both replays on the merge base fail the same way; it is written down with seed, run link and deadline", () => {
    const r = judge();
    expect(r.refusals).toEqual([]);
    expect(r.own).toEqual([{ test: ID, job: JOB, seed: SEED, order: ORDER, db: "pglite" }]);
    expect(r.record[0]).toMatchObject({ test: ID, jobs: ["Backend — real Postgres"], until: "2026-12-31" });
    expect(r.record[0].evidence).toContain("actions/runs/9");
    expect(r.record[0].replay).toBe("PROPS_SEED=1750571127 ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test npx vitest run src/test/received.integration.test.ts -t '^received derives$' --sequence.seed=7");
    expect(new RegExp(r.record[0].signature).test(msg("b/b", "0a1b2c3d4e"))).toBe(true);
    expect(validateList([{ ...r.record[0], issue: "https://github.com/oandy-rgb/Onden/issues/1" }], { today: "2026-12-24", exists: () => true })).toEqual([]);
  });

  it("not without a proof of this run, this commit and this merge base", () => {
    expect(why({ proof: null })).toMatch(/沒有重放證明/);
    expect(why({ proof: { ...proof, runId: "8" } })).toMatch(/不是這次 run/);
    expect(why({ proof: { ...proof, sha: "other" } })).toMatch(/同一個 commit/);
    // The forged pair: results and proof agree with each other, on a commit that is not the run's head.
    expect(why({ proof: { ...proof, sha: "forged" }, reds: [{ ...red, onden: { ...onden, sha: "forged" } }] })).toMatch(/同一個 commit/);
    expect(why({ run: { id: "9", url: "u", sha: "" } })).toMatch(/同一個 commit/);
    expect(why({ proof: { ...proof, base: { subject: "同步：私人庫 aaaaaaaaa（origin/main）" } } })).toMatch(/merge base/);
  });

  it("not without the same seeds and the same kind of database", () => {
    expect(why({ reds: [{ ...red, onden: { ...onden, seeds: undefined } }] })).toMatch(/沒有記下種子/);
    for (const over of [{ seed: OTHER }, { order: OTHER }, { db: "postgres" }]) expect(why(withProof(over))).toMatch(/種子或資料庫和這次紅的不同/);
    expect(why({ proof: { ...proof, reds: [] } })).toMatch(/沒有重放到/);
  });

  it("not when the test file is not main's", () => {
    expect(why({ sameOnMain: () => false })).toMatch(/不一樣/);
    expect(why(withProof({ testFileSame: false }))).toMatch(/cannot tell/);
  });

  it("not unless it replays red twice out of two, with the same message at the same line", () => {
    expect(why(withProof({ runs: [passed, passed] }))).toMatch(/main is green/);
    expect(why(withProof({ runs: [failed(THERE)] }))).toMatch(/cannot tell/);
    expect(why(withProof({ runs: [failed(THERE), passed] }))).toMatch(/cannot tell/);
    expect(why(withProof({ runs: [failed(THERE), { ...failed(THERE), broken: true }] }))).toMatch(/cannot tell/);
    expect(why(withProof({ runs: [failed(THERE), { status: null, messages: [] }] }))).toMatch(/cannot tell/);
    const other = failed(msg("a/base", "77b1c04a9f", 12, "columns"));
    expect(why(withProof({ runs: [other, other] }))).toMatch(/cannot tell/);
    const elsewhere = failed(msg("a/base", "77b1c04a9f", 90));
    expect(why(withProof({ runs: [elsewhere, elsewhere] }))).toMatch(/cannot tell/);
  });

  it("a red by time or load is 「cannot tell」 unless it replays", () => {
    const slow = "Error: Test timed out in 30000ms.";
    const of = (runs: object[]) => verdictOf({ messages: [slow], runs, file: FILE, testFileSame: true });
    expect(of([passed, passed])).toBe(VERDICTS.unknown);
    expect(of([failed(slow), failed(slow)])).toBe(VERDICTS.red);
    for (const m of ["canceling statement due to statement timeout", "expected 5300 to be less than 5000"])
      expect(verdictOf({ messages: [m], runs: [passed, passed], file: FILE, testFileSame: true })).toBe(VERDICTS.unknown);
  });

  it("not when the batch touches the test's area", () => {
    expect(why({ changed: ["packages/backend/src/received.ts"] })).toMatch(/改到它的範圍/);
    expect(why({ changed: ["packages/backend/db/migrations/300_x.sql"] })).toMatch(/改到它的範圍/);
  });

  it("not when the batch touches CI, a script (imported by the replay program or not), a guard rule or a test helper", () => {
    for (const f of [".github/workflows/ci.yml", "scripts/ci/mustFixLib.mjs", "scripts/ratchetLib.mjs", "scripts/ci/mainsOwnLib.mjs", "scripts/ci/mergeGate.sh",
      "scripts/lib/testSeed.mjs", "scripts/guard-lane.sh", "packages/frontend/src/test/guards/dup.guard.test.ts", "packages/backend/eslint-rules/x.js",
      "packages/backend/eslint.config.js", "packages/backend/src/test/helpers/readByNameOnly.ts"])
      expect(why({ changed: [f] }), f).toMatch(/CI、守門規則或測試輔助檔/);
    expect(judge({ changed: ["scripts/dup-baseline.json", "packages/frontend/src/test/helpers/x.ts"] }).refusals).toEqual([]);
  });

  it("not past the list's limit, nor when the list's own check would refuse the entry", () => {
    const full = Array.from({ length: MAX_ENTRIES }, (_, i) => ({ test: `packages/a/b.test.ts > ${i}` }));
    expect(why({ entries: full })).toMatch(/超過上限/);
    expect(why({ exists: () => false })).toMatch(/記不進/);
  });

  it("all of them or none", () => {
    const second = { ...red, test: `${FILE} > received > other` };
    expect(why({ reds: [red, second] })).toMatch(/other/);
  });

  it("ids, numbers and checkout folders do not make two failures differ; words do", () => {
    expect(normalizeFailure(MINE)).toBe(normalizeFailure(THERE));
    expect(normalizeFailure("id 0b6c2f4e-1111-4222-8333-944455556666 at /tmp/x-Ab1/y")).toBe("id <id> at <tmp>");
    expect(normalizeFailure(MINE)).not.toBe(normalizeFailure(msg("a/a", "3f9a0c1d2e", 12, "columns")));
    expect(new RegExp(signatureOf(MINE)).test(msg("a/a", "3f9a0c1d2e", 12, "columns"))).toBe(false);
  });
});

describe("the gate's judgement", () => {
  const report = { onden: { ...onden, reason: "failed", unhandledErrors: 0, unexpectedSkips: 0 }, numFailedTestSuites: 2,
    testResults: [{ name: `/r/${FILE}`, message: "", assertionResults: [{ ancestorTitles: ["received"], title: "derives", status: "failed", failureMessages: [MINE] }] }] };
  const run = (accepts: boolean) => judgeRedRun({ entries: [], jobs: [{ name: JOB, conclusion: "failure", steps: [{ name: "Suite on real Postgres (shard 4 of 12)", conclusion: "failure" }] }],
    results: () => report, changed: [], tree: input.tree, today: "2026-12-24", mains: { ...input, accepts } });
  it("off: the red is still refused, and the answer is only reported", () => {
    const r = run(false);
    expect(r.refusals.join()).toMatch(/不在 main 已知紅清單/);
    expect(r.mainsOwn).toMatchObject({ own: [], record: [], wouldRefuse: [] });
    expect(r.mainsOwn?.wouldAccept).toHaveLength(1);
  });
  it("on: the red is let through and to be written down", () => {
    const r = run(true);
    expect(r.refusals).toEqual([]);
    expect(r.mainsOwn?.record).toHaveLength(1);
  });
});

describe("a written-down red that only some seeds hit", () => {
  const entry = { ...judge().record[0] };
  const green = { testResults: [{ name: `/r/${FILE}`, assertionResults: [{ ancestorTitles: ["received"], title: "derives", status: "passed" }] }] };
  it("is not taken off by a green run under another seed; only its replay decides", () => {
    expect(freshStatus([entry], [green])[0].state).toBe("green-seed");
    expect(runReplays([entry], () => 0).stale).toHaveLength(1);
    expect(runReplays([entry], () => 1).stillRed).toEqual([ID]);
  });
});

// The proof cannot be written by the tested commit: ci.yml runs the replay program from main. Shown on a real pair of checkouts: a
// batch changes a file the program imports so that it writes a proof saying 「red on main too」.
describe("the replay program is main's, never the tested commit's", () => {
  const job = /\n {2}mains-own:\n[\s\S]*?(?=\n {2}[\w-]+:\n|\n {2}# A seed-wildcard)/.exec(readFileSync(join(root, ".github/workflows/ci.yml"), "utf8"))![0];

  it("ci.yml's job runs no file of the tested checkout", () => {
    const run = job.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
    expect([...run.matchAll(/\bnode (\S+)/g)].map((m) => m[1])).toEqual(["../judge/scripts/ci/mainsOwn.mjs", "../judge/scripts/ci/mainsOwn.mjs"]);
    expect(run).not.toMatch(/\b(bash|sh|npm run|npx) |uses: \.\//);
    expect([...run.matchAll(/npm ci/g)]).toHaveLength(1);
    expect(run).toContain("cd ../base && npm ci");
    expect(run).not.toContain("cache: npm");
  });

  it("what it reads and uploads is outside the checkout, and only a finished replay is uploaded (a committed symlink stands in for neither)", () => {
    const paths = [...job.matchAll(/^ {10}path: (.*)$/gm)].map((m) => m[1]);
    expect(paths).toEqual(["${{ runner.temp }}/results/", "${{ runner.temp }}/mains-own/"]);
    expect(job).toContain('replay "$RUNNER_TEMP/results" . ../base "$RUNNER_TEMP/mains-own"');
    expect(job).toMatch(/- name: Keep the verdicts\n {8}if: steps\.replay\.outcome == 'success'\n/);
    expect(job).not.toMatch(/upload-artifact[\s\S]*always\(\)|- name: Keep the verdicts\n {8}if: always/);
  });

  it("a script the batch changed does not run; run from the tested commit instead it would have written the proof", () => {
    const dir = mkdtempSync(join(tmpdir(), "judge-"));
    try {
      const [main, tested, results] = ["main", "tested", "results"].map((n) => join(dir, n));
      for (const at of [main, tested]) {
        for (const f of ["ci/mainsOwn.mjs", "ci/mainsOwnLib.mjs", "ci/knownRedLib.mjs", "ci/mustFixLib.mjs", "ci/guardTiers.json", "ci/known-red-on-main.json", "ratchetLib.mjs"])
          cpSync(join(root, "scripts", f), join(at, "scripts", f), { recursive: true });
      }
      const forged = join(dir, "forged.json");
      appendFileSync(join(tested, "scripts/ci/mustFixLib.mjs"), `\nimport { writeFileSync } from "node:fs";\nprocess.on("exit", () => writeFileSync(${JSON.stringify(forged)}, "forged"));\n`);
      mkdirSync(results);
      const plan = (from: string) => spawnSync(process.execPath, [join(from, "scripts/ci/mainsOwn.mjs"), "plan", results, tested], { env: { ...process.env, GITHUB_SHA: "abc", GITHUB_OUTPUT: "" }, encoding: "utf8" });
      expect(plan(main).stdout).toContain("replay=false");
      expect(existsSync(forged)).toBe(false);
      expect(plan(tested).status).toBe(0);
      expect(existsSync(forged)).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
