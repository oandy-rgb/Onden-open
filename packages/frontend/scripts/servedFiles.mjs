// Vite plugin for files of installed packages that our own site serves beside the program and never commits (the text
// recogniser's, ocrAssets.mjs; pdf.js's, pdfjsAssets.mjs): the dev server answers them from node_modules, a build emits
// them as assets of the client bundle. `folder` names the package and its version ("ocr/7.0.0/"), so a kept copy is never
// stale and the service workers keep it by the folder (public/sw.js, scripts/browserProgram.mjs).
const TYPES = { ".js": "text/javascript", ".wasm": "application/wasm" };

/** `files()` gives each served path under `folder` and the installed file it is; `read(file)` the bytes served for it. */
export function servedFilesPlugin({ name, folder, files, read }) {
  const root = folder.slice(0, folder.indexOf("/") + 1);
  return {
    name,
    configureServer(server) {
      const all = files();
      server.middlewares.use((req, res, next) => {
        const path = (req.url ?? "").split("?")[0].replace(new RegExp(`^.*?/${root}`), root);
        const file = path.startsWith(folder) ? all[path.slice(folder.length)] : undefined;
        if (!file) return next();
        res.setHeader("Content-Type", TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream");
        res.end(read(file));
      });
    },
    generateBundle() {
      // Only the bundle the browser loads (Astro also builds a server bundle).
      if (this.environment && this.environment.name !== "client") return;
      for (const [path, file] of Object.entries(files())) this.emitFile({ type: "asset", fileName: `${folder}${path}`, source: read(file) });
    },
  };
}
