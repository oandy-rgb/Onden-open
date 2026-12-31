#!/usr/bin/env node
// Back closes the newest surface and leaves the page underneath (hooks/useEscapeKey.ts: useDismiss; docs/agents/decisions-ui.md):
//   node e2e/browser-app/backClosesSurfaces.mjs [chromium|mobile-chrome] [--dir dist-browser]
// For each surface: open it, ask the browser to close it the way Android's Back does (a close request, see below),
// and check that only that surface went, the address is unchanged, and no history entry was added by opening it.
//  1. a note's ⋯ menu (a sheet on the phone, a popover on the desktop)
//  2. the phone's Info panel of a note (a sheet over the note)
//  3. the notes sidebar's search box (on the phone, on the list)
//  4. (desktop only) a browser with no CloseWatcher (Firefox): Back is history there, one entry per open surface.
//     Back closes the ⋯ menu; and a menu item that opens a panel (the sidebar's 「在裡面新增」) or another page (the top
//     bar's 「更多 › 歷史」) keeps what it opened — the closing menu's late history step must not take it away again.
//     CloseWatcher is taken out of the page before it loads; the rest is Chromium's own history.
//
// What this is not: Android's Back. A close request is what the system Back button and gesture send to a page that has
// a CloseWatcher or an open <dialog>; Playwright cannot press that button, but Esc with nothing focused makes the same
// request in Chromium (no key handler of ours sees it), so that is what is sent. "Phone" is Playwright's Pixel 5
// emulation (size, touch), not a device. The desktop toolbar's Back button is history, not a close request: unchanged.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { listMenu } from "./helpers/phoneShell.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv.slice(2).find((arg) => arg === "chromium" || arg === "mobile-chrome") ?? "chromium";
const phone = engine === "mobile-chrome";
const dirFlag = process.argv.indexOf("--dir");
const site = await serve(resolve(here, "../..", dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser"));
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...(phone ? playwright.devices["Pixel 5"] : { viewport: { width: 1280, height: 800 } }), locale: "zh-TW" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  [${engine}] ${name}${detail ? `  (${detail})` : ""}`); };

const visible = (selector) => page.evaluate((s) => [...document.querySelectorAll(s)].some((el) => el.getBoundingClientRect().height > 0), selector);
const historyLength = () => page.evaluate(() => history.length);
const address = () => page.evaluate(() => location.search);
/** The browser's close request: what Back sends. Focus is taken off the surface first so no handler of ours hears the key. */
const closeRequest = async () => {
  await page.evaluate(() => { (document.activeElement)?.blur?.(); });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
};
const noteShown = () => visible(".obsidian-title-input");

try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  check("the browser has CloseWatcher (else Back is not tested here)", await page.evaluate(() => typeof CloseWatcher === "function"));
  await page.waitForTimeout(1500);

  // ── 1. A note's ⋯ menu ──────────────────────────────────────────────────────
  {
    const before = { length: await historyLength(), address: await address() };
    await page.getByRole("button", { name: "更多動作" }).first().click();
    await page.waitForTimeout(500);
    check("1. the note's ⋯ menu opens", await visible('[role="menu"][aria-label="更多動作"]'));
    check("1. opening it adds no history entry", (await historyLength()) === before.length);
    await closeRequest();
    check("1. Back closes the menu", !(await visible('[role="menu"][aria-label="更多動作"]')));
    check("1. the note and its address stay", (await noteShown()) && (await address()) === before.address);
  }

  // ── 2. The phone's Info panel ───────────────────────────────────────────────
  if (phone) {
    const before = { length: await historyLength(), address: await address() };
    await page.getByRole("button", { name: "資訊" }).first().click();
    await page.waitForTimeout(800);
    check("2. the Info panel opens over the note", (await visible(".note-info-sheet")) && (await noteShown()));
    check("2. opening it adds no history entry", (await historyLength()) === before.length);
    await closeRequest();
    check("2. Back closes the panel", !(await visible(".note-info-sheet")));
    check("2. the note and its address stay", (await noteShown()) && (await address()) === before.address);
  }

  // ── 3. The sidebar's search ─────────────────────────────────────────────────
  {
    if (phone) {
      await page.goto(`${site.base}?view=notes`);
      await page.waitForTimeout(1500);
      // The app may still be opening its landing note: tap 筆記 until the list, not a note, is on screen.
      for (let i = 0; i < 12 && !(await visible("[data-sb-id]") && !(await address()).includes("node=")); i++) {
        await page.getByText("筆記", { exact: true }).last().click().catch(() => {});
        await page.waitForTimeout(1200);
      }
    }
    const before = { length: await historyLength(), address: await address() };
    if (phone) await listMenu(page, "搜尋筆記");
    else await page.getByRole("button", { name: "搜尋筆記" }).first().click();
    await page.waitForTimeout(500);
    const field = '.search-field input, input[type="search"]';
    check("3. the search box opens", await visible(field));
    await closeRequest();
    check("3. Back closes the search box", !(await visible(field)));
    check("3. the list stays where it was", (await address()) === before.address && (await historyLength()) === before.length);
  }

  // ── 4. No CloseWatcher (Firefox) ─────────────────────────────────────────────
  if (!phone) {
    const plain = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-TW" });
    await plain.addInitScript(() => { delete window.CloseWatcher; });
    const p = await plain.newPage();
    p.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    const shown = (selector) => p.evaluate((s) => [...document.querySelectorAll(s)].some((el) => el.getBoundingClientRect().height > 0), selector);
    const here = () => p.evaluate(() => location.search);
    const fresh = async () => {
      await p.goto(site.base);
      await p.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
      await p.waitForTimeout(1500);
    };
    await fresh();
    check("4. this page has no CloseWatcher", await p.evaluate(() => typeof window.CloseWatcher === "undefined"));
    {
      const before = await here();
      await p.getByRole("button", { name: "更多動作" }).first().click();
      await p.waitForTimeout(500);
      check("4a. the note's ⋯ menu opens", await shown('[role="menu"][aria-label="更多動作"]'));
      await p.goBack();
      await p.waitForTimeout(600);
      check("4a. Back closes the menu", !(await shown('[role="menu"][aria-label="更多動作"]')));
      check("4a. the note and its address stay", (await shown(".obsidian-title-input")) && (await here()) === before, await here());
    }
    {
      await fresh();
      await p.locator("[data-sb-id]").filter({ hasText: "快速上手" }).first().click({ button: "right" });
      await p.waitForTimeout(500);
      await p.getByRole("menuitem", { name: "在裡面新增" }).click();
      await p.waitForTimeout(900);
      check("4b. a menu item's panel (在裡面新增) is still open after the menu closed", await shown('[aria-label="在裡面新增"]'));
    }
    {
      await fresh();
      const before = await here();
      await p.locator(".app-topbar").getByRole("button", { name: /^更多/ }).first().click();
      await p.waitForTimeout(500);
      await p.getByRole("menuitem", { name: "歷史" }).click();
      await p.waitForTimeout(900);
      check("4c. a menu item that changes page (更多 › 歷史) keeps the new page", (await here()).includes("view=timeline"), await here());
      await p.goBack();
      await p.waitForTimeout(900);
      check("4c. Back from it returns to the note", (await here()) === before, await here());
    }
    await plain.close();
  }

  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  check("ran to the end", false, String(error).slice(0, 300));
}
await browser.close();
await site.close?.();
process.exit(results.every(Boolean) ? 0 : 1);
