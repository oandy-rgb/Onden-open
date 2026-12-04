#!/usr/bin/env node
// How long the 「功能」 panel takes to show a task typed into a note (browser app, a real engine): type
// `- [ ] 讀完第九章 {task}` one key at a time at the end of a note, and time from the last key to the panel's task count on screen.
// That time is the save's own wait (the editor saves after a pause) plus however long the page takes to hear the task exists.
// It fails when a run takes longer than LIMIT_MS: the save's wait and a margin, but less than when the page waited for the echo
// window of the "changed" broadcast (about 3.3 s against 1.8 s now, Chromium in a cloud container, 2026-12-03).
//   node e2e/browser-app/taskPanelLatency.mjs [--dir dist-browser] [--runs 5] [--shots <dir>]
// Desktop-size Chromium window only.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const flag = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const runs = Number(flag("--runs", "3"));
const shots = flag("--shots", null);
if (shots) mkdirSync(shots, { recursive: true });
const site = await serve(resolve(here, "../..", flag("--dir", "dist-browser")));
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: "zh-TW", timezoneId: "Asia/Taipei" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const call = (method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);
const LINE = "- [ ] 讀完第九章 {task}";
const KEY_DELAY_MS = 80;
const LIMIT_MS = 2_600;

const times = [];
try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 試用版").first().waitFor({ state: "attached", timeout: 90_000 });
  for (let run = 1; run <= runs; run++) {
    const note = await call("POST", "/api/nodes", { title: `任務面板量測 ${run} ${Date.now()}`, markdown: "# 第九章\n\n今天要做的事\n" });
    for (let i = 0; i < 60; i++) { const st = await call("GET", "/api/browser-app/state"); if (!st.body.unsaved && st.body.lastSavedAt !== null) break; await page.waitForTimeout(400); }
    await page.goto(`${site.base}?view=notes&node=${note.body.id}`);
    await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 60_000 });
    await page.locator(".info-panel-tab", { hasText: "功能" }).first().click({ timeout: 15_000 });
    await page.locator(".info-fn").first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1_000);
    // The panel's task row has no count until the note has a task.
    const countOf = () => page.evaluate(() => {
      const row = [...document.querySelectorAll(".info-fn-head")].find((head) => /任務/.test(head.querySelector(".info-fn-name")?.textContent ?? ""));
      return row?.querySelector(".info-fn-count")?.textContent?.trim() ?? null;
    });
    if ((await countOf()) !== null) throw new Error("the note already shows a task count");
    // Watch for the count from inside the page, so the time is the page's own and not a polling interval.
    await page.evaluate(() => {
      window.__lastKeyAt = 0; window.__countAt = 0;
      addEventListener("keydown", () => { window.__lastKeyAt = performance.now(); }, true);
      const seen = () => {
        const row = [...document.querySelectorAll(".info-fn-head")].find((head) => /任務/.test(head.querySelector(".info-fn-name")?.textContent ?? ""));
        if (!window.__countAt && row?.querySelector(".info-fn-count")?.textContent?.trim() === "1") window.__countAt = performance.now();
      };
      new MutationObserver(seen).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.locator(".md-editor-cm .cm-line").last().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type(LINE, { delay: KEY_DELAY_MS });
    await page.waitForFunction(() => window.__countAt > 0, null, { timeout: 30_000 });
    const ms = await page.evaluate(() => Math.round(window.__countAt - window.__lastKeyAt));
    times.push(ms);
    console.log(`${ms <= LIMIT_MS ? "PASS" : "FAIL"}  run ${run}: last key → panel shows 1 task: ${ms} ms (limit ${LIMIT_MS} ms)`);
    if (shots && run === 1) await page.screenshot({ path: join(shots, `task-panel-${run}.png`) });
  }
  const sorted = [...times].sort((a, b) => a - b);
  console.log(`runs ${times.join(", ")} ms; median ${sorted[Math.floor(sorted.length / 2)]} ms`);
  if (errors.length) console.log(`page errors: ${errors.join(" | ")}`);
} finally {
  await browser.close();
  await site.close?.();
}
process.exit(times.length === runs && times.every((ms) => ms <= LIMIT_MS) && errors.length === 0 ? 0 : 1);
