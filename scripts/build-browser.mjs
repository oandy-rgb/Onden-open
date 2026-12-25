#!/usr/bin/env node
// npm run build:browser — the browser app as a static folder (packages/frontend/dist-browser).
// Design: docs/architecture/browser-app.md. Three parts, none of which touch the normal build (npm run build):
//   1. the packaged database  — migrations applied on Node once, saved as snapshot.bin (a gzip tar)
//   2. the worker bundle      — the backend (packages/backend/src/browser/worker.ts) with Node's modules replaced
//   3. the page               — the frontend through vite.browser.config.ts, plus the files above
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { browserAliases, checkBrowserAliases, findPackageDir } from "./browserAliases.mjs";
import { workspaceSources } from "./lib/workspaceAliases.mjs";
import { findFetchedGzFiles } from "./browserNoGzFetch.mjs";
import { cacheHeaders } from "./browserCacheHeaders.mjs";
import { missingNotices } from "../packages/frontend/scripts/codeNotices.mjs";
import { writeServiceWorker } from "./browserProgram.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const backend = join(root, "packages/backend");
const frontend = join(root, "packages/frontend");
// --react-dev: the page with React's development build (full error messages with the component stack; unminified, so
// slower to load) in its own folder, for `smoke.mjs --dir dist-browser-react-dev`. Never what is shipped.
const reactDev = process.argv.includes("--react-dev");
// --peer-test: the browser version as one of the owner's devices with the transport's startup guard's test-only variable set (packages/backend/src/browser/peerNode.ts;
// services/peerAdmission.ts UNFINISHED_TRANSPORT_TEST), in its own folder for e2e/browser-app/peerNode.mjs. Never what is shipped: an ordinary build takes the
// switch from ONDEN_PEER_TRANSPORT in the environment (on when unset, owner's decision 2026-12-19; off only with an explicit off value, see
// peerTransportOff below) and never the test-only variable.
const peerTest = process.argv.includes("--peer-test");
// Mirrors PEER_TRANSPORT_OFF_VALUES in packages/backend/src/services/peerTransportSwitch.ts (this script cannot import it): ONDEN_PEER_TRANSPORT=0 or =off at build time
// builds the browser version with the transport off; unset, empty or anything else builds it on. --peer-test always builds it on.
const peerTransportOff = !peerTest && ["0", "off"].includes((process.env.ONDEN_PEER_TRANSPORT ?? "").trim().toLowerCase());
// --local-node: once this browser joined the owner's server, the page is one of the owner's devices with accounts and members and no copy of
// its own (packages/frontend/src/lib/hostCapabilities.ts "localNode"; docs/architecture/proposals/local-node-account-mode-2026-12-07.md). Off unless
// asked: no published build has it yet. With --peer-test it goes to its own folder for e2e/browser-app/localNodeAccount.mjs.
const localNode = process.argv.includes("--local-node");
// --out=<folder, from packages/frontend or absolute>: a second build beside the first (e2e/browser-app/offlineOpen.mjs updates one to the other).
const outName = process.argv.find((a) => a.startsWith("--out="))?.slice(6);
const outDir = resolve(frontend, outName ?? (reactDev ? "dist-browser-react-dev" : peerTest ? (localNode ? "dist-browser-node-test" : "dist-browser-peer-test") : "dist-browser"));
const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
// Build parameters (docs/architecture/browser-app.md §13): --tag=<label> names the version in the help page's report;
// --report-url=<address> adds a "where to report" link there (absent: nothing is shown).
// --start-choice makes a first visit (a browser with no notes of ours) start on a choice: use it here, or use it temporarily
// on this computer (browser-app.md §17). Without it the page opens straight into the app, as the e2e scripts expect.
const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
// One id per build: the page compares it with build.json in the published folder to offer a reload when a newer build is out.
const buildId = process.env.ONDEN_BUILD_ID || Date.now().toString(36);
const step = (name, fn) => (only && only !== name ? undefined : fn());

