// Sets the backend budgets of bench-budgets.json from two bench-results.json files of the public CI runner
// (Actions → CI → Run workflow with extended=bench, run twice; each run keeps bench-results.json as an artifact).
//
//   node scripts/bench/calibrate.mjs <first bench-results.json> <second bench-results.json> [--dry-run]
//
// For every backend.* and backend.pglite.* metric: mainMedian = the larger of the two medians, median = mainMedian x 1.3
// or mainMedian + MIN_HEADROOM_MS, whichever is larger, rounded up (budgetFor). Postgres ones go to `budgets`, PGlite ones to `pgliteBudgets`; the names it set leave
// `uncalibrated`. frontend.* and bundle.* are not touched. A budget whose limit is a product boundary, not a multiple of
// main, keeps its median (FIXED_LIMITS) and only gets its mainMedian. Refuses results not measured on a GitHub ubuntu-24.04
// runner, or without both drivers: the budgets are for that machine (docs/performance-budgets.md).
// A median or mainMedian that goes UP is written and listed: `npm run ratchet:check` refuses it unless the owner allows it
// (`ratchet-override:` with their link), so say why in the PR.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../lib/paths.mjs";

/** Budgets that are a limit of the product, not main x 1.3: the server's statement timeout (db.ts) for one import's COMMIT. */
export const FIXED_LIMITS = { "backend.commit_5000_notes": 15000 };
export const FACTOR = 1.3;
/** The least room a budget leaves over mainMedian: x 1.3 of a few milliseconds (1.4 ms → 2 ms) is less than one GC pause
 *  or a different runner, and the weekly check would then go red by luck. */
export const MIN_HEADROOM_MS = 10;
const RUNNER_IMAGE = "ubuntu24";

/** Rounded up to a whole number under 100, to three significant figures from there: 47.7 → 48, 173.7 → 174, 14380.8 → 14400. */
export function roundUpBudget(value) {
  const step = value < 100 ? 1 : 10 ** (Math.floor(Math.log10(value)) - 2);
  return Math.round(Math.ceil(value / step - 1e-9) * step * 1000) / 1000;
}

/** The budget for a metric whose main median is `mainMedian` ms. */
export function budgetFor(mainMedian) {
  return roundUpBudget(Math.max(mainMedian * FACTOR, mainMedian + MIN_HEADROOM_MS));
}

const isBackend = (name) => name.startsWith("backend.");

/** The new bench-budgets.json and what changed; throws when the two files cannot set budgets. Pure: no file access. */
export function calibrate(budgetsFile, first, second) {
  for (const [label, r] of [["first", first], ["second", second]]) {
    if (r.meta?.imageOS !== RUNNER_IMAGE) throw new Error(`the ${label} file was measured on ${r.meta?.imageOS ?? "a machine that is not a GitHub runner"}, not ${RUNNER_IMAGE}: budgets come from the public CI runner (docs/performance-budgets.md)`);
    for (const part of ["backend:postgres", "backend:pglite"]) {
      if (!r.meta?.parts?.includes(part)) throw new Error(`the ${label} file has no ${part} measurements; run CI with extended=bench, which measures both drivers`);
    }
  }
  const next = structuredClone(budgetsFile);
  next.budgets ??= {};
  next.pgliteBudgets ??= {};
  const changes = [];
  const names = [...new Set([...Object.keys(first.metrics ?? {}), ...Object.keys(second.metrics ?? {})])].filter(isBackend).sort();
  for (const name of names) {
    const a = first.metrics?.[name], b = second.metrics?.[name];
    if (!a || !b) throw new Error(`${name} is in only one of the two files; measure the same set twice`);
    const pglite = name.startsWith("backend.pglite.");
    const group = pglite ? next.pgliteBudgets : next.budgets;
    if (!pglite && !group[name] && !next.uncalibrated?.[name]) continue; // e.g. search on a Postgres with pgroonga: still `pending`
    const mainMedian = Math.max(a.median, b.median);
    const before = group[name]?.median ?? null;
    const mainBefore = group[name]?.mainMedian ?? null;
    const median = FIXED_LIMITS[name] ?? budgetFor(mainMedian);
    group[name] = { unit: a.unit, median, mainMedian };
    if (next.uncalibrated) delete next.uncalibrated[name];
    // ratchet:check compares both numbers, so either going up is a rise.
    const rises = (before !== null && median > before) || (mainBefore !== null && mainMedian > mainBefore);
    changes.push({ name, before, median, mainMedian, rises });
  }
  if (next.uncalibrated && Object.keys(next.uncalibrated).length === 0) delete next.uncalibrated;
  return { next, changes };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (files.length !== 2) {
    console.error("usage: node scripts/bench/calibrate.mjs <first bench-results.json> <second bench-results.json> [--dry-run]");
    process.exit(2);
  }
  const path = resolve(repoRoot, "bench-budgets.json");
  const [first, second] = files.map((f) => JSON.parse(readFileSync(f, "utf8")));
  let out;
  try { out = calibrate(JSON.parse(readFileSync(path, "utf8")), first, second); } catch (e) { console.error(e.message); process.exit(1); }
  for (const c of out.changes) {
    const was = c.before === null ? "new" : `${c.before} →`;
    console.log(`${c.name.padEnd(42)} ${was} ${c.median}  (mainMedian ${c.mainMedian})${c.rises ? "  RISES" : ""}`);
  }
  const rises = out.changes.filter((c) => c.rises);
  if (rises.length) console.log(`\n${rises.length} budget(s) rise (median or mainMedian): \`npm run ratchet:check\` refuses that without the owner's ratchet-override; say why in the PR.`);
  if (process.argv.includes("--dry-run")) process.exit(0);
  writeFileSync(path, `${JSON.stringify(out.next, null, 2)}\n`);
  console.log("\nbench-budgets.json updated.");
}
