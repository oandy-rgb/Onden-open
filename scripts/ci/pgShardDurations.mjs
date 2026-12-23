#!/usr/bin/env node
// Writes scripts/ci/pg-shard-durations.json from the per-test results of one run of ci.yml's real-Postgres shards (how the shards are
// dealt out: scripts/ci/pgShardLib.mjs; how to refresh it and how often: docs/agents/testing.md).
//   gh run download <run id> --repo oandy-rgb/Onden-open --pattern 'test-results-backend-postgres-*' --dir <dir>
//   node scripts/ci/pgShardDurations.mjs <dir> [<dir>…]            writes the file
//   node scripts/ci/pgShardDurations.mjs <dir> [<dir>…] --print    prints it, writes nothing
//   … --unit    the backend unit shards: reads each backend-unit.json (artifacts test-results-backend-unit-*), writes unit-shard-durations.json
// Each <dir> is one run: it is searched for every backend-postgres.json (one per shard). With several runs a file's duration is the median
// over the runs that have it (one slow or fast run, a busy runner, does not move it). The file holds only a test file's path and its seconds.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DURATIONS_FILE, UNIT_DURATIONS_FILE } from "./pgShardLib.mjs";

const root = join(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const print = args.includes("--print");
const unit = args.includes("--unit");
const [REPORT, OUT] = unit ? ["backend-unit.json", UNIT_DURATIONS_FILE] : ["backend-postgres.json", DURATIONS_FILE];
const dirs = args.filter((a) => a !== "--print" && a !== "--unit");
if (dirs.length === 0) { console.error("usage: pgShardDurations.mjs [--unit] <folder of one run's downloaded test-results-backend-postgres-* artifacts (--unit: test-results-backend-unit-*)> [<another run's folder>…] [--print]"); process.exit(2); }

const walk = (d, found) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p, found); else if (n === REPORT) found.push(p); } return found; };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const perFile = new Map(); // path → one duration per run that has it
for (const dir of dirs) {
  const reports = walk(dir, []);
  if (reports.length === 0) { console.error(`${dir} 底下沒有 ${REPORT}（要先 gh run download 各分片的 test-results-* artifact）`); process.exit(1); }
  for (const path of reports) {
    const report = JSON.parse(readFileSync(path, "utf8"));
    for (const f of report.testResults ?? []) {
      const name = String(f.name).replaceAll("\\", "/");
      const at = name.indexOf("/packages/backend/");
      if (at < 0 || !Number.isFinite(f.startTime) || !Number.isFinite(f.endTime)) continue;
      const rel = name.slice(at + "/packages/backend/".length);
      perFile.set(rel, [...(perFile.get(rel) ?? []), (f.endTime - f.startTime) / 1000]);
    }
  }
}
const seconds = Object.fromEntries([...perFile].map(([rel, xs]) => [rel, Math.max(1, Math.round(median(xs)))]));
const sorted = Object.fromEntries(Object.entries(seconds).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const text = `{\n${Object.entries(sorted).map(([k, v]) => `  ${JSON.stringify(k)}: ${v}`).join(",\n")}\n}\n`;
if (print) process.stdout.write(text);
else { writeFileSync(join(root, OUT), text); console.log(`${OUT}：${Object.keys(sorted).length} 個測試檔（${dirs.length} 趟 run 的中位數）`); }
