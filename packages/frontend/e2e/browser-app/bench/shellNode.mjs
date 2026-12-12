#!/usr/bin/env node
// Manual measurement for the phone-node gates (docs/architecture/proposals/phone-pglite-node-2026-11-30.md §6):
// the Android shell's local edition (com.onden.local, a debug build) on a phone or tablet over adb. Only measures and
// prints; passes or fails nothing. Run it on the owner's device by the owner, never from a cloud session.
//
//   node e2e/browser-app/bench/shellNode.mjs --serial <adb serial> [--background-min 10] [--json out.json]
//       1. cold boot: force-stop, `am start -W`, then the time until the worker answers and the app frame is on screen,
//          from the device clock before the start;
//       2. storage: persist() state, quota and use, the saved-copy files (names and sizes only);
//       3. save latency, p50 / p95: a note it makes ("量測用（可刪）"), saved 20 times 0.6 s apart (typing pace) and
//          20 times 1.5 s apart; the note goes to the trash afterwards (the app's own delete, so it can be put back);
//       4. memory: total PSS of the app process and the WebView renderer(s), in front, and again after
//          --background-min minutes behind the home screen; whether either process was killed; whether the page came
//          back as the same page (not reloaded).
//   node e2e/browser-app/bench/shellNode.mjs --desktop [--dir dist-browser]
//       steps 2–3 on desktop Chromium serving dist-browser (a phone window): checks the script itself, not a phone.
//
// Touches only com.onden.local (its own trial data, not the real account) and writes only the one note above.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../serve.mjs";
import { percentile, savedAll, storageReport, timeSaves, trashNote, until, workerUp, writeNote } from "./lib/appProbe.mjs";
import { adbOf } from "./lib/shellAdb.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const result = { when: new Date().toISOString() };

/** Saves at two paces on a note the bench makes and then trashes. */
async function saveLatency(page) {
  const id = await writeNote(page, "量測用（可刪）", "存檔量測用的筆記，量完會移到垃圾桶。");
  await savedAll(page, 60_000);
  const typing = await timeSaves(page, id, { count: 20, gapMs: 600 });
  const paused = await timeSaves(page, id, { count: 20, gapMs: 1500 });
  const status = await trashNote(page, id);
  return {
    typingPace: { p50: percentile(typing, 50), p95: percentile(typing, 95), max: Math.round(Math.max(...typing)) },
    pausedPace: { p50: percentile(paused, 50), p95: percentile(paused, 95), max: Math.round(Math.max(...paused)) },
    benchNoteTrashed: status >= 200 && status < 300,
  };
}

async function onDevice() {
  const adb = adbOf(arg("--serial"));
  if (!adb.installed()) throw new Error("com.onden.local is not installed on this device");
  result.device = { model: adb.shell("getprop ro.product.model"), android: adb.shell("getprop ro.build.version.release"), webview: adb.shell("dumpsys webviewupdate | grep 'Current WebView package' || true") };

  // 1. Cold boot.
  adb.forceStop();
  await new Promise((r) => setTimeout(r, 2000));
  const t0 = adb.deviceNowMs();
  const activityMs = adb.start();
  let session = await adb.attach();
  await workerUp(session.page);
  const readyAt = await session.page.waitForFunction(() => document.querySelector(".app-shell") && Date.now(), null, { timeout: 120_000, polling: 50 }).then((h) => h.jsonValue());
  result.coldBoot = { activityFirstFrameMs: activityMs, usableMs: readyAt - t0, note: "usable = the worker answers and the app frame is on screen, from the device clock before am start (the DevTools attach can add a few hundred ms)" };

  // 2–3.
  result.storage = await storageReport(session.page);
  result.saves = await saveLatency(session.page);
  await savedAll(session.page, 60_000);

  // 4. Memory in front, then behind the home screen.
  const before = { appPid: adb.pid(), renderers: adb.renderers() };
  result.memoryFront = { appMB: adb.pssMB(before.appPid), renderersMB: Object.fromEntries(Object.keys(before.renderers).map((pid) => [pid, adb.pssMB(pid)])) };
  await session.page.evaluate(() => { globalThis.__shellBenchStamp = Date.now(); });
  await session.close();
  adb.home();
  const minutes = Number(arg("--background-min", "10"));
  console.log(`behind the home screen for ${minutes} min…`);
  await new Promise((r) => setTimeout(r, minutes * 60_000));
  const after = { appPid: adb.pid(), renderers: adb.renderers() };
  result.background = {
    minutes,
    appProcessKilled: after.appPid !== before.appPid,
    renderersKilled: Object.keys(before.renderers).filter((pid) => !(pid in after.renderers)).length,
    appMB: after.appPid ? adb.pssMB(after.appPid) : null,
    renderersMB: Object.fromEntries(Object.keys(after.renderers).map((pid) => [pid, adb.pssMB(pid)])),
  };
  adb.start();
  session = await adb.attach();
  await workerUp(session.page);
  result.background.samePage = await session.page.evaluate(() => typeof globalThis.__shellBenchStamp === "number");
  await session.close();
}

async function onDesktop() {
  const require = createRequire(import.meta.url);
  const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
  const site = await serve(resolve(here, "../../..", arg("--dir", "dist-browser")));
  const browser = await playwright.chromium.launch();
  try {
    const context = await browser.newContext({ ...playwright.devices["Pixel 5"], locale: "zh-TW" });
    const page = await context.newPage();
    await page.goto(site.base);
    if (!(await workerUp(page))) throw new Error("the worker did not start");
    await until(() => page.evaluate(() => Boolean(document.querySelector(".app-shell"))), 60_000);
    await savedAll(page, 120_000);
    result.desktopCheck = "desktop Chromium, Pixel 5 window: checks the script, not a phone";
    result.storage = await storageReport(page);
    result.saves = await saveLatency(page);
  } finally {
    await browser.close();
    site.close();
  }
}

if (process.argv.includes("--desktop")) await onDesktop();
else await onDevice();
console.log(JSON.stringify(result, null, 1));
if (arg("--json")) writeFileSync(arg("--json"), JSON.stringify(result, null, 1));
