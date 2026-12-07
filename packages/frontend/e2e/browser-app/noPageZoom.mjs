#!/usr/bin/env node
// The app is not a web page to zoom or copy labels from, in a real engine (browser app, no server):
//   - two fingers spread on the note's text or on the top bar leave the whole window at 100%;
//   - the probe can see a zoom: with the old root rule put back (`touch-action: manipulation`) the same two fingers zoom;
//   - buttons, tabs and the bars do not select their label; the note's text does.
//   node e2e/browser-app/noPageZoom.mjs [tablet|mobile-chrome] [--dir dist-browser] [--out <folder>]
// tablet is the owner's Tab S9 window (lib/devices.mjs), mobile-chrome a 390×844 phone window; emulation, not a device.
// Two fingers are sent as raw touch events (Input.dispatchTouchEvent): Input.synthesizePinchGesture does not zoom
// Chromium's headless shell at all, so it could not tell the two rules apart.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { TAB_S9 } from "./lib/devices.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "tablet";
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const root = resolve(here, "../..", arg("--dir", "dist-browser"));
const out = resolve(arg("--out", join(here, "shots")));
mkdirSync(out, { recursive: true });
const phone = engine === "mobile-chrome";
const site = await serve(root);
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...(phone ? { ...playwright.devices["Pixel 5"], viewport: { width: 390, height: 844 } } : TAB_S9), locale: "zh-TW" });
const page = await context.newPage();
const cdp = await context.newCDPSession(page);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const failures = [];
const check = (ok, name, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(name); };
const shot = (name) => page.screenshot({ path: join(out, `noPageZoom-${engine}-${name}.png`) });
const workerUp = async () => { const end = Date.now() + 120_000; while (Date.now() < end) { if (await page.evaluate(async () => { try { return (await fetch("/api/browser-app/state")).ok; } catch { return false; } }).catch(() => false)) return true; await page.waitForTimeout(500); } return false; };
const open = async (query = "") => { await page.goto(`${site.base}${query}`); if (!(await workerUp())) throw new Error("the app's worker did not start"); };
const api = (method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
  return r.status === 204 ? null : r.json();
}, [method, path, body]);
const until = async (probe, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(300); } return false; };
const saved = () => until(async () => { const state = await api("GET", "/api/browser-app/state"); return !state.unsaved && state.lastSavedAt !== null; });

/** Two fingers put down 80 px apart at the middle of `box` and spread to 480 px, then lifted. */
const spread = async (box) => {
  const cx = box.x + box.width / 2;
  const cy = box.y + Math.min(box.height / 2, 120);
  const fingers = (d) => [{ x: cx - d, y: cy, id: 1 }, { x: cx + d, y: cy, id: 2 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(40) });
  for (let d = 40; d <= 240; d += 10) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(d) });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(600);
};
const zoom = () => page.evaluate(() => window.visualViewport?.scale ?? 1);
const selectable = (selector) => page.evaluate((s) => {
  const el = document.querySelector(s);
  return el ? getComputedStyle(el).userSelect : "missing";
}, selector);

const WORD = "xyzzy不縮放的字";
try {
  await open();
  const note = await api("POST", "/api/nodes", { title: "雙指與選字", markdown: `${WORD}\n\n第二段文字。\n` });
  await saved();
  await open(`?view=notes&node=${note.id}&lens=editor`);
  const text = page.locator(".cm-content").first();
  await text.waitFor({ timeout: 40_000 });
  await page.waitForTimeout(800);
  await shot("1-note");

  // 1 — two fingers on the note's text and on the top bar: the window stays at 100%.
  await spread(await text.boundingBox());
  check(Math.abs((await zoom()) - 1) < 0.01, "two fingers on the note's text leave the window at 100%", `scale ${await zoom()}`);
  const bar = page.locator(phone ? ".mobile-bottom-nav" : ".app-topbar").first();
  if (await bar.count()) {
    await spread(await bar.boundingBox());
    check(Math.abs((await zoom()) - 1) < 0.01, `two fingers on the ${phone ? "bottom" : "top"} bar leave the window at 100%`, `scale ${await zoom()}`);
  } else check(false, `the ${phone ? "bottom" : "top"} bar is on screen`);
  await shot("2-after-spread");

  // 2 — interface labels are not selectable; the note's text is.
  const chrome = phone ? [".mobile-bottom-nav button", '[role="tab"]'] : [".app-topbar button", '[role="tab"]'];
  for (const s of chrome) {
    const value = await selectable(s);
    check(value === "none", `${s} does not select its label`, value);
  }
  const body = await selectable(".cm-content");
  check(body !== "none" && body !== "missing", "the note's text stays selectable", body);
  const picked = await page.evaluate(() => {
    const el = document.querySelector(".cm-content");
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    const got = sel.toString();
    sel.removeAllRanges();
    return got;
  });
  check(picked.includes(WORD), "selecting the note's text gets its words", picked.slice(0, 40));

  // 3 — negative control: the old root rule lets the same two fingers zoom, so a pass above is not a probe that sees nothing.
  await page.addStyleTag({ content: "html { touch-action: manipulation !important; }" });
  await spread(await text.boundingBox());
  const zoomed = await zoom();
  check(zoomed > 1.5, "control: with the old root rule the same two fingers zoom the window", `scale ${zoomed}`);

  check(errors.length === 0, "no page errors", errors.join(" | "));
} catch (e) {
  check(false, "the script ran to the end", String(e).slice(0, 300));
  await shot("error").catch(() => {});
} finally {
  await browser.close();
  site.close();
}
console.log(failures.length ? `\n${failures.length} FAILED` : "\nall passed");
process.exit(failures.length ? 1 : 0);
