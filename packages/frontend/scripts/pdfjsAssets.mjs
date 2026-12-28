// Vite plugin: the files pdf.js fetches while it reads some PDFs, served by our own site under /pdfjs/<pdfjs-dist version>/
// (lib/pdf/pdfjs.ts openPdf says where): the WebAssembly decoders of CCITT and JBIG2 pictures (black and white scans) and
// of JPEG 2000 ones, with their licences, and the character maps of fonts a file names but does not carry (Chinese,
// Japanese, Korean). Taken from node_modules, never committed (servedFiles.mjs). Fetched only when a file needs one.
// Not served: qcms_bg.wasm (colour management, not used) and pdf.js's standard_fonts. The page's own fonts stand in for
// those, except for Symbol and ZapfDingbats a file names but does not carry.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { servedFilesPlugin } from "./servedFiles.mjs";

const pdfjs = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

/** The installed pdfjs-dist version: it names the folder, and is the library's `version`. */
export const PDFJS_VERSION = JSON.parse(readFileSync(join(pdfjs, "package.json"), "utf8")).version;

const DECODERS = ["jbig2.wasm", "openjpeg.wasm", "LICENSE_JBIG2", "LICENSE_PDFJS_JBIG2", "LICENSE_OPENJPEG", "LICENSE_PDFJS_OPENJPEG"];

/** Each served path (under /pdfjs/<version>/) and the installed file it is. */
export function pdfjsAssetFiles() {
  return Object.fromEntries([
    ...DECODERS.map((file) => `wasm/${file}`),
    ...readdirSync(join(pdfjs, "cmaps")).map((file) => `cmaps/${file}`),
  ].map((path) => [path, join(pdfjs, path)]));
}

export default function pdfjsAssetsPlugin() {
  return servedFilesPlugin({ name: "onden-pdfjs-assets", folder: `pdfjs/${PDFJS_VERSION}/`, files: pdfjsAssetFiles, read: readFileSync });
}
