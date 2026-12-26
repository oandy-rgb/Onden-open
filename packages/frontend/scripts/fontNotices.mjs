#!/usr/bin/env node
// Licence texts that must travel with the fonts the server's web page serves. A published site's downloadable copy
// (packages/backend/src/modules/website/publishing/staticSite.ts) redistributes those font files, and reads the list
// written here to put each font's licence beside it (OFL: the licence goes where the font goes).
//
// The frontend build takes `fontNotices()` in its Vite config and then checks its output:
//   node scripts/fontNotices.mjs <built folder>     fails when a font file in it has no licence there
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Which licence text covers a font file, by the start of its name. `source` (from the repository's root) is copied into
 *  the build as `notice`; without one the text is served already (public/). */
export const FONT_NOTICES = [
  { prefix: "fraunces-", notice: "fonts/OFL.txt" },
  { prefix: "plex-", notice: "fonts/OFL.txt" },
  { prefix: "noto-sans-tc-", notice: "fonts/noto-sans-tc-LICENSE.txt", source: "node_modules/@fontsource-variable/noto-sans-tc/LICENSE" },
  { prefix: "noto-serif-tc-", notice: "fonts/noto-serif-tc-LICENSE.txt", source: "node_modules/@fontsource-variable/noto-serif-tc/LICENSE" },
  { prefix: "lxgw-wenkai-tc-", notice: "fonts/lxgw-wenkai-tc-LICENSE.txt", source: "node_modules/@fontsource/lxgw-wenkai-tc/LICENSE" },
  { prefix: "KaTeX_", notice: "fonts/katex-LICENSE.txt", source: "node_modules/katex/LICENSE" },
];

/** The list as served, at `fonts/licences.json`. */
const LIST = "fonts/licences.json";

/** @returns {import("vite").Plugin} */
export function fontNotices() {
  return {
    name: "onden-font-notices",
    generateBundle() {
      for (const { notice, source } of FONT_NOTICES) {
        if (source) this.emitFile({ type: "asset", fileName: notice, source: readFileSync(fileURLToPath(new URL(`../../../${source}`, import.meta.url))) });
      }
      this.emitFile({ type: "asset", fileName: LIST, source: JSON.stringify(FONT_NOTICES.map(({ prefix, notice }) => ({ prefix, notice }))) });
    },
  };
}

/** The font files of `folder` that no notice it holds covers. */
export function unlicensedFonts(folder) {
  return readdirSync(folder, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith(".woff2"))
    .filter((file) => !FONT_NOTICES.some(({ prefix, notice }) => basename(file).startsWith(prefix) && existsSync(join(folder, notice))));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2];
  if (!folder) throw new Error("fontNotices: which built folder?");
  const bare = unlicensedFonts(folder);
  if (bare.length > 0 || !existsSync(join(folder, LIST))) {
    console.error(`fontNotices: ${folder} lacks the licence of ${bare.join(", ") || LIST}. Name it in scripts/fontNotices.mjs.`);
    process.exit(1);
  }
  console.log(`fontNotices: every font in ${folder} has its licence`);
}
