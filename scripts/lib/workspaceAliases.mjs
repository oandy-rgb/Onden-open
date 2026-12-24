// The one place that says where `@onden/*` imports are read from in a build or test: the package's own
// source, as its package.json `exports` lists it. Only the backend image builds these packages' dist/, so everything
// else (Vite, Vitest, Astro, the browser version's worker bundle) aliases them to src/.
// Contract: every export of the packages below, and nothing else; a new export needs no edit anywhere.
// Guard: packages/frontend/src/test/guards/workspaceAliases.guard.test.ts.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The workspace packages whose `exports` point at a dist/ that does not exist in a checkout. */
export const SOURCE_PACKAGES = ["markdown", "site", "contract"];

/**
 * `{ "@onden/markdown/slug": "/…/packages/markdown/src/slug.ts", … }`, whole specifiers.
 * The source file of an export is its `types` condition, or the target itself when it is a plain string.
 */
export function workspaceSources() {
  const sources = {};
  for (const folder of SOURCE_PACKAGES) {
    const root = new URL(`../../packages/${folder}/`, import.meta.url);
    const { name, exports } = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
    for (const [subpath, target] of Object.entries(exports)) {
      const specifier = name + subpath.slice(1);
      const source = typeof target === "string" ? target : target.types;
      if (!source?.startsWith("./src/")) throw new Error(`${specifier}: its "exports" entry in packages/${folder}/package.json names no source file under src/`);
      sources[specifier] = fileURLToPath(new URL(source, root));
    }
  }
  return sources;
}

/**
 * The same as Vite's `resolve.alias`. Each entry matches one whole specifier (a `?query` is kept), never a prefix:
 * with plain strings `@onden/markdown` would also take `@onden/markdown/slug`, and the order would matter.
 */
export function workspaceSourceAliases() {
  return Object.entries(workspaceSources()).map(([specifier, replacement]) => (
    { find: new RegExp(`^${specifier.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|\\?)`), replacement }
  ));
}
