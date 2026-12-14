// Eg-walker 第 1 步的量測（docs/architecture/proposals/eg-walker-step1-2026-12-13.md 第 3 節）：
// 拿論文公開的編輯紀錄（逐鍵、帶時間），照 Onden 編輯器的存檔規則（停手 1.5 秒存一次：
// packages/frontend/src/lib/persistScheduler.ts SAVE_DEBOUNCE_MS.overview）切成一次次存檔，
// 每次存檔把期間的逐鍵修改合成一個 CodeMirror ChangeSet（和 lib/editorChangeLog.ts 送出的一樣），量：
//   - 存檔次數、每次存檔的修改段數；
//   - 第 1 步要存的「一筆修改紀錄」有多大（兩種寫法：ChangeSet.toJSON、[位置, 刪幾個, 插入字] 的陣列）；
//   - 今天每次存檔已經存的整篇內文（note_versions → blobs，一份整篇）有多大，當對照；
//   - 收件端驗證編輯器的 ChangeSet（services/blockAnchors/changes.ts verifiedEditorChanges 的做法）與
//     沒有 ChangeSet 時比對換算（deriveChangeSet 的做法：先比行、再比字）各花多少時間。
// 不連任何伺服器。執行：cd docs/research/eg-walker-bench/bench && ./scripts/fetch-data.sh && npx tsx src/step1/traceVolume.ts
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { performance } from "node:perf_hooks";
import { ChangeSet, Text } from "@codemirror/state";
import { diffArrays, diffChars } from "diff";

const DEBOUNCE_MS = 1500;
type Txn = { time: string; patches: [number, number, string][] };
type Trace = { startContent: string; endContent: string; txns: Txn[] };

const load = (name: string): Trace => JSON.parse(gunzipSync(readFileSync(new URL(`../../data/${name}.json.gz`, import.meta.url))).toString("utf8"));
const doc = (s: string) => Text.of(s.split("\n"));

/** The editing-traces positions count Unicode code points; CodeMirror counts UTF-16 units. */
function utf16At(text: string, cp: number): number {
  let i = 0, n = 0;
  while (n < cp && i < text.length) { const c = text.charCodeAt(i); i += c >= 0xd800 && c <= 0xdbff ? 2 : 1; n++; }
  return i;
}

/** [from, deleted length, inserted text] in base coordinates, from a ChangeSet. */
function triples(cs: ChangeSet): [number, number, string][] {
  const out: [number, number, string][] = [];
  cs.iterChanges((fromA, toA, _fromB, _toB, ins) => { out.push([fromA, toA - fromA, ins.toString()]); });
  return out;
}

/** The line diff then character diff of services/blockAnchors/changes.ts deriveChangeSet, without its merging of short equal stretches
 *  (a stored edit must not re-insert characters that did not change). Same cost model. */
function derive(before: string, after: string): ChangeSet {
  if (before === after) return ChangeSet.empty(before.length);
  const split = (t: string) => t.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const parts = diffArrays(split(before), split(after));
  const specs: { from: number; to: number; insert: string }[] = [];
  let ao = 0, bo = 0, ha = -1, hb = -1;
  const close = () => {
    if (ha < 0) return;
    const oldH = before.slice(ha, ao), newH = after.slice(hb, bo);
    if (oldH.length * newH.length > 4e6) specs.push({ from: ha, to: ao, insert: newH });
    else { let o = ha; for (const p of diffChars(oldH, newH)) { if (p.added) specs.push({ from: o, to: o, insert: p.value }); else if (p.removed) { specs.push({ from: o, to: o + p.value.length, insert: "" }); o += p.value.length; } else o += p.value.length; } }
    ha = -1;
  };
  for (const p of parts) {
    const len = p.value.reduce((n, l) => n + l.length, 0);
    if (!p.added && !p.removed) { close(); ao += len; bo += len; continue; }
    if (ha < 0) { ha = ao; hb = bo; }
    if (p.removed) ao += len; else bo += len;
  }
  close();
  return ChangeSet.of(specs, before.length);
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] ?? 0; };
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0; };
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

