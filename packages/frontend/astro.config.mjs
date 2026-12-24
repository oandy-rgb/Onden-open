import node from "@astrojs/node";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";
import bootReportPlugin from "./scripts/bootReportPlugin.mjs";
import hoverWithPointer from "./scripts/hoverWithPointer.mjs";
import ocrAssetsPlugin from "./scripts/ocrAssets.mjs";

// One id per build: lib/lazyWithReload.ts keys its one-reload-per-build guard
// on it. A deploy may pass ONDEN_BUILD_ID (e.g. the git sha); otherwise the
// build time is unique enough.
const BUILD_ID = process.env.ONDEN_BUILD_ID || Date.now().toString(36);

// Astro 7 bundles with Rolldown (Vite 8). Left alone it splits the boot JS (what AppRoot and the workspace import
// statically) into ~200 small chunks that gzip about 15% worse than Rollup's 11, and the 302.9 KiB budget
// (scripts/check-boot-bundle.mjs) fails. The island's component and the workspace are loaded by dynamic import, so
// they are not "initial" for Rolldown; making them entries puts everything they import statically in one `boot` chunk.
// `includeDependenciesRecursively: false` keeps that chunk to the modules boot code really imports: with it on,
// every unused re-export of a barrel (modules/tasks/index.ts re-exports the task screens) would be pulled in too.
// That option needs preserveEntrySignatures other than Astro's "exports-only" (allow-extension: exports are kept).
// The virtual module Astro makes of a .astro component's <script>.
const PAGE_SCRIPT = /\.astro\?astro&type=script/;

const SITE_FRAMES = /[\\/]siteFrame[\\/]SiteFrames\.tsx$/;

/** Whether a module matching `importer` imports `id`, directly or through other modules (static imports only). */
function importedBy(importer, id, context, seen = new Set()) {
  if (importer.test(id)) return true;
  if (seen.has(id)) return false;
  seen.add(id);
  return (context.getModuleInfo(id)?.importers ?? []).some((parent) => importedBy(importer, parent, context, seen));
}

function bootChunkPlugin() {
  return {
    name: "onden-boot-chunk",
    apply: "build",
    applyToEnvironment: (environment) => environment.name === "client",
    configEnvironment(name) {
      // The published pages' CSS comes from the server build. The sheets under the site's frames have rules of equal
      // specificity (the later one wins): in one file they keep the import order; split up, Astro 7 links the note
      // body's sheet last, and callout, list and table spacing on published pages changes.
      if (name !== "client") return { build: { rolldownOptions: { output: { codeSplitting: { groups: [
        { name: (id, context) => (id.endsWith(".css") && importedBy(SITE_FRAMES, id, context) ? "SiteFrames" : null) },
      ] } } } } };
      return { build: { rolldownOptions: {
        preserveEntrySignatures: "allow-extension",
        output: { codeSplitting: { groups: [{
          name: (id, context) => (importedBy(PAGE_SCRIPT, id, context) ? null : "boot"), tags: ["$initial"], includeDependenciesRecursively: false,
        }] } },
      } } };
    },
    buildStart() {
      // Exports stay: the island imports AppRoot's default, the page imports the workspace's.
      for (const file of ["AppRoot.tsx", "components/BuilderWorkspace.tsx"]) {
        this.emitFile({ type: "chunk", preserveSignature: "allow-extension", id: fileURLToPath(new URL(`./src/${file}`, import.meta.url)) });
      }
    },
    // A page's own <script> (the published site's search, diagrams, copy button…) must not load the app: folded into
    // `boot` it becomes a bare `import "./boot.js"` there and none of it runs on the published page, with a green build.
    generateBundle(_options, bundle) {
      const broken = Object.values(bundle).filter((chunk) => chunk.type === "chunk" && PAGE_SCRIPT.test(chunk.facadeModuleId ?? "")
        && chunk.imports.some((file) => bundle[file]?.name === "boot"));
      if (broken.length) this.error(`page scripts that load the app's boot chunk: ${broken.map((chunk) => chunk.fileName).join(", ")}`);
    },
  };
}

