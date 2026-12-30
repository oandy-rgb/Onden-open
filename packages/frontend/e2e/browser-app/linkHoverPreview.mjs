#!/usr/bin/env node
// 連結懸浮預覽 (issue #2474): a mouse or a hovering pen over a [[link]] to another note opens a read-only preview of it; a finger never does.
//   node e2e/browser-app/linkHoverPreview.mjs [--dir dist-browser] [--out <folder>] [--no-trigger]
// Desktop mouse (editor and reading view), CDP pen hover on the tablet window (Input.dispatchMouseEvent with pointerType "pen"),
// CDP touch long-press and tap (no preview, the tap still follows as before), `[[筆記#標題]]` scrolled to, and Esc / leaving close it.
// `--no-trigger` is the negative control: it stops the page from hearing pointer moves, so every "opens" check must go red.
// Emulation (CDP pen events on a Chromium window), not an S Pen on the tablet.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { TAB_S9 } from "./lib/devices.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const noTrigger = process.argv.includes("--no-trigger");
const root = resolve(here, "../..", arg("--dir", "dist-browser"));
const out = resolve(arg("--out", join(here, "shots")));
mkdirSync(out, { recursive: true });
const site = await serve(root);
const browser = await playwright.chromium.launch();
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const WELCOME = "歡迎來到 Onden 本機版";
const OPEN_MS = 500, CLOSE_MS = 250, PEN_IDLE_MS = 400;
const CARD = ".link-preview";

const FILLER = Array.from({ length: 40 }, (_, i) => `第 ${i + 1} 段填充文字，讓預覽窗需要捲動才看得到後面的標題。`).join("\n\n");
const TARGET = `# 目標筆記\n\n目標筆記的第一段。\n\n${FILLER}\n\n## 深處的標題\n\n標題底下的獨特內容。\n`;
const INNER = "# 內層筆記\n\n內層筆記的內文。\n";
const MIDDLE = "# 中層筆記\n\n中層筆記的內文，連到 [[內層筆記]]。\n";

async function session(device, { pen = false } = {}) {
  const context = await browser.newContext({ ...device, locale: "zh-TW" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  if (noTrigger) await page.addInitScript(() => { for (const t of ["pointermove", "pointerover", "pointerenter"]) window.addEventListener(t, (e) => e.stopImmediatePropagation(), true); });
  await page.goto(site.base);
  await page.getByText(WELCOME).first().waitFor({ state: "attached", timeout: 90_000 });
  const api = (method, path, body) => page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: b ? JSON.stringify(b) : undefined });
    return r.status === 204 ? null : r.json();
  }, [method, path, body]);
  const target = await api("POST", "/api/nodes", { title: "目標筆記", markdown: TARGET });
  const inner = await api("POST", "/api/nodes", { title: "內層筆記", markdown: INNER });
  const middle = await api("POST", "/api/nodes", { title: "中層筆記", markdown: MIDDLE });
  const src = await api("POST", "/api/nodes", { title: "來源筆記", markdown: `到這裡 [[目標筆記]] 與 [[目標筆記#深處的標題]] 與 [[中層筆記]] 與 [[不存在的筆記]]\n\n結尾\n\n${FILLER}\n` });
  await page.waitForTimeout(2500);
  return { context, page, errors, api, ids: { target: target.id, src: src.id, inner: inner.id, middle: middle.id } };
}

const openNote = async (s, id, mode) => {
  await s.page.goto(`${site.base}?view=notes&node=${id}`);
  await s.page.locator(".cm-content", { hasText: "到這裡" }).first().waitFor({ timeout: 40_000 }).catch(() => {});
  if (mode === "read") {
    await s.page.getByRole("tab", { name: /預覽|閱讀/ }).first().click().catch(() => {});
  }
};

const until = async (page, probe, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(100); } return false; };
const cardOpen = (page) => page.locator(CARD).count().then((n) => n > 0);

/** CDP pointer event of a given kind; `pen` hovers with buttons 0. */
async function cdp(page, type, x, y, { pointerType = "mouse", buttons = 0, button = "none" } = {}) {
  const c = page._cdp ??= await page.context().newCDPSession(page);
  await c.send("Input.dispatchMouseEvent", { type, x, y, button, buttons, pointerType, clickCount: type === "mousePressed" || type === "mouseReleased" ? 1 : 0 });
}
/** Hold a pen (or mouse) at a point for `ms`, sending a move every 100 ms the way a hovering pen's jitter does. */
async function hoverFor(page, x, y, ms, pointerType) {
  for (let t = 0; t < ms; t += 100) { await cdp(page, "mouseMoved", x + (t / 100) % 2, y, { pointerType }); await page.waitForTimeout(100); }
}

