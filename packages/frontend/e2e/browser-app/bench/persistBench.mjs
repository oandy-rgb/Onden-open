#!/usr/bin/env node
// Manual measurement (in bench/, not a test: it prints numbers and fails on nothing, so no runner starts it): what saving the browser app's database costs while a person
// keeps editing. docs/architecture/browser-app.md §4.
//   node e2e/browser-app/bench/persistBench.mjs [--dir dist-browser] [--notes 400] [--engine chromium|mobile-chrome] [--temp] [--cpu 4] [--images 3] [--burst 20] [--paced 10] [--typing 20]
// Steps: a fresh profile, --notes notes of about 2 KB each, each of the first 20 edited once (not measured), wait until saved; then
//   burst : 20 PATCHes one after another (each waits for its answer)
//   paced : 10 PATCHes, one every 1.5 s
//   typing: 20 PATCHes, one every 0.55 s
//   image : (--images K, K times) enough edits that the change records outgrow a quarter of the image, then quiet until the
//           whole image is written (saveLoop COMPACT_IDLE_MS); a PATCH sent just after the quiet wait is the one that meets it
// --cpu N slows the page and the worker N times (Chrome DevTools' CPU throttling, attached to the worker before it runs, as
// measure.mjs does): a desktop at 4x stands in for a tablet, it is not one.
// For each step: every PATCH's answer time (median / p95 / max), how many saves the worker made and how many bytes they wrote
// (the worker's own save-state messages: one per save, with the bytes of that save). Then a reload (time until the
// worker answers, and its own boot time) and the size of what is kept in the browser's file storage (OPFS).
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const notes = Number(arg("--notes", 400));
const engine = arg("--engine", "chromium");
const site = await serve(resolve(here, "../../..", arg("--dir", "dist-browser")));
const browser = await playwright.chromium.launch();
const device = engine === "mobile-chrome" ? playwright.devices["Pixel 7"] : playwright.devices["Desktop Chrome"];
const context = await browser.newContext({ ...device, locale: "zh-TW" });
// Count the worker's saves from the page side: every save-state whose lastSavedAt moved is one save of lastCopyBytes.
await context.addInitScript(() => {
  globalThis.__saves = [];
  globalThis.__ready = null;
  const Original = globalThis.Worker;
  globalThis.Worker = class extends Original {
    constructor(...args) {
      super(...args);
      let last = null;
      this.addEventListener("message", (event) => {
        const m = event.data;
        if (m?.t === "ready") globalThis.__ready = m;
        if (m?.t === "save-state" && m.state.lastSavedAt !== null && m.state.lastSavedAt !== last) {
          last = m.state.lastSavedAt;
          globalThis.__saves.push({ at: performance.now(), bytes: m.state.lastCopyBytes ?? 0, ms: m.state.lastCopyMs ?? 0 });
        }
      });
    }
  };
});
const page = await context.newPage();
const cpu = Number(arg("--cpu", 1));
if (cpu > 1) {
  const cdp = await context.newCDPSession(page);
  let nextId = 1;
  const toWorker = (sessionId, method, params = {}) => cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id: nextId++, method, params }) }).catch(() => {});
  cdp.on("Target.attachedToTarget", ({ sessionId }) => { void toWorker(sessionId, "Emulation.setCPUThrottlingRate", { rate: cpu }).then(() => toWorker(sessionId, "Runtime.runIfWaitingForDebugger")); });
  await cdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: false });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
}
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };
const up = () => until(() => page.evaluate(async () => { try { return (await fetch("/api/browser-app/state")).ok; } catch { return false; } }), 120_000);
const state = () => page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
const saved = () => until(async () => { const s = await state(); return s.temporary || (!s.unsaved && !s.failed); }, 120_000);
const opfsBytes = () => page.evaluate(async () => {
  let total = 0;
  const walk = async (dir) => { for await (const [, handle] of dir.entries()) { if (handle.kind === "file") total += (await handle.getFile()).size; else await walk(handle); } };
  try { await walk(await navigator.storage.getDirectory()); } catch { return -1; }
  return total;
});
const savesSince = (t) => page.evaluate((t) => globalThis.__saves.filter((s) => s.at >= t), t);
const now = () => page.evaluate(() => performance.now());
const mib = (b) => (b / 1048576).toFixed(2);
const p95 = (s) => s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)];
const stats = (xs) => { const s = [...xs].sort((a, b) => a - b); return `median ${s[s.length >> 1].toFixed(0)} ms, p95 ${p95(s).toFixed(0)} ms, max ${s[s.length - 1].toFixed(0)} ms (slowest three ${s.slice(-3).map((x) => x.toFixed(0)).join("/")})`; };

