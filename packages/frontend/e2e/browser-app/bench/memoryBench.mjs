#!/usr/bin/env node
// Manual measurement: how much memory the browser app's database worker holds, and how big its saved copy is.
// Only measures; passes or fails nothing (the numbers go in a PR, not a gate).
//
//   node e2e/browser-app/bench/memoryBench.mjs --make-backup <file.zip> [--dir dist-browser]
//       fills a fresh browser app with a synthetic workspace of the owner's shape (400 notes, about 3.5k saved
//       versions, 81 pictures, about 90 MB of table data once restored; made-up text, no real data) and writes its full
//       backup (with history) to <file.zip>. Takes about an hour (every save goes through the worker).
//   node e2e/browser-app/bench/memoryBench.mjs --backup <file.zip> [--dir dist-browser] [--json <out.json>]
//       restores that backup into a fresh browser app and measures, in the worker that runs PGlite:
//         • the worker's ArrayBuffer backing stores (CDP Runtime.getHeapUsage backingStorageSize: mostly the database files
//           held in memory), the wasm heap (every WebAssembly.Memory, found with Runtime.queryObjects) and the JS heap,
//           idle before the restore, sampled every 250 ms during it (peak), idle after it, and idle after a reload;
//         • the saved copy in OPFS by part (pg_wal, base/<db>, the rest), read from the tar the pointer names;
//         • note save (PATCH) and search latency, p50 / p95.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "../serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const MB = (bytes) => Math.round((bytes / 1048576) * 10) / 10;

const site = await serve(resolve(here, "../../..", arg("--dir", "dist-browser")), {
  // The backup goes in and out as a file, not as a byte array through page.evaluate (tens of MB).
  handle: async (request, response, path) => {
    if (path === "/__bench/backup" && request.method === "GET") {
      response.writeHead(200, { "content-type": "application/zip" });
      response.end(readFileSync(arg("--backup")));
      return true;
    }
    if (path === "/__bench/backup" && request.method === "PUT") {
      const parts = [];
      for await (const part of request) parts.push(part);
      writeFileSync(arg("--make-backup"), Buffer.concat(parts));
      response.writeHead(204); response.end();
      return true;
    }
    return false;
  },
});
const browser = await playwright.chromium.launch();
const until = async (fn, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 250)); } return false; };

async function openApp() {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(site.base);
  const up = await until(() => page.evaluate(async () => { try { return (await fetch("/api/browser-app/state")).ok; } catch { return false; } }), 120_000);
  if (!up) throw new Error("the worker did not start");
  return { context, page };
}
const savedAll = (page) => until(() => page.evaluate(async () => { const s = await (await fetch("/api/browser-app/state")).json(); return !s.unsaved && s.lastSavedAt !== null; }), 300_000);

/** A CDP session on the worker that runs PGlite (worker.js), and the two numbers read from it. */
async function attachWorker() {
  const cdp = await browser.newBrowserCDPSession();
  let target;
  await until(async () => { target = (await cdp.send("Target.getTargets")).targetInfos.find((t) => t.type === "worker" && /\/worker\.js/.test(t.url)); return Boolean(target); }, 30_000);
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: false });
  const waiting = new Map();
  let seq = 0;
  cdp.on("Target.receivedMessageFromTarget", ({ message }) => { const m = JSON.parse(message); waiting.get(m.id)?.(m); waiting.delete(m.id); });
  const call = (method, params = {}) => new Promise((ok, fail) => {
    const id = ++seq;
    waiting.set(id, (m) => (m.error ? fail(new Error(`${method}: ${m.error.message}`)) : ok(m.result)));
    cdp.send("Target.sendMessageToTarget", { sessionId, message: JSON.stringify({ id, method, params }) }).catch(fail);
  });
  await call("Runtime.enable");
  let memoryProto;
  return {
    async sample({ gc = false } = {}) {
      if (gc) await call("HeapProfiler.collectGarbage");
      const usage = await call("Runtime.getHeapUsage");
      memoryProto ??= (await call("Runtime.evaluate", { expression: "WebAssembly.Memory.prototype" })).result.objectId;
      const found = await call("Runtime.queryObjects", { prototypeObjectId: memoryProto });
      const wasm = (await call("Runtime.callFunctionOn", { objectId: found.objects.objectId, functionDeclaration: "function () { return this.reduce((sum, m) => sum + m.buffer.byteLength, 0); }", returnByValue: true })).result.value;
      await call("Runtime.releaseObject", { objectId: found.objects.objectId });
      return { backing: usage.backingStorageSize ?? 0, js: usage.usedSize, wasm };
    },
    close: () => cdp.detach().catch(() => {}),
  };
}
// backingStorageSize counts the ArrayBuffers JS made (the database files in MEMFS, a backup being read), not the wasm heap.
const shape = (s) => ({ totalMB: MB(s.backing + s.wasm + s.js), filesMB: MB(s.backing), wasmMB: MB(s.wasm), jsMB: MB(s.js) });

