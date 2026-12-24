#!/usr/bin/env node
// Before vs after for the screens gate (scripts/ci/screensGate.sh): pairs the pictures of two runs, counts the pixels that
// differ, writes one side-by-side picture per pair (before | after | the differing pixels in red), an index.html to look at them,
// a Markdown summary (the CI job summary), and decides.
//   node e2e/screens/tool/compare.mjs steps  <before folder> <after folder> --out <folder> [--summary <file>] [--unchanged "<reason>" | --groups <json>]
//   node e2e/screens/tool/compare.mjs sheets <before folder> <after folder> --out <folder> [--summary <file>] [--unchanged "<reason>" | --groups <json>]
// --groups: one entry per PR (scripts/ci/screensGate.sh writes it; a merge train has several), judged one by one (see verdict).
// steps: two outputs of tool/run.mjs. Fails when a walk failed on the branch's build, or when every step's picture is pixel for
// pixel the one of main's build (the script looks at a screen the change does not reach) unless 「畫面不變：<reason>」 was given.
// A step main's build cannot do (a new screen) counts as changed; main's own failures never fail the gate.
// sheets: two contact-sheet folders of the style census (e2e/style-census/run.mjs --sheets): one picture per screen × width ×
// theme. Fails when a screen main's build drew is missing on the branch, or when every picture is identical (same exemption).
// The pixels are compared in Chromium (a canvas), so no image library is needed (as e2e/style-census/sheets.mjs draws its montages).
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launch } from "../../layout-audit/env.mjs";

/** Chromium draws the anti-aliased edge of a rounded corner a few steps (of 255) lighter or darker from one run to the next: seen, same build,
 *  same steps, 1 to 3 steps on up to 280 pixels of a 1440×900 picture, more on a busy machine. A channel within this many steps counts as the
 *  same pixel: noise taken for a change would let a script that never reaches the changed screen pass. */
export const CHANNEL_TOLERANCE = 4;

/**
 * Compare two PNGs in `page` (a blank Chromium page). before may be null (no such picture before). Returns { ratio } — the share of
 * pixels that differ by more than CHANNEL_TOLERANCE in some channel (a different size counts every pixel) — and, with draw, `png`:
 * one picture of before | after | the differing pixels in red.
 */
