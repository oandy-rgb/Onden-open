// The two tiers of checks (owner 2026-12-10) and the MUST-FIX ledger: every guard lane step, CI job and guard test is classified in
// scripts/ci/guardTiers.json (an unclassified one turns this red), and the rules the guard lane and the merge gate apply.
// Each rule has its negative control here; the gate end to end (merge, ledger entry, freeze, fix) is scripts/merge-gate-selftest.sh.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { judgeRedRun, repoPath, testFileOf, testsInReport } from "../../../../../scripts/ci/knownRedLib.mjs";
import {
  LEDGER_FILE, TIERS_FILE, addDays, foundInRepo, freezeDecision, isMustFixCheck, jobsIn, judgeLane, laneCheck, nextLedger, parseLedger,
  parseTiers, removedButFailing, tierOf, tiersProblems, validateLedger,
} from "../../../../../scripts/ci/mustFixLib.mjs";

const root = join(import.meta.dirname, "../../../../..");
const tiers = parseTiers(readFileSync(join(root, TIERS_FILE), "utf8"));
const helpers = { testsOf: testsInReport, fileOf: testFileOf, repoPathOf: repoPath };
const DUP = "packages/frontend/src/test/guards/dup.guard.test.ts";
const BEHAVIOUR = "packages/frontend/src/test/i18n.test.tsx";
const FE = "Frontend — lint · typecheck · unit · build";
const report = (failed: [string, string][], onden = {}) => ({
  numFailedTestSuites: failed.length,
  testResults: failed.map(([file, msg]) => ({ name: `/home/runner/work/x/${file}`, message: "",
    assertionResults: [{ ancestorTitles: ["guard"], title: "holds", status: "failed", failureMessages: [msg] }] })),
  onden: { reason: "failed", unhandledErrors: 0, unexpectedSkips: 0, ...onden },
});
const entry = (check: string, added = "2026-12-10") => ({ check, prs: [2550], detail: "紅", issue: "https://github.com/oandy-rgb/Onden/issues/9", added, due: addDays(added, 3) });

describe("every guard is classified (scripts/ci/guardTiers.json)", () => {
  const found = foundInRepo(root);

  it("each guard lane step, CI job and guard test of this checkout has a tier and a reason", () => {
    expect(found.guardTests.length).toBeGreaterThan(150);
    expect(found.laneSteps.length).toBeGreaterThan(15);
    expect(tiersProblems(tiers, found)).toEqual([]);
  });

  it("negative control: a guard nobody classified, in any of the three places, is a problem", () => {
    const more = { ...found, guardTests: [...found.guardTests, "packages/x/src/test/guards/brandNew.guard.test.ts"], laneSteps: [...found.laneSteps, "a new step"],
      ciJobs: [...found.ciJobs, ".github/workflows/ci.yml#new-job"] };
    const problems = tiersProblems(tiers, more).join("\n");
    expect(problems).toMatch(/brandNew\.guard\.test\.ts」沒有分級/);
    expect(problems).toMatch(/a new step」沒有分級/);
    expect(problems).toMatch(/new-job」沒有分級/);
  });

  it("negative control: a classified guard that is gone, a tier that is neither, and a missing reason are problems", () => {
    const broken = { ...tiers, guardTests: { ...tiers.guardTests, "packages/x/gone.guard.test.ts": { tier: "must-fix", reason: "已經刪掉的守門" } },
      laneSteps: { ...tiers.laneSteps, "change notes": { tier: "warn", reason: "" } } };
    const problems = tiersProblems(broken, found).join("\n");
    expect(problems).toMatch(/gone\.guard\.test\.ts」，這個測試檔不存在/);
    expect(problems).toMatch(/tier 要是 block 或 must-fix/);
    expect(problems).toMatch(/要寫一行理由/);
  });

  it("what is not on the list is block; the owner's examples sit where the owner put them", () => {
    expect(tierOf(tiers, { test: "packages/frontend/src/test/guards/notListed.guard.test.ts" })).toBe("block");
    expect(tierOf(tiers, { laneStep: "a step nobody named" })).toBe("block");
    expect(tierOf(tiers, { job: FE, step: "Build" })).toBe("block");
    expect(tierOf(tiers, { job: FE, step: "Boot bundle budget" })).toBe("must-fix");
    for (const t of ["packages/backend/src/test/guards/personalReads.guard.test.ts", "packages/backend/src/test/guards/sessionDeletes.guard.test.ts",
      "packages/backend/src/test/guards/neverLeaves.guard.test.ts", "packages/backend/src/test/guards/outboundFetch.guard.test.ts",
      "packages/backend/src/test/guards/aiRuntime.guard.test.ts", "packages/backend/src/test/guards/routeInput.guard.test.ts",
      "packages/markdown/src/test/guards/publishCheck.guard.test.ts", "packages/markdown/src/test/guards/guardTiers.guard.test.ts"]) expect(tierOf(tiers, { test: t })).toBe("block");
    for (const t of [DUP, "packages/markdown/src/test/guards/docs.guard.test.ts", "packages/markdown/src/test/guards/unusedCode.guard.test.ts",
      "packages/frontend/src/test/guards/tapTargetBaseline.guard.test.ts", "packages/frontend/src/test/properties/serverRefusalWording.property.test.ts"]) expect(tierOf(tiers, { test: t })).toBe("must-fix");
    for (const s of ["backend lint", "before it is public", "merge gate self-test", "dependency advisories (critical/high)", "ratchet"]) expect(tierOf(tiers, { laneStep: s })).toBe("block");
    for (const s of ["change notes", "unused code", "docs covered by changes", "dependency advisories (moderate/low)"]) expect(tierOf(tiers, { laneStep: s })).toBe("must-fix");
  });

  it("a workflow's jobs are read with their names, matrix templates included", () => {
    const yaml = "on: push\njobs:\n  a:\n    name: First\n    steps: []\n  b:\n    name: \"Shard (${{ matrix.n }}/4)\"\n  c:\n    runs-on: x\n";
    expect(jobsIn(yaml)).toEqual([{ key: "a", name: "First" }, { key: "b", name: "Shard (${{ matrix.n }}/4)" }, { key: "c", name: "c" }]);
  });
});

