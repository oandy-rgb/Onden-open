#!/usr/bin/env node
// The browser app's background damage check (backend src/browser/integrityCheck.ts, integrityWatch.ts) in a real engine:
//   1. With about 400 notes, a sound copy is checked once the page is quiet and called sound; prints how long the whole check
//      took, the longest time it held the database (a request waits at most that long), and how long requests sent during
//      it actually waited.
//   2. A saved copy with bytes of one catalog index overwritten (planted in OPFS while no page is open) is found damaged after the
//      next start: the page says so in plain words, and the stored copy is not written again after a further edit.
//   node e2e/browser-app/integrityCheck.mjs [chromium|mobile-chrome] [--dir dist-browser] [--shots <dir>]
// Takes about three minutes: the first check waits a minute after the start (integrityWatch FIRST_LOOK_AFTER_MS).
// The planted damage relies on the OPFS layout of snapshotStore.ts (two pointer files and two whole-tar image slots, with change records
// beside the image): the image is damaged in a file the app never writes, so no change record puts it right.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const flag = (name) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined; };
const root = resolve(here, "../..", flag("--dir") ?? "dist-browser");
const shots = flag("--shots");
const NOTES = 400;

const site = await serve(root);
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ locale: "zh-TW", ...(engine === "mobile-chrome" ? playwright.devices["Pixel 5"] : { viewport: { width: 1280, height: 800 } }) });
let failed = false;
const fail = (message) => { failed = true; console.error(`FAIL ${message}`); };
const call = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
  return r.status === 204 ? null : r.json();
}, { method, path, body });
const until = async (probe, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };

function watchConsole(page) {
  const lines = [];
  page.on("console", (m) => { if (m.text().includes("damage check")) lines.push(m.text()); });
  return lines;
}
async function openApp() {
  const page = await context.newPage();
  const lines = watchConsole(page);
  await page.goto(site.base);
  await page.waitForFunction(() => document.querySelector("main.browser-app-status") === null && document.body.innerText.length > 50, null, { timeout: 120_000 });
  await until(async () => (await call(page, "GET", "/api/browser-app/state").catch(() => null)) !== null, 60_000);
  return { page, lines };
}
/** Takes a picture with the avatar menu open where there is one (a computer window): that menu shows the app's save line. */
async function shootSaveLine(page, name) {
  const chip = page.locator(".user-chip").first();
  const opened = await chip.isVisible().catch(() => false);
  if (opened) { await chip.click(); await page.waitForTimeout(600); }
  await page.screenshot({ path: join(shots, name) });
  if (opened) await page.keyboard.press("Escape");
}
const saved = async (page) => until(async () => { const s = await call(page, "GET", "/api/browser-app/state"); return !s.unsaved && s.lastSavedAt !== null; }, 60_000);

// 1. A sound copy with ~400 notes.
{
  const { page, lines } = await openApp();
  const body = (n) => `第 ${n} 則筆記。\n\n${"這是一段試用的內容，含 [[第 1 則]] 的連結與 #標籤。\n\n".repeat(20)}`;
  for (let n = 1; n <= NOTES; n++) await call(page, "POST", "/api/nodes", { title: `試用筆記 ${n}`, markdown: body(n) });
  if (!(await saved(page))) fail("the notes were not saved");
  // The same request while nothing else runs, for comparison with the ones sent during the check.
  const idle = await page.evaluate(async () => {
    const out = [];
    for (let i = 0; i < 20; i++) { const t = performance.now(); await fetch("/api/browser-app/state"); out.push(performance.now() - t); }
    return out;
  });
  console.log(`[${engine}] the same request with no check running: first ${idle[0].toFixed(0)} ms, longest of the rest ${Math.max(...idle.slice(1)).toFixed(0)} ms`);
  // Quiet from here: the check starts once nothing was asked for 5 s, at the earliest a minute after the start.
  if (!(await until(async () => lines.some((l) => l.includes("starting")), 150_000))) fail(`no check started (worker said: ${lines.join(" | ") || "nothing"})`);
  // While it runs, ask something every 20 ms and time each answer.
  const waits = await page.evaluate(async () => {
    const out = [];
    const end = performance.now() + 3000;
    while (performance.now() < end) {
      const t = performance.now();
      await fetch("/api/browser-app/state");
      out.push(performance.now() - t);
      await new Promise((r) => setTimeout(r, 20));
    }
    return out;
  });
  if (!(await until(async () => lines.some((l) => /sound:|damage found|could not finish/.test(l)), 60_000))) fail("the check did not end");
  const verdict = lines.find((l) => /sound:|damage found|could not finish/.test(l)) ?? "";
  console.log(`[${engine}] ${NOTES} notes: ${verdict.replace(/^.*damage check: /, "")}`);
  const sorted = [...waits].sort((a, b) => a - b);
  console.log(`[${engine}] requests during the check: ${waits.length}, median ${sorted[Math.floor(sorted.length / 2)].toFixed(0)} ms, longest ${sorted.at(-1).toFixed(0)} ms`);
  console.log(`[${engine}]   the five longest (request number: ms): ${waits.map((ms, i) => [i + 1, ms]).sort((x, y) => y[1] - x[1]).slice(0, 5).map(([i, ms]) => `${i}: ${ms.toFixed(0)}`).join(", ")}`);
  if (!verdict.includes("sound:")) fail(`a sound copy was not called sound: ${verdict}`);
  if (shots) await shootSaveLine(page, `integrity-${engine}-before.png`);
  await page.close();
}