export default defineConfig({
  // Astro 7 changed the default from true to "jsx"; keep the minified HTML the web build always had.
  compressHTML: true,
  integrations: [react()],
  vite: {
    plugins: [tailwindcss(), bootReportPlugin(), ocrAssetsPlugin(), bootChunkPlugin()],
    // A hover tint only with a pointer that hovers; on a touch screen it would stick to the last tap.
    css: { postcss: { plugins: [hoverWithPointer()] } },
    // CSS as the Astro 6 (Vite 7) build wrote it: its minifier and its support range. Vite 8's default minifier
    // rewrites `max-width: 600px` to `width<=600px` (in @container whatever the target), which iOS before 16.4
    // ignores, dropping the whole rule.
    build: { cssMinify: "esbuild", cssTarget: ["chrome107", "edge107", "firefox104", "safari16"] },
    // The build time is its own constant: lib/buildTime (「這次更新」 compares it with when the account was created).
    define: { __ONDEN_BUILD_ID__: JSON.stringify(BUILD_ID), __ONDEN_BUILT_AT__: Date.now() },
    // @onden/markdown is read from source (the backend image alone builds its dist).
    resolve: { alias: [
    // The subpath entries first: an alias matches by prefix, and the local-DB
    // worker may import only slug/ink/snippet (test/workerImports.test.ts).
    { find: "@onden/markdown/slug", replacement: fileURLToPath(new URL("../markdown/src/slug.ts", import.meta.url)) },
    { find: "@onden/markdown/ink", replacement: fileURLToPath(new URL("../markdown/src/ink.ts", import.meta.url)) },
    { find: "@onden/markdown/page-text", replacement: fileURLToPath(new URL("../markdown/src/pageText.ts", import.meta.url)) },
    { find: "@onden/markdown/page-images", replacement: fileURLToPath(new URL("../markdown/src/pageImages.ts", import.meta.url)) },
    { find: "@onden/markdown/note-split", replacement: fileURLToPath(new URL("../markdown/src/noteSplit.ts", import.meta.url)) },
    { find: "@onden/markdown/note-schedule", replacement: fileURLToPath(new URL("../markdown/src/noteSchedule.ts", import.meta.url)) },
    { find: "@onden/markdown/note-pages", replacement: fileURLToPath(new URL("../markdown/src/notePages.ts", import.meta.url)) },
    { find: "@onden/markdown/place", replacement: fileURLToPath(new URL("../markdown/src/place.ts", import.meta.url)) },
    { find: "@onden/markdown/snippet", replacement: fileURLToPath(new URL("../markdown/src/snippet.ts", import.meta.url)) },
    { find: "@onden/markdown/contract", replacement: fileURLToPath(new URL("../markdown/src/sharedContract.ts", import.meta.url)) },
    { find: "@onden/markdown/media-enhance", replacement: fileURLToPath(new URL("../markdown/src/mediaEnhance.ts", import.meta.url)) },
    { find: "@onden/markdown/steps-enhance", replacement: fileURLToPath(new URL("../markdown/src/stepsEnhance.ts", import.meta.url)) },
    { find: "@onden/markdown/block-id", replacement: fileURLToPath(new URL("../markdown/src/blockId.ts", import.meta.url)) },
    { find: "@onden/markdown/task-parse", replacement: fileURLToPath(new URL("../markdown/src/taskParse.ts", import.meta.url)) },
    { find: "@onden/markdown", replacement: fileURLToPath(new URL("../markdown/src/index.ts", import.meta.url)) },
    // @onden/site's root entry is dist/ in its package.json; the frontend reads
    // it from source too. Exact match only: "@onden/site/react" resolves by the
    // package's own exports (also source).
    { find: /^@onden\/site$/, replacement: fileURLToPath(new URL("../site/src/index.ts", import.meta.url)) },
  ] },
  },
  output: "static",
  adapter: node({ mode: "standalone" }),
});
