#!/usr/bin/env node
// 打完換行後的第一個字不跑位 (WebKit): on a fresh page, a new note's `# 標題⏎⏎內文` typed at once reads the same in the editor.
// Safari once put the caret in front of the first character after the newlines (`檢內文N巡` for `巡檢內文N`); one fresh page in about
// eight did it, never the second note of a page, so each round opens a new page. Chromium never did; it is run too (--engine chromium).
// `pixel` (Chromium, Pixel 5 emulation) types markdown with a list instead: a selection written after any other typed
// character reordered the ones that followed there (`- item` came out `-em`).
//   node e2e/browser-app/typeAfterNewlines.mjs [webkit|chromium|pixel] [--pages 12] [--dir dist-browser]
// A WebKit that cannot start is reported SKIP and passes (WebKit cannot be downloaded in some sandboxes, docs/architecture/browser-app.md §15).
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { localScreenReady } from "../probe/probeLib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "webkit";
const pixel = engine === "pixel";
const browserType = pixel ? "chromium" : engine;
const PAGES = Number(arg("--pages", pixel ? 3 : 12));
const site = await serve(resolve(here, "../..", arg("--dir", "dist-browser")));
let browser;
try { browser = await playwright[browserType].launch(); } catch (error) {
  console.log(`SKIP  ${engine}: the browser could not be started: ${String(error.message).split("\n")[0]}`);
  site.close();
  process.exit(0);
}
const device = playwright.devices[pixel ? "Pixel 5" : engine === "webkit" ? "Desktop Safari" : "Desktop Chrome"];
const scrambled = [];
try {
  for (let round = 1; round <= PAGES; round++) {
    const context = await browser.newContext({ ...device, locale: "zh-TW" });
    const page = await context.newPage();
    await page.goto(site.base);
    for (let i = 0; i < 200 && !(await localScreenReady(page)); i++) await page.waitForTimeout(500);
    await page.waitForTimeout(2500);
    const editor = page.locator(".cm-content").first();
    if (pixel) {
      // The phone layout has no 「建立」 here: the note comes from the page's own API, with one character to type after.
      const id = await page.evaluate(async () => {
        const note = await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `打字順序 ${Date.now()}`, markdown: "起" }) })).json();
        for (let i = 0; i < 60; i++) {
          const state = await (await fetch("/api/browser-app/state")).json();
          if (!state.unsaved && state.lastSavedAt !== null) break;
          await new Promise((done) => setTimeout(done, 300));
        }
        return note.id;
      });
      await page.goto(`${site.base}?view=notes&node=${id}`);
      await editor.waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
      await page.evaluate(() => { const view = document.querySelector(".cm-content").cmTile.root.view; view.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }); });
      await page.waitForTimeout(400);
      await page.keyboard.type("\n\n");
    } else {
      await page.getByRole("button", { name: "建立", exact: true }).first().click();
      await page.getByRole("dialog").getByRole("button", { name: "建立", exact: true }).click();
      for (let i = 0; i < 100 && (await editor.innerText().catch(() => "x")).trim() !== ""; i++) await page.waitForTimeout(100);
      await editor.click();
    }
    const stamp = Date.now();
    // The pixel text is fixed: which character follows which mark is what made the old write reorder it.
    await page.keyboard.type(pixel ? "# 標題\n\n內文 **bold** `c` [[x]] tail\n- item\nnext\n\n\nlast" : `# 巡檢標題${stamp}\n\n巡檢內文${stamp}`);
    await page.waitForTimeout(700);
    // The note's own text, not what is drawn: the preview hides markdown marks.
    const text = await page.evaluate(() => document.querySelector(".cm-content").cmTile.root.view.state.doc.toString());
    const ok = pixel ? text.includes("tail\n- item\n- next\n\n\nlast") : text.includes(`巡檢標題${stamp}`) && text.includes(`巡檢內文${stamp}`);
    console.log(`${ok ? "PASS" : "FAIL"}  page ${round}/${PAGES}  ${ok ? "" : JSON.stringify(text)}`);
    if (!ok) scrambled.push(text);
    await context.close();
  }
} finally {
  await browser.close();
  site.close();
}
console.log(scrambled.length ? `FAIL  ${scrambled.length}/${PAGES} pages typed out of order` : `PASS  ${PAGES}/${PAGES} pages typed in order`);
process.exit(scrambled.length ? 1 : 0);
