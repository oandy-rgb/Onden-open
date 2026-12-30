#!/usr/bin/env node
// A first open whose downloads are cut half way, as a phone does when it changes network (docs/architecture/browser-app.md
// §1.1): a file cut once is asked for again and the notes open; a file that never comes is said to be a download that did
// not finish, not a failed upgrade, and 「重新整理」 opens the notes once the file can be had.
//   node e2e/browser-app/startDownloadDropped.mjs [chromium|mobile-chrome] [--dir dist-browser]
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const dirAt = process.argv.indexOf("--dir");
const root = resolve(here, "../..", dirAt > 0 ? process.argv[dirAt + 1] : "dist-browser");
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";

/** How many more times each file is cut half way. */
const cuts = new Map();
const site = await serve(root, {
  handle: async (_request, response, path) => {
    const left = cuts.get(path) ?? 0;
    if (left <= 0) return false;
    cuts.set(path, left - 1);
    const body = await readFile(join(root, path));
    response.writeHead(200, { "content-type": path.endsWith(".wasm") ? "application/wasm" : path.endsWith(".js") ? "text/javascript" : "application/octet-stream", "content-length": body.length });
    response.write(body.subarray(0, body.length >> 1), () => response.destroy());
    return true;
  },
});
let browser;
try { browser = await playwright.chromium.launch(); } catch (error) {
  console.log(`SKIP  ${engine}: the browser could not be started: ${String(error.message).split("\n")[0]}`);
  site.close();
  process.exit(2);
}
const device = engine === "mobile-chrome" ? playwright.devices["Pixel 7"] : playwright.devices["Desktop Chrome"];
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
/** The notes are open, or the page says why not: whichever comes first. */
const outcome = async (page) => {
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((r) => setTimeout(r, 300))) {
    // While the page reloads there is nothing to ask. The state request waits in the page until the worker answers it, so it gets a second.
    const now = await page.evaluate(async () => document.querySelector(".browser-app-status h1")?.textContent
      ?? await Promise.race([fetch("/api/browser-app/state").then((r) => r.ok && "open", () => ""), new Promise((r) => setTimeout(r, 1_000, ""))])).catch(() => "");
    if (now) return now;
  }
  return "nothing within 90 s";
};

for (const file of ["/worker.js", "/snapshot.bin", "/pglite.wasm", "/pglite.data", "/vector.bin"]) {
  cuts.clear();
  cuts.set(file, 1);
  const context = await browser.newContext({ ...device, locale: "zh-TW" });
  const page = await context.newPage();
  await page.goto(site.base);
  const got = await outcome(page);
  check(`${file} cut once: the notes open`, got === "open" && cuts.get(file) === 0, `${got}; cuts left ${cuts.get(file)}`);
  await context.close();
}

{
  cuts.clear();
  cuts.set("/amcheck.bin", Infinity);
  const context = await browser.newContext({ ...device, locale: "zh-TW" });
  const page = await context.newPage();
  await page.goto(site.base);
  const got = await outcome(page);
  check("/amcheck.bin never comes: the notes open, only the damage check needs it", got === "open", got);
  await context.close();
}

for (const file of ["/worker.js", "/pglite.wasm"]) {
  cuts.clear();
  cuts.set(file, Infinity);
  const context = await browser.newContext({ ...device, locale: "zh-TW" });
  const page = await context.newPage();
  await page.goto(site.base);
  const got = await outcome(page);
  check(`${file} never comes: the page says the download did not finish`, got === "程式沒有下載完", got);
  if (process.env.SHOT_DIR) await page.screenshot({ path: join(process.env.SHOT_DIR, `not-downloaded-${engine}.png`) });
  cuts.clear();
  await page.getByRole("button", { name: "重新整理" }).click().catch(() => {});
  await page.waitForLoadState("load").catch(() => {});
  const after = await outcome(page);
  check(`${file} is back: 「重新整理」 opens the notes`, after === "open", after);
  await context.close();
}
await browser.close();
site.close();
process.exit(failed ? 1 : 0);