/** `perSave`: when a trace's times are not real typing times (automerge-paper: every txn within a second), a save every that many keystroke txns. */
function run(name: string, perSave?: number) {
  const t = load(name);
  let text = t.startContent;
  const saves: { at: number; base: string; after: string; cs: ChangeSet }[] = [];
  let open: { start: number; last: number; base: string; cs: ChangeSet; n: number } | null = null;
  const flush = () => { if (open && !open.cs.empty) saves.push({ at: open.last, base: open.base, after: text, cs: open.cs }); open = null; };
  for (const txn of t.txns) {
    const at = Date.parse(txn.time);
    if (open && (perSave === undefined ? at - open.last >= DEBOUNCE_MS : ++open.n > perSave)) flush();
    if (!open) open = { start: at, last: at, base: text, cs: ChangeSet.empty(text.length), n: 1 };
    for (const [pos, del, ins] of txn.patches) {
      const from = utf16At(text, pos), to = utf16At(text, pos + del);
      const step = ChangeSet.of({ from, to, insert: ins }, text.length);
      open.cs = open.cs.compose(step);
      text = text.slice(0, from) + ins + text.slice(to);
    }
    open.last = at;
  }
  flush();
  if (text !== t.endContent) throw new Error(`${name}: replay does not give the trace's end text`);

  const sections = saves.map((s) => triples(s.cs).length);
  const jsonBytes = saves.map((s) => bytes(JSON.stringify(s.cs.toJSON())));
  const tripleBytes = saves.map((s) => bytes(JSON.stringify(triples(s.cs))));
  const fullBytes = saves.map((s) => bytes(s.after));
  const inserted = saves.reduce((n, s) => n + triples(s.cs).reduce((m, x) => m + x[2].length, 0), 0);
  // CPU: verify the editor's set against the stored body (what the server would do on every save) and derive one when none came.
  const sample = saves.filter((_, i) => i % Math.max(1, Math.floor(saves.length / 400)) === 0);
  const verifyMs: number[] = [], deriveMs: number[] = [], deriveSections: number[] = [];
  for (const s of sample) {
    let t0 = performance.now();
    const cs = ChangeSet.fromJSON(s.cs.toJSON());
    const ok = cs.apply(doc(s.base)).toString() === s.after;
    verifyMs.push(performance.now() - t0);
    if (!ok) throw new Error("verify failed");
    t0 = performance.now();
    const d = derive(s.base, s.after);
    deriveMs.push(performance.now() - t0);
    if (d.apply(doc(s.base)).toString() !== s.after) throw new Error("derive failed");
    deriveSections.push(triples(d).length);
  }
  const first = Date.parse(t.txns[0]!.time), last = Date.parse(t.txns[t.txns.length - 1]!.time);
  const days = new Set(t.txns.map((x) => x.time.slice(0, 10))).size;
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return {
    trace: name, grouping: perSave === undefined ? `idle ${DEBOUNCE_MS} ms` : `every ${perSave} keystroke txns (the trace's times are not typing times)`, keystrokeTxns: t.txns.length, endChars: t.endContent.length, endBytes: bytes(t.endContent),
    spanDays: Math.round((last - first) / 864e5 * 10) / 10, activeDays: days,
    saves: saves.length, savesPerActiveDay: Math.round(saves.length / days),
    sectionsPerSave: { median: median(sections), p95: pct(sections, 0.95), max: Math.max(...sections) },
    editRecordBytes: {
      changeSetJson: { median: median(jsonBytes), p95: pct(jsonBytes, 0.95), total: sum(jsonBytes) },
      triples: { median: median(tripleBytes), p95: pct(tripleBytes, 0.95), total: sum(tripleBytes) },
    },
    insertedUtf16: inserted,
    fullTextPerSaveToday: { median: median(fullBytes), total: sum(fullBytes) },
    cpuMs: { verifyMedian: +median(verifyMs).toFixed(3), verifyP95: +pct(verifyMs, 0.95).toFixed(3), deriveMedian: +median(deriveMs).toFixed(3), deriveP95: +pct(deriveMs, 0.95).toFixed(3),
      deriveSectionsMedian: median(deriveSections), editorSectionsOfSampleMedian: median(sample.map((s) => triples(s.cs).length)) },
  };
}

const blog = run("seph-blog1");
// seph-blog1's own ratio of keystroke txns to saves, used for the trace whose times cannot split saves
const results = [run("automerge-paper", Math.round(blog.keystrokeTxns / blog.saves)), blog];
console.log(JSON.stringify(results, null, 2));
writeFileSync(new URL("../../out/step1-trace.json", import.meta.url), JSON.stringify({ measuredAt: new Date().toISOString(), node: process.version, debounceMs: DEBOUNCE_MS, results }, null, 2) + "\n");