export async function pixelDiff(page, before, after, { draw = false } = {}) {
  if (before && before.equals(after) && !draw) return { ratio: 0 };
  const r = await page.evaluate(async ([a, b, tol, draw]) => {
    const load = (src) => new Promise((ok, no) => { if (!src) return ok(null); const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
    const [before, after] = await Promise.all([load(a), load(b)]);
    const w = after.width, h = after.height, gap = 12;
    const sameSize = before && before.width === w && before.height === h;
    const pixels = (img) => { const c = new OffscreenCanvas(w, h); const x = c.getContext("2d"); if (img) x.drawImage(img, 0, 0); return x.getImageData(0, 0, w, h); };
    const pa = pixels(sameSize ? before : null), pb = pixels(after);
    const diff = new ImageData(w, h);
    let n = 0;
    for (let i = 0; i < pb.data.length; i += 4) {
      const same = sameSize && [0, 1, 2, 3].every((k) => Math.abs(pa.data[i + k] - pb.data[i + k]) <= tol);
      if (!same) n++;
      if (draw) diff.data.set(same ? [pb.data[i], pb.data[i + 1], pb.data[i + 2], 40] : [230, 0, 40, 255], i);
    }
    if (!draw) return { ratio: n / (w * h) };
    const c = document.createElement("canvas");
    c.width = w * 3 + gap * 2; c.height = h;
    const x = c.getContext("2d");
    x.fillStyle = "#888"; x.fillRect(0, 0, c.width, c.height);
    if (before) x.drawImage(before, 0, 0); else { x.fillStyle = "#ddd"; x.fillRect(0, 0, w, h); x.fillStyle = "#333"; x.font = `${Math.round(w / 16)}px sans-serif`; x.fillText("改前沒有這一張", w / 10, h / 2); }
    x.drawImage(after, w + gap, 0);
    const d = new OffscreenCanvas(w, h); d.getContext("2d").putImageData(diff, 0, 0);
    x.fillStyle = "#fff"; x.fillRect(2 * (w + gap), 0, w, h); x.drawImage(d, 2 * (w + gap), 0);
    return { ratio: n / (w * h), png: c.toDataURL("image/png") };
  }, [before ? `data:image/png;base64,${before.toString("base64")}` : null, `data:image/png;base64,${after.toString("base64")}`, CHANNEL_TOLERANCE, draw]);
  return r.png ? { ratio: r.ratio, png: Buffer.from(r.png.split(",")[1], "base64") } : r;
}

/** Compare pairs { before, after, out } of files (before may be null) and write each side-by-side picture. Returns { changed, ratio } per pair. */
export async function comparePictures(pairs) {
  const browser = await launch();
  const page = await browser.newPage();
  const results = [];
  try {
    for (const pair of pairs) {
      const r = await pixelDiff(page, pair.before ? readFileSync(pair.before) : null, readFileSync(pair.after), { draw: true });
      writeFileSync(pair.out, r.png);
      results.push({ changed: r.ratio > 0, ratio: r.ratio });
    }
  } finally {
    await browser.close();
  }
  return results;
}

const pct = (ratio) => (ratio === 0 ? "一樣" : `改了 ${ratio < 0.001 ? "<0.1" : (ratio * 100).toFixed(1)}%`);
const readResult = (dir) => (existsSync(join(dir, "result.json")) ? JSON.parse(readFileSync(join(dir, "result.json"), "utf8")).results : []);

/** steps mode: rows to show, the problems that fail the gate, and whether anything changed at all. */
export async function compareSteps(beforeDir, afterDir, outDir) {
  mkdirSync(outDir, { recursive: true });
  const before = readResult(beforeDir), after = readResult(afterDir);
  const problems = [], rows = [], pairs = [];
  if (after.length === 0) problems.push("改後的建置沒有跑出任何結果");
  for (const a of after) {
    if (!a.ok) problems.push(`${a.id} @ ${a.width}：${a.why}`);
    const b = before.find((x) => x.script === a.script && x.width === a.width);
    for (const step of a.steps.filter((s) => s.file)) {
      const bs = b?.steps.find((s) => s.i === step.i && s.name === step.name && s.file);
      const out = join(outDir, `${a.id}__${a.width}__${String(step.i).padStart(2, "0")}.png`);
      pairs.push({ before: bs ? join(beforeDir, bs.file) : null, after: join(afterDir, step.file), out });
      rows.push({ script: a.id, name: a.name, width: a.width, step: `${step.i}. ${step.name}`, out, beforeWhy: bs ? null : b ? (b.why ?? "改前沒有這一步") : "改前沒有跑" });
    }
    for (const p of a.problems.filter((p) => !p.failing)) rows.push({ script: a.id, name: a.name, width: a.width, note: `${p.kind}：${p.text}` });
  }
  const pics = rows.filter((r) => r.out);
  const results = pairs.length ? await comparePictures(pairs) : [];
  pics.forEach((r, i) => Object.assign(r, results[i]));
  return { rows, problems, anyChanged: results.some((r) => r.changed) };
}

/** sheets mode: one row per screen × width × theme picture of the style census. */
export async function compareSheets(beforeDir, afterDir, outDir) {
  mkdirSync(outDir, { recursive: true });
  const pngs = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".png") && !f.startsWith("montage__")) : []);
  const before = new Set(pngs(beforeDir)), after = pngs(afterDir);
  const problems = [...before].filter((f) => !after.includes(f)).map((f) => `改後的建置沒畫出 ${f.replace(/\.png$/, "")}（改前有）`);
  if (after.length === 0) problems.push("改後的聯絡表是空的");
  const rows = after.sort().map((f) => {
    const [screen, size, theme] = f.replace(/\.png$/, "").split("__");
    return { script: "聯絡表", name: screen, width: `${size} ${theme}`, step: screen, out: join(outDir, f), file: f, beforeWhy: before.has(f) ? null : "改前沒有這張" };
  });
  const results = await comparePictures(rows.map((r) => ({ before: before.has(r.file) ? join(beforeDir, r.file) : null, after: join(afterDir, r.file), out: r.out })));
  rows.forEach((r, i) => Object.assign(r, results[i]));
  return { rows, problems, anyChanged: results.some((r) => r.changed) };
}

const SAME_EVERYWHERE = "每一張改後的圖都和改前一模一樣：腳本看的不是這次改到的畫面。改看對的畫面；確實看不出差別（例如只改了沒畫出來的狀態）就在 PR 說明寫一行「畫面不變：<原因>」";

