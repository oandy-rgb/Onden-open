import node from "@astrojs/node";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import bootReportPlugin from "./scripts/bootReportPlugin.mjs";
import { codeNotices } from "./scripts/codeNotices.mjs";
import { fontNotices } from "./scripts/fontNotices.mjs";
import hoverWithPointer from "./scripts/hoverWithPointer.mjs";
import ocrAssetsPlugin from "./scripts/ocrAssets.mjs";
import pdfjsAssetsPlugin from "./scripts/pdfjsAssets.mjs";
import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";

// One id per build: lib/lazyWithReload.ts keys its one-reload-per-build guard
// on it. A deploy may pass ONDEN_BUILD_ID (e.g. the git sha); otherwise the
// build time is unique enough.
// Their only import-time effect is registering their own module state (lib/moduleState), which matters only once
// something uses them. Without this, a barrel (lib/data, lib/tasks) re-exporting one puts it in the boot JS.
const REGISTERS_OWN_STATE_ONLY = /\/src\/lib\/(data\/(noteConflicts|peerPairing|deviceSendState|screenWriters)|tasks\/calendarFilter|zoneNames)\.ts$/;

const BUILD_ID = process.env.ONDEN_BUILD_ID || Date.now().toString(36);

export default defineConfig({
  integrations: [react()],
  vite: {
    plugins: [tailwindcss(), bootReportPlugin(), ocrAssetsPlugin(), pdfjsAssetsPlugin(), fontNotices(), codeNotices()],
    // A worker is one file: the explainer's (lib/explainer/worker.ts) has a library that loads itself with import().
    build: {
      rollupOptions: { treeshake: { moduleSideEffects: (id) => !REGISTERS_OWN_STATE_ONLY.test(id) } },
      // terser with a second compress pass, not Vite's default esbuild: the boot JS comes out about 3% smaller
      // gzipped and behaves the same, for a slower build. One worker: Vite starts one per processor core, each with its own
      // memory (about 1 GB more at the build's peak on 4 cores), on a server that builds its own image.
      minify: "terser",
      terserOptions: { compress: { passes: 2 }, maxWorkers: 1 },
    },
    worker: { rollupOptions: { output: { inlineDynamicImports: true } } },
    // A hover tint only with a pointer that hovers; on a touch screen it would stick to the last tap.
    css: { postcss: { plugins: [hoverWithPointer()] } },
    // The build time is its own constant: lib/buildTime (「這次更新」 compares it with when the account was created).
    define: { __ONDEN_BUILD_ID__: JSON.stringify(BUILD_ID), __ONDEN_BUILT_AT__: Date.now() },
    // The @onden/* packages are read from source.
    resolve: { alias: workspaceSourceAliases() },
  },
  output: "static",
  adapter: node({ mode: "standalone" }),
});
