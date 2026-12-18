// Two tiers of checks (owner 2026-12-10: 「改成不會擋合併 但之後一定要修」, then 「停所有合併，直到修完」 with a 3-day term).
//   block     red means no merge: behaviour tests, migrations and data shape, permission and security boundaries, publish scan,
//             critical/high advisories, build and type errors, the merge gate's own checks.
//   must-fix  red does not stop a merge: the merge gate merges and writes the check into the ledger
//             (scripts/ci/must-fix-on-main.json) with a due date 3 days on; once any entry is past due the gate refuses every PR
//             except one whose run shows an overdue check passing.
// One declared list says which check is which (scripts/ci/guardTiers.json); anything not on it counts as block.
// This file holds the rules; the callers:
//   scripts/ci/guardTiers.mjs check     guard lane step: every guard classified, the ledger valid and grown only by the gate
//   scripts/ci/guardTiers.mjs lane      end of the guard lane: which failed steps are must-fix (a warning) and which block
//   scripts/ci/knownRedLib.mjs          judgeRedRun: a red CI job whose failures are all must-fix is not a refusal
//   scripts/ci/knownRedGate.mjs         the merge gate: freeze decision, and the ledger after a merge
// Tests: packages/markdown/src/test/guards/guardTiers.guard.test.ts; the gate end to end: scripts/merge-gate-selftest.sh.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const TIERS_FILE = "scripts/ci/guardTiers.json";
export const LEDGER_FILE = "scripts/ci/must-fix-on-main.json";
export const MUST_FIX_DAYS = 3;
const TIER_NAMES = ["block", "must-fix"];
const SECTIONS = ["laneSteps", "ciJobs", "ciSteps", "guardTests"];
const ISSUE_LINK = /^https:\/\/github\.com\/oandy-rgb\/Onden\/issues\/\d+$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** The check id of a guard lane step and of a CI step; a test file's check id is its repo path. */
export const LANE_PREFIX = "guard lane › ";
export const laneCheck = (step) => `${LANE_PREFIX}${step}`;
export const ciStepCheck = (job, step) => `${job} › ${step}`;

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const validDay = (d) => typeof d === "string" && DAY.test(d) && addDays(d, 0) === d;

export function parseTiers(text) {
  let root;
  try { root = JSON.parse(text); } catch (e) { throw new Error(`${TIERS_FILE} 不是有效的 JSON：${e.message}`); }
  for (const s of SECTIONS) if (!root || typeof root[s] !== "object" || Array.isArray(root[s])) throw new Error(`${TIERS_FILE} 要有 ${s} 物件`);
  return root;
}

/** A CI job name in a run (`Backend — real Postgres (3/4)`) against a declared one with a matrix template (`… (${{ matrix.shard }}/4)`). */
const nameMatches = (declared, actual) => {
  if (declared === actual) return true;
  if (!declared.includes("${{")) return false;
  const re = new RegExp(`^${declared.split(/\$\{\{[^}]*\}\}/).map((p) => p.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&")).join(".+")}$`);
  return re.test(actual);
};

/**
 * What the declared list says of one check. Unclassified is block (the safe side).
 *   tierOf(tiers, { laneStep: "change notes" }) → "must-fix"
 *   tierOf(tiers, { test: "packages/frontend/src/test/guards/dup.guard.test.ts" }) → "must-fix"
 *   tierOf(tiers, { job: "Frontend — lint · typecheck · unit · build", step: "Boot bundle budget" }) → "must-fix"
 */
export function tierOf(tiers, { laneStep, test, job, step }) {
  let hit;
  if (laneStep !== undefined) hit = tiers.laneSteps[laneStep];
  else if (test !== undefined) hit = tiers.guardTests[test];
  else if (job !== undefined && step !== undefined) {
    const key = Object.keys(tiers.ciSteps).find((k) => { const [j, s] = k.split(" › "); return s === step && nameMatches(j, job); });
    hit = key ? tiers.ciSteps[key] : undefined;
  }
  return hit?.tier === "must-fix" ? "must-fix" : "block";
}

