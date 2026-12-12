// The Android shell's local edition (com.onden.local) driven over adb: launch, stop, process ids, memory, and a
// Playwright page on its WebView through the WebView's DevTools socket (a debug build has WebView debugging on:
// Capacitor turns it on for debuggable apps). Used by shellNode.mjs and shellStorageCheck.mjs.
//
// Only ever touches the one package below; the real app (com.onden.app) is never named here.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();

export const LOCAL_APP = "com.onden.local";
// android/app/build.gradle keeps the namespace com.onden.app for both editions, so the activity class is that one.
const ACTIVITY = `${LOCAL_APP}/com.onden.app.MainActivity`;

export function adbOf(serial) {
  if (!serial) throw new Error("give --serial <device> (adb devices lists them); nothing runs without naming the device");
  const run = (...args) => execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8", maxBuffer: 64 * 1048576 }).trim();
  const shell = (command) => run("shell", command);
  const self = {
    serial, run, shell,
    /** An emulator says so in its kernel properties; a phone or tablet does not. */
    isEmulator: () => shell("getprop ro.kernel.qemu").trim() === "1" || shell("getprop ro.boot.qemu").trim() === "1",
    installed: () => shell(`pm list packages ${LOCAL_APP}`).split("\n").some((l) => l.trim() === `package:${LOCAL_APP}`),
    /** The app's main process id, or null when it is not running. */
    pid: () => { const out = shell(`pidof ${LOCAL_APP} || true`).trim(); return out ? Number(out.split(/\s+/)[0]) : null; },
    /** WebView renderer processes (isolated, named after the WebView provider): pid → name. Other apps' WebViews show up too. */
    renderers: () => Object.fromEntries(shell("ps -A -o PID,NAME").split("\n").slice(1).map((l) => l.trim().split(/\s+/)).filter(([, name]) => /sandboxed_process/.test(name ?? "")).map(([pid, name]) => [Number(pid), name])),
    /** Total PSS of one process in MB (dumpsys meminfo), or null if it is gone. */
    pssMB: (pidOrName) => { const m = /TOTAL PSS:\s+(\d+)/.exec(shell(`dumpsys meminfo ${pidOrName} || true`)) ?? /TOTAL\s+(\d+)/.exec(shell(`dumpsys meminfo ${pidOrName} || true`)); return m ? Math.round(Number(m[1]) / 1024) : null; },
    deviceNowMs: () => Number(shell("date +%s%3N")),
    forceStop: () => shell(`am force-stop ${LOCAL_APP}`),
    /** `am start -W`: the activity's own launch time (to its first frame), not the app being usable. */
    start: () => { const out = shell(`am start -W -n ${ACTIVITY}`); const m = /TotalTime:\s+(\d+)/.exec(out); return m ? Number(m[1]) : null; },
    home: () => shell("input keyevent KEYCODE_HOME"),
    /** A Playwright browser + the app's page over the WebView DevTools socket of the running process. */
    async attach({ port = 9333, timeoutMs = 60_000 } = {}) {
      const end = Date.now() + timeoutMs;
      let pid = null;
      while (!(pid = self.pid()) && Date.now() < end) await new Promise((r) => setTimeout(r, 250));
      if (!pid) throw new Error(`${LOCAL_APP} is not running`);
      run("forward", `tcp:${port}`, `localabstract:webview_devtools_remote_${pid}`);
      let browser;
      while (!browser && Date.now() < end) {
        browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
        if (!browser) await new Promise((r) => setTimeout(r, 500));
      }
      if (!browser) throw new Error("could not reach the WebView's DevTools socket (is this a debug build?)");
      let page;
      while (!page && Date.now() < end) {
        page = browser.contexts().flatMap((c) => c.pages()).find((p) => /^https?:\/\/localhost/.test(p.url()));
        if (!page) await new Promise((r) => setTimeout(r, 250));
      }
      if (!page) throw new Error("the WebView has no page on http://localhost");
      return { browser, page, close: async () => { await browser.close().catch(() => {}); try { run("forward", "--remove", `tcp:${port}`); } catch { /* already gone */ } } };
    },
  };
  return self;
}
