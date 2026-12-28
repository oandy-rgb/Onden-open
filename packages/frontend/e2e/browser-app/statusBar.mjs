#!/usr/bin/env node
// The owner's tablet after a system update (issue #3051): an installed web app whose window starts at the screen's top edge, under the status
// bar, while `env(safe-area-inset-top)` is 0. appShell/head.ts `assumedStatusBar` then assumes 24px.
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/statusBar.mjs [--dir dist-browser]
// Emulation, not the device: a window of 1204×738 on a screen of 1204×752 in an Android-like Chromium. Chromium cannot be told it is
// `display-mode: standalone`, so matchMedia answers for that one query. A real inset is set with the DevTools protocol (it drives env()).
// A build without the rule fails the checks of the first part; the "nothing changes" part passes with and without it.
import { launch, startSite, openApp, installHelpers, waitSaved } from "../layout-audit/env.mjs";
import { IDS } from "../layout-audit/seed.mjs";

const dirFlag = process.argv.indexOf("--dir");
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };

const SCREEN = { width: 1204, height: 752 };
const TABLET = { id: "tablet-under-status-bar", width: 1204, height: 738, screen: SCREEN, deviceScaleFactor: 2, touch: true };
/** `?tab` in the address makes the same window a browser tab. */
const standalone = (context) => context.addInitScript(() => {
  const real = window.matchMedia.bind(window);
  const tab = sessionStorage.getItem("test.tab") === "1";
  window.matchMedia = (q) => (q === "(display-mode: standalone)" ? { matches: !tab, media: q, addEventListener() {}, removeEventListener() {} } : real(q));
});

const browser = await launch();
const site = await startSite(dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser");

const resize = async (page, cdp, width, height, screen = SCREEN, mobile = true) => {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile, screenWidth: screen.width, screenHeight: screen.height });
  await page.waitForTimeout(500);
};
const look = (page) => page.evaluate(() => {
  const bar = document.querySelector(".app-topbar");
  const shown = bar && getComputedStyle(bar).display !== "none" && bar.getBoundingClientRect().height > 0;
  const buttons = shown ? [...bar.querySelectorAll("button, a")].map((b) => b.getBoundingClientRect()).filter((r) => r.height) : [];
  return { bar: shown ? Math.round(bar.getBoundingClientRect().height) : null, highest: buttons.length ? Math.min(...buttons.map((r) => r.top)) : null, count: buttons.length, w: innerWidth, h: innerHeight };
});
/** Everything pressable whose box reaches above 24px and is what is drawn at its middle. */
const above = (page) => page.evaluate(() => window.__audit.clickables(document.body).flatMap((el) => {
  const r = window.__audit.visibleRect(el);
  if (r.top >= 23.5 || (r.width > innerWidth * 0.6 && r.height > innerHeight * 0.6)) return [];
  const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
  return hit && (hit === el || el.contains(hit) || hit.contains(el)) ? [`${window.__audit.selector(el)} top ${Math.round(r.top)}`] : [];
}));