/** Is this ledger check id a must-fix check of the declared list? (the ledger holds nothing else) */
export function isMustFixCheck(tiers, check) {
  if (typeof check !== "string") return false;
  if (check.startsWith(LANE_PREFIX)) return tierOf(tiers, { laneStep: check.slice(LANE_PREFIX.length) }) === "must-fix";
  if (tiers.guardTests[check]) return tiers.guardTests[check].tier === "must-fix";
  const i = check.lastIndexOf(" › ");
  return i > 0 && tierOf(tiers, { job: check.slice(0, i), step: check.slice(i + 3) }) === "must-fix";
}

// ---- what exists, to be classified ----

/** The step names of scripts/guard-lane.sh: each `step "<name>" …` line. */
export const laneStepsIn = (script) => [...script.matchAll(/^\s*step\s+"([^"]+)"/gm)].map((m) => m[1]);

/** Every job of a workflow file: `{ key, name }` (name is the raw `name:`, matrix templates included, or the key). */
export function jobsIn(yaml) {
  const lines = yaml.split("\n");
  const at = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (at < 0) return [];
  const jobs = [];
  for (let i = at + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i])) break;
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(lines[i]);
    if (!m) continue;
    let name = m[1];
    for (let k = i + 1; k < lines.length && !/^ {2}\S/.test(lines[k]) && !/^\S/.test(lines[k]); k++) {
      const n = /^ {4}name:\s*(.*)$/.exec(lines[k]);
      if (n) { name = n[1].trim().replace(/^"(.*)"$/, "$1"); break; }
    }
    jobs.push({ key: m[1], name });
  }
  return jobs;
}

/** The step names of one ci.yml job, by its `name:`. */
export function stepsOfJob(yaml, jobName) {
  const job = jobsIn(yaml).find((j) => j.name === jobName);
  if (!job) return null;
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => l === `  ${job.key}:`);
  const steps = [];
  for (let i = start + 1; i < lines.length && !/^ {2}\S/.test(lines[i]) && !/^\S/.test(lines[i]); i++) {
    const m = /^ {6}- name:\s*(.*)$/.exec(lines[i]);
    if (m) steps.push(m[1].trim().replace(/^"(.*)"$/, "$1"));
  }
  return steps;
}

/**
 * The declared list against what exists (guard lane step `guard tiers and must-fix ledger`, and the guard test).
 * `found`: { laneSteps: [name], ciJobs: ["<file>#<key>"], guardTests: [repo path], ciStepsExist(job, step) → bool, testExists(path) → bool }.
 * Returns one message per problem: an unclassified guard, a declared one that no longer exists, a bad tier or an empty reason.
 */
export function tiersProblems(tiers, found) {
  const problems = [];
  for (const s of SECTIONS) for (const [k, v] of Object.entries(tiers[s])) {
    if (!v || !TIER_NAMES.includes(v.tier)) problems.push(`${TIERS_FILE} 的 ${s}「${k}」：tier 要是 ${TIER_NAMES.join(" 或 ")}`);
    if (!v || typeof v.reason !== "string" || v.reason.trim().length < 4) problems.push(`${TIERS_FILE} 的 ${s}「${k}」：要寫一行理由`);
  }
  const unclassified = (section, names, what) => {
    for (const n of names) if (!(n in tiers[section])) problems.push(`${what}「${n}」沒有分級：在 ${TIERS_FILE} 的 ${section} 加上 tier（block 或 must-fix）與一行理由；沒分級的一律當 block`);
  };
  unclassified("laneSteps", found.laneSteps, "守門通道的步驟");
  unclassified("ciJobs", found.ciJobs, "CI 工作");
  unclassified("guardTests", found.guardTests, "守門測試");
  const gone = (section, names, what) => {
    const have = new Set(names);
    for (const n of Object.keys(tiers[section])) if (!have.has(n)) problems.push(`${TIERS_FILE} 的 ${section} 列了「${n}」，但${what}裡沒有它：刪掉或改名`);
  };
  gone("laneSteps", found.laneSteps, " scripts/guard-lane.sh ");
  gone("ciJobs", found.ciJobs, " workflow ");
  for (const t of Object.keys(tiers.guardTests)) if (!found.guardTests.includes(t) && !found.testExists(t)) problems.push(`${TIERS_FILE} 的 guardTests 列了「${t}」，這個測試檔不存在：刪掉或改名`);
  for (const k of Object.keys(tiers.ciSteps)) {
    const i = k.indexOf(" › ");
    if (i < 0 || !found.ciStepsExist(k.slice(0, i), k.slice(i + 3))) problems.push(`${TIERS_FILE} 的 ciSteps「${k}」不是 ci.yml 裡某個工作的某一步（寫成「<工作名> › <步驟名>」）`);
  }
  return problems;
}

