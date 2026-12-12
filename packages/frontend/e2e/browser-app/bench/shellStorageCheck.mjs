#!/usr/bin/env node
// Does the shell's database survive what Android does to an app? (docs/research/shell-node-storage-2026-12-09.md)
// Writes one marker note, then after each event below opens the app again and asks whether the note is still there.
// Prints what it saw; a "kept: false" is the finding, not a crash.
//
//   node e2e/browser-app/bench/shellStorageCheck.mjs --serial emulator-5554 --apk <build 1>.apk --apk-update <build 2>.apk
//       EMULATOR ONLY (refuses a real device: it uninstalls com.onden.local, clears its cache and fills the disk).
//       1. fresh install of build 1, write the marker, wait until it is in the saved copy; where the files are (run-as);
//       2. `adb install -r` build 2 over it (an app update; refused when the two are signed with different keys);
//       3. clear the app's cache the way Settings › Apps › Clear cache does (`pm clear --cache-only`, else deleting
//          cache/ and code_cache/ with run-as), plus the WebView's HTTP cache (DevTools Network.clearBrowserCache);
//       4. low storage: `pm trim-caches` (the system freeing other apps' caches), then the disk filled to ~150 MB free,
//          the app opened and left a minute; then the fill removed and opened again.
//   node e2e/browser-app/bench/shellStorageCheck.mjs --desktop [--dir dist-browser]
//       the same marker on desktop Chromium with a profile folder: restart, HTTP cache and the cache folders deleted on
//       disk, and a negative control (the origin's storage folders deleted: the marker must be gone).
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../serve.mjs";
import { noteHolds, savedAll, storageReport, workerUp, writeNote } from "./lib/appProbe.mjs";
import { adbOf, LOCAL_APP } from "./lib/shellAdb.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const MARK = `保存檢查 ${Math.random().toString(36).slice(2, 10)}`;
const steps = [];
const log = (step, facts) => { steps.push({ step, ...facts }); console.log(`${step}: ${JSON.stringify(facts)}`); };

async function onEmulator() {
  const adb = adbOf(arg("--serial"));
  if (!adb.isEmulator()) throw new Error("this check uninstalls the app, clears its cache and fills the disk: emulators only (ro.kernel.qemu / ro.boot.qemu is not 1)");
  const [apk, apkUpdate] = [arg("--apk"), arg("--apk-update")];
  if (!apk || !apkUpdate) throw new Error("give --apk <build 1> and --apk-update <build 2>");
  const tryRun = (...a) => { try { return adb.run(...a); } catch (e) { return String(e.stdout ?? e.message).trim(); } };
  const trySh = (c) => { try { return adb.shell(c); } catch (e) { return String(e.stdout ?? e.message).trim(); } };
  const pkgTimes = () => trySh(`dumpsys package ${LOCAL_APP} | grep -E 'versionCode|firstInstallTime|lastUpdateTime' | head -3`).replace(/\s+/g, " ");
  const files = () => trySh(`run-as ${LOCAL_APP} sh -c 'ls -ld . ; du -sk app_webview/Default/* cache/* code_cache 2>/dev/null'`);
  /** Opens the app (cold), waits for its worker, asks for the marker. */
  const reopen = async (id) => {
    adb.forceStop();
    adb.start();
    const s = await adb.attach({ timeoutMs: 180_000 });
    const up = await workerUp(s.page, 180_000);
    const kept = up && (await noteHolds(s.page, id, MARK));
    const storage = up ? await storageReport(s.page) : null;
    return { s, up, kept, storage };
  };

  log("device", { model: adb.shell("getprop ro.product.model"), android: adb.shell("getprop ro.build.version.release"), api: adb.shell("getprop ro.build.version.sdk"), webview: trySh("dumpsys webviewupdate | grep 'Current WebView package'") });

  // 1. Fresh install, marker, saved.
  tryRun("uninstall", LOCAL_APP);
  log("1 install build 1", { output: tryRun("install", apk), package: pkgTimes() });
  adb.start();
  let s = await adb.attach({ timeoutMs: 180_000 });
  if (!(await workerUp(s.page, 180_000))) throw new Error("the worker did not start after install");
  const id = await writeNote(s.page, MARK, MARK);
  log("1 marker written", { saved: await savedAll(s.page, 120_000), storage: await storageReport(s.page), files: files() });
  await s.close();

  // 2. Update with build 2.
  adb.forceStop();
  log("2 install -r build 2", { output: tryRun("install", "-r", apkUpdate), package: pkgTimes() });
  let r = await reopen(id);
  log("2 after the update", { workerUp: r.up, kept: r.kept, storage: r.storage });

  // 3. Clear the cache: the WebView's HTTP cache while it runs, then the app's cache folders while it is stopped.
  const cdp = await r.s.page.context().newCDPSession(r.s.page);
  await cdp.send("Network.clearBrowserCache").catch((e) => log("3 Network.clearBrowserCache failed", { error: e.message }));
  await r.s.close();
  adb.forceStop();
  const clearOut = trySh(`pm clear --cache-only ${LOCAL_APP}`);
  const cleared = /Success/.test(clearOut) ? "pm clear --cache-only" : (trySh(`run-as ${LOCAL_APP} sh -c 'rm -rf cache/* code_cache/*'`), "run-as rm -rf cache/* code_cache/*");
  log("3 cache cleared", { how: cleared, pmOutput: clearOut, files: files() });
  r = await reopen(id);
  log("3 after clearing the cache", { workerUp: r.up, kept: r.kept });
  await r.s.close();

  // 4. Low storage.
  adb.forceStop();
  log("4 trim-caches", { output: trySh("pm trim-caches 1000G"), files: files() });
  const freeKB = Number(trySh("df -k /data | tail -1").split(/\s+/)[3]);
  const fillKB = Math.max(0, freeKB - 150 * 1024);
  log("4 fill the disk", { freeMBBefore: Math.round(freeKB / 1024), fillMB: Math.round(fillKB / 1024), output: trySh(`fallocate -l ${fillKB}K /data/local/tmp/onden-fill || dd if=/dev/zero of=/data/local/tmp/onden-fill bs=1m count=${Math.floor(fillKB / 1024)}`), freeMBAfter: Math.round(Number(trySh("df -k /data | tail -1").split(/\s+/)[3]) / 1024), lowStorage: trySh("dumpsys devicestoragemonitor | head -5").replace(/\s+/g, " ") });
  r = await reopen(id);
  await new Promise((done) => setTimeout(done, 60_000));
  const keptAfterMinute = r.up && (await noteHolds(r.s.page, id, MARK).catch(() => false));
  log("4 low storage, app open a minute", { workerUp: r.up, kept: r.kept, keptAfterMinute, storage: r.storage, files: files() });
  await r.s.close();
  trySh("rm -f /data/local/tmp/onden-fill");
  r = await reopen(id);
  log("4 space back, reopened", { workerUp: r.up, kept: r.kept, storage: r.storage });
  await r.s.close();
  adb.forceStop();
}

