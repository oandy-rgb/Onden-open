#!/usr/bin/env node
// Runs screen scripts (e2e/screens/<name>.mjs, README.md) against one build of the browser version, at 390 and 1440 wide, and
// writes one screenshot after opening and after every step, plus result.json. The screens gate (scripts/ci/screensGate.sh)
// runs it twice in one CI job: on the build of the branch's merge-base with main ("before") and on the branch's build ("after").
//   node e2e/screens/tool/run.mjs --dir <dist folder> --out <folder> <script.mjs>...     (from packages/frontend)
// A walk fails when a step throws (an element is missing: every action waits at most 10 s), when the screen after a step is
// the one before it, pixel for pixel within compare.mjs CHANNEL_TOLERANCE (nothing happened, or the wrong screen is being looked at; a step may say why that is right
// with `{ still: "<reason>" }`), or when the page logs a console error or throws an uncaught exception at any time,
// or when the walk is not over after WALK_LIMIT_MS (a page stuck in a loop answers nothing, and page.evaluate has no limit of its own).
// Exit 1 when any walk failed (the gate ignores that for "before": a new screen does not exist on main yet).
// --extra-css <css>: laid over every page after it loads. Only the gate's self-test uses it, as a stand-in for a real change.
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch, openApp, startSite, installHelpers, waitSaved } from "../../layout-audit/env.mjs";
import { IDS, seedFixedData } from "../../layout-audit/seed.mjs";
import { collectProblems } from "../../browser-app/walk/kit.mjs";
import { pixelDiff } from "./compare.mjs";

/** The two widths every script runs at: a phone (Pixel 5's touch and pixel ratio in a 390-wide window) and a desktop. */
export const WIDTHS = [
  { id: "390", label: "手機 390", mobile: true, device: "Pixel 5", width: 390, height: 844, phone: true },
  { id: "1440", label: "桌面 1440", width: 1440, height: 900, phone: false },
];
const ACTION_TIMEOUT_MS = 10_000;
/** The longest one walk may take; a normal one is over in half a minute. */
const WALK_LIMIT_MS = 180_000;
/** Where the page's clock starts: 09:00 UTC of the day, or the moment the runs started when that is earlier. Never later than the
 *  real time: the worker stamps notes with the real clock (Playwright replaces only the page's), so a page ahead of it would show
 *  an age that counts down with the real time (「31 分鐘前」, then 「30 分鐘前」) and differ between two walks of one build.
 *  screensGate.sh sets SCREENS_STARTED once, so "before" and "after", two processes, start from the same moment. */
export function clockStart(started) {
  const nine = new Date(`${started.toISOString().slice(0, 10)}T09:00:00Z`);
  return started < nine ? started : nine;
}
const CLOCK_START = clockStart(process.env.SCREENS_STARTED ? new Date(process.env.SCREENS_STARTED) : new Date());
/** Problems that fail a walk; the others (a failed request, an HTTP error status) are written down with the result. */
const FAILING_KINDS = new Set(["pageerror", "console"]);

/** A step as written: `[name, fn]` or `[name, fn, { still }]`. */
function readStep(step, i) {
  const [name, fn, options = {}] = Array.isArray(step) ? step : [];
  if (typeof name !== "string" || typeof fn !== "function") throw new Error(`第 ${i + 1} 步要寫成 ["名稱", (page, ctx) => …]`);
  return { name, fn, still: options.still ?? null };
}

/** Wait until the page has stopped changing: fonts loaded and no DOM change for `quietMs` (at most `maxMs`). */
async function settle(page, { quietMs = 400, maxMs = 6_000 } = {}) {
  await page.evaluate(({ quietMs, maxMs }) => new Promise((done) => {
    const end = Date.now() + maxMs;
    let last = Date.now();
    const seen = new MutationObserver(() => { last = Date.now(); });
    seen.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    const tick = () => {
      if (Date.now() - last >= quietMs || Date.now() > end) { seen.disconnect(); done(); return; }
      requestAnimationFrame(tick);
    };
    document.fonts.ready.then(() => requestAnimationFrame(tick));
  }), { quietMs, maxMs }).catch(() => {});
}