/** The saved copy in OPFS: the slot the pointer names, a tar, summed by part. */
const savedCopy = (page) => page.evaluate(async () => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("onden-browser-app");
  const all = {};
  for await (const [name, handle] of dir.entries()) if (handle.kind === "file") all[name] = (await handle.getFile()).size;
  const pointer = JSON.parse(await (await (await dir.getFileHandle("current")).getFile()).text());
  const tar = new Uint8Array(await (await (await dir.getFileHandle(pointer.slot)).getFile()).arrayBuffer());
  if (pointer.type.includes("gzip")) return { all, parts: { gzip: tar.byteLength } };
  const parts = {};
  const text = (at, n) => new TextDecoder().decode(tar.subarray(at, at + n)).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= tar.byteLength;) {
    const name = text(at, 100);
    if (!name) break;
    const size = parseInt(text(at + 124, 12).trim() || "0", 8);
    const prefix = text(at + 345, 155);
    const path = (prefix ? `${prefix}/${name}` : name).replace(/^\.?\/?(pglite\/data\/)?/, "");
    const part = path.startsWith("pg_wal/") ? "pg_wal" : path.startsWith("base/") ? `base/${path.split("/")[1]}` : "other";
    parts[part] = (parts[part] ?? 0) + size;
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return { all, parts };
});

async function makeBackup() {
  const { page } = await openApp();
  const t0 = Date.now();
  const made = await page.evaluate(async () => {
    // Deterministic text: the same run makes the same notes.
    let seed = 20261208;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = (list) => list[Math.floor(rand() * list.length)];
    const ZH = ["今天整理了這週的進度，", "需要再確認一次資料來源，", "讀完這章之後留下幾個問題，", "資料結構的選擇會影響後面的實作，", "和同學討論之後方向更清楚了，", "作業的截止日期是下週三，", "實驗結果和預期有一點落差，", "先寫一個最小的版本再慢慢補，", "演算法的時間複雜度要先算過，", "這篇論文的方法值得再讀一次，", "記得備份資料並檢查是否能還原，", "單元測試與整合測試各有用處，"];
    const EN = [" The design needs a clearer contract between the two modules.", " Read chapter 4 on transactions and write down three questions.", " A smaller query plan usually beats a clever index.", " Offline edits are queued and replayed in order."];
    const word = () => Math.floor(rand() * 2 ** 31).toString(36);
    const paragraph = () => { let p = ""; while (p.length < 260) p += rand() < 0.7 ? pick(ZH) : pick(EN); return `${p}（${word()} ${word()}）。`; };
    const json = (method, body) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    // 81 pictures, uploaded like a paste (noise, so they do not compress to nothing).
    const pictures = [];
    for (let i = 0; i < 81; i++) {
      const canvas = new OffscreenCanvas(220, 160);
      const g = canvas.getContext("2d");
      const pixels = g.createImageData(220, 160);
      for (let k = 0; k < pixels.data.length; k++) pixels.data[k] = k % 4 === 3 ? 255 : Math.floor(rand() * 256);
      g.putImageData(pixels, 0, 0);
      const form = new FormData();
      form.append("file", new File([await canvas.convertToBlob({ type: "image/png" })], `p${i}.png`));
      const response = await fetch("/api/media", { method: "POST", body: form });
      if (response.ok) pictures.push((await response.json()).url);
    }
    const notes = [];
    for (let i = 0; i < 400; i++) {
      // About 60–95 paragraphs: restored, the workspace holds about 90 MB of table data, as the owner's did.
      const paragraphs = Array.from({ length: 60 + Math.floor(rand() * 36) }, paragraph);
      if (i < pictures.length) paragraphs.splice(3, 0, `![圖](${pictures[i]})`);
      const markdown = `# 筆記 ${i}\n\n${paragraphs.join("\n\n")}`;
      const response = await fetch("/api/nodes", json("POST", { title: `合成筆記 ${i}`, markdown }));
      const node = await response.json();
      notes.push({ id: node.id ?? node.node?.id, markdown, paragraphs });
    }
    // About 3.5k saved versions: each note edited 8 or 9 times, one paragraph rewritten each time.
    let saves = 0;
    for (let round = 0; round < 9; round++) {
      for (const [i, note] of notes.entries()) {
        if (round === 8 && i % 3 !== 0) continue;
        note.paragraphs[Math.floor(rand() * note.paragraphs.length)] = paragraph();
        const markdown = `# 筆記 ${i}\n\n${note.paragraphs.join("\n\n")}`;
        const response = await fetch(`/api/nodes/${note.id}`, json("PATCH", { markdown, base_markdown: note.markdown }));
        if (response.ok) { note.markdown = markdown; saves++; }
      }
    }
    return { notes: notes.length, pictures: pictures.length, saves };
  });
  await savedAll(page);
  const ok = await page.evaluate(async () => {
    const zip = await (await fetch("/api/backup/full.zip?history=1")).blob();
    return (await fetch("/__bench/backup", { method: "PUT", body: zip })).ok ? zip.size : 0;
  });
  const copy = await savedCopy(page);
  console.log(JSON.stringify({ made, seconds: Math.round((Date.now() - t0) / 1000), backupMB: MB(ok), copy: Object.fromEntries(Object.entries(copy.parts).map(([k, v]) => [k, MB(v)])) }));
}

