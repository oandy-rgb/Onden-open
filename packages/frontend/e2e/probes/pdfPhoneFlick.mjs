// The `--phone` run of pdfFastLanding.mjs. A MEASURING TOOL: it prints numbers and never fails; emulation, not a phone.
import { makePdf, openPdfNote } from './pdfScrollEnv.mjs';

const arg = (name, fallback) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback);

/** Every canvas of every sheet, and which sheets on screen have none. */
const EYES = `window.__flick = () => {
  const view = document.querySelector('.pagebook-scroll').getBoundingClientRect();
  let shown = 0, blank = 0, sheets = 0, unsharp = 0, unpictured = 0;
  for (const bg of document.querySelectorAll('.pdf-page-bg')) {
    const r = bg.getBoundingClientRect();
    const height = Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top);
    if (height <= 0) continue;
    sheets++; shown += height;
    if (!bg.querySelector('canvas')) { blank += height; unpictured++; }
    if (bg.dataset.pdfPicture !== 'sharp') unsharp++;
  }
  let pixels = 0;
  for (const c of document.querySelectorAll('.pdf-page-bg canvas')) pixels += c.width * c.height;
  return { sheets, blank: shown ? blank / shown : 0, unsharp, unpictured, pixels };
};`;

export async function run() {
  const pages = Number(process.argv.slice(2).find((a) => /^\d+$/.test(a)) ?? 70);
  const wait = arg('wait', 15_000);
  const env = await openPdfNote({ pdf: makePdf({ pages, imageEvery: 3, weight: 1, type3Fonts: 24, slides: true }), phone: true, cpu: 6, dir: process.env.PDF_BUILD, initScript: EYES });
  try {
    const { page } = env;
    await page.waitForSelector('[data-pdf-page="1"][data-pdf-picture="sharp"]', { timeout: 120_000 });
    await page.waitForTimeout(wait);
    const result = await page.evaluate(async () => {
      const frame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(performance.now())));
      const view = document.querySelector('.pagebook-scroll');
      let long = 0, pixels = 0;
      new PerformanceObserver((list) => { for (const e of list.getEntries()) long += e.duration; }).observe({ type: 'longtask' });
      // Down the book at about two screens a second, then halfway back: no frame is still.
      const bottom = view.scrollHeight - view.clientHeight;
      let last = await frame(), blankTime = 0, time = 0;
      for (const target of [bottom, bottom / 2]) {
        while (Math.abs(view.scrollTop - target) > 2) {
          const now = await frame();
          const dt = now - last; last = now;
          const seen = window.__flick();
          blankTime += seen.blank * dt; time += dt; pixels = Math.max(pixels, seen.pixels);
          const step = Math.min(Math.abs(target - view.scrollTop), view.clientHeight * 2 * Math.min(dt, 100) / 1000);
          view.scrollTop += Math.sign(target - view.scrollTop) * Math.max(3, step);
        }
      }
      const stop = performance.now();
      let picture, sharp;
      while (sharp === undefined && performance.now() - stop < 30_000) {
        const seen = window.__flick(); pixels = Math.max(pixels, seen.pixels);
        const ms = Math.round(performance.now() - stop);
        if (!seen.unpictured) picture ??= ms;
        if (!seen.unsharp) sharp = ms;
        await frame();
      }
      return { blankShare: +(blankTime / time).toFixed(3), scrolledMs: Math.round(time), stopToPictureMs: picture, stopToSharpMs: sharp, longTaskMs: Math.round(long), peakCanvasPixels: pixels };
    });
    console.log(JSON.stringify({ pages, waitedMs: wait, ...result }));
    if (env.errors.length) throw Error(env.errors.join('\n'));
  } finally { await env.close(); }
}
