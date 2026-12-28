import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { appHeadPlugin } from "./src/appShell/vitePlugin";
import ocrAssetsPlugin from "./scripts/ocrAssets.mjs";
import pdfjsAssetsPlugin from "./scripts/pdfjsAssets.mjs";
import { codeNotices } from "./scripts/codeNotices.mjs";

import { workspaceSourceAliases } from "../../scripts/lib/workspaceAliases.mjs";

// Capacitor build — standalone React SPA, separate from Astro
export default defineConfig({
  plugins: [appHeadPlugin("capacitor"), react(), tailwindcss(), ocrAssetsPlugin(), pdfjsAssetsPlugin(), codeNotices()],
  // The @onden/* packages are read from source.
  resolve: { alias: workspaceSourceAliases() },
  // A worker is one file (astro.config.mjs).
  worker: { rollupOptions: { output: { inlineDynamicImports: true } } },
  envPrefix: ["VITE_", "PUBLIC_"],
  define: {
    "import.meta.env.VITE_NATIVE": JSON.stringify("true"),
    __ONDEN_BUILT_AT__: Date.now(), // lib/buildTime
  },
  build: {
    outDir: "dist-cap",
    emptyOutDir: true,
  },
});
