// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/sameTabReopen.mjs [chromium|mobile-chrome] [--dir dist-browser]
// Issue #2165: the browser app opened again in the SAME tab (the address bar's Enter on the same address, a bookmark,
// a shared link) or brought back with back/forward stayed on 「已在另一個分頁開啟」 — the page it replaced still held the
// one-tab lock (BROWSER_APP_LOCK, lib/webLock.ts). Here:
//   1. a word is typed into a note and, without waiting, the same tab goes to the same address: the app opens within 30 s,
//      never says 「已在另一個分頁開啟」, and the word is there;
//   2. a word is typed and the tab goes to another page of the site: the page it left (kept in the back/forward cache)
//      no longer holds the lock; then back, forward and back again: the app is there each time, with the word;
//   3. a second tab really open at the same time still gets 「已在另一個分頁開啟」 and no app; once the first tab is closed,
//      it opens by itself.
// Playwright starts Chromium with the back/forward cache turned off (--disable-back-forward-cache); real browsers have
// it on, so it is turned back on here, in the full Chromium (the headless shell has no such cache). This Chromium takes
// the lock away from a cached page when another page asks for it; on the owner's Chrome 142 tablet the cached page kept
// it for minutes (the issue's navigator.locks.query()). So step 1 alone passed before the fix here; step 2's "holds no
// lock" is the cause itself, and step 3 is a holder that lets go late, which the one-time ask never noticed.
// mobile-chrome is Chromium with Pixel 5's window: an emulation, not a phone or tablet.
// Exit code 1 when a check fails; 2 when the browser cannot start.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { serve } from "./serve.mjs";
import { contextOptions, READY_TEXT, VIEWPORTS } from "../layout-audit/env.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const dirArg = process.argv.indexOf("--dir");
const vp = VIEWPORTS.find((v) => v.id === (engine === "mobile-chrome" ? "pixel5" : "1280"));
const OTHER_TAB = "已在另一個分頁開啟";
const OPEN_WITHIN_MS = 30_000;
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

let browser;
try { browser = await playwright.chromium.launch({ channel: "chromium", ignoreDefaultArgs: ["--disable-back-forward-cache"] }); } catch (error) { console.log(`SKIPPED: ${String(error).slice(0, 160)}`); process.exit(2); }
const site = await serve(resolve(here, "../..", dirArg > 0 ? process.argv[dirArg + 1] : "dist-browser"));
const context = await browser.newContext(contextOptions(vp));
// How each document of the tab was shown: a page brought back from the back/forward cache says persisted=true.
await context.addInitScript(() => {
  addEventListener("pageshow", (event) => { try { sessionStorage.setItem("zz-test-shows", `${sessionStorage.getItem("zz-test-shows") ?? ""}${event.persisted ? "C" : "N"}`); } catch { /* not this test's concern */ } });
});

/** Waits for the app or the one-tab notice, whichever comes first; the app counts only when it comes within OPEN_WITHIN_MS. */
async function opened(page) {
  const started = Date.now();
  const app = page.getByText(READY_TEXT).first();
  const notice = page.getByText(OTHER_TAB).first();
  while (Date.now() - started < OPEN_WITHIN_MS) {
    if (await notice.isVisible().catch(() => false)) {
      // The notice may be a moment's step (the lock not freed yet) — it counts only if the app does not follow.
      if (await app.waitFor({ state: "attached", timeout: Math.max(1, OPEN_WITHIN_MS - (Date.now() - started)) }).then(() => true, () => false)) {
        return { ok: true, ms: Date.now() - started, notice: true };
      }
      return { ok: false, ms: Date.now() - started, notice: true };
    }
    if (await app.count().catch(() => 0)) return { ok: true, ms: Date.now() - started, notice: false };
    await page.waitForTimeout(200);
  }
  return { ok: false, ms: Date.now() - started, notice: await notice.isVisible().catch(() => false) };
}
const say = (r) => `${r.ok ? `opened in ${r.ms} ms` : `not open after ${r.ms} ms`}${r.notice ? `, 「${OTHER_TAB}」 was shown` : ""}`;
const shows = (page) => page.evaluate(() => sessionStorage.getItem("zz-test-shows") ?? "").catch(() => "?");
const search = (page, text) => page.evaluate(async (q) => (await (await fetch(`/api/nodes/search?q=${encodeURIComponent(q)}`)).json()).length, text);

