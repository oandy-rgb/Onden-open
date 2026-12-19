#!/usr/bin/env node
// 開機有多快: how long until the editor takes typing, how many files the page loads on the way and how many modules
// deep they wait on each other. Numbers only; nothing here fails a build (the boot budget is check-boot-bundle.mjs).
//   node scripts/measureBoot.mjs [--dir dist-browser] [--runs 5] [--latency 80] [--json out.json]
// --latency <ms>: every file the page asks for arrives that much later (a real network; the local server answers at once,
// which hides how much a chain of files waiting on each other costs).
// Three sets, each the median of --runs: cold (empty browser profile), warm (second visit, files and saved copy there),
// warm with the CPU 4x slower (a tablet). "Typing" means the editor is editable AND a typed letter shows in it.
// "Depth" is the longest chain of files in which each one is only requested after the one before it was fetched (static
// imports and import() both count), over the files this visit loaded.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";
import { serve } from "../e2e/browser-app/serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const root = resolve(here, "..", arg("--dir", "dist-browser"));
const runs = Number(arg("--runs", 5));
const latencyMs = Number(arg("--latency", 0));
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[^"']+\.js)["']/g;
const edges = new Map();
function importsOf(path) {
  if (!edges.has(path)) {
    let text = "";
    try { text = readFileSync(join(root, path), "utf8"); } catch { /* not a file of ours */ }
    edges.set(path, [...text.matchAll(IMPORT)].map((m) => new URL(m[1], `http://x${path}`).pathname));
  }
  return edges.get(path);
}
/** Longest chain over the loaded files, from the page's own scripts. */
function depthOf(loaded) {
  const memo = new Map();
  const walk = (path, seen) => {
    if (memo.has(path)) return memo.get(path);
    if (seen.has(path)) return 0;
    seen.add(path);
    const best = 1 + Math.max(0, ...importsOf(path).filter((p) => loaded.has(p)).map((p) => walk(p, seen)));
    seen.delete(path);
    memo.set(path, best);
    return best;
  };
  const html = readFileSync(join(root, "index.html"), "utf8");
  const entries = [...html.matchAll(/(?:src|href)="(?:\.?\/)?(assets\/[^"]+\.js)"/g)].map((m) => `/${m[1]}`).filter((p) => loaded.has(p));
  return Math.max(0, ...entries.map((p) => walk(p, new Set())));
}

const site = await serve(root);
const browser = await playwright.chromium.launch();
const origin = new URL(site.base).origin;

async function visit(context, { throttle }) {
  const page = await context.newPage();
  if (latencyMs) await page.route(`${origin}/**`, async (route) => { await new Promise((r) => setTimeout(r, latencyMs)); await route.continue(); });
  if (throttle) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: throttle });
  const files = new Set();
  page.on("response", (r) => { const u = new URL(r.url()); if (u.origin === origin && r.status() === 200 && u.pathname.endsWith(".js")) files.add(u.pathname); });
  const total = new Set();
  page.on("response", (r) => { const u = new URL(r.url()); if (u.origin === origin) total.add(u.pathname); });
  await page.goto(site.base, { waitUntil: "commit" });
  const editor = page.locator(".md-editor-cm .cm-content").first();
  await editor.waitFor({ state: "visible", timeout: 120_000 });
  // The first letter that shows in the editor, polled inside the page so the number is not the test's own round trip.
  await page.waitForFunction(() => document.querySelector(".md-editor-cm .cm-content")?.getAttribute("contenteditable") === "true", null, { timeout: 120_000 });
  await editor.click();
  await page.keyboard.type("x");
  const typingMs = await page.waitForFunction(() => (document.querySelector(".md-editor-cm .cm-content")?.textContent ?? "").includes("x") ? performance.now() : 0, null, { polling: "raf", timeout: 60_000 }).then((h) => h.jsonValue());
  await page.waitForTimeout(1500); // the files that load right after the first screen count too
  const result = { typingMs: Math.round(typingMs), jsFiles: files.size, allFiles: total.size, depth: depthOf(files) };
  await page.close();
  return result;
}

const sets = {};
const add = (name, r) => (sets[name] ??= []).push(r);
for (let i = 0; i < runs; i++) {
  const cold = await browser.newContext({ locale: "zh-TW", viewport: { width: 1204, height: 714 } });
  add("cold", await visit(cold, {}));
  await (await cold.newPage()).waitForTimeout(3000); // let the first saved copy be written
  add("warm", await visit(cold, {}));
  add("warm, CPU 4x slower", await visit(cold, { throttle: 4 }));
  await cold.close();
}
const summary = {};
for (const [name, rs] of Object.entries(sets)) {
  summary[name] = Object.fromEntries(Object.keys(rs[0]).map((k) => [k, median(rs.map((r) => r[k]))]));
  console.log(`${name.padEnd(22)} typing ${String(summary[name].typingMs).padStart(6)} ms | ${summary[name].jsFiles} js files (${summary[name].allFiles} all) | depth ${summary[name].depth}   [all runs: ${rs.map((r) => r.typingMs).join(", ")}]`);
}
if (arg("--json")) writeFileSync(arg("--json"), JSON.stringify(summary, null, 2));
await browser.close();
site.close();