try {
  // ── desktop mouse ──
  const d = await session(playwright.devices["Desktop Chrome"]);
  const { page } = d;
  const linkInEditor = async (text) => {
    const box = await page.evaluate((text) => {
      const el = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes(text));
      if (!el) return null;
      const range = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent.indexOf(text);
        if (i >= 0) { range.setStart(n, i); range.setEnd(n, i + text.length); const r = range.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
      }
      return null;
    }, text);
    return box;
  };
  /** Opens the preview from `at`, then turns the wheel there without moving the mouse. True when the page scrolled and the
   *  window closed within CLOSE_MS of the wheel: sooner than Chromium's own pointer move after a scroll could close it by
   *  leaving the link (that takes CLOSE_MS more). Scrolls the page back to the top after. */
  const wheelCloses = async (at) => {
    await page.mouse.move(at.x, at.y);
    if (!(await until(page, () => cardOpen(page), 2000))) return false;
    const before = await page.locator(CARD).boundingBox();
    const t0 = Date.now();
    await page.mouse.wheel(0, 400);
    const closedIn = await until(page, async () => !(await cardOpen(page)), 1500) ? Date.now() - t0 : null;
    const shut = closedIn !== null && closedIn < CLOSE_MS;
    const after = await page.evaluate(() => [...document.querySelectorAll("*")].some((el) => el.scrollTop > 0 && !el.closest(".link-preview")));
    console.log(`      wheel: page scrolled ${after}, window ${closedIn === null ? `stayed at y=${before?.y}` : `closed after ${closedIn} ms`}`);
    await page.mouse.move(5, 5);
    await page.evaluate(() => { for (const el of document.querySelectorAll("*")) if (el.scrollTop > 0) el.scrollTop = 0; });
    await until(page, async () => !(await cardOpen(page)), 1500);
    return after && shut;
  };
  await openNote(d, d.ids.src, "edit");
  await page.mouse.move(5, 5);
  const plainLink = await linkInEditor("目標筆記");
  check("editor: the link is on screen", !!plainLink);
  // Just after the page opened something may still cover it for a moment, and a mouse that never moves again then opens
  // nothing (moving it does). Start once the link has been what is under the mouse for half a second.
  let onTop = 0;
  await until(page, async () => (onTop = await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest(".cm-md-link"), plainLink) ? onTop + 1 : 0) >= 5, 10_000);
  await page.mouse.move(plainLink.x, plainLink.y);
  await page.waitForTimeout(OPEN_MS - 200);
  check("editor, mouse: nothing before the delay", !(await cardOpen(page)));
  const opened = await until(page, () => cardOpen(page), 1500);
  check("editor, mouse: the preview opens after hovering", opened);
  check("editor, mouse: it shows the target note", (await page.locator(CARD).innerText().catch(() => "")).includes("目標筆記的第一段"));
  await page.screenshot({ path: join(out, "editor-mouse.png") });
  const box = await page.locator(CARD).boundingBox().catch(() => null);
  check("editor, mouse: the window stays inside the screen", !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 720, JSON.stringify(box));
  // into the window: stays; scroll inside it
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 4 });
    await page.waitForTimeout(CLOSE_MS * 3);
    check("editor, mouse: moving into the window keeps it", await cardOpen(page));
    await page.mouse.wheel(0, 300);
    await page.waitForTimeout(150);
    check("editor, mouse: it scrolls inside", (await page.locator(CARD).evaluate((el) => el.scrollTop).catch(() => 0)) > 0);
    check("editor, mouse: scrolling inside the window keeps it", await cardOpen(page));
  }
  await page.mouse.move(900, 650, { steps: 3 });
  const closed = await until(page, async () => !(await cardOpen(page)), 1500);
  check("editor, mouse: leaving closes it", closed);

  // heading link: scrolled to the heading
  const headLink = await linkInEditor("目標筆記#深處的標題") ?? await linkInEditor("深處的標題");
  check("editor: the heading link is on screen", !!headLink);
  if (headLink) {
    await page.mouse.move(headLink.x, headLink.y);
    const opened2 = await until(page, () => cardOpen(page), 2000);
    check("editor, mouse: [[筆記#標題]] opens", opened2);
    await page.waitForTimeout(500);
    const scrolled = await page.locator(CARD).evaluate((el) => el.scrollTop > 200).catch(() => false);
    check("editor, mouse: [[筆記#標題]] is scrolled to the heading", scrolled);
    await page.screenshot({ path: join(out, "editor-heading.png") });
    await page.keyboard.press("Escape");
    check("Esc closes it", await until(page, async () => !(await cardOpen(page)), 1500));
  }

  // unresolved link: nothing
  const missing = await linkInEditor("不存在的筆記");
  if (missing) {
    await page.mouse.move(missing.x, missing.y);
    await page.waitForTimeout(OPEN_MS + 500);
    check("editor, mouse: an unresolved link opens nothing", !(await cardOpen(page)));
  }

  // a press on the link closes it and the click behaves as before (plain click places the caret, nothing navigates)
  await page.mouse.move(plainLink.x, plainLink.y);
  await until(page, () => cardOpen(page), 1500);
  await page.mouse.down();
  check("editor, mouse: pressing the link closes the preview", await until(page, async () => !(await cardOpen(page)), 1000));
  await page.mouse.up();
  check("editor, mouse: a plain click still stays in the note", page.url().includes(d.ids.src));

  // nested: middle → inner, then no third level
  const mid = await linkInEditor("中層筆記");
  if (mid) {
    await page.mouse.move(mid.x, mid.y);
    await until(page, () => cardOpen(page), 1500);
    const innerLink = await page.locator(CARD).locator("[data-link-note]").first().boundingBox().catch(() => null);
    check("nested: the window holds a link to the inner note", !!innerLink);
    if (innerLink) {
      await page.mouse.move(innerLink.x + innerLink.width / 2, innerLink.y + innerLink.height / 2, { steps: 4 });
      await page.waitForTimeout(OPEN_MS + 300);
      check("nested: a second window opens (two levels)", (await page.locator(CARD).count()) === 2, `${await page.locator(CARD).count()} windows`);
      await page.screenshot({ path: join(out, "nested.png") });
    }
    await page.mouse.move(900, 650, { steps: 3 });
    await until(page, async () => !(await cardOpen(page)), 2000);
  }

  // the wheel over the note (not the window) scrolls the page: the link moves away, so the window closes (the caret is in
  // the first link since the press above, so this uses another)
  check("editor, mouse: the wheel over the note closes it", await wheelCloses(await linkInEditor("中層筆記")));

  // ── reading view ──
  await page.goto(`${site.base}?view=notes&node=${d.ids.src}`);
  await page.locator(".cm-content").first().waitFor({ timeout: 30_000 });
  await page.keyboard.press("Control+e"); // the app's own edit / preview switch
  const readLink = page.locator(".obsidian-preview .wikilink-token[data-link-note]").first();
  const hasRead = await readLink.waitFor({ timeout: 8000 }).then(() => true).catch(() => false);
  check("reading view: the link is drawn", hasRead);
  if (hasRead) {
    // the drawn note can be redrawn right after it appears (the longer note): wait for a link that stays on screen
    let r = null;
    await until(page, async () => !!(r = await page.locator(".obsidian-preview .wikilink-token[data-link-note]").first().boundingBox().catch(() => null)), 4000);
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    check("reading view, mouse: opens after hovering", await until(page, () => cardOpen(page), 2000));
    check("reading view, mouse: it shows the target note", (await page.locator(CARD).innerText().catch(() => "")).includes("目標筆記的第一段"));
    await page.screenshot({ path: join(out, "reading-mouse.png") });
    await page.mouse.move(900, 650, { steps: 3 });
    check("reading view, mouse: leaving closes it", await until(page, async () => !(await cardOpen(page)), 1500));
    check("reading view, mouse: the wheel over the note closes it", await wheelCloses({ x: r.x + r.width / 2, y: r.y + r.height / 2 }));
    const head = page.locator(".obsidian-preview .wikilink-token[data-link-heading]").first();
    if (await head.count()) {
      const h = await head.boundingBox();
      await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
      await until(page, () => cardOpen(page), 2000);
      await page.waitForTimeout(500);
      check("reading view: [[筆記#標題]] is scrolled to the heading", await page.locator(CARD).evaluate((el) => el.scrollTop > 200).catch(() => false));
      await page.mouse.move(900, 650, { steps: 3 });
      await until(page, async () => !(await cardOpen(page)), 1500);
    }
    // a click in the reading view still navigates
    await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    check("reading view: a click still goes to the note", await until(page, async () => page.url().includes(d.ids.target), 4000), page.url());
  }
  check("desktop: no script errors", d.errors.length === 0, d.errors.join(" | "));
  await d.context.close();

  // ── tablet: pen and finger ──
  const t = await session({ ...TAB_S9 });
  const tp = t.page;
  await openNote(t, t.ids.src, "edit");
  const penLink = await (async () => {
    const link = await tp.evaluate(() => {
      const el = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes("目標筆記"));
      const range = document.createRange(); const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) { const i = n.textContent.indexOf("目標筆記"); if (i >= 0) { range.setStart(n, i); range.setEnd(n, i + 4); const r = range.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; } }
      return null;
    });
    return link;
  })();
  check("tablet: the link is on screen", !!penLink);
  // finger first: long press and tap never open it
  const cdpT = await t.context.newCDPSession(tp);
  const touch = (type, pts) => cdpT.send("Input.dispatchTouchEvent", { type, touchPoints: pts });
  await touch("touchStart", [{ x: penLink.x, y: penLink.y }]);
  await tp.waitForTimeout(OPEN_MS + 700);
  check("tablet, finger: a long press opens no preview", !(await cardOpen(tp)));
  await touch("touchEnd", []);
  await tp.waitForTimeout(300);
  // a fresh, unfocused editor: the tap follows the link exactly as before this feature
  await openNote(t, t.ids.src, "edit");
  const tapAt = await tp.evaluate(() => {
    const el = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes("目標筆記"));
    const range = document.createRange(); const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { const i = n.textContent.indexOf("目標筆記"); if (i >= 0) { range.setStart(n, i); range.setEnd(n, i + 4); const r = range.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; } }
    return null;
  });
  await touch("touchStart", [{ x: tapAt.x, y: tapAt.y }]); await touch("touchEnd", []);
  await tp.waitForTimeout(OPEN_MS + 300);
  check("tablet, finger: a tap opens no preview", !(await cardOpen(tp)));
  check("tablet, finger: a tap on the link behaves as before (follows it, as the touch rule says for an unfocused editor)", await until(tp, async () => tp.url().includes(t.ids.target), 3000), tp.url());
  await openNote(t, t.ids.src, "edit");
  const penLink2 = await tp.evaluate(() => {
    const el = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent.includes("目標筆記"));
    const range = document.createRange(); const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) { const i = n.textContent.indexOf("目標筆記"); if (i >= 0) { range.setStart(n, i); range.setEnd(n, i + 4); const r = range.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; } }
    return null;
  });
  await hoverFor(tp, penLink2.x, penLink2.y, OPEN_MS + 300, "pen");
  check("tablet, pen: hovering opens the preview", await cardOpen(tp));
  check("tablet, pen: it shows the target note", (await tp.locator(CARD).innerText().catch(() => "")).includes("目標筆記的第一段"));
  await tp.screenshot({ path: join(out, "tablet-pen.png") });
  // a pen that stops sending hover events leaves
  check("tablet, pen: no more hover events closes it", await until(tp, async () => !(await cardOpen(tp)), PEN_IDLE_MS + 1200));
  // touching the screen closes it
  await hoverFor(tp, penLink2.x, penLink2.y, OPEN_MS + 300, "pen");
  const reopened = await cardOpen(tp);
  await cdp(tp, "mousePressed", penLink2.x, penLink2.y, { pointerType: "pen", buttons: 1, button: "left" });
  check("tablet, pen: touching the screen closes it", reopened && await until(tp, async () => !(await cardOpen(tp)), 600));
  await cdp(tp, "mouseReleased", penLink2.x, penLink2.y, { pointerType: "pen", buttons: 0, button: "left" });
  // barrel button held: no preview
  await tp.waitForTimeout(400);
  for (let i = 0; i < 8; i++) { await cdp(tp, "mouseMoved", penLink2.x + (i % 2), penLink2.y, { pointerType: "pen", buttons: 2, button: "right" }); await tp.waitForTimeout(100); }
  check("tablet, pen: with the side button held it does not open", !(await cardOpen(tp)));
  check("tablet: no script errors", t.errors.length === 0, t.errors.join(" | "));
  await t.context.close();
} catch (error) {
  check(`run to the end (${String(error.message).split("\n")[0]})`, false);
}
await browser.close();
site.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\nlinkHoverPreview${noTrigger ? " (--no-trigger, expected red)" : ""}: ${results.length - failed}/${results.length} passed; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