/** Desktop Chromium with a profile folder: what the on-disk layout looks like and which folder the data is in. */
async function onDesktop() {
  const require = createRequire(import.meta.url);
  const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
  const site = await serve(resolve(here, "../../..", arg("--dir", "dist-browser")));
  const profile = mkdtempSync(join(tmpdir(), "onden-shell-storage-"));
  const sizeKB = (path) => { let n = 0; try { const st = statSync(path); if (st.isFile()) return Math.round(st.size / 1024); for (const f of readdirSync(path)) n += sizeKB(join(path, f)); } catch { /* gone */ } return n; };
  const layout = () => Object.fromEntries(readdirSync(join(profile, "Default")).filter((f) => /Cache|File System|IndexedDB|Storage|Service Worker/.test(f)).map((f) => [f, sizeKB(join(profile, "Default", f))]));
  const open = async () => {
    const context = await playwright.chromium.launchPersistentContext(profile, { locale: "zh-TW" });
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(site.base);
    const up = await workerUp(page);
    return { context, page, up };
  };
  try {
    let o = await open();
    if (!o.up) throw new Error("the worker did not start");
    const id = await writeNote(o.page, MARK, MARK);
    log("1 marker written", { saved: await savedAll(o.page, 120_000), storage: await storageReport(o.page) });
    await o.context.close();
    log("1 profile layout (KB)", layout());

    o = await open();
    log("2 restart, same origin", { kept: await noteHolds(o.page, id, MARK) });
    const cdp = await o.context.newCDPSession(o.page);
    await cdp.send("Network.clearBrowserCache");
    await o.context.close();
    const cacheDirs = readdirSync(join(profile, "Default")).filter((f) => /Cache/.test(f));
    for (const f of cacheDirs) rmSync(join(profile, "Default", f), { recursive: true, force: true });
    log("3 HTTP cache cleared and cache folders deleted", { deleted: cacheDirs, layout: layout() });
    o = await open();
    log("3 after clearing the cache", { workerUp: o.up, kept: await noteHolds(o.page, id, MARK) });
    await o.context.close();

    const storageDirs = readdirSync(join(profile, "Default")).filter((f) => /File System|IndexedDB/.test(f));
    for (const f of storageDirs) rmSync(join(profile, "Default", f), { recursive: true, force: true });
    o = await open();
    log("negative control: storage folders deleted", { deleted: storageDirs, workerUp: o.up, kept: o.up ? await noteHolds(o.page, id, MARK) : false });
    await o.context.close();
  } finally {
    rmSync(profile, { recursive: true, force: true });
    site.close();
  }
}

if (process.argv.includes("--desktop")) await onDesktop();
else await onEmulator();
if (arg("--json")) writeFileSync(arg("--json"), JSON.stringify(steps, null, 1));
