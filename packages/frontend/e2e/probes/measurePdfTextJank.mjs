// npm run build:browser (repo root), then:
//   node e2e/probes/measurePdfTextJank.mjs [--dir dist-browser] [--against <another build's dir>] [--runs 3] [--pages 20] [--cpu 6] [--fonts 192] [--profile] [--out table.md]
// A MEASURING TOOL, NOT A TEST: it prints numbers and never fails (issue #3275: a PDF of many small Type 3 fonts is slow to scroll and zoom).
// Long tasks (PerformanceObserver "longtask": the main thread held for 50 ms or more) while a PDF note is opened until it is sharp,
// scrolled eight times, and zoomed in; their sum and the longest, for a made-up Type 3 Chinese PDF and for the same pages without
// Type 3 fonts. With --against, the same steps run on a second build, the two builds taking turns so the machine's drift hits both.
// A Pixel 5 window with the CPU slowed, headless (no GPU): an emulation, not a phone. Compare runs of one machine only.
// --profile also prints where the main thread's time went during the scroll and the zoom (CPU profile, self time).
import { writeFileSync } from "node:fs";
import { makePdf, openPdfNote } from "./pdfScrollEnv.mjs";

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const PAGES = Number(arg("pages", 20));
const CPU = Number(arg("cpu", 6));
const RUNS = Number(arg("runs", 3));
const PROFILE = process.argv.includes("--profile");
const builds = [arg("dir", "dist-browser"), arg("against", "")].filter(Boolean);
const pdfs = {
  "Type 3": makePdf({ pages: PAGES, type3Fonts: Number(arg("fonts", 192)), weight: 0.2 }),
  "no Type 3": makePdf({ pages: PAGES, weight: 0.2 }),
};

const OBSERVE = `(() => {
  window.__long = [];
  new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__long.push({ start: e.startTime, ms: e.duration }); }).observe({ type: "longtask", buffered: true });
})();`;

/** Waits until every sheet on screen has a sharp picture and a finished text layer, and then 1.5 s pass with no long task.
 *  Resolves the time (performance.now) the screen was first complete. */
const settled = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const t0 = performance.now();
  let done = 0;
  const check = () => {
    const root = document.querySelector(".pagebook-scroll").getBoundingClientRect();
    const onScreen = [...document.querySelectorAll(".pdf-page-bg")].filter((bg) => { const r = bg.getBoundingClientRect(); return r.bottom > root.top && r.top < root.bottom; });
    const ok = onScreen.length > 0 && onScreen.every((bg) => bg.dataset.pdfPicture === "sharp" && !bg.dataset.pdfDraw && bg.querySelector(".pdf-text-layer .endOfContent"));
    const now = performance.now();
    if (ok && !done) done = now;
    if (!ok) done = 0;
    const last = window.__long.at(-1);
    if (done && now - Math.max(done, last ? last.start + last.ms : 0) > 1500) return resolve(done);
    if (now - t0 > 400_000) return reject(new Error(`the pages did not settle in 400 s: ${JSON.stringify(onScreen.map((b) => ({ ...b.dataset, end: !!b.querySelector(".endOfContent") })))} long=${JSON.stringify(window.__long.slice(-3))}`));
    setTimeout(check, 100);
  };
  check();
}));

const tasksFrom = (page, from) => page.evaluate((from) => {
  const tasks = window.__long.filter((t) => t.start + t.ms > from);
  return { sum: tasks.reduce((s, t) => s + t.ms, 0), max: Math.max(0, ...tasks.map((t) => t.ms)) };
}, from);
const now = (page) => page.evaluate(() => performance.now());

function selfTimes(profile) {
  const self = new Map();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => {
    const f = byId.get(id).callFrame;
    const name = `${f.functionName || "(anonymous)"} ${f.url.split("/").pop()}:${f.lineNumber}:${f.columnNumber}`;
    self.set(name, (self.get(name) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
  });
  return [...self].filter(([name]) => !name.startsWith("(idle)")).sort((a, b) => b[1] - a[1]).slice(0, 15);
}

async function run(dir, pdf) {
  const env = await openPdfNote({ pdf, dir, cpu: CPU, engine: "mobile-chrome", throttleFirst: true, initScript: OBSERVE });
  try {
    const { page, cdp } = env;
    const t0 = Date.now();
    const step = (name) => process.env.JANK_TRACE && console.log(`  ${name} done at ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    const open = await settled(page);
    step("open");
    const result = { "open: sharp after (ms)": open, open: await tasksFrom(page, 0) };
    const box = await page.locator(".pagebook-scroll").boundingBox();
    const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
    const scroll = async () => { for (let i = 0; i < 8; i++) await cdp.send("Input.synthesizeScrollGesture", { x, y, yDistance: -450, speed: 1200, gestureSourceType: "mouse", preventFling: true }); };
    if (PROFILE) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.start"); }
    let from = await now(page);
    await scroll();
    await settled(page);
    result.scroll = await tasksFrom(page, from);
    step("scroll");
    from = await now(page);
    await page.mouse.move(x, y);
    await page.keyboard.down("Control");
    for (let i = 0; i < 2; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(60); }
    await page.keyboard.up("Control");
    await settled(page);
    result.zoom = await tasksFrom(page, from);
    step("zoom");
    from = await now(page);
    await scroll();
    await settled(page);
    result["scroll zoomed"] = await tasksFrom(page, from);
    if (PROFILE) result.profile = selfTimes((await cdp.send("Profiler.stop")).profile);
    if (env.errors.length) console.log(`page errors: ${env.errors.join(" | ")}`);
    return result;
  } finally { await env.close(); }
}

const rows = [];
for (const [kind, pdf] of Object.entries(pdfs)) {
  for (let i = 1; i <= RUNS; i++) {
    for (const dir of builds) {
      const r = await run(dir, pdf);
      rows.push({ kind, dir, i, r });
      console.log(`${kind}, run ${i}, ${dir}: ${JSON.stringify({ ...r, profile: undefined })}`);
      if (r.profile) console.log(r.profile.map(([name, ms]) => `  ${Math.round(ms)} ms  ${name}`).join("\n"));
    }
  }
}
const STEPS = ["open", "scroll", "zoom", "scroll zoomed"];
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const cell = (values) => `${Math.round(median(values))} (${values.map((v) => Math.round(v)).join("/")})`;
const label = (dir, i) => (builds.length > 1 ? (i === 0 ? "this" : "against") : dir);
const lines = [`Pixel 5 window, CPU ${CPU}× slower, headless; ${PAGES}-page PDFs. Median (each of ${RUNS} runs), ms. Long tasks: sum / longest.`, "",
  `| PDF | measure | ${builds.map(label).join(" | ")} |`, `| --- | --- | ${builds.map(() => "---").join(" | ")} |`];
for (const kind of Object.keys(pdfs)) {
  const of = (dir) => rows.filter((row) => row.kind === kind && row.dir === dir).map((row) => row.r);
  lines.push(`| ${kind} | open until sharp | ${builds.map((d) => cell(of(d).map((r) => r["open: sharp after (ms)"]))).join(" | ")} |`);
  for (const step of STEPS) for (const [key, name] of [["sum", "long tasks, sum"], ["max", "longest"]]) lines.push(`| ${kind} | ${step}: ${name} | ${builds.map((d) => cell(of(d).map((r) => r[step][key]))).join(" | ")} |`);
}
console.log(`\n${lines.join("\n")}`);
if (arg("out", "")) writeFileSync(arg("out", ""), `${lines.join("\n")}\n`);
