// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/dayWalkTablet.mjs [--dir dist-browser] [--shots <dir>]
// A student with a NEW SPACE on a tablet held sideways (the owner's Galaxy Tab S9, measured 2026-11-17: 1204×714, touch, both side panes
// open so the note column is about 435 px wide — layout-audit/env.mjs TABLET_PROFILES[0]). The same kit as dayWalk.mjs (walk/kit.mjs); the
// steps are walk/tabletSteps.mjs. Each step ends by asking whether the control the next step presses can be seen and pressed.
// Reading it: ok = passed, FAIL = failed, XFAIL = red today for the reason written next to it, naming the fix that is on its way (the run
// still passes; the line fails when it turns green so the expectation is deleted). Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { TABLET_PROFILES } from "../layout-audit/env.mjs";
import { startWalk } from "./walk/kit.mjs";
import * as s from "./walk/tabletSteps.mjs";

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const dir = arg("--dir") ?? "dist-browser";
const shots = arg("--shots");
if (shots) mkdirSync(shots, { recursive: true });
// Saved widths alone no longer open both sides of a window this narrow: 「左右側欄 → 允許同時開啟」 does.
const profile = { ...TABLET_PROFILES[0], storage: { ...TABLET_PROFILES[0].storage, "appearance.side_panels": "both" } };

// The harmless miss dayWalk.mjs lets through (the database engine asks for initdb.wasm, which the packaged database never needs).
const ALLOWED_PROBLEMS = [
  { kinds: ["http", "requestfailed", "console"], match: /initdb\.wasm/, reason: "the database engine asks for initdb.wasm on start; the packaged database never runs initdb (scripts/build-browser.mjs), so nothing waits for it" },
];

const TODAY = [s.makesSpace, s.firstNoteInNewSpace, s.typesTheNote, s.handwritingNote, s.addsATask, s.searchesForIt, s.tagsTheNote, s.slidesTabAndPlay, s.tableTab, s.opensHistory];

const t0 = Date.now();
const walk = await startWalk({ profile, dir, allowedProblems: ALLOWED_PROBLEMS });
const { report, page } = walk;
report.log(`走一趟：${profile.label}，${dir}`);
await page.goto(walk.site.base);
await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "visible", timeout: 60_000 });
const timings = [];
for (const [i, step] of TODAY.entries()) {
  report.step(step.name);
  const from = Date.now();
  try { await step.run(walk); }
  catch (error) { report.check(false, "這一步沒做完", String(error.message).split("\n")[0]); }
  timings.push([step.name, Date.now() - from]);
  if (shots) await page.screenshot({ path: join(shots, `tablet-${String(i + 1).padStart(2, "0")}.png`) }).catch(() => {});
}
report.step("全程：沒有錯誤、沒有失敗的請求");
const unexpected = walk.problems.filter((p) => !p.allowed);
report.check(unexpected.length === 0, "沒有主控台錯誤、沒有失敗的請求、沒有頁面例外", unexpected.map((p) => `${p.kind}: ${p.text}`).join(" | "));
await walk.close();
report.log(`\n== 數字\n總共 ${((Date.now() - t0) / 1000).toFixed(1)} 秒\n${timings.map(([n, ms]) => `  ${String(ms).padStart(6)} ms  ${n}`).join("\n")}`);
report.log(`\n${report.failures.length ? `失敗 ${report.failures.length} 項：\n- ${report.failures.join("\n- ")}` : "全部通過"}${report.expected.length ? `\n已知紅燈 ${report.expected.length} 項（XFAIL）：\n- ${report.expected.join("\n- ")}` : ""}`);
process.exit(report.failures.length ? 1 : 0);
