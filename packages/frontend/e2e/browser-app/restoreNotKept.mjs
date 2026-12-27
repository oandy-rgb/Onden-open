// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/restoreNotKept.mjs [chromium|mobile-chrome] [--dir dist-browser] [--shots <folder>]
// A restore the browser cannot store (issue #2028), through the real screens and the real worker: with the site's quota taken away the screen never says the
// restore is done and says it is not saved yet; a reload then has the notes as they were; with room again, restoring the same file once more is done and a
// reload keeps it. The words and rules: backend browser/restoreKept.ts (unit: browserRestoreKept.test.ts); this is what covers the worker's call into it.
// mobile-chrome is Chromium with a 390×844 phone window and touch: an emulation, not a phone.
// Exit code 1 when a check fails; 2 when the browser cannot start.
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { serve } from "./serve.mjs";
import { READY_TEXT, waitSaved } from "../layout-audit/env.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const flag = (name) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : null; };
const shotsDir = flag("--shots");
if (shotsDir) mkdirSync(shotsDir, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

let browser;
try { browser = await playwright.chromium.launch(); } catch (error) { console.log(`SKIPPED: ${String(error).slice(0, 160)}`); process.exit(2); }
const site = await serve(resolve(here, "../..", flag("--dir") ?? "dist-browser"));
const windowOptions = engine === "mobile-chrome"
  ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
  : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };

/** A new browser context: its own empty copy, as another computer would be. */
async function freshProfile() {
  const context = await browser.newContext({ ...windowOptions, locale: "zh-TW", timezoneId: "UTC", reducedMotion: "reduce", acceptDownloads: true });
  const page = await context.newPage();
  await page.goto(site.base);
  await page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 });
  return page;
}
const call = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status} ${await r.text()}`);
  return r.json();
}, { method, path, body });
const openSettingsData = async (page) => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("onden:open-settings", { detail: "data" })));
  await page.getByText("完整備份", { exact: true }).first().waitFor({ timeout: 30_000 });
};
const shot = async (page, name) => { if (shotsDir) await page.screenshot({ path: join(shotsDir, `${engine}-${name}.png`) }); };
/** A row that opens in two steps shows its control after its title is pressed. */
const openRow = async (page, title, control) => {
  if (!await control.isVisible()) await page.getByText(title, { exact: true }).first().click();
  await control.waitFor();
};

/** One small write to this site's private files (where the worker keeps the copy): "ok", or the error's name. */
const probeWrite = (page) => page.evaluate(async () => {
  try {
    const file = await (await navigator.storage.getDirectory()).getFileHandle("e2e-probe", { create: true });
    const w = await file.createWritable();
    await w.write(new Uint8Array(1024 * 1024));
    await w.close();
    return "ok";
  } catch (error) { return error?.name ?? "failed"; }
});
/** The browser stops storing anything for this site, as when it is full (review of PR #1988 round 3, point 1: storage really failing, not a mocked answer).
 *  The page still hears there is room, as a browser that has room by its estimate and then refuses the write does: otherwise the screen's own room check
 *  would stop first. The quota is Chromium's (`Storage.overrideQuotaForOrigin`, the page's session, as e2e/fullstack/faults/storageQuota.spec.ts); it is in force
 *  only after the browser asks for it again, so it waits until a write here is refused. Returns how to give the storage back (again until a write goes through). */
async function storageFails(context, page) {
  const origin = new URL(page.url()).origin;
  const cdp = await context.newCDPSession(page);
  await page.evaluate(() => { navigator.storage.estimate = async () => ({ quota: 10 ** 12, usage: 0 }); });
  await cdp.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: 1024 });
  const until = async (want) => { for (let i = 0; i < 90; i++) { if ((await probeWrite(page) === "ok") === want) return true; await page.waitForTimeout(1000); } return false; };
  check(await until(false), "the browser really refuses to store anything now");
  return async () => {
    await cdp.send("Storage.overrideQuotaForOrigin", { origin });
    check(await until(true), "the browser stores again");
    await page.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry("e2e-probe").catch(() => {}); });
  };
}
const MARK = "這一句要跟著備份回來";
const ID = "00000000-0000-4000-8000-000000002028";
const noteStatus = (page) => page.evaluate(async (id) => (await fetch(`/api/nodes/${id}`)).status, ID);
const reload = async (page) => { await page.reload(); await page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 120_000 }); };
/** Settings › 從備份還原 with this file, up to the confirmed 「還原」. */
async function restore(page, zip, beforeRestore = async () => {}) {
  await openSettingsData(page);
  const choose = page.getByRole("group", { name: "從備份還原" }).getByRole("button", { name: "選擇檔案…" });
  await openRow(page, "從備份還原", choose);
  await page.getByLabel("完整備份檔").setInputFiles(zip);
  const panel = page.getByLabel("備份還原預覽");
  await panel.getByText(/^新增筆記：\d+$/).waitFor({ timeout: 60_000 });
  const after = await beforeRestore();
  await panel.getByRole("button", { name: "還原", exact: true }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "還原", exact: true }).click();
  return after;
}

try {
  const writer = await freshProfile();
  await call(writer, "POST", "/api/nodes", { id: ID, title: "備份來回", markdown: MARK });
  await waitSaved(writer);
  await openSettingsData(writer);
  const link = writer.getByRole("group", { name: "完整備份" }).getByRole("link", { name: "下載" });
  await openRow(writer, "完整備份", link);
  const download = writer.waitForEvent("download", { timeout: 120_000 });
  await link.click();
  const zip = join(tmpdir(), `restore-not-kept-${process.pid}-${engine}.zip`);
  await (await download).saveAs(zip);

  const reader = await freshProfile();
  await waitSaved(reader);
  const giveBack = await restore(reader, zip, () => storageFails(reader.context(), reader));
  const done = reader.getByRole("status", { name: "還原結果" });
  const notSaved = reader.getByText(/這次還原還沒存下/).first();
  await done.or(notSaved).first().waitFor({ timeout: 120_000 });
  await shot(reader, "not-kept");
  check(await notSaved.isVisible() && !await done.isVisible(), "a restore the browser could not store is not said to be done, and is said to be not saved yet");
  await reload(reader);
  check(await noteStatus(reader) === 404, "after a reload with no room, the notes are as before the restore");

  await giveBack();
  await restore(reader, zip);
  await done.waitFor({ timeout: 120_000 }).then(() => check(true, "with room again, restoring the same file is done"), () => check(false, "with room again, restoring the same file is done"));
  await reload(reader);
  check(await noteStatus(reader) === 200, "and a reload keeps what was restored");
} finally {
  await browser.close();
  await site.close();
}
process.exit(failures.length ? 1 : 0);