const percentile = (values, p) => { const sorted = [...values].sort((a, b) => a - b); return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]); };

async function measureRestore() {
  const { context, page } = await openApp();
  await savedAll(page);
  const worker = await attachWorker();
  const result = { before: shape(await worker.sample({ gc: true })) };
  let peak = { backing: 0, wasm: 0, js: 0 };
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const s = await worker.sample().catch(() => null);
      if (s) peak = { backing: Math.max(peak.backing, s.backing), wasm: Math.max(peak.wasm, s.wasm), js: Math.max(peak.js, s.js) };
      await new Promise((r) => setTimeout(r, 250));
    }
  })();
  const t0 = Date.now();
  const restored = await page.evaluate(async () => {
    const zip = await (await fetch("/__bench/backup")).blob();
    const upload = await fetch("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: zip });
    if (!upload.ok) return { step: "upload", status: upload.status };
    const { upload_id: id } = await upload.json();
    const personal = (await (await fetch("/api/spaces")).json()).spaces.find((s) => s.kind === "personal");
    const apply = await fetch(`/api/backup/restore/${id}/apply`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ space_id: personal.id, mode: "workspace" }) });
    if (apply.status !== 202 && apply.status !== 200) return { step: "apply", status: apply.status };
    const job = (await apply.json()).job.id;
    for (;;) {
      const state = (await (await fetch(`/api/backup/restore/jobs/${job}`)).json()).job;
      if (state.status !== "running") return { step: "done", status: state.status, versions: state.result?.moved?.history?.versions ?? null };
      await new Promise((r) => setTimeout(r, 500));
    }
  });
  result.restore = { ...restored, seconds: Math.round((Date.now() - t0) / 1000) };
  await savedAll(page);
  sampling = false;
  await sampler;
  result.peak = shape(peak);
  await page.waitForTimeout(3000);
  result.afterRestore = shape(await worker.sample({ gc: true }));
  result.copyAfterRestore = await savedCopy(page);

  // Latency: one note saved 40 times, then a search 20 times.
  const latency = await page.evaluate(async () => {
    const found = await (await fetch(`/api/nodes/search?q=${encodeURIComponent("合成筆記 7")}`)).json();
    const id = found[0].id;
    let markdown = (await (await fetch(`/api/nodes/${id}`)).json()).markdown;
    const saves = [];
    for (let i = 0; i < 40; i++) {
      const next = `${markdown}\n\n量測第 ${i} 次`;
      const t = performance.now();
      const response = await fetch(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ markdown: next, base_markdown: markdown }) });
      await response.arrayBuffer();
      saves.push(performance.now() - t);
      markdown = next;
      await new Promise((r) => setTimeout(r, 150));
    }
    const searches = [];
    for (const [i, q] of ["資料結構", "transactions", "合成筆記 3", "演算法 時間", "clever index"].flatMap((q) => Array(8).fill(q)).entries()) {
      const t = performance.now();
      await (await fetch(`/api/nodes/search?q=${encodeURIComponent(q)}&n=${i}`)).arrayBuffer();
      searches.push(performance.now() - t);
    }
    return { saves, searches };
  });
  result.saveMs = { p50: percentile(latency.saves, 50), p95: percentile(latency.saves, 95) };
  result.searchMs = { p50: percentile(latency.searches, 50), p95: percentile(latency.searches, 95) };
  await savedAll(page);
  await page.waitForTimeout(3000);
  result.afterEdits = shape(await worker.sample({ gc: true }));
  await worker.close();

  // A reload: a new worker opens the saved copy.
  await page.reload();
  await until(() => page.evaluate(async () => { try { return (await fetch("/api/browser-app/state")).ok; } catch { return false; } }), 120_000);
  await savedAll(page);
  await page.waitForTimeout(3000);
  const again = await attachWorker();
  result.afterReload = shape(await again.sample({ gc: true }));
  await again.close();
  result.copyAfterReload = await savedCopy(page);
  for (const key of ["copyAfterRestore", "copyAfterReload"]) {
    const copy = result[key];
    result[key] = { parts: Object.fromEntries(Object.entries(copy.parts).map(([k, v]) => [k, MB(v)])), opfsMB: MB(Object.values(copy.all).reduce((a, b) => a + b, 0)) };
  }
  await context.close();
  console.log(JSON.stringify(result, null, 1));
  if (arg("--json")) writeFileSync(arg("--json"), JSON.stringify(result, null, 1));
}

try {
  if (arg("--make-backup")) await makeBackup();
  else if (arg("--backup")) await measureRestore();
  else console.log("give --make-backup <file.zip> or --backup <file.zip>");
} finally {
  await browser.close();
  site.close();
}
