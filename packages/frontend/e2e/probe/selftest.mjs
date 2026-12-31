#!/usr/bin/env node
// The probe's own tests: its judgments must catch the failures it exists for (each case has a counter-example).
//   node e2e/probe/selftest.mjs        (npm run probe:prod:selftest; CI: scheduled-probe job)
// Runs a real Chromium on a local static page that flashes English before Chinese, and runs the probe script itself
// without secrets. No network, no site.
import { createRequire } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectConsoleErrors, consoleErrorName, englishUiStrings, ownPersonalSpace, partitionResults, localScreenReady, sampleBoot, scrub, serverProbeSkipReason } from "./probeLib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
let bad = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) bad++; };

// English detection
check("an English sentence is caught", englishUiStrings(["Checking your workspace…"]).length === 1);
check("an English button label is caught", englishUiStrings(["Sign out"]).length === 1);
check("a language named in itself, alone, is not", englishUiStrings(["English"]).length === 0);
check("the same word in a sentence is caught", englishUiStrings(["Switch to English"]).length === 1);
check("Chinese is not", englishUiStrings(["正在確認工作區資料…", "歡迎來到 Onden 本機版"]).length === 0);
check("product and format names are allowed", englishUiStrings(["匯出 PDF 與 Markdown", "Onden"]).length === 0);
check("an address is not a word", englishUiStrings(["https://onden.o-andy.com/app"]).length === 0);

// the secrets rule
check("no secrets → skip, naming what is missing", /略過：巡檢帳號未設定/.test(serverProbeSkipReason({}) ?? ""));
check("one secret missing → still skip", serverProbeSkipReason({ ONDEN_PROBE_URL: "x", ONDEN_PROBE_EMAIL: "y" }) !== null);
check("all three set → run", serverProbeSkipReason({ ONDEN_PROBE_URL: "x", ONDEN_PROBE_EMAIL: "y", ONDEN_PROBE_PASSWORD: "z" }) === null);
const skipRun = execFileSync("node", [join(here, "prod-probe.mjs"), "--only", "server"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME } });
check("the script itself prints the skip and exits 0 without secrets", /探針略過 略過：巡檢帳號未設定/.test(skipRun));

// baseline rule: known red does not fail, fresh red does, a passing known one is to be deleted
const split = partitionResults([{ id: "a", ok: false }, { id: "b", ok: false }, { id: "c", ok: true }], { a: "wip", c: "wip" });
check("a known red is not fresh", split.knownRed.map((r) => r.id).join() === "a");
check("an unlisted red is fresh", split.fresh.map((r) => r.id).join() === "b");
check("a listed check that passes is removable", split.removable.join() === "c");
check("secrets are masked in kept text", scrub("mail me@x.org pw hunter22", ["me@x.org", "hunter22"]) === "mail «已遮蔽» pw «已遮蔽»");

