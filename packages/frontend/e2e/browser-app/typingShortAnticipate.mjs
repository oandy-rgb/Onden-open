#!/usr/bin/env node
// 讓開動畫「和鍵盤一起起跑」：看過這個寬度的鍵盤之後，再點進文字，頂端列與分頁列在點下去的那一刻就開始離場，
// 不等鍵盤的 resize 量到。沒有看過、或鍵盤沒來（接了實體鍵盤），行為回到「量到才動」。
//   node e2e/browser-app/typingShortAnticipate.mjs [--only <名稱片段>]      (DIST=<資料夾> 量別的建置)
// 每一個畫面格量：短版面屬性有沒有設上、視窗高度（鍵盤的 resize 到了沒有）、被點的那一行的 top、兩條列的 opacity。
//   1. 第一次（沒有紀錄）：點下去、鍵盤還沒來，屬性不設；鍵盤到了才設（和以前一樣）
//   2. 收起後再點（有紀錄）：點下去後幾格內屬性就設上、視窗高度還沒變；兩條列已經在離場的中間值；
//      之後鍵盤分兩段升起（第一段可見高度還 >= 520），兩條列不回來；被點的那一行從點之前到最後每一格位置相同
//   2b. 鍵盤分段升起、段間隔很長（第一段在點下去後 600 ms、第二段再 600 ms 後；段間隔超過 GUESS_MS 的 700 ms 就會出入一次，這是已知限制）：兩條列不會中途回來
//   3. 再點但鍵盤沒來（實體鍵盤）：屬性先設上，約 0.7 秒後撤回、兩條列回來、那一行位置不變；下一次再點不再預判，鍵盤真的升起後又恢復
//   4. 鍵盤比紀錄高（可見高度 >= 520）：約 0.7 秒後兩條列回來
//   5. 「減少動態」開著、看過鍵盤、這次沒有鍵盤（實體鍵盤）：完全不預判（屬性不設、那一行不動；預判錯在減少動態下會讓游標行跳 48 px，#3059）
// 模擬，不是平板：鍵盤用縮視窗＋假的 visualViewport。真的鍵盤升起的時間、和這個動畫疊在一起順不順，只能在實機看。
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { TAB_S9 } from "./lib/devices.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
const only = arg("only");