// 2. Plant damage in the stored copy while no page is open, then start again.
{
  const blank = await context.newPage();
  await blank.goto(new URL("favicon.svg", site.base).href).catch(() => blank.goto(new URL("index.html", site.base).href));
  const planted = await blank.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("onden-browser-app");
    const pointers = [];
    for (const name of ["pointer-a", "pointer-b"]) {
      const text = await (await (await dir.getFileHandle(name, { create: true })).getFile()).text();
      if (text) pointers.push(JSON.parse(JSON.parse(text).body));
    }
    const pointer = pointers.sort((a, b) => b.count - a.count)[0];
    if (!pointer) return null;
    const tar = new Uint8Array(await (await (await dir.getFileHandle(pointer.slot)).getFile()).arrayBuffer());
    // Page 1 of pg_description's index (file 2675, a btree of Postgres's own catalog that the app never reads or writes). Not an
    // index of the notes: the copy carries its write-ahead log, and opening it replays full-page images over every page changed since
    // the last checkpoint, which repairs exactly the pages the app has been writing; and damaging those would also stop the start.
    const text = (from, length) => new TextDecoder().decode(tar.subarray(from, from + length)).replace(/\0.*$/s, "");
    let damaged = 0;
    for (let at = 0; at + 512 <= tar.length;) {
      const name = text(at, 100);
      if (!name) break;
      const size = parseInt(text(at + 124, 12).trim() || "0", 8);
      if (/base\/\d+\/2675$/.test(name) && size >= 2 * 8192) {
        const page = at + 512 + 8192;
        const view = new DataView(tar.buffer, page, 8192);
        const upper = view.getUint16(14, true);
        const special = view.getUint16(16, true);
        if (special === 8192 - 16 && special - upper > 32) {
          const from = page + upper + Math.floor((special - upper - 16) / 2);
          for (let i = 0; i < 16; i++) tar[from + i] ^= 0xff;
          damaged++;
        }
      }
      at += 512 + Math.ceil(size / 512) * 512;
    }
    if (damaged === 0) return null;
    const handle = await (await dir.getFileHandle(pointer.slot)).createWritable();
    await handle.write(tar);
    await handle.close();
    // As if a day had passed: forget when the last check was (integrityWatch.ts keeps it in this IndexedDB database).
    await new Promise((done) => { const r = indexedDB.deleteDatabase("onden-browser-integrity"); r.onsuccess = r.onerror = r.onblocked = () => done(); });
    return { damaged };
  });
  await blank.close();
  if (!planted) fail("no index file to damage was found in the stored copy");
  else console.log(`[${engine}] planted damage in one index of the stored copy`);

  const { page, lines } = await openApp();
  const told = await page.getByText("這台裝置上的資料可能有損壞").first().waitFor({ timeout: 180_000 }).then(() => true, () => false);
  if (!told) fail(`the page did not say the notes may be damaged (worker said: ${lines.join(" | ")})`);
  else {
    console.log(`[${engine}] the page says: ${(await page.locator(".trial-dialog").first().innerText()).replace(/\s+/g, " ")}`);
    if (shots) await page.screenshot({ path: join(shots, `integrity-${engine}.png`) });
  }
  // From the moment the damage is found, a further edit and a "page hidden" save must not write the stored copy again. (Saves between
  // the start and the check are expected: they are why the page says the stored copy is damaged too.)
  // Every file of the store (pointers, image slots, change records) with its size and time of writing.
  const storedFiles = () => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("onden-browser-app");
    const out = [];
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== "file") continue;
      const file = await handle.getFile();
      out.push(`${name} ${file.size} ${file.lastModified}`);
    }
    return out.sort().join("\n");
  });
  const whenFound = await storedFiles();
  await call(page, "POST", "/api/nodes", { title: "損壞之後的修改", markdown: "x" }).catch(() => {});
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await new Promise((r) => setTimeout(r, 3000));
  const after = await storedFiles();
  if (after !== whenFound) fail("the stored copy was written again after the damage was found");
  else console.log(`[${engine}] the stored copy was not written again after the damage was found`);
  const state = await call(page, "GET", "/api/browser-app/state");
  console.log(`[${engine}] save state says: damage=${state.damage}, failed=${state.failed}, unsaved=${state.unsaved}`);
  // Nothing can be kept from now on: the state must not say "saved", and a restore is refused before it runs in memory only.
  if (!state.failed || !state.unsaved) fail("after the damage was found the save state still says the notes are kept");
  const restore = await page.evaluate(async () => {
    const r = await fetch("/api/backup/restore/any/apply", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    return { status: r.status, error: (await r.json().catch(() => ({}))).error };
  });
  // "Start over" (browser_copy_damaged) only once the kept copy was found damaged too; otherwise the advice is to reload.
  const refusal = state.damage === "saved-copy-damaged" ? "browser_copy_damaged" : "browser_copy_damaged_reload";
  if (restore.status !== 409 || restore.error !== refusal) fail(`a restore after the damage was not refused: ${JSON.stringify(restore)}`);
  else console.log(`[${engine}] a restore after the damage is refused (${restore.status})`);
  if (shots) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    await shootSaveLine(page, `integrity-${engine}-status.png`);
  }
  await page.close();
}

await browser.close();
site.close();
console.log(failed ? "integrity check e2e: FAILED" : "integrity check e2e: passed");
process.exit(failed ? 1 : 0);