/** Have the whole page drawn again. What Chromium drew while the page was still laying itself out it keeps, so the edge of an icon (the tab's page icon
 *  beside 「內容」, 6 pixels, up to 25 steps) differed between two runs of one build. An opacity on the root for two frames throws all of it away. */
async function drawAfresh(page) {
  await page.evaluate(() => new Promise((done) => {
    const root = document.documentElement.style;
    const frames = (then) => requestAnimationFrame(() => requestAnimationFrame(then));
    root.setProperty("opacity", "0.999");
    frames(() => { root.removeProperty("opacity"); frames(done); });
  })).catch(() => {});
}

const firstLine = (e) => String(e?.message ?? e).split("\n").find((l) => l.trim())?.trim().slice(0, 240) ?? "（沒有訊息）";
const slug = (name) => name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 40) || "step";

/** Run one script at one width, filling in `result`, its part of result.json. */
async function walk(browser, site, script, width, out, extraCss, judge, result) {
  const dir = join(out, script.id, width.id);
  mkdirSync(dir, { recursive: true });
  // The page's clock starts at the same moment for before and after (clockStart above, then runs on), so the "now" line
  // of the timeline or a 「N 分鐘前」 does not differ between the two builds only because a minute passed between their runs.
  const { context, page } = await openApp(browser, site, width, { seed: !script.open, beforeLoad: (c) => c.clock.install({ time: CLOCK_START }) });
  const problems = collectProblems(page, []);
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  const dress = async () => { await installHelpers(page); if (extraCss) await page.addStyleTag({ content: extraCss }).catch(() => {}); };
  page.on("load", () => { dress().catch(() => {}); });
  const ctx = { phone: width.phone, width: Number(width.id), ids: IDS, base: site.base };
  let previous = null;
  const shoot = async (i, name, still) => {
    await settle(page);
    await drawAfresh(page);
    const file = join(dir, `${String(i).padStart(2, "0")}-${slug(name)}.png`);
    const png = await page.screenshot({ path: file, animations: "disabled", caret: "hide" });
    const step = { i, name, file: relative(out, file), ok: true, why: null, still };
    if (previous && !still && (await pixelDiff(judge, previous, png)).ratio === 0) { step.ok = false; step.why = "這一步之後畫面和前一張一模一樣：沒有反應，或看的不是改到的畫面"; }
    previous = png;
    return step;
  };
  try {
    if (script.open) {
      // Go straight to the requested note after seeding. An intermediate visit to /
      // would race creation of today's journal against the next navigation.
      await seedFixedData(page);
      await waitSaved(page);
      await page.goto(site.base + script.open);
      await page.getByRole("button", { name: /^(筆記|任務)$/ }).or(page.locator(".react-flow__node")).first().waitFor({ timeout: 60_000 });
    }
    await dress();
    // TrialNotice mounts asynchronously after the shell and reports the seed writes on reload.
    // Dismiss only that startup notice, never feedback from a scripted action.
    const recovered = page.locator(".toast-stack .toast").filter({
      hasText: /上次離開前最後的\s*\d+\s*項修改已經存好了|找回了頁面關閉前最後的|Your last \d+ change\(s\) from before you left were saved/,
    }).first();
    await settle(page);
    await recovered.waitFor({ state: "visible", timeout: 3_000 }).catch((e) => {
      if (e.name !== "TimeoutError") throw e;
    });
    if (await recovered.isVisible()) {
      await recovered.locator(".toast-dismiss").click({ timeout: 2_000 }).catch(async (e) => {
        if (await recovered.isVisible()) throw e;
      });
      await recovered.waitFor({ state: "hidden", timeout: 2_000 });
    }
    result.steps.push(await shoot(0, "打開", null));
    for (const [i, raw] of script.steps.entries()) {
      const step = readStep(raw, i);
      try {
        await step.fn(page, ctx);
      } catch (e) {
        result.steps.push({ i: i + 1, name: step.name, file: null, ok: false, why: `做不到：${firstLine(e)}`, still: step.still });
        break;
      }
      result.steps.push(await shoot(i + 1, step.name, step.still));
    }
  } catch (e) {
    result.why = `打不開：${firstLine(e)}`;
  }
  result.problems = problems.map(({ kind, text }) => ({ kind, text, failing: FAILING_KINDS.has(kind) }));
  const failedStep = result.steps.find((s) => !s.ok);
  const failingProblem = result.problems.find((p) => p.failing);
  if (result.why) result.ok = false;
  else if (failedStep) { result.ok = false; result.why = `第 ${failedStep.i} 步「${failedStep.name}」：${failedStep.why}`; }
  else if (failingProblem) { result.ok = false; result.why = `頁面報錯（${failingProblem.kind === "console" ? "console 錯誤" : "沒接住的例外"}）：${failingProblem.text}`; }
  await context.close();
}

