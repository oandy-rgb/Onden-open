#!/usr/bin/env node
// 超大筆記打字的成本（issue #2391）：一則約 60 萬字、13,000 行、6,000 個以上 Markdown 連結的筆記，手機視窗、CPU 4 倍降速，
// 游標放在尾端的連結上，連按 20 次退格、再打 20 個字。量每次按鍵：
//   - 輸入事件的處理時間（Event Timing：keydown／beforeinput／input 的 processingEnd − processingStart）與到下一幀的時間；
//   - 打字期間與停手後的長工作（50 ms 以上）；
//   - 主執行緒在這段時間的 CPU（CDP Profiler 取樣），依函式與來源檔分類，前幾名印出來（--top N）。
// 然後把頁面切到背景再切回來（visibilitychange、凍結再解凍）、再重新載入（系統收掉分頁後的情形），看筆記還在不在、
// 復原面板有沒有接到失敗的存檔（每一筆都帶著整份筆記），最後數堆積裡有幾份 50 萬字以上的字串（--no-heap 略過）。
//   node e2e/browser-app/hugeNoteTyping.mjs [--rate 4] [--keys 20] [--gap 120] [--top 25] [--no-heap] [--json out.json] [--save-profiles <prefix>] [--dir dist-browser]
// 測試資料是程式產生的（中英混合的標題、YouTube 形狀的網址），不是任何人的真筆記。模擬，不是手機。
// 會變紅：筆記沒回來、復原面板有存檔，或超過 --max-processing <ms>（單次輸入處理）／--max-long <n>（打字期間長工作數），就 exit 1。
// --save-profiles 把兩段的 CPU 取樣存成 .cpuprofile（DevTools 可開）；要看函式名，用 ONDEN_BROWSER_MINIFY=0 建置頁面。
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const RATE = Number(arg("--rate", 4));
const KEYS = Number(arg("--keys", 20));
const TOP = Number(arg("--top", 25));
const MAX_PROCESSING = arg("--max-processing", null);
const MAX_LONG = arg("--max-long", null);
/** Wait between keys (ms). Above the autosave pause (1.5 s), every key is followed by a save of the whole note. */
const GAP = Number(arg("--gap", 120));

/** A note the shape of the owner's bookmark list: one `[title](https://www.youtube.com/watch?v=…)` per line, blank lines between,
 *  a heading now and then, one very long line. Deterministic (a small LCG), so every run types into the same text. */
export function hugeNoteMarkdown({ links = 6400, seed = 7 } = {}) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const zh = ["演算法", "資料結構", "作業系統", "計算機網路", "編譯器", "機器學習", "線性代數", "離散數學", "期末複習", "完整教學", "入門", "實作", "重點整理", "考古題", "直播回放"];
  const en = ["Lecture", "Tutorial", "Deep Dive", "Crash Course", "Explained", "Live Coding", "Part", "Full Course", "Interview Prep", "Rust", "Kubernetes", "React", "CUDA", "Linux"];
  const id = () => Array.from({ length: 11 }, () => pick("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".split(""))).join("");
  const lines = [];
  for (let i = 0; i < links; i++) {
    if (i % 400 === 0) lines.push(`## 書籤 ${i / 400 + 1}`, "");
    const title = `${pick(zh)} ${pick(en)} ${Math.floor(rnd() * 100)}｜${pick(zh)}${pick(zh)} ${pick(en)} ${pick(en)}`;
    lines.push(`[${title}](https://www.youtube.com/watch?v=${id()})`, "");
    if (i === 3000) lines.push(`${"很長的一行說明 with mixed English words ".repeat(24)}`, "");
  }
  // The caret goes at the end of the last line: on a link, as in the report.
  while (lines.at(-1) === "") lines.pop();
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