// finalKb：鍵盤升起後的高度；firstStep：分段升起時的第一段（可見高度仍 >= 520）。
const SCENARIOS = [
  { name: "tablet-landscape", device: TAB_S9, finalKb: 350, firstStep: 160 },
  { name: "phone-portrait Pixel 5", device: playwright.devices["Pixel 5"], finalKb: 330, firstStep: 160 },
];

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const site = await serve(resolve(here, "../..", process.env.DIST ?? "dist-browser"));
const browser = await playwright.chromium.launch();
try {
  for (const sc of SCENARIOS.filter((s) => !only || s.name.includes(only))) {
    console.log(`\n== ${sc.name}`);
    const context = await browser.newContext({ ...sc.device, locale: "zh-TW" });
    await context.addInitScript(() => {
      const vv = Object.assign(new EventTarget(), { width: window.innerWidth, height: window.innerHeight, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1 });
      Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
      window.addEventListener("resize", () => { vv.height = window.innerHeight; vv.dispatchEvent(new Event("resize")); });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    try {
      await page.goto(site.base);
      await page.getByText("歡迎來到 Onden 試用版").first().waitFor({ state: "attached", timeout: 90_000 });
      const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
        const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
        return { status: r.status, json: await r.json().catch(() => null) };
      }, [path, method, body]);
      const note = await api("/api/nodes", "POST", { title: `預判 ${Date.now()}`, markdown: Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 行文字內容`).join("\n\n") });
      for (let i = 0; i < 60; i++) { const st = await api("/api/browser-app/state"); if (!st.json.unsaved && st.json.lastSavedAt !== null) break; await page.waitForTimeout(400); }
      await page.goto(`${site.base}?view=notes&node=${note.json.id}`);
      await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(800);

      const FULL = sc.device.viewport.height;
      const W = sc.device.viewport.width;
      await page.evaluate(() => {
        const frames = (window.__frames = []);
        const bars = () => [".app-topbar", ".center-lens-bar"].map((s) => document.querySelector(s));
        const tick = (t) => {
          const info = bars().map((b) => { if (!b) return null; const cs = getComputedStyle(b); return { display: cs.display, opacity: Number(cs.opacity), visibility: cs.visibility }; });
          frames.push({ t: Math.round(t), attr: document.documentElement.hasAttribute("data-typing-short"), h: window.innerHeight, track: window.__track ? Math.round(window.__track.getBoundingClientRect().top * 10) / 10 : null, topbar: info[0], strip: info[1] });
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const clear = () => page.evaluate(() => { window.__frames.length = 0; });
      const frames = () => page.evaluate(() => window.__frames.slice());
      const resize = (px) => page.setViewportSize({ width: W, height: FULL - px });
      const barMid = (f) => [f.topbar, f.strip].some((b) => b && b.display !== "none" && b.opacity > 0.02 && b.opacity < 0.98);
      const barsBack = (f) => [f.topbar, f.strip].filter((b) => b && b.display !== "none").every((b) => b.opacity === 1 && b.visibility === "visible");
      // Tap the same line (scrolled to a middle of the note) and remember it as the tracked line.
      const tapLine = async () => {
        const idx = await page.evaluate(([full, kb]) => [...document.querySelectorAll(".md-editor-cm .cm-line")].findIndex((l) => { const b = l.getBoundingClientRect(); return b.height > 0 && b.top > 100 && b.bottom < full - kb - 130; }), [FULL, sc.finalKb]);
        if (idx < 0) throw new Error("no line to tap");
        await page.evaluate((i) => { window.__track = document.querySelectorAll(".md-editor-cm .cm-line")[i]; }, idx);
        const box = await page.locator(".md-editor-cm .cm-line").nth(idx).boundingBox();
        await page.touchscreen.tap(box.x + 20, box.y + box.height / 2);
      };
      const leave = async () => { await page.evaluate(() => (document.activeElement instanceof HTMLElement) && document.activeElement.blur()); await resize(0); await page.waitForTimeout(900); };
      const attrNow = () => page.evaluate(() => document.documentElement.hasAttribute("data-typing-short"));

      await page.evaluate(() => { const m = document.querySelector(".obsidian-main"); if (m && m.scrollHeight > m.clientHeight) m.scrollTop = 400; else window.scrollTo(0, 400); });
      await page.waitForTimeout(300);

      // 1. First time at this width: nothing is known, the old rule (measured size) is what runs.
      await clear();
      await tapLine();
      await page.waitForTimeout(300);
      check("1. first time: the tap alone does not step the bars aside (no keyboard seen yet)", !(await attrNow()));
      await resize(sc.finalKb);
      await page.waitForTimeout(900);
      check("1. first time: once the keyboard is measured they do", await attrNow());
      await leave();
      check("1. leaving: the bars are back", !(await attrNow()));

      // 2. A keyboard has been seen: the bars start to leave at the tap, before any resize.
      await clear();
      await tapLine();
      await page.waitForTimeout(150);
      const early = await frames();
      const tapSwitch = early.findIndex((f) => f.attr);
      check("2. the short layout is on within 6 frames of the tap", tapSwitch >= 0 && tapSwitch <= 6, `frame ${tapSwitch}`);
      check("2. ... and the keyboard has not resized the window yet", early.every((f) => f.h === FULL));
      await page.waitForTimeout(100);
      const mid = (await frames()).slice(Math.max(tapSwitch, 0));
      // A phone in portrait draws neither bar on a note page (the top bar is hidden there, the tab strip is not there): nothing to animate.
      const drawn = [early[0].topbar, early[0].strip].some((b) => b && b.display !== "none");
      if (drawn) check("2. the bars are already part-way out (in-between opacity) while the window is still full height", mid.some(barMid));
      else console.log("INFO  no bar is drawn on this layout (phone, note page): only the layout switch is checked");
      await resize(sc.firstStep);
      await page.waitForTimeout(300);
      await resize(sc.finalKb);
      await page.waitForTimeout(1500);
      const all = await frames();
      const on = all.slice(tapSwitch);
      check("2. through the keyboard's two steps the bars never come back", on.every((f) => f.attr), `${on.filter((f) => !f.attr).length} frame(s) off`);
      const tracks = all.map((f) => f.track).filter((v) => v !== null);
      check("2. the tapped line stays where it was on the screen the whole time", Math.max(...tracks) - Math.min(...tracks) <= 1.5, `${Math.min(...tracks)}..${Math.max(...tracks)}`);
      const last = all.at(-1);
      check("2. in the end both bars are gone", [last.topbar, last.strip].filter((b) => b && b.display !== "none").every((b) => b.opacity === 0 && b.visibility === "hidden"));
      await leave();

      // 2b. A keyboard that rises in steps with long pauses (first step 600 ms after the tap, the second 600 ms later; a pause longer than GUESS_MS, 700 ms, still gives the bars back once): the bars stay away.
      await clear();
      await tapLine();
      await page.waitForTimeout(600);
      await resize(sc.firstStep);
      await page.waitForTimeout(600);
      await resize(sc.finalKb);
      await page.waitForTimeout(1500);
      const slow = await frames();
      const slowOn = slow.slice(slow.findIndex((f) => f.attr));
      check("2b. slow steps (600 ms after the tap, the next 600 ms later): the bars never come back in between", slowOn.length > 0 && slowOn.every((f) => f.attr), `${slowOn.filter((f) => !f.attr).length} frame(s) off`);
      const slowMin = Math.min(...slow.filter((f) => f.strip || f.topbar).map((f) => Math.min(...[f.topbar, f.strip].filter((b) => b && b.display !== "none").map((b) => b.opacity), 1)));
      if (drawn) check("2b. ... and they do not slide back in part-way (opacity never rises again once it fell)", slow.map((f) => [f.topbar, f.strip].filter((b) => b && b.display !== "none").map((b) => b.opacity)).filter((o) => o.length).every((o, i, a) => i === 0 || Math.max(...o) <= Math.max(...a[i - 1]) + 0.001), `lowest ${slowMin}`);
      await leave();

      // 3. A keyboard that does not come (a hardware keyboard): the guess is withdrawn.
      await clear();
      await tapLine();
      await page.waitForTimeout(400);
      check("3. no keyboard yet: the guess still stands at 0.4 s", await attrNow());
      await page.waitForTimeout(900);
      const nokb = await frames();
      const lastN = nokb.at(-1);
      check("3. no keyboard came: after about 0.7 s the bars are back", !lastN.attr && barsBack(lastN), JSON.stringify([lastN.topbar, lastN.strip]));
      const offAt = nokb.findIndex((f, i) => i > 0 && nokb[i - 1].attr && !f.attr);
      check("3. ... the guess lasted 0.6–0.9 s", offAt > 0 && nokb[offAt].t - nokb[0].t >= 600 && nokb[offAt].t - nokb[0].t <= 900, `${offAt > 0 ? nokb[offAt].t - nokb[0].t : "never"} ms`);
      const tracksN = nokb.map((f) => f.track).filter((v) => v !== null);
      check("3. the tapped line did not move, going out or coming back", Math.max(...tracksN) - Math.min(...tracksN) <= 1.5, `${Math.min(...tracksN)}..${Math.max(...tracksN)}`);
      await leave();
      await clear();
      await tapLine();
      await page.waitForTimeout(300);
      check("3. the next tap does not guess again (a hardware keyboard is not flashed at twice)", !(await attrNow()));
      await resize(sc.finalKb);
      await page.waitForTimeout(900);
      check("3. a keyboard that does come is measured as before", await attrNow());
      await leave();

      // 4. A keyboard seen up now tells the size again; a taller one than that hands the bars back after the wait.
      await clear();
      await tapLine();
      await page.waitForTimeout(150);
      check("4. recorded again: the tap steps the bars aside", await attrNow());
      await resize(sc.firstStep); // taller than guessed: it stays at 160
      await page.waitForTimeout(1300);
      const tall = (await frames()).at(-1);
      check("4. the keyboard stayed tall: the bars are back once the wait is over", !tall.attr && barsBack(tall), JSON.stringify([tall.topbar, tall.strip]));
      await leave();

      // 5. "Reduce motion" on, a keyboard seen before, a hardware keyboard now (no keyboard comes): no guess at all. A guess here would switch
      //    the layout a keyboard's time early with nothing to animate, and (#3059) the caret's line jumps 48 px up and back for it.
      await clear();
      await tapLine();
      await resize(sc.finalKb);
      await page.waitForTimeout(900);
      await leave();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForTimeout(400);
      await clear();
      await tapLine();
      await page.waitForTimeout(1300);
      const calm = await frames();
      check("5. reduce motion, no keyboard comes: the layout never switches (no guess)", calm.every((f) => !f.attr), `${calm.filter((f) => f.attr).length} frame(s) on`);
      const tracksC = calm.map((f) => f.track).filter((v) => v !== null);
      check("5. ... and the tapped line does not move (no jump up and back)", Math.max(...tracksC) - Math.min(...tracksC) <= 1.5, `${Math.min(...tracksC)}..${Math.max(...tracksC)}`);
      await resize(sc.finalKb);
      await page.waitForTimeout(900);
      check("5. a keyboard that does come is measured as before", await attrNow());
      await leave();
      await page.emulateMedia({ reducedMotion: "no-preference" });
      check("no script errors", errors.length === 0, errors.join(" | "));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  site.close();
}
console.log(`\ntyping-short anticipation: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
