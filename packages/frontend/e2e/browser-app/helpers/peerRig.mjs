// What the end-to-end scripts of the browser version as one of the owner's devices share (peerNode.mjs, stopKeepingForReal.mjs): the server (the backend's
// server.ts, its own process), the owner's phone signed in to it, a proxy between the browser and the server that the script controls, and the browser
// version in Chromium (the build of `node scripts/build-browser.mjs --peer-test`).
//   const rig = await startPeerRig({ script: "peerNode.mjs" });           // exits 2 without that build or a browser
//   await rig.openTab(); await rig.device("/api/peer/hub"); rig.check("what is proved", ok);
//   await rig.finish();                                                  // closes everything and exits 1 when a check failed
// `webDir`: serve both at the server's address, as the server image does: that folder's Astro server (packages/frontend/dist, the browser build already
// copied to its client/own) answers everything but the API, and the browser version is at "/own/" of the same origin.
// `centreDir`: keep the server's database in that folder instead of in memory, so a script may stop it, copy or replace the folder, and start it again.
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const backendDir = resolve(here, "../../../../backend");
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await sleep(250); } return false; };
export const PASSWORD = "a long password for the owner";

export async function startPeerRig({ centreDir, dir = "dist-browser-peer-test", webDir } = {}) {
const dist = resolve(here, "../../..", dir);
if (!existsSync(join(dist, "worker.js"))) { console.log(`SKIP  no build at ${dist}: run node scripts/build-browser.mjs --peer-test`); process.exit(2); }

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail.slice(0, 300)})` : ""}`);
  if (!ok) console.log(`      the proxy's last requests: ${passed.slice(-8).join(" ")}; faults fired: ${fired.slice(-4).join(", ")}`);
  return ok;
};
const authSecret = randomBytes(32).toString("hex"), secretKey = randomBytes(32).toString("hex");

