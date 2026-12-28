// Run as its own process, so that its memory is its own: decodes the images of the PDF on stdin with the pdf.js worker
// named on the command line, as the viewer's worker does, and prints what each cost, a digest of its pixels and how gray it
// looks on a white page. With `browser-canvas` as a second argument it runs as in a browser whose canvas side stops at
// MAX_SIDE (the pixels are not drawn, only the sizes asked for), for the path that resizes what no canvas can hold.
/* global process, Buffer, performance, console */
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { getDocument, GlobalWorkerOptions, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";

const MAX_SIDE = 16384;
const asInBrowser = process.argv[3] === "browser-canvas";
// Stands in for an ImageBitmap: transferable, as the worker posts it.
const bitmap = () => Object.defineProperty(new ArrayBuffer(8), "close", { value: () => {} });
if (asInBrowser) {
  globalThis.createImageBitmap = async () => bitmap();
  globalThis.ImageData = class { constructor(data, width, height) { Object.assign(this, { data, width, height }); } };
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { this.width = width; this.height = height; }
    getContext() {
      return {
        fillRect() {}, drawImage() {}, putImageData() {},
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        getImageData: () => ({ data: [0, 0, 0, this.width <= MAX_SIDE && this.height <= MAX_SIDE ? 255 : 0] }),
      };
    }
    transferToImageBitmap() { return bitmap(); }
  };
}

/** The mean red of RGBA pixels as seen over white. */
function grayOnWhite(data) {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += (data[i] * data[i + 3] + 255 * (255 - data[i + 3])) / 255;
  return (sum * 4) / data.length;
}

GlobalWorkerOptions.workerSrc = pathToFileURL(process.argv[2]).href;
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const doc = await getDocument({ data: new Uint8Array(Buffer.concat(chunks)), verbosity: 0, ...(asInBrowser && { isOffscreenCanvasSupported: true }) }).promise;
const out = [];
for (let n = 1; n <= doc.numPages; n++) {
  const page = await doc.getPage(n);
  const before = process.resourceUsage().maxRSS;
  const started = performance.now();
  const ops = await page.getOperatorList();
  const id = ops.argsArray[ops.fnArray.indexOf(OPS.paintImageXObject)][0];
  const image = await new Promise((done) => (id.startsWith("g_") ? page.commonObjs : page.objs).get(id, done));
  out.push({
    ms: Math.round(performance.now() - started),
    // How far the process's peak rose (KiB on Linux, so MB here).
    peakMB: Math.round((process.resourceUsage().maxRSS - before) / 1024),
    width: image.width, height: image.height, kind: image.kind,
    digest: image.data && createHash("sha256").update(image.data).digest("hex"),
    gray: image.data && image.kind === 3 ? Math.round(grayOnWhite(image.data)) : null,
  });
}
console.log(JSON.stringify(out));
process.exit(0);
