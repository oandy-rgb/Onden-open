#!/usr/bin/env node
// What opening the browser app costs: bytes downloaded (gzip, as a static host would send them) and time to the
// first note on screen, on a first open and on a later one.   node e2e/browser-app/measure.mjs [--dir dist-browser] [--reopen [--runs N]]
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const dirFlag = process.argv.indexOf("--dir");
const root = resolve(here, "../..", dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser");
const site = await serve(root);
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ locale: "zh-TW", viewport: { width: 1280, height: 800 } });

async function open(label) {
  const page = await context.newPage();
  const files = new Set();
  page.on("response", (response) => { const u = new URL(response.url()); if (u.origin === new URL(site.base).origin && response.status() === 200) files.add(u.pathname); });
  let worker = "";
  page.on("console", (m) => { if (m.text().startsWith("[browser-app]")) worker = m.text(); });
  const t0 = Date.now();
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 試用版").first().waitFor({ timeout: 120_000 });
  const ms = Date.now() - t0;
  const ready = await page.evaluate(() => performance.getEntriesByType("navigation")[0].toJSON());
  let raw = 0, gzip = 0;
  for (const path of files) {
    const bytes = readFileSync(join(root, path === "/" ? "index.html" : path));
    raw += bytes.length;
    gzip += /\.(gz|png|woff2)$/.test(path) ? bytes.length : gzipSync(bytes, { level: 9 }).length;
  }
  if (process.env.LIST) console.log([...files].map((p) => [p, gzipSync(readFileSync(join(root, p === "/" ? "index.html" : p))).length]).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([p, n]) => `   ${(n / 1024).toFixed(0).padStart(6)} KiB  ${p}`).join("\n"));
  console.log(`${label}: ${worker}\n   first note visible after ${ms} ms; ${files.size} files, ${(gzip / 1048576).toFixed(2)} MiB gzip (${(raw / 1048576).toFixed(1)} MiB raw)`);
  await page.close();
}
if (process.argv.includes("--reopen")) await reopen();
else {
  await open("first open (no saved copy)");
  await new Promise((r) => setTimeout(r, 3000)); // let the first copy be written
  await open("second open (saved copy)");
}
await browser.close();
site.close();

/** `--reopen [--runs N]`: a phone window, its CPU slowed 4× (the page and its workers), a saved copy with ~400 notes,
 *  one note open; then reloads, each timed from the start of the page: the app's frame on screen, the open note's
 *  text on screen, the note editable, the worker ready, and the first character typed once it is editable, accepted by the
 *  worker. A phone emulation, not a phone. */
async function reopen() {
  const runsFlag = process.argv.indexOf("--runs");
  const runs = runsFlag > 0 ? Number(process.argv[runsFlag + 1]) : 3;
  const phone = await browser.newContext({ ...playwright.devices["Pixel 5"], locale: "zh-TW" });
  await phone.addInitScript(() => {
    const at = (globalThis.__boot = { shell: null, note: null, editable: null, ready: null, typed: null, accepted: null, writes: [] });
    const info = console.info.bind(console);
    console.info = (...args) => { if (at.ready === null && String(args[0]).startsWith("[browser-app] worker ready")) at.ready = performance.now(); info(...args); };
    let current = window.fetch;
    const watched = (input, init) => {
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
      const answer = current(input, init);
      if (at.typed !== null && method !== "GET" && /^\/api\/(nodes|blocks)/.test(path)) {
        at.writes.push(`${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")}`);
        answer.then((response) => { if (response.ok && at.accepted === null) at.accepted = performance.now(); }, () => {});
      }
      return answer;
    };
    Object.defineProperty(window, "fetch", { configurable: true, get: () => watched, set: (next) => { current = next; } });
    const probe = () => {
      if (at.shell === null && document.querySelector(".app-shell")) at.shell = performance.now();
      if (at.note === null && globalThis.__noteTitle && document.querySelector(".obsidian-title-input")?.value === globalThis.__noteTitle
        && (document.querySelector(".cm-content")?.textContent ?? "").includes("用來量開機時間")) at.note = performance.now();
      if (at.note !== null && at.editable === null && document.querySelector(".cm-content[contenteditable='true']")) at.editable = performance.now();
      if (at.editable === null || at.shell === null) requestAnimationFrame(probe);
    };
    try { globalThis.__noteTitle = sessionStorage.getItem("measure-note-title"); } catch { /* no title: the note is not timed */ }
    requestAnimationFrame(probe);
  });
  const page = await phone.newPage();
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 試用版").first().waitFor({ state: "attached", timeout: 120_000 });
  const ids = await page.evaluate(async () => {
    const made = [];
    for (let i = 0; i < 400; i++) {
      const response = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: `合成筆記 ${i}`, markdown: `# 合成筆記 ${i}\n\n${"這是一段合成的內文，用來量開機時間。".repeat(20)}` }) });
      made.push((await response.json()).id);
    }
    return made;
  });
  const title = "合成筆記 3";
  await page.evaluate((t) => sessionStorage.setItem("measure-note-title", t), title);
  await page.goto(`${site.base}?view=notes&node=${ids[3]}`);
  await page.waitForFunction((t) => document.querySelector(".obsidian-title-input")?.value === t, title, { timeout: 60_000 });
  await page.waitForTimeout(8_000); // the copy and the page's own copy have caught up
  const cdp = await phone.newCDPSession(page);
  // Workers are slowed too: each one the page starts is attached here and told before it runs.
  let nextId = 1;
  const toWorker = (sessionId, method, params = {}) => cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: nextId++, method, params }) }).catch(() => {});
  cdp.on("Target.attachedToTarget", ({ sessionId }) => { void toWorker(sessionId, "Emulation.setCPUThrottlingRate", { rate: 4 }).then(() => toWorker(sessionId, "Runtime.runIfWaitingForDebugger")); });
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const rows = [];
  for (let run = 0; run < runs; run++) {
    await page.reload({ waitUntil: "commit" });
    // Notes cannot be edited before the worker is ready (BrowserAppShell): type the moment the note can be.
    await page.waitForFunction(() => globalThis.__boot?.editable != null, null, { timeout: 120_000, polling: 50 });
    await page.evaluate(() => { globalThis.__boot.typed = performance.now(); });
    await page.locator(".cm-content").first().click();
    await page.keyboard.press("End");
    await page.keyboard.type("字");
    await page.waitForFunction(() => globalThis.__boot.accepted !== null && globalThis.__boot.ready !== null, null, { timeout: 120_000, polling: 100 });
    const at = await page.evaluate(() => globalThis.__boot);
    rows.push(at);
    console.log(`run ${run + 1}: frame ${Math.round(at.shell)} ms, note ${Math.round(at.note)} ms, editable ${Math.round(at.editable)} ms, worker ready ${Math.round(at.ready)} ms, first character accepted ${Math.round(at.accepted)} ms (typed at ${Math.round(at.typed)}; ${[...new Set(at.writes)].join(", ")})`);
    await page.waitForTimeout(4_000); // the save after the typing settles before the next reload
  }
  const median = (key) => Math.round(rows.map((r) => r[key]).sort((a, b) => a - b)[Math.floor(rows.length / 2)]);
  console.log(`median of ${rows.length}: frame ${median("shell")} ms, note ${median("note")} ms, editable ${median("editable")} ms, worker ready ${median("ready")} ms, first character accepted ${median("accepted")} ms`);
  await phone.close();
}