// ── the centre ────────────────────────────────────────────────────────────────────────────────────────────────────────
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
// at one address the proxy's port is needed before the centre starts (it must trust that origin)
const samePort = webDir ? await freePort() : 0;
const webPort = webDir ? await freePort() : 0;
const web = webDir ? spawn(process.execPath, [join(webDir, "server/entry.mjs")], { env: { ...process.env, HOST: "127.0.0.1", PORT: String(webPort) }, stdio: "ignore" }) : null;
const site = webDir ? { base: `http://127.0.0.1:${samePort}/own/`, close: () => web.kill("SIGTERM") } : await serve(dist);
const siteOrigin = new URL(site.base).origin;
// PEER_E2E_CENTRE_PORT: a centre already running (started by hand with CORS_ORIGIN covering this page), to look into a failure without waiting for a new one
const reuse = Number(process.env.PEER_E2E_CENTRE_PORT ?? 0);
const centrePort = reuse || await freePort();
const centreBase = `http://127.0.0.1:${centrePort}`;
const centreLog = [];
const spawnCentre = () => spawn("npx", ["tsx", "src/server.ts"], {
  cwd: backendDir,
  detached: true,
  env: {
    ...process.env, VITEST: "", VITEST_WORKER_ID: "", NODE_DISABLE_COMPILE_CACHE: "1", LOG_LEVEL: "warn",
    ONDEN_PEER_TRANSPORT: "1", ONDEN_PEER_TRANSPORT_UNFINISHED_TEST: "two-process-test",
    NODE_ENV: "development", PORT: String(centrePort), ONDEN_LISTEN_HOST: "127.0.0.1",
    BETTER_AUTH_SECRET: authSecret, ONDEN_SECRET_KEY: secretKey,
    BETTER_AUTH_URL: centreBase, ONDEN_SIGNUP: "first-only",
    // §2.1: the browser version's requests are cross-origin; the centre lists its origin so the browser may read the answers
    CORS_ORIGIN: `${centreBase},${siteOrigin}`,
    ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: centreDir ?? "memory://", DATABASE_URL: "",
  },
});
let centreProc = null;
let centreGone = null;
const startCentre = async () => {
  if (reuse) return;
  centreProc = spawnCentre();
  centreGone = new Promise((ok) => centreProc.once("exit", ok));
  centreProc.stdout.on("data", (d) => centreLog.push(String(d)));
  centreProc.stderr.on("data", (d) => centreLog.push(String(d)));
  if (!(await until(async () => (await fetch(`${centreBase}/health`)).ok, 600_000))) {
    console.log(`FAIL  the centre did not start:\n${centreLog.join("").slice(-3000)}`);
    stopAll();
    process.exit(1);
  }
};
/** Stop the centre and wait until its process (and what npx started) is gone, so its data folder may be read or replaced. */
const stopCentre = async () => {
  try { process.kill(-centreProc.pid, "SIGTERM"); } catch { /* gone */ }
  await centreGone;
  await until(async () => !(await fetch(`${centreBase}/health`).then(() => true, () => false)), 60_000);
};
const stopAll = () => { try { if (centreProc) process.kill(-centreProc.pid, "SIGTERM"); } catch { /* gone */ } site.close(); };
await startCentre();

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
//   drop       the request never reaches the centre and its connection is closed, every time until released
//   hold       the request never reaches the centre, nor does any other of that path until released (`then` runs first): a connection closed with no
//              answer is sent again by Chromium on its own, so the held one is left open instead
//   delay      the request reaches the centre `ms` later
//   twice      the request reaches the centre twice; the browser hears the second answer
//   rewrite    the centre's JSON answer is changed by `edit` before the browser hears it
//   cutKill    the first `fraction` of the answer reaches the browser, then `waitMs` later `then` runs (the script kills the tab there)
const faults = new Map();
/** `cut(match)`: every request whose path `match` takes is closed unanswered and never reaches the server; `cut(null)` mends it. */
let cutOff = null;
const cut = (match) => { cutOff = match; };
/** The connections of held requests, closed when their hold is released. */
const held = [];
const release = (path) => { if (process.env.PEER_E2E_DEBUG) console.log(`debug: ${Date.now() % 100000} release ${path}`); faults.delete(path); for (const socket of held.splice(0)) socket.destroy(); };
const fired = [];
const passed = [];
/** Calls that named a device by its credential and carried a sign-in cookie too (only possible at one address, `webDir`). */
const deviceCallsWithCookie = [];
const proxy = createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const body = Buffer.concat(chunks);
    const path = req.url ?? "";
    if (cutOff?.(path)) { req.socket.destroy(); return; }
    const fault = req.method === "OPTIONS" ? undefined : faults.get(path);
    if (fault && fault.kind !== "hold" && fault.kind !== "drop") faults.delete(path);
    if (fault?.kind === "drop") { fired.push(`drop ${path}`); req.socket.destroy(); return; }
    if (fault?.kind === "hold") { fired.push(`hold ${path}`); held.push(req.socket); if (!fault.done) { fault.done = true; await fault.then(); } return; }
    if (fault?.kind === "delay") { fired.push(`delay ${path}`); await sleep(fault.ms); }
    const send = () => new Promise((ok, fail) => {
      // uncompressed, so an answer can be rewritten or cut at a byte
      const { "accept-encoding": _compressed, ...headers } = req.headers;
      const port = !webPort || /^\/(api\/|health$|\.well-known\/)/.test(path) ? centrePort : webPort;
      const out = httpRequest({ host: "127.0.0.1", port, path, method: req.method, headers }, (answer) => {
        const parts = [];
        answer.on("data", (c) => parts.push(c));
        answer.on("end", () => ok({ status: answer.statusCode ?? 502, headers: answer.headers, body: Buffer.concat(parts) }));
      });
      out.on("error", fail);
      out.end(body);
    });
    try {
      if (req.method !== "OPTIONS") passed.push(path);
      if (req.headers.authorization?.startsWith("Bearer ") && req.headers.cookie) deviceCallsWithCookie.push(path);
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
const proxyPort = await new Promise((ok) => proxy.listen(samePort, "127.0.0.1", () => ok(proxy.address().port)));
const hubUrl = `http://127.0.0.1:${proxyPort}`;

// ── the browser version ───────────────────────────────────────────────────────────────────────────────────────────────
let browser;
try { browser = await playwright.chromium.launch(); } catch (error) {
  console.log(`SKIP  the browser could not be started: ${String(error.message).split("\n")[0]}`);
  stopAll(); proxy.close();
  process.exit(2);
}
let context;
/** A browser profile with nothing stored; the one before is left as it is. */
const newProfile = async () => {
context = await browser.newContext({ locale: "zh-TW", timezoneId: "UTC" });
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
};
await newProfile();
let page;
/** The device's backend, as the page calls it (through the fetch bridge to the worker). */
const device = (path, { method = "GET", body } = {}) => page.evaluate(async ({ path, method, body }) => {
  const res = await fetch(path, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}, { path, method, body });
/** `query`: e.g. "?store=indexeddb", a browser without OPFS. */
const openTab = async (query = "") => {
  if (process.env.PEER_E2E_DEBUG) console.log(`debug: ${Date.now() % 100000} open a tab`);
  page = await context.newPage();
  page.on("pageerror", (e) => console.log(`page error: ${String(e).slice(0, 200)}`));
  await page.goto(`${site.base}${query}`);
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

const finish = async () => {
  await browser.close().catch(() => undefined);
  proxy.close();
  stopAll();
  console.log(failed ? `${failed} check(s) failed` : "all checks passed");
  process.exit(failed ? 1 : 0);
};
return {
  check, finish, phone, hubUrl, site, deviceCallsWithCookie, newProfile, get context() { return context; }, faults, cut, release, fired, passed, device, openTab, killTab, make, onCentre, onDevice,
  startCentre, stopCentre, get page() { return page; },
};
}
