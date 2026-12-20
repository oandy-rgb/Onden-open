#!/usr/bin/env node
// 點最後一塊下面的空白: when the last block of a note is not plain text (a picture, a table, a task, a list, an embed), a finger tap
// under it opens a new empty paragraph at the end, and what is typed next lands there: the block above keeps its shape.
//   node e2e/browser-app/tapBelowLastBlock.mjs [--profile pixel5|tablet]
// Rule: lib/editorAfterBlock (openParagraphAtEnd), called from lib/editorTouch. Emulated touch, not a device.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { TAB_S9 } from "./lib/devices.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const only = process.argv.includes("--profile") ? process.argv[process.argv.indexOf("--profile") + 1] : null;
const PROFILES = [
  { name: "pixel5", device: playwright.devices["Pixel 5"] },
  { name: "tablet-1204x714", device: TAB_S9 },
].filter((p) => !only || p.name.includes(only));
const LAST_BLOCKS = {
  picture: "![圖](https://example.invalid/a.png)",
  table: "| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |",
  task: "- [ ] 作業三",
  list: "- 第一項\n- 第二項",
  embed: "![[不存在的筆記]]",
};
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const site = await serve(resolve(here, "../..", "dist-browser"));
const browser = await playwright.chromium.launch();
try {
  for (const profile of PROFILES) {
    const context = await browser.newContext({ ...profile.device, locale: "zh-TW" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
    await page.goto(site.base);
    await page.getByText("歡迎來到 Onden 試用版").first().waitFor({ state: "attached", timeout: 90_000 });
    const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
      const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
      return { status: r.status, json: await r.json().catch(() => null) };
    }, [path, method, body]);
    const lines = () => page.evaluate(() => [...document.querySelectorAll(".md-editor-cm .cm-line")].map((l) => l.textContent ?? ""));
    for (const [name, block] of Object.entries(LAST_BLOCKS)) for (const taps of [1, 2]) {
      const note = await api("/api/nodes", "POST", { title: `最後一塊 ${name} ${taps} ${Date.now()}`, markdown: `前面一段\n\n${block}` });
      for (let i = 0; i < 60; i++) { const st = await api("/api/browser-app/state"); if (!st.json.unsaved && st.json.lastSavedAt !== null) break; await page.waitForTimeout(400); }
      await page.goto(`${site.base}?view=notes&node=${note.json.id}`);
      // The note can be visible read-only until the workspace grants editing. A tap then cannot insert text.
      await page.locator(".md-editor-cm .cm-content[contenteditable='true']").first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(800);
      const before = await lines();
      for (let i = 0; i < taps; i++) {
        const point = await page.evaluate(() => {
          const content = document.querySelector(".md-editor-cm .cm-content");
          const bottom = content.lastElementChild.getBoundingClientRect().bottom;
          return { x: Math.round(content.getBoundingClientRect().left + 40), y: Math.round(Math.min(bottom + 24, (window.visualViewport?.height ?? window.innerHeight) - 12)) };
        });
        await page.touchscreen.tap(point.x, point.y);
        await page.waitForTimeout(500);
      }
      await page.keyboard.type("接著打");
      await page.waitForTimeout(300);
      const after = await lines();
      const label = `${profile.name} / ${name} last, tapped ${taps}×`;
      check(`${label}: the typed text is the last line`, after.at(-1) === "接著打", JSON.stringify(after.slice(-3)));
      check(`${label}: one blank line stands between it and the block`, after.at(-2) === "", JSON.stringify(after.slice(-3)));
      check(`${label}: the block above is unchanged`, JSON.stringify(after.slice(0, before.length)) === JSON.stringify(before), `${before.length} lines before, ${after.length} after`);
    }
    check(`${profile.name}: no script errors`, errors.length === 0, errors.join(" | "));
    await context.close();
  }
} finally {
  await browser.close();
  site.close();
}
console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
