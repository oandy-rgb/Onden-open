#!/usr/bin/env node
// The browser version as one of the owner's devices WITH accounts and members (lib/hostCapabilities.ts "localNode";
// docs/architecture/proposals/local-node-account-mode-2026-12-07.md, phone-pglite-node-2026-11-30.md §6 step 5), end to end on a phone's window:
// a centre (the backend's server.ts, its own process, in-memory PGlite) and the browser version in Chromium with Pixel 5's window and touch (an
// emulation, not a phone), built with `node scripts/build-browser.mjs --peer-test --local-node`.
//   node scripts/build-browser.mjs --peer-test --local-node   (repo root), then: node e2e/browser-app/localNodeAccount.mjs [--dir dist-browser-node-test] [--shots <folder>]
// What is proved (each a PASS/FAIL line):
//   before joining, the page is the trial (control: its own copy runs sql.js, so the probe below can see it); after joining and reopening it is a
//   device: no sql.js worker started and no sql.js file fetched; the account menu has 「登出」 and the members screen lists the owner from the server
//   (the people came with the notes); typing in a note saves it here (the backend in this browser answers, no queue) and the save line says
//   「還沒送到伺服器與其他裝置」; with no 「現在同步」 the text reaches the server by itself and the line says it was sent; with the network off
//   typing still saves here, the line says it is not sent, and once the network is back it reaches the server. The account menu shows the server's person and
//   address; the members screen links to the server's page for inviting and removing; signing out deletes nothing and the page stays signed out until the
//   person goes back (no password: the screen says signing out is no lock). A browser that does not promise to keep this site's data (persist() refused,
//   or no answer) is no device: the page says it is only for use online and links to the server's own page, and offers nothing to edit, online or not.
//   The line says how many changes are not
//   sent (the backend's count, GET /api/peer/hub `sync.unsent`), and the count is 0 once they reached the server.
//   Step 5b (save confirmation): with the network off a setting (Settings › 語言與時間 › 一天從幾點開始, an online-only write) still
//   changes on this device; a save this device's backend refuses keeps what was typed in this browser (the recovery list), with no
//   「無法儲存到此裝置」 notice; and the save line says 「已存在這台」 only when the browser promised to keep this site's data.
// Exit code 1 when a check fails; 2 when the browser cannot start or the build is not the --local-node one.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { accountOpener, openAccountAnyWidth } from "./helpers/phoneShell.mjs";
import { contextOptions, playwright, VIEWPORTS } from "../layout-audit/env.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(here, "../../../backend");
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const dist = resolve(here, "../..", arg("--dir", "dist-browser-node-test"));
const shots = arg("--shots", null);
if (shots) mkdirSync(shots, { recursive: true });
if (!existsSync(join(dist, "worker.js"))) { console.log(`SKIP  no build at ${dist}: run node scripts/build-browser.mjs --peer-test --local-node`); process.exit(2); }

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${String(detail).slice(0, 300)})` : ""}`);
  return ok;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await sleep(300); } return false; };

