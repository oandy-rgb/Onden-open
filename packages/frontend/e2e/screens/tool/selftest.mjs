#!/usr/bin/env node
// The screens gate's own test, on a real build of the browser version (no server): each way the gate must refuse is shown to
// refuse, and a change is shown to pass. The "changed" build is the same build with tool/run.mjs --extra-css laid over it.
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser   (repository root)
//   npm run screens:selftest  (packages/frontend; about 3 minutes)
// (a) "UI changed, no script" and (d) "no 畫面已看 at merge" need no browser: packages/markdown/src/test/guards/uiChange.guard.test.ts
// and scripts/merge-gate-selftest.sh.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clockStart, runScripts } from "./run.mjs";
import { compareSteps, verdict } from "./compare.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dir = resolve(here, "../../..", process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : "dist-browser");
if (!existsSync(join(dir, "index.html"))) { console.error(`沒有建置：${dir}（先在根目錄 ONDEN_PEER_TRANSPORT=0 npm run build:browser）`); process.exit(1); }
const work = mkdtempSync(join(tmpdir(), "screens-selftest-"));
const example = resolve(here, "../searchNotes.mjs");
const fixture = (name) => resolve(here, "fixtures", `${name}.mjs`);
let failures = 0;
const expect = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures++; };
const quiet = () => {};

// The page's clock never starts after the real one, whatever the hour the runs start at (before 09:00 UTC it once did: ages counted down).
for (const [started, starts] of [["2026-01-02T08:29:00.000Z", "2026-01-02T08:29:00.000Z"], ["2026-01-02T00:00:30.000Z", "2026-01-02T00:00:30.000Z"], ["2026-01-02T15:00:00.000Z", "2026-01-02T09:00:00.000Z"]]) {
  expect(clockStart(new Date(started)).toISOString() === starts, `runs started at ${started}: the page's clock starts at ${starts}`);
}

try {
  // (b) A walk that cannot do its step, a step after which nothing changed, a console error on the way.
  const walks = await runScripts({ dir, out: join(work, "fixtures"), scripts: [fixture("missingElement"), fixture("nothingHappens"), fixture("consoleError")], log: quiet });
  const of = (id) => walks.filter((r) => r.id === id);
  expect(of("missingElement").length === 2 && of("missingElement").every((r) => !r.ok && /做不到/.test(r.why)), "(b) a step whose element is missing fails the walk", of("missingElement")[0]?.why);
  expect(of("nothingHappens").length === 2 && of("nothingHappens").every((r) => !r.ok && /一模一樣/.test(r.why)), "(b) a step after which the screen did not change fails the walk", of("nothingHappens")[0]?.why);
  expect(of("consoleError").length === 2 && of("consoleError").every((r) => !r.ok && /console 錯誤/.test(r.why)), "(b) a console error during the walk fails it", of("consoleError")[0]?.why);
  const stuck = await runScripts({ dir, out: join(work, "stuck"), scripts: [fixture("neverEnds"), fixture("missingElement")], log: quiet, walkLimitMs: 45_000 });
  expect(stuck.filter((r) => r.id === "neverEnds").every((r) => !r.ok && r.steps.length === 1 && /還沒走完/.test(r.why)), "(b) a page that never answers again fails the walk", stuck[0]?.why);
  expect(stuck.length === 4 && stuck.filter((r) => r.id === "missingElement").every((r) => /做不到/.test(r.why)), "(b) the walks after it run in a new browser", stuck[2]?.why);

  // The example walk on the same build twice: "before" and "after" are the same screens.
  const before = join(work, "before"), same = join(work, "same"), changed = join(work, "changed");
  const b = await runScripts({ dir, out: before, scripts: [example], log: quiet });
  expect(b.every((r) => r.ok), "the README's example walk passes on today's build", b.map((r) => r.why).filter(Boolean).join("; "));
  await runScripts({ dir, out: same, scripts: [example], log: quiet });
  const sameJudged = await compareSteps(before, same, join(work, "cmp-same"));
  const refused = verdict(sameJudged, null);
  // When this fails, which steps differed and by how much is the only trace of why (the pictures are deleted with the work folder).
  const differing = sameJudged.rows.filter((r) => r.changed).map((r) => `${r.width} ${r.step}: ${Math.round(r.ratio * 1e8) / 1e6}%`);
  // (c) Identical pictures for every step (two runs of one build: also shows the anti-aliasing tolerance holds) …
  expect(refused.length === 1 && /一模一樣/.test(refused[0]), "(c) every picture identical to main's, no 「畫面不變」: refused", [...refused, ...differing].join("; "));
  // … unless the PR says why.
  expect(verdict(sameJudged, "只改了沒畫出來的狀態").length === 0, "(c) the same, with 「畫面不變：<原因>」: passes");

  // A real difference on the branch side passes.
  const c = await runScripts({ dir, out: changed, scripts: [example], extraCss: ".app-topbar, .phone-top-bar, header { background: rgb(40 90 160) !important; }", log: quiet });
  const changedJudged = await compareSteps(before, changed, join(work, "cmp-changed"));
  expect(c.every((r) => r.ok) && changedJudged.anyChanged && verdict(changedJudged, null).length === 0, "a walk whose screens changed passes",
    verdict(changedJudged, null).join("; "));

  // A merge train judges each PR by its own scripts: one PR's identical pictures are refused even though another PR changed something.
  const train = { problems: [], rows: [...changedJudged.rows, ...sameJudged.rows.map((r) => ({ ...r, script: "otherWalk" }))] };
  const perPr = verdict(train, [{ label: "#1", scripts: ["searchNotes"], unchanged: null }, { label: "#2", scripts: ["otherWalk"], unchanged: null }]);
  expect(perPr.length === 1 && perPr[0].startsWith("#2："), "(c) in a train, the PR whose own pictures are all identical is refused, the other passes", perPr.join("; "));
  expect(verdict(train, [{ label: "#1", scripts: ["searchNotes"], unchanged: null }, { label: "#2", scripts: ["otherWalk"], unchanged: "只改了列印樣式" }]).length === 0,
    "(c) the same train, with that PR's own 「畫面不變：#2 <原因>」: passes");
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(failures ? `screens self-test: ${failures} case(s) wrong` : "screens self-test passed");
process.exit(failures ? 1 : 0);