describe("the guard lane's verdict (scripts/ci/guardTiers.mjs lane)", () => {
  it("a must-fix step's red is a warning; a block step's red fails the lane", () => {
    const v = judgeLane([{ name: "change notes", status: "failed", report: null, tail: "沒有更新說明" }, { name: "ratchet", status: "passed", report: null, tail: "" }], tiers, helpers);
    expect(v).toEqual({ block: [], mustFix: [{ check: laneCheck("change notes"), detail: "沒有更新說明" }] });
    expect(judgeLane([{ name: "backend lint", status: "failed", report: null, tail: "" }], tiers, helpers).block).toHaveLength(1);
  });

  it("a vitest step red only in must-fix test files is must-fix; one block file, an error outside a test, or no results make it block", () => {
    const step = (r: object | null) => [{ name: "frontend guards (no-database run)", status: "failed", report: r, tail: "" }];
    const only = judgeLane(step(report([[DUP, "AssertionError: 2 new duplicates"]])), tiers, helpers);
    expect(only.block).toEqual([]);
    expect(only.mustFix.map((f) => f.check)).toEqual([DUP]);
    expect(only.mustFix[0].detail).toMatch(/1 則紅：guard > holds（AssertionError: 2 new duplicates）/);
    expect(judgeLane(step(report([[DUP, "x"], [BEHAVIOUR, "y"]])), tiers, helpers).block[0].why).toMatch(/i18n\.test\.tsx 紅了/);
    expect(judgeLane(step(report([[DUP, "x"]], { unhandledErrors: 1 })), tiers, helpers).block).toHaveLength(1);
    expect(judgeLane(step(null), tiers, helpers).block).toHaveLength(1);
  });
});

