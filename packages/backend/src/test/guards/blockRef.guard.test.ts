// Guard: who cites a paragraph is counted in ONE place, and a copied block link writes its id only through the paste
// path. A second copy would drift on who may be named. These scans read source text, so a failure names the file and line.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|generated)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Non-comment lines of every package source matching `pattern`, minus the allowed files. */
function offenders(pattern: RegExp, allowed: readonly string[]): string[] {
  return ["markdown", "backend", "frontend"].flatMap((pkg) => sources(join(PACKAGES, pkg, "src"))).flatMap((file) => {
    const rel = relative(PACKAGES, file);
    if (allowed.includes(rel)) return [];
    return readFileSync(file, "utf8").split("\n")
      .map((text, i): [number, string] => [i + 1, text])
      .filter(([, text]) => !/^\s*(\/\/|\/\*|\*)/.test(text) && pattern.test(text))
      .map(([n, text]) => `${rel}:${n}: ${text.trim()}`);
  });
}

describe("block links have one owner", () => {
  it("who cites a paragraph is read in one place (server), and the app only asks for it", () => {
    // A frontend scan of every note's text for `[[X#^id]]` would be a second count that ignores read scope.
    expect(offenders(/(?<!\.)\bblockCitations\(/, [
      "backend/src/services/blockCitations.ts", "frontend/src/lib/data/reads.ts",
    ])).toEqual([]);
    expect(offenders(/\/block-citations\b/, [
      "backend/src/routes/nodes.ts", "frontend/src/lib/data/reads.ts",
    ])).toEqual([]);
  });

  it("a copied block link writes its id only through the paste path", () => {
    // copyBlockLink prepares an id (pending); only pasteBlockLink / the ((-pick write it.
    expect(offenders(/\bpasteBlockLink\(/, [
      "frontend/src/lib/blockSafety/pendingLink.ts", "frontend/src/lib/noteEditorCore.ts",
    ])).toEqual([]);
    expect(offenders(/\bprepareBlockId\(/, ["frontend/src/lib/editorParagraphActions.ts"])).toEqual([]);
  });
});
