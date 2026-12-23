#!/usr/bin/env node
// How long the 「功能」 panel takes to show a task typed into a note (browser app, a real engine): type
// `- [ ] 讀完第九章 {task}` one key at a time at the end of a note, and time from the last key to the panel's task count on screen.
// That time is the save's own wait (the editor saves after a pause) plus however long the page takes to hear the task exists.
// It fails when a run takes longer than LIMIT_MS: the save's wait and a margin, but less than when the page waited for the echo
// window of the "changed" broadcast (about 3.3 s against 1.8 s now, Chromium in a cloud container, 2026-12-03).
//   node e2e/browser-app/taskPanelLatency.mjs [--dir dist-browser] [--runs 5] [--shots <dir>]
// --hold-sync withholds sync responses from the app until the count appears. The normal delta must still arrive.
// --touch reproduces the 1204×714 touch measurement in the front-end state proposal.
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
const holdSync = process.argv.includes("--hold-sync");
const shots = flag("--shots", null);
if (shots) mkdirSync(shots, { recursive: true });
const site = await serve(resolve(here, "../..", flag("--dir", "dist-browser")));
const browser = await playwright.chromium.launch();
const hasTouch = process.argv.includes("--touch");
const viewport = hasTouch ? { width: 1204, height: 714 } : { width: 1360, height: 900 };
console.log({ chromium: browser.version(), viewport, hasTouch });
const context = await browser.newContext({ viewport, hasTouch, locale: "zh-TW", timezoneId: "Asia/Taipei" });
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
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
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
    await page.evaluate(({ id, holdSync }) => {
      // The browser app handles fetch in its own worker, outside Playwright's network events.
      const send = window.fetch.bind(window);
      window.__taskDeltaAt = 0;
      const shown = new Promise(resolve => { window.__releaseSync = resolve; });
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        const method = init?.method ?? input.method;
        const save = path === `/api/nodes/${id}` && method === "PATCH";
        if (save) window.__sentAt = performance.now();
        const result = send(input, init);
        if (save) window.__receipt = result.then(async r => {
          if (!r.ok) return false;
          window.__savedAt = performance.now();
          const body = await r.clone().json();
          return body.saved_tasks?.rows?.some(task => task.node_id === id);
        });
        if (path === "/api/sync") result.then(async response => {
          const at = performance.now();
          const delta = await response.clone().json();
          if (!window.__taskDeltaAt && delta.tasks?.upsert?.some(task => task.node_id === id)) window.__taskDeltaAt = at;
        }).catch(() => null);
        if (holdSync && window.__sentAt && path === "/api/sync") return shown.then(() => result);
        return result;
      };
      window.__lastKeyAt = 0; window.__countAt = 0;
      addEventListener("keydown", () => { window.__lastKeyAt = performance.now(); }, true);
      const seen = () => {
        const row = [...document.querySelectorAll(".info-fn-head")].find((head) => /任務/.test(head.querySelector(".info-fn-name")?.textContent ?? ""));
        if (!window.__countAt && row?.querySelector(".info-fn-count")?.textContent?.trim() === "1") {
          window.__countAt = performance.now();
          window.__releaseSync();
        }
      };
      new MutationObserver(seen).observe(document.body, { subtree: true, childList: true, characterData: true });
    }, { id: note.body.id, holdSync });
    await page.locator(".md-editor-cm .cm-line").last().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type(LINE, { delay: KEY_DELAY_MS });
    try {
      await page.waitForFunction(() => window.__countAt > 0 && window.__savedAt && window.__taskDeltaAt, null, { timeout: 30_000 });
    } catch (error) {
      console.error(await page.evaluate(async () => ({
        sent: window.__sentAt, saved: window.__savedAt, count: window.__countAt, delta: window.__taskDeltaAt,
        receipt: window.__savedAt ? await window.__receipt : false,
      })));
      throw error;
    }
    const { ms, send, saved, tasks, receipt } = await page.evaluate(async () => {
      const elapsed = at => Math.round(at - window.__lastKeyAt);
      return { receipt: await window.__receipt, ms: elapsed(window.__countAt), send: elapsed(window.__sentAt), saved: elapsed(window.__savedAt),
        tasks: elapsed(window.__taskDeltaAt) };
    });
    console.log(`from last key: PATCH ${send} ms, response ${saved} ms, receipt ${receipt}, sync held ${holdSync}, task delta received ${tasks} ms; PATCH response → count ${ms - saved} ms`);
    if (!(send > 0 && saved >= send && tasks >= send && receipt && (saved <= ms || (!holdSync && tasks <= ms))))
      throw Error("count must follow a confirmed task row");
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