const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
await page.goto(site.base);
const first = await opened(page);
check(first.ok && !first.notice, "the first open", say(first));

// 1. Same tab, same address, right after typing: nothing waits for the save.
const word = `同分頁再開${Date.now().toString(36)}`;
await page.waitForTimeout(2_000); // the page's first sync has run; typing starts after it, like a person's
const editor = page.locator(".cm-content").first();
await editor.waitFor({ timeout: 20_000 });
await editor.click();
await page.keyboard.press("Control+End");
await page.keyboard.type(`\n${word}`);
await page.goto(site.base);
const again = await opened(page);
check(again.ok && !again.notice, "the same address opened again in the same tab", say(again));
if (again.ok) {
  let found = 0;
  for (let i = 0; i < 20 && found < 1; i++) { found = await search(page, word); if (found < 1) await page.waitForTimeout(500); }
  check(found > 0, "the word typed just before is still there", `found ${found}`);
}

// 2. Away to another page of the site, then back; forward and back again.
// Another word typed right before leaving: the cached page is closed (its worker ended, its write locks let go), so
// this is a close at 0 s; the check after 「上一頁」 makes sure the page really came back from the cache.
const word2 = `上一頁回來${Date.now().toString(36)}`;
{
  await page.waitForTimeout(2_000);
  const editorAgain = page.locator(".cm-content").first();
  await editorAgain.waitFor({ timeout: 20_000 });
  await editorAgain.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(`\n${word2}`);
}
const showsBeforeBack = (await shows(page)).length + 1; // + the page it goes to
await page.goto(`${site.base}favicon.svg`);
const LOCK = "onden-browser-app-owner"; // BROWSER_APP_LOCK (packages/markdown/src/browserBridge.ts)
const held = await page.evaluate(async (name) => (await navigator.locks.query()).held.filter((lock) => lock.name === name).length, LOCK);
check(held === 0, "the page the tab left holds no lock", `${held} held`);
await page.goBack({ waitUntil: "commit" });
const back = await opened(page);
check(back.ok && !back.notice, "back to the app with 「上一頁」", `${say(back)}; shows ${await shows(page)}`);
// The page that was left right after typing must come back from the cache (C) before it reloads: had it kept a lock the
// next page asked for, this Chromium would have thrown it out of the cache (notRestoredReasons: weblocks-contention),
// and the word below would only prove an ordinary reload. The owner's Chrome 142 does not throw it out: it keeps the
// page frozen with the lock, and the next page waits on it.
{
  const since = (await shows(page)).slice(showsBeforeBack);
  check(since.startsWith("C"), "the page left right after typing came back from the cache, holding no lock another page waited on", `shows after leaving ${since || "nothing"}`);
}
await page.goForward({ waitUntil: "commit" });
await page.goBack({ waitUntil: "commit" });
const backAgain = await opened(page);
check(backAgain.ok && !backAgain.notice, "forward, then back again", `${say(backAgain)}; shows ${await shows(page)}`);
{
  let found = 0;
  for (let i = 0; i < 20 && found < 1; i++) { found = await search(page, word2); if (found < 1) await page.waitForTimeout(500); }
  check(found > 0, "the word typed right before leaving is there after back and forward", `found ${found}`);
}

// 3. Two tabs really open at once: the second is kept out, and opens by itself once the first is closed.
const second = await context.newPage();
await second.goto(site.base);
const kept = await second.getByText(OTHER_TAB).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
await second.waitForTimeout(3_000);
check(kept && (await second.getByText(READY_TEXT).count()) === 0, "a second tab open at the same time says 「已在另一個分頁開啟」 and shows no notes");
check(await page.getByText(READY_TEXT).first().count() > 0, "the first tab still has the app");
await page.close();
const handed = await second.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: OPEN_WITHIN_MS }).then(() => true, () => false);
check(handed, "after the first tab is closed, the second opens by itself");

check(errors.length === 0, "no script errors", errors.join(" | "));
await browser.close();
site.close();
console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
