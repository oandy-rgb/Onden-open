#!/usr/bin/env node
// The browser version as one of the owner's devices (transport batch 11; docs/architecture/proposals/own-node-transport-2026-11-22.md §3.3, row 11 of §6;
// backend browser/peerNode.ts), end to end: a centre (the backend's server.ts, its own process) and the browser version in Chromium (its backend in the page's
// worker, the build of `node scripts/build-browser.mjs --peer-test`), with a proxy between them that this script controls to lose an answer, cut a stream,
// hold a request, send one twice, reverse a bundle's pages or move the centre's clock.
//   node scripts/build-browser.mjs --peer-test   (repo root), then: node e2e/browser-app/peerNode.mjs [--dir dist-browser-peer-test]
// What is proved, in this order (each a PASS/FAIL line):
//   the first open makes nothing on its own (it waits for the server's notes); pairing through the owner's phone (the centre's routes, as the phone calls
//   them): a lost collect answer is collected again, the centre sees a device of kind "browser"; a join cut midway leaves the empty copy; a TAB KILLED after
//   the snapshot was taken in and before the centre heard of it finishes the join at the next open without a second snapshot; a TAB KILLED at a seeded
//   moment while the snapshot streams in (CHAOS_SEED, printed; part of the snapshot arrived, the tab is killed some milliseconds later) opens again as the
//   empty copy that waits for the join (nothing of the centre's, nothing held) and joins on the next press; the device holds the
//   centre's notes, still after a reload; one 「現在同步」 brings what each side wrote to the other, and the page's other requests are answered while the
//   exchange waits for the centre; a TAB KILLED after the centre took a step and before the device heard the answer exchanges again at the next open (no
//   "two copies of this device"); a pull answer cut midway, a push sent twice, a bundle whose pages come in reverse order, and the centre's clock 11 minutes
//   ahead or behind each end in a refusal or a retry that leaves the device's notes as they were, and a normal exchange after them goes through; a write on
//   the device reaches the centre by itself (the schedule); a device removed on the centre is refused and changes nothing.
// "Killed" is Worker.terminate() with the page's "save now" withheld (as crashReopen.mjs): nothing the page would do on a normal close happens.
// The centre runs on an in-memory PGlite (its process's own; the real-Postgres centre is covered by the desktop's two-process test).
// Exit code 1 when a check fails; 2 when the browser cannot start or the build is not the --peer-test one.
import { seedFrom } from "../../../../scripts/lib/testSeed.mjs";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../../../backend");
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const dist = resolve(here, "../..", arg("--dir", "dist-browser-peer-test"));
if (!existsSync(join(dist, "worker.js"))) { console.log(`SKIP  no build at ${dist}: run node scripts/build-browser.mjs --peer-test`); process.exit(2); }

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail.slice(0, 300)})` : ""}`);
  if (!ok) console.log(`      the proxy's last requests: ${passed.slice(-8).join(" ")}; faults fired: ${fired.slice(-4).join(", ")}`);
  return ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// the seed of the one seeded step (a tab killed while the snapshot streams in); a failure is replayed with the same CHAOS_SEED
const SEED = seedFrom("CHAOS_SEED");
const seeded = (() => { let a = SEED >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })();
console.log(`CHAOS_SEED=${SEED} (replay: CHAOS_SEED=${SEED} node e2e/browser-app/peerNode.mjs)`);
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await sleep(250); } return false; };

