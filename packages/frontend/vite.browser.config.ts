import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { appHeadPlugin } from "./src/appShell/vitePlugin";
import ocrAssetsPlugin from "./scripts/ocrAssets.mjs";

// The browser app's page (npm run build:browser, scripts/build-browser.mjs): the same React app as the web build,
// as a standalone static page. Separate from Astro and from vite.capacitor.config.ts, so the web build's boot
// budget (scripts/check-boot-bundle.mjs) never sees it.
// ONDEN_BROWSER_REACT_DEV=1 (build-browser.mjs --react-dev): React's development build, unminified, so that a render
// error names the component (the smoke test reads it). Never the shipped page: the build goes to its own folder.
const reactDev = process.env.ONDEN_BROWSER_REACT_DEV === "1";
const outDir = process.env.ONDEN_BROWSER_OUT ?? fileURLToPath(new URL("./dist-browser", import.meta.url));

// public/ holds the web build's offline machinery too (the PDF viewer's worker, the service worker). The browser app
// has nothing to cache for offline (the page and its backend are the same files) but it does show uploaded PDFs, so it takes the
// PDF worker (without it the viewer and the text read both fail), the icons, the manifest, the faces the styles ask for, and sql.js for the local copy (src/lib/localDb.ts).
const publicDir = fileURLToPath(new URL("./public", import.meta.url));
const FROM_PUBLIC = ["favicon.svg", "icon-192.png", "icon-512.png", "manifest.webmanifest", "pdf.worker.min.mjs", ...readdirSync(`${publicDir}/fonts`).map((f) => `fonts/${f}`), ...readdirSync(`${publicDir}/sql.js`).map((f) => `sql.js/${f}`)];
// The Service Worker that shows uploaded files (browser-sw/media-sw.js): a plain file at the page's own level, so its
// registration folder is wherever the page is served from.
const mediaServiceWorker = fileURLToPath(new URL("./browser-sw/media-sw.js", import.meta.url));
const takeFromPublic = {
  name: "take-from-public",
  generateBundle(this: { emitFile(file: { type: "asset"; fileName: string; source: Uint8Array }): void }) {
    for (const file of FROM_PUBLIC) this.emitFile({ type: "asset", fileName: file, source: readFileSync(`${publicDir}/${file}`) });
    this.emitFile({ type: "asset", fileName: "media-sw.js", source: readFileSync(mediaServiceWorker) });
  },
};

// The first screen's code is asked for while the worker starts, not after it. BrowserAppShell mounts AppRoot only
// once the worker answers (a second or more on a saved copy), so without this the page's files download one level at
// a time behind that wait: AppRoot, then the workspace, then the editor. modulepreload fetches without running the
// code (importing AppRoot early runs the sign-in client's first request before /api is bridged to the worker).
const FIRST_SCREEN = /\/src\/(AppRoot|components\/(BuilderWorkspace|OverviewEditorHost|NodeInspector))\.tsx$/;
const preloadFirstScreen: Plugin = {
  name: "preload-first-screen",
  transformIndexHtml: {
    order: "post",
    handler(html, context) {
      const bundle = context.bundle;
      if (!bundle) return html;
      const files = new Set<string>();
      const add = (fileName: string) => {
        const chunk = bundle[fileName];
        if (files.has(fileName) || chunk?.type !== "chunk") return;
        files.add(fileName);
        for (const dep of chunk.imports) add(dep);
      };
      for (const chunk of Object.values(bundle)) if (chunk.type === "chunk" && chunk.facadeModuleId && FIRST_SCREEN.test(chunk.facadeModuleId)) add(chunk.fileName);
      // Not the entry's own files: the page's script tag already asks for them.
      const links = [...files].filter((f) => !html.includes(f)).map((f) => `<link rel="modulepreload" crossorigin href="./${f}">`).join("");
      return html.replace("</head>", `${links}</head>`);
    },
  },
};

export default defineConfig({
  plugins: [appHeadPlugin("browser"), react(), tailwindcss(), takeFromPublic, preloadFirstScreen, ocrAssetsPlugin()],
  publicDir: false,
  // Relative addresses: the folder can be served from any path (a preview address per pull request).
  base: "./",
  // The same aliases as astro.config.mjs: the packages are read from source. Subpath entries first (matched by prefix).
  resolve: { alias: [
    ...["slug", "ink", "page-text", "page-images", "note-schedule", "note-pages", "place", "note-split", "cite", "snippet", "media-enhance", "steps-enhance", "block-id", "task-parse", "contract"].map((sub) => ({
      find: `@onden/markdown/${sub}`,
      replacement: fileURLToPath(new URL(`../markdown/src/${{ "page-text": "pageText", "page-images": "pageImages", "note-schedule": "noteSchedule", "note-pages": "notePages", "note-split": "noteSplit", "media-enhance": "mediaEnhance", "steps-enhance": "stepsEnhance", "block-id": "blockId", "task-parse": "taskParse", contract: "sharedContract" }[sub] ?? sub}.ts`, import.meta.url)),
    })),
    { find: "@onden/markdown", replacement: fileURLToPath(new URL("../markdown/src/index.ts", import.meta.url)) },
    { find: /^@onden\/site$/, replacement: fileURLToPath(new URL("../site/src/index.ts", import.meta.url)) },
  ] },
  envPrefix: ["VITE_", "PUBLIC_"],
  define: {
    "import.meta.env.VITE_BROWSER_APP": JSON.stringify("true"),
    // One id per build: lib/lazyWithReload.ts reloads at most once per build when a stale chunk is asked for.
    __ONDEN_BUILD_ID__: JSON.stringify(process.env.ONDEN_BUILD_ID || Date.now().toString(36)),
    // When it was made: lib/buildTime. ONDEN_BUILT_AT_MS only for e2e/layout-audit, which builds a "future" build so
    // that its fresh accounts count as older than it and the 「這次更新」 card appears (screen whats-new-card).
    __ONDEN_BUILT_AT__: Number(process.env.ONDEN_BUILT_AT_MS) || Date.now(),
  },
  build: {
    outDir,
    // Unminified with ONDEN_BROWSER_REACT_DEV=1, or with ONDEN_BROWSER_MINIFY=0 alone (production React, readable function
    // names in a CPU profile: e2e/browser-app/hugeNoteTyping.mjs --save-profiles).
    ...(reactDev || process.env.ONDEN_BROWSER_MINIFY === "0" ? { minify: false } : {}),
    emptyOutDir: false, // scripts/build-browser.mjs empties the folder once, before it adds the worker files
    rollupOptions: { input: fileURLToPath(new URL("./browser.html", import.meta.url)) },
  },
});
