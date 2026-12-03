#!/usr/bin/env node
// The merge gate's known-red judgement (scripts/ci/mergeGate.sh, check 1; rules in scripts/ci/knownRedLib.mjs judgeRedRun).
//   node scripts/ci/knownRedGate.mjs <tested sha>                          a green run: only that no entry has expired
//   node scripts/ci/knownRedGate.mjs <tested sha> <jobs.json> <results>    a red run: may the list let it through?
// The list is the tested commit's (a train that fixes a test deletes its entry); the train's changes are origin/main to the tested
// commit; the area is computed on the tested commit. <jobs.json> is GitHub's `actions/runs/<id>/jobs` answer (with steps);
// <results> holds one folder per downloaded artifact (test-results-*). The required jobs are the ones greenRunLib.sh names
// (GREEN_RUN_REQUIRED, GREEN_RUN_WANT in the environment). Prints each red let through, with its issue; exit 1 with the reasons
// on a refusal.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWN_RED_FILE, expiredEntries, judgeRedRun, parseList, taipeiToday } from "./knownRedLib.mjs";

const [tested, jobsFile, resultsDir] = process.argv.slice(2);
if (!tested || (jobsFile && !resultsDir)) { console.error("usage: knownRedGate.mjs <tested sha> [<jobs.json> <results dir>]"); process.exit(2); }
const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
const refuse = (lines) => { for (const l of lines) console.error(`  - ${l}`); process.exit(1); };

let entries = [];
try { entries = parseList(git(["show", `${tested}:${KNOWN_RED_FILE}`])); }
catch (e) { if (/JSON|entries/.test(String(e.message))) refuse([e.message]); /* no list in the tested commit: empty */ }
const today = taipeiToday();

if (!jobsFile) {
  const expired = expiredEntries(entries, today);
  if (expired.length) refuse(expired);
  console.log(`main 已知紅清單 ${entries.length} 筆，沒有過期的`);
  process.exit(0);
}

const required = new RegExp(process.env.GREEN_RUN_REQUIRED ?? "^$");
const want = Number(process.env.GREEN_RUN_WANT ?? 0);
const jobs = (JSON.parse(readFileSync(jobsFile, "utf8")).jobs ?? []).filter((j) => required.test(j.name));
if (jobs.length !== want) refuse([`這次 run 的必跑工作有 ${jobs.length} 個，應該是 ${want} 個（還沒跑完，或工作改了名字）`]);
const results = (artifact, file) => {
  const p = join(resultsDir, artifact, file);
  if (!existsSync(p)) return null;
  try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; }
};
const names = new Set(git(["ls-tree", "-r", "--name-only", tested]).split("\n").filter(Boolean));
const cache = new Map();
const tree = {
  has: (p) => names.has(p),
  read: (p) => {
    if (!names.has(p)) return null;
    if (!cache.has(p)) { try { cache.set(p, git(["show", `${tested}:${p}`])); } catch { cache.set(p, null); } }
    return cache.get(p);
  },
};
const changed = git(["diff", "--name-only", "origin/main", tested]).split("\n").filter(Boolean);
const { refusals, released } = judgeRedRun({ entries, jobs, results, changed, tree, today });
if (refusals.length) refuse(refusals);
for (const r of released) console.log(`靠清單放行：${r.test}（${r.job}）→ ${r.issue}`);