// ── the centre ────────────────────────────────────────────────────────────────────────────────────────────────────────
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const PASSWORD = "a long password for the owner";
const site = await serve(dist);
const siteOrigin = new URL(site.base).origin;
// PEER_E2E_CENTRE_PORT: a centre already running (started by hand with CORS_ORIGIN covering this page), to look into a failure without waiting for a new one
const reuse = Number(process.env.PEER_E2E_CENTRE_PORT ?? 0);
const centrePort = reuse || await freePort();
const centreBase = `http://127.0.0.1:${centrePort}`;
const centreLog = [];
const centreProc = reuse ? { kill() {}, stdout: { on() {} }, stderr: { on() {} } } : spawn("npx", ["tsx", "src/server.ts"], {
  cwd: backendDir,
  env: {
    ...process.env, VITEST: "", VITEST_WORKER_ID: "", NODE_DISABLE_COMPILE_CACHE: "1", LOG_LEVEL: "warn",
    ONDEN_PEER_TRANSPORT: "1", ONDEN_PEER_TRANSPORT_UNFINISHED_TEST: "two-process-test",
    NODE_ENV: "development", PORT: String(centrePort), ONDEN_LISTEN_HOST: "127.0.0.1",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), ONDEN_SECRET_KEY: randomBytes(32).toString("hex"),
    BETTER_AUTH_URL: centreBase, ONDEN_SIGNUP: "first-only",
    // §2.1: the browser version's requests are cross-origin; the centre lists its origin so the browser may read the answers
    CORS_ORIGIN: `${centreBase},${siteOrigin}`,
    ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: "memory://", DATABASE_URL: "",
  },
});
centreProc.stdout.on("data", (d) => centreLog.push(String(d)));
centreProc.stderr.on("data", (d) => centreLog.push(String(d)));
const stopAll = () => { try { centreProc.kill("SIGTERM"); } catch { /* gone */ } site.close(); };
if (!(await until(async () => (await fetch(`${centreBase}/health`)).ok, 600_000))) {
  console.log(`FAIL  the centre did not start:\n${centreLog.join("").slice(-3000)}`);
  stopAll();
  process.exit(1);
}

