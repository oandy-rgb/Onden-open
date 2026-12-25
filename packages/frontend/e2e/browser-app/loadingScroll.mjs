#!/usr/bin/env node
// 內文晚到時不搶畫面: a note opens while its text is still on the way, and the person has already moved (browser app,
// real editor, real lazy-body path):
//   node e2e/browser-app/loadingScroll.mjs [chromium|mobile-chrome]
// mobile-chrome is a 390px touch window (swipes are CDP touch gestures), chromium a 1440px window (wheel).
// The page asks for the slim bootstrap (note texts left out), and the note's own GET is held until the script has
// moved: the wait is exactly as long as the script makes it. NOT a phone: no real compositor, no momentum.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const touch = engine === "mobile-chrome";
const options = touch
  ? { ...playwright.devices["Pixel 5"], viewport: { width: 390, height: 844 } }
  : { ...playwright.devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } };
const dirAt = process.argv.indexOf("--dir");
const site = await serve(resolve(here, "../..", dirAt > 0 ? process.argv[dirAt + 1] : "dist-browser"));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const TEXT = Array.from({ length: 60 }, (_, i) => `第 ${i} 段：` + "撐高頁面的文字。".repeat(8)).join("\n\n");
/** Near the end of the text: far below the first screen, so following the caret is plain to see. */
const CARET = TEXT.length - 60;

// The page's own fetch is replaced by the app (lib/browserAppBridge) after this runs: wrap whatever is put there.
const holdTheText = () => {
  let inner = window.fetch;
  window.__held = [];
  const outer = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (sessionStorage.getItem("__hold") && url.pathname === "/api/bootstrap") {
      // The first answer is the slim one. A later one would put the text into the page (or, slim again, take it
      // out and remount the editor), so it stays on the way.
      if (window.__booted) return new Promise(() => {});
      window.__booted = true;
      url.searchParams.set("bodies", "none");
      return inner(new Request(url, input instanceof Request ? input : init));
    }
    // The sync would bring the new note's text by another door.
    if (sessionStorage.getItem("__hold") && !window.__open && url.pathname.startsWith("/api/sync")) return new Promise(() => {});
    if (!window.__open && url.pathname === `/api/nodes/${sessionStorage.getItem("__hold")}` && (init?.method ?? input.method ?? "GET") === "GET") {
      return new Promise((done) => window.__held.push(() => done(inner(input, init))));
    }
    return inner(input, init);
  };
  Object.defineProperty(window, "fetch", { configurable: true, get: () => outer, set: (next) => { inner = next; } });
};

const browser = await playwright.chromium.launch();
const errors = [];

/** A fresh device with one long note, opened so that its text is still on the way. `stash` is what the session kept. */
async function openWaiting(stash) {
  const context = await browser.newContext({ ...options, locale: "zh-TW" });
  await context.addInitScript(holdTheText);
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const id = await page.evaluate(async (markdown) => {
    const made = await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "長筆記", markdown }) })).json();
    return made.id;
  }, TEXT);
  await page.waitForFunction(async () => { const s = await (await fetch("/api/browser-app/state")).json(); return !s.unsaved && s.lastSavedAt !== null; });
  await page.evaluate(([id, stash, at]) => {
    sessionStorage.setItem("__hold", id);
    sessionStorage.setItem(`onden.${stash}.${id}`, JSON.stringify({ anchor: at, head: stash === "pendingCursor" ? at + 6 : at }));
  }, [id, stash, CARET]);
  // A reload would read the text from the page's own copy of the notes (IndexedDB) and never ask for it. Leave the
  // app for a page of the same site that opens no database, and delete that copy: the note is then not on this device.
  await page.goto(`${site.base}manifest.webmanifest`);
  await page.evaluate(() => Promise.all(["onden-storage", "onden-journal"].map((name) => new Promise((done, fail) => {
    const gone = indexedDB.deleteDatabase(name);
    gone.onsuccess = () => done();
    gone.onerror = () => fail(gone.error);
  }))));
  await page.goto(`${site.base}?view=notes&node=${id}`);
  await page.waitForFunction(() => window.__held.length > 0 && document.querySelector(".lazy-loading-pane"), null, { timeout: 90_000 }).catch(async (error) => {
    console.log("not waiting:", JSON.stringify(await page.evaluate(() => ({ held: window.__held.length, pane: !!document.querySelector(".lazy-loading-pane"), editor: !!document.querySelector(".cm-content"), url: location.search, shown: document.body.innerText.slice(0, 160) }))));
    throw error;
  });
  return { page, context, cdp: await context.newCDPSession(page) };
}

