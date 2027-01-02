// Playwright loader, the viewports, and "open the browser app with fixed data" — shared by run.mjs and selftest.mjs.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../browser-app/serve.mjs";
import { seedFixedData, IDS } from "./seed.mjs";
import { INPAGE_SOURCE } from "./inpage.mjs";

export const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
export const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();

/** The widths of the audit. `mobile` uses Playwright's Pixel 5 (touch, device pixel ratio, mobile viewport). */
export const VIEWPORTS = [
  { id: "1280", label: "桌面 1280×800", width: 1280, height: 800 },
  { id: "1440", label: "桌面 1440×900", width: 1440, height: 900 },
  { id: "1920", label: "桌面 1920×1080", width: 1920, height: 1080 },
  { id: "1100", label: "窄桌面 1100×800", width: 1100, height: 800 },
  { id: "1000", label: "桌面 1000×800", width: 1000, height: 800 },
  { id: "900", label: "平板 900×1200", width: 900, height: 1200 },
  // The owner's tablet, landscape (Galaxy Tab S9, measured on the device 2026-11-17): wide enough for the desktop layout, only 714 tall, touch.
  { id: "1204", label: "寬但矮的平板 1204×714", width: 1204, height: 714, touch: true },
  { id: "pixel5", label: "手機 Pixel 5", device: "Pixel 5", mobile: true },
  { id: "1440-dark", label: "桌面 1440×900 深色", width: 1440, height: 900, dark: true },
];

// A fresh workspace splits evenly. Keep the inspector closed to leave just
// the two pages and the 6px divider. The screen checks both actual widths.
export const PANE_PROFILES = [450, 600, 900].map(paneWidth => ({
  id: `pair-${paneWidth}`, label: `並排各 ${paneWidth}px`, paneWidth,
  width: 2 * paneWidth + 6, height: 900, storage: { "onden.inspectorOpen": "0" },
}));

/** The tablet set (`run.mjs --set tablet`): the owner's Galaxy Tab S9, held sideways, measured 2026-11-17 — about 1204×714 CSS pixels, touch.
 *  Kept apart from VIEWPORTS: the main audit's baseline only ever shrinks (scripts/ratchetLib.mjs), so a new width cannot join it.
 *  `panes`: both side panes opened wide (the app's own saved widths, lib/paneWidths.ts), which leaves the note column about 435 px — the
 *  "three columns open" the owner reported; at the default widths the note column is 664 px wide and none of those problems show.
 *  The second row is the same width with the on-screen keyboard open (the window is 372 px high; the app reads visualViewport,
 *  which Chromium shrinks the same way as the window). */
const TABLET_PANES = { "onden.sidebarWidth": "400", "onden.inspectorWidth": "369" };
export const TABLET_PROFILES = [
  { id: "tablet-1204", label: "平板 1204×714 觸控，三欄都開", width: 1204, height: 714, deviceScaleFactor: 2, touch: true, tablet: true, storage: TABLET_PANES },
  { id: "tablet-1204-kbd", label: "平板 1204×372 觸控，鍵盤打開", width: 1204, height: 372, deviceScaleFactor: 2, touch: true, tablet: true, storage: TABLET_PANES },
];

export const READY_TEXT = "歡迎來到 Onden 本機版";

export async function launch() {
  return playwright.chromium.launch();
}

export function contextOptions(vp) {
  const base = { locale: "zh-TW", timezoneId: "UTC", colorScheme: vp.dark ? "dark" : "light", reducedMotion: vp.motion ?? "reduce" };
  // A phone at another width than the device's own (the screens gate's 390): the device's touch, pixel ratio and user agent, this window.
  if (vp.mobile) return { ...playwright.devices[vp.device], ...(vp.width ? { viewport: { width: vp.width, height: vp.height } } : {}), ...base };
  // `touch`: a touch screen of any width (a tablet): the page sees (pointer: coarse), as on the real device.
  return { ...base, viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.deviceScaleFactor ?? 1, ...(vp.touch ? { isMobile: true, hasTouch: true } : {}), ...(vp.screen ? { screen: vp.screen } : {}) };
}

export function startSite(dir = "dist-browser", options = {}) {
  return serve(resolve(here, "../..", dir), options);
}

/** Open the app in a fresh browser context (its own empty database), put the fixed data in, reload so the app shows it. */
export async function openApp(browser, site, vp, { seed = true, extraSeed = null, beforeLoad = null } = {}) {
  const context = await browser.newContext(contextOptions(vp));
  // Device preferences the profile starts with (the app reads them when it loads, so they go in before the first page does).
  if (vp.storage) await context.addInitScript((entries) => { for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value); }, vp.storage);
  if (beforeLoad) await beforeLoad(context);
  // dist-browser has no pdf.worker.min.mjs (the real app serves it from public/): hand it over, so a PDF note draws its pages.
  const worker = readFileSync(join(here, "../../public/pdf.worker.min.mjs"));
  await context.route("**/pdf.worker.min.mjs", (route) => route.fulfill({ status: 200, contentType: "text/javascript", body: worker }));
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(site.base);
  await page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 });
  if (seed) {
    await seedFixedData(page);
    if (extraSeed) await extraSeed(page); // data only the style census uses; the layout audit's own data stays as it was
    await waitSaved(page);
    await page.goto(site.base);
    await page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 });
  }
    await installHelpers(page);
  return { context, page, errors };
}

/** The in-page helpers survive client-side navigation but not a reload. */
export async function installHelpers(page) {
  await page.evaluate(INPAGE_SOURCE);
  // The browser app's own 「本機版」 pill floats over the corner of every screen; the real app has no such thing,
  // so it is taken out of the picture (it would "cover" whatever list sits under it). The same for the floating
  // 「這次更新」 card, which comes and goes on its own timing and would make the result depend on when it appeared.
  await page.addStyleTag({ content: ".trial-notice, .trial-notice-button, [class*='trial-notice'], .device-notices--whats-new { display: none !important; }" }).catch(() => {});
}

/** The browser app's save state, or null on a page that has none (selftest.mjs's fake pages). The status words on screen follow it. */
export function saveState(page) {
  return page.evaluate(async () => {
    try { const r = await fetch("/api/browser-app/state"); return r.ok ? await r.json() : null; } catch { return null; }
  });
}

/** Wait until the worker says the browser's storage has the latest copy (a reload before that loses the last writes). */
export async function waitSaved(page, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const s = await saveState(page);
    if (s && !s.unsaved && s.lastSavedAt !== null) return;
    await page.waitForTimeout(300);
  }
  throw new Error("the browser app did not save in time");
}

/** What the shared seed holds (each note's parent, title and text), as one string. A screen's checks must leave it as it was: the next
 *  screen is judged on the same notes (R9 once tapped a 「放到…」 row and moved the long note under another one). */
export async function dataFingerprint(page) {
  const ids = [IDS.long, IDS.parent, IDS.childA, IDS.childB, IDS.childC, IDS.deepChild, IDS.longTitle, IDS.taskNote, IDS.slidesNote];
  return page.evaluate(async (ids) => {
    const rows = [];
    for (const id of ids) { const j = await (await fetch("/api/nodes/" + id)).json(); const n = j.node ?? j; rows.push([id, n.parent_id ?? null, n.title, n.markdown ?? null]); }
    return JSON.stringify(rows);
  }, ids);
}
