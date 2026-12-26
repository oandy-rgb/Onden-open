// Guard: bench-budgets.json `tightenAfter` is read by a program, not by memory. An entry past its due date, or without one,
// fails here (every CI run) and in `npm run bench:check` (the bench job). Logic: scripts/bench/tightenAfter.mjs;
// the backend budgets' calibration from two CI runs: scripts/bench/calibrate.mjs (docs/performance-budgets.md).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { overdueTightenAfter, utcToday } from "../../../../../scripts/bench/tightenAfter.mjs";
import { budgetFor, calibrate, roundUpBudget } from "../../../../../scripts/bench/calibrate.mjs";

const repoRoot = resolve(__dirname, "../../../../..");
const budgetsFile = () => JSON.parse(readFileSync(resolve(repoRoot, "bench-budgets.json"), "utf8"));

describe("bench-budgets.json in this repository", () => {
  it("lists no tightenAfter entry that is past due or has no due date", () => {
    const overdue = overdueTightenAfter(budgetsFile().tightenAfter, utcToday());
    expect(overdue, overdue.map((o) => `${o.branch} ${o.problem}: tighten ${o.metrics.join(", ")}`).join("\n")).toEqual([]);
  });
});

describe("which tightenAfter entries are due", () => {
  const entry = (due: unknown, metrics: Record<string, string> = { "backend.a": "why" }) => ({ due, metrics });

  it("an entry is red only after its due date, never on a merge", () => {
    const list = { "perf/x": entry("2026-12-10") };
    expect(overdueTightenAfter(list, "2026-12-09")).toEqual([]);
    expect(overdueTightenAfter(list, "2026-12-10")).toEqual([]);
    expect(overdueTightenAfter(list, "2026-12-11")).toEqual([{ branch: "perf/x", problem: "past due 2026-12-10", metrics: ["backend.a"] }]);
  });

  it("an entry without a usable due date, or without metrics, is red at once", () => {
    for (const due of [undefined, "", "soon", "2026-13-40", "2026/12/10"]) {
      expect(overdueTightenAfter({ "perf/x": entry(due) }, "2026-12-01")).toHaveLength(1);
    }
    expect(overdueTightenAfter({ "perf/x": { "backend.a": "why" } }, "2026-12-01")).toEqual([{ branch: "perf/x", problem: 'has no due date ("due": "YYYY-MM-DD")', metrics: ["backend.a"] }]);
    expect(overdueTightenAfter({ "perf/x": entry("2026-12-10", {}) }, "2026-12-01")[0].problem).toBe("lists no metrics");
  });

  it("reads no git history, so it answers the same in the public repository (single-parent sync commits, no merge commits)", () => {
    const source = readFileSync(resolve(repoRoot, "scripts/bench/tightenAfter.mjs"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(source).not.toMatch(/child_process|execFile|spawn|\bgit\b/);
    expect(overdueTightenAfter.length).toBe(2);
  });

  it("refuses a today that is not a date instead of passing", () => {
    expect(() => overdueTightenAfter({}, "today")).toThrow(/YYYY-MM-DD/);
  });
});

describe("calibrating the backend budgets from two CI runs", () => {
  const run = (medians: Record<string, number>, meta: Record<string, unknown> = {}) => ({
    meta: { imageOS: "ubuntu24", parts: ["backend:postgres", "backend:pglite"], ...meta },
    metrics: Object.fromEntries(Object.entries(medians).map(([name, median]) => [name, { unit: "ms", median }])),
  });
  const file = {
    about: "…",
    budgets: {
      "backend.tag_catalog": { unit: "ms", median: 165, mainMedian: 124.98 },
      "backend.commit_5000_notes": { unit: "ms", median: 15000, mainMedian: 1835 },
      "frontend.decode_bootstrap_wire": { unit: "ms", median: 105, mainMedian: 77.51 },
    },
    uncalibrated: { "backend.tag_catalog": "待填", "backend.commit_5000_notes": "待填", "backend.pglite.tag_catalog": "待填" },
  };

  it("rounds a budget up the way the existing ones are", () => {
    expect(roundUpBudget(47.71)).toBe(48);
    expect(roundUpBudget(173.7)).toBe(174);
    expect(roundUpBudget(14380.8)).toBe(14400);
    expect(roundUpBudget(180)).toBe(180);
  });

  it("leaves at least MIN_HEADROOM_MS over a fast metric: 1.4 ms is not given 2 ms", () => {
    expect(budgetFor(1.4)).toBe(12);
    expect(budgetFor(32)).toBe(42);
    expect(budgetFor(300)).toBe(390);
  });

  it("calls a rise of mainMedian alone a rise (ratchet:check compares it too)", () => {
    const first = run({ "backend.commit_5000_notes": 2000, "backend.tag_catalog": 50 });
    const second = run({ "backend.commit_5000_notes": 2100, "backend.tag_catalog": 40 });
    const { changes } = calibrate(file, first, second);
    expect(changes.find((c) => c.name === "backend.commit_5000_notes")).toMatchObject({ median: 15000, rises: true });
    expect(changes.find((c) => c.name === "backend.tag_catalog")).toMatchObject({ median: 65, mainMedian: 50, rises: false });
  });

  it("takes the larger median of the two runs x 1.3, keeps a product limit, clears uncalibrated", () => {
    const first = run({ "backend.tag_catalog": 40, "backend.commit_5000_notes": 2000, "backend.pglite.tag_catalog": 300, "frontend.decode_bootstrap_wire": 1 });
    const second = run({ "backend.tag_catalog": 50, "backend.commit_5000_notes": 2100, "backend.pglite.tag_catalog": 280, "frontend.decode_bootstrap_wire": 1 });
    const { next } = calibrate(file, first, second);
    expect(next.budgets["backend.tag_catalog"]).toEqual({ unit: "ms", median: 65, mainMedian: 50 });
    expect(next.budgets["backend.commit_5000_notes"]).toEqual({ unit: "ms", median: 15000, mainMedian: 2100 });
    expect(next.pgliteBudgets["backend.pglite.tag_catalog"]).toEqual({ unit: "ms", median: 390, mainMedian: 300 });
    expect(next.uncalibrated).toBeUndefined();
  });

  it("sets the frontend budgets from the same CI runs and drops their notTightened note", () => {
    const noted = { ...file, notTightened: { "frontend.decode_bootstrap_wire": "…", "frontend.not_measured": "…" } };
    const meta = { parts: ["backend:postgres", "backend:pglite", "frontend", "bundle"] };
    const first = run({ "frontend.decode_bootstrap_wire": 40, "bundle.login_path_gzip": 1 }, meta);
    const second = run({ "frontend.decode_bootstrap_wire": 50, "bundle.login_path_gzip": 1 }, meta);
    const { next } = calibrate(noted, first, second);
    expect(next.budgets["frontend.decode_bootstrap_wire"]).toEqual({ unit: "ms", median: 65, mainMedian: 50 });
    expect(next.notTightened).toEqual({ "frontend.not_measured": "…" });
    expect(next.budgets["bundle.login_path_gzip"]).toBeUndefined();
  });

  it("leaves the frontend budgets alone when a run did not measure the frontend", () => {
    const first = run({ "backend.tag_catalog": 40, "frontend.decode_bootstrap_wire": 1 });
    const second = run({ "backend.tag_catalog": 40, "frontend.decode_bootstrap_wire": 1 });
    expect(calibrate(file, first, second).next.budgets["frontend.decode_bootstrap_wire"]).toEqual(file.budgets["frontend.decode_bootstrap_wire"]);
  });

  it("refuses numbers from a machine that is not the CI runner, or a run without both drivers", () => {
    const good = run({ "backend.tag_catalog": 40 });
    expect(() => calibrate(file, run({ "backend.tag_catalog": 40 }, { imageOS: null }), good)).toThrow(/not ubuntu24/);
    expect(() => calibrate(file, good, run({ "backend.tag_catalog": 40 }, { parts: ["backend:postgres"] }))).toThrow(/no backend:pglite/);
  });
});