/** Where the page is scrolled: the window on a phone, the note page's scroller on a desktop. */
const scrolled = (page) => page.evaluate(() => Math.round(Math.max(window.scrollY, document.querySelector(".obsidian-main.note-document")?.scrollTop ?? 0)));

/** A finger at `y` on the glass (mobile-chrome). */
const finger = ({ cdp }, type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 195, y }] });
const frame = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())));

/** The person moves down the page by about `distance`: a finger swipe (one move a frame, held still before it lifts,
 *  so it throws no fling), or the wheel. Resolves once the page has had the event. */
async function scrollByHand(at, distance) {
  await at.page.evaluate((type) => { window.__had = false; addEventListener(type, () => { window.__had = true; }, { capture: true, once: true }); }, touch ? "touchend" : "wheel");
  if (touch) {
    await finger(at, "touchStart", 700);
    for (let step = 1; step <= 14; step++) {
      await finger(at, "touchMove", 700 - (distance * Math.min(step, 10)) / 10);
      await frame(at.page);
    }
    await finger(at, "touchEnd");
  } else {
    await at.page.mouse.move(900, 500);
    await at.page.mouse.wheel(0, distance);
  }
  await at.page.waitForFunction(() => window.__had);
}

/** Resolves once the page's scroll has stayed the same for 30 frames (CodeMirror scrolls in its own measure frame). */
const still = (page) => page.evaluate(() => new Promise((done) => {
  let last = -1, same = 0;
  const tick = () => {
    const now = window.scrollY + (document.querySelector(".obsidian-main.note-document")?.scrollTop ?? 0);
    same = now === last ? same + 1 : 0;
    last = now;
    if (same >= 30) done(); else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}));

async function textArrives(page) {
  await page.evaluate(() => { window.__open = true; for (const release of window.__held.splice(0)) release(); });
  await page.locator(".md-editor-cm .cm-content .cm-line").first().waitFor({ timeout: 60_000 });
  await still(page);
}

/** The editor's caret, to see it came back whether or not the page followed it. */
const caret = (page) => page.evaluate(() => {
  const el = document.querySelector(".md-editor-cm .cm-content");
  return (el.cmTile?.view ?? el.cmTile?.root?.view ?? el.cmView?.view)?.state.selection.main.head ?? -1;
});

/** 預覽 or 編輯: the icons in the note's title strip on a wide screen, the ⋯ menu on a phone. */
async function chooseView(page, name) {
  if (!touch) return page.getByRole("radio", { name, exact: true }).first().click();
  await page.getByRole("button", { name: "更多動作" }).first().click();
  await page.getByRole("menuitem", { name }).first().click();
}

/** Whether the editor's caret is inside the window. */
const caretSeen = (page) => page.evaluate(() => {
  const el = document.querySelector(".md-editor-cm .cm-content");
  const view = el.cmTile?.view ?? el.cmTile?.root?.view ?? el.cmView?.view;
  const at = view?.coordsAtPos(view.state.selection.main.head);
  return !!at && at.top >= 0 && at.bottom <= innerHeight;
});

try {
  { // Nothing touched: the page goes to the caret, as it did.
    const at = await openWaiting("cursor");
    await textArrives(at.page);
    const y = await scrolled(at.page);
    check("untouched: the page goes to the last caret", y > 500, `scroll ${y}`);
    await at.context.close();
  }
  { // Moved while the text was on the way.
    const at = await openWaiting("cursor");
    await scrollByHand(at, 300);
    await textArrives(at.page);
    const y = await scrolled(at.page);
    // No further than the finger itself went, and nowhere near the caret.
    check("moved while loading: the page stays where the person left it", y <= 300, `scroll ${y}`);
    const head = await caret(at.page);
    check("moved while loading: the caret still comes back", head === CARET, `caret ${head}, stashed ${CARET}`);
    await scrollByHand(at, 400);
    await still(at.page);
    const after = await scrolled(at.page);
    check("...and the next scroll is theirs", after > y + 200 && after < y + 600, `scroll ${y} → ${after}`);
    await at.context.close();
  }
  if (touch) { // The finger is still down when the text arrives.
    const at = await openWaiting("cursor");
    await finger(at, "touchStart", 600);
    await finger(at, "touchMove", 500);
    await textArrives(at.page);
    await finger(at, "touchMove", 400);
    await finger(at, "touchEnd");
    await still(at.page);
    const y = await scrolled(at.page);
    check("finger down as the text arrives: no jump to the caret", y < 250, `scroll ${y}`);
    await at.context.close();
  }
  { // A place the opening asked for (a backlink's mention) is still gone to.
    const at = await openWaiting("pendingCursor");
    await scrollByHand(at, 300);
    await textArrives(at.page);
    const y = await scrolled(at.page);
    check("a jump from a link still lands on its place", y > 500, `scroll ${y}, caret ${await caret(at.page)}, handoff left ${await at.page.evaluate(() => Object.keys(sessionStorage).some((k) => k.startsWith("onden.pendingCursor.")))}`);
    await at.context.close();
  }
  // Once the text is there the hold is over: leaving the editor and coming back goes to the caret, as it always did.
  const preview = (scroll) => async (page) => {
    await chooseView(page, "預覽");
    await page.locator(".obsidian-preview--md p").first().waitFor();
    await still(page);
    await page.evaluate((y) => { const el = document.querySelector(".obsidian-main.note-document"); if (el && el.scrollHeight > el.clientHeight) el.scrollTop = y; window.scrollTo(0, y); }, scroll);
    await still(page);
  };
  const byMenu = async (page) => chooseView(page, "編輯");
  const byKey = async (page) => page.keyboard.press("Control+e");
  const handwriting = async (page) => {
    await page.getByRole("button", { name: "新增檢視" }).first().click();
    await page.getByText("手寫", { exact: true }).first().click();
    await page.locator(".page-ink-surface").first().waitFor({ timeout: 30_000 });
    await still(page);
  };
  const toContent = async (page) => page.getByRole("tab", { name: "內容" }).first().click();
  const trips = [
    ["預覽 and back", preview(0), byMenu],
    ["預覽 scrolled down and back", preview(1500), byMenu],
    ...(touch ? [] : [["Ctrl+E twice", async (page) => { await byKey(page); await page.locator(".obsidian-preview--md p").first().waitFor(); await still(page); }, byKey]]),
    ["手寫 tab and back to 內容", handwriting, toContent],
  ];
  for (const [name, leave, back] of trips) {
    const at = await openWaiting("cursor");
    await scrollByHand(at, 300);
    await textArrives(at.page);
    await leave(at.page);
    await back(at.page);
    await at.page.locator(".md-editor-cm .cm-content .cm-line").first().waitFor();
    await still(at.page);
    const y = await scrolled(at.page);
    const seen = await caretSeen(at.page);
    check(`moved while loading, then ${name}: the page goes back to the caret`, y > 500 && seen, `scroll ${y}, caret ${seen ? "on" : "off"} screen`);
    await at.context.close();
  }
  check("no script errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  site.close();
}
console.log(`${engine}: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
