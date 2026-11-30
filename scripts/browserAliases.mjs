// The alias table of the browser build (scripts/build-browser.mjs) and the check that its targets are the right files.
// Why one mechanism: a package's files used to be found as <root>/node_modules/<name>/..., which only holds while npm keeps
// the package at the root. After a dependency upgrade npm may keep a newer copy under packages/backend or packages/frontend,
// and the build then found nothing, or quietly bundled an older copy (docs/agents/mistakes.md, 2026-11-20, #1925).
// Now every package-backed alias names the package that actually uses it and is found the way Node finds it for that user.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, parse, sep } from "node:path";

/** The folder of package `name` as Node resolves it from `userDir`, following `via` (package names, outermost first). */
export function findPackageDir(name, userDir, via = []) {
  let from = userDir;
  for (const pkg of [...via, name]) from = oneStep(pkg, from);
  return from;
}

function oneStep(pkg, fromDir) {
  const req = createRequire(join(fromDir, "package.json"));
  try {
    return dirname(req.resolve(`${pkg}/package.json`));
  } catch {
    // The package hides package.json behind its "exports": resolve its entry file and climb to the folder named for it.
    return ownerDir(req.resolve(pkg), pkg) ?? fail(`找不到套件 ${pkg}（從 ${fromDir} 出發）`);
  }
}

function fail(message) { throw new Error(message); }

/** The nearest folder above `file` whose package.json is for package `name`; null when there is none. */
function ownerDir(file, name) {
  if (!isAbsolute(file)) return null; // a Node built-in such as "events" resolves to its own name, not to a file
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === name) return dir;
    if (dir === parse(dir).root) return null;
  }
}

const versionIn = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;

/**
 * Whole-specifier aliases for the worker bundle. `aliases` maps a specifier to the file it becomes; `sources` says, for the ones
 * that point into an installed package, which package and who uses it (`users`: the folder Node resolves from, `via` the packages
 * in between), so the check below can compare them with what that user really loads.
 */
export function browserAliases({ root, backend, shims }) {
  const aliases = {};
  const sources = {};
  const fromPackage = (specifiers, name, file, user) => {
    const target = join(findPackageDir(name, user.dir, user.via), file);
    for (const s of specifiers) { aliases[s] = target; sources[s] = { name, userDir: user.dir, via: user.via ?? [] }; }
  };
  const inShims = (specifiers, file) => { for (const s of specifiers) aliases[s] = join(shims, file); };

  inShims(["node:async_hooks", "async_hooks"], "asyncHooks.mjs");
  inShims(["node:crypto", "crypto"], "crypto.mjs");
  inShims(["node:util", "util"], "util.mjs");
  inShims(["node:url", "url"], "url.mjs");
  inShims(["node:stream", "stream"], "stream.cjs");
  inShims(["archiver"], "archiver.mjs");
  // An in-memory file system (the staged backup upload lives there) and the zip reader over it: restoring a backup.
  inShims(["node:fs", "fs"], "fs.mjs");
  inShims(["node:fs/promises", "fs/promises"], "fsPromises.mjs");
  inShims(["node:stream/promises", "stream/promises"], "streamPromises.mjs");
  inShims(["yauzl"], "yauzl.mjs");

  const backendUser = { dir: backend };
  fromPackage(["node:path", "path"], "path-browserify", "index.js", backendUser);
  fromPackage(["node:events", "events"], "events", "events.js", backendUser);
  fromPackage(["node:buffer", "buffer"], "buffer", "index.js", backendUser);
  // Packages whose "browser" condition reaches for the DOM, which a worker does not have: the markdown pipeline's own users.
  const markdownUser = (via) => ({ dir: join(root, "packages/markdown"), via });
  fromPackage(["decode-named-character-reference"], "decode-named-character-reference", "index.js", markdownUser(["mdast-util-from-markdown"]));
  fromPackage(["hast-util-from-html-isomorphic"], "hast-util-from-html-isomorphic", "lib/index.js", markdownUser(["rehype-katex"]));
  // better-auth's browser build keeps one global where Node keeps one per request.
  fromPackage(["@better-auth/core/async_hooks"], "@better-auth/core", "dist/async_hooks/index.mjs", { dir: backend, via: ["better-auth"] });
  return { aliases, sources };
}

/**
 * The problems with an alias table, one plain sentence each (empty: fine). Checks what the build will really use: every target
 * file exists; every alias into an installed package points into the same version of it that the package's user loads;
 * and every alias that points outside the repo's own shim folder is declared in `sources` (no hard-coded node_modules path).
 */
export function checkBrowserAliases({ aliases, sources }, { shims }) {
  const problems = [];
  for (const [alias, file] of Object.entries(aliases)) {
    if (!existsSync(file)) { problems.push(`瀏覽器版建置的別名「${alias}」指到不存在的檔案：${file}`); continue; }
    const source = sources[alias];
    if (!source) {
      if (!file.startsWith(shims + sep)) problems.push(`別名「${alias}」指到套件的檔案，卻沒有宣告是誰在用它（請改用 browserAliases 的 fromPackage）：${file}`);
      continue;
    }
    try {
      const used = ownerDir(file, source.name);
      const loaded = findPackageDir(source.name, source.userDir, source.via);
      if (!used) problems.push(`別名「${alias}」指到的檔案不在 ${source.name} 套件裡：${file}`);
      else if (versionIn(used) !== versionIn(loaded)) {
        problems.push(`別名「${alias}」用的 ${source.name} 是 ${versionIn(used)} 版（${used}），但實際使用它的套件載入的是 ${versionIn(loaded)} 版（${loaded}）`);
      }
    } catch (error) {
      problems.push(`別名「${alias}」無法核對：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return problems;
}