async function main() {
  const markdown = hugeNoteMarkdown();
  const lineCount = markdown.split("\n").length;
  const linkCount = (markdown.match(/\]\(https:/g) ?? []).length;
  console.log(`INFO  note: ${markdown.length} chars, ${lineCount} lines, ${linkCount} links, longest line ${Math.max(...markdown.split("\n").map((l) => l.length))}`);
  const site = await serve(resolve(here, "../..", arg("--dir", "dist-browser")));
  const browser = await playwright.chromium.launch();
  const context = await browser.newContext({ ...playwright.devices["Pixel 5"], locale: "zh-TW" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
  const result = { note: { chars: markdown.length, lines: lineCount, links: linkCount }, rate: RATE };
  let failed = false;
  try {
    await page.goto(site.base);
    await page.getByText("歡迎來到 Onden 試用版").first().waitFor({ state: "attached", timeout: 120_000 });
    const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
      const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
      return { status: r.status, json: await r.json().catch(() => null) };
    }, [path, method, body]);
    const waitSaved = async () => { for (let i = 0; i < 150; i++) { const st = await api("/api/browser-app/state"); if (!st.json.unsaved && st.json.lastSavedAt !== null) return true; await page.waitForTimeout(400); } return false; };
    const note = await api("/api/nodes", "POST", { title: `書籤（測試資料）${Date.now()}`, markdown });
    if (note.status >= 300) throw new Error(`could not create the note: ${note.status}`);
    await waitSaved();
    const t0 = Date.now();
    await page.goto(`${site.base}?view=notes&node=${note.json.id}`);
    await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 120_000 });
    result.openMs = Date.now() - t0;
    await page.waitForTimeout(2500);

    const cdp = await context.newCDPSession(page);
    await page.evaluate(() => {
      window.__perf = { events: [], long: [], loaf: [] };
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.events.push({ name: e.name, start: e.startTime, duration: e.duration, processing: e.processingEnd - e.processingStart, interactionId: e.interactionId }); })
        .observe({ type: "event", durationThreshold: 16, buffered: false });
      new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.long.push({ start: e.startTime, duration: e.duration }); }).observe({ type: "longtask" });
      try {
        new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__perf.loaf.push({ start: e.startTime, duration: e.duration, blocking: e.blockingDuration, scripts: e.scripts.map((s) => ({ invoker: s.invoker, source: `${s.sourceFunctionName}@${(s.sourceURL || "").split("/").pop()}:${s.sourceCharPosition}`, duration: s.duration })) }); }).observe({ type: "long-animation-frame" });
      } catch { /* older Chromium */ }
    });
    // The caret at the very end (the last line is a link), focused as a tap would.
    const content = page.locator(".md-editor-cm .cm-content").first();
    await content.focus();
    await page.keyboard.press("Control+End");
    await page.waitForTimeout(1500);

    await cdp.send("Emulation.setCPUThrottlingRate", { rate: RATE });
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
    const phases = [];
    for (const [label, key] of [["backspace", "Backspace"], ["type", "a"]]) {
      const from = await page.evaluate(() => performance.now());
      await cdp.send("Profiler.start");
      for (let i = 0; i < KEYS; i++) { await page.keyboard.press(key); await page.waitForTimeout(GAP); }
      const typedUntil = await page.evaluate(() => performance.now());
      // What follows the last key (debounced work) is measured apart from typing.
      await page.waitForTimeout(2500);
      const { profile } = await cdp.send("Profiler.stop");
      const until = await page.evaluate(() => performance.now());
      phases.push({ label, from, typedUntil, until, profile });
    }
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    const perf = await page.evaluate(() => window.__perf);
    result.phases = phases.map(({ label, from, typedUntil, until, profile }) => {
      const inTyping = (t) => t >= from && t <= typedUntil + 50;
      const after = (t) => t > typedUntil + 50 && t <= until;
      const evs = perf.events.filter((e) => inTyping(e.start) && ["keydown", "beforeinput", "input", "keypress", "keyup"].includes(e.name));
      // One key = its keydown..keyup; processing summed over the events of that key (they share the frame).
      const byKey = new Map();
      for (const e of evs) { const k = e.interactionId || Math.round(e.start); const v = byKey.get(k) ?? { processing: 0, duration: 0 }; v.processing += e.processing; v.duration = Math.max(v.duration, e.duration); byKey.set(k, v); }
      const keys = [...byKey.values()];
      const long = perf.long.filter((e) => inTyping(e.start));
      const longAfter = perf.long.filter((e) => after(e.start));
      const cpu = profileSummary(profile, from, typedUntil);
      return {
        label,
        keysMeasured: keys.length,
        maxProcessingMs: round(Math.max(0, ...keys.map((k) => k.processing))),
        maxFrameMs: round(Math.max(0, ...keys.map((k) => k.duration))),
        medianProcessingMs: round(median(keys.map((k) => k.processing))),
        longTasks: long.length,
        longTaskMs: long.map((e) => round(e.duration)),
        longAfterMs: longAfter.map((e) => round(e.duration)),
        longestTaskMs: round(Math.max(0, ...long.map((e) => e.duration))),
        longTasksAfterTyping: longAfter.length,
        longestAfterMs: round(Math.max(0, ...longAfter.map((e) => e.duration))),
        cpuPerKeyMs: round(cpu.typingBusyMs / KEYS),
        cpuAfterTypingMs: round(cpu.afterBusyMs),
        top: cpu.top.slice(0, TOP),
        loaf: perf.loaf.filter((e) => inTyping(e.start)).slice(0, 5),
      };
    });
    const keep = arg("--save-profiles", null);
    if (keep) phases.forEach((p) => writeFileSync(`${keep}-${p.label}.cpuprofile`, JSON.stringify(p.profile)));
    for (const p of result.phases) {
      console.log(`INFO  ${p.label} ×${KEYS} @${RATE}x: processing max ${p.maxProcessingMs} ms (median ${p.medianProcessingMs}), to next frame max ${p.maxFrameMs} ms, ` +
        `long tasks ${p.longTasks} (longest ${p.longestTaskMs} ms), main-thread CPU ${p.cpuPerKeyMs} ms/key; after the last key: ${p.longTasksAfterTyping} long tasks (longest ${p.longestAfterMs} ms), ${p.cpuAfterTypingMs} ms CPU`);
      console.log(`        long tasks while typing (ms): ${p.longTaskMs.join(" ")}; after: ${p.longAfterMs.join(" ")}`);
      for (const t of p.top) console.log(`        ${String(t.selfMs).padStart(8)} ms self  ${String(t.totalMs).padStart(8)} ms total  ${t.name}`);
      if (p.loaf.length) console.log(`        long frames: ${JSON.stringify(p.loaf.map((f) => ({ d: round(f.duration), s: f.scripts.slice(0, 3) })))}`);
    }

    // ── Away and back (the white screen) ──
    const bodyOk = () => page.evaluate(() => {
      const cm = document.querySelector(".md-editor-cm .cm-content");
      const root = document.getElementById("root") ?? document.body;
      // The elements holding most of the page's text (a copy of the whole note drawn somewhere is what makes a phone drop the tab).
      const big = [...document.querySelectorAll("body *")].filter((e) => (e.textContent || "").length > 100_000 && ![...e.children].some((c) => (c.textContent || "").length > 0.9 * (e.textContent || "").length))
        .slice(0, 5).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(" ").slice(0, 2).join(".")}:${(e.textContent || "").length}`);
      return { editor: !!cm && cm.getBoundingClientRect().height > 0, rootChildren: root.childElementCount, text: (document.body.innerText || "").trim().length, domNodes: document.getElementsByTagName("*").length, big,
        recovery: [...document.querySelectorAll(".fwr-card")].map((c) => `${c.querySelector(".fwr-title")?.textContent}｜${[...c.querySelectorAll(".fwr-note")].map((n) => n.textContent).join(" ")}｜${c.querySelector(".fwr-content")?.textContent?.length ?? 0}`) };
    });
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("pagehide")); });
    await page.waitForTimeout(500);
    await cdp.send("Page.enable");
    await cdp.send("Page.setWebLifecycleState", { state: "frozen" });
    await page.waitForTimeout(1500);
    await cdp.send("Page.setWebLifecycleState", { state: "active" });
    await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" }); Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false })); document.dispatchEvent(new Event("visibilitychange")); });
    await page.waitForTimeout(2000);
    result.afterResume = await bodyOk();
    console.log(`INFO  after background+freeze+resume: ${JSON.stringify(result.afterResume)}`);
    // The renderer killed in the background and the page loaded again (what Android does to a tab under memory pressure).
    const tr = Date.now();
    await page.reload();
    await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 120_000 }).catch(() => {});
    result.afterReload = { ...(await bodyOk()), ms: Date.now() - tr };
    console.log(`INFO  after a reload with the note open: ${JSON.stringify(result.afterReload)}`);

    if (!process.argv.includes("--no-heap")) {
      await page.waitForTimeout(2000);
      const cdp2 = await context.newCDPSession(page);
      await cdp2.send("HeapProfiler.enable");
      await cdp2.send("HeapProfiler.collectGarbage");
      const usage = await cdp2.send("Runtime.getHeapUsage");
      result.heapUsedMb = round(usage.usedSize / 1048576);
      result.bigStrings = await bigStringCopies(cdp2, markdown.length * 0.8);
      console.log(`INFO  JS heap used ${result.heapUsedMb} MB; strings of ≥${Math.round(markdown.length * 0.8)} chars on the heap: ${result.bigStrings.count} (${result.bigStrings.kinds})`);
    }
    if (errors.length) console.log(`INFO  page errors: ${errors.join(" | ")}`);
    const worst = Math.max(...result.phases.map((p) => p.maxProcessingMs));
    const longs = result.phases.reduce((n, p) => n + p.longTasks, 0);
    if (MAX_PROCESSING !== null && worst > Number(MAX_PROCESSING)) { failed = true; console.log(`FAIL  input processing ${worst} ms > ${MAX_PROCESSING} ms`); }
    if (MAX_LONG !== null && longs > Number(MAX_LONG)) { failed = true; console.log(`FAIL  ${longs} long tasks while typing > ${MAX_LONG}`); }
    if (!result.afterResume.editor || !result.afterReload.editor) { failed = true; console.log("FAIL  the note was not on screen after coming back"); }
    // A save that fails while the page is jammed puts the whole note into the recovery panel, once per save.
    if (result.afterResume.recovery.length) { failed = true; console.log(`FAIL  ${result.afterResume.recovery.length} saves fell into the recovery panel`); }
  } finally {
    const out = arg("--json", null);
    if (out) writeFileSync(out, JSON.stringify(result, null, 2));
    await browser.close();
    site.close?.();
  }
  process.exit(failed ? 1 : 0);
}

function round(n) { return Math.round(n * 10) / 10; }
function median(list) { if (!list.length) return 0; const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }

/** CPU time from a CDP profile: busy time while typing and after, and the functions with most self time while typing. */
function profileSummary(profile, from, typedUntil) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const idle = new Set(profile.nodes.filter((n) => ["(idle)", "(program)"].includes(n.callFrame.functionName)).map((n) => n.id));
  // Profile timestamps are µs on the monotonic clock; performance.now() is ms from timeOrigin. Align by the profile's start.
  let t = profile.startTime;
  const self = new Map(), total = new Map();
  let typingBusy = 0, afterBusy = 0;
  const span = (typedUntil - from) * 1000;
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = profile.timeDeltas[i] ?? 0;
    t += dt;
    const id = profile.samples[i];
    if (idle.has(id)) continue;
    const typing = t - profile.startTime <= span + 50_000;
    if (!typing) { afterBusy += dt; continue; }
    typingBusy += dt;
    const label = (n) => `${n.callFrame.functionName || "(anonymous)"} ${(n.callFrame.url || "").split("/").pop()}:${n.callFrame.lineNumber + 1}`;
    const leaf = byId.get(id);
    self.set(label(leaf), (self.get(label(leaf)) ?? 0) + dt);
    const seen = new Set();
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) { const l = label(byId.get(cur)); if (seen.has(l)) continue; seen.add(l); total.set(l, (total.get(l) ?? 0) + dt); }
  }
  const top = [...self.entries()].sort((a, b) => b[1] - a[1]).map(([name, us]) => ({ name, selfMs: round(us / 1000), totalMs: round((total.get(name) ?? 0) / 1000) }));
  // Inclusive leaders too (where the time is spent from), marked with ∑.
  const inclusive = [...total.entries()].filter(([n]) => !n.startsWith("(root)")).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([name, us]) => ({ name: `∑ ${name}`, selfMs: round((self.get(name) ?? 0) / 1000), totalMs: round(us / 1000) }));
  return { typingBusyMs: typingBusy / 1000, afterBusyMs: afterBusy / 1000, top: [...top.slice(0, 15), ...inclusive] };
}

/** How many strings of at least `minChars` characters the heap holds (copies of the note's text). */
async function bigStringCopies(cdp, minChars) {
  const chunks = [];
  cdp.on("HeapProfiler.addHeapSnapshotChunk", (e) => chunks.push(e.chunk));
  await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
  const snap = JSON.parse(chunks.join(""));
  const f = snap.snapshot.meta.node_fields, types = snap.snapshot.meta.node_types[0];
  const W = f.length, iType = f.indexOf("type"), iSize = f.indexOf("self_size"), iName = f.indexOf("name");
  let count = 0;
  const kinds = {};
  for (let i = 0; i < snap.nodes.length; i += W) {
    const type = types[snap.nodes[i + iType]];
    if (type !== "string" && type !== "concatenated string" && type !== "sliced string") continue;
    const name = snap.strings[snap.nodes[i + iName]] ?? "";
    // A flat string's self_size is its bytes (1 or 2 per char); a cons/sliced string is small itself, so judge by its name's length.
    const chars = type === "string" ? Math.max(name.length, snap.nodes[i + iSize] / 2) : name.length;
    if (chars >= minChars) { count++; kinds[type] = (kinds[type] ?? 0) + 1; }
  }
  return { count, kinds: JSON.stringify(kinds) };
}
