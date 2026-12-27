#!/usr/bin/env node
// 平板橫向、螢幕鍵盤升起時，編輯功能列要看得到、點得到（#3051）:
//   node e2e/browser-app/keyboardBarTabletLandscape.mjs [--shots <資料夾>] [--only <名稱片段>] [--insets 上,右,下,左]
// --insets: 把系統內縮（--onden-safe-top/right/bottom/left，安全區內距那批改動才有）設成這些 px，鍵盤升起後也不歸零（Chromium 回報過的行為），
// 確認功能列仍在看得到、點得到的範圍。沒有那批改動的建置不讀這些變數，結果和不加時一樣。
// 擁有者的 Tab S9（橫向約 1204x714 CSS px，安裝到主畫面）鍵盤上方的功能列整條不見。功能列只在「手機版面（<= 900 px）或主要指標是手指」
// 時渲染（MarkdownEditor 的 barUp）；橫向平板只剩主要指標這一條。這支腳本把兩種不同的系統回報各模擬一次，並用桌面、手機、
// 沒有鍵盤的情況對照，確認功能列不會跑到不該出現的地方:
//   - 主要指標回報 fine、螢幕仍有觸控（滑鼠／觸控板／觸控筆接上之後的平板）
//   - 鍵盤縮小整個版面（interactive-widget=resizes-content）／只縮小 visualViewport（桌面版網站、iOS）
// 模擬，不是平板: 指標與 display-mode 用 matchMedia 覆寫（CDP 的 setEmulatedMedia 不支援 pointer），visualViewport 是假的；
// 沒有真的 Samsung 鍵盤、沒有瀏覽器自己的平移。CSS 裡的 `@media (pointer: coarse)` 在模擬裡不會跟著變。
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { TAB_S9 } from "./lib/devices.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const shotsDir = arg("shots");
const only = arg("only");
const insets = arg("insets")?.split(",").map(Number);
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const TABLET_PORTRAIT = { ...TAB_S9, viewport: { width: 800, height: 1204 }, screen: { width: 800, height: 1204 } };
const DESKTOP = { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, hasTouch: false, isMobile: false };
const DESKTOP_TOUCH = { ...DESKTOP, hasTouch: true };
const KEYBOARD_PX = 350;
// pointer: 主要指標（"coarse" 手指／"fine" 滑鼠）; anyCoarse: 有沒有任何一個指標是手指（螢幕有沒有觸控）; resizes: 鍵盤縮小整個視窗（否則只縮 visualViewport）。
// bar: 鍵盤升起後功能列該不該出現；keyboard: 鍵盤有沒有真的升起（桌面的觸控筆電沒有螢幕鍵盤）。
const SCENARIOS = [
  { name: "tablet-landscape coarse, window shrinks (control)", device: TAB_S9, pointer: "coarse", anyCoarse: true, resizes: true, keyboard: true, bar: true },
  { name: "tablet-landscape primary pointer fine, window shrinks", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: true, keyboard: true, bar: true, endGap: true },
  { name: "tablet-landscape primary pointer fine, only visual viewport shrinks", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: false, keyboard: true, bar: true, endGap: true },
  { name: "tablet-landscape coarse, only visual viewport shrinks (control)", device: TAB_S9, pointer: "coarse", anyCoarse: true, resizes: false, keyboard: true, bar: true },
  { name: "tablet-portrait coarse (control)", device: TABLET_PORTRAIT, pointer: "coarse", anyCoarse: true, resizes: true, keyboard: true, bar: true },
  { name: "phone-portrait Pixel 5 (control)", device: playwright.devices["Pixel 5"], pointer: "coarse", anyCoarse: true, resizes: true, keyboard: true, bar: true },
  { name: "desktop mouse (control: no bar)", device: DESKTOP, pointer: "fine", anyCoarse: false, resizes: true, keyboard: false, bar: false },
  { name: "desktop touch-screen laptop with mouse, no on-screen keyboard (control: no bar)", device: DESKTOP_TOUCH, pointer: "fine", anyCoarse: true, resizes: true, keyboard: false, bar: false },
  // press: "mouse" 用滑鼠點進編輯器；這時縮小的是捏合放大／開發者工具，不是鍵盤：不出功能列，恢復後也不離開編輯器。
  { name: "desktop touch-screen laptop clicked with the mouse, a zoom shrinks the visual viewport (no bar, stays in the editor)", device: DESKTOP_TOUCH, pointer: "fine", anyCoarse: true, resizes: false, keyboard: true, bar: false, press: "mouse" },
  // 以下是「縮小的不是鍵盤」的對照（#3057 審查）：視窗縮高度、捏合放大都不能讓功能列冒出來，恢復後焦點仍在編輯器。
  // delayMs: 點進編輯器後隔多久才縮；kb: 縮多少 px；zoom: 改成捏合放大幾倍（只縮 visualViewport，scale 同步）；press: "pen" 用觸控筆點。
  { name: "desktop touch-screen laptop tapped by a finger, the window is dragged shorter 4 s later (no bar, stays in the editor)", device: DESKTOP_TOUCH, pointer: "fine", anyCoarse: true, resizes: true, keyboard: true, bar: false, delayMs: 4000, kb: 360 },
  { name: "desktop touch-screen laptop clicked with the mouse, the window gets 200 px shorter and back (no bar, stays in the editor)", device: DESKTOP_TOUCH, pointer: "fine", anyCoarse: true, resizes: true, keyboard: true, bar: false, press: "mouse", kb: 200 },
  { name: "desktop mouse, no touch screen, the window gets 200 px shorter and back (no bar, stays in the editor)", device: DESKTOP, pointer: "fine", anyCoarse: false, resizes: true, keyboard: true, bar: false, press: "mouse", kb: 200 },
  { name: "desktop without a touch screen, pen press, the window is shrunk (no bar, stays in the editor)", device: DESKTOP, pointer: "fine", anyCoarse: false, resizes: true, keyboard: true, bar: false, press: "pen", kb: 200 },
  { name: "tablet-landscape primary pointer fine, pinch zoom x2 right after a tap (no bar, no short layout, stays in the editor)", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: false, keyboard: true, bar: false, zoom: 2 },
  // 已知的取捨：鍵盤隔了一陣子（超過時間窗）才升起，例如從輸入法自己的按鈕叫出，功能列不會出現，再點一下編輯器也不會（升起是相對按下那一刻的高度）。
  // 時間窗（RISE_WINDOW_MS，暫定 3 秒，沒有實機依據）：窗內升起的鍵盤（慢的鍵盤）算，窗外的不算。窗內縮窗／分割畫面分不出來，照實當成鍵盤（已知取捨）。
  { name: "tablet-landscape primary pointer fine, keyboard shown 2.5 s after the tap (a slow keyboard, inside the window: the bar comes)", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: true, keyboard: true, bar: true, delayMs: 2500 },
  { name: "tablet-landscape primary pointer fine, keyboard shown 4 s after the tap (known limit: outside the window, no bar, the editor is not left)", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: true, keyboard: true, bar: false, delayMs: 4000 },
  { name: "desktop touch-screen laptop tapped by a finger, the window is dragged shorter 0.3 s later (known limit: taken for a keyboard)", device: DESKTOP_TOUCH, pointer: "fine", anyCoarse: true, resizes: true, keyboard: true, bar: true, delayMs: 300 },
  // 先縮窗、再用手指／筆點進編輯器（#3057 第二輪審查）：縮窗在按下之前，所以不是「按下之後升起」；不出功能列，窗還原後焦點仍在。
  // preShrink: 點之前先把視窗縮 px。
  { name: "desktop touch-screen laptop, the window is already 200 px shorter, then a finger taps in (no bar, stays in the editor when it grows back)", device: DESKTOP_TOUCH, pointer: "fine", anyCoarse: true, resizes: true, keyboard: false, bar: false, preShrink: 200 },
  { name: "desktop touch-screen laptop, the window is already 200 px shorter, then a pen taps in (no bar, stays in the editor when it grows back)", device: DESKTOP_TOUCH, pointer: "fine", anyCoarse: true, resizes: true, keyboard: false, bar: false, preShrink: 200, press: "pen" },
  { name: "tablet-landscape primary pointer fine, only the visual viewport is already 200 px shorter, then a finger taps in (no bar, stays in the editor)", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: false, keyboard: false, bar: false, preShrink: 200 },
  // 鍵盤被認定升起之後，用滑鼠／觸控板在編輯器點一下（移游標）：功能列與焦點都不能掉（#3051 假設的族群：接滑鼠的平板）。
  { name: "tablet-landscape primary pointer fine, keyboard up, then a mouse click in the text (bar and focus stay)", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: true, keyboard: true, bar: true, mouseAfter: true },
  { name: "tablet-landscape primary pointer fine, only visual viewport shrinks, keyboard up, then a mouse click in the text (bar and focus stay)", device: TAB_S9, pointer: "fine", anyCoarse: true, resizes: false, keyboard: true, bar: true, mouseAfter: true },
];

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const site = await serve(resolve(here, "../..", process.env.DIST ?? "dist-browser"));
const browser = await playwright.chromium.launch();
try {
  for (const sc of SCENARIOS.filter((s) => !only || s.name.includes(only))) {
    console.log(`\n== ${sc.name}`);
    const context = await browser.newContext({ ...sc.device, locale: "zh-TW" });
    await context.addInitScript(([pointer, anyCoarse, resizes]) => {
      const answers = { "(pointer: coarse)": pointer === "coarse", "(pointer: fine)": pointer === "fine", "(any-pointer: coarse)": anyCoarse, "(display-mode: standalone)": true };
      // Playwright's setViewportSize shrinks `screen` with the window; a device's screen does not shrink for its keyboard. Kept as at the
      // load, or the app takes the shrunk window for one lying under the status bar (appShell/statusBarBoot.js) and adds 24 px.
      for (const side of ["width", "height"]) { const value = window.screen[side]; Object.defineProperty(window.screen, side, { get: () => value, configurable: true }); }
      const real = window.matchMedia.bind(window);
      window.matchMedia = (q) => {
        const list = real(q);
        if (!(q in answers)) return list;
        return new Proxy(list, { get: (t, k) => (k === "matches" ? answers[q] : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
      };
      const vv = Object.assign(new EventTarget(), { width: window.innerWidth, height: window.innerHeight, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 });
      Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
      window.__setKeyboard = (px) => { vv.height = window.innerHeight - px; vv.dispatchEvent(new Event("resize")); };
      window.__zoom = (scale) => { vv.scale = scale; vv.height = window.innerHeight / scale; vv.dispatchEvent(new Event("resize")); };
      if (resizes) window.addEventListener("resize", () => { vv.height = window.innerHeight; vv.dispatchEvent(new Event("resize")); });
    }, [sc.pointer, sc.anyCoarse, sc.resizes]);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    try {
      await page.goto(site.base);
      await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
      const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
        const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
        return { status: r.status, json: await r.json().catch(() => null) };
      }, [path, method, body]);
      const note = await api("/api/nodes", "POST", { title: `功能列 ${Date.now()}`, markdown: Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行文字內容`).join("\n\n") });
      for (let i = 0; i < 60; i++) { const st = await api("/api/browser-app/state"); if (!st.json.unsaved && st.json.lastSavedAt !== null) break; await page.waitForTimeout(400); }
      await page.goto(`${site.base}?view=notes&node=${note.json.id}`);
      await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(800);
      if (insets) await page.evaluate((i) => ["top", "right", "bottom", "left"].forEach((side, n) => document.documentElement.style.setProperty(`--onden-safe-${side}`, `${i[n] ?? 0}px`)), insets);

      const FULL = sc.device.viewport.height;
      const KB = sc.kb ?? KEYBOARD_PX;
      const keyboardTo = async (px) => {
        if (sc.zoom) await page.evaluate((z) => window.__zoom(z), px ? sc.zoom : 1);
        else if (sc.resizes) await page.setViewportSize({ width: sc.device.viewport.width, height: FULL - px });
        else await page.evaluate((p) => window.__setKeyboard(p), px);
        await page.waitForTimeout(900);
      };
      const state = () => page.evaluate(() => {
        const vv = window.visualViewport;
        const visibleBottom = Math.round(vv.offsetTop + vv.height);
        const bar = document.querySelector("[data-keyboard-bar]");
        const r = bar?.getBoundingClientRect();
        const shown = (e) => e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().height > 0;
        const rows = [".app-topbar", ".center-lens-bar", ".phone-view-tabs", ".overview-mobile-tabs"].map((s) => document.querySelector(s)).filter(shown);
        const chromeBottom = Math.max(0, ...rows.map((e) => Math.round(e.getBoundingClientRect().bottom)));
        let reachable = null;
        const first = bar?.querySelector("button");
        if (first) { const b = first.getBoundingClientRect(); const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); reachable = !!hit && bar.contains(hit) && b.bottom <= visibleBottom + 1 && b.top >= 0; }
        return {
          bar: !!bar, barTop: r ? Math.round(r.top) : null, barBottom: r ? Math.round(r.bottom) : null, barHeight: r ? Math.round(r.height) : null,
          visibleBottom, reachable, short: document.documentElement.hasAttribute("data-typing-short"), chromeBottom,
          text: r ? Math.round(r.top) - chromeBottom : null, innerHeight: innerHeight,
        };
      });
      const shot = async (label) => { if (shotsDir) await page.screenshot({ path: join(shotsDir, `${sc.name.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "")}-${label}.png`) }); };

      // Tap a line high up so it stays clear of everything while the keyboard rises.
      await page.evaluate(() => { const m = document.querySelector(".obsidian-main"); if (m && m.scrollHeight > m.clientHeight) m.scrollTop = 400; else window.scrollTo(0, 400); });
      await page.waitForTimeout(300);
      const before = await state();
      check("editor not focused, keyboard closed: no bar", !before.bar, JSON.stringify(before));
      await shot("1-before");
      if (sc.preShrink) {
        await keyboardTo(sc.preShrink);
        const pre = await state();
        check(`the view is ${sc.preShrink} px shorter and nobody pressed: no bar`, !pre.bar && !pre.short, JSON.stringify(pre));
      }
      const idx = await page.evaluate(([full, kb]) => [...document.querySelectorAll(".md-editor-cm .cm-line")].findIndex((l) => { const b = l.getBoundingClientRect(); return b.height > 0 && b.top > 120 && b.bottom < full - kb - 130; }), [FULL, KB]);
      if (idx < 0) throw new Error("no line to tap");
      const box = await page.locator(".md-editor-cm .cm-line").nth(idx).boundingBox();
      const tap = async () => {
        const x = box.x + 20, y = box.y + box.height / 2;
        if (sc.press === "pen") {
          const cdp = await context.newCDPSession(page);
          await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1, pointerType: "pen" });
          await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1, pointerType: "pen" });
        } else if (sc.device.hasTouch && sc.press !== "mouse") await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
      };
      await tap();
      await page.waitForTimeout(sc.delayMs ?? 500);
      if (sc.keyboard) await keyboardTo(KB);
      else await page.waitForTimeout(600);
      const up = await state();
      await shot("2-keyboard-up");
      if (sc.bar) {
        check(`keyboard up (${up.visibleBottom} px visible): the formatting bar is there`, up.bar && up.barHeight > 0, JSON.stringify(up));
        check("the bar lies inside what can be seen (above the keyboard)", up.bar && up.barBottom <= up.visibleBottom + 1 && up.barTop >= 0, JSON.stringify(up));
        check("its first button can be pressed (nothing over it)", up.reachable === true, JSON.stringify(up));
        if (up.visibleBottom < 520) check("little height left: the top bar and tab strip stepped aside", up.short && up.chromeBottom <= before.chromeBottom, JSON.stringify({ short: up.short, chromeBottom: up.chromeBottom, was: before.chromeBottom }));
        console.log("INFO  text height above the bar:", up.text, "px (top rows end at", up.chromeBottom, ", bar top", up.barTop, ")");
      } else {
        check("no bar where no on-screen keyboard is", !up.bar && !up.short, JSON.stringify(up));
      }
      if (sc.mouseAfter) {
        const pos = await page.evaluate(({ lo, hi }) => {
          const l = [...document.querySelectorAll(".md-editor-cm .cm-line")].find((e) => { const b = e.getBoundingClientRect(); return b.height > 0 && b.top > lo && b.bottom < hi; });
          const b = l?.getBoundingClientRect();
          return b ? { x: b.left + 20, y: b.top + b.height / 2 } : null;
        }, { lo: up.chromeBottom + 10, hi: up.barTop - 10 });
        check("a line is in reach for the mouse click", !!pos, JSON.stringify(up));
        if (pos) await page.mouse.click(pos.x, pos.y);
        await page.waitForTimeout(1200);
        const clicked = await state();
        check("a mouse click in the text after the keyboard was seen: the bar is still there", clicked.bar && clicked.reachable === true && (up.visibleBottom >= 520 || clicked.short), JSON.stringify(clicked));
        check("... and the editor still has focus", await page.evaluate(() => !!document.activeElement?.closest(".md-editor-cm")));
      }
      if (sc.endGap && up.bar) {
        // Scrolled to the very end: the last line sits just above the bar (the room under the last line is the bar's own height and a little more),
        // not a screenful above it. That room is set only once the bar is up (the hook's `barUp` dependency) (#3057, mutation M6).
        await page.evaluate(() => { const m = document.querySelector(".obsidian-main"); if (m && m.scrollHeight > m.clientHeight) m.scrollTop = m.scrollHeight; window.scrollTo(0, document.documentElement.scrollHeight); });
        await page.waitForTimeout(700);
        const end = await page.evaluate(() => {
          const bar = document.querySelector("[data-keyboard-bar]");
          const lines = [...document.querySelectorAll(".md-editor-cm .cm-line")];
          const last = lines[lines.length - 1];
          return { barTop: bar ? Math.round(bar.getBoundingClientRect().top) : null, lastBottom: last ? Math.round(last.getBoundingClientRect().bottom) : null, lastText: last?.textContent ?? null };
        });
        const gap = end.barTop - end.lastBottom;
        console.log("INFO  gap between the last line and the bar at the end of the note:", gap, "px");
        check("scrolled to the end: the last line is in sight just above the bar (gap 0..200 px)", end.lastText?.includes("第 60 行") && gap >= 0 && gap <= 200, JSON.stringify(end));
      }
      if (sc.preShrink) {
        await keyboardTo(0);
        await page.waitForTimeout(800);
        const grown = await state();
        check("the view grew back: no bar, and the editor still has focus", !grown.bar && !grown.short && await page.evaluate(() => !!document.activeElement?.closest(".md-editor-cm")), JSON.stringify(grown));
      }
      // The keyboard goes away under a focused editor (Android Back): the editor is left, as on a phone, and the bar and the rows go back.
      if (sc.keyboard) { await keyboardTo(0); await page.waitForTimeout(1000); } else { await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur()); await page.waitForTimeout(400); }
      const after = await state();
      check("keyboard closed: no bar, the rows are back", !after.bar && !after.short && after.chromeBottom === before.chromeBottom, JSON.stringify(after));
      if (sc.keyboard && !sc.bar) check("the view grew back: the editor still has focus", await page.evaluate(() => !!document.activeElement?.closest(".md-editor-cm")));
      await shot("3-after");
      check("no script errors", errors.length === 0, errors.join(" | "));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  site.close();
}
console.log(`\nkeyboard bar on a tablet in landscape: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
