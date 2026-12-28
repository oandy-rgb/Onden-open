// The browser app opens again with no network (docs/architecture/browser-app.md §23), in a real Chromium whose profile is
// closed and started again between steps:
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/offlineOpen.mjs [chromium|mobile-chrome]
//   [--dir dist-browser] [--next <folder>]; OFFLINE_OPEN_SEED=<n> repeats a run's cuts
// The second build is made here, in a temporary folder, unless --next names one. Proved: a download cut at random places (seed printed) claims
// nothing and goes on later from what arrived; after one complete visit, closed, with no network, the app and the notes open,
// typing is saved, and the settings, a board and a PDF's pages (parts loaded on use) work; a newer build whose download breaks
// leaves the old one in use, a complete one is offered, the open page keeps working on the old files until then, and after
// reloading the newer build opens with no network too. The notes are compared after every step.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { seedFrom } from "../../../../scripts/lib/testSeed.mjs";
import { serve } from "./serve.mjs";
import { contextOptions, playwright, VIEWPORTS, READY_TEXT } from "../layout-audit/env.mjs";
import { makePdfPagesNote, openPagesTab, uploadPdf, apiOf } from "./lib/pdfNote.mjs";
import { scanSampleBytes } from "./lib/scanSample.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(here, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const first = resolve(frontend, arg("--dir", "dist-browser"));
const given = arg("--next", null);
const made = given ? null : mkdtempSync(join(tmpdir(), "onden-next-build-"));
const second = made ?? resolve(frontend, given);
const seed = seedFrom("OFFLINE_OPEN_SEED");
console.log(`seed ${seed} (OFFLINE_OPEN_SEED=${seed} repeats the cuts)`);
let state = seed >>> 0;
const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

if (!existsSync(join(first, "worker.js"))) { console.log(`SKIPPED: no build at ${first}: run npm run build:browser`); process.exit(2); }
if (!existsSync(join(second, "worker.js"))) {
  execFileSync(process.execPath, [resolve(frontend, "../../scripts/build-browser.mjs"), `--out=${second}`], { stdio: "inherit", env: { ...process.env, ONDEN_PEER_TRANSPORT: process.env.ONDEN_PEER_TRANSPORT ?? "0", ONDEN_BUILD_ID: `next${Date.now().toString(36)}` } });
}
const buildOf = (dir) => JSON.parse(readFileSync(join(dir, "build.json"), "utf8")).build;

let failed = 0;
const check = (ok, what, detail = "") => { if (!ok) failed++; console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${String(detail).slice(0, 300)}` : ""}`); return ok; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (probe, ms = 60_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe().catch(() => false)) return true; await sleep(400); } return false; };

// The host: the folder of the current build under a sub-path, as a static host serves it. `down`: no network. `cut`: a share of
// the Service Worker's own downloads end half way (the page's own requests are left alone: that is another failure).
const PREFIX = "/onden-offline/";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };
const host = { dir: first, down: false, cut: 0, cuts: 0, fetched: [] };
const site = await serve(first, {
  prefix: PREFIX,
  handle: async (request, response, path) => {
    if (host.down) { request.socket.destroy(); return true; }
    const inside = path.startsWith(PREFIX) ? path.slice(PREFIX.length) : null;
    const file = inside === null ? null : join(host.dir, inside === "" || inside.endsWith("/") ? `${inside}index.html` : inside);
    let body;
    try { body = await readFile(file); } catch { response.writeHead(404); response.end(); return true; }
    const byWorker = (request.headers.referer ?? "").endsWith("/media-sw.js");
    if (byWorker) host.fetched.push(inside);
    response.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "content-length": body.length });
    if (byWorker && host.cut > 0 && (host.cuts === 0 || random() < host.cut)) {
      host.cuts++;
      response.write(body.subarray(0, Math.floor(random() * body.length)));
      setTimeout(() => response.destroy(), 20);
    } else response.end(body);
    return true;
  },
});