/** The owner's phone, signed in to the centre (keeps the cookie). */
class Phone {
  cookies = new Map();
  async call(path, { method = "GET", body, headers = {} } = {}) {
    const res = await fetch(`${centreBase}${path}`, {
      method,
      headers: { ...(this.cookies.size ? { cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(path.startsWith("/api/auth/") ? { origin: centreBase } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const at = pair.indexOf("="); this.cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  }
  async ticket() { return (await this.call("/api/fresh-proof", { method: "POST", body: { purpose: "admit_node", evidence: { kind: "password", password: PASSWORD } } })).json.ticket; }
}
const phone = new Phone();
const signedUp = await phone.call("/api/auth/sign-up/email", { method: "POST", body: { email: "owner@centre.test", password: PASSWORD, name: "Owner" } });
if (signedUp.status !== 200) await phone.call("/api/auth/sign-in/email", { method: "POST", body: { email: "owner@centre.test", password: PASSWORD } });
await phone.call("/api/bootstrap");

// ── the proxy between the browser and the centre ──────────────────────────────────────────────────────────────────────
// faults, one each for the next request of a path:
//   lose       the centre answers; the browser never hears it (`then` runs first: the script kills the tab there)
//   cut        the answer stops after `after` bytes
//   hold       the request never reaches the centre, nor does any other of that path until released (`then` runs first): a connection closed with no
//              answer is sent again by Chromium on its own, so the held one is left open instead
//   delay      the request reaches the centre `ms` later
//   twice      the request reaches the centre twice; the browser hears the second answer
//   rewrite    the centre's JSON answer is changed by `edit` before the browser hears it
//   cutKill    the first `fraction` of the answer reaches the browser, then `waitMs` later `then` runs (the script kills the tab there)
const faults = new Map();
/** The connections of held requests, closed when their hold is released. */
const held = [];
const release = (path) => { if (process.env.PEER_E2E_DEBUG) console.log(`debug: ${Date.now() % 100000} release ${path}`); faults.delete(path); for (const socket of held.splice(0)) socket.destroy(); };
const fired = [];
const passed = [];
const proxy = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const body = Buffer.concat(chunks);
    const path = req.url ?? "";
    const fault = req.method === "OPTIONS" ? undefined : faults.get(path);
    if (fault && fault.kind !== "hold") faults.delete(path);
    if (fault?.kind === "hold") { fired.push(`hold ${path}`); held.push(req.socket); if (!fault.done) { fault.done = true; await fault.then(); } return; }
    if (fault?.kind === "delay") { fired.push(`delay ${path}`); await sleep(fault.ms); }
    const send = () => new Promise((ok, fail) => {
      // uncompressed, so an answer can be rewritten or cut at a byte
      const { "accept-encoding": _compressed, ...headers } = req.headers;
      const out = httpRequest({ host: "127.0.0.1", port: centrePort, path, method: req.method, headers }, (answer) => {
        const parts = [];
        answer.on("data", (c) => parts.push(c));
        answer.on("end", () => ok({ status: answer.statusCode ?? 502, headers: answer.headers, body: Buffer.concat(parts) }));
      });
      out.on("error", fail);
      out.end(body);
    });
    try {
      if (req.method !== "OPTIONS") passed.push(path);
      if (process.env.PEER_E2E_DEBUG && req.method !== "OPTIONS") console.log(`debug: ${Date.now() % 100000} ${req.method} ${path} ${String(body).slice(0, 120)}`);
      if (fault?.kind === "twice") { fired.push(`twice ${path}`); await send(); }
      const answer = await send();
      const headers = { ...answer.headers };
      delete headers["content-length"];
      delete headers["transfer-encoding"];
      // the answer's head goes out and its body never does: a connection closed before any byte of an answer is retried by Chromium on its own, which would
      // not be an answer lost
      if (fault?.kind === "lose") { await fault.then?.(); fired.push(`lose ${path}`); res.writeHead(answer.status, headers); res.flushHeaders(); setTimeout(() => req.socket.destroy(), 50); return; }
      let out = answer.body;
      if (fault?.kind === "rewrite") {
        fired.push(`rewrite ${path}`);
        out = Buffer.from(JSON.stringify(fault.edit(JSON.parse(String(answer.body)))));
        if (process.env.PEER_E2E_DEBUG) console.log(`debug: rewrote ${path}: wall ${JSON.parse(String(answer.body)).wall} -> ${JSON.parse(String(out)).wall}, now ${Date.now()}`);
      }
      res.writeHead(answer.status, headers);
      // the bytes before the cut reach the browser first: a connection closed before any byte of an answer is retried by Chromium on its own
      if (fault?.kind === "cutKill") { fired.push(`cutKill ${path}`); res.write(out.subarray(0, Math.floor(fault.fraction * out.length))); await sleep(fault.waitMs); await fault.then(); req.socket.destroy(); return; }
      if (fault?.kind === "cut") { fired.push(`cut ${path}`); res.write(out.subarray(0, fault.after), () => setTimeout(() => req.socket.destroy(), 50)); return; }
      res.end(out);
    } catch { req.socket.destroy(); }
  });
});
const proxyPort = await new Promise((ok) => proxy.listen(0, "127.0.0.1", () => ok(proxy.address().port)));
const hubUrl = `http://127.0.0.1:${proxyPort}`;

// ── the browser version ───────────────────────────────────────────────────────────────────────────────────────────────
let browser;
try { browser = await playwright.chromium.launch(); } catch (error) {
  console.log(`SKIP  the browser could not be started: ${String(error.message).split("\n")[0]}`);
  stopAll(); proxy.close();
  process.exit(2);
}
const context = await browser.newContext({ locale: "zh-TW", timezoneId: "UTC" });
// every worker the page starts is kept (to kill it), and a killed tab's page never sends "save now" (crashReopen.mjs)
await context.addInitScript(() => {
  globalThis.__workers = [];
  globalThis.__noFlush = false;
  const Original = globalThis.Worker;
  globalThis.Worker = class extends Original {
    constructor(...a) { super(...a); globalThis.__workers.push(this); }
    postMessage(message, ...rest) { if (globalThis.__noFlush && message && message.t === "flush") return undefined; return super.postMessage(message, ...rest); }
  };
});
let page;
/** The device's backend, as the page calls it (through the fetch bridge to the worker). */
const device = (path, { method = "GET", body } = {}) => page.evaluate(async ({ path, method, body }) => {
  const res = await fetch(path, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}, { path, method, body });
const openTab = async () => {
  if (process.env.PEER_E2E_DEBUG) console.log(`debug: ${Date.now() % 100000} open a tab`);
  page = await context.newPage();
  page.on("pageerror", (e) => console.log(`page error: ${String(e).slice(0, 200)}`));
  await page.goto(site.base);
  return until(async () => (await device("/api/browser-app/state")).status === 200, 120_000);
};
/** Kill the tab: the worker ends at once, and nothing the page does on a normal close happens. */
const killTab = async () => {
  const n = await page.evaluate(() => { globalThis.__noFlush = true; for (const w of globalThis.__workers) w.terminate(); return globalThis.__workers.length; }).catch((e) => `failed: ${e}`);
  if (process.env.PEER_E2E_DEBUG) console.log(`debug: ${Date.now() % 100000} killed ${n} worker(s)`);
  await page.close({ runBeforeUnload: false }).catch(() => undefined);
};
const make = async (where, title) => {
  const res = where === "centre"
    ? await phone.call("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n${randomUUID()}` } })
    : await device("/api/nodes", { method: "POST", body: { title, markdown: `${title}\n\n${randomUUID()}` } });
  if (res.status >= 300) throw new Error(`${where} could not write: ${res.status} ${res.text}`);
  return res.json.id ?? res.json.node?.id;
};
const onCentre = async (id) => (await phone.call(`/api/nodes/${id}`)).status === 200;
const onDevice = async (id) => (await device(`/api/nodes/${id}`)).status === 200;
const syncNow = () => device("/api/peer/hub/exchange", { method: "POST" });

try {
  check("the browser version starts", await openTab());
  // the first open, and the join screen there: this build is one of the owner's devices; it waits for the server's notes and makes nothing on its own
  const readiness = await device("/api/snapshot/readiness");
  check("the first open makes nothing on its own (it waits for the server's notes)", readiness.json?.ready === true && readiness.json?.waiting === true, readiness.text);
  check("the join screen is there", (await device("/api/peer/hub")).json?.state === "none");
  check("the jobs with outside effects cannot be moved to the browser", (await device("/api/peer/hub/duty", { method: "POST", body: { here: true } })).status === 404);

  const made = [];
  for (const title of ["第一則", "Second note", "第三則：有內文"]) made.push(await make("centre", title));

  // pairing: the device shows the QR text and six digits; the phone reads the request (a browser), types the digits with the password
  const shown = await device("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "平板的瀏覽器" } });
  check("pairing starts from the browser (a cross-origin call the centre allows)", shown.status === 200 && shown.json?.state === "pairing", shown.text);
  const requestId = new URL(shown.json.qr).searchParams.get("pair");
  const request = await phone.call(`/api/peer/pair/${requestId}`);
  check("the phone sees a device of kind browser", request.json?.kind === "browser" && request.json?.name === "平板的瀏覽器", request.text);
  const confirmed = await phone.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await phone.ticket() } });
  check("the owner confirms on the phone", confirmed.status === 200, confirmed.text);
  faults.set("/api/peer/pair/collect", { kind: "lose" });
  const lost = await device("/api/peer/hub/collect", { method: "POST" });
  check("a lost collect answer is a failure, still pairing", lost.status >= 400 && fired.at(-1) === "lose /api/peer/pair/collect" && (await device("/api/peer/hub")).json?.state === "pairing", lost.text);
  const collected = await device("/api/peer/hub/collect", { method: "POST" });
  check("asking again collects the credential", collected.json?.state === "added", collected.text);

  // the tab killed at a seeded moment while the snapshot streams in: never past its last line, so the join cannot have finished (the cut and the kill below
  // cover the rest); the copy opens again empty and waiting, holding none of the centre's notes
  const fraction = Math.round(seeded() * 980) / 1000, waitMs = Math.floor(seeded() * 1500);
  faults.set("/api/peer/snapshot", { kind: "cutKill", fraction, waitMs, then: killTab });
  await device("/api/peer/hub/join", { method: "POST" }).catch(() => undefined);
  await until(async () => fired.at(-1) === "cutKill /api/peer/snapshot", 120_000);
  check(`the tab opens again after it was killed while the snapshot streamed in (${Math.round(fraction * 100)}% of it, ${waitMs} ms later)`, await openTab());
  const killedMidway = { hub: (await device("/api/peer/hub")).json?.state, readiness: (await device("/api/snapshot/readiness")).json, held: await Promise.all(made.map(onDevice)) };
  check("…it is still added, and waits for the join with nothing held and none of the centre's notes",
    killedMidway.hub === "added" && killedMidway.readiness?.ready === true && killedMidway.readiness?.waiting === true
      && Object.values(killedMidway.readiness?.holds ?? { x: 1 }).every((n) => n === 0) && killedMidway.held.every((x) => !x), JSON.stringify(killedMidway));

  faults.set("/api/peer/snapshot", { kind: "cut", after: 200 });
  const cut = await device("/api/peer/hub/join", { method: "POST" });
  check("a join cut midway fails and leaves the empty copy", cut.status >= 400 && fired.at(-1) === "cut /api/peer/snapshot" && (await device("/api/peer/hub")).json?.state === "added" && (await device("/api/snapshot/readiness")).json?.ready === true, cut.text);

  // the tab is killed after the snapshot was taken in, before the centre heard of the join; the next open finishes the join without a second snapshot
  faults.set("/api/peer/joined", { kind: "hold", then: killTab });
  await device("/api/peer/hub/join", { method: "POST" }).catch(() => undefined);
  await until(async () => fired.at(-1) === "hold /api/peer/joined", 120_000);
  const snapshotsTaken = passed.filter((p) => p === "/api/peer/snapshot").length;
  // the held requests never enter `passed`: a /api/peer/joined after this point is the one that finishes the join
  const sinceHeld = passed.length;
  release("/api/peer/joined");
  check("the tab opens again after it was killed in the middle of the join", await openTab());
  const afterKill = await device("/api/peer/hub");
  check("after the kill the device is still added (the copy holds the credential)", afterKill.json?.state === "added", afterKill.text);
  const joined = await device("/api/peer/hub/join", { method: "POST" });
  // not "the last request": the joined device goes on to ask the centre other things (whether its rooms are open), when it likes
  check("the join finishes by telling the centre the kept cut, without a second snapshot", joined.status === 200 && passed.filter((p) => p === "/api/peer/snapshot").length === snapshotsTaken && passed.slice(sinceHeld).includes("/api/peer/joined"), joined.text);
  check("joined", (await device("/api/peer/hub")).json?.state === "joined");
  const allThere = async () => (await Promise.all(made.map(onDevice))).every(Boolean);
  check("the device holds the centre's notes", await allThere());
  await page.reload();
  await until(async () => (await device("/api/browser-app/state")).status === 200, 120_000);
  check("…still after a reload", await allThere());

  // one 「現在同步」 both ways; the page's requests are answered while the exchange waits for the centre (it does not hold the worker's queue)
  const fromCentre = await make("centre", "寫在伺服器");
  const fromDevice = await make("device", "寫在瀏覽器");
  faults.set("/api/peer/pull", { kind: "delay", ms: 4000 });
  const exchanging = syncNow();
  await until(async () => fired.at(-1) === "delay /api/peer/pull", 30_000);
  const t0 = Date.now();
  const meanwhile = await device(`/api/nodes/${fromDevice}`);
  const waited = Date.now() - t0;
  check("a page request is answered while the exchange waits for the centre", meanwhile.status === 200 && waited < 2000, `${waited} ms`);
  const report = await exchanging;
  check("「現在同步」 goes through", report.status === 200 && report.json?.done === true, report.text);
  check("the centre's note reached the browser, and the browser's the centre", (await onDevice(fromCentre)) && (await onCentre(fromDevice)));

  // the tab is killed after the centre took a step (and its turn code) and before the browser heard the answer: the next open exchanges again
  const beforeKill = await make("device", "關分頁之前寫的");
  faults.set("/api/peer/have", { kind: "lose", then: killTab });
  await syncNow().catch(() => undefined);
  await until(async () => fired.at(-1) === "lose /api/peer/have", 30_000);
  check("the tab opens again after it was killed in the middle of an exchange", await openTab());
  const again = await syncNow();
  check("the exchange after the kill goes through (not taken for a second copy of this device)", again.json?.done === true, again.text);
  check("what was written before the kill reached the centre", await onCentre(beforeKill));

  // the faults of the exchange (batch 9's, through the network): each ends in a refusal or a retry, the device's notes stay as they were, and a normal
  // exchange after it goes through. Only the centre writes here (the push sent twice aside): a write on the device would start the device's own schedule
  // within seconds, and its exchange could meet the fault meant for this one
  const faultCases = [
    ["a pull answer cut midway", "/api/peer/pull", { kind: "cut", after: 200 }],
    ["a push sent twice", "/api/peer/push", { kind: "twice" }],
    ["a bundle whose pages come in reverse order", "/api/peer/pull", { kind: "rewrite", edit: (pages) => (Array.isArray(pages) ? [...pages].reverse() : pages) }],
    ["the centre's clock 11 minutes ahead", "/api/peer/have", { kind: "rewrite", edit: (a) => ({ ...a, wall: a.wall + 11 * 60_000 }) }, "peer_clock_apart"],
    ["the centre's clock 11 minutes behind", "/api/peer/have", { kind: "rewrite", edit: (a) => ({ ...a, wall: a.wall - 11 * 60_000 }) }, "peer_clock_apart"],
  ];
  for (const [what, path, fault, expected] of faultCases) {
    const there = await make("centre", `伺服器：${what}`);
    const here = fault.kind === "twice" ? await make("device", `瀏覽器：${what}`) : null;
    faults.set(path, fault);
    const hit = await syncNow();
    const refused = hit.json?.done === false;
    // a refusal takes nothing in here; a fault the exchange took in its stride (a push sent twice) brings the centre's note in
    const took = await onDevice(there);
    check(`${what}: ${refused ? `refused (${hit.json?.code}), nothing taken in` : "taken"}`, fired.at(-1)?.endsWith(path) && took === !refused && (!expected || hit.json?.code === expected), hit.text);
    const next = await syncNow();
    check(`${what}: the next exchange goes through`, next.json?.done === true && (await onDevice(there)) && (here === null || (await onCentre(here))) && (await device("/api/peer/hub")).json?.sync?.standing === "synced", next.text);
  }

  // by itself: a write on the device reaches the centre once quiet for 5 seconds, with no 「現在同步」
  const byItself = await make("device", "自己送出");
  check("the schedule sends a write by itself within 40 seconds", await until(() => onCentre(byItself), 40_000));
  check("the sync line says synced", (await device("/api/peer/hub")).json?.sync?.standing === "synced");

  // removed on the centre: the device is refused and its notes stay as they were
  const devices = (await phone.call("/api/peer/devices")).json?.devices ?? [];
  const mine = devices.find((d) => d.kind === "browser");
  check("the phone lists the browser among the owner's devices", Boolean(mine), JSON.stringify(devices.map((d) => d.kind)));
  if (mine) {
    await phone.call(`/api/peer/devices/${mine.id}`, { method: "DELETE" });
    const afterRemoval = await make("centre", "移除之後寫在伺服器");
    const fromRemoved = await make("device", "移除之後寫在瀏覽器");
    const refused = await syncNow();
    check("a removed browser is refused", refused.json?.done === false, refused.text);
    check("…nothing is taken either way", !(await onDevice(afterRemoval)) && !(await onCentre(fromRemoved)));
  }
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error).slice(0, 800));
} finally {
  await browser.close().catch(() => undefined);
  proxy.close();
  stopAll();
}
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
