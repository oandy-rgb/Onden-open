#!/usr/bin/env node
// The known-red list's checks (logic and rules: scripts/ci/knownRedLib.mjs).
//   node scripts/ci/knownRed.mjs check           the guard lane: the list is valid against origin/main's copy, ci.yml writes the results
//   node scripts/ci/knownRed.mjs fresh <dir> [--run <id> --sha <sha>]
//                                                main's run: no fixed-name listed test passed in the per-test results under <dir>;
//                                                with --run/--sha only reports of that run and commit count; seed-wildcard entries never go by this
//   node scripts/ci/knownRed.mjs replay          main, daily: replay each seed-wildcard entry's recorded seed; green means fixed
//   node scripts/ci/knownRed.mjs area <test id>  print what an entry for that test would cover (its import closure and the rest)
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resolveBase } from "../ratchetLib.mjs";
import { KNOWN_RED_FILE, ciResultsProblems, freshLine, freshStatus, parseList, postgresShardProblems, unitShardProblems, runReplays, sameRun, stillListedButPassed, taipeiToday, testArea, testFileOf, validateList } from "./knownRedLib.mjs";

const root = join(import.meta.dirname, "../..");
const [mode, arg] = process.argv.slice(2);
const fail = (lines) => { for (const l of lines) console.error(`  - ${l}`); process.exitCode = 1; };
const workTree = { has: (p) => existsSync(join(root, p)), read: (p) => { try { return readFileSync(join(root, p), "utf8"); } catch { return null; } } };

if (mode === "check") {
  const errors = [];
  let entries = [];
  try { entries = parseList(readFileSync(join(root, KNOWN_RED_FILE), "utf8")); } catch (e) { errors.push(e.message); }
  const resolved = resolveBase(root);
  let base = [];
  if (resolved.fail) errors.push(resolved.fail);
  else {
    try { base = parseList(execFileSync("git", ["show", `${resolved.base}:${KNOWN_RED_FILE}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })); }
    catch { base = []; } // not on main yet: every entry is new
  }
  errors.push(...validateList(entries, { base, today: taipeiToday(), exists: workTree.has }));
  const ciYaml = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8");
  errors.push(...ciResultsProblems(ciYaml), ...unitShardProblems(ciYaml), ...postgresShardProblems(ciYaml, readFileSync(join(root, "scripts/ci/greenRunLib.sh"), "utf8")));
  if (errors.length) { console.error(`main 已知紅清單（${KNOWN_RED_FILE}）有問題：`); fail(errors); }
  else console.log(`main 已知紅清單：${entries.length} 筆，格式、期限與延期都對；ci.yml 每個必跑的 vitest 工作都上傳逐則結果。`);
} else if (mode === "fresh") {
  if (!arg) { console.error("usage: knownRed.mjs fresh <results dir> [--run <id> --sha <sha>]"); process.exit(2); }
  const flag = (n) => { const k = process.argv.indexOf(`--${n}`); return k >= 0 ? process.argv[k + 1] : undefined; };
  const entries = parseList(readFileSync(join(root, KNOWN_RED_FILE), "utf8"));
  let reports = [];
  const walk = (d) => { for (const n of existsSync(d) ? readdirSync(d) : []) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith(".json")) reports.push(JSON.parse(readFileSync(p, "utf8"))); } };
  walk(arg);
  const mine = { runId: flag("run"), sha: flag("sha") };
  if (mine.runId || mine.sha) {
    const all = reports.length;
    reports = reports.filter((r) => sameRun(r, mine));
    if (all > reports.length) console.log(`${all - reports.length} 份逐則結果不是這次 run、這個 commit 寫的：不採用`);
  }
  if (reports.length === 0) console.log("這次沒有逐則結果（測試工作沒跑，或沒有這次 run 的結果）：不比對，不判紅也不判綠");
  const status = freshStatus(entries, reports);
  for (const s of status) console.log(`  - ${freshLine(s)}`);
  const stale = stillListedButPassed(entries, reports);
  if (stale.length) { console.error("清單上的測試在 main 變綠了：", ""); fail(stale); }
  else console.log(`讀了 ${reports.length} 份逐則結果；清單上 ${entries.length} 筆沒有要刪的。`);
} else if (mode === "replay") {
  const entries = parseList(readFileSync(join(root, KNOWN_RED_FILE), "utf8"));
  const { stale, stillRed } = runReplays(entries, (command, cwd) => {
    console.log(`重放（${cwd}）：${command}`);
    return spawnSync("bash", ["-c", command], { cwd: join(root, cwd), stdio: "inherit" }).status ?? 1;
  });
  for (const t of stillRed) console.log(`  - ${t}：用記下的種子重放仍然紅`);
  if (stale.length) { console.error("清單上的測試用記下的種子重放，在 main 變綠了：", ""); fail(stale); }
} else if (mode === "area") {
  if (!arg) { console.error("usage: knownRed.mjs area <test id or file>"); process.exit(2); }
  const { files, prefixes } = testArea(testFileOf(arg), workTree);
  for (const f of [...files].sort()) console.log(f);
  for (const p of [...prefixes].sort()) console.log(`${p}（整個資料夾）`);
} else {
  console.error("usage: knownRed.mjs check | fresh <results dir> | replay | area <test id>");
  process.exit(2);
}
