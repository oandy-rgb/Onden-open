#!/usr/bin/env node
// Text typed without a pause into a note, then the tab or the browser goes away at once, is there when the app is opened
// again with the same profile (docs/architecture/note-writes.md「打的字先留在這台裝置」).
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then in packages/frontend:
//   node e2e/browser-app/typingSurvivesClose.mjs [--cases tab,context,..] [--chars 219] [--gap 25] [--settle 1000] [--dir dist-browser] [--port 45123]
// Cases: tab (page.close without beforeunload), tab-unload (page.close with it), context (context.close), navigate (the tab
// goes to another address), kill (the browser process gets SIGKILL: no event at all).
// context and kill send no page event, so the keys of the last few hundred ms before them are not on disk yet: those two
// wait `--settle` ms after the last key (default 1000, still inside the note's 1.5 s save pause). `--settle 0` shows the
// loss of an instant one.
// undo-context, undo-kill: the text is typed, then all deleted, and `--undone` ms later (default 150) the browser goes
// away: the deleted text must not come back. Those two type at most 100 characters, so that no save is made before the
// delete (a text the server already has comes back until the delete reaches the queue, like any last edit).
// "Kept" = the reopened app has the whole typed text, in the note or in the editor. Exit 1 when a case loses text.
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const CASES = arg("--cases", "tab,tab-unload,context,navigate,kill,undo-context,undo-kill").split(",");
const CHARS = Number(arg("--chars", 219));
const GAP = Number(arg("--gap", 25));
const SETTLE = Number(arg("--settle", 1000));
const UNDONE = Number(arg("--undone", 150));
const PORT = Number(arg("--port", 45123));
const profileRoot = join(process.env.TMPDIR ?? join(homedir(), ".cache/onden-tmp"), `typingSurvivesClose-${process.pid}`);
const allTyped = Array.from({ length: CHARS }, (_, i) => "abcdefghijklmnopqrstuvwxyz0123456789"[i % 36]).join("");
let failed = 0;

const site = await serve(resolve(here, "../..", arg("--dir", "dist-browser")), { port: PORT });
const launch = (dir) => playwright.chromium.launchPersistentContext(dir, { ...playwright.devices["Desktop Chrome"], locale: "zh-TW", args: ["--no-first-run"] });
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn().catch(() => false)) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };
const ready = async (page, path) => {
  await page.goto(`${site.base}${path}`);
  await page.waitForFunction(async () => (await fetch("/api/browser-app/state")).ok, null, { timeout: 120_000 });
};
const api = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok && r.status !== 404) throw new Error(`${method} ${path} answered ${r.status} ${text.slice(0, 200)}`);
  if (!text && r.status !== 204) throw new Error(`${method} ${path} answered ${r.status} with no body`);
  return text ? JSON.parse(text) : null;
}, { method, path, body });

for (const name of CASES) {
  const undo = name.startsWith("undo-");
  const how = name.replace(/^undo-/, "");
  const typed = undo ? allTyped.slice(0, 100) : allTyped;
  const dir = join(profileRoot, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const pids = () => { try { return execFileSync("pgrep", ["-f", "--", `--user-data-dir=${dir}`]).toString().split("\n").filter(Boolean).map(Number); } catch { return []; } };
  const killAll = () => { for (const pid of pids()) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } } };
  let context = await launch(dir);
  let page = context.pages()[0] ?? await context.newPage();
  await ready(page, "");
  // A first open reloads itself once (the media worker takes the page over): ask again if the request fell into that.
  let note = null;
  await until(async () => (note = await api(page, "POST", "/api/nodes", { title: `離開測試 ${name}`, markdown: "" })).id, 60_000);
  if (!(await until(() => page.evaluate(async () => { const s = await (await fetch("/api/browser-app/state")).json(); return !s.unsaved && s.lastSavedAt !== null; }), 60_000))) throw new Error("the note was not saved");
  await page.goto(`${site.base}?view=notes&node=${note.id}&lens=editor`);
  const editor = page.locator(".md-editor-cm .cm-content").first();
  await editor.waitFor({ timeout: 120_000 });
  // The note's pane takes the focus as it opens; type only once the editor keeps it.
  if (!(await until(async () => {
    await editor.click();
    await page.waitForTimeout(500);
    return editor.evaluate((element) => element === element.ownerDocument.activeElement);
  }, 30_000))) throw new Error(`${name}: the editor never kept the focus`);
  await page.keyboard.type(typed, { delay: GAP });
  const state = await page.evaluate(async () => (await (await fetch("/api/browser-app/state")).json()));
  // Keys that never reached the editor would read as lost text below.
  if (!(await editor.innerText()).includes(typed)) throw new Error(`${name}: the editor did not get the typed text`);
  if (undo) {
    await page.waitForTimeout(600);
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await page.waitForTimeout(UNDONE);
  } else if ((how === "kill" || how === "context") && SETTLE) await page.waitForTimeout(SETTLE);

  const leaving = { tab: () => page.close({ runBeforeUnload: false }), "tab-unload": () => page.close({ runBeforeUnload: true }), context: () => context.close(),
    navigate: () => page.goto("about:blank"), kill: async () => killAll() }[how];
  await leaving();
  await new Promise((r) => setTimeout(r, 1500));
  await context.close().catch(() => {});
  killAll();

  context = await launch(dir);
  page = context.pages()[0] ?? await context.newPage();
  await ready(page, `?view=notes&node=${note.id}&lens=editor`);
  await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 120_000 }).catch(() => {});
  let found = "";
  if (undo) {
    await page.waitForTimeout(8000); // whatever row was left has been sent by now
    const stored = (await api(page, "GET", `/api/nodes/${note.id}`)).markdown ?? "";
    const shown = await page.locator(".md-editor-cm .cm-content").first().innerText();
    const back = stored.includes(typed.slice(0, 20)) || shown.includes(typed.slice(0, 20));
    if (back) failed++;
    console.log(`${back ? "FAIL" : "PASS"}  ${name}: the deleted text ${back ? "came back" : "stayed deleted"}`);
    await context.close();
    continue;
  }
  await until(async () => {
    const stored = ((await api(page, "GET", `/api/nodes/${note.id}`)).markdown ?? "");
    const shown = await page.locator(".md-editor-cm .cm-content").first().innerText().catch(() => "");
    found = stored.length >= shown.length ? stored : shown;
    return found.includes(typed);
  }, 20_000);
  const kept = found.trim().includes(typed);
  const prefix = (() => { let n = 0; while (n < typed.length && found.trim()[n] === typed[n]) n++; return n; })();
  if (!kept) failed++;
  console.log(`${kept ? "PASS" : "FAIL"}  ${name}: ${prefix}/${CHARS} chars after reopening (state at the last key: unsaved:${state.unsaved})`);
  await context.close();
}
site.close();
rmSync(profileRoot, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
