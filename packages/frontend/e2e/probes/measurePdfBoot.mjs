// After npm run build:browser: node e2e/probes/measurePdfBoot.mjs [build directory]
// Fresh profile, existing workspace, first navigation to a newly created PDF note.
import { makePdf, openPdfNote } from "./pdfScrollEnv.mjs";

const cpu = 4;
const pdf = makePdf({ pages: 2, imageEvery: 0, weight: 1 });
const env = await openPdfNote({ dir: process.argv[2], pdf, s9: true, cpu, measureBoot: true });
try {
  const canvas = await env.page.waitForSelector('[data-pdf-page="1"] .pdf-page-canvas > canvas', { timeout: 60_000 });
  const onScreen = await canvas.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return el.width > 0 && el.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
  });
  const events = await env.page.evaluate(() => window.__pdfTiming.events);
  if (!onScreen || !events.some(({ name }) => name === "page-picture") || env.errors.length) {
    throw new Error(`Incomplete first page: ${JSON.stringify({ events, errors: env.errors })}`);
  }
  console.log(JSON.stringify({ cpu, events }));
} finally {
  await env.close();
}
