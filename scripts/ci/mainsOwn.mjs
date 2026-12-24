#!/usr/bin/env node
// The replays behind 「is this red main's own?」 (ci.yml job `mains-own`; rules in scripts/ci/mainsOwnLib.mjs).
// ci.yml runs this file from a checkout of origin/main, never from the tested commit: the code here and everything it imports is
// main's, and <tested checkout> is only read. So a batch cannot write its own proof by changing a script.
//   node <main>/scripts/ci/mainsOwn.mjs plan <results> <tested checkout>    writes `replay=` and `postgres=` to $GITHUB_OUTPUT: is there
//                                                                  anything to replay, and does it need a Postgres server?
//   node <main>/scripts/ci/mainsOwn.mjs replay <results> <tested checkout> <base checkout> <out>   replays each red on the merge base, twice, and writes
//                                                                  <out>/mains-own.json and the run summary; <out> is emptied first
// <results> holds one folder per downloaded artifact (test-results-*). <base checkout> is the merge base with main, installed.
// A red on the known-red list or in a must-fix test file is not replayed: something else already decides it. Postgres reds use
// DATABASE_URL. Env: GITHUB_RUN_ID, GITHUB_SHA.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { KNOWN_RED_FILE, MAX_ENTRIES, RESULT_JOBS, jobMatches, normalizeSeeds, parseList, sameRun, sameTest, testFileOf, testsInReport } from "./knownRedLib.mjs";
import { KNOWN_DBS, PROOF_FILE, REPLAYS, VERDICTS, redKey, replayArgs, replayCommand, verdictOf } from "./mainsOwnLib.mjs";
import { TIERS_FILE, parseTiers, tierOf } from "./mustFixLib.mjs";

// The known-red list and the tiers are read beside this program, so they are main's too.
const own = resolve(import.meta.dirname, "../..");
const [mode, resultsDir, testedDir, baseDir, outDir] = process.argv.slice(2);
if (!["plan", "replay"].includes(mode) || !resultsDir || !testedDir || (mode === "replay" && (!baseDir || !outDir))) {
  console.error("usage: mainsOwn.mjs plan <results> <tested checkout> | replay <results> <tested checkout> <base checkout> <out>");
  process.exit(2);
}
const tested = resolve(testedDir);
const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const readJson = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
const run = { runId: process.env.GITHUB_RUN_ID ?? "", sha: process.env.GITHUB_SHA || git(tested, ["rev-parse", "HEAD"]) };
const list = parseList(readFileSync(join(own, KNOWN_RED_FILE), "utf8"));
const tiers = parseTiers(readFileSync(join(own, TIERS_FILE), "utf8"));

const reds = new Map();
for (const { job, artifact, steps } of RESULT_JOBS) for (const file of Object.values(steps)) {
  const report = readJson(join(resultsDir, artifact, file));
  if (!report?.onden || !sameRun(report, run)) continue;
  for (const t of testsInReport(report)) {
    if (t.status !== "failed") continue;
    if (list.some((e) => sameTest(e.test, t.id) && e.jobs.some((j) => jobMatches(j, job)))) continue;
    if (tierOf(tiers, { test: testFileOf(t.id) }) === "must-fix") continue;
    reds.set(redKey(job, t.id), { job, test: t.id, file: testFileOf(t.id), messages: t.failureMessages,
      seed: report.onden.seeds?.props ?? null, order: report.onden.seeds?.order ?? null, db: report.onden.db ?? null });
  }
}
const replayable = (r) => Number.isInteger(r.seed) && Number.isInteger(r.order) && KNOWN_DBS.includes(r.db);
// More than the list can hold: none of them could be written down, so none is replayed.
const tooMany = new Set([...reds.values()].map((r) => normalizeSeeds(r.test))).size + list.length > MAX_ENTRIES;
const todo = tooMany ? [] : [...reds.values()].filter(replayable);

if (mode === "plan") {
  const out = `replay=${reds.size > 0}\npostgres=${todo.some((r) => r.db === "postgres")}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, out);
  process.stdout.write(out);
  process.exit(0);
}

const base = resolve(baseDir);
const readOr = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
// The job stops at 40 minutes: no replay starts after 25, and each one is cut at 8. What is not replayed is 「cannot tell」.
const started = Date.now();
const BUDGET_MS = 25 * 60_000, ONE_MS = 8 * 60_000;

function replay(red) {
  const tmp = mkdtempSync(join(tmpdir(), "mains-own-"));
  const report = join(tmp, "results.json");
  const env = { ...process.env, ONDEN_TEST_RESULTS: report, PROPS_SEED: String(red.seed) };
  delete env.ONDEN_DB_DRIVER; delete env.ONDEN_TESTS_WITHOUT_DATABASE;
  if (red.db === "pglite") Object.assign(env, { ONDEN_DB_DRIVER: "pglite", DATABASE_URL: "postgres://x@localhost/onden_cloud_test" });
  if (red.db === "none") { delete env.DATABASE_URL; env.ONDEN_TESTS_WITHOUT_DATABASE = "1"; }
  const cwd = join(base, /^packages\/[^/]+/.exec(red.file)?.[0] ?? ".");
  console.log(`重放（${cwd}）：${replayCommand(red)}`);
  spawnSync("npx", replayArgs(red), { cwd, env, stdio: "inherit", timeout: ONE_MS, killSignal: "SIGKILL" });
  const got = readJson(report);
  rmSync(tmp, { recursive: true, force: true });
  if (!got) return { status: null, messages: [], broken: true };
  const hit = testsInReport(got).filter((t) => normalizeSeeds(t.id) === normalizeSeeds(red.test));
  const broken = !got.onden || got.onden.unhandledErrors > 0 || got.onden.reason === "interrupted" || (got.testResults ?? []).some((f) => f.message);
  const status = hit.length === 1 && ["passed", "failed"].includes(hit[0].status) ? hit[0].status : null;
  return { status, messages: hit[0]?.failureMessages ?? [], broken };
}

const out = [...reds.values()].map((red) => {
  const there = readOr(join(base, red.file));
  const testFileSame = there !== null && there === readOr(join(tested, red.file));
  const runs = [];
  if (todo.includes(red) && testFileSame) while (runs.length < REPLAYS && Date.now() - started < BUDGET_MS) runs.push(replay(red));
  const verdict = verdictOf({ messages: red.messages, runs, file: red.file, testFileSame });
  return { job: red.job, test: red.test, seed: red.seed, order: red.order, db: red.db, testFileSame, runs, verdict };
});

const proof = { runId: run.runId, sha: run.sha, base: { sha: git(base, ["rev-parse", "HEAD"]), subject: git(base, ["log", "-1", "--format=%s"]) }, reds: out };
// A folder of its own, made new: nothing that was there is uploaded with the verdicts.
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const file = join(outDir, PROOF_FILE);
writeFileSync(file, `${JSON.stringify(proof, null, 2)}\n`);
const lines = out.map((r) => `- ${r.verdict}：${r.job} — ${r.test}（PROPS_SEED=${r.seed}）`);
if (tooMany) lines.push(`- 紅太多（超過清單上限 ${MAX_ENTRIES}），沒有重放`);
const summary = `紅燈是不是 main 自己的（base ${proof.base.sha.slice(0, 9)}；${VERDICTS.red} 才可能放行）：\n\n${lines.join("\n") || "（沒有要重放的紅）"}\n`;
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
