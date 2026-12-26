#!/usr/bin/env node
// 「列印／另存 PDF」 in a real engine (browser app): choosing it calls print() on a frame that holds the note, and when
// print() cannot run the person is told. jsdom cannot show this: a browser's document.open() removes the listeners on
// the frame's window.
//   node e2e/browser-app/printNote.mjs [chromium|mobile-chrome] [--dir dist-browser] [--shots <dir>]
// "mobile-chrome" is Chromium emulating a Pixel 5, not a phone. No print dialog is opened: print() is replaced.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const flag = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const phone = engine === "mobile-chrome";
const shots = flag("--shots", null);
if (shots) mkdirSync(shots, { recursive: true });
const site = await serve(resolve(here, "../..", flag("--dir", "dist-browser")));
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...(phone ? playwright.devices["Pixel 5"] : { viewport: { width: 1360, height: 900 } }), locale: "zh-TW", timezoneId: "Asia/Taipei" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const NOTE = "00000000-0000-4000-8000-0000000c0b01";

async function print() {
  await page.getByRole("button", { name: "更多動作" }).filter({ visible: true }).first().click();
  const item = page.getByRole("menuitem", { name: "列印／另存 PDF", exact: true });
  if (!(await item.isVisible())) await page.getByRole("menuitem", { name: /^匯出/ }).click();
  await item.click();
}

try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  await page.evaluate(async (NOTE) => {
    // An uploaded picture: in the browser app only the page (not the print frame by itself) can fetch it.
    const canvas = new OffscreenCanvas(120, 80);
    const pen = canvas.getContext("2d");
    pen.fillStyle = "#c33"; pen.fillRect(0, 0, 120, 80);
    const form = new FormData();
    form.append("file", new File([await canvas.convertToBlob({ type: "image/png" })], "red.png", { type: "image/png" }));
    const up = await (await fetch("/api/media", { method: "POST", body: form })).json();
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: NOTE, title: "列印測試", markdown: `要印出來的一行\n\n![紅色](${up.url})` }) });
    if (r.status >= 300) throw new Error(`POST /api/nodes → ${r.status} ${await r.text()}`);
  }, NOTE);
  await page.goto(`${site.base}?view=notes&node=${NOTE}`);
  await page.getByText("要印出來的一行").first().waitFor({ timeout: 30_000 });
  // The print frame's print(): record what it would have printed. Replaced as soon as the frame appears, before it loads.
  await page.evaluate(() => {
    window.__printed = [];
    new MutationObserver(() => {
      const frame = document.getElementById("note-export-print");
      if (frame?.contentWindow) frame.contentWindow.print = () => {
        if (window.__refuse) throw new Error("refused");
        window.__printed.push(frame.contentDocument.body.textContent);
        window.__pictures = [...frame.contentDocument.images].map((img) => img.complete ? img.naturalWidth : 0);
      };
    }).observe(document.body, { childList: true });
  });
  await print();
  await page.waitForFunction(() => window.__printed.length === 1, null, { timeout: 20_000 }).catch(() => {});
  const printed = await page.evaluate(() => window.__printed);
  check("print() is called once, on the note", printed.length === 1 && printed[0].includes("要印出來的一行"), `${printed.length} calls`);
  const pictures = await page.evaluate(() => window.__pictures ?? []);
  check("the uploaded picture is there when print() is called", pictures.length === 1 && pictures[0] > 0, `widths ${JSON.stringify(pictures)}`);
  await page.evaluate(() => { window.__refuse = true; });
  await print();
  const told = await page.getByText("沒辦法打開列印視窗").first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  check("a print() that fails is said", told);
  // Seen, not only present: the notice is the topmost thing at its own place (not under the menu or the phone sheet).
  const seen = told && await page.getByText("沒辦法打開列印視窗").first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.closest(".toast").contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });
  check("and nothing covers it", seen === true);
  if (shots) { await page.waitForTimeout(800); await page.screenshot({ path: join(shots, `${engine}-print-refused.png`) }); }
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  console.log("FAIL  script error:", String(error).split("\n")[0]);
  results.push(false);
  if (shots) await page.screenshot({ path: join(shots, `${engine}-failed.png`) }).catch(() => {});
}
await browser.close(); site.close();
process.exit(results.every(Boolean) ? 0 : 1);
