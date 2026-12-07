// Nothing the browser app fetches at run time may be named "*.gz" (npm run build:browser runs this last).
// Android's asset packager (aapt2, used by the Android Gradle Plugin) unpacks every ".gz" asset and drops the
// suffix, so in the Capacitor shell "snapshot.tar.gz" and PGlite's "pgcrypto.tar.gz" answered 404 and the app
// stopped at "資料升級沒有成功". The files are still gzip tars (PGlite gunzips by content or by blob type);
// only the names change, so the same folder works on a web host, the desktop app and the shell.
// Two things are checked: a file in the folder ending in ".gz", and a ".gz" address given to `new URL(…, import.meta.url)`
// or `fetch(…)` in a script. A bare ".tar.gz" string that is only a label (PGlite's export file name) is not an address.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_EXTENSIONS = new Set([".js", ".mjs"]);
const GZ_ADDRESS = /(?:new URL|fetch)\(\s*["'`]([^"'`]*\.gz)["'`]/g;

function* walk(dir, base = "") {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const relative = base ? `${base}/${name}` : name;
    if (statSync(path).isDirectory()) yield* walk(path, relative);
    else yield { path, relative };
  }
}

/** Problems found in a built folder, one line each: which file, and what is wrong with it. Empty when clean. */
export function findFetchedGzFiles(folder) {
  const problems = [];
  for (const { path, relative } of walk(folder)) {
    if (relative.endsWith(".gz")) problems.push(`${relative}（檔名以 .gz 結尾）`);
    if (!SCRIPT_EXTENSIONS.has(extname(relative))) continue;
    for (const m of readFileSync(path, "utf8").matchAll(GZ_ADDRESS)) problems.push(`${relative}（程式載入 ${m[1]}）`);
  }
  return problems;
}

// Compared as paths: the file:// URL percent-encodes a path like ~/桌面/…, so a string test never matched there.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const folder = process.argv[2] ?? "packages/frontend/dist-browser";
  const problems = findFetchedGzFiles(folder);
  if (problems.length) { console.error(`會被 fetch 的 .gz：\n- ${problems.join("\n- ")}`); process.exit(1); }
  console.log("no fetched .gz files");
}