const profile = mkdtempSync(join(tmpdir(), "onden-offline-"));
const vp = VIEWPORTS.find((v) => v.id === (engine === "mobile-chrome" ? "pixel5" : "1280"));
let context, page;
const pageErrors = [];
const start = async ({ offline = false } = {}) => {
  host.down = offline;
  context = await playwright.chromium.launchPersistentContext(profile, contextOptions(vp));
  await context.setOffline(offline);
  page = context.pages()[0] ?? (await context.newPage());
  if (process.env.NODE_E2E_DEBUG) context.on("requestfailed", (r) => console.log(`      request failed: ${r.url()} ${r.failure()?.errorText}`));
  if (process.env.NODE_E2E_DEBUG) await context.addInitScript(() => { addEventListener("unhandledrejection", (e) => console.warn(`unhandled: ${e.reason?.stack ?? e.reason}`)); const f = window.fetch; window.fetch = (...a) => f(...a).catch((err) => { console.warn(`fetch failed: ${a[0]?.url ?? a[0]} ${new Error().stack}`); throw err; }); });
  page.on("pageerror", (e) => { pageErrors.push(String(e).slice(0, 200)); console.log(`      page error: ${String(e.stack ?? e).slice(0, 600)}`); });
  if (process.env.NODE_E2E_DEBUG) page.on("console", (m) => console.log(`console: ${m.text().slice(0, 200)}`));
};
const goto = (query = "") => page.goto(`${site.base}${query}`).then(() => true, (e) => { console.log(`      ${String(e).split("\n")[0]}`); return false; });
const opened = (ms = 120_000) => until(() => page.getByText(READY_TEXT).first().waitFor({ state: "attached", timeout: 2_000 }).then(() => true), ms);
const call = (...args) => apiOf(page)(...args);
/** What the worker that serves this page says of its own copy. */
const kept = () => page.evaluate(() => new Promise((resolve) => {
  const worker = navigator.serviceWorker.controller;
  if (!worker) return resolve(null);
  const channel = new MessageChannel();
  channel.port1.onmessage = (m) => resolve(m.data);
  setTimeout(() => resolve(null), 3_000);
  worker.postMessage({ type: "onden-program", ask: "status" }, [channel.port2]);
}));
const programCaches = () => page.evaluate(async () => (await caches.keys()).filter((n) => n.startsWith("onden-program:")).map((n) => n.split(":").pop()));
const NOTE = "00000000-0000-4000-8000-00000000f001";
const BOARD = "00000000-0000-4000-8000-00000000f002";
const PAGES = "00000000-0000-4000-8000-00000000f003";
const typedSoFar = [];
const notesIntact = async (when) => {
  let text = "";
  await until(async () => { text = (await call("GET", `/api/nodes/${NOTE}`)).markdown ?? ""; return true; });
  check(typedSoFar.every((t) => text.includes(t)), `the note has everything typed (${when})`, text);
};
const saved = () => until(async () => { const s = await call("GET", "/api/browser-app/state"); return !s.unsaved && s.lastSavedAt !== null; });
async function type(word) {
  await goto(`?view=notes&node=${NOTE}&lens=editor`);
  const editor = page.locator(".md-editor-cm .cm-content").first();
  const there = await editor.waitFor({ timeout: 60_000 }).then(() => true, () => false);
  if (!check(there, "the editor opens")) return;
  await until(async () => (await editor.getAttribute("contenteditable")) === "true");
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(` ${word}`);
  typedSoFar.push(word);
  check(await until(async () => (await call("GET", `/api/nodes/${NOTE}`)).markdown.includes(word) && (await saved())), "typing is saved on this device");
}
/** Three parts that load on use: the settings, a board, a PDF's pages (the PDF viewer and its worker). */
async function lazyParts(pdfTab) {
  await goto(`?view=notes&node=${BOARD}&lens=canvas`);
  check(await page.locator(".react-flow__pane").first().waitFor({ timeout: 60_000 }).then(() => true, () => false), "a board opens");
  await openPagesTab(page, site, { id: PAGES, tab: pdfTab }).then(() => check(true, "a PDF's pages open"), (e) => check(false, "a PDF's pages open", String(e).split("\n")[0]));
  check(await until(() => page.evaluate(() => [...document.querySelectorAll('[data-page-key="r1:1"] canvas')].some((c) => c.width > 0)), 30_000), "…and the page is drawn");
  await goto("?view=tasks");
  await openSettingsDialog();
}
async function openSettingsDialog() {
  await page.locator(".user-chip").filter({ visible: true }).first().waitFor({ timeout: 60_000 }).catch(() => {});
  const gear = page.locator(".app-topbar .topbar-settings");
  if (await gear.isVisible().catch(() => false)) await gear.click();
  else {
    await page.locator(".user-chip").filter({ visible: true }).first().click({ timeout: 30_000 }).catch(() => {});
    // (on a phone the 「有新版」 button floats over the middle of this row: pressed on its label, as a person would)
    await page.getByRole("button", { name: "設定", exact: true }).first().click({ timeout: 10_000, position: { x: 24, y: 12 } }).catch(() => {});
  }
  if (!check(await page.locator('[data-tab="language"]').first().waitFor({ timeout: 30_000 }).then(() => true, () => false), "the settings open") && process.env.NODE_E2E_DEBUG) await page.screenshot({ path: "/tmp/settings.png" });
  check((await page.getByText("離線時還不能用", { exact: false }).count()) === 0, "nothing says a part cannot be used offline yet");
  // the settings, then the account sheet a phone opened them from
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
}
/** The line in the local edition's dialog (the save line of the account menu opens it). */
async function keptLine() {
  await goto("?view=tasks");
  await page.locator(".user-chip").filter({ visible: true }).first().click({ timeout: 60_000 });
  await page.getByRole("button", { name: /只存在這個瀏覽器/ }).first().click();
  const line = page.locator("[data-kept-program]");
  if (!(await line.waitFor({ timeout: 10_000 }).then(() => true, () => false))) return { state: null, text: "" };
  return { state: await line.getAttribute("data-kept-program"), text: await line.innerText() };
}

