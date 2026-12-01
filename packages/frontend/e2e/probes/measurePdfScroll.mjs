// npm run build:browser (repo root), then:
//   node e2e/probes/measurePdfScroll.mjs [--dir dist-browser] [--pages 14] [--cpu 4] [--weight 1] [--wide] [--only steady|flick|back] [--long] [--s9] [--out table.md]
// A MEASURING TOOL, NOT A TEST: it prints numbers and never fails, and run-all.mjs does not run it (pdfScrollPicture.mjs and
// pdfContextLost.mjs are the tests). Its numbers depend on the machine; compare a run with another run on the same machine.
// How long a PDF page's sheet is blank while the page is scrolled to: per page, from "any part of the sheet is on screen" to "its
// picture is there", for a steady scroll and for a fast flick, plus pdf.js's draw time, the canvas pixels, and memory.
// The PDF is made here (text, vector shapes, and a big picture on every third page); nothing binary is committed.
// It is Chromium at the Galaxy Tab S9's window (1250 × 780, 2.25 device pixels per CSS px, touch) with the CPU slowed 4×:
// an emulation, not the tablet — its GPU, its memory limits and its browser (Samsung Internet) are not measured.
// Reads: pdfScrollEnv.mjs (the eyes). Prints a Markdown table; with --out also writes it.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { makePdf, openPdfNote } from "./pdfScrollEnv.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const PAGES = Number(arg("pages", 14));
const CPU = Number(arg("cpu", 4));
const dir = arg("dir", "dist-browser");
const out = arg("out", "");
const WIDE = process.argv.includes("--wide");
const S9 = process.argv.includes("--s9");
const WEIGHT = Number(arg("weight", 1));
const pdf = makePdf({ pages: PAGES, imageEvery: 3, weight: WEIGHT });

/** Resident memory of the renderer processes (MB): software-drawn canvases count here, JS heap does not hold them. */
const rendererRssMb = () => {
  try {
    const rows = execFileSync("ps", ["-eo", "rss,args"], { encoding: "utf8" }).split("\n").filter((l) => /--type=renderer/.test(l));
    return rows.reduce((sum, l) => sum + Number(l.trim().split(/\s+/)[0]), 0) / 1024;
  } catch { return NaN; }
};
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const ms = (n) => (Number.isFinite(n) ? `${Math.round(n)}` : "—");

/** Scroll `distance` CSS px down (negative: up) at `speed` px/s. Chromium does not scroll this page from a synthesized touch gesture here, so it is a wheel-style gesture: compositor-driven like a finger scroll, but not a finger. */
async function swipe(session, scroller, distance, speed) {
  const x = Math.round(scroller.x + scroller.width / 2), y = Math.round(scroller.y + scroller.height / 2);
  await session.send("Input.synthesizeScrollGesture", { x, y, yDistance: -distance, speed, gestureSourceType: "mouse", preventFling: false });
}
/** Resolves when every sheet that touches the visible part of the scroller holds a picture; the number is the ms it took. */
const untilPicturesShown = (page, limit = 60_000) => page.evaluate((limit) => new Promise((resolve) => {
  const t0 = performance.now();
  const check = () => {
    const root = document.querySelector(".pagebook-scroll").getBoundingClientRect();
    const blank = [...document.querySelectorAll(".pdf-page-bg")].some((bg) => {
      const r = bg.getBoundingClientRect();
      return r.bottom > root.top && r.top < root.bottom && !bg.querySelector(".pdf-page-canvas > canvas");
    });
    if (!blank) return resolve(performance.now() - t0);
    if (performance.now() - t0 > limit) return resolve(-1);
    requestAnimationFrame(check);
  };
  check();
}), limit);

