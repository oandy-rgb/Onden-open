#!/usr/bin/env node
// Live editing (experiment) across the three places the owner types: the server's web page, the desktop app's backend and the browser version, all in the one
// room of the server (backend modules/collab/hubForward.ts). The centre is the backend's server.ts, the desktop is packages/desktop/src/serverEntry.mjs, both
// real processes; the browser version is the --local-node build in Chromium, typing in its real editor. The web and desktop "pages" are a few lines of this
// file speaking the routes of /api/collab as the editor does.
//   node scripts/build-browser.mjs --peer-test --local-node   (repo root), then: node e2e/browser-app/collabDeviceThreeWay.mjs [--dir dist-browser-node-test]
// A random story: the three type by turns while the desktop's line to the server is cut, the browser version goes offline, and the browser page is closed and
// opened again. Afterwards the three notes are the same, no word is twice in the note and none is lost: in the note, in the browser version's recovery list
// or in the note's history. COLLAB_THREE_SEED replays a story.
// Exit code 1 when a check fails; 2 when the browser cannot start or there is no --local-node build.
import { fork, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ChangeSet, Text } from "@codemirror/state";
import { serve } from "./serve.mjs";
import { contextOptions, playwright, VIEWPORTS } from "../layout-audit/env.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../../../backend");
const desktopSrc = resolve(backendDir, "../desktop/src");
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const dist = resolve(here, "../..", arg("--dir", "dist-browser-node-test"));
if (!existsSync(join(dist, "worker.js"))) { console.log(`SKIP  no build at ${dist}: run node scripts/build-browser.mjs --peer-test --local-node`); process.exit(2); }

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${String(detail).slice(0, 1500)})` : ""}`);
  return ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 60_000) => {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { const got = await fn(); if (got) return got; } catch (error) { last = error; }
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ""}`);
    await sleep(200);
  }
};
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });

/** A signed-in person's requests to one backend. */
function client(base) {
  const cookies = new Map();
  const cookie = () => [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  const call = async (path, { method = "GET", body, headers = {} } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(cookies.size ? { cookie: cookie() } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(path.startsWith("/api/auth/") ? { origin: base } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const at = pair.indexOf("="); cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  };
  return { base, call, cookie };
}

/** One editor of one note, as the page's session holds it: the room's text and what it sent that the room has not given back. */
class Page {
  constructor(who, note) { this.who = who; this.note = note; this.abort = new AbortController(); this.ended = false; this.pending = null; }
  path(tail) { return `/api/collab/notes/${this.note}${tail}`; }
  post(tail, body, headers = {}) { return this.who.call(this.path(tail), { method: "POST", body, headers }); }
  async join() {
    const res = await this.post("/join", { engines: [] });
    if (res.status !== 200) return false;
    this.clientId = res.json.client_id; this.version = res.json.version; this.doc = Text.of(res.json.doc.split("\n"));
    const stream = await fetch(`${this.who.base}${this.path(`/stream?client_id=${this.clientId}&since=${this.version}`)}`, { headers: { cookie: this.who.cookie() }, signal: this.abort.signal });
    if (!stream.ok) return false;
    void this.read(stream.body.getReader()).catch(() => {}).finally(() => { this.ended = true; });
    return true;
  }
  async read(reader) {
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      text += decoder.decode(value, { stream: true });
      for (let end = text.indexOf("\n\n"); end >= 0; end = text.indexOf("\n\n")) {
        const data = /^data: (.*)$/m.exec(text.slice(0, end))?.[1];
        text = text.slice(end + 2);
        if (data) this.take(JSON.parse(data));
      }
    }
  }
  take(frame) {
    if (frame.kind === "heartbeat") void this.post("/cursor", { client_id: this.clientId }).catch(() => {});
    if (frame.kind !== "updates") return;
    frame.updates.forEach((u, i) => {
      if (frame.from + i < this.version) return;
      const change = ChangeSet.fromJSON(u.changes);
      this.doc = change.apply(this.doc);
      this.version++;
      this.pending = u.client_id === this.clientId ? null : this.pending?.map(change) ?? null;
    });
  }
  /** Types `words` at the end; false when the room did not give them back (the page hands them back). */
  async type(words) {
    const change = ChangeSet.of({ from: this.doc.length, insert: words }, this.doc.length);
    this.pending = change;
    const res = await this.post("/updates", { client_id: this.clientId, version: this.version, updates: [{ changes: change.toJSON() }] }, { "Idempotency-Key": randomUUID() });
    if (res.status !== 200) return false;
    await until("the room to give the words back", () => this.pending === null || this.ended, 5_000).catch(() => {});
    return this.pending === null;
  }
  handBack() { return this.post("/handback", { client_id: this.clientId, version: this.version, updates: this.pending === null ? [] : [{ changes: this.pending.toJSON() }] }); }
  async leave() { await this.post("/leave", { client_id: this.clientId }).catch(() => {}); this.abort.abort(); }
}

// ── the two backends ──────────────────────────────────────────────────────────────────────────────────────────────────
const site = await serve(dist);
const siteOrigin = new URL(site.base).origin;
const [centrePort, devicePort] = [await freePort(), await freePort()];
const centreBase = `http://127.0.0.1:${centrePort}`;
const deviceBase = `http://127.0.0.1:${devicePort}`;
const both = { ONDEN_REALTIME_COLLAB: "1", ONDEN_PEER_COLLAB: "1" };
const test = { ONDEN_PEER_TRANSPORT: "1", ONDEN_PEER_TRANSPORT_UNFINISHED_TEST: "two-process-test", VITEST: "", VITEST_WORKER_ID: "", NODE_DISABLE_COMPILE_CACHE: "1", LOG_LEVEL: "warn" };
const logs = [];
const children = [];
const started = (proc) => { proc.stdout.on("data", (d) => logs.push(String(d))); proc.stderr.on("data", (d) => logs.push(String(d))); children.push(proc); return proc; };
const tsx = pathToFileURL(createRequire(join(backendDir, "package.json")).resolve("tsx")).href;
started(fork(join(backendDir, "src/server.ts"), [], {
  cwd: backendDir, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"],
  env: {
    ...process.env, ...test, ...both, NODE_ENV: "development", PORT: String(centrePort), ONDEN_LISTEN_HOST: "127.0.0.1",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), ONDEN_SECRET_KEY: randomBytes(32).toString("hex"),
    BETTER_AUTH_URL: centreBase, ONDEN_SIGNUP: "first-only", CORS_ORIGIN: `${centreBase},${siteOrigin}`,
    ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: "memory://", DATABASE_URL: "",
  },
}));
const dir = mkdtempSync(join(tmpdir(), "onden-three-"));
const { backendEnv } = await import(pathToFileURL(join(desktopSrc, "backendProcess.mjs")).href);
const { dataLayout, ensureDataDirs } = await import(pathToFileURL(join(desktopSrc, "dataLayout.mjs")).href);
const layout = dataLayout(join(dir, "userData"));
ensureDataDirs(layout);
Object.assign(process.env, both); // the owner's switch, which backendEnv passes on
const deviceEnv = {
  ...backendEnv({ layout, secrets: { ONDEN_SECRET_KEY: randomBytes(32).toString("hex"), BETTER_AUTH_SECRET: randomBytes(32).toString("hex") }, backendPort: devicePort, origin: deviceBase, timezone: "UTC" }),
  ...test, ONDEN_TEST_DISABLE_PEER_SCHEDULE: "1", TSX_TSCONFIG_PATH: join(backendDir, "tsconfig.json"),
};
started(fork(join(desktopSrc, "serverEntry.mjs"), [join(backendDir, "src")], { cwd: layout.data, env: deviceEnv, execArgv: ["--import", tsx], stdio: ["ignore", "pipe", "pipe", "ipc"] }));

