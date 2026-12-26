#!/usr/bin/env node
// A long note scrolled by a finger on a phone window: the page never grows for one painted frame and shrinks back in the next.
// Run with animations on and with 「減少動態」 on: a leftover transition on the editor's off-screen spacer once made it paint one
// frame at its old size on every stroke, and the text jumped by 480 px and more. A height that changes and STAYS is the editor
// replacing an estimate by a measured line; that is not looked at here.
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/noteScrollSteady.mjs [--dir dist-browser]
// Chromium emulation with touch events, not a phone.
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";

const NOTE = "00000000-0000-4000-8000-000000000f01";
const FENCE = "```";
const BODY = Array.from({ length: 40 }, (_, i) => [
  `### 第 ${i + 1} 節`, "", "中文與 English 混著寫，字數多一點所以會折行，高度只能先估。".repeat(1 + (i % 7)), "",
  ...(i % 3 === 0 ? [FENCE + "text", `┌${"─".repeat(60)}┐`, "│ 會折行的框線圖 │", `└${"─".repeat(60)}┘`, FENCE, ""] : []),
].join("\n")).join("\n");
/** Smaller changes back and forth are not looked at (the fault this guards against was 480 px and up). */
const JUMP_PX = 60;

const failures = [];
const check = (name, ok, detail) => { if (!ok) failures.push(name); console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${detail})`); };

const site = await startSite();
const browser = await launch();
try {
  for (const motion of ["no-preference", "reduce"]) {
    const { page, context } = await openApp(browser, site, { id: "scroll", mobile: true, device: "Pixel 5", motion });
    await page.evaluate(async ([id, markdown]) => {
      const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, title: "捲動", markdown }) });
      if (!r.ok) throw new Error(`seed ${r.status}`);
    }, [NOTE, BODY]);
    await waitSaved(page);
    await page.goto(`${site.base}?view=notes&node=${NOTE}&lens=editor`);
    await page.locator(".md-editor-cm .cm-line").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
    // One sample per painted frame: a message posted from requestAnimationFrame arrives after that frame's layout and paint.
    await page.evaluate(() => {
      window.__frames = [];
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { window.__frames.push({ height: document.documentElement.scrollHeight, y: scrollY }); };
      const tick = () => { channel.port2.postMessage(0); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    const cdp = await context.newCDPSession(page);
    const height = page.viewportSize().height;
    const stroke = async (from, to) => {
      const touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: 180, y }] });
      await touch("touchStart", from);
      for (let i = 1; i <= 15; i++) { await touch("touchMove", from + (to - from) * i / 15); await page.waitForTimeout(12); }
      await touch("touchEnd");
      await page.waitForTimeout(300);
    };
    for (const [way, from, to] of [["down", height * 0.8, height * 0.2], ["up", height * 0.2, height * 0.8]]) {
      await page.evaluate(() => { window.__frames.length = 0; });
      for (let i = 0; i < 12; i++) await stroke(from, to);
      const frames = await page.evaluate(() => window.__frames.slice());
      const travelled = Math.abs(frames.at(-1).y - frames[0].y);
      const bounces = frames.slice(1, -1).map((f, i) => Math.min(Math.abs(f.height - frames[i].height), Math.abs(f.height - frames[i + 2].height)) * (Math.sign(f.height - frames[i].height) === Math.sign(f.height - frames[i + 2].height) ? 1 : 0)).filter((px) => px > JUMP_PX);
      check(`${motion}, ${way}: the note scrolled`, travelled > 2000, `${Math.round(travelled)} px in ${frames.length} frames`);
      check(`${motion}, ${way}: the page does not grow and shrink back within a frame`, bounces.length === 0, `${bounces.length} times ${bounces.slice(0, 6).join(" ")}`);
    }
    await context.close();
  }
} finally {
  await browser.close();
  await site.close?.();
}
if (failures.length) { console.error(`${failures.length} failed`); process.exit(1); }
