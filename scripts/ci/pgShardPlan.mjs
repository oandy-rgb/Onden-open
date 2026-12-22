#!/usr/bin/env node
// Which test files one real-Postgres shard runs (ci.yml `backend-postgres`; the rules and the algorithm: scripts/ci/pgShardLib.mjs).
//   node scripts/ci/pgShardPlan.mjs <n> <count>   one file per line on stdout: the files of shard n of <count>, to hand to `vitest run`.
//                                                 What it says about the plan goes to stderr and the job summary; warnings never fail it.
//   node scripts/ci/pgShardPlan.mjs check         the guard lane: the plan of all POSTGRES_SHARDS shards together is exactly the files
//                                                 vitest selects, each in one shard, none empty, and no file name is inside another's.
// The suite's files are what `vitest list` selects in packages/backend (its include and exclude), so a new test file is in the plan
// without being listed anywhere. Exit 1 on anything that would leave a file unrun or run twice, or a shard with no file.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DURATIONS_FILE, FRONTEND_DATABASE_SECONDS, ambiguousFilters, parseDurations, planProblems, planShards, planWarnings, predictedMinutes } from "./pgShardLib.mjs";
import { POSTGRES_SHARDS } from "./knownRedLib.mjs";

const root = join(import.meta.dirname, "../..");
const backend = join(root, "packages/backend");
const vitest = join(root, "node_modules/vitest/vitest.mjs");
/** Paths that survive a shell's word splitting and globbing unchanged and are one `vitest run` filter each. */
const SAFE_PATH = /^src\/[A-Za-z0-9_./-]+\.test\.ts$/;

const fail = (lines) => { for (const l of lines) console.error(`  - ${l}`); process.exit(1); };
// ONDEN_TEST_RESULTS is the suite step's, not this listing's: it must not write a results file.
const { ONDEN_TEST_RESULTS: _results, ...listEnv } = process.env;
const vitestList = (filters = []) => execFileSync(process.execPath, [vitest, "list", "--filesOnly", ...filters], { cwd: backend, env: listEnv, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  .split("\n").map((l) => l.trim()).filter((l) => /\.test\.ts$/.test(l)).sort();

function suiteFiles() {
  const files = vitestList();
  if (files.length === 0) fail(["vitest list 在 packages/backend 沒列出任何測試檔"]);
  const odd = files.filter((f) => !SAFE_PATH.test(f));
  if (odd.length) fail([`這些測試檔的路徑有 shell 會拆開或展開的字元，不能當 vitest 參數：${odd.join("、")}`]);
  return files;
}

function plan(files, count) {
  const durations = parseDurations(readFileSync(join(root, DURATIONS_FILE), "utf8"));
  const result = planShards({ files, durations, count, firstShardHead: FRONTEND_DATABASE_SECONDS });
  const problems = [
    ...planProblems(files, result.shards),
    ...ambiguousFilters(files).map(([a, b]) => `${a} 是 ${b} 路徑的一部分：vitest 的檔案參數是「路徑包含」比對，兩個檔會一起跑`),
  ];
  if (problems.length) fail(problems);
  return result;
}

const [first, second] = process.argv.slice(2);
try {
  if (first === "check") {
    const files = suiteFiles();
    const result = plan(files, POSTGRES_SHARDS);
    console.log(`真 Postgres 分片：${files.length} 個測試檔分到 ${POSTGRES_SHARDS} 片（${result.shards.map((s) => s.length).join("、")}），不漏不重、每片都有檔；` +
      `最慢預估 ${Math.max(...result.seconds.map(predictedMinutes)).toFixed(0)} 分鐘；${result.unlisted.length} 個檔沒有耗時資料、${result.stale.length} 筆資料已無對應的檔`);
  } else if (/^\d+$/.test(first ?? "") && /^\d+$/.test(second ?? "")) {
    const n = Number(first), count = Number(second);
    if (n < 1 || n > count) fail([`分片編號 ${n} 不在 1 到 ${count} 之間`]);
    const files = suiteFiles();
    const result = plan(files, count);
    const mine = result.shards[n - 1];
    // The files `vitest run <mine>` will select are exactly mine: the filters are substrings, so check with vitest itself.
    const selected = vitestList(mine);
    if (selected.join("\n") !== mine.join("\n")) fail([`vitest 用這 ${mine.length} 個檔當參數選出 ${selected.length} 個檔，不是同一批`]);
    const minutes = result.seconds.map(predictedMinutes);
    const lines = [
      `分片 ${n}/${count}：${mine.length} 個測試檔，預估 ${minutes[n - 1].toFixed(0)} 分鐘（全部 ${count} 片：${minutes.map((m) => m.toFixed(0)).join("、")}）；` +
        `沒有耗時資料的檔 ${result.unlisted.length} 個（用平均 ${result.defaultSeconds} 秒估）`,
    ];
    for (const l of lines) console.error(l);
    const warnings = planWarnings(result, files.length);
    for (const w of warnings) console.error(process.env.GITHUB_ACTIONS ? `::warning title=真 Postgres 分片耗時資料::${w}` : `警告：${w}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, [`### 真 Postgres 分片 ${n}/${count}`, "", ...lines.map((l) => `- ${l}`), ...warnings.map((w) => `- ⚠️ ${w}`), ""].join("\n"));
    }
    process.stdout.write(`${mine.join("\n")}\n`);
  } else {
    console.error("usage: pgShardPlan.mjs <shard n> <shard count> | check");
    process.exit(2);
  }
} catch (e) {
  fail([String(e.message ?? e)]);
}
