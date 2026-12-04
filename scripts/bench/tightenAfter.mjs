// bench-budgets.json `tightenAfter`: { "<branch>": { "due": "YYYY-MM-DD", "metrics": { "<metric>": "<why it should get faster>" } } }.
// Once that branch is in main, its metrics must be measured again and their budgets lowered (docs/performance-budgets.md),
// and the entry goes. The entry carries a due date and fails only after it: a to-do with a deadline, not a red light the
// moment a merge lands (that would turn every PR's guard lane red for the hours the two calibration runs take).
// Only the date is read, never git history: the public repository's main is a line of single-parent sync commits with no
// "Merge pull request" commit and no branch tips, so a git-based check would always pass there.

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The entries that are past due or malformed, each with what to do. Pure: `today` is a "YYYY-MM-DD" (UTC) string.
 *   overdueTightenAfter({ "perf/x": { due: "2026-12-01", metrics: { "backend.a": "why" } } }, "2026-12-02")
 *     → [{ branch: "perf/x", problem: "past due 2026-12-01", metrics: ["backend.a"] }]
 */
export function overdueTightenAfter(tightenAfter, today) {
  if (!DAY.test(today)) throw new Error(`today must be YYYY-MM-DD, got ${today}`);
  const out = [];
  for (const [branch, entry] of Object.entries(tightenAfter ?? {})) {
    // An entry in the old shape ({ "<metric>": "why" }, no due date) still names its metrics in the message.
    const metrics = entry && typeof entry.metrics === "object" && entry.metrics !== null ? Object.keys(entry.metrics)
      : entry && typeof entry === "object" ? Object.keys(entry).filter((key) => key !== "due") : [];
    const due = entry?.due;
    if (typeof due !== "string" || !DAY.test(due) || Number.isNaN(Date.parse(`${due}T00:00:00Z`))) {
      out.push({ branch, problem: "has no due date (\"due\": \"YYYY-MM-DD\")", metrics });
    } else if (metrics.length === 0) {
      out.push({ branch, problem: "lists no metrics", metrics });
    } else if (due < today) {
      out.push({ branch, problem: `past due ${due}`, metrics });
    }
  }
  return out;
}

/** Today's date in UTC, "YYYY-MM-DD". */
export const utcToday = (now = new Date()) => now.toISOString().slice(0, 10);