// --temp: the temporary session, which never saves (a control: what a PATCH costs with no saving at all).
const temp = process.argv.includes("--temp");
await page.goto(`${site.base}${temp ? "?temp=1" : ""}`);
if (!(await up())) { console.log("worker did not start"); process.exit(1); }
await saved();

// About 2 KB of text per note, like the tablet measurement (412 notes of about 2 KB).
const fill = "這是一段用來量測存檔的文字，內容沒有意義。The quick brown fox jumps over the lazy dog. ".repeat(24);
const t0 = Date.now();
const ids = await page.evaluate(async ({ count, fill }) => {
  const ids = [];
  for (let i = 0; i < count; i++) {
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `量測 ${i}`, markdown: `${i} ${fill}` }) });
    ids.push((await r.json()).id);
  }
  return ids;
}, { count: notes, fill });
await saved();
console.log(`filled ${notes} notes in ${((Date.now() - t0) / 1000).toFixed(1)} s; stored ${mib(await opfsBytes())} MiB`);

const patch = (id, text) => page.evaluate(async ({ id, text }) => {
  const t = performance.now();
  const r = await fetch(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: text }) });
  await r.arrayBuffer();
  if (!r.ok) throw new Error(`PATCH ${r.status}`);
  return performance.now() - t;
}, { id, text });

async function step(label, count, gapMs) {
  const from = await now();
  const times = [];
  for (let i = 0; i < count; i++) {
    times.push(await patch(ids[i % ids.length], `${label} ${i} ${fill}`));
    if (gapMs) await new Promise((r) => setTimeout(r, gapMs));
  }
  await saved();
  const saves = await savesSince(from);
  const bytes = saves.reduce((n, s) => n + s.bytes, 0);
  console.log(`RESULT ${label}: ${count} PATCH ${stats(times)}; ${saves.length} saves, ${mib(bytes)} MiB written (${mib(bytes / count)} MiB per change), save ms ${saves.map((s) => s.ms).join("/")}`);
}

// The first edit of a note just made costs the database itself about 0.5 s on a desktop (seen in a worker profile: time inside
// pglite.wasm, not in saving): every note the steps use is edited once first, unmeasured, so the steps measure what saving adds.
for (let i = 0; i < 20; i++) await patch(ids[i], `warm ${i} ${fill}`);
await saved();
await new Promise((r) => setTimeout(r, Number(arg("--settle", 5)) * 1000));
await step("burst", Number(arg("--burst", 20)), 0);
await step("paced", Number(arg("--paced", 10)), 1500);
// A person typing: a change every 0.55 s, just after the 0.5 s idle save (before this change, that save held the next PATCH).
await step("typing", Number(arg("--typing", 20)), 550);

// The whole image after the records grew: how long it holds the queue, and what a PATCH that arrives just then waits.
for (let trial = 0; trial < Number(arg("--images", 0)); trial++) {
  const from = await now();
  // Edits whose log does not compress away (random text), until an image has become due "soon" — seen as the image that
  // follows a quiet wait. Each round: 40 notes of about 200 KB each, then a quiet wait just past COMPACT_IDLE_MS.
  let met = null;
  for (let round = 0; round < 8 && !met; round++) {
    await page.evaluate(async (ids) => {
      // getRandomValues gives at most 64 KiB at a time.
      const random = () => Array.from({ length: 3 }, () => { const b = new Uint8Array(50_000); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)); }).join("");
      for (const id of ids) {
        const r = await fetch(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: random() }) });
        await r.arrayBuffer();
      }
    }, ids.slice(100, 140));
    await saved();
    const last = (await savesSince(from)).at(-1);
    // COMPACT_IDLE_MS (5 s) counts from the end of the last save; a PATCH just after it meets the image if one is due.
    const wait = Math.max(0, last.at + 5_000 + 40 - (await now()));
    await new Promise((r) => setTimeout(r, wait));
    const before = await now();
    const ms = await patch(ids[0], `image ${trial} ${round} ${fill}`);
    await saved();
    const image = (await savesSince(before)).find((s) => s.bytes > 8 * 1048576);
    if (image) met = { ms, image };
  }
  console.log(met
    ? `RESULT image ${trial}: whole image ${mib(met.image.bytes)} MiB held the queue ${met.image.ms} ms; the PATCH that met it answered in ${met.ms.toFixed(0)} ms`
    : `RESULT image ${trial}: no whole image came after 8 rounds of edits`);
}

if (temp) { await browser.close(); site.close(); process.exit(0); }
const reloadAt = Date.now();
await page.reload();
await up();
const ready = await page.evaluate(() => globalThis.__ready);
console.log(`RESULT reopen: answering after ${Date.now() - reloadAt} ms, worker boot ${ready?.bootMs} ms, recovered ${ready?.recovered}; stored ${mib(await opfsBytes())} MiB`);
if (errors.length) console.log("page errors:", errors);
await browser.close();
site.close();