/** Node's modules and the native packages, replaced or made to fail only when called (packages/backend/browser-shims). */
const shims = join(backend, "browser-shims");
const UNAVAILABLE_PACKAGES = /^(sharp|pg|simple-git|pagefind|web-push|rss-parser|@hono\/node-server|@octokit\/[^/]+|octokit-commit-multiple-files|@modelcontextprotocol\/sdk)(\/.*)?$/;
const UNAVAILABLE_BUILTINS = /^(node:)?(http|https|http2|net|tls|dns|os|zlib|child_process|module|string_decoder|timers|assert|constants|readline|worker_threads|perf_hooks)$/;
const browserAliasTable = browserAliases({ root, backend, shims });
const ALIASES = browserAliasTable.aliases;
// Before anything is built: an alias whose file is missing, or is another version than its user loads, stops here with its name.
const aliasProblems = checkBrowserAliases(browserAliasTable, { shims });
if (aliasProblems.length) throw new Error(`瀏覽器版建置的別名有問題，先不建置：\n- ${aliasProblems.join("\n- ")}`);

/** esbuild's own alias matches by path prefix ("util" would also take "util/types"); these are whole specifiers. */
function exactAliasPlugin(table) {
  return {
    name: "exact-alias",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (a) => (Object.hasOwn(table, a.path) ? { path: table[a.path] } : undefined));
    },
  };
}

/** @onden/markdown's fullGrammars (every highlight.js grammar) becomes the common set: ~0.8 MB the browser app's worker need not carry. */
function commonGrammarsPlugin() {
  return {
    name: "common-grammars",
    setup(b) {
      b.onResolve({ filter: /(^|\/)fullGrammars(\.js|\.ts)?$/ }, (a) =>
        /packages\/markdown\/src\//.test(a.importer.replaceAll("\\", "/")) ? { path: join(shims, "fullGrammars.mjs") } : undefined);
    },
  };
}

function migrationsPlugin() {
  return {
    name: "migrations",
    setup(b) {
      b.onResolve({ filter: /^virtual:migrations$/ }, () => ({ path: "migrations", namespace: "onden-migrations" }));
      b.onLoad({ filter: /.*/, namespace: "onden-migrations" }, () => {
        const dir = join(backend, "db/migrations");
        const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => [f.replace(/\.sql$/, ""), readFileSync(join(dir, f), "utf8")]);
        return { contents: `export default ${JSON.stringify(files)};`, loader: "js" };
      });
    },
  };
}

/** Packages and Node modules a browser cannot run: importing them is fine, calling them says so. */
function unavailablePlugin() {
  const stub = join(shims, "unavailable.cjs");
  const named = (spec, importer) => {
    // An ES module importer needs the names it asks for to exist as exports.
    const src = readFileSync(importer, "utf8");
    const esc = spec.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    const names = new Set();
    for (const m of src.matchAll(new RegExp(`import\\s+(?:type\\s+)?([^;]*?)\\s+from\\s+["']${esc}["']`, "g"))) {
      for (const part of (/\{([^}]*)\}/.exec(m[1])?.[1] ?? "").split(",")) {
        const n = part.trim();
        if (n && !n.startsWith("type ")) names.add(n.split(/\s+as\s+/)[0]);
      }
    }
    return names;
  };
  return {
    name: "unavailable",
    setup(b) {
      // A call returns a stub whose `await` fails with the message: some packages are called at import time
      // (Octokit.plugin(...)) and must not throw then, but using the result must never look like success.
      const make = `const make=(n,late)=>{const fail=()=>new Error(n+" is not available in the browser app");return new Proxy(function(){},{get:(_,k)=>k==="__esModule"?false:k==="then"?(late?(_r,rej)=>rej(fail()):undefined):k==="prototype"?{}:make(n+"."+String(k),late),apply:()=>make(n+"()",true),construct:()=>{throw fail()}})};`;
      for (const filter of [UNAVAILABLE_PACKAGES, UNAVAILABLE_BUILTINS]) {
        b.onResolve({ filter }, (a) => (a.importer ? { path: `${a.path}\u0000${a.importer}`, namespace: "onden-unavailable" } : undefined));
      }
      b.onLoad({ filter: /.*/, namespace: "onden-unavailable" }, (args) => {
        const [spec, importer] = args.path.split("\u0000");
        if (/\.(ts|mjs|tsx)$/.test(importer) && !importer.includes("node_modules")) {
          const names = [...named(spec, importer)];
          return { contents: `${make}export default make(${JSON.stringify(spec)});${names.map((n) => `export const ${n}=make(${JSON.stringify(`${spec}.${n}`)});`).join("")}`, loader: "js" };
        }
        return { contents: readFileSync(stub, "utf8"), loader: "js" };
      });
    },
  };
}