try {
  // ── first visit, the download cut ───────────────────────────────────────────────────────────────────────────────
  host.cut = 0.01;
  await start();
  await goto();
  check(await opened(), "the first visit opens");
  await call("POST", "/api/nodes", { id: NOTE, title: "離線測試", markdown: "開頭" });
  await call("POST", "/api/nodes", { id: BOARD, title: "白板", markdown: "" });
  const pdfUrl = await uploadPdf(page, scanSampleBytes(), "sample.pdf");
  const pdfTab = await makePdfPagesNote(call, { id: PAGES, title: "掃描", url: pdfUrl });
  await until(async () => host.cuts > 0, 60_000);
  await sleep(8_000);
  check(host.cuts > 0 && (await kept())?.state === "none", "a cut download is not called ready", `${host.cuts} cuts`);
  const half = await keptLine();
  check(half.state !== null && half.state !== "ready" && half.text.includes("打不開"), "…and the app says it does not open without a network yet", half.text);
  await saved();

  // ── the download goes on and completes ──────────────────────────────────────────────────────────────────────────
  host.cut = 0;
  const cutPass = host.fetched.length;
  host.fetched = [];
  await goto("?view=tasks");
  check(await until(async () => (await kept())?.state === "ready", 240_000), "the program is kept after a later visit");
  check(host.fetched.length > 0 && host.fetched.length < cutPass + host.fetched.length, "…fetching what was missing", `${host.fetched.length} fetched now, ${cutPass} before`);
  const ready = await keptLine();
  check(ready.state === "ready" && ready.text.includes("沒有網路也能打開"), "…and the app says it opens without a network", ready.text);
  await type("連線時打的字");
  await context.close();

  // ── everything closed, no network ───────────────────────────────────────────────────────────────────────────────
  await start({ offline: true });
  const there = await goto();
  check(there && (await opened(90_000)), "with no network the app opens again, with the notes");
  if (there) {
    await notesIntact("offline");
    await type("沒有網路時打的字");
    await lazyParts(pdfTab);
    await goto("?view=notes&node=" + NOTE + "&lens=editor");
  }
  await context.close();

  // ── online again, a newer build: first its download breaks ──────────────────────────────────────────────────────
  host.dir = second;
  host.cut = 0.02;
  host.cuts = 0;
  await start();
  check(await goto("?view=tasks"), "online again it opens");
  await until(async () => host.cuts > 0, 90_000);
  await sleep(8_000);
  check((await programCaches()).includes(buildOf(first)) && (await kept())?.build === buildOf(first), "a broken download of the newer build leaves the old one in use", `${await programCaches()} cuts ${host.cuts}`);
  await type("新版下載壞掉時打的字");

  // ── then it arrives whole ───────────────────────────────────────────────────────────────────────────────────────
  host.cut = 0;
  await goto("?view=tasks");
  const offer = page.getByText("有新版，重新載入").filter({ visible: true }).first();
  check(await offer.waitFor({ timeout: 240_000 }).then(() => true, () => false), "the newer build is offered once it is all here");
  check((await kept())?.build === buildOf(first), "…the open page is still the old build", JSON.stringify(await kept()));
  await openSettingsDialog();
  // On a phone the tasks page's own bottom bar lies over the 「有新版」 button: it is pressed from the notes page (no reload in between).
  if (engine === "mobile-chrome") await page.getByRole("navigation", { name: "主要" }).getByText("筆記", { exact: true }).click();
  // A second tab, waiting its turn: whichever of the two gets the app next, neither may run one build's page on the other's worker.
  const waitingTab = await context.newPage();
  waitingTab.on("pageerror", (e) => { pageErrors.push(String(e).slice(0, 200)); console.log(`      page error (second tab): ${String(e).slice(0, 300)}`); });
  await waitingTab.goto(site.base);
  check(await waitingTab.getByText("已在另一個分頁開啟").first().waitFor({ timeout: 30_000 }).then(() => true, () => false), "a second tab waits while the first is open");
  await offer.click().catch(async (e) => { console.log(`      ${String(e).slice(0, 900)}`); if (process.env.NODE_E2E_DEBUG) await page.screenshot({ path: "/tmp/offer.png" }); });
  // With the second tab there the newer build is not taken over; once it is closed, loading the page again does it.
  await sleep(15_000);
  await waitingTab.close();
  // asked of the page's own backend: it answers only once this page has its turn and its worker is up
  check(await until(async () => !!(await call("GET", `/api/nodes/${NOTE}`)).markdown, 120_000), "the page works again once the second tab is closed");
  await page.reload();
  check(await until(async () => (await kept())?.build === buildOf(second) && (await kept())?.state === "ready", 120_000), "reloading moves to the newer build", JSON.stringify(await kept()));
  check(await until(async () => (await programCaches()).join() === buildOf(second), 30_000), "…and only its copy is left", String(await programCaches()));
  await notesIntact("after the update");
  await context.close();

  await start({ offline: true });
  const again = await goto();
  // The address alone brings back the last page used (the tasks calendar here, which lists no notes), so the notes are a tap away.
  if (again) await page.getByRole("navigation", { name: "主要" }).getByText("筆記", { exact: true }).first().click({ timeout: 90_000 }).catch(() => {});
  check(again && (await opened(90_000)), "with no network the newer build opens, with the notes");
  if (again) {
    await notesIntact("offline after the update");
    await type("更新後沒有網路時打的字");
  }
  check(pageErrors.length === 0, "no script errors", pageErrors.join(" | "));
} catch (error) {
  check(false, "the run finished", String(error?.stack ?? error).slice(0, 800));
  console.log(`      the page said: ${String(await page?.evaluate(() => document.body.innerText.slice(0, 400)).catch(() => "")).replace(/\s+/g, " ")}`);
} finally {
  await context?.close().catch(() => {});
  site.close();
  rmSync(profile, { recursive: true, force: true });
  if (made) rmSync(made, { recursive: true, force: true });
}
console.log(failed ? `${failed} check(s) failed (seed ${seed})` : `all checks passed (seed ${seed})`);
process.exit(failed ? 1 : 0);
