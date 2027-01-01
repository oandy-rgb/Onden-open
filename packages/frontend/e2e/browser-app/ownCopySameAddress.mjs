#!/usr/bin/env node
// The browser version served beside the server page, at the server's own address (src/lib/deviceMode.ts, docs/architecture/browser-app.md §24), from end
// to end: the real server, the real Astro page server with the browser build at /own/, and Chromium. The two Service Workers side by side, "/" and "/own/"
// going to the program the device chose, a new deploy reaching the kept program, and both ways round leaving none of the other's files behind.
// There is no entry yet for choosing the own copy, so the script makes the choice the way the entry will (the cache deviceMode.ts names).
//   npm run build --workspace=packages/frontend                       (with PUBLIC_API_BASE_URL= empty, as compose.yaml and release.yml ship it)
//   ONDEN_BUILD_ID=<id> node scripts/build-browser.mjs --peer-test --local-node      (repo root)
//   then: node e2e/browser-app/ownCopySameAddress.mjs
// A second build (the "new deploy") is made by the script, or given with --next <folder>. Exit 1 when a check fails; 2 when it cannot start.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PASSWORD, startPeerRig, until } from "./helpers/peerRig.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(here, "../..");
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const first = resolve(frontend, arg("--dir", "dist-browser-node-test"));
const webDir = join(frontend, "dist");
const served = join(webDir, "client/own");
if (!existsSync(join(webDir, "server/entry.mjs")) || !existsSync(join(first, "worker.js"))) {
  console.log("SKIP  needs packages/frontend/dist (npm run build) and the --peer-test --local-node browser build");
  process.exit(2);
}
const scratch = mkdtempSync(join(tmpdir(), "onden-own-"));
let next = arg("--next", null);
if (!next) {
  next = join(scratch, "next");
  execFileSync(process.execPath, [resolve(frontend, "../../scripts/build-browser.mjs"), "--peer-test", "--local-node", `--out=${next}`],
    { stdio: "inherit", env: { ...process.env, ONDEN_BUILD_ID: `next${Date.now().toString(36)}` } });
}
const deploy = (from) => { rmSync(served, { recursive: true, force: true }); cpSync(from, served, { recursive: true }); };
process.on("exit", () => { rmSync(served, { recursive: true, force: true }); rmSync(scratch, { recursive: true, force: true }); });
deploy(first);

const rig = await startPeerRig({ dir: first, webDir });
const { check, phone, hubUrl, cut } = rig;
const own = `${hubUrl}/own/`;
await rig.context.addInitScript(() => {
  if (!navigator.storage) return;
  Object.defineProperty(navigator.storage, "persist", { configurable: true, value: async () => true });
  Object.defineProperty(navigator.storage, "persisted", { configurable: true, value: async () => true });
});
const page = await rig.context.newPage();
page.on("pageerror", (e) => console.log(`page error: ${String(e).slice(0, 200)}`));

