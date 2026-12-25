#!/usr/bin/env node
// 點 [[筆記/段落]]: the page lands on that paragraph, and what is typed afterwards goes where the caret was put, not
// back to the paragraph (browser app, real editor, real layout):
//   node e2e/browser-app/partLinkJump.mjs [chromium|mobile-chrome]
// mobile-chrome is a 390px touch window, chromium a 1440px one. NOT a phone: no on-screen keyboard.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const phone = engine === "mobile-chrome";
const options = phone
  ? { ...playwright.devices["Pixel 5"], viewport: { width: 390, height: 844 } }
  : { ...playwright.devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } };
const dirAt = process.argv.indexOf("--dir");
const site = await serve(resolve(here, "../..", dirAt > 0 ? process.argv[dirAt + 1] : "dist-browser"));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const filler = (from, count) => Array.from({ length: count }, (_, i) => `撐高頁面的第 ${from + i} 段。`);
const TARGET = ["第一行", ...filler(1, 30), "目標段的開頭在這裡。", ...filler(31, 40)].join("\n\n");

const browser = await playwright.chromium.launch();
const errors = [];
try {
  const context = await browser.newContext({ ...options, locale: "zh-TW" });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const make = (title, markdown) => page.evaluate(async (body) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()).id, { title, markdown });
  await make("目標筆記", TARGET);
  const source = await make("來源筆記", "[[目標筆記/目標段的開頭]]");
  await page.waitForFunction(async () => { const s = await (await fetch("/api/browser-app/state")).json(); return !s.unsaved && s.lastSavedAt !== null; });
  await page.goto(`${site.base}?view=notes&node=${source}`);
  await page.locator(".md-editor-cm .cm-content", { hasText: "目標筆記 ›" }).waitFor();

  const lens = async (name) => {
    if (phone) await page.getByRole("button", { name: /更多/ }).first().click();
    await page.getByRole(phone ? "menuitem" : "radio", { name }).click();
  };
  await lens("預覽");
  await page.getByRole("button", { name: /目標筆記 › 目標段/ }).click();
  await page.getByText("撐高頁面的第 1 段。").waitFor();
  await lens("編輯");

  const target = page.locator(".md-editor-cm .cm-line", { hasText: "目標段的開頭" });
  await target.waitFor();
  // The jump settles over a few frames; give it until the line is well inside the window.
  const onScreen = () => target.evaluate((line) => { const { top } = line.getBoundingClientRect(); return top > innerHeight * 0.2 && top < innerHeight * 0.8; });
  await page.waitForFunction(() => {
    const line = [...document.querySelectorAll(".md-editor-cm .cm-line")].find((l) => l.textContent.startsWith("目標段的開頭"));
    const top = line?.getBoundingClientRect().top ?? -1;
    return top > innerHeight * 0.2 && top < innerHeight * 0.8;
  }, null, { timeout: 5_000 }).catch(() => {});
  check("the page lands on the paragraph", await onScreen(), `top ${await target.evaluate((line) => Math.round(line.getBoundingClientRect().top))}`);

  // As a person would: once the page has stopped moving.
  await page.waitForTimeout(800);
  // Back to the top by hand: only the lines on screen are drawn, so the first line has to be scrolled to.
  await page.mouse.move(phone ? 195 : 700, 400);
  await page.mouse.wheel(0, -100_000);
  const first = page.locator(".md-editor-cm .cm-line", { hasText: /^第一行$/ });
  await first.click();
  await page.keyboard.press("Home");
  await page.keyboard.type("qwer", { delay: 120 });
  const text = await page.locator(".md-editor-cm .cm-content").evaluate((el) => (el.cmTile?.view ?? el.cmTile?.root?.view ?? el.cmView?.view).state.doc.toString());
  check("qwer is all on the first line", text === `qwer${TARGET}`, JSON.stringify(text.slice(0, 20)));
  check("no script errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  site.close();
}
console.log(`${engine}: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
