#!/usr/bin/env node
// The merge gate's judgement (scripts/ci/mergeGate.sh, check 1; rules in scripts/ci/knownRedLib.mjs judgeRedRun and
// scripts/ci/mustFixLib.mjs).
//   node scripts/ci/knownRedGate.mjs <tested sha>                          a green run: only that no entry has expired
//   node scripts/ci/knownRedGate.mjs <tested sha> <jobs.json> <results>    a red run: may the list, or the must-fix tier, let it through?
//   node scripts/ci/knownRedGate.mjs freeze <must-fix.json> <PR>...        the MUST-FIX ledger's freeze: may these PRs merge today?
//   node scripts/ci/knownRedGate.mjs ledger <must-fix.json> <out> <PR>...  after the merge: write main's next ledger to <out>,
//                                                                          open an issue per new entry, close the pruned ones' issues
// The known-red list is the tested commit's (a train that fixes a test deletes its entry); the tiers (scripts/ci/guardTiers.json) and
// the MUST-FIX ledger are origin/main's, so a train cannot move its own red to must-fix. The train's changes are origin/main to the
// tested commit; the area is computed on the tested commit. <jobs.json> is GitHub's `actions/runs/<id>/jobs` answer (with steps);
// <results> holds one folder per downloaded artifact (test-results-*). The required jobs are the ones greenRunLib.sh names
// (GREEN_RUN_REQUIRED, GREEN_RUN_WANT in the environment). With MUST_FIX_LANE (the guard lane's guard-lane.json from the run) and
// MUST_FIX_OUT, the must-fix checks red in the run are written to MUST_FIX_OUT as JSON, for freeze and ledger.
// Prints each red let through, with its issue; exit 1 with the reasons on a refusal.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWN_RED_FILE, expiredEntries, judgeRedRun, parseList, taipeiToday } from "./knownRedLib.mjs";
import { LEDGER_FILE, TIERS_FILE, freezeDecision, ledgerText, mergeFindings, nextLedger, parseLedger, parseTiers } from "./mustFixLib.mjs";

const git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
const refuse = (lines) => { for (const l of lines) console.error(`  - ${l}`); process.exit(1); };
const today = taipeiToday();
const onMain = (file) => { try { return git(["show", `origin/main:${file}`]); } catch { return null; } };
const mainTiers = () => { const t = onMain(TIERS_FILE); return t ? parseTiers(t) : null; };
const mainLedger = () => { const t = onMain(LEDGER_FILE); return t ? parseLedger(t) : []; };
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const laneMustFix = () => (process.env.MUST_FIX_LANE ? readJson(process.env.MUST_FIX_LANE).mustFix ?? [] : []);
const writeMustFix = (list) => { if (process.env.MUST_FIX_OUT) writeFileSync(process.env.MUST_FIX_OUT, `${JSON.stringify(mergeFindings(list), null, 2)}\n`); };

if (process.argv[2] === "freeze") {
  const [file, ...prs] = process.argv.slice(3);
  if (!file || prs.length === 0) { console.error("usage: knownRedGate.mjs freeze <must-fix.json> <PR>..."); process.exit(2); }
  const ledger = mainLedger();
  const { refusals, fixes } = freezeDecision({ ledger, mustFix: readJson(file), prs, today });
  if (refusals.length) refuse(refusals);
  for (const c of fixes) console.log(`修好過期的帳本條目：${c}（這次的 run 裡它通過了）`);
  console.log(`MUST-FIX 帳本 ${ledger.length} 筆${fixes.length ? "，凍結中只收修它的 PR：這張修了" : "，沒有過期的"}`);
  process.exit(0);
}

if (process.argv[2] === "ledger") {
  const [file, out, ...prs] = process.argv.slice(3);
  if (!file || !out || prs.length === 0) { console.error("usage: knownRedGate.mjs ledger <must-fix.json> <out> <PR>..."); process.exit(2); }
  const repo = process.env.GATE_REPO ?? "oandy-rgb/Onden";
  const ledger = mainLedger();
  const { kept, pruned, added } = nextLedger({ ledger, mustFix: readJson(file), prs, today });
  const gh = (args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  for (const e of added) {
    const body = `合併閘門把這個 MUST-FIX 檢查記進 ${LEDGER_FILE}：它在 #${e.prs.join("、#")} 合併時是紅的，合併照樣進行。\n\n`
      + `- 檢查：${e.check}\n- 失敗的樣子：${e.detail}\n- 期限：${e.due}（過了這天，閘門停掉所有合併，直到修完）\n\n`
      + `修好之後，下一班合併會在檢查通過時把它從帳本刪掉並關掉這張 issue。分級與規則：scripts/ci/guardTiers.json、docs/agents/testing.md。`;
    const url = gh(["api", "--method", "POST", `repos/${repo}/issues`, "-f", `title=MUST-FIX：${e.check}（${e.due} 前修好）`, "-f", `body=${body}`, "--jq", ".html_url"]);
    if (!/^https:\/\/github\.com\/.+\/issues\/\d+$/.test(url)) { console.error(`開不了 issue：${url}`); process.exit(1); }
    e.issue = url;
    console.log(`記帳：${e.check}（到期 ${e.due}）→ ${url}`);
  }
  for (const e of pruned) {
    const n = e.issue.split("/").at(-1);
    try {
      gh(["api", "--method", "POST", `repos/${repo}/issues/${n}/comments`, "-f", `body=這個檢查在 #${prs.join("、#")} 合併的那一版通過了，合併閘門已把它從 ${LEDGER_FILE} 刪掉。`]);
      gh(["api", "--method", "PATCH", `repos/${repo}/issues/${n}`, "-f", "state=closed"]);
    } catch (err) { console.error(`關不了 ${e.issue}（帳本照樣刪掉）：${String(err.message).slice(0, 200)}`); }
    console.log(`銷帳：${e.check}（${e.issue}）`);
  }
  writeFileSync(out, ledgerText([...kept, ...added]));
  console.log(`MUST-FIX 帳本：留 ${kept.length}、加 ${added.length}、刪 ${pruned.length}`);
  process.exit(0);
}

const [tested, jobsFile, resultsDir] = process.argv.slice(2);
if (!tested || (jobsFile && !resultsDir)) { console.error("usage: knownRedGate.mjs <tested sha> [<jobs.json> <results dir>]"); process.exit(2); }
let entries = [];
try { entries = parseList(git(["show", `${tested}:${KNOWN_RED_FILE}`])); }
catch (e) { if (/JSON|entries/.test(String(e.message))) refuse([e.message]); /* no list in the tested commit: empty */ }

if (!jobsFile) {
  const expired = expiredEntries(entries, today);
  if (expired.length) refuse(expired);
  console.log(`main 已知紅清單 ${entries.length} 筆，沒有過期的`);
  writeMustFix(laneMustFix());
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
const { refusals, released, mustFix } = judgeRedRun({ entries, jobs, results, changed, tree, today, tiers: mainTiers() });
if (refusals.length) refuse(refusals);
for (const r of released) console.log(`靠清單放行：${r.test}（${r.job}）→ ${r.issue}`);
for (const f of mustFix) console.log(`MUST-FIX（不擋合併，記帳）：${f.check}`);
writeMustFix([...mustFix, ...laneMustFix()]);