// ── the centre ────────────────────────────────────────────────────────────────────────────────────────────────────────
const freePort = () => new Promise((ok) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const PASSWORD = "a long password for the owner";
const OWNER_NAME = "王小明";
// The network, cut for real: while `cut`, the page's host and the server both drop every connection, the Service Worker's and the backend
// worker's included (context.setOffline does not reach those the way a dead network does, and the browser still says it is online).
let cut = false;
const site = await serve(dist, { handle: async (request) => { if (cut) request.socket.destroy(); return cut; } });
const siteOrigin = new URL(site.base).origin;
const centrePort = await freePort();
const serverPort = await freePort();
const centreBase = `http://127.0.0.1:${centrePort}`;
const links = new Set();
const relay = createTcpServer((from) => {
  if (cut) { from.destroy(); return; }
  const to = connect(serverPort, "127.0.0.1");
  for (const [socket, other] of [[from, to], [to, from]]) {
    links.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => { links.delete(socket); other.destroy(); });
    socket.pipe(other);
  }
});
await new Promise((ok) => relay.listen(centrePort, "127.0.0.1", ok));
const setCut = (value) => { cut = value; if (value) for (const socket of links) socket.destroy(); };
const centreLog = [];
// its own process group: stopping it stops the server under npx too (killing npx alone left the server running)
const centreProc = spawn("npx", ["tsx", "src/server.ts"], {
  cwd: backendDir, detached: true,
  env: {
    ...process.env, VITEST: "", VITEST_WORKER_ID: "", NODE_DISABLE_COMPILE_CACHE: "1", LOG_LEVEL: "warn",
    ONDEN_PEER_TRANSPORT: "1", ONDEN_PEER_TRANSPORT_UNFINISHED_TEST: "two-process-test",
    NODE_ENV: "development", PORT: String(serverPort), ONDEN_LISTEN_HOST: "127.0.0.1",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), ONDEN_SECRET_KEY: randomBytes(32).toString("hex"),
    BETTER_AUTH_URL: centreBase, ONDEN_SIGNUP: "first-only",
    CORS_ORIGIN: `${centreBase},${siteOrigin}`,
    ONDEN_DB_DRIVER: "pglite", ONDEN_PGLITE_DIR: "memory://", DATABASE_URL: "",
  },
});
centreProc.stdout.on("data", (d) => centreLog.push(String(d)));
centreProc.stderr.on("data", (d) => centreLog.push(String(d)));
const stopAll = () => { try { process.kill(-centreProc.pid, "SIGTERM"); } catch { /* gone */ } setCut(true); relay.close(); site.close(); };
if (!(await until(async () => (await fetch(`${centreBase}/health`)).ok, 600_000))) {
  console.log(`FAIL  the centre did not start:\n${centreLog.join("").slice(-3000)}`);
  stopAll();
  process.exit(1);
}

