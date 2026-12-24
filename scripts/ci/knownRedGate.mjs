#!/usr/bin/env node
// The merge gate's judgement (scripts/ci/mergeGate.sh, check 1; rules in scripts/ci/knownRedLib.mjs judgeRedRun and
// scripts/ci/mustFixLib.mjs).
//   node scripts/ci/knownRedGate.mjs <tested sha>                          a green run: only that no entry has expired
//   node scripts/ci/knownRedGate.mjs <tested sha> <jobs.json> <results>    a red run: may the list, or the must-fix tier, let it through?
//   node scripts/ci/knownRedGate.mjs record <record.json> <out> <PR>...  after the merge: the reds let through as main's own go
//                                                                          into main's known-red list (written to <out>), one issue each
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
import { KNOWN_RED_FILE, MAX_ENTRIES, expiredEntries, judgeRedRun, parseList, sameTest, taipeiToday } from "./knownRedLib.mjs";
import { MAINS_OWN_ACCEPTS, PROOF_JOB, PROOF_STEP } from "./mainsOwnLib.mjs";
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

const gh = (args) => execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const openIssue = (repo, title, body) => {
  const url = gh(["api", "--method", "POST", `repos/${repo}/issues`, "-f", `title=${title}`, "-f", `body=${body}`, "--jq", ".html_url"]);
  if (!/^https:\/\/github\.com\/.+\/issues\/\d+$/.test(url)) { console.error(`開不了 issue：${url}`); process.exit(1); }
  return url;
};

// After the merge: the reds that were let through as main's own go into main's known-red list, one issue each.
if (process.argv[2] === "record") {
  const [file, out, ...prs] = process.argv.slice(3);
  if (!file || !out || prs.length === 0) { console.error("usage: knownRedGate.mjs record <record.json> <out> <PR>..."); process.exit(2); }
  const repo = process.env.GATE_REPO ?? "oandy-rgb/Onden";
  const text = onMain(KNOWN_RED_FILE);
  if (!text) refuse([`origin/main 沒有 ${KNOWN_RED_FILE}`]);
  const root = JSON.parse(text);
  const listed = parseList(text);
  const added = readJson(file).filter((e) => !listed.some((x) => sameTest(x.test, e.test)));
  if (listed.length + added.length > MAX_ENTRIES) refuse([`main 已知紅清單放不下（${listed.length} + ${added.length} > ${MAX_ENTRIES}）：${added.map((e) => e.test).join("、")}`]);
  for (const e of added) {
    e.issue = openIssue(repo, `main 上的紅：${e.test.split(" > ").at(-1)}（${e.until} 前修好）`,
      `合併閘門放行了這則紅（#${prs.join("、#")}），因為它在 main 上本來就紅。\n\n- 測試：${e.test}\n- 證據：${e.evidence}\n- 重放：\`${e.replay}\`\n- 期限：${e.until}（過了這天，閘門停掉所有合併）\n\n`
      + `修好之後把它從 ${KNOWN_RED_FILE} 刪掉。`);
    console.log(`記進 main 已知紅清單：${e.test}（到期 ${e.until}）→ ${e.issue}`);
  }
  writeFileSync(out, `${JSON.stringify({ ...root, entries: [...listed, ...added] }, null, 2)}\n`);
  process.exit(0);
}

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
  for (const e of added) {
    const body = `合併閘門把這個 MUST-FIX 檢查記進 ${LEDGER_FILE}：它在 #${e.prs.join("、#")} 合併時是紅的，合併照樣進行。\n\n`
      + `- 檢查：${e.check}\n- 失敗的樣子：${e.detail}\n- 期限：${e.due}（過了這天，閘門停掉所有合併，直到修完）\n\n`
      + `修好之後，下一班合併會在檢查通過時把它從帳本刪掉並關掉這張 issue。分級與規則：scripts/ci/guardTiers.json、docs/agents/testing.md。`;
    e.issue = openIssue(repo, `MUST-FIX：${e.check}（${e.due} 前修好）`, body);
    console.log(`記帳：${e.check}（到期 ${e.due}）→ ${e.issue}`);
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
const allJobs = JSON.parse(readFileSync(jobsFile, "utf8")).jobs ?? [];
const jobs = allJobs.filter((j) => required.test(j.name));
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
// What 「is every red main's own?」 needs (scripts/ci/mainsOwnLib.mjs): the run's replay proof and the private merge base.
const base = git(["merge-base", tested, "origin/main"]).trim();
const blob = (ref, file) => { try { return git(["rev-parse", `${ref}:${file}`]).trim(); } catch { return null; } };
// Only the replay job's own artifact: its upload step must have run and succeeded (skipped: whatever bears the name is someone
// else's; uploaded first by someone else: that step failed).
const uploaded = allJobs.some((j) => j.name === PROOF_JOB && j.conclusion === "success" && (j.steps ?? []).some((s) => s.name === PROOF_STEP && s.conclusion === "success"));
const proofFile = uploaded ? process.env.MAINS_OWN_PROOF : undefined;
const mains = {
  accepts: MAINS_OWN_ACCEPTS, base,
  proof: proofFile && existsSync(proofFile) ? (() => { try { return readJson(proofFile); } catch { return null; } })() : null,
  run: { id: process.env.MAINS_OWN_RUN ?? "", url: `https://github.com/oandy-rgb/Onden-open/actions/runs/${process.env.MAINS_OWN_RUN ?? ""}`, sha: process.env.MAINS_OWN_SHA ?? "" },
  sameOnMain: (file) => { const a = blob(tested, file); return a !== null && a === blob("origin/main", file) && a === blob(base, file); },
  exists: (p) => names.has(p) || [...names].some((n) => n.startsWith(`${p}/`)),
};
const { refusals, released, mustFix, mainsOwn = { own: [], record: [], wouldAccept: [], wouldRefuse: [] } } = judgeRedRun({ entries, jobs, results, changed, tree, today, tiers: mainTiers(), mains });
if (!MAINS_OWN_ACCEPTS && mainsOwn.wouldAccept.length + mainsOwn.wouldRefuse.length) {
  const say = mainsOwn.wouldRefuse.length === 0
    ? ["「紅燈是 main 自己的」目前關閉；打開的話，下面這些紅會放行並記進 main 已知紅清單（別的拒絕理由照舊）：", ...mainsOwn.wouldAccept.map((r) => `  會放行：${r.test}（${r.job}，PROPS_SEED=${r.seed}）`)]
    : ["「紅燈是 main 自己的」目前關閉；打開的話也不會放行：", ...mainsOwn.wouldRefuse.map((r) => `  ${r}`)];
  console.log(say.join("\n"));
}
if (refusals.length) refuse(refusals);
for (const r of mainsOwn.own) console.log(`main 自己的紅，放行：${r.test}（${r.job}，PROPS_SEED=${r.seed}）`);
if (process.env.MAINS_OWN_OUT) writeFileSync(process.env.MAINS_OWN_OUT, `${JSON.stringify(mainsOwn.record, null, 2)}\n`);
for (const r of released) console.log(`靠清單放行：${r.test}（${r.job}）→ ${r.issue}`);
for (const f of mustFix) console.log(`MUST-FIX（不擋合併，記帳）：${f.check}`);
writeMustFix([...mustFix, ...laneMustFix()]);
