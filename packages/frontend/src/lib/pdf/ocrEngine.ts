// The text recogniser the app uses on a scanned PDF page (ocr.ts OcrEngine): tesseract.js, Traditional Chinese and English. Its
// files — the worker, the engine (WebAssembly) and the language data — are served by our own site under OCR_ASSETS_PATH
// (scripts/ocrAssets.mjs copies them out of node_modules at build time; no third-party CDN: the app's CSP allows only 'self', and a
// scan is nobody else's business), loaded only when a page needs recognising (this module and tesseract.js are a lazy chunk),
// and kept by the service worker (public/sw.js) and tesseract.js's own cache after the first use. It runs in tesseract.js's Web
// Worker, a page at a time, so the screen does not stall.

import type { OcrEngine, OcrPicture, OcrResult } from "./ocr";
import { siteFileAddress } from "./pdfjs";
import { documentBaseUrl } from "../documentAccess";

/** The tesseract.js version whose files are served: it names their folder, so an upgrade never meets an old cached file.
 *  test/ocrAssets.test.ts fails when it is not the installed version. */
const OCR_ASSETS_VERSION = "7.0.0";
/** Where the files are, at the site root (scripts/ocrAssets.mjs writes the same paths). */
export const OCR_ASSETS_PATH = `/ocr/${OCR_ASSETS_VERSION}`;
/** The languages read, in tesseract's names. */
const OCR_LANGUAGES = ["chi_tra", "eng"];

/** Where this page finds the files: an absolute address (a Worker and tesseract's importScripts need one), next to the page for the
 *  browser version, at the site root otherwise (pdfjs.ts siteFileAddress). */
const assetsAddress = (): string => new URL(siteFileAddress(OCR_ASSETS_PATH), documentBaseUrl() ?? "http://localhost/").href;

/** Starts tesseract.js (its worker, the engine, the language data). Rejects when a file cannot be loaded (offline the first time). */
export async function tesseractEngine(): Promise<OcrEngine> {
  const { createWorker, OEM } = await import("tesseract.js");
  const at = assetsAddress();
  const worker = await createWorker(OCR_LANGUAGES, OEM.LSTM_ONLY, {
    workerPath: `${at}/worker.min.js`,
    corePath: `${at}/core`,
    langPath: `${at}/lang`,
    // A worker from our own address, not a blob: the CSP's worker-src is 'self'.
    workerBlobURL: false,
    // The language data is served unpacked (no asset is named `*.gz`: scripts/ocrAssets.mjs); the server compresses it on the way.
    gzip: false,
  });
  await worker.setParameters({ preserve_interword_spaces: "1" });
  return {
    name: `tesseract.js ${OCR_ASSETS_VERSION} ${OCR_LANGUAGES.join("+")}`,
    async recognize(picture: OcrPicture): Promise<OcrResult> {
      const { data } = await worker.recognize(picture as HTMLCanvasElement, {}, { blocks: true, text: false });
      const lines = (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines));
      return { confidence: data.confidence, lines: lines.map((line) => ({ text: line.text, bbox: line.bbox, confidence: line.confidence })) };
    },
    close: async () => { await worker.terminate(); },
  };
}