/** The owner's phone, signed in to the centre (keeps the cookie). */
const cookies = new Map();
async function centre(path, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(`${centreBase}${path}`, {
    method,
    headers: { ...(cookies.size ? { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; ") } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(path.startsWith("/api/auth/") ? { origin: centreBase } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  for (const c of res.headers.getSetCookie()) { const [pair] = c.split(";"); const at = pair.indexOf("="); cookies.set(pair.slice(0, at), pair.slice(at + 1)); }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}
await centre("/api/auth/sign-up/email", { method: "POST", body: { email: "owner@centre.test", password: PASSWORD, name: OWNER_NAME } });
await centre("/api/bootstrap");
const ticket = async () => (await centre("/api/fresh-proof", { method: "POST", body: { purpose: "admit_node", evidence: { kind: "password", password: PASSWORD } } })).json.ticket;
const made = await centre("/api/nodes", { method: "POST", body: { title: "從伺服器來的筆記", markdown: "這一則先寫在伺服器上。" } });
const noteId = made.json?.id ?? made.json?.node?.id;
const centreText = async (id = noteId) => (await centre(`/api/nodes/${id}`)).json?.markdown ?? "";
// never opened on the device while there is a network
const unopened = await centre("/api/nodes", { method: "POST", body: { title: "沒開過的筆記", markdown: "這一則在這台從來沒打開過。" } });
const unopenedId = unopened.json?.id ?? unopened.json?.node?.id;

// ── the browser version on a phone's window ───────────────────────────────────────────────────────────────────────────
let browser;
try { browser = await playwright.chromium.launch(); } catch (error) {
  console.log(`SKIP  the browser could not be started: ${String(error.message).split("\n")[0]}`);
  stopAll();
  process.exit(2);
}
const vp = VIEWPORTS.find((v) => v.id === "pixel5");
const context = await browser.newContext(contextOptions(vp));
// every worker the page starts, by its address (the local copy's is lib/localDbWorker; the backend's is worker.js)
await context.addInitScript(() => {
  // the browser's promise to keep this site's data (navigator.storage.persist): granted here, so the joined page is a device; the last checks open a
  // page that is refused it, and one whose browser cannot say (browserApp/hostKind.ts pageFor). Headless Chromium's own answer is not what is tested.
  if (navigator.storage) {
    Object.defineProperty(navigator.storage, "persist", { configurable: true, value: async () => true });
    Object.defineProperty(navigator.storage, "persisted", { configurable: true, value: async () => true });
  }
  globalThis.__workerUrls = [];
  const Original = globalThis.Worker;
  globalThis.Worker = class extends Original { constructor(url, ...rest) { super(url, ...rest); globalThis.__workerUrls.push(String(url)); } };
  // every error toast or alert the page shows, by its words (a toast leaves after a while)
  globalThis.__alerts = [];
  addEventListener("DOMContentLoaded", () => new MutationObserver(() => {
    for (const el of document.querySelectorAll("[role=alert], .toast--error")) {
      const text = el.textContent?.trim();
      if (text && !globalThis.__alerts.includes(text)) globalThis.__alerts.push(text);
    }
  }).observe(document.body, { childList: true, subtree: true, characterData: true }));
});
let page;
let fetched = [];
const device = (path, { method = "GET", body } = {}) => page.evaluate(async ({ path, method, body }) => {
  const res = await fetch(path, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}, { path, method, body });
const sqlJsSeen = async () => {
  const workers = await page.evaluate(() => globalThis.__workerUrls.slice());
  return { workers: workers.filter((u) => /localDbWorker/.test(u)), files: fetched.filter((u) => /sql-wasm|localDbWorker/.test(u)) };
};
// The account opens from 「更多」 on a phone, from the top bar's avatar on a computer (helpers/phoneShell.mjs).
const TASKS = () => `${site.base}?view=tasks`;
const NOTE = () => `${site.base}?view=notes&node=${noteId}&lens=editor`;
const chip = () => accountOpener(page);
const openPage = async (url = TASKS()) => {
  fetched = [];
  await page.goto(url);
  if (url === TASKS()) await chip().waitFor({ timeout: 180_000 });
  else await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 180_000 });
};
const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${name}.png`) }); };
/** The save line in the account menu (components/SyncStatus.tsx; its words are its aria-label). */
const saveLine = async () => {
  // to the tasks page inside the app (no reload: the line is read as it is now), the account menu there, and back
  if (!(await chip().isVisible().catch(() => false))) {
    // the bottom bar hides while the note's text has the focus (the keyboard is up on a phone)
    await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
    await page.getByRole("navigation", { name: "主要" }).getByText("日程", { exact: true }).click();
  }
  await chip().waitFor({ timeout: 15_000 });
  await openAccountAnyWidth(page);
  const dialog = page.locator(".account-dialog");
  await dialog.waitFor({ timeout: 10_000 });
  const line = await dialog.locator(".sync-status").first().getAttribute("aria-label").catch(() => null);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5_000 }).catch(() => {});
  return line ?? "";
};

try {
  page = await context.newPage();
  page.on("request", (r) => fetched.push(r.url()));
  page.on("pageerror", (e) => console.log(`page error: ${String(e).slice(0, 200)}`));
  if (process.env.NODE_E2E_DEBUG) page.on("console", (m) => console.log(`console: ${m.text().slice(0, 200)}`));
  await openPage();
  const trial = await sqlJsSeen();
  check("control: before joining the page is the trial, and its own copy runs sql.js (the probe sees it)", trial.workers.length > 0 || trial.files.length > 0, JSON.stringify(trial));

  // pairing and joining, as the join screen calls them (the owner's phone confirms on the centre)
  const shown = await device("/api/peer/hub/pair", { method: "POST", body: { hubUrl: centreBase, name: "手機的瀏覽器" } });
  const requestId = new URL(shown.json.qr).searchParams.get("pair");
  const confirmed = await centre(`/api/peer/pair/${requestId}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await ticket() } });
  const collected = await device("/api/peer/hub/collect", { method: "POST" });
  const joined = await device("/api/peer/hub/join", { method: "POST" });
  check("paired and joined", confirmed.status === 200 && collected.json?.state === "added" && joined.status === 200, `${confirmed.text} ${collected.text} ${joined.text}`.slice(0, 300));

  // reopened: one of the owner's devices now
  await openPage(NOTE());
  await sleep(3_000);
  const node = await sqlJsSeen();
  check("after joining the page starts no sql.js worker and fetches no sql.js file", node.workers.length === 0 && node.files.length === 0, JSON.stringify(node));
  check("…and asked no membership check (there is no page copy to check)", !fetched.some((u) => u.includes("/api/sync/membership")));
  await shot("1-note-open");

  // accounts and members: the screens are there, and the people are the server's
  await openPage(TASKS());
  await openAccountAnyWidth(page);
  const dialog = page.locator(".account-dialog");
  await dialog.waitFor({ timeout: 10_000 });
  await shot("2-account-menu");
  check("the account menu offers 「登出」", (await dialog.getByText("登出", { exact: true }).count()) > 0);
  // that part of the menu is loaded only on a device page, and the name is read from the people: a moment after the menu opens
  let identity = "";
  const named = await until(async () => {
    identity = (await dialog.locator(".account-identity").innerText().catch(() => "")).replace(/\s+/g, " ");
    return identity.includes(OWNER_NAME) && identity.includes(new URL(centreBase).host);
  }, 15_000);
  check("…and shows the server's person and the server's address, not this browser's own sign-in", named && !identity.includes("this-browser"), identity);
  const membersButton = dialog.getByRole("button", { name: "空間與成員" });
  const hasMembers = (await membersButton.count()) > 0;
  if (hasMembers) await membersButton.first().click();
  const ownerListed = hasMembers && await until(async () => (await page.getByText(OWNER_NAME).count()) > 0, 15_000);
  await shot("3-members");
  check("the members screen lists the owner as the server knows them", ownerListed, hasMembers ? "" : "no 「空間與成員」 button");
  check("…and sends inviting and removing people to the server's page (a link to it, no invite here)",
    (await page.locator(`a[href="${centreBase}"]`).count()) > 0 && (await page.getByText("邀請成員", { exact: false }).count()) === 0 && (await page.getByText("邀請一個人", { exact: false }).count()) === 0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // Settings › My devices on a device: the server's list (this device is on it); removing one asks for the owner's password of the server. Only looked at
  // and cancelled here: removing a device is checked against the server in peerOwnerDevicesForDevice.integration.test.ts
  await openPage(TASKS());
  await openAccountAnyWidth(page);
  await page.locator(".account-dialog .sync-status").first().click();
  const listed = await until(async () => (await page.locator(".my-devices-name", { hasText: "手機的瀏覽器" }).count()) > 0, 30_000);
  check("Settings › My devices lists the server's devices, this one included", listed);
  if (listed) {
    await page.getByRole("button", { name: "移除這台…" }).first().scrollIntoViewIfNeeded();
    await page.getByRole("button", { name: "移除這台…" }).first().click();
    const confirmRemove = page.getByRole("button", { name: "移除", exact: true });
    if (await until(() => confirmRemove.isVisible(), 10_000)) await confirmRemove.click();
    const asksPassword = await until(async () => (await page.getByLabel("密碼").count()) > 0, 10_000);
    await shot("3b-remove-asks-password");
    check("…removing one asks for the owner's password of the server", asksPassword);
    await page.getByRole("button", { name: "取消" }).last().click().catch(() => undefined);
  }
  await openPage(NOTE());

  // typing saves here; the line says it is not sent yet; the schedule sends it by itself
  const editor = page.locator(".md-editor-cm .cm-content").first();
  await editor.waitFor({ timeout: 30_000 });
  const typed = `手機上打的字${Date.now()}`;
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(` ${typed}`);
  const keptHere = await until(async () => ((await device(`/api/nodes/${noteId}`)).json?.markdown ?? "").includes(typed), 20_000);
  check("typing in the note saves it in this browser's backend", keptHere);
  const unsentNow = (await device("/api/peer/hub")).json?.sync?.unsent;
  const notSentLine = await saveLine();
  await page.goBack();
  await shot("4-not-sent");
  check("right after, the save line says it is not on the server and other devices yet", notSentLine.includes("還沒送到伺服器與其他裝置"), notSentLine);
  check("…the backend counts what is not sent (GET /api/peer/hub sync.unsent > 0), or the exchange already went through", typeof unsentNow === "number", String(unsentNow));
  // the page asks its backend half a second after a write, so the number follows the words a moment later (or the exchange already sent it)
  let counted = notSentLine;
  const saysHowMany = await until(async () => { counted = await saveLine(); return /還有 \d+ 項修改沒送到伺服器/.test(counted) || (await device("/api/peer/hub")).json?.sync?.unsent === 0; }, 6_000);
  check("…and the line says how many when the backend counts some", saysHowMany, counted);
  const reached = await until(async () => (await centreText()).includes(typed), 45_000);
  check("with no 「現在同步」 the change reaches the server by itself (an exchange after the save)", reached);
  // 「已存在這台，也送到伺服器了」 only with the browser's promise to keep this site's data (lib/hostCapabilities.ts "keepsSavesHere");
  // without it 「已送到伺服器了；這個瀏覽器沒答應保留自己的這份」. Which one this browser gave is printed, both are checked.
  const persisted = await page.evaluate(() => navigator.storage?.persisted?.() ?? null).catch(() => null);
  console.log(`      this browser's answer to persist(): ${persisted}`);
  check(persisted ? "with the promise the line says it is kept here" : "without the promise the line never says 「已存在這台」",
    persisted ? notSentLine.startsWith("已存在這台") : !notSentLine.includes("已存在這台"), notSentLine);
  const sentLine = await until(async () => (await saveLine()).includes("送到伺服器了"), 30_000);
  await shot("5-sent");
  check("then the save line says it was sent", sentLine, await saveLine());
  check("…and the backend counts nothing not sent", (await device("/api/peer/hub")).json?.sync?.unsent === 0, (await device("/api/peer/hub")).text);
  const alerts = await page.evaluate(() => globalThis.__alerts.slice());
  check("no 「無法儲存」 or 「本機副本」 error was shown for a save the device took", !alerts.some((a) => /無法儲存|本機副本|could not be saved|local copy/i.test(a)), JSON.stringify(alerts));

  // the network off: the app opens again from what is kept on this device (lib/keptProgram.ts), what is typed is saved here and
  // not sent, and a page not opened before in this visit (the tasks page, for the save line) loads too; back on: sent.
  const keptProgram = () => page.evaluate(() => new Promise((resolve) => {
    const worker = navigator.serviceWorker.controller;
    if (!worker) return resolve(null);
    const channel = new MessageChannel();
    channel.port1.onmessage = (m) => resolve(m.data.state);
    worker.postMessage({ type: "onden-program", ask: "status" }, [channel.port2]);
  }));
  check("the program is kept on this device", await until(async () => (await keptProgram()) === "ready", 240_000));
  await openPage(NOTE());
  await context.setOffline(true);
  await openPage(NOTE());
  const offline = `斷網時打的字${Date.now()}`;
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(` ${offline}`);
  check("with the network off the app opens again and typing still saves here", await until(async () => ((await device(`/api/nodes/${noteId}`)).json?.markdown ?? "").includes(offline), 20_000));
  const offlineLine = await saveLine();
  await shot("6-offline");
  // Two right wordings (src/browserApp/nodeLine.ts): before and after the page has counted what waits.
  check("…and the save line says it is not sent", /連不上伺服器|沒送到伺服器與其他裝置/.test(offlineLine), offlineLine);
  check("…and nothing says a part cannot be used offline yet", (await page.getByText("離線時還不能用", { exact: false }).count()) === 0);
  const offlineHub = await device("/api/peer/hub");
  check("…and the backend counts it as not sent", offlineHub.json?.sync?.unsent > 0, offlineHub.text);
  await context.setOffline(false);
  check("once the network is back it reaches the server", await until(async () => (await centreText()).includes(offline), 120_000));

  // the network really cut (the browser still says it is online): reload, open a note never opened here, type, close the tab, open
  // again; back on, the server has it once
  setCut(true);
  await openPage(NOTE());
  const UNOPENED = `${site.base}?view=notes&node=${unopenedId}&lens=editor`;
  await openPage(UNOPENED);
  check("with the network cut a note never opened here opens with its text", await until(async () => (await editor.innerText()).includes("從來沒打開過"), 30_000));
  const cutTyped = `切斷網路時打的字${Date.now()}`;
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(` ${cutTyped}`);
  check("…typing in it saves here", await until(async () => (await device(`/api/nodes/${unopenedId}`)).json?.markdown?.includes(cutTyped), 20_000));
  await page.close();
  page = await context.newPage();
  page.on("request", (r) => fetched.push(r.url()));
  page.on("pageerror", (e) => console.log(`page error: ${String(e).slice(0, 200)}`));
  await openPage(UNOPENED);
  const reopened = page.locator(".md-editor-cm .cm-content").first(); // `editor` belonged to the closed tab
  check("…the tab closed and opened again with no network, the text is there", await until(async () => (await reopened.innerText()).includes(cutTyped), 30_000));
  check("…and nothing says a part cannot be used offline yet", (await page.getByText("離線時還不能用", { exact: false }).count()) === 0);
  setCut(false);
  const times = async () => (await centreText(unopenedId)).split(cutTyped).length - 1;
  // opened again: the start is an exchange of its own. A page left open waits out its backoff first (services/peerSchedule.ts, up to 30 minutes).
  await openPage(UNOPENED);
  check("back on and opened again, it reaches the server", await until(async () => (await times()) > 0, 90_000));
  check("…and the backend counts nothing not sent", await until(async () => (await device("/api/peer/hub")).json?.sync?.unsent === 0, 60_000), (await device("/api/peer/hub")).text);
  await openPage(UNOPENED);
  await sleep(10_000);
  check("…exactly once, on the server and here", (await times()) === 1 && ((await device(`/api/nodes/${unopenedId}`)).json?.markdown ?? "").split(cutTyped).length === 2, await centreText(unopenedId));

  // signing out: nothing on this device is deleted; the page stays signed out until the person goes back (it says that is no lock)
  await openPage(TASKS());
  await openAccountAnyWidth(page);
  await page.locator(".account-dialog").getByText("登出", { exact: true }).click();
  // with something not sent the menu asks first (「同步後登出」); with nothing it signs out at once
  const syncFirst = page.getByRole("button", { name: "同步後登出" });
  await until(async () => {
    if (await syncFirst.isVisible().catch(() => false)) { await syncFirst.click(); return true; }
    return (await page.getByRole("heading", { name: "你已登出" }).count()) > 0;
  }, 20_000);
  const signedOut = await until(async () => (await page.getByRole("heading", { name: "你已登出" }).count()) > 0, 60_000);
  await shot("9-signed-out");
  check("signing out shows 「你已登出」 and says the notes stay on this device", signedOut && (await page.getByText("沒有刪掉", { exact: false }).count()) > 0);
  check("…and the notes are still in this browser's backend", ((await device(`/api/nodes/${noteId}`)).json?.markdown ?? "").includes(offline));
  await page.reload();
  check("…it stays signed out after a reload (the backend signs in by itself, the page does not go on)", await until(async () => (await page.getByRole("heading", { name: "你已登出" }).count()) > 0, 120_000));
  check("…and it says signing out is no lock (going back needs no password)", (await page.getByText("登出不是上鎖", { exact: false }).count()) > 0);
  await page.getByRole("button", { name: "回到筆記" }).click();
  check("going back opens the notes as they were", await until(async () => (await chip().isVisible().catch(() => false)) || (await page.locator(".md-editor-cm").count()) > 0, 60_000));

  // a setting that needs "a connection" (an online-only write) changes on this device with the network off. The screen is opened
  // first (its code is fetched from the network the first time: that is the app's files, not the notes), then the network goes.
  await openPage(TASKS());
  await openAccountAnyWidth(page);
  await page.locator(".account-dialog").getByRole("button", { name: "設定", exact: true }).first().click();
  await page.locator('[data-tab="language"]').first().click(); // 「語言與時間」: the day's start is under 日期與時間 there
  const dayStart = page.locator('select[aria-label="一天從幾點開始"]').first();
  await dayStart.waitFor({ timeout: 15_000 });
  await context.setOffline(true);
  await sleep(1_000);
  const enabled = await dayStart.isEnabled();
  check("with the network off the setting is not held back as 「需要連線」", enabled && (await page.getByText("連上線才能更改時間設定。").count()) === 0);
  if (enabled) await dayStart.selectOption("3");
  // Before 03:00 the new hour moves 「今天」 back a day, so the app asks first (lib/workspaceClock): answer yes.
  const asked = page.getByRole("button", { name: "更改", exact: true });
  const dayStartHour = async () => (await device("/api/bootstrap?bodies=none")).json?.workspace?.day_start_hour;
  check("…and changing it saves on this device", await until(async () => {
    if (await asked.isVisible()) await asked.click();
    return (await dayStartHour()) === 3;
  }, 15_000), String(await dayStartHour()));
  await shot("7-offline-setting");
  await context.setOffline(false);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");

  // a save this device's backend refuses: what was typed stays in this browser
  const refusedNote = await device("/api/nodes", { method: "POST", body: { title: "會被拒絕的筆記", markdown: "原本的字" } });
  const refusedNoteId = refusedNote.json?.id ?? refusedNote.json?.node?.id;
  // opened by its id right away: the reload replays the logged create (it is in no saved copy yet), and the replay makes it under the
  // same id (browser/journal.ts withCallerId; it was a new id, so the page's id was not found)
  await page.goto(`${site.base}?view=notes&node=${refusedNoteId}&lens=editor`);
  const refusedEditor = page.locator(".md-editor-cm .cm-content").first();
  check("a note made here with no id opens by the id it was answered with after a reload", await refusedEditor.waitFor({ timeout: 60_000 }).then(() => true, () => false), page.url());
  check("…and this device's backend still has it under that id", (await device(`/api/nodes/${refusedNoteId}`)).status === 200);
  // a save of it reaches this device's backend and is answered at once (not held: it once went unanswered for 45 s)
  const patchedAt = Date.now();
  const patched = await device(`/api/nodes/${refusedNoteId}`, { method: "PATCH", body: { markdown: "原本的字" } });
  check("…and a save of it is answered by this device's backend within seconds", patched.status === 200 && Date.now() - patchedAt < 10_000, `${patched.status} in ${Date.now() - patchedAt} ms`);
  // this device's backend refuses the saves of this note (403), at the page's own door to it (the fetch the app calls): a refusal is a
  // refusal whatever its reason, and the app takes it the same way
  const refusedText = `被拒絕的字${Date.now()}`;
  await page.evaluate(async (marker) => {
    const inner = window.fetch;
    const realHeaders = (await inner(new URL("/api/me", location.origin).href)).headers;
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      // the refusal carries this backend's own headers (its build and protocol: without them the page would take it for an older server)
      if (method === "PATCH" && url.includes("/api/nodes/") && String(init?.body ?? "").includes(marker)) {
        return Promise.resolve(new Response(JSON.stringify({ error: "forbidden" }), { status: 403, headers: realHeaders }));
      }
      return inner(input, init);
    };
  }, refusedText);
  await refusedEditor.click();
  await page.keyboard.press("End");
  await page.keyboard.type(` ${refusedText}`);
  const typedAt = Date.now();
  // the refusal is what to wait for: what was typed is in this browser's storage from the moment it is sent, answered or not
  const told = await until(() => page.evaluate(() => globalThis.__alerts.some((a) => a.includes("輸入已保留"))), 45_000);
  const keptInBrowser = await page.evaluate((text) => Object.keys(localStorage).some((key) => (localStorage.getItem(key) ?? "").includes(text)), refusedText);
  await shot("8-refused-kept");
  check("a save this device refused keeps what was typed in this browser's storage (the recovery list)", keptInBrowser, `${Math.round((Date.now() - typedAt) / 1000)} s after typing`);
  const refusedAlerts = await page.evaluate(() => globalThis.__alerts.slice());
  check("…the recovery panel says the change was not accepted and the input is kept", told, JSON.stringify(refusedAlerts).slice(0, 200));
  check("…and does not say it could not be stored on this device", !refusedAlerts.some((a) => /無法儲存到此裝置|Could not save on this device/i.test(a)), JSON.stringify(refusedAlerts));

  // a browser that does not promise to keep this site's data is no device: refused (false) or cannot say (null), the page is only a way to the server
  for (const [label, answer] of [["refused", "false"], ["cannot say", "null"]]) {
    await page.close();
    page = await context.newPage();
    page.on("pageerror", (e) => console.log(`page error: ${String(e).slice(0, 200)}`));
    await page.addInitScript((answer) => {
      if (!navigator.storage) return;
      if (answer === "null") Object.defineProperty(navigator.storage, "persist", { configurable: true, value: undefined });
      else {
        Object.defineProperty(navigator.storage, "persist", { configurable: true, value: async () => false });
        Object.defineProperty(navigator.storage, "persisted", { configurable: true, value: async () => false });
      }
    }, answer);
    fetched = [];
    await page.goto(TASKS());
    const onlineOnly = await until(async () => (await page.getByRole("heading", { name: "這裡只能連線使用" }).count()) > 0, 120_000);
    await shot(`10-online-only-${answer}`);
    check(`persist() ${label}: the page says it is only for use online, and why`, onlineOnly && (await page.getByText("沒有答應保留 Onden 的資料", { exact: false }).count()) > 0);
    check(`…it links to the server's own page`, (await page.locator(`a[href="${centreBase}"]`).count()) > 0);
    check(`…no note is open to edit, and nothing says a change was kept here`, (await page.locator(".md-editor-cm").count()) === 0 && (await page.getByText("已存在這台", { exact: false }).count()) === 0);
    check(`…and no sql.js was loaded for it`, !fetched.some((u) => /sql-wasm|localDbWorker/.test(u)), JSON.stringify(fetched.filter((u) => /sql/.test(u))));
    // the network off with the page open (a reload with no network is the service worker's business, not this page's)
    await context.setOffline(true);
    await sleep(3_000);
    const offlineSays = (await page.getByRole("heading", { name: "這裡只能連線使用" }).count()) > 0;
    const offlineText = await page.evaluate(() => document.body?.innerText.slice(0, 200) ?? "").catch((e) => String(e));
    check(`…offline it says the same, and still nothing says a change was kept`, offlineSays && (await page.getByText("已存在這台", { exact: false }).count()) === 0, offlineText.replace(/\s+/g, " "));
    await context.setOffline(false);
  }
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error).slice(0, 800));
  // where it stopped, in words: the page's text and what it said on the console
  const text = await page?.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => "");
  console.log(`      the page said: ${String(text).replace(/\s+/g, " ")}`);
  await shot("failed");
} finally {
  await browser.close().catch(() => undefined);
  stopAll();
}
console.log(failed ? `${failed} check(s) failed` : "all checks passed");
process.exit(failed ? 1 : 0);