/** The own copy's backend, as its page calls it (through the fetch bridge to the worker). */
const device = (path, { method = "GET", body } = {}) => page.evaluate(async ({ path, method, body }) => {
  const res = await fetch(path, { method, headers: body !== undefined ? { "content-type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}, { path, method, body });
/** What this origin keeps: Service Worker scopes (as paths), Cache Storage names, IndexedDB names. */
const kept = () => page.evaluate(async () => ({
  workers: (await navigator.serviceWorker.getRegistrations()).map((r) => new URL(r.scope).pathname).sort(),
  caches: (await caches.keys()).sort(),
  databases: (await indexedDB.databases()).map((db) => db.name).sort(),
}));
const controller = () => page.evaluate(() => new URL(navigator.serviceWorker.controller?.scriptURL ?? "about:blank").pathname);
const programs = (state) => state.caches.filter((name) => name.startsWith("onden-program:/own/:"));
const buildOf = () => page.evaluate(() => new Promise((ok) => {
  const channel = new MessageChannel();
  setTimeout(() => ok(null), 5000);
  channel.port1.onmessage = (m) => ok(m.data);
  navigator.serviceWorker.controller.postMessage({ type: "onden-program", ask: "status" }, [channel.port2]);
}));
const published = async () => (await (await fetch(`${own}build.json`)).json()).build;
const at = (url) => page.url().split("?")[0] === url;
const ownReady = async () => until(async () => (await device("/api/browser-app/state")).status === 200, 180_000);
/** The app is on screen: not the start screen, and not 「登入帳號已變更」. */
const appOpen = () => until(async () => page.locator(".app-topbar").first().isVisible(), 60_000);
const screenText = () => page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 200));
const programKept = async (build) => until(async () => { const s = await buildOf(); return s?.state === "ready" && (!build || s.build === build); }, 300_000);

try {
  // ── a browser that never opened this address, sent straight to /own/ ─────────────────────────────────────────────
  await page.goto(own);
  check("fresh, /own/ without the choice goes to the server page", await until(async () => at(`${hubUrl}/`), 60_000), page.url());
  await page.waitForTimeout(3000);
  const fresh = await kept();
  const account = await page.evaluate(() => localStorage.getItem("onden_verified_account"));
  check("…leaving no worker, database or account record of the own copy", !fresh.workers.includes("/own/") && !fresh.databases.some((name) => name !== "onden-storage" && name !== "onden-journal" && name !== "onden-typing") && account === null, `${JSON.stringify(fresh)} ${account}`);

  // ── a device as every device is today ───────────────────────────────────────────────────────────────────────────
  await page.goto(`${hubUrl}/`);
  const signIn = await page.evaluate(async (password) => (await fetch("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@centre.test", password }) })).status, PASSWORD);
  check("the owner signs in on the server page", signIn === 200, String(signIn));
  await page.reload();
  check("the server page keeps its own copy and its worker", await until(async () => { const s = await kept(); return s.workers.join() === "/" && s.databases.includes("onden-storage") && s.caches.includes("onden-v5"); }, 60_000), JSON.stringify(await kept()));
  // what the server page keeps must still be the account's after /own/ was visited: offline, its note opens and takes typing
  const made = await phone.call("/api/nodes", { method: "POST", body: { title: "離線打字", markdown: "原本的字" } });
  const nodeUrl = `${hubUrl}/?view=notes&node=${made.json.id ?? made.json.node?.id}`;
  const editor = () => page.locator(".md-editor-cm .cm-content").first();
  const words = () => editor().innerText().catch(() => "");
  await page.goto(nodeUrl);
  check("the server page opens the note", await until(async () => (await words()).includes("原本的字"), 60_000), await screenText());
  await page.goto(own);
  // the note is on screen and saved here before the connection goes
  await page.goto(nodeUrl);
  await until(async () => (await words()).includes("原本的字"), 60_000);
  await page.waitForTimeout(3000);
  cut(() => true);
  await page.goto(nodeUrl);
  check("…and offline too, after a visit to /own/", await until(async () => (await words()).includes("原本的字"), 60_000), await screenText());
  await editor().click({ timeout: 30_000 });
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" 斷網打的字");
  await page.waitForTimeout(3000);
  cut(null);
  await page.goto(nodeUrl);
  check("what was typed offline reaches the server", await until(async () => (await phone.call(new URL(nodeUrl).searchParams.get("node").replace(/^/, "/api/nodes/"))).text.includes("斷網打的字"), 60_000));

  await page.goto(own);
  check("without the choice, /own/ goes to the server page", at(`${hubUrl}/`), page.url());
  check("…and no program of the own copy was installed", (await kept()).workers.join() === "/");

  // ── choosing the own copy ───────────────────────────────────────────────────────────────────────────────────────
  await page.evaluate(() => caches.open("onden-own-copy"));
  await page.goto(`${hubUrl}/`);
  check("with the choice, / goes to the own copy", at(own), page.url());
  check("…which starts its backend", await ownReady());
  check("…and the app is on screen, signed in on the server page or not", await appOpen(), await screenText());
  check("…under its own worker, not the server page's", await until(async () => (await controller()) === "/own/media-sw.js", 60_000), await controller());
  let state = await kept();
  check("both workers are there, side by side", state.workers.join() === "/,/own/", state.workers.join());
  // (the server page's worker may open its cache again, empty)
  const left = await page.evaluate(async () => (await (await caches.open("onden-v5")).keys()).map((r) => new URL(r.url).pathname));
  check("none of the server page's files are left", left.length === 0, left.join());

  // ── it joins the server at the same address ─────────────────────────────────────────────────────────────────────
  const shown = await device("/api/peer/hub/pair", { method: "POST", body: { hubUrl, name: "瀏覽器" } });
  const request = new URL(shown.json.qr).searchParams.get("pair");
  await phone.call(`/api/peer/pair/${request}/confirm`, { method: "POST", body: { code: shown.json.code }, headers: { "x-onden-fresh-proof": await phone.ticket() } });
  await device("/api/peer/hub/collect", { method: "POST" });
  const joined = await device("/api/peer/hub/join", { method: "POST" });
  check("it joins the server at its own address", joined.status === 200, joined.text);
  await page.goto(`${hubUrl}/`);
  await ownReady();
  // the page still holds the server page's sign-in cookie (same origin)
  check("the device's calls to the server carry its credential and no sign-in cookie", rig.deviceCallsWithCookie.length === 0, rig.deviceCallsWithCookie.join(" "));
  check("…and is a device of it", await until(async () => (await device("/api/peer/hub")).json?.state === "joined", 120_000));
  check("the whole program is kept", await programKept(await published()), JSON.stringify(await buildOf()));
  cut(() => true);
  await page.goto(`${hubUrl}/`);
  check("with the server unreachable, / still opens the own copy", at(own) && await ownReady(), page.url());
  cut(null);

  // ── a new deploy ────────────────────────────────────────────────────────────────────────────────────────────────
  const before = await published();
  deploy(next);
  const after = await published();
  await page.goto(`${hubUrl}/`);
  await ownReady();
  // the newer worker installs with its whole copy, and takes over at a start with no other page open
  const moved = await until(async () => {
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/own/"))?.update());
    const waiting = await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration("/own/"))?.waiting);
    const serving = await buildOf();
    if (serving?.build === after) return true;
    if (waiting) await page.reload();
    return false;
  }, 300_000);
  check("after a deploy the own copy runs the published build", before !== after && moved, `${before} -> ${after}, serving ${(await buildOf())?.build}`);
  await ownReady();
  check("…and only that build's files are kept", await until(async () => { const s = programs(await kept()); return s.length === 1 && s[0].endsWith(`:${after}`); }, 60_000), programs(await kept()).join());

  // ── back to the server only, through the button ─────────────────────────────────────────────────────────────────
  await page.goto(`${own}?view=tasks`);
  await ownReady();
  await page.locator(".app-topbar .topbar-settings").click({ timeout: 60_000 });
  await page.getByRole("dialog").getByRole("button", { name: "資料與備份" }).first().click();
  await page.getByRole("button", { name: "改回連著伺服器…" }).click();
  const dialog = page.getByRole("dialog", { name: "改回連著伺服器" });
  await dialog.getByLabel("你在伺服器的密碼").fill(PASSWORD, { timeout: 120_000 });
  await dialog.getByRole("button", { name: "清掉這台的那份" }).click();
  check("the button lands on the server page and stays there", await until(async () => at(`${hubUrl}/`), 120_000), page.url());
  await page.waitForTimeout(3000);
  check("…without bouncing back", at(`${hubUrl}/`), page.url());
  state = await kept();
  check("the own copy's worker, program and choice are gone", state.workers.join() === "/" && !state.caches.some((name) => name === "onden-own-copy" || name.startsWith("onden-program:") || name.startsWith("onden-on-demand:")), JSON.stringify(state));
  check("the server page's database is still there", state.databases.includes("onden-storage"), state.databases.join());
  await page.goto(own);
  check("/own/ goes to the server page again", at(`${hubUrl}/`), page.url());

  // ── and to the own copy once more: nothing old is in the way ────────────────────────────────────────────────────
  await page.evaluate(() => caches.open("onden-own-copy"));
  await page.goto(`${hubUrl}/`);
  check("chosen again, it starts afresh on the published build", at(own) && await ownReady() && await programKept(after), `${page.url()} ${JSON.stringify(await buildOf())}`);
  check("…and the app is on screen", await appOpen(), await screenText());
  check("…not as a device it no longer is", (await device("/api/peer/hub")).json?.state !== "joined", (await device("/api/peer/hub")).text);
} catch (error) {
  check("the script ran to its end", false, String(error).split("\n")[0]);
}
await rig.finish();