// the flash: a page that shows English for 500 ms, then Chinese. Sampling while it boots must see the English.
const server = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><meta charset=utf-8><body><div id=a>Loading your workspace</div><script>setTimeout(()=>{document.getElementById('a').textContent='歡迎來到 Onden 本機版';document.title='ready'},${req.url.includes("clean") ? 0 : 500})</script>`);
});
await new Promise((ok) => server.listen(0, ok));
const base = `http://localhost:${server.address().port}`;
let browser;
try { browser = await playwright.chromium.launch(); } catch (e) { console.log(`FAIL  Chromium cannot start: ${String(e.message).split("\n")[0]}`); process.exit(1); }
{
  const page = await browser.newPage();
  for (const [label, html, ready] of [
    ["fresh device", '<div class="obsidian-empty"><h2>還沒有筆記</h2><button aria-label="筆記 · 文字"><svg></svg><span>文字</span></button><button>手寫</button></div>', true],
    ["no open note", '<div class="obsidian-empty"><h2>沒有開啟的筆記</h2><button aria-label="筆記 · 文字"><svg></svg><span>文字</span></button><button>手寫</button></div>', true],
    ["disabled create action", '<div class="obsidian-empty"><h2>還沒有筆記</h2><button disabled aria-label="筆記 · 文字">文字</button><button>手寫</button></div>', false],
    ["sidebar alone", "<div>還沒有筆記</div>", false],
    ["welcome", "<div>歡迎來到 Onden 本機版</div>", true],
    ["existing note", '<div class="cm-content">筆記</div>', true],
  ]) {
    await page.setContent(html);
    check(`local boot: ${label}`, await localScreenReady(page) === ready);
  }
  await page.close();
}
for (const [path, flashes] of [["/", true], ["/clean", false]]) {
  const page = await browser.newPage({ locale: "zh-TW" });
  await page.goto(base + path, { waitUntil: "commit" });
  const seen = await sampleBoot(page, { done: async () => (await page.title()) === "ready", limitMs: 8_000, everyMs: 50 });
  const caught = englishUiStrings(seen.lines).length > 0;
  check(flashes ? "an English flash during boot is caught" : "a boot with no English is not flagged", caught === flashes && seen.doneAt !== null);
  await page.close();
}
// the gate text is seen, and a boot that never finishes times out (done stays false)
{
  const page = await browser.newPage();
  await page.setContent("<body>正在確認工作區資料…</body>");
  const seen = await sampleBoot(page, { done: async () => false, limitMs: 600, everyMs: 50 });
  check("the 「正在確認工作區資料」 gate is noticed", seen.gateSeen);
  check("a boot that never finishes reports no finish time", seen.doneAt === null);
  await page.close();
}
// console errors: a page that logs one is caught, a clean page is not, and a listed one is known while a new one is fresh
for (const [label, html, expect] of [["a console.error is caught", "<body>x<script>console.error('boom')</script>", 1], ["an uncaught exception is caught", "<body>x<script>setTimeout(()=>{throw new Error('oops')},0)</script>", 1], ["a clean page has no console errors", "<body>x", 0]]) {
  const page = await browser.newPage();
  const watched = collectConsoleErrors(page);
  await page.setContent(html);
  await page.waitForTimeout(300);
  check(label, watched.errors().length === expect);
  await page.close();
}
// what the probe's own reload cuts off (WebKit's wording, so a stand-in page sends the events)
{
  const page = new EventEmitter();
  const watched = collectConsoleErrors(page);
  const request = (url) => ({ url: () => url });
  const fail = (url) => page.emit("pageerror", `Fetch API cannot load https: //${url} due to access control checks.`);
  page.emit("request", request("https://x.test/assets/before.js"));
  const done = request("https://x.test/assets/done.js");
  page.emit("request", done);
  page.emit("requestfinished", done);
  await watched.leaving(async () => {
    page.emit("request", request("https://x.test/"));
    fail("x.test/assets/never-sent.css"); // no request was ever announced for it
    page.emit("pageerror", "ReferenceError: while leaving");
  });
  page.emit("request", request("https://x.test/assets/after.js"));
  fail("x.test/assets/before.js");
  fail("x.test/");
  page.emit("console", { type: () => "error", text: () => "Fetch API cannot load https://x.test/ due to access control checks.", location: () => ({ url: "https://x.test/" }) });
  check("loads cut off by the page change do not count, another error then does", watched.errors().length === 1 && watched.errors()[0].text === "ReferenceError: while leaving");
  fail("x.test/assets/never-sent.css");
  fail("x.test/assets/done.js");
  fail("x.test/assets/after.js");
  page.emit("pageerror", "TypeError: undefined is not an object");
  page.emit("console", { type: () => "error", text: () => "Failed to load resource: the server responded with a status of 404 (Not Found)", location: () => ({ url: "https://x.test/assets/before.js" }) });
  check("every other error still counts (a finished or later load, another error, a status answer, an address refused while leaving and again later)", watched.errors().length === 6);
}
check("a failed request is named by its path, not host or query", consoleErrorName("Failed to load resource", "https://x.test/assets/initdb.wasm?v=3") === "/assets/initdb.wasm");
{
  const r = partitionResults([{ id: "local.chromium.console-error /initdb.wasm", ok: false }, { id: "local.chromium.console-error /new.js", ok: false }], { "local.chromium.console-error /initdb.wasm": "known" });
  check("a listed console error is known, a new one is fresh", r.knownRed.length === 1 && r.fresh.length === 1 && r.fresh[0].id.endsWith("/new.js"));
}
check("only one personal space counts; none or two → null", ownPersonalSpace([{ id: "a", kind: "personal" }])?.id === "a" && ownPersonalSpace([{ id: "d", kind: "shared", is_default: true }]) === null && ownPersonalSpace([{ id: "a", kind: "personal" }, { id: "b", kind: "personal" }]) === null);
await browser.close();
server.close();

// the server section against a stand-in site: with no personal space it sends NO write at all; with one it writes into it by name
const PAGE_TEXT_MARKER = "擁有者的私人筆記標題";
async function runServerProbe(spaces) {
  const writes = [];
  const outDir = mkdtempSync(join(tmpdir(), "probe-out-"));
  const site = createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = (code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.method === "POST" && req.url === "/api/auth/sign-in/email") return json(200, {});
      if (req.method === "GET" && req.url === "/api/spaces") return json(200, { spaces });
      if (req.method === "GET" && req.url === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); return res.end(`<!doctype html><title>t</title><body><nav>${PAGE_TEXT_MARKER}</nav></body>`); }
      if (req.method !== "GET") writes.push(`${req.method} ${req.url} ${body}`);
      if (req.method === "POST" && req.url === "/api/nodes") return json(201, { id: "n1", space_id: spaces[0]?.id });
      json(404, {});
    });
  });
  await new Promise((ok) => site.listen(0, ok));
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH, ONDEN_PROBE_URL: `http://localhost:${site.address().port}`, ONDEN_PROBE_EMAIL: "probe@example.test", ONDEN_PROBE_PASSWORD: "selftest-pass" };
  const out = await new Promise((ok) => execFile("node", [join(here, "prod-probe.mjs"), "--only", "server", "--out", outDir], { env, encoding: "utf8" }, (err, stdout) => ok({ code: err ? err.code : 0, stdout })));
  site.close();
  const kept = readdirSync(outDir).filter((f) => /\.txt$/.test(f)).map((f) => readFileSync(join(outDir, f), "utf8")).join("\n");
  rmSync(outDir, { recursive: true, force: true });
  return { writes, kept, ...out };
}
{
  const none = await runServerProbe([{ id: "s1", kind: "shared", is_default: true }]);
  check("no personal space: not one write was sent", none.writes.length === 0);
  check("no personal space: the report line says it was skipped, and the run is not red", /探針略過 略過：巡檢帳號沒有個人空間/.test(none.stdout) && none.code === 0 && !/PASS\s+server\.create-note/.test(none.stdout));
  const some = await runServerProbe([{ id: "p1", kind: "personal" }]);
  check("a failed reload leaves no page text in the artifacts (only a status)", /note-survives-reload/.test(some.stdout) && /FAIL\s+server\.note-survives-reload/.test(some.stdout) && !some.kept.includes(PAGE_TEXT_MARKER));
  check("with a personal space the note is created in it by name", some.writes.some((w) => w.startsWith("POST /api/nodes ") && w.includes('"space_id":"p1"')));
}
console.log(bad ? `FAILED: ${bad}` : "probe selftest passed");
process.exit(bad ? 1 : 0);
