// Vite plugin: the files text recognition of a scanned PDF page needs (src/lib/pdf/ocrEngine.ts), served by our own site under
// /ocr/<tesseract.js version>/ — the worker, the engine (WebAssembly, the LSTM-only builds: one is fetched, by what the device
// supports) and the Traditional Chinese and English language data (tessdata "best_int", unpacked here: no asset may be named `*.gz`,
// the Android shell unpacks those and drops the name's ending — scripts/browserNoGzFetch.mjs; the server compresses it on the way).
// Taken from node_modules (the
// packages tesseract.js, tesseract.js-core, @tesseract.js-data/chi_tra and /eng; their licences are listed in THIRD_PARTY_NOTICES.md),
// never committed: the dev server answers them from there, a build emits them as assets of the client bundle. Fetched only when a
// page is recognised; the service worker keeps them (public/sw.js).
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const dirOf = (pkg) => dirname(require.resolve(`${pkg}/package.json`));

/** The installed tesseract.js version: it names the folder (OCR_ASSETS_VERSION in src/lib/pdf/ocrEngine.ts must be the same). */
export const OCR_VERSION = JSON.parse(readFileSync(join(dirOf("tesseract.js"), "package.json"), "utf8")).version;

/** Each served path (under /ocr/<version>/) and the installed file it is (a `.gz` one is served unpacked). */
export function ocrAssetFiles() {
  const core = dirOf("tesseract.js-core");
  return {
    "worker.min.js": join(dirOf("tesseract.js"), "dist", "worker.min.js"),
    ...Object.fromEntries(["tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"]
      .map((file) => [`core/${file}`, join(core, file)])),
    "lang/chi_tra.traineddata": join(dirOf("@tesseract.js-data/chi_tra"), "4.0.0_best_int", "chi_tra.traineddata.gz"),
    "lang/eng.traineddata": join(dirOf("@tesseract.js-data/eng"), "4.0.0_best_int", "eng.traineddata.gz"),
  };
}

const TYPES = { ".js": "text/javascript" };
/** The bytes served for an installed file. */
const served = (file) => (file.endsWith(".gz") ? gunzipSync(readFileSync(file)) : readFileSync(file));

export default function ocrAssetsPlugin() {
  const base = `ocr/${OCR_VERSION}/`;
  return {
    name: "onden-ocr-assets",
    configureServer(server) {
      const files = ocrAssetFiles();
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0].replace(/^.*?\/ocr\//, "ocr/");
        const file = path.startsWith(base) ? files[path.slice(base.length)] : undefined;
        if (!file) return next();
        res.setHeader("Content-Type", TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream");
        res.end(served(file));
      });
    },
    generateBundle() {
      // Only the bundle the browser loads (Astro also builds a server bundle).
      if (this.environment && this.environment.name !== "client") return;
      for (const [path, file] of Object.entries(ocrAssetFiles())) this.emitFile({ type: "asset", fileName: `${base}${path}`, source: served(file) });
    },
  };
}