async function scenario(label, { speed, pagesToScroll, back }) {
  const env = await openPdfNote({ pdf, dir, cpu: CPU, wide: WIDE, s9: S9 });
  try {
    const { page, cdp } = env;
    await untilPicturesShown(page);
    const scroller = await page.locator(".pagebook-scroll").boundingBox();
    const pageHeight = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll(".pdf-page-bg")].slice(0, 2).map((e) => e.getBoundingClientRect()); return b.top - a.top; });
    await page.evaluate(() => { const c = document.querySelector(".pdf-page-canvas > canvas"); window.__eyes.sharpPixelsGuess = c.width * c.height; window.__eyes.reset(); });
    await cdp.send("Performance.enable");
    const rss = [rendererRssMb()];
    const t0 = Date.now();
    for (let i = 0; i < pagesToScroll; i++) { await swipe(cdp, scroller, pageHeight, speed); rss.push(rendererRssMb()); }
    if (back) for (let i = 0; i < back; i++) { await swipe(cdp, scroller, -pageHeight, speed); rss.push(rendererRssMb()); }
    const settle = await untilPicturesShown(page);
    const scrolledMs = Date.now() - t0;
    const heap = (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "JSHeapUsedSize")?.value / 1048576;
    const eyes = await page.evaluate(() => ({ sheets: window.__eyes.sheets, drawn: window.__eyes.drawn, frames: window.__eyes.frames, peakPixels: window.__eyes.peakPixels, sharpPixels: Math.max(0, ...Object.values(window.__eyes.sheets).flatMap((s) => (s.pics ?? []).map((p) => p.pixels))), alive: window.__eyes.pixelsAlive(), released: window.__eyes.released }));
    const waits = [];
    const sharpWaits = [];
    const perPage = {};
    for (const [n, s] of Object.entries(eyes.sheets)) {
      s.onScreen.forEach((entry, k) => {
        const next = s.pictureAt.find((t) => t >= entry.t) ?? null;
        const wait = entry.had ? 0 : next === null ? Infinity : next - entry.t;
        waits.push(wait); (perPage[n] ??= []).push(wait);
        const full = Math.max(...(s.pics ?? []).map((p) => p.pixels), 0);
        const sharp = (s.pics ?? []).find((p) => p.t >= entry.t && p.pixels >= 0.9 * eyes.sharpPixels);
        const had = entry.had && entry.hadSharp;
        sharpWaits.push(had ? 0 : sharp ? sharp.t - entry.t : Infinity); void full;
      });
    }
    return { label, pageHeight: Math.round(pageHeight), pageHeightsScrolled: pagesToScroll, scrolledMs, settle, heap, rssPeak: Math.max(...rss), rssStart: rss[0], waits, sharpWaits, frames: eyes.frames, perPage, drawn: eyes.drawn, peakPixels: eyes.peakPixels, alive: eyes.alive, released: eyes.released, errors: env.errors };
  } finally { await env.close(); }
}

/** What k kept pages cost here: k canvases of the page's size drawn into, resident memory and JS heap before and after. */
async function keptPages(widthPx, heightPx) {
  const env = await openPdfNote({ pdf: makePdf({ pages: 1 }), dir, cpu: 1 });
  try {
    const rows = [];
    const base = { rss: rendererRssMb(), heap: (await env.page.evaluate(() => performance.memory.usedJSHeapSize)) / 1048576 };
    let have = 0;
    for (const k of [1, 3, 5]) {
      await env.page.evaluate(({ k, have, w, h }) => {
        window.__kept ??= [];
        for (let i = have; i < k; i++) {
          const c = document.createElement("canvas"); c.width = w; c.height = h;
          const g = c.getContext("2d"); g.fillStyle = `rgb(${i * 40},120,200)`; for (let y = 0; y < h; y += 64) g.fillRect(0, y, w, 32);
          window.__kept.push(c);
        }
      }, { k, have, w: widthPx, h: heightPx });
      have = k;
      rows.push({ k, rss: rendererRssMb() - base.rss, heap: (await env.page.evaluate(() => performance.memory.usedJSHeapSize)) / 1048576 - base.heap, pixels: k * widthPx * heightPx });
    }
    return rows;
  } finally { await env.close(); }
}