try {
  const { page, context, errors } = await openApp(browser, site, TABLET, { seed: true, beforeLoad: standalone });
  const cdp = await context.newCDPSession(page);
  for (const module of ["rss", "website"]) {
    const status = await page.evaluate(async (m) => (await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: m, imported: true }) })).status, module);
    check(status === 200, `the ${module} module is switched on for the test`, `status ${status}`);
  }
  await waitSaved(page, 60_000);
  const note = `?view=notes&node=${IDS.long}&lens=editor`;
  const open = async (query, selector) => {
    await page.goto(site.base + query);
    await page.locator(selector).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1200);
    await installHelpers(page);
  };
  const clear = async (label, { bar = true } = {}) => {
    // The top bar slides back after the short typing layout: wait for it to be in place (the checks below report it if it never is).
    if (bar) await page.waitForFunction(() => !document.documentElement.hasAttribute("data-typing-short") && document.querySelector(".app-topbar")?.getBoundingClientRect().top === 0, null, { timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(300);
    const s = await look(page);
    if (bar) check(s.bar === 72 && s.count >= 3 && s.highest >= 23.5, `${label}: the top bar is 48+24px and its buttons start below the status bar`, `bar ${s.bar}, highest button ${s.highest}, ${s.count} buttons`);
    const hits = await above(page);
    check(hits.length === 0, `${label}: nothing pressable reaches into the status bar's 24px`, hits.slice(0, 4).join(" | "));
  };

  console.log("— under the status bar (1204×738 on 1204×752, standalone) —");
  for (const [label, query, selector] of [
    ["notes", note, ".obsidian-main"],
    ["tasks", "?view=tasks", ".tasks-page, .workspace-grid"],
    ["reading", "?view=rss", ".reading-hub"],
    ["website", "?view=website", ".workspace-grid > :not(header)"],
    ["split view", `${note}&right=page:tasks`, ".split-pane"],
  ]) { await open(query, selector); await clear(label); }

  await open(note, ".obsidian-main");
  await page.locator(".app-topbar .topbar-settings").first().click();
  await page.getByRole("dialog").first().waitFor();
  await page.waitForTimeout(800);
  await clear("settings", { bar: false });
  await page.keyboard.press("Escape");
  await page.locator(".note-history-link").first().click();
  await page.locator(".nh").first().waitFor();
  await page.waitForTimeout(800);
  await clear("the note history dialog", { bar: false });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+k");
  await page.getByRole("dialog").first().waitFor();
  await page.waitForTimeout(800);
  await clear("the command palette", { bar: false });
  await page.keyboard.press("Escape");

  // The first frame: the head script alone, with every other script refused.
  const bare = await context.newPage();
  await bare.route("**/*.js", (r) => r.abort());
  await bare.goto(site.base);
  const early = await bare.evaluate(() => document.documentElement.style.getPropertyValue("--onden-assumed-safe-top"));
  check(early === "24px", "the head script answers before any of the app's JavaScript runs", `"${early}"`);
  await bare.close();

  const assumed = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--onden-assumed-safe-top"));
  // Typing with a keyboard that shrinks the window: the answer stays.
  await open(note, ".cm-content");
  await page.locator(".cm-content").first().click();
  await resize(page, cdp, 1204, 372);
  check(await assumed() === "24px", "the keyboard shrinking the window under the editor leaves the answer", await assumed());
  await resize(page, cdp, 1204, 738);
  await page.evaluate(() => document.activeElement?.blur());
  await clear("after the keyboard");
  // Held upright, and back.
  await resize(page, cdp, 752, 1190, { width: 752, height: 1204 });
  check(await assumed() === "24px", "upright (752×1190 on 752×1204)", await assumed());
  await resize(page, cdp, 1204, 738);
  await clear("turned back");
  // A real inset wins and is not added to the assumed one.
  for (const top of [36, 10]) {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: { top } });
    await page.waitForTimeout(400);
    const s = await look(page);
    check(s.bar === 48 + top, `the browser reports ${top}px: the bar is 48+${top}, not ${48 + top + 24}`, `bar ${s.bar}`);
    const read = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--onden-safe-top"));
    check(read === `${top}px`, `a script reads the inset as ${top}px, not as the formula`, `"${read}"`);
  }
  await cdp.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });

  console.log("— nothing changes —");
  const unchanged = async (label) => { const s = await look(page); check(s.bar === 48, `${label}: the top bar is 48px`, `bar ${s.bar}, window ${s.w}×${s.h}`); };
  await open(note, ".obsidian-main");
  await resize(page, cdp, 1204, 714); await unchanged("status bar and gesture strip outside the window (as in November)");
  await resize(page, cdp, 1204, 704); await unchanged("48px unused (three-button bar)");
  await resize(page, cdp, 960, 738); await unchanged("narrower than the screen (split screen)");
  await resize(page, cdp, 1204, 360); await unchanged("half the height (split screen), nothing being typed");
  await resize(page, cdp, 1204, 738);
  await page.evaluate(() => document.documentElement.requestFullscreen());
  await page.waitForTimeout(800);
  check(await page.evaluate(() => !!document.fullscreenElement), "the page went full screen");
  await unchanged("an element in full screen");
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForTimeout(800);
  await page.evaluate(() => sessionStorage.setItem("test.tab", "1"));
  await open(note, ".obsidian-main"); await unchanged("a browser tab");
  check(errors.length === 0, "the page raised no errors", errors[0] ?? "");
  await context.close();

  // Samsung Internet (the owner's tablet, 2026-12-28): known by its name, not by what it says about being installed.
  const samsung = await openApp(browser, site, TABLET, { seed: false, beforeLoad: (context) => context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "userAgent", { get: () => "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/31.0 Chrome/148.0.0.0 Safari/537.36" });
    Object.defineProperty(Navigator.prototype, "vendor", { get: () => "" });
  }) });
  await installHelpers(samsung.page);
  const under = await look(samsung.page);
  check(under.bar === 72 && under.highest >= 23.5, "Samsung Internet that does not say it is an installed app: the top bar is 48+24px", `bar ${under.bar}, highest button ${under.highest}`);
  await resize(samsung.page, await samsung.context.newCDPSession(samsung.page), 1204, 660);
  const tab = await look(samsung.page);
  check(tab.bar === 48, "Samsung Internet with its own bars above the page (a tab): the top bar is 48px", `bar ${tab.bar}`);
  await samsung.context.close();

  // A desktop installed app, maximised with the taskbar hidden: not Android (no window.orientation).
  const desktop = await openApp(browser, site, { id: "desktop", width: 1204, height: 738, screen: SCREEN }, { seed: false, beforeLoad: standalone });
  await installHelpers(desktop.page);
  const d = await look(desktop.page);
  check(d.bar === 48, "a desktop installed app of the same size: the top bar is 48px", `bar ${d.bar}`);
  await desktop.context.close();
} finally {
  await browser.close();
  await site.close?.();
}
if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
