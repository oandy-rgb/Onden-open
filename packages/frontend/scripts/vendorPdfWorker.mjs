// Writes public/pdf.worker.min.mjs: the installed legacy pdf.js worker with our patch (patches/pdfjs-dist+*.patch), minified.
// pdf.js ships its own minified worker, which a patch cannot be written against, so ours is made from the readable one.
// Run it after `npm install` changed pdfjs-dist or the patch: `npm run pdf-worker`. src/test/pdfjsCompat.test.ts fails when
// the committed file is not what this makes.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

const frontend = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pdfjs = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

export function vendoredPdfWorker() {
  const source = readFileSync(join(pdfjs, "legacy/build/pdf.worker.mjs"), "utf8").replace(/^\/\/# sourceMappingURL=.*$/m, "");
  // The licence notice goes on top again: the minifier drops it.
  const licence = source.match(/\/\*\*\s*\* @licstart[\s\S]*?@licend[\s\S]*?\*\//)?.[0];
  if (!licence) throw new Error("the pdf.js worker no longer starts with its licence notice");
  // Apache 2.0 asks a changed file to say so.
  return `${licence}\n// Changed by Onden: patches/pdfjs-dist+*.patch.\n${transformSync(source, { minify: true, format: "esm", charset: "utf8" }).code}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(join(frontend, "public/pdf.worker.min.mjs"), vendoredPdfWorker());
  console.log("wrote public/pdf.worker.min.mjs");
}