/** A 300-page book: what turning the scroll direction and zooming cost the main thread (script, layout and style time, ms). */
async function longBook() {
  const env = await openPdfNote({ pdf: makePdf({ pages: 300, weight: 1 }), dir, cpu: CPU, wide: WIDE, s9: S9 });
  try {
    const { page, cdp } = env;
    await untilPicturesShown(page);
    const scroller = await page.locator(".pagebook-scroll").boundingBox();
    const pageHeight = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll(".pdf-page-bg")].slice(0, 2).map((e) => e.getBoundingClientRect()); return b.top - a.top; });
    await cdp.send("Performance.enable");
    const busy = async () => { const m = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value])); return (m.ScriptDuration + m.LayoutDuration + m.RecalcStyleDuration) * 1000; };
    const step = async (name, run) => { await untilPicturesShown(page); const before = await busy(); await run(); await untilPicturesShown(page); return [name, Math.round((await busy()) - before)]; };
    await page.mouse.move(scroller.x + scroller.width / 2, scroller.y + scroller.height / 2);
    const rows = [];
    rows.push(await step("scroll down 3 pages", () => swipe(cdp, scroller, pageHeight * 3, 700)));
    rows.push(await step("turn round: up 1 page", () => swipe(cdp, scroller, -pageHeight, 700)));
    rows.push(await step("turn again: down 1 page", () => swipe(cdp, scroller, pageHeight, 700)));
    rows.push(await step("zoom in 3 steps (Ctrl + wheel)", async () => { await page.keyboard.down("Control"); for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -200); await page.keyboard.up("Control"); await page.waitForTimeout(400); }));
    const sheets = await page.evaluate(() => document.querySelectorAll(".pagebook-page").length);
    return { sheets, rows };
  } finally { await env.close(); }
}
if (process.argv.includes("--long")) {
  const { sheets, rows } = await longBook();
  const text = [`Chromium emulating a tablet, CPU ${CPU}× slower; ${sheets} sheets${WIDE ? ", panels closed" : ""}. Main-thread time (script + layout + style, ms) for each step, then the pictures settled:`, "", "| step | ms |", "| --- | --- |", ...rows.map(([n, v]) => `| ${n} | ${v} |`)].join("\n");
  console.log(text);
  if (out) writeFileSync(out, `${text}\n`);
  process.exit(0);
}
const runs = [];
const ONLY = arg("only", "");
if (!ONLY || ONLY === "steady") runs.push(await scenario("steady (700 px/s, one page at a time)", { speed: 700, pagesToScroll: Math.min(8, PAGES - 2), back: 0 }));
if (!ONLY || ONLY === "flick") runs.push(await scenario("flick (5000 px/s, one page at a time)", { speed: 5000, pagesToScroll: Math.min(8, PAGES - 2), back: 0 }));
if (!ONLY || ONLY === "back") runs.push(await scenario("steady, then back up 3 pages", { speed: 700, pagesToScroll: 5, back: 3 }));
const first = runs[0];
const sample = first.drawn[0];
if (ONLY) { const r = first; const blank = r.waits.filter((w) => w > 0); console.log(`${r.label}: ${blank.length}/${r.waits.length} blank on arrival, worst ${blank.includes(Infinity) ? "never" : ms(Math.max(0, ...blank))} ms, sharp median ${ms(median(r.sharpWaits.filter(Number.isFinite)))} ms, still blank after ${r.settle < 0 ? "60 s+" : ms(r.settle)} ms; frames over 34 ms: ${r.frames.filter((f) => f > 34).length} of ${r.frames.length} (worst ${ms(Math.max(0, ...r.frames))} ms)`); process.exit(0); }
const kept = await keptPages(sample ? Math.round(Math.sqrt(sample.pixels * 0.77)) : 1250 * 2, sample ? Math.round(Math.sqrt(sample.pixels / 0.77)) : 1500 * 2);

const lines = [];
lines.push(`Chromium emulating a tablet: window 1250×780, 2.25 device pixels per CSS px, touch, CPU ${CPU}× slower; ${PAGES}-page PDF (text and ${120 * WEIGHT} vector shapes a page; a 1600×1600 picture on pages 2, 5, 8, …). Not the real tablet.`, "");
lines.push("| scroll | sheets that came on screen | blank when they came | median wait for the picture (ms) | worst wait (ms) | pdf.js draw, median (ms) | canvas pixels per page | most canvas pixels alive | median wait for the sharp picture (ms) | still blank after the scroll (ms) | renderer memory start → peak (MB) | JS heap (MB) |");
lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of runs) {
  const blank = r.waits.filter((w) => w > 0);
  lines.push(`| ${r.label} | ${r.waits.length} | ${blank.length} | ${ms(median(blank.filter(Number.isFinite)))} | ${blank.includes(Infinity) ? "never" : ms(Math.max(0, ...blank))} | ${ms(median(r.drawn.map((d) => d.ms)))} | ${r.drawn[0] ? r.drawn[0].pixels.toLocaleString("en") : "—"} | ${r.peakPixels.toLocaleString("en")} | ${ms(median(r.sharpWaits.filter(Number.isFinite)))} | ${r.settle < 0 ? "not within 60 s" : ms(r.settle)} | ${Math.round(r.rssStart)} → ${Math.round(r.rssPeak)} | ${Math.round(r.heap)} |`);
}
lines.push("", "Draw time per page (ms, first scenario): " + first.drawn.map((d) => `p${d.page} ${Math.round(d.ms)}`).join(", "), "", "Wait for the picture, per page (ms; 0 = the picture was already there; `never` = none came):", "");
for (const r of runs) {
  lines.push(`- ${r.label}: frames over 34 ms ${r.frames.filter((f) => f > 34).length} of ${r.frames.length}; ${Object.entries(r.perPage).map(([n, w]) => `p${n} ${w.map((x) => (Number.isFinite(x) ? Math.round(x) : "never")).join("/")}`).join(", ")}`);
}
lines.push("", "Memory for k finished pages kept (canvases of the page's size, drawn into):", "", "| pages kept | canvas pixels | renderer memory added (MB) | JS heap added (MB) |", "| --- | --- | --- | --- |");
for (const row of kept) lines.push(`| ${row.k} | ${row.pixels.toLocaleString("en")} | ${Math.round(row.rss)} | ${Math.round(row.heap)} |`);
const text = lines.join("\n");
console.log(text);
if (out) writeFileSync(out, `${text}\n`);
const errors = runs.flatMap((r) => r.errors);
if (errors.length) console.log(`\npage errors: ${errors.join(" | ")}`);
