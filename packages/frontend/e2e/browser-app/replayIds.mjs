#!/usr/bin/env node
// Ids the backend makes up while it runs a write, through the real worker (worker.ts logs a seed with each entry and draws from it
// on both runs; browserJournalReplayIds.integration.test.ts calls withIdSeed itself and does not see that wiring). A note gets a
// `{task}` line and another is split; before any copy of the database is saved the worker is killed; the reopened app runs the
// log again and must have the task, under the id the page was answered with and with the tick made by that id, and the same children.
//   node e2e/browser-app/replayIds.mjs [chromium|mobile-chrome] [--dir dist-browser]
// Exit code 1 when a check fails; 2 when the browser cannot start.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";

const site = await serve(resolve(here, "../..", arg("--dir", "dist-browser")));
let browser;
try { browser = await playwright.chromium.launch(); } catch (error) {
  console.log(`SKIP  ${engine}: the browser could not be started: ${String(error.message).split("\n")[0]}`);
  site.close();
  process.exit(2);
}
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };

const context = await browser.newContext({ ...(engine === "mobile-chrome" ? playwright.devices["Pixel 7"] : playwright.devices["Desktop Chrome"]), locale: "zh-TW" });
// Keep every worker the page starts (to end it), and never let a "save now" reach it: a killed tab never sends one.
await context.addInitScript(() => {
  globalThis.__workers = [];
  const Original = globalThis.Worker;
  globalThis.Worker = class extends Original {
    constructor(...a) { super(...a); globalThis.__workers.push(this); }
    postMessage(message, ...rest) { if (message && message.t === "flush") return undefined; return super.postMessage(message, ...rest); }
  };
});
const page = await context.newPage();
const state = () => page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
const up = () => until(() => page.evaluate(async () => (await fetch("/api/browser-app/state")).ok), 120_000);

await page.goto(site.base);
check("the worker starts", await up());
// The two notes are saved before the writes under test, so only those are replayed.
const notes = await page.evaluate(async () => {
  const make = async (title, markdown) => (await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, markdown }) })).json()).id;
  return { task: await make("任務行", "x"), split: await make("拆分", "## one\n\nfirst\n\n## two\n\nsecond") };
});
check("the new notes are saved", await until(async () => { const s = await state(); return !s.unsaved && s.lastSavedAt !== null; }, 60_000));

// Write, note whether a copy already holds it, and kill the worker, all in one go.
const first = await page.evaluate(async (notes) => {
  const send = async (method, path, body) => { const res = await fetch(path, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) }); return { status: res.status, json: await res.json() }; };
  const markdown = "## one\n\nfirst\n\n## two\n\nsecond";
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(markdown)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const saved = await send("PATCH", `/api/nodes/${notes.task}`, { markdown: "- [ ] buy milk {task}", base_markdown: "x" });
  const agenda = JSON.stringify((await send("GET", "/api/tasks/agenda")).json);
  let taskId = null;
  JSON.parse(agenda, (_key, value) => { if (value && typeof value === "object" && value.title === "buy milk") taskId = value.id; return value; });
  const ticked = taskId ? await send("PATCH", `/api/tasks/${taskId}`, { status: "done" }) : { status: 0 };
  const split = await send("POST", `/api/nodes/${notes.split}/split`, { by: { kind: "heading", level: 2 }, keep: "toc", body_hash: hash });
  const { unsaved } = (await send("GET", "/api/browser-app/state")).json;
  for (const worker of globalThis.__workers) worker.terminate();
  return { statuses: [saved.status, ticked.status, split.status], taskId, childIds: split.json.child_ids ?? [], unsaved };
}, notes);
check("the writes are answered", first.statuses.every((s) => s === 200) && first.childIds.length === 2, JSON.stringify(first));
check("no copy holds them yet, so the reopened app has to replay them", first.unsaved === true);

await page.reload();
check("the app opens again", await up());
const after = await page.evaluate(async ({ taskId, childIds }) => {
  const agenda = JSON.stringify(await (await fetch("/api/tasks/agenda")).json());
  const found = [];
  JSON.parse(agenda, (_key, value) => { if (value && typeof value === "object" && value.title === "buy milk") found.push({ id: value.id, status: value.status }); return value; });
  const reopened = await fetch(`/api/tasks/${taskId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "done" }) });
  const children = await Promise.all(childIds.map(async (id) => (await fetch(`/api/nodes/${id}`)).status));
  return { found, reopened: reopened.status, children };
}, first);
check("the task line's task has the id the page was answered with", after.reopened === 200, JSON.stringify(after));
check("the tick made by that id is there", after.found.length > 0 && after.found.every((t) => t.id === first.taskId && t.status === "done"), JSON.stringify(after.found));
check("the split's children have the same ids", after.children.length === 2 && after.children.every((s) => s === 200), JSON.stringify(after.children));

await context.close();
await browser.close();
site.close();
process.exit(failed ? 1 : 0);