/** What exists to be classified in the checkout at `root`: the input of tiersProblems. */
export function foundInRepo(root) {
  const read = (p) => readFileSync(join(root, p), "utf8");
  const workflows = readdirSync(join(root, ".github/workflows")).filter((f) => /\.ya?ml$/.test(f)).sort();
  const ci = read(".github/workflows/ci.yml");
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return {
    laneSteps: laneStepsIn(read("scripts/guard-lane.sh")),
    ciJobs: workflows.flatMap((f) => jobsIn(read(`.github/workflows/${f}`)).map((j) => `.github/workflows/${f}#${j.key}`)),
    guardTests: files.split("\n").filter((f) => /\.guard\.test\.tsx?$/.test(f) && existsSync(join(root, f))),
    ciStepsExist: (job, step) => (stepsOfJob(ci, job) ?? []).includes(step),
    testExists: (p) => existsSync(join(root, p)),
  };
}

// ---- failures → checks ----

const firstLine = (s) => String(s ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
const short = (s, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A ledger detail from the failed tests of one file: `{ id, failureMessages }`. */
export const testDetail = (failed) => short(`${failed.length} 則紅：${failed.slice(0, 3).map((t) => `${t.id.split(" > ").slice(1).join(" > ")}（${firstLine(t.failureMessages?.[0])}）`).join("；")}`);

/** Merge must-fix findings by check id (the same check may fail in two places: the guard lane and a CI job). */
export function mergeFindings(...lists) {
  const by = new Map();
  for (const f of lists.flat()) if (f && !by.has(f.check)) by.set(f.check, f);
  return [...by.values()].sort((a, b) => a.check.localeCompare(b.check));
}

/**
 * One failed vitest step whose report is `report` (scripts/lib/testResultsReporter.mjs): is every failure a must-fix test file?
 * Returns `{ mustFix: [{ check, detail }], block: [reason] }`. A failure outside a test (file error, hook, unhandled error,
 * unexpected skip, interrupted run) is block: the run did not say which tests it covers.
 * `testsOf(report)` lists `{ id, status, failureMessages }`, `fileOf(id)` the repo path of a test id (both from knownRedLib).
 */
export function splitReport(report, tiers, { testsOf, fileOf, repoPathOf }) {
  const block = [];
  if (!report?.onden) return { mustFix: [], block: ["沒有逐則結果（型別檢查、安裝或測試之前就壞了）"] };
  const o = report.onden;
  if (o.unhandledErrors > 0) block.push(`${o.unhandledErrors} 個測試以外的錯誤`);
  if (o.unexpectedSkips > 0) block.push("有沒登記的略過（skip gate）");
  if (o.reason === "interrupted") block.push("被中斷，結果不完整");
  for (const f of report.testResults ?? []) if (f.message) block.push(`${repoPathOf(f.name)} 整個檔案出錯`);
  const failed = testsOf(report).filter((t) => t.status === "failed");
  if (failed.length === 0 && block.length === 0) block.push("紅了，逐則結果裡卻沒有紅的測試");
  const byFile = new Map();
  for (const t of failed) { const f = fileOf(t.id); byFile.set(f, [...(byFile.get(f) ?? []), t]); }
  const mustFix = [];
  for (const [file, tests] of byFile) {
    if (tierOf(tiers, { test: file }) === "must-fix") mustFix.push({ check: file, detail: testDetail(tests) });
    else block.push(`${file} 紅了（${tests.length} 則），它是 block`);
  }
  return { mustFix, block };
}

/**
 * The guard lane's verdict (scripts/guard-lane.sh → guardTiers.mjs lane). `steps`: `[{ name, status: "passed"|"failed", report, tail }]`
 * (report: the step's vitest results or null; tail: the last lines of its output). Returns `{ block: [{ step, why }], mustFix: [{ check, detail }] }`.
 */
export function judgeLane(steps, tiers, helpers) {
  const block = [];
  let mustFix = [];
  for (const s of steps) {
    if (s.status !== "failed") continue;
    if (tierOf(tiers, { laneStep: s.name }) === "must-fix") { mustFix.push({ check: laneCheck(s.name), detail: short(s.tail ?? "") }); continue; }
    if (!s.report) { block.push({ step: s.name, why: "block 的步驟紅了" }); continue; }
    const split = splitReport(s.report, tiers, helpers);
    if (split.block.length) block.push({ step: s.name, why: split.block.join("；") });
    else mustFix = mustFix.concat(split.mustFix);
  }
  return { block, mustFix: mergeFindings(mustFix) };
}

// ---- the ledger ----

export const LEDGER_FIELDS = ["check", "prs", "detail", "issue", "added", "due"];

export function parseLedger(text) {
  let root;
  try { root = JSON.parse(text); } catch (e) { throw new Error(`${LEDGER_FILE} 不是有效的 JSON：${e.message}`); }
  if (!root || typeof root !== "object" || !Array.isArray(root.entries)) throw new Error(`${LEDGER_FILE} 要有 entries 陣列`);
  return root.entries;
}

/** The ledger file's text for these entries (the 說明 stays the same). */
export const ledgerText = (entries) => `${JSON.stringify({
  "說明": `MUST-FIX 帳本（只有合併閘門 scripts/ci/mergeGate.sh 會加）。每筆：check（守門通道步驟「${LANE_PREFIX}<步驟>」、測試檔路徑，或「<CI 工作> › <步驟>」）、prs（帶著它合進來的 PR）、detail、issue、added、due（added 加 ${MUST_FIX_DAYS} 天）。任何一筆過了 due，閘門停掉所有合併，只收在它的 run 裡讓那個檢查通過的 PR。檢查在 main 通過時由閘門刪掉；修的 PR 也可以自己刪（守門通道會確認那個檢查在這棵樹上真的過了）。分級：scripts/ci/guardTiers.json。`,
  entries,
}, null, 2)}\n`;

/**
 * The guard lane's check of the ledger. `base`: the ledger on the merge-base with origin/main. A branch may only remove entries:
 * one that is new or changed here was not written by the merge gate.
 */
export function validateLedger(entries, { base = [], tiers }) {
  const errors = [];
  const before = new Map(base.map((e) => [e?.check, e]));
  const seen = new Set();
  entries.forEach((e, i) => {
    const at = `第 ${i + 1} 筆${typeof e?.check === "string" ? `（${e.check}）` : ""}`;
    if (!e || typeof e !== "object" || Array.isArray(e)) { errors.push(`${at}：不是物件`); return; }
    for (const f of LEDGER_FIELDS) if (!(f in e)) errors.push(`${at}：缺 ${f}`);
    for (const f of Object.keys(e)) if (!LEDGER_FIELDS.includes(f)) errors.push(`${at}：不認得的欄位 ${f}`);
    if (seen.has(e.check)) errors.push(`${at}：同一個檢查列了兩次`);
    seen.add(e.check);
    if (!isMustFixCheck(tiers, e.check)) errors.push(`${at}：check 不是 ${TIERS_FILE} 裡的 must-fix 檢查（block 的紅不能記帳放行）`);
    if (!Array.isArray(e.prs) || e.prs.length === 0 || !e.prs.every((n) => Number.isInteger(n) && n > 0)) errors.push(`${at}：prs 要列出帶它合進來的 PR 編號`);
    if (typeof e.detail !== "string" || !e.detail.trim()) errors.push(`${at}：detail 要寫失敗的樣子`);
    if (typeof e.issue !== "string" || !ISSUE_LINK.test(e.issue)) errors.push(`${at}：issue 要是本 repo 的 issue 連結`);
    if (!validDay(e.added) || !validDay(e.due)) errors.push(`${at}：added 與 due 要是 YYYY-MM-DD`);
    else if (e.due !== addDays(e.added, MUST_FIX_DAYS)) errors.push(`${at}：due 要是 added 加 ${MUST_FIX_DAYS} 天（${addDays(e.added, MUST_FIX_DAYS)}），不能延`);
    const was = before.get(e.check);
    if (!was) errors.push(`${at}：這個分支加了一筆；帳本只由合併閘門加（MUST-FIX 的紅照樣合，閘門會記）`);
    else if (JSON.stringify(was) !== JSON.stringify(e)) errors.push(`${at}：這個分支改了這一筆；只能整筆刪掉（修好之後），不能改期限或內容`);
  });
  return errors;
}

/** Entries the branch removed whose check still fails here: a removal needs the check to pass on this tree. */
export const removedButFailing = (entries, base, mustFix) => {
  const kept = new Set(entries.map((e) => e.check));
  const failing = new Set(mustFix.map((f) => f.check));
  return base.filter((e) => !kept.has(e.check) && failing.has(e.check))
    .map((e) => `刪掉了帳本上的「${e.check}」，但它在這裡還是紅的：修好才能刪（${e.issue}）`);
};

export const overdueEntries = (entries, today) => entries.filter((e) => typeof e?.due === "string" && e.due < today);

/**
 * The merge gate's freeze rule. `ledger`: main's ledger; `mustFix`: the must-fix checks red in the tested run; `prs`: the PRs to merge.
 * No overdue entry: nothing to say. Some overdue: one PR only, its run shows at least one overdue check passing, and no must-fix
 * check is red there that the ledger does not already hold. Returns `{ refusals, fixes: [check] }`.
 */
export function freezeDecision({ ledger, mustFix, prs, today }) {
  const overdue = overdueEntries(ledger, today);
  if (overdue.length === 0) return { refusals: [], fixes: [] };
  const failing = new Set(mustFix.map((f) => f.check));
  const list = overdue.map((e) => `「${e.check}」到期 ${e.due}（${e.issue}）`).join("、");
  const refusals = [];
  if (prs.length !== 1) refusals.push(`MUST-FIX 帳本有過期的條目（${list}）：停掉所有合併，一次只合一張修它的 PR`);
  const fixes = overdue.filter((e) => !failing.has(e.check)).map((e) => e.check);
  if (fixes.length === 0) refusals.push(`MUST-FIX 帳本有過期的條目（${list}），這次的 run 裡它們都還是紅的：停掉所有合併，直到修完`);
  const fresh = mustFix.filter((f) => !ledger.some((e) => e.check === f.check));
  if (fresh.length) refusals.push(`帳本凍結中，這次又有新的 MUST-FIX 紅（${fresh.map((f) => f.check).join("、")}）：凍結期間不收新的`);
  return { refusals, fixes: refusals.length ? [] : fixes };
}

/**
 * The ledger after the tested tree reached main. Entries whose check passed there go (`pruned`); checks red there that the ledger
 * does not hold come in (`added`, without an issue yet: the gate opens it). Entries still red stay as they are.
 */
export function nextLedger({ ledger, mustFix, prs, today }) {
  const failing = new Map(mustFix.map((f) => [f.check, f]));
  const kept = ledger.filter((e) => failing.has(e.check));
  const pruned = ledger.filter((e) => !failing.has(e.check));
  const added = mustFix.filter((f) => !ledger.some((e) => e.check === f.check))
    .map((f) => ({ check: f.check, prs: [...prs].map(Number), detail: f.detail, issue: null, added: today, due: addDays(today, MUST_FIX_DAYS) }));
  return { kept, pruned, added };
}