/** The desktop's line to the server, which the story cuts. */
let cut = false;
const proxy = createServer((req, res) => {
  if (cut) return req.socket.destroy();
  const out = httpRequest({ host: "127.0.0.1", port: centrePort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
    res.writeHead(answer.statusCode ?? 502, answer.headers); res.flushHeaders(); answer.pipe(res); answer.on("error", () => res.destroy());
  });
  out.on("error", () => req.socket.destroy());
  res.on("close", () => out.destroy());
  req.pipe(out);
});
const proxyPort = await new Promise((ok) => proxy.listen(0, "127.0.0.1", () => ok(proxy.address().port)));

let browser;
const stopAll = () => {
  for (const p of children) p.kill("SIGTERM");
  proxy.closeAllConnections(); proxy.close(); site.close();
  setTimeout(() => { for (const p of children) p.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); }, 2_000);
};
try {
  await until("both backends", async () => (await fetch(`${centreBase}/health`)).ok && (await fetch(`${deviceBase}/health`)).ok, 600_000);
  const centre = client(centreBase);
  const desktop = client(deviceBase);
  const PASSWORD = "a long password for the owner";
  await centre.call("/api/auth/sign-up/email", { method: "POST", body: { email: "owner@centre.test", password: PASSWORD, name: "owner" } });
  await centre.call("/api/bootstrap");
  await desktop.call("/api/auth/sign-up/email", { method: "POST", body: { email: "owner@device.test", password: PASSWORD, name: "owner" } });
  const made = await centre.call("/api/nodes", { method: "POST", body: { title: "三台一起寫", markdown: "start" } });
  if (made.status >= 300) throw new Error(`no note: ${made.status} ${made.text}`);
  const noteId = made.json.id ?? made.json.node.id;
  const textOn = async (who) => (await who.call(`/api/nodes/${noteId}`)).json?.markdown;
  const ticket = async () => (await centre.call("/api/fresh-proof", { method: "POST", body: { purpose: "admit_node", evidence: { kind: "password", password: PASSWORD } } })).json.ticket;

  const join_ = async (label, device, hubUrl) => {
    const shown = await device("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: label } });
    const requestId = new URL(shown.json.qr).searchParams.get("pair");
    const confirmed = await centre.call(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await ticket() } });
    const collected = await device("/api/peer/hub/collect", { method: "POST" });
    const joined = await device("/api/peer/hub/join", { method: "POST" });
    if (!check(`${label}: paired and joined`, confirmed.status === 200 && collected.json?.state === "added" && joined.status === 200, `${shown.text} ${confirmed.text} ${collected.text} ${joined.text}`)) throw new Error("no join");
  };
  await join_("desktop", (path, options) => desktop.call(path, options), `http://127.0.0.1:${proxyPort}`);

  browser = await playwright.chromium.launch();
  const context = await browser.newContext(contextOptions(VIEWPORTS.find((v) => v.id === "pixel5")));
  await context.addInitScript(() => {
    if (!navigator.storage) return;
    Object.defineProperty(navigator.storage, "persist", { configurable: true, value: async () => true });
    Object.defineProperty(navigator.storage, "persisted", { configurable: true, value: async () => true });
  });
  let page = await context.newPage();
  const inPage = (path, { method = "GET", body } = {}) => page.evaluate(async ({ path, method, body }) => {
    const res = await fetch(path, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text };
  }, { path, method, body });
  await page.goto(site.base);
  // The app is up: a note's editor, or a phone's bottom bar (a phone's first open is the list of notes).
  await page.locator(".cm-content, .mobile-bottom-nav").first().waitFor({ state: "attached", timeout: 180_000 });
  await join_("browser", inPage, centreBase);

  // ── the page of the browser version ──
  const editor = () => page.locator(".md-editor-cm .cm-content").first();
  const openNote = async () => {
    await page.goto(`${site.base}?view=notes&node=${noteId}&lens=editor`);
    await editor().waitFor({ timeout: 180_000 });
  };
  const inRoom = () => until("the browser page to be in the room", async () => (await page.getByText("正在一起編輯", { exact: false }).count()) > 0, 45_000);
  const browserText = async () => (await inPage(`/api/nodes/${noteId}`)).json?.markdown;
  const browserType = async (words) => {
    await editor().click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(words);
  };

  let web = new Page(centre, noteId);
  check("the web page is in the room", await web.join());
  await openNote();
  await inRoom();
  check("the browser version's page is in the server's room (it is told of the others)", true);
  await desktop.call("/api/peer/hub/exchange", { method: "POST" });
  let mine = new Page(desktop, noteId);
  check("the desktop's page is in it too", await mine.join());
  await web.type(" web-first");
  await until("the browser page to show what the web page typed", async () => (await editor().innerText()).includes("web-first"), 10_000);
  check("typing reaches the browser version's page through its worker", true);

  // ── the story ──
  const seed = Number(process.env.COLLAB_THREE_SEED ?? randomBytes(4).readUInt32LE());
  console.log(`      COLLAB_THREE_SEED=${seed}`);
  let state = seed >>> 0;
  const rand = (n) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
  const typed = ["web-first"];
  const story = [];
  let offline = false;
  /** The desktop page that lost its room hands back what it had, waiting out a server it cannot reach, and joins again. */
  const desktopBack = async () => {
    const gone = mine;
    gone.abort.abort();
    cut = false;
    const back = await until("a hand-back to be answered", async () => { const r = await gone.handBack(); return r.status === 200 ? r : null; });
    if (!back.json.stored) check(`a hand-back was stored (seed ${seed})`, false, story.join(", "));
    let next;
    await until("the desktop to join again", async () => { next = new Page(desktop, noteId); return next.join(); });
    mine = next;
  };
  for (let i = 0; i < Number(process.env.COLLAB_THREE_STEPS ?? 30); i++) {
    const word = `w${i}x`;
    switch (rand(8)) {
      case 0: story.push(`web ${word}`); typed.push(word); if (web.ended || !(await web.type(` ${word}`))) throw new Error(`the web page lost its room at ${word}`); break;
      case 1: case 2: story.push(`desktop ${word}`); typed.push(word); if (mine.ended) await desktopBack(); if (!(await mine.type(` ${word}`))) await desktopBack(); break;
      case 3: case 4: story.push(`browser ${word}`); typed.push(word); await browserType(` ${word}`); await sleep(rand(600)); break;
      case 5: story.push("desktop line cut"); cut = true; proxy.closeAllConnections(); break;
      case 6:
        offline = !offline; story.push(offline ? "browser offline" : "browser online");
        await context.setOffline(offline);
        break;
      default:
        story.push("browser page closed and opened again");
        await context.setOffline(false); offline = false;
        await sleep(400); // what is typed is kept at most 300 ms after (draftRoomHold.ts)
        await page.close();
        page = await context.newPage();
        await openNote();
    }
  }
  cut = false;
  await context.setOffline(false);
  await desktopBack();
  // the browser page gives back or keeps what it had by itself: opened once more, then waited for
  await sleep(3_000);
  await openNote();
  // Where a word may be: the note; the browser version's recovery list (typed with no line into a note that changed elsewhere, realtime-collab.md §9.1);
  // the note's version history (a page that did not join edited the same paragraph as the room: the later writer's version is shown, the other is kept).
  // Waited for until every word is somewhere and the three agree: the room writes the note a few seconds after the typing.
  const places = async () => {
    const note = await textOn(centre);
    const recovery = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("onden.lostWrites:")).map((k) => localStorage.getItem(k)).join("\n"));
    const history = ((await centre.call(`/api/nodes/${noteId}/versions?raw=1`)).json ?? []).map((v) => v.markdown).join("\n");
    const out = typed.filter((w) => !note.includes(w));
    return { note, recovered: out.filter((w) => recovery.includes(w)), historic: out.filter((w) => !recovery.includes(w) && history.includes(w)), lost: out.filter((w) => !recovery.includes(w) && !history.includes(w)) };
  };
  const settled = await until("the three notes to be one with no word lost", async () => {
    await desktop.call("/api/peer/hub/exchange", { method: "POST" });
    await inPage("/api/peer/hub/exchange", { method: "POST" });
    const all = [await textOn(centre), await textOn(desktop), await browserText()];
    return all[0] === all[1] && all[1] === all[2] && (await places()).lost.length === 0;
  }, 90_000).catch(() => false);
  await sleep(8_000); // past the room's next write, so that nothing is judged before it
  for (const who of [() => desktop.call("/api/peer/hub/exchange", { method: "POST" }), () => inPage("/api/peer/hub/exchange", { method: "POST" })]) await who();
  const { note, recovered, historic, lost } = await places();
  if (recovered.length) console.log(`      in the browser version's recovery list, not in the note: ${recovered.join(" ")}`);
  if (historic.length) console.log(`      in the note's history, not in the note: ${historic.join(" ")}`);
  const twice = typed.filter((w) => note.split(w).length > 2);
  check("no typed word is twice in the note", twice.length === 0, `seed ${seed} ${twice.join(" ")}\n${note}\n${story.join(", ")}`);
  check("no typed word is lost: each is in the note, the recovery list or the history", lost.length === 0, `seed ${seed} ${lost.join(" ")}\n${note}\n${story.join(", ")}`);
  const same = settled && (await textOn(centre)) === (await textOn(desktop)) && (await textOn(desktop)) === (await browserText());
  check("the server, the desktop and the browser version hold the same note", same,
    `seed ${seed}\nserver: ${await textOn(centre)}\ndesktop: ${await textOn(desktop)}\nbrowser: ${await browserText()}\n${story.join(", ")}`);
  await web.leave();
  await mine.leave();
} catch (error) {
  check("the run finished", false, `${String(error?.stack ?? error)}\n${logs.join("").split("\n").slice(-20).join("\n")}`);
} finally {
  await browser?.close().catch(() => {});
  stopAll();
}
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exitCode = failed ? 1 : 0;
