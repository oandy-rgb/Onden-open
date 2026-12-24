// @vitest-environment node
// Why: the server edition of the Android app (vite.capacitor.config.ts) could not be built for five weeks (#2276). Seven
// configs each listed the @onden/markdown sub-paths by hand; an import of `@onden/markdown/block-id` was added, that list
// was not, and the import fell through to the bare name's prefix (`index.ts/block-id`). No check built that config.
// Now the list is each package's own `exports` (scripts/lib/workspaceAliases.mjs). This loads every Vite, Vitest and
// Astro config of the packages that depend on one of those packages and resolves every export in it, so no build is needed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { SOURCE_PACKAGES, workspaceSourceAliases, workspaceSources } from "../../../../../scripts/lib/workspaceAliases.mjs";

const ROOT = join(__dirname, "../../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

type Alias = { find: string | RegExp; replacement: string };
type Config = { resolve?: { alias?: Alias[] }; vite?: { resolve?: { alias?: Alias[] } } };

/** What Vite's alias plugin makes of `id`: the first entry that matches; a string matches itself and `<find>/…`. */
function resolved(id: string, aliases: Alias[]): string {
  const hit = aliases.find(({ find }) => (typeof find === "string" ? id === find || id.startsWith(`${find}/`) : find.test(id)));
  return hit ? id.replace(hit.find, hit.replacement) : id;
}

/** The imports that `aliases` would not send to their source file, one line each. */
function misresolved(aliases: Alias[]): string[] {
  return Object.entries(workspaceSources()).flatMap(([specifier, source]) =>
    ["", "?inline"].flatMap((query) => {
      const got = resolved(specifier + query, aliases);
      return got === source + query ? [] : [`${specifier + query} → ${relative(ROOT, got)}`];
    }));
}

/** A config that names these packages or their folders is keeping a list of its own, complete or not. */
const namesAPackage = (text: string) =>
  text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .some((line) => new RegExp(`@onden\\\\?/(${SOURCE_PACKAGES.join("|")})|\\.\\./(${SOURCE_PACKAGES.join("|")})/`).test(line));

const dependsOnOne = (folder: string) => {
  const manifest = JSON.parse(read(`packages/${folder}/package.json`)) as { dependencies?: object; devDependencies?: object };
  return Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).some((name) => SOURCE_PACKAGES.some((p) => name === `@onden/${p}`));
};
const CONFIGS = readdirSync(join(ROOT, "packages"))
  .filter((folder) => existsSync(join(ROOT, "packages", folder, "package.json")) && dependsOnOne(folder))
  .flatMap((folder) => readdirSync(join(ROOT, "packages", folder))
    .filter((file) => /^((vite|vitest)(\..+)?|astro)\.config\.[cm]?[jt]s$/.test(file))
    .map((file) => `packages/${folder}/${file}`));

describe("workspace packages are read from source through their own exports", () => {
  it("finds the configs both Android editions and the web app are built with", () => {
    expect(CONFIGS).toEqual(expect.arrayContaining([
      "packages/frontend/astro.config.mjs",
      "packages/frontend/vite.browser.config.ts",
      "packages/frontend/vite.capacitor.config.ts",
      "packages/backend/vitest.config.ts",
    ]));
  });

  it("has a source file for every export of every one of those packages", () => {
    for (const folder of SOURCE_PACKAGES) {
      const { name, exports } = JSON.parse(read(`packages/${folder}/package.json`)) as { name: string; exports: object };
      for (const subpath of Object.keys(exports)) {
        const source = workspaceSources()[name + subpath.slice(1)];
        expect(source && existsSync(source), `${name + subpath.slice(1)} has no source file`).toBe(true);
      }
    }
  });

  it.each(CONFIGS)("%s resolves every export and keeps no list of its own", async (path) => {
    let config = (await import(/* @vite-ignore */ join(ROOT, path))).default as Config | ((env: object) => Promise<Config>);
    // Astro's getViteConfig (vitest.astro.config.ts) gives a function: what it returns is what Vite gets.
    if (typeof config === "function") config = await config({ command: "serve", mode: "test" });
    const aliases = (config.vite ?? config).resolve?.alias;
    expect(Array.isArray(aliases), "resolve.alias must be workspaceSourceAliases() (scripts/lib/workspaceAliases.mjs)").toBe(true);
    expect(misresolved(aliases!)).toEqual([]);
    expect(namesAPackage(read(path)), "no hand-written entry: use workspaceSourceAliases()").toBe(false);
  }, 60_000);

  it("gives the browser version's worker bundle the same files", () => {
    expect(read("scripts/build-browser.mjs")).toContain("exactAliasPlugin({ ...workspaceSources(), ...ALIASES })");
  });

  // `tsx` (the backend's dev server and the scripts the tests start) resolves by tsconfig `paths`, which cannot be computed: a
  // missing sub-path type-checks and passes under Vitest, then the script looks for a dist/ no checkout has.
  it("lists every sub-path the backend imports in its tsconfig paths, for tsx", () => {
    const sources = workspaceSources();
    const src = join(ROOT, "packages/backend/src");
    const imported = new Set((readdirSync(src, { recursive: true }) as string[]).filter((file) => file.endsWith(".ts"))
      .flatMap((file) => [...readFileSync(join(src, file), "utf8").matchAll(/(?:\bfrom|\bimport\(|\bimport)\s*"(@onden\/[^"]+)"/g)].map((m) => m[1]))
      .filter((specifier) => specifier in sources));
    expect(imported.size).toBeGreaterThan(5);
    const { config } = ts.parseConfigFileTextToJson("tsconfig.json", read("packages/backend/tsconfig.json"));
    const paths = config.compilerOptions.paths as Record<string, string[]>;
    expect([...imported].filter((s) => !paths[s] || join(ROOT, "packages/backend", paths[s][0]) !== sources[s])).toEqual([]);
  });

  it("fails a hand list: a missing sub-path, and a bare name that takes its sub-paths", () => {
    const sources = workspaceSources();
    const bare = { find: "@onden/markdown", replacement: sources["@onden/markdown"] };
    expect(misresolved([bare])).toContain("@onden/markdown/block-id → packages/markdown/src/index.ts/block-id");
    expect(misresolved([bare, ...workspaceSourceAliases()])).toContain("@onden/markdown/slug → packages/markdown/src/index.ts/slug");
    expect(namesAPackage(`  resolve: { alias: { "@onden/markdown": here } },`)).toBe(true);
    expect(namesAPackage(`  { find: /^@onden\\/site$/, replacement: site },`)).toBe(true);
    expect(namesAPackage(`  // @onden/markdown is read from source.`)).toBe(false);
  });
});
