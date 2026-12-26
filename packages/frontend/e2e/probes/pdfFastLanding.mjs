// After build:browser: node e2e/probes/pdfFastLanding.mjs [pages] [weight] [--images]. PDF_BUILD selects a control build.
// `--phone [pages] [--wait=ms]`: a phone window (390 px, DPR 2.75, CPU 6x), landscape slides with pictures and many small fonts,
// flicked through without stopping: the share of the screen that is blank meanwhile, and what follows the stop.
// Force large scroll offsets over consecutive frames; measure from the last write until
// the target has a picture and until it is sharp. Not a physical gesture or GPU timing.
import { makePdf, openPdfNote } from './pdfScrollEnv.mjs';

if (process.argv.includes('--phone')) { await (await import('./pdfPhoneFlick.mjs')).run(); process.exit(0); }
const pages = Number(process.argv[2] ?? 300);
const weight = Number(process.argv[3] ?? 1);
const env = await openPdfNote({ pdf: makePdf({ pages, imageEvery: 3, weight }), s9: true, cpu: 4, dir: process.env.PDF_BUILD });
try {
  const { page } = env;
  await page.waitForSelector('[data-pdf-page="1"][data-pdf-picture="sharp"]');
  for (const fraction of [0.3, 0.8, 0.2, 0.9, 0.5]) {
    const landing = Math.round(fraction * pages);
    const n = process.argv.includes('--images') ? 2 + 3 * Math.round((landing - 2) / 3) : landing;
    const result = await page.evaluate(async n => {
      const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())));
      const view = document.querySelector('.pagebook-scroll');
      const target = view.querySelector(`[data-pdf-page="${n}"]`);
      const start = view.scrollTop;
      const distance = target.getBoundingClientRect().top - view.getBoundingClientRect().top;
      const began = await frame();
      for (let i = 1; i < 8; i++) {
        view.scrollTop = start + distance * i / 8;
        await frame();
      }
      const stop = performance.now();
      const stages = {};
      const observer = new MutationObserver(() => {
        const ms = Math.round(performance.now() - stop);
        if (target.dataset.pdfTier === 'onScreen') stages.visible ??= ms;
        if (target.dataset.pdfDraw === 'queued') stages.queued ??= ms;
        if (target.dataset.pdfDraw === 'drawing') stages.drawing ??= ms;
      });
      observer.observe(target, { attributes: true });
      view.scrollTop = start + distance;
      let picture;
      while (performance.now() - stop < 15000) {
        const elapsed = Math.round(await frame() - stop);
        if (target.dataset.pdfPicture) picture ??= elapsed;
        if (target.dataset.pdfPicture === 'sharp') {
          if (Math.abs(target.getBoundingClientRect().top - view.getBoundingClientRect().top) > 2) throw Error('wrong landing');
          observer.disconnect();
          return { n, scrollMs: Math.round(stop - began), ...stages, picture, sharp: elapsed };
        }
      }
      throw Error(`page ${n} did not become sharp`);
    }, n);
    console.log(JSON.stringify({ ...result, image: n % 3 === 2, weight }));
  }
  if (env.errors.length) throw Error(env.errors.join('\n'));
} finally { await env.close(); }
