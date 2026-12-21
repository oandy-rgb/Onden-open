// A small scanned page made here, not anyone's document: SCAN_SAMPLE_LINES drawn as a picture (Chromium renders the text, takes
// a screenshot, prints a page holding only that picture), so the PDF has no text layer — what a scanner or a phone camera gives.
// The browser-app scripts upload it to test text recognition (scanOcr.mjs, regionQuoteText.mjs).
//   node e2e/browser-app/lib/scanSample.mjs    writes e2e/browser-app/fixtures/scan-sample.pdf again
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** What the page says, line by line: Traditional Chinese and English, the two languages recognised. */
export const SCAN_SAMPLE_LINES = [
  "粒線體是細胞的發電廠",
  "Mitochondria make energy in the cell",
  "光合作用把光能轉成化學能",
  "Photosynthesis turns light into sugar",
];
export const SCAN_SAMPLE_PATH = fileURLToPath(new URL("../fixtures/scan-sample.pdf", import.meta.url));

/** Makes the sample with `browser` (a Playwright Chromium) and returns its bytes. */
export async function makeScanSample(browser) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 1754 }, deviceScaleFactor: 1 });
  try {
    await page.setContent(`<!doctype html><meta charset="utf-8"><body style="margin:0;background:#fff">
      <div style="padding:140px 120px;font:52px/2.1 'WenQuanYi Zen Hei','Noto Sans TC',sans-serif;color:#111">
        ${SCAN_SAMPLE_LINES.map((line) => `<div>${line}</div>`).join("")}
      </div></body>`);
    // A scan is a little grey and a little crooked: a faint tint and a small turn, so recognition is tested on a picture, not on glyphs.
    await page.addStyleTag({ content: "body > div { transform: rotate(0.4deg); filter: contrast(0.92); }" });
    const shot = await page.screenshot({ type: "png", fullPage: false });
    await page.setContent(`<!doctype html><body style="margin:0"><img src="data:image/png;base64,${shot.toString("base64")}" style="width:210mm;height:297mm;display:block"></body>`);
    return await page.pdf({ width: "210mm", height: "297mm", printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
  } finally {
    await page.close();
  }
}

/** The sample's bytes (the committed fixture). */
export const scanSampleBytes = () => readFileSync(SCAN_SAMPLE_PATH);

/** How alike two texts are, 0–1 (1 − edit distance / longer length), white space ignored. */
export function similarity(a, b) {
  const x = [...a.replace(/\s+/g, "")], y = [...b.replace(/\s+/g, "")];
  if (!x.length && !y.length) return 1;
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    row = next;
  }
  return 1 - row[y.length] / Math.max(x.length, y.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { launch } = await import("../../layout-audit/env.mjs");
  const browser = await launch();
  try {
    const pdf = await makeScanSample(browser);
    mkdirSync(dirname(SCAN_SAMPLE_PATH), { recursive: true });
    writeFileSync(SCAN_SAMPLE_PATH, pdf);
    console.log(`wrote ${SCAN_SAMPLE_PATH} (${pdf.length} bytes)`);
  } finally {
    await browser.close();
  }
}