/**
 * The verdict: the problems, plus "nothing changed" unless a reason was written. `unchanged` is either one reason (or null) for the
 * whole comparison, or the screens gate's groups — one per PR of a branch or a merge train, `{ label, scripts: [script id], unchanged }` —
 * judged one by one: a PR whose own scripts' pictures are all identical is refused, even when another PR in the train changed something.
 */
export function verdict({ problems, anyChanged, rows = [] }, unchanged) {
  const all = [...problems];
  if (!Array.isArray(unchanged)) {
    if (!anyChanged && !unchanged) all.push(SAME_EVERYWHERE);
    return all;
  }
  for (const g of unchanged) {
    const mine = rows.filter((r) => r.out && g.scripts.includes(r.script));
    if (mine.length && !mine.some((r) => r.changed) && !g.unchanged) all.push(`${g.label}：${SAME_EVERYWHERE}`);
  }
  return all;
}

function writeOutputs(outDir, mode, { rows }, problems, unchanged, summaryFile) {
  const rel = (p) => p.slice(outDir.length + 1);
  const html = [`<!doctype html><meta charset="utf-8"><title>改前改後</title><style>body{font:14px sans-serif;margin:16px;background:#f4f1ea}img{max-width:100%;border:1px solid #999}h2{margin-top:32px}.bad{color:#b00}</style>`,
    `<h1>改前改後（${mode === "sheets" ? "聯絡表" : "操作腳本"}）</h1><p>每張圖：左＝改前（main 的分叉點）｜中＝改後（這個分支）｜右＝不一樣的像素（紅）。</p>`,
    ...(problems.length ? [`<ul class="bad">${problems.map((p) => `<li>${p.replace(/</g, "&lt;")}</li>`).join("")}</ul>`] : ["<p>通過。</p>"]),
    ...rows.filter((r) => r.out).map((r) => `<h2>${r.script}｜${r.width}｜${r.step}</h2><p>${pct(r.ratio ?? 1)}${r.beforeWhy ? `（${r.beforeWhy}）` : ""}</p><img src="${rel(r.out)}" loading="lazy">`)];
  writeFileSync(join(outDir, "index.html"), html.join("\n"));
  const md = [`### 畫面前後對照（${mode === "sheets" ? "全域樣式：聯絡表" : "操作腳本"}）`, "",
    problems.length ? `**沒過**：\n${problems.map((p) => `- ${p}`).join("\n")}` : `**通過**${typeof unchanged === "string" ? `（畫面不變：${unchanged}）` : ""}`, "",
    "| 腳本 | 寬度 | 步驟 | 改前 → 改後 |", "| --- | --- | --- | --- |",
    ...rows.map((r) => (r.out ? `| ${r.script} | ${r.width} | ${r.step} | ${r.beforeWhy ? `新的（${r.beforeWhy}）` : pct(r.ratio)} |` : `| ${r.script} | ${r.width} | 記下（不算失敗） | ${r.note} |`)), "",
    "圖在這一輪的 artifact「screens-before-after」：下載解開後打開 `index.html`，每一步是一張「改前｜改後｜不一樣的像素」並排圖。合併前要有人看過，在審查留言寫「畫面已看：」逐點通過或不通過。"];
  if (summaryFile) appendFileSync(summaryFile, `${md.join("\n")}\n`);
  return md.join("\n");
}

export async function main(argv) {
  const opt = (name) => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; argv.splice(i, 2); return v; };
  const outDir = resolve(opt("--out") ?? "e2e/screens/out/compare");
  const summary = opt("--summary");
  const groups = opt("--groups");
  const unchanged = groups ? JSON.parse(groups) : (opt("--unchanged") ?? "").trim() || null;
  const [mode, beforeDir, afterDir] = argv;
  if (!["steps", "sheets"].includes(mode) || !beforeDir || !afterDir) { console.error("usage: compare.mjs steps|sheets <before> <after> --out <folder> [--summary <file>] [--unchanged <reason> | --groups <json>]"); return 2; }
  mkdirSync(outDir, { recursive: true });
  const judged = mode === "steps" ? await compareSteps(resolve(beforeDir), resolve(afterDir), outDir) : await compareSheets(resolve(beforeDir), resolve(afterDir), outDir);
  const problems = verdict(judged, unchanged);
  console.log(writeOutputs(outDir, mode, judged, problems, unchanged, summary));
  return problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(await main(process.argv.slice(2)));