/** Whether `work` ends within `ms`; what it throws in time is thrown on. */
async function endsWithin(ms, work) {
  let timer;
  const late = new Promise((done) => { timer = setTimeout(() => done(false), ms); });
  try { return await Promise.race([work.then(() => true), late]); } finally { clearTimeout(timer); }
}

/** Load a script file: its default export `{ name, open?, steps }`. */
export async function loadScript(path) {
  const mod = await import(pathToFileURL(resolve(path)).href);
  const s = mod.default;
  if (!s || typeof s.name !== "string" || !Array.isArray(s.steps) || s.steps.length === 0) {
    throw new Error(`${path}：預設匯出要是 { name, open?, steps: [["名稱", (page, ctx) => …], …] }（見 e2e/screens/README.md）`);
  }
  return { ...s, path, id: basename(path, ".mjs") };
}

export async function runScripts({ dir, out, scripts, extraCss = null, log = console.log, walkLimitMs = WALK_LIMIT_MS }) {
  mkdirSync(out, { recursive: true });
  const site = await startSite(dir);
  let browser = await launch();
  let judge = await browser.newPage(); // a blank page the pictures are compared in (compare.mjs pixelDiff)
  const results = [];
  try {
    for (const path of scripts) {
      let script;
      try { script = await loadScript(path); } catch (e) {
        results.push({ script: path, id: basename(path, ".mjs"), name: path, width: "-", steps: [], problems: [], ok: false, why: firstLine(e) });
        continue;
      }
      for (const width of WIDTHS) {
        const started = Date.now();
        const r = { script: script.path, id: script.id, name: script.name, width: width.id, steps: [], problems: [], ok: true, why: null };
        const walking = walk(browser, site, script, width, out, extraCss, judge, r);
        if (!(await endsWithin(walkLimitMs, walking))) {
          // Closing the browser ends the stuck page and makes the walk left behind throw: its last words are not the result.
          const steps = [...r.steps];
          await Promise.all([walking.catch(() => {}), browser.close()]);
          Object.assign(r, { steps, ok: false, why: `${Math.round(walkLimitMs / 1000)} 秒還沒走完（第 ${steps.length} 步，頁面可能卡死）` });
          browser = await launch();
          judge = await browser.newPage();
        }
        log(`${r.ok ? "ok  " : "FAIL"} ${script.id} @ ${width.label}：${r.steps.length} 張圖，${Math.round((Date.now() - started) / 1000)} 秒${r.why ? ` — ${r.why}` : ""}`);
        results.push(r);
      }
    }
  } finally {
    await browser.close();
    site.close();
  }
  writeFileSync(join(out, "result.json"), JSON.stringify({ dir, results }, null, 2));
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const opt = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
  const dir = opt("--dir") ?? "dist-browser";
  const out = resolve(opt("--out") ?? "e2e/screens/out");
  const extraCss = opt("--extra-css");
  if (argv.length === 0) { console.error("usage: run.mjs --dir <dist> --out <folder> <script.mjs>..."); process.exit(2); }
  const results = await runScripts({ dir, out, scripts: argv, extraCss });
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