describe("the MUST-FIX ledger (scripts/ci/must-fix-on-main.json)", () => {
  it("the ledger on this branch is valid against itself", () => {
    const entries = parseLedger(readFileSync(join(root, LEDGER_FILE), "utf8"));
    expect(validateLedger(entries, { base: entries, tiers })).toEqual([]);
  });

  it("only the merge gate adds: an entry new on a branch, or changed there, is refused; removing one is not", () => {
    const e = entry(laneCheck("change notes"));
    expect(validateLedger([e], { base: [e], tiers })).toEqual([]);
    expect(validateLedger([], { base: [e], tiers })).toEqual([]);
    expect(validateLedger([e], { base: [], tiers }).join()).toMatch(/只由合併閘門加/);
    expect(validateLedger([{ ...e, due: addDays(e.due, 2), added: addDays(e.added, 2) }], { base: [e], tiers }).join()).toMatch(/不能改期限/);
  });

  it("an entry is a must-fix check with its issue and a due date 3 days after it was added", () => {
    const block = entry("packages/backend/src/test/guards/personalReads.guard.test.ts");
    expect(validateLedger([block], { base: [block], tiers }).join()).toMatch(/block 的紅不能記帳放行/);
    const late = { ...entry(DUP), due: "2026-12-20" };
    expect(validateLedger([late], { base: [late], tiers }).join()).toMatch(/due 要是 added 加 3 天/);
    const noIssue = { ...entry(DUP), issue: "https://example.com/1" };
    expect(validateLedger([noIssue], { base: [noIssue], tiers }).join()).toMatch(/issue 要是本 repo/);
    expect(isMustFixCheck(tiers, `${FE} › Boot bundle budget`)).toBe(true);
    expect(isMustFixCheck(tiers, `${FE} › Build`)).toBe(false);
  });

  it("a branch that removes an entry must show the check passing", () => {
    const e = entry(DUP);
    expect(removedButFailing([], [e], [{ check: DUP, detail: "" }]).join()).toMatch(/修好才能刪/);
    expect(removedButFailing([], [e], [])).toEqual([]);
  });

  it("freeze: nothing overdue lets anything through; overdue stops every PR but one whose run shows it passing, with no new red", () => {
    const e = entry(laneCheck("change notes"), "2026-12-01");
    const today = "2026-12-10";
    expect(freezeDecision({ ledger: [entry(DUP, "2026-12-09")], mustFix: [{ check: DUP, detail: "" }], prs: ["1", "2"], today }).refusals).toEqual([]);
    expect(freezeDecision({ ledger: [e], mustFix: [{ check: e.check, detail: "" }], prs: ["1"], today }).refusals.join()).toMatch(/停掉所有合併，直到修完/);
    expect(freezeDecision({ ledger: [e], mustFix: [], prs: ["1", "2"], today }).refusals.join()).toMatch(/一次只合一張/);
    expect(freezeDecision({ ledger: [e], mustFix: [{ check: DUP, detail: "" }], prs: ["1"], today }).refusals.join()).toMatch(/凍結期間不收新的/);
    expect(freezeDecision({ ledger: [e], mustFix: [], prs: ["1"], today })).toEqual({ refusals: [], fixes: [e.check] });
  });

  it("after a merge: passed checks leave, new must-fix reds come in due in 3 days, the rest stay", () => {
    const stays = entry(DUP, "2026-12-08"); const goes = entry(laneCheck("unused code"), "2026-12-08");
    const next = nextLedger({ ledger: [stays, goes], mustFix: [{ check: DUP, detail: "" }, { check: laneCheck("change notes"), detail: "沒有更新說明" }], prs: ["2550"], today: "2026-12-10" });
    expect(next.kept).toEqual([stays]);
    expect(next.pruned).toEqual([goes]);
    expect(next.added).toEqual([{ check: laneCheck("change notes"), prs: [2550], detail: "沒有更新說明", issue: null, added: "2026-12-10", due: "2026-12-13" }]);
  });
});

describe("a red CI run with must-fix reds (knownRedLib judgeRedRun with tiers)", () => {
  const jobs = [{ name: FE, conclusion: "failure", steps: [{ name: "Unit tests (no database)", conclusion: "failure" }] }];
  const tree = { has: () => false, read: () => null };
  const run = (r: object, t: object | null) => judgeRedRun({ entries: [], jobs, results: () => r, changed: [], tree, today: "2026-12-10", tiers: t });

  it("a red only in must-fix test files is no refusal and comes back as must-fix", () => {
    const v = run(report([[DUP, "x"]]), tiers);
    expect(v.refusals).toEqual([]);
    expect(v.mustFix.map((f: { check: string }) => f.check)).toEqual([DUP]);
  });

  it("negative control: without the tiers, or with a block test red too, it is refused", () => {
    expect(run(report([[DUP, "x"]]), null).refusals.join()).toMatch(/不在 main 已知紅清單上/);
    expect(run(report([[DUP, "x"], [BEHAVIOUR, "y"]]), tiers).refusals.join()).toMatch(/i18n\.test\.tsx > guard > holds 紅了，不在 main 已知紅清單上/);
  });

  it("a red must-fix step is must-fix; the red build next to it is not", () => {
    const step = (names: string[]) => judgeRedRun({ entries: [], jobs: [{ name: FE, conclusion: "failure", steps: names.map((name) => ({ name, conclusion: "failure" })) }],
      results: () => null, changed: [], tree, today: "2026-12-10", tiers });
    expect(step(["Boot bundle budget"])).toMatchObject({ refusals: [], mustFix: [{ check: `${FE} › Boot bundle budget` }] });
    expect(step(["Build", "Boot bundle budget"]).refusals.join()).toMatch(/「Build」紅了，那不是測試步驟/);
  });
});
