// `npm run bench:check`: bench-results.json against bench-budgets.json. Exits 1 when
//   - a metric's median is over its budget;
//   - a budgeted metric of a part this run measured is missing (a skipped one, e.g. search without pgroonga, is
//     reported but does not fail; a part the run did not measure, `npm run bench -- --only=backend`, is not checked);
//   - a measured metric has no budget, or is listed in `uncalibrated` (its budget waits for the CI runner's numbers:
//     scripts/bench/calibrate.mjs);
//   - a `tightenAfter` entry is past its due date or has none (scripts/bench/tightenAfter.mjs).
// Budgets live in `budgets`, for the PGlite driver in `pgliteBudgets`, and for the long mode in `longrunBudgets` (docs/performance-budgets.md).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { repoRoot } from "../lib/paths.mjs";
import { formatValue, renderTable } from "./table.mjs";
import { overdueTightenAfter, utcToday } from "./tightenAfter.mjs";

const root = repoRoot;
const read = (file) => JSON.parse(readFileSync(resolve(root, file), "utf8"));

/** Which part of `npm run bench` measures a metric; bench-results.json `meta.parts` lists the parts a run measured (`longrun`: the long mode). */
const partOf = (metric) => (metric.startsWith("backend.pglite.") ? "backend:pglite" : metric.split(".")[0] === "backend" ? "backend:postgres" : metric.split(".")[0]);

const config = read("bench-budgets.json");
const { pending = {}, notTightened = {}, uncalibrated = {} } = config;
const budgets = { ...config.budgets, ...config.pgliteBudgets, ...config.longrunBudgets };
const problems = [];

for (const name of Object.keys(config.pgliteBudgets ?? {})) {
  if (!name.startsWith("backend.pglite.")) problems.push(`pgliteBudgets: ${name} does not start with backend.pglite. (it would replace a Postgres budget).`);
}
for (const { branch, problem, metrics } of overdueTightenAfter(config.tightenAfter, utcToday())) {
  problems.push(`tightenAfter: ${branch} ${problem}${metrics.length ? `: ${metrics.join(", ")}` : ""}. `
    + "Once it is merged, measure main twice on the CI runner (docs/performance-budgets.md), set those budgets, and delete the entry.");
}

for (const name of Object.keys(config.longrunBudgets ?? {})) {
  if (!name.startsWith("longrun.")) problems.push(`longrunBudgets: ${name} does not start with longrun. (it would replace another part's budget).`);
}
if (!existsSync(resolve(root, "bench-results.json"))) {
  for (const p of problems) console.error(p);
  console.error("No bench-results.json; run `npm run bench` first.");
  process.exit(2);
}
const results = read("bench-results.json");
// A file written before `meta.parts` existed measured everything.
const measured = new Set(results.meta?.parts ?? ["backend:postgres", "frontend", "bundle"]);

let failed = 0;
const rows = [];
for (const [name, budget] of Object.entries(budgets)) {
  if (!measured.has(partOf(name))) { rows.push([name, formatValue(budget.median, budget.unit), "not run", "", "-"]); continue; }
  const now = results.metrics?.[name];
  if (!now) {
    const why = results.skipped?.[name];
    if (!why) failed++;
    rows.push([name, formatValue(budget.median, budget.unit), why ? "skipped" : "missing", "", why ? "skipped" : "FAIL"]);
    continue;
  }
  const delta = ((now.median - budget.median) / budget.median) * 100;
  const over = now.median > budget.median;
  // An uncalibrated budget is not a regression: it fails below, as "not calibrated yet".
  if (over && !uncalibrated[name]) failed++;
  const result = uncalibrated[name] ? "UNCALIBRATED" : over ? "FAIL" : "ok";
  rows.push([name, formatValue(budget.median, budget.unit), formatValue(now.median, now.unit), `${delta >= 0 ? "+" : ""}${delta.toFixed(0)}%`, result]);
}
for (const [name, now] of Object.entries(results.metrics ?? {})) {
  if (budgets[name] || pending[name] || !measured.has(partOf(name))) continue;
  rows.push([name, "none", formatValue(now.median, now.unit), "", uncalibrated[name] ? "UNCALIBRATED" : "NO BUDGET"]);
  if (!uncalibrated[name]) problems.push(`${name} was measured but has no budget and is not in \`pending\`.`);
}
const waiting = Object.keys(uncalibrated).filter((name) => measured.has(partOf(name)));
if (waiting.length) {
  problems.push(`${waiting.length} budget(s) are not calibrated on the CI runner yet (\`uncalibrated\`): ${waiting.join(", ")}. `
    + "Run CI with extended=bench twice, then `node scripts/bench/calibrate.mjs <first> <second>` (docs/performance-budgets.md).");
}

console.log(renderTable(["metric", "budget", "now", "± budget", "result"], rows, [false, true, true, true, false]));
for (const [name, why] of Object.entries(pending)) console.log(`no budget yet: ${name} (${why})`);
for (const [name, why] of Object.entries(notTightened)) console.log(`budget not tightened: ${name} (${why})`);
console.log(`\nbench-results.json from ${results.meta?.commit ?? "?"} (${results.meta?.date ?? "?"}), ${results.meta?.runs ?? "?"} runs per metric, parts: ${[...measured].join(", ")}.`);
for (const p of problems) console.error(`\n${p}`);
if (failed) console.error(`\n${failed} metric(s) over budget or missing. A single failure on a noisy machine: rerun \`npm run bench\` first; a real regression repeats.`);
if (failed || problems.length) process.exit(1);
console.log("\nAll budgets met.");
