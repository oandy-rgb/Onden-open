#!/usr/bin/env node
// The browser app's worker killed at a random moment while edits keep coming, then the page opened again
// (docs/architecture/browser-app.md §4): every edit the page was told is saved must be there, and a note's text must be
// the one of its last saved edit or of an edit sent after it (one that was on its way when the worker died) — never older.
//   node e2e/browser-app/crashReopen.mjs [chromium|mobile-chrome] [--rounds 6] [--dir dist-browser] [--seed N]
// The worker is ended with Worker.terminate() (the closest a page gets to a tab being killed: no "save now", nothing
// finishes), at a moment the seed decides; some rounds use the IndexedDB store (?store=indexeddb, Safari's path).
// The seed is random unless given (owner's rule: a red run is a finding; --seed N replays it).
import { PROPS_SEED } from "../../../../scripts/lib/testSeed.mjs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const rounds = Number(arg("--rounds", 6));
const seed = Number(arg("--seed", PROPS_SEED));
let s = seed >>> 0;
const random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
console.log(`crashReopen ${engine}: seed ${seed} (--seed ${seed} replays it)`);

const site = await serve(resolve(here, "../..", arg("--dir", "dist-browser")));
let browser;
try { browser = await playwright.chromium.launch(); } catch (error) {
  console.log(`SKIP  ${engine}: the browser could not be started: ${String(error.message).split("\n")[0]}`);
  site.close();
  process.exit(2);
}
const device = engine === "mobile-chrome" ? playwright.devices["Pixel 7"] : playwright.devices["Desktop Chrome"];
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const until = async (page, fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 200)); } return false; };

for (let round = 0; round < rounds; round++) {
  const indexedDb = random() < 0.3;
  const url = `${site.base}${indexedDb ? "?store=indexeddb" : ""}`;
  const context = await browser.newContext({ ...device, locale: "zh-TW" });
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
  const up = () => until(page, () => page.evaluate(async () => (await fetch("/api/browser-app/state")).ok), 120_000);
  await page.goto(url);
  if (!(await up())) { check(`round ${round}: the worker starts`, false); await context.close(); continue; }
  // Notes to edit (the first ones are also edited, so the second life starts with records after an image).
  const ids = await page.evaluate(async () => {
    const ids = [];
    for (let i = 0; i < 6; i++) ids.push((await (await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `當機 ${i}`, markdown: "起點" }) })).json()).id);
    return ids;
  });
  // The notes themselves are saved before the first kill: a create replayed from the log makes a note with a new id, so the
  // edits below could not find it (the check is about edits answered "saved", not about ids).
  if (!(await until(page, () => page.evaluate(async () => { const s = await (await fetch("/api/browser-app/state")).json(); return !s.unsaved && s.lastSavedAt !== null; }), 60_000))) check(`round ${round}: the new notes are saved`, false);
  const lives = 2 + Math.floor(random() * 3);
  const history = new Map(ids.map((id) => [id, { acked: "起點", sent: [] }]));
  let edits = 0;
  for (let life = 0; life < lives; life++) {
    // Edits keep going until the worker is killed, a moment the seed decides (often right after an idle save would start).
    const killAfterMs = Math.floor(random() * 3000) + (random() < 0.3 ? 500 : 0);
    const picks = Array.from({ length: 400 }, () => ids[Math.floor(random() * ids.length)]);
    const gaps = Array.from({ length: 400 }, () => (random() < 0.3 ? 450 + Math.floor(random() * 150) : Math.floor(random() * 80)));
    const result = await page.evaluate(async ({ picks, gaps, killAfterMs, tag }) => {
      const log = [];
      let alive = true;
      const killer = new Promise((resolve) => setTimeout(() => { alive = false; for (const w of globalThis.__workers) w.terminate(); resolve(); }, killAfterMs));
      const sender = (async () => {
        for (let i = 0; alive && i < picks.length; i++) {
          const text = `${tag}-${i} ${"字".repeat(1 + (i % 50))}`;
          const entry = { id: picks[i], text, acked: false };
          log.push(entry);
          // A dead worker never answers: the page's own bridge gives up later; it is not waited for here.
          const answer = fetch(`/api/nodes/${picks[i]}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: text }) })
            .then((r) => { if (r.ok) entry.acked = true; }, () => {});
          await Promise.race([answer, killer]);
          if (gaps[i]) await Promise.race([new Promise((r) => setTimeout(r, gaps[i])), killer]);
        }
      })();
      await Promise.race([sender, killer]);
      await killer;
      return log;
    }, { picks, gaps, killAfterMs, tag: `r${round}l${life}` });
    for (const entry of result) {
      const h = history.get(entry.id);
      if (entry.acked) { h.acked = entry.text; h.sent = []; edits++; } else h.sent.push(entry.text);
    }
    await page.goto(url);
    if (!(await up())) { check(`round ${round} life ${life}: opens again after being killed`, false); break; }
    const found = await page.evaluate(async (ids) => Promise.all(ids.map(async (id) => ((await (await fetch(`/api/nodes/${id}`)).json()).markdown ?? "").trim())), ids);
    const wrong = ids.filter((id, i) => { const h = history.get(id); return found[i] !== h.acked && !h.sent.includes(found[i]); });
    check(`round ${round}${indexedDb ? " (IndexedDB)" : ""} life ${life}: killed after ${killAfterMs} ms, every saved edit is there`, wrong.length === 0,
      wrong.length ? wrong.map((id) => `expected ${JSON.stringify(history.get(id).acked).slice(0, 30)}, found ${JSON.stringify(found[ids.indexOf(id)]).slice(0, 30)}`).join("; ") : `${result.filter((e) => e.acked).length} answered, ${result.filter((e) => !e.acked).length} on the way`);
    // What reopened is now the truth for the next life (an edit that was on its way and landed counts as answered).
    ids.forEach((id, i) => { history.set(id, { acked: found[i], sent: [] }); });
  }
  await context.close();
  console.log(`round ${round}: ${lives} lives, ${edits} saved edits`);
}
await browser.close();
site.close();
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
