// The browser app's one Service Worker (media-sw.js in the built folder): the manifest of this build, then the program
// part (browser-sw/kept-program.js), then the pictures part (browser-sw/media-sw.js). The worker's bytes change with every
// build, which is what makes the browser install the new one (docs/architecture/browser-app.md §23).
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The name it is registered by (lib/browserAppMedia.ts). Kept from when it did pictures only: pages of older builds register it too. */
const SERVICE_WORKER = "media-sw.js";
/** Optional files, fetched when first used and kept then: the text recogniser for scanned pages (~19 MB, three engines of which one is used),
 *  and pdf.js's decoders for scanned pictures and character maps (~2 MB, of which a file asks for a few). */
const ON_DEMAND = ["ocr/", "pdfjs/"];
/** Not part of the program a page loads: the worker itself, what must always be asked of the host, what the build leaves behind. */
const NOT_KEPT = (path) => path === SERVICE_WORKER || path === "build.json" || path === "_headers" || path.endsWith(".meta.json") || path === "initdb.wasm";
/** Asked for although the build does not ship it (PGlite fetches initdb as it starts and never needs it: the packaged database). A host
 *  answers 404; with no network the Service Worker says the same, where a failed request would be an error on every start. */
const ABSENT = ["initdb.wasm"];
/** What the local backend fetches as it starts, by names that stay the same from build to build (scripts/build-browser.mjs
 *  bundleWorker, packageSnapshot): the index does not name them, so the kept copy is given up for a newer build only once
 *  the host answers for these too (browser-sw/kept-program.js hostServesPage). */
const STARTUP = ["worker.js", "pglite.wasm", "pglite.data", "snapshot.bin", "pgcrypto.bin", "pg_trgm.bin", "vector.bin", "amcheck.bin"];
/** A folder's page is asked for by its folder (and some hosts answer `index.html` with a redirect). */
const addressOf = (path) => (path === "index.html" ? "./" : path.replace(/(^|\/)index\.html$/, "$1"));

export function programManifest(dir, build) {
  const files = [];
  const onDemand = new Set();
  const walk = (folder) => {
    for (const name of readdirSync(join(dir, folder)).sort()) {
      const path = folder ? `${folder}/${name}` : name;
      if (statSync(join(dir, path)).isDirectory()) walk(path);
      else if (ON_DEMAND.some((top) => path.startsWith(top))) onDemand.add(`${path.split("/").slice(0, 2).join("/")}/`);
      else if (!NOT_KEPT(path)) {
        const bytes = readFileSync(join(dir, path));
        files.push({ path: addressOf(path), size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      }
    }
  };
  walk("");
  // A renamed file must fail the build, not quietly drop out of the check.
  const missing = STARTUP.filter((path) => !files.some((file) => file.path === path));
  if (missing.length) throw new Error(`the browser build has no ${missing.join(", ")}: update STARTUP in scripts/browserProgram.mjs`);
  return { build, files, onDemand: [...onDemand], startup: STARTUP, absent: ABSENT.filter((path) => !files.some((file) => file.path === path)) };
}

export function writeServiceWorker(outDir, build, frontend) {
  const manifest = programManifest(outDir, build);
  const source = (name) => readFileSync(join(frontend, "browser-sw", name), "utf8");
  writeFileSync(join(outDir, SERVICE_WORKER), `const PROGRAM = ${JSON.stringify(manifest)};\n${source("kept-program.js")}\n${source("media-sw.js")}`);
  const mib = manifest.files.reduce((sum, file) => sum + file.size, 0) / 1048576;
  console.log(`program kept on a device: ${manifest.files.length} files, ${mib.toFixed(1)} MiB (on demand: ${manifest.onDemand.join(", ")})`);
}
