// After build:browser: node e2e/probes/pdfFastLanding.mjs [pages]. Same machine before/after.
// Force large scroll offsets over consecutive frames; measure from the last write until
// the target has a picture and until it is sharp. Not a physical gesture or GPU timing.
import { makePdf, openPdfNote } from './pdfScrollEnv.mjs';

const pages = Number(process.argv[2] ?? 300);
const env = await openPdfNote({ pdf: makePdf({ pages, imageEvery: 3 }), s9: true, cpu: 4 });
try {
  const { page } = env;
  await page.waitForSelector('[data-pdf-page="1"][data-pdf-picture="sharp"]');
  for (const fraction of [0.3, 0.8, 0.2, 0.9, 0.5]) {
    const n = Math.round(fraction * pages);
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
      view.scrollTop = start + distance;
      let picture;
      while (performance.now() - stop < 15000) {
        const elapsed = Math.round(await frame() - stop);
        if (target.dataset.pdfPicture) picture ??= elapsed;
        if (target.dataset.pdfPicture === 'sharp') {
          if (Math.abs(target.getBoundingClientRect().top - view.getBoundingClientRect().top) > 2) throw Error('wrong landing');
          return { n, scrollMs: Math.round(stop - began), picture, sharp: elapsed };
        }
      }
      throw Error(`page ${n} did not become sharp`);
    }, n);
    console.log(result);
  }
  if (env.errors.length) throw Error(env.errors.join('\n'));
} finally { await env.close(); }
