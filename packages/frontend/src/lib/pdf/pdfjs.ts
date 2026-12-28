// The one place Onden loads pdf.js. Both the viewer (usePdfDocument, drawn by PdfPageBackground) and text
// extraction (extractText) go through loadPdfCore(), so they share a single
// core instance and the same worker.
//
// LEGACY BUILD, on purpose (2026-10-18). The default ("modern") pdfjs-dist 6
// build targets only the newest Chrome and Firefox. It calls about ten
// built-ins with no feature check, among them Map#getOrInsertComputed
// (Chrome 145, Safari 26.2, Firefox 144), Math.sumPrecise (Chrome 147) and
// Uint8Array#toBase64/toHex. On an older browser or Android WebView the viewer
// throws in PDFViewer.setDocument. The legacy build is the same code with
// core-js polyfills bundled into the library, the viewer AND the worker.
// pdf.js says it supports Chrome 125+, Firefox ESR and Safari 18+.
// That is too many features for a hand-written polyfill, which would also have
// to be injected into the worker scope separately.
// src/test/pdfjsCompat.test.ts fails if a pdfjs-dist upgrade adds a new
// unguarded built-in that the legacy build does not polyfill.
//
// VERSION LOCK: pdf.js requires the worker to match the API version exactly. public/pdf.worker.min.mjs is made from the
// installed legacy worker plus patches/pdfjs-dist+*.patch (a huge 1-bit layer is shrunk before it becomes RGBA), so after
// bumping pdfjs-dist: move the patch to the new version, then `npm run pdf-worker`. pdfjsCompat.test.ts checks the file.

import { documentBaseUrl } from "../documentAccess";

export type PdfJsCore = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

/** The vendored legacy worker (see VERSION LOCK), as the web and Android builds serve it: at the site root. */
export const PDF_WORKER_SRC = "/pdf.worker.min.mjs";

/** Where this page finds a file the site serves at `rootPath` ("/…"): the browser version can be served from a sub-folder (a preview
 *  address per pull request, `base: "./"`), so it asks next to its own page like sql.js does; the other builds are always at the root.
 *  The PDF worker, and the text recogniser's files (ocrEngine.ts). */
export function siteFileAddress(rootPath: string): string {
  const base = import.meta.env.VITE_BROWSER_APP === "true" ? documentBaseUrl() : undefined;
  return base ? new URL(rootPath.slice(1), base).href : rootPath;
}
const pdfWorkerAddress = (): string => siteFileAddress(PDF_WORKER_SRC);

let corePromise: Promise<PdfJsCore> | null = null;

/** Open a PDF with `core`: a file's address, or its bytes. Every PDF is opened here, so that pdf.js is told where its
 *  own files are (scripts/pdfjsAssets.mjs): without them a CCITT, JBIG2 or JPEG 2000 picture (most scans) comes out as
 *  a blank page, and a font that is named but not carried as no text. The page fetches them, not the worker, so the
 *  service worker keeps what was used for later without a network. */
export function openPdf(core: PdfJsCore, source: string | ArrayBuffer): ReturnType<PdfJsCore["getDocument"]> {
  const folder = siteFileAddress(`/pdfjs/${core.version}/`);
  return core.getDocument({
    ...(typeof source === "string" ? { url: source } : { data: source }),
    wasmUrl: `${folder}wasm/`,
    cMapUrl: `${folder}cmaps/`,
    cMapPacked: true,
    useWorkerFetch: false,
  });
}

let decodersKept: Promise<void> | null = null;

/** Ask for both decoders, once per page, so the service worker keeps them: a PDF opened here and scrolled further without
 *  a network still shows its scans (pdf.js itself asks only when such a page is drawn). Which of them the file needs is
 *  not looked up: that means copying the whole file onto this thread, too much for a big scan on a phone, and the filters
 *  can be abbreviated or compressed out of sight. If one cannot be had, the next PDF opened asks again. */
export function keepDecoders(core: PdfJsCore): Promise<void> {
  decodersKept ??= Promise.all(["jbig2.wasm", "openjpeg.wasm"].map(async (file) => {
    const answer = await fetch(siteFileAddress(`/pdfjs/${core.version}/wasm/${file}`));
    if (!answer.ok) throw new Error(`${file}: ${answer.status}`);
    await answer.arrayBuffer();
  })).then(() => {}, () => { decodersKept = null; });
  return decodersKept;
}

/** Lazily import the pdf.js core (legacy build) and point it at the worker. */
export function loadPdfCore(): Promise<PdfJsCore> {
  corePromise ??= import("pdfjs-dist/legacy/build/pdf.mjs").then((core) => {
    core.GlobalWorkerOptions.workerSrc = pdfWorkerAddress();
    return core;
  });
  return corePromise;
}
