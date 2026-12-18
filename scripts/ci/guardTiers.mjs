#!/usr/bin/env node
// The guard tiers in the guard lane (rules: scripts/ci/mustFixLib.mjs).
//   node scripts/ci/guardTiers.mjs check         every guard lane step, CI job and guard test is classified in scripts/ci/guardTiers.json;
//                                                the MUST-FIX ledger is valid and this branch only removed entries (only the merge gate adds)
//   node scripts/ci/guardTiers.mjs lane <dir>    the end of scripts/guard-lane.sh: <dir>/steps.tsv (name, passed|failed, step id) with each
//                                                step's <id>.log and, for a vitest step, <id>.json. Writes <dir>/guard-lane.json
//                                                ({ block, mustFix }), prints must-fix reds as warnings, exits 1 only on a block red.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { resolveBase } from "../ratchetLib.mjs";
import { repoPath, taipeiToday, testFileOf, testsInReport } from "./knownRedLib.mjs";
import {
  LEDGER_FILE, MUST_FIX_DAYS, TIERS_FILE, foundInRepo, judgeLane, overdueEntries, parseLedger, parseTiers, removedButFailing, tiersProblems,
  validateLedger,
} from "./mustFixLib.mjs";

const root = process.env.GUARD_TIERS_ROOT ?? join(import.meta.dirname, "../..");
const [mode, arg] = process.argv.slice(2);
const read = (p) => readFileSync(join(root, p), "utf8");
const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });

function baseLedger() {
  const resolved = resolveBase(root);
  if (resolved.fail) return { fail: resolved.fail };
  try { return { entries: parseLedger(git(["show", `${resolved.base}:${LEDGER_FILE}`])) }; } catch { return { entries: [] }; }
}

if (mode === "check") {
  const errors = [];
  let tiers;
  try { tiers = parseTiers(read(TIERS_FILE)); } catch (e) { console.error(e.message); process.exit(1); }
  errors.push(...tiersProblems(tiers, foundInRepo(root)));
  let entries = [];
  try { entries = parseLedger(read(LEDGER_FILE)); } catch (e) { errors.push(e.message); }
  const base = baseLedger();
  if (base.fail) errors.push(base.fail);
  else errors.push(...validateLedger(entries, { base: base.entries, tiers }));
  if (errors.length) { console.error("守門分級或 MUST-FIX 帳本有問題："); for (const e of errors) console.error(`  - ${e}`); process.exit(1); }
  const t = (s) => Object.values(tiers[s]);
  const count = (s) => `${t(s).filter((v) => v.tier === "block").length} block／${t(s).filter((v) => v.tier === "must-fix").length} must-fix`;
  console.log(`守門分級完整：通道步驟 ${count("laneSteps")}、CI 工作 ${count("ciJobs")}、守門測試 ${count("guardTests")}；MUST-FIX 帳本 ${entries.length} 筆`);
  const overdue = overdueEntries(entries, taipeiToday());
  for (const e of entries) console.log(`  帳本：${e.check}（到期 ${e.due}${overdue.includes(e) ? "，已過期：合併停止，直到修完" : ""}）→ ${e.issue}`);
} else if (mode === "lane") {
  if (!arg) { console.error("usage: guardTiers.mjs lane <results dir>"); process.exit(2); }
  let tiers;
  try { tiers = parseTiers(read(TIERS_FILE)); } catch (e) { console.error(`${e.message}：每個紅都當 block`); tiers = { laneSteps: {}, ciJobs: {}, ciSteps: {}, guardTests: {} }; }
  const steps = readFileSync(join(arg, "steps.tsv"), "utf8").split("\n").filter(Boolean).map((line) => {
    const [name, status, id] = line.split("\t");
    const json = join(arg, `${id}.json`);
    let report = null;
    if (existsSync(json)) { try { report = JSON.parse(readFileSync(json, "utf8")); } catch { report = null; } }
    const log = join(arg, `${id}.log`);
    const tail = existsSync(log) ? readFileSync(log, "utf8").replace(/\x1b\[[0-9;]*m/g, "").trimEnd().split("\n").slice(-6).join("\n") : "";
    return { name, status, report, tail };
  });
  const verdict = judgeLane(steps, tiers, { testsOf: testsInReport, fileOf: testFileOf, repoPathOf: repoPath });
  // A branch that removed a ledger entry must show the check passing here.
  try {
    const base = baseLedger();
    if (!base.fail) for (const why of removedButFailing(parseLedger(read(LEDGER_FILE)), base.entries, verdict.mustFix)) verdict.block.push({ step: "guard tiers and must-fix ledger", why });
  } catch { /* the check step reports a broken ledger */ }
  writeFileSync(join(arg, "guard-lane.json"), `${JSON.stringify(verdict, null, 2)}\n`);
  if (verdict.mustFix.length) {
    console.log(`\nMUST-FIX（不擋合併；合併閘門會記進 ${LEDGER_FILE}，${MUST_FIX_DAYS} 天內要修，過期就停掉所有合併）：`);
    for (const f of verdict.mustFix) console.log(`  ! ${f.check}\n      ${f.detail.split("\n").join("\n      ")}`);
  }
  if (verdict.block.length) {
    console.log("\nBLOCK（擋合併）：");
    for (const b of verdict.block) console.log(`  x ${b.step}：${b.why}`);
    process.exit(1);
  }
} else {
  console.error("usage: guardTiers.mjs check | lane <results dir>");
  process.exit(2);
}
