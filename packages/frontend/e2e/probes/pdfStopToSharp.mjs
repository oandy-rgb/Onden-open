// After build:browser: node e2e/probes/pdfStopToSharp.mjs [runs] [--dir=dist-browser] — how long a phone waits for a sharp PDF page.
// Phone window (390 px, DPR 2.75), 70 landscape slides with embedded fonts, vector figures and a picture on every 5th, about three
// to a screen. The whole renderer process is stopped 5/6 of the time (SIGSTOP/SIGCONT, Linux), so main thread and workers are
// slowed alike (DevTools' CPU throttling slows the main thread only). A MEASURING TOOL: it prints numbers and never fails;
// emulation in Chromium, not a phone.
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { openPdfNote } from './pdfScrollEnv.mjs';
import { playwright } from '../layout-audit/env.mjs';

const require = createRequire(import.meta.url);
const PAGES = 70;

/** Slides printed by Chromium: real embedded TrueType subsets (KaTeX maths faces and DejaVu), SVG curves, a picture on every 5th. */
async function makeSlides() {
  const face = (name, file) => `@font-face{font-family:${name};src:url(data:font/ttf;base64,${readFileSync(require.resolve(`katex/dist/fonts/${file}`)).toString('base64')})}`;
  let body = '';
  for (let n = 1; n <= PAGES; n++) {
    const curve = k => Array.from({ length: 60 }, (_, i) => `${i ? 'L' : 'M'}${i * 7} ${120 + Math.sin((i + n * 3 + k * 11) / 6) * (30 + k * 8)}`).join('');
    const figure = Array.from({ length: 8 }, (_, k) => `<path d="${curve(k)}" fill="none" stroke="hsl(${(k * 45 + n * 7) % 360} 70% 40%)" stroke-width="1.5"/>`).join('')
      + Array.from({ length: 120 }, (_, k) => `<circle cx="${(k * 37 + n * 13) % 420}" cy="${(k * 53) % 240}" r="${2 + k % 5}" fill="hsl(${(k * 17) % 360} 60% 60% / .6)"/>`).join('');
    body += `<section><h1>投影片 ${n}：Fourier 級數與收斂</h1><ul>${Array.from({ length: 5 }, (_, i) => `<li>第 ${i + 1} 點 — the quick brown fox jumps over the lazy dog, page ${n}</li>`).join('')}</ul>
<p class="m">∑<sub>k=1</sub><sup>∞</sup> <i>a</i><sub>k</sub> cos(<i>kx</i>) + <i>b</i><sub>k</sub> sin(<i>kx</i>) = <i>f</i>(<i>x</i>), ∫<sub>−π</sub><sup>π</sup> |<i>f</i>|² d<i>x</i> &lt; ∞</p>
<svg width="420" height="240">${figure}</svg>${n % 5 === 0 ? `<canvas id="c${n}" width="600" height="400"></canvas>` : ''}</section>`;
  }
  const browser = await playwright.chromium.launch();
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>${face('km', 'KaTeX_Main-Regular.ttf')}${face('ki', 'KaTeX_Math-Italic.ttf')}
@page{size:960px 540px;margin:0}body{margin:0;font-family:DejaVu Sans}section{position:relative;width:960px;height:540px;overflow:hidden;break-after:page;padding:24px 40px;box-sizing:border-box}
h1{font-size:30px;margin:0 0 8px}li{font-size:16px}.m{font:24px km}.m i{font-family:ki}svg{position:absolute;left:40px;bottom:20px}canvas{position:absolute;right:30px;bottom:30px;width:300px;height:200px}</style>${body}`);
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const c of document.querySelectorAll('canvas')) {
      const g = c.getContext('2d');
      for (let y = 0; y < 400; y += 4) for (let x = 0; x < 600; x += 4) { g.fillStyle = `hsl(${(x * 3 + y * 7 + Number(c.id.slice(1)) * 11) % 360} 60% ${30 + (x * y) % 50}%)`; g.fillRect(x, y, 4, 4); }
    }
  });
  const pdf = await page.pdf({ width: '960px', height: '540px', printBackground: true });
  await browser.close();
  return pdf;
}

/** Slow every renderer process this script's browser started, `on` ms running and `off` ms stopped. */
function throttleProcesses(on = 4, off = 20) {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 1 << 24 }).trim().split('\n').map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/));
  const mine = new Set([String(process.pid)]);
  for (let grew = true; grew;) { grew = false; for (const [, pid, ppid] of rows) if (mine.has(ppid) && !mine.has(pid)) { mine.add(pid); grew = true; } }
  const pids = rows.filter(([, pid, , args]) => mine.has(pid) && args.includes('--type=renderer')).map(r => r[1]);
  if (!pids.length) throw Error('no renderer process found');
  const child = spawn('python3', ['-I', '-c', `
import os,signal,sys,time
pids=[int(a) for a in sys.argv[1:]]
def send(s):
    for p in pids:
        try: os.kill(p,s)
        except ProcessLookupError: pass
def stop(*_):
    send(signal.SIGCONT); sys.exit(0)
signal.signal(signal.SIGTERM,stop)
while True:
    send(signal.SIGCONT); time.sleep(${on / 1000}); send(signal.SIGSTOP); time.sleep(${off / 1000})
`, ...pids]);
  return () => new Promise(done => { child.on('exit', done); child.kill('SIGTERM'); });
}

/** Every canvas the page makes, so that pixels kept off the page are counted too (a released canvas is 0 wide). */
const CANVASES = `(() => {
  const made = [];
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    const el = create.call(this, tag, ...rest);
    if (String(tag).toLowerCase() === 'canvas') made.push(el);
    return el;
  };
  window.__canvasPixels = () => made.reduce((n, c) => n + c.width * c.height, 0);
})();`;

/** What the reader sees, and what is held: share of the visible sheet height that is not sharp, all canvas pixels. */
const LOOK = () => {
  window.__look = () => {
    const view = document.querySelector('.pagebook-scroll').getBoundingClientRect();
    let seen = 0, soft = 0;
    for (const sheet of document.querySelectorAll('[data-pdf-page]')) {
      const r = sheet.getBoundingClientRect();
      const h = Math.max(0, Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top));
      if (!h) continue;
      seen += h;
      if (sheet.dataset.pdfPicture !== 'sharp') soft += h;
    }
    return { soft: seen ? soft / seen : 0, pixels: window.__canvasPixels() };
  };
};

/** `down` screens a second for `ms`, or (negative) back up; then still until every page on screen is sharp. */
const scroll = ({ screens, ms }) => new Promise(resolve => {
  const view = document.querySelector('.pagebook-scroll');
  const start = view.scrollTop, speed = screens * view.clientHeight / 1000;
  let t0, last, soft = 0, total = 0, peak = 0, stopped, still = 0;
  const step = () => {
    const now = performance.now();
    t0 ??= now; last ??= now;
    const dt = now - last; last = now;
    const seen = window.__look();
    peak = Math.max(peak, seen.pixels);
    if (stopped === undefined) {
      view.scrollTop = start + speed * (now - t0);
      soft += seen.soft * dt; total += dt;
      if (now - t0 >= ms) stopped = now;
    } else if (seen.soft === 0 || now - stopped > 60_000) {
      still = now - stopped;
      resolve({ softPct: Math.round(soft / total * 100), stopToSharp: Math.round(still), peakPixels: peak });
      return;
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
});

const SCENARIOS = [
  { name: 'fast', screens: 4, ms: 4000 },
  { name: 'medium', screens: 1.5, ms: 4000 },
  { name: 'slow', screens: 0.4, ms: 8000 },
  { name: 'back', screens: -1.5, ms: 2000 },
];

async function run(pdf, dir) {
  const env = await openPdfNote({ pdf, phone: true, cpu: 1, dir, initScript: CANVASES });
  let stop = null;
  try {
    const { page } = env;
    await page.waitForSelector('[data-pdf-page="1"][data-pdf-picture="sharp"]', { timeout: 60_000 });
    await page.waitForTimeout(3000);
    stop = throttleProcesses();
    await page.evaluate(LOOK);
    await page.evaluate(() => {
      window.__long = [];
      new PerformanceObserver(list => window.__long.push(...list.getEntries().map(e => e.duration))).observe({ entryTypes: ['longtask'] });
      window.__eyes.reset();
    });
    const out = {};
    for (const { name, screens, ms } of SCENARIOS) {
      await page.evaluate(() => { window.__long = []; });
      const result = await page.evaluate(scroll, { screens, ms });
      out[name] = { ...result, longSum: await page.evaluate(() => Math.round(window.__long.reduce((a, b) => a + b, 0))) };
      await page.waitForTimeout(2000);
    }
    out.drawn = await page.evaluate(() => window.__eyes.drawn.filter(d => d.pixels > 300_000).length);
    await stop(); stop = null;
    if (env.errors.length) throw Error(env.errors.join('\n'));
    return out;
  } finally {
    if (stop) await stop();
    await env.close();
  }
}

const runs = Number(process.argv.slice(2).find(a => /^\d+$/.test(a)) ?? 3);
const dir = process.argv.find(a => a.startsWith('--dir='))?.slice(6) ?? 'dist-browser';
const pdf = await makeSlides();
const results = [];
for (let i = 0; i < runs; i++) { results.push(await run(pdf, dir)); console.log(JSON.stringify(results.at(-1))); }
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const table = Object.fromEntries(SCENARIOS.map(({ name }) => [name, Object.fromEntries(Object.keys(results[0][name]).map(k => [k, median(results.map(r => r[name][k]))]))]));
console.log(JSON.stringify({ dir, median: table, drawn: median(results.map(r => r.drawn)) }));
