// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/deviceCopy.mjs [chromium|mobile-chrome] [--dir dist-browser]
// 設定 › 資料與備份, this device's copy, in the browser version, across two fresh browser contexts. The notes there are held by the
// backend inside the page; this copy is only the page's cache of them, so putting a file of it back brought nothing and said nothing.
// Checked: device A downloads the file under a name that says what it is; a second fresh copy is not offered the restore at all.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { READY_TEXT, waitSaved } from "../layout-audit/env.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

let browser;
try { browser = await playwright.chromium.launch(); } catch (error) { console.log(`SKIPPED: ${String(error).slice(0, 160)}`); process.exit(2); }
const dirArg = process.argv.indexOf("--dir");
const site = await serve(resolve(here, "../..", dirArg > 0 ? process.argv[dirArg + 1] : "dist-browser"));
const windowOptions = engine === "mobile-chrome"
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
  : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };

/** A fresh copy of the browser version, opened on 設定 › 資料與備份. */
const freshDevice = async (write) => {
  const context = await browser.newContext({ ...windowOptions, locale: "zh-TW", timezoneId: "UTC", reducedMotion: "reduce" });
  await context.addInitScript(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { if (this.download) window.__downloadName = this.download; return click.call(this); };
  });
  const page = await context.newPage();
  await page.goto(site.base);
  await page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 });
  if (write) await write(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("onden:open-settings", { detail: "data" })));
  await page.getByText("完整備份", { exact: true }).first().waitFor({ timeout: 30_000 });
  return page;
};
/** The row of this name, opened when its button is one step under it. */
const row = async (page, name) => {
  const step = page.getByRole("button", { name, exact: true, expanded: false });
  if (await step.count()) await step.first().click();
  return page.getByRole("group", { name, exact: true });
};

try {
  const pageA = await freshDevice(async (page) => {
    await page.evaluate(async () => {
      const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "只在這台打的字", markdown: "內文" }) });
      if (r.status >= 300) throw new Error(await r.text());
    });
    await waitSaved(page);
  });
  const download = pageA.waitForEvent("download", { timeout: 60_000 });
  await (await row(pageA, "下載這台裝置的副本")).getByRole("button", { name: "下載" }).click();
  await download;
  const name = await pageA.evaluate(() => window.__downloadName);
  check(/^Onden 這台裝置的副本 \d{4}-\d{2}-\d{2}\.sqlite3$/.test(name ?? ""), "the file is named for what it is, not as a backup", String(name));

  const pageB = await freshDevice();
  check(await pageB.getByText("還原這台裝置的副本", { exact: true }).count() === 0, "a restore that cannot bring notes back is not offered");
  check(await pageB.getByText("從備份還原", { exact: true }).count() > 0, "the restore from a full backup is still there");
} catch (error) {
  console.log(`FAIL unexpected error: ${error?.stack ?? error}`);
  failures.push("unexpected error");
}
await browser.close();
site.close();
if (failures.length) { console.log(`\n${failures.length} check(s) failed in ${engine}`); process.exit(1); }
console.log(`\nall checks passed in ${engine}`);
