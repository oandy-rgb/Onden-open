#!/usr/bin/env node
// Licence notices that must travel with code Onden adapted into its own sources: minifying drops the comments, and no package
// carries them. The one list of them; the web builds copy each text into the folder they produce, and THIRD_PARTY_NOTICES.md
// (scripts/thirdPartyNotices.mjs) names them from here.
//
// Every build that carries the code takes `codeNotices()` in its Vite config (the server's web page, which the frontend image
// and the desktop app serve; the browser version; the Android app) and then runs the check on its output:
//   node scripts/codeNotices.mjs <built folder>     fails when a notice is missing from it or differs from the source
// Only Node's own modules here: the licence check runs without node_modules.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CODE_NOTICES = [
  {
    /** The source text, from the repository's root. */
    source: "packages/backend/notices/eg-walker-reference.txt",
    /** Where it is served, from the built folder. */
    served: "eg-walker-reference.txt",
  },
];

const textOf = (source) => readFileSync(fileURLToPath(new URL(`../../../${source}`, import.meta.url)));

/** @returns {import("vite").Plugin} */
export function codeNotices() {
  return {
    name: "onden-code-notices",
    generateBundle() {
      for (const { source, served } of CODE_NOTICES) this.emitFile({ type: "asset", fileName: served, source: textOf(source) });
    },
  };
}

/** The notices `folder` does not hold as they are in the sources. */
export function missingNotices(folder) {
  return CODE_NOTICES.filter(({ source, served }) => {
    try {
      return !readFileSync(resolve(folder, served)).equals(textOf(source));
    } catch {
      return true;
    }
  }).map(({ served }) => served);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2];
  if (!folder) throw new Error("codeNotices: which built folder?");
  const missing = missingNotices(folder);
  if (missing.length > 0) {
    console.error(`codeNotices: ${folder} lacks the licence notice(s) ${missing.join(", ")} of code it carries. Is codeNotices() in that build's Vite config?`);
    process.exit(1);
  }
  console.log(`codeNotices: ${folder} carries ${CODE_NOTICES.length} notice(s)`);
}