async function bundleWorker() {
  const result = await build({
    entryPoints: [join(backend, "src/browser/worker.ts")],
    outfile: join(outDir, "worker.js"),
    bundle: true, platform: "browser", format: "esm", target: "es2022", minify: true, metafile: true, logLevel: "warning",
    tsconfig: join(backend, "tsconfig.json"),
    inject: [join(shims, "globals.mjs")],
    plugins: [exactAliasPlugin({ ...workspaceSources(), ...ALIASES }), commonGrammarsPlugin(), migrationsPlugin(), unavailablePlugin()],
    nodePaths: [join(root, "node_modules")],
    conditions: ["import", "module", "browser"],
    mainFields: ["browser", "module", "main"],
    define: {
      __ONDEN_PEER_TRANSPORT__: JSON.stringify(peerTransportOff ? "0" : "1"),
      __ONDEN_PEER_TRANSPORT_UNFINISHED_TEST__: JSON.stringify(peerTest ? "two-process-test" : ""),
    },
  });
  // PGlite names its extension files "<name>.tar.gz": "../pgcrypto.tar.gz" (one folder up from its dist/contrib/) and
  // "./vector.tar.gz". Both are gzip tars that PGlite fetches and gunzips itself whatever the file is called, so the build
  // gives them a name that does not end in ".gz": Android's asset packager unpacks every ".gz" asset and
  // drops the suffix, which made the shell answer 404 for them. The "./" also keeps the address inside a sub-path
  // (GitHub Pages /onden/…), where "../" climbs out. Exactly four are expected: a changed count fails the build, not the page.
  const workerPath = join(outDir, "worker.js");
  const bundled = readFileSync(workerPath, "utf8");
  const extensionAddress = /new URL\("(?:\.\.\/|\.\/)(pgcrypto|pg_trgm|vector|amcheck)\.tar\.gz",import\.meta\.url\)/g;
  const found = [...bundled.matchAll(extensionAddress)].map((m) => m[1]).sort();
  const fixed = bundled.replace(extensionAddress, 'new URL("./$1.bin",import.meta.url)');
  const climbing = (fixed.match(/new URL\("\.\.\//g) ?? []).length;
  if (found.join() !== "amcheck,pg_trgm,pgcrypto,vector" || climbing !== 2) {
    throw new Error(`worker.js: expected to repoint the 4 PGlite extension files (amcheck, pg_trgm, pgcrypto, vector) and keep two others ("../db/migrations/" and one more), found [${found.join(", ")}] and ${climbing} remaining "../" addresses`);
  }
  writeFileSync(workerPath, fixed);
  writeFileSync(join(outDir, "worker.meta.json"), JSON.stringify(result.metafile));
  // PGlite's engine, filesystem image and extensions are fetched by URL next to the worker.
  const pg = join(findPackageDir("@electric-sql/pglite", backend), "dist");
  for (const f of ["pglite.wasm", "pglite.data"]) copyFileSync(join(pg, f), join(outDir, f));
  for (const name of ["pg_trgm", "pgcrypto", "amcheck"]) copyFileSync(join(pg, `${name}.tar.gz`), join(outDir, `${name}.bin`));
  copyFileSync(join(findPackageDir("@electric-sql/pglite-pgvector", backend), "dist/vector.tar.gz"), join(outDir, "vector.bin"));
  // initdb only runs for an empty data directory; the packaged snapshot means it never does.
  if (process.argv.includes("--with-initdb")) copyFileSync(join(pg, "initdb.wasm"), join(outDir, "initdb.wasm"));
}

function packageSnapshot() {
  // prepareSnapshot runs the backend under Node, which resolves @onden/* to each package's dist: build them first.
  // Without this a build after a change to one of them used the previous dist (a deploy on 2026-11-15 failed here
  // on a missing export, then passed once another step had rebuilt it). Same list as the server image and the desktop app.
  for (const pkg of JSON.parse(readFileSync(join(backend, "docker/runtime-packages.json"), "utf8")).packages) {
    execFileSync("npm", ["run", "build", "-w", `packages/${pkg}`], { cwd: root, stdio: "inherit" });
  }
  execFileSync("npx", ["tsx", "src/browser/prepareSnapshot.ts", join(outDir, "snapshot.bin")], { cwd: backend, stdio: "inherit" });
}

function buildPage() {
  execFileSync("npx", ["vite", "build", "--config", "vite.browser.config.ts"], { cwd: frontend, stdio: "inherit", env: {
    ...process.env, ONDEN_BROWSER_OUT: outDir, ONDEN_BUILD_ID: buildId,
    ...(reactDev ? { NODE_ENV: "development", ONDEN_BROWSER_REACT_DEV: "1" } : {}),
    ...(flag("tag") ? { VITE_TRIAL_TAG: flag("tag") } : {}),
    ...(flag("report-url") ? { VITE_TRIAL_REPORT_URL: flag("report-url") } : {}),
    ...(process.argv.includes("--start-choice") ? { VITE_BROWSER_START_CHOICE: "true" } : {}),
    ...(localNode ? { VITE_BROWSER_LOCAL_NODE: "true" } : {}),
  } });
  // The page is browser.html in the source tree (index.html there is the Capacitor app's); a static host wants index.html.
  renameSync(join(outDir, "browser.html"), join(outDir, "index.html"));
  writeFileSync(join(outDir, "build.json"), JSON.stringify({ build: buildId }));
  // The short address of the temporary session: <folder>/temp/ . Relative, so it works from any sub-path.
  mkdirSync(join(outDir, "temp"), { recursive: true });
  writeFileSync(join(outDir, "temp", "index.html"), `<!doctype html><meta charset="utf-8"><title>Onden</title><meta http-equiv="refresh" content="0; url=../?temp=1"><script>location.replace("../?temp=1")</script>\n`);
}

function sizes() {
  const rows = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (!name.endsWith(".meta.json")) {
        const raw = readFileSync(p);
        rows.push({ file: p.slice(outDir.length + 1), raw: raw.length, gzip: /(\.(gz|png|woff2?)|^(snapshot|pgcrypto|pg_trgm|vector)\.bin)$/.test(name) ? raw.length : gzipSync(raw, { level: 9 }).length });
      }
    }
  };
  walk(outDir);
  const total = rows.reduce((a, r) => ({ raw: a.raw + r.raw, gzip: a.gzip + r.gzip }), { raw: 0, gzip: 0 });
  const kib = (n) => (n / 1024).toFixed(0).padStart(7);
  const big = rows.sort((a, b) => b.gzip - a.gzip).slice(0, 14);
  console.log("\n  file".padEnd(48) + "raw KiB   gzip KiB");
  for (const r of big) console.log(`  ${r.file}`.padEnd(46) + kib(r.raw) + kib(r.gzip));
  console.log(`  total (${rows.length} files)`.padEnd(46) + kib(total.raw) + kib(total.gzip) + `   = ${(total.gzip / 1048576).toFixed(2)} MiB gzip`);
  writeFileSync(join(outDir, "..", "dist-browser-sizes.json"), JSON.stringify({ files: rows, total }, null, 1));
}

if (!only) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
// The page first: vite empties its outDir, the worker files go in after.
step("page", buildPage);
step("snapshot", packageSnapshot);
await step("worker", bundleWorker);
// After every file of the program is in: the Service Worker carries each one's SHA-256.
step("sw", () => writeServiceWorker(outDir, buildId, frontend));
// After the worker files are in: the list names every file that is not hashed.
step("headers", () => writeFileSync(join(outDir, "_headers"), cacheHeaders(outDir)));
// The sizes report is the shipped page's (dist-browser-sizes.json); the development build must not overwrite it.
if (!reactDev && !outName && (!only || only === "sizes")) sizes();
// The licence notices of adapted code travel with the folder (packages/frontend/scripts/codeNotices.mjs).
if (!only) {
  const missing = missingNotices(outDir);
  if (missing.length) throw new Error(`瀏覽器版建置少了授權聲明：${missing.join("、")}`);
}
// Last: nothing the page or worker fetches may be named "*.gz" (see browserNoGzFetch.mjs). Skipped for a partial --only= run.
if (!only) {
  const gz = findFetchedGzFiles(outDir);
  if (gz.length) throw new Error(`瀏覽器版建置不得帶著會被 fetch 的 .gz 檔（Android 殼會把 .gz 資產解壓並拿掉副檔名，讀不到）：\n- ${gz.join("\n- ")}`);
}
