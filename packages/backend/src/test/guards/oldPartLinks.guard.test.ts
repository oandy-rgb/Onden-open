// Guard: the old paragraph link `[[A#^id]]` and the `^id` mark are read and written only at the boundary, where files
// and old data come in or go out (services/blockMarkerRepair.ts and what it calls, the importers, backup restore, the Obsidian export). The
// app itself knows one paragraph link, `[[A/words]]`, and a second reader of the old one would bring it back to life.
// Source text is scanned, so a failure names the file and the line.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), "../../../..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist" || name === "test") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|generated)\.tsx?$/.test(name) ? [path] : [];
  });
}

const OLD_SYNTAX = /#\\{0,2}\^(?![\\[])|\b(?:legacyBlockAnchors|stripLegacyIds|writeLegacyIds|writePartLinks|oldPartLinkIds|oldLinkId|renameBlockIds|markedBlockIds)\b/;

// ratchet:list old-link-boundary
const BOUNDARY = [
  // the readers and writers themselves
  "markdown/src/blocks.ts",
  "markdown/src/legacyBlockIds.ts",
  "markdown/src/blockLinkRewrite.ts",
  "markdown/src/blockRename.ts",
  "markdown/src/core.ts", // re-exports them
  // coming in: an old install, an imported file, an old backup
  "backend/src/services/blockIdMigration.ts",
  "backend/src/services/blockLinkRewrite.ts",
  "backend/src/services/backupOldLinks.ts",
  "backend/src/modules/importers/markdown/note.ts",
  "backend/src/modules/importers/obsidian/blockIds.ts",
  "backend/src/modules/importers/obsidian/import.ts",
  "backend/src/services/backupBlockIds.ts",
  "backend/src/services/backupRestore.ts",
  // going out: the Obsidian-compatible export
  "markdown/src/partLinkExport.ts",
  "backend/src/services/exportZip.ts",
  // not the link: the published page carries its anchors through redaction as marks and takes them out again
  "backend/src/modules/website/publishing/snapshot.ts",
];

describe("the old paragraph link stays at the boundary", () => {
  const found = ["markdown", "backend", "frontend", "site", "contract"].flatMap((pkg) => sources(join(PACKAGES, pkg, "src"))).flatMap((file) => {
    const rel = relative(PACKAGES, file);
    return readFileSync(file, "utf8").split("\n")
      .map((text, i): [number, string] => [i + 1, text])
      .filter(([, text]) => !/^\s*(\/\/|\/\*|\*)/.test(text) && OLD_SYNTAX.test(text.replace(/\s\/\/ .*$/, "")))
      .map(([n, text]) => ({ rel, line: `${rel}:${n}: ${text.trim()}` }));
  });

  it("is read and written nowhere else", () => {
    expect(found.filter((hit) => !BOUNDARY.includes(hit.rel)).map((hit) => hit.line)).toEqual([]);
  });

  it("every file of the list still needs to be on it", () => {
    expect(BOUNDARY.filter((file) => !found.some((hit) => hit.rel === file))).toEqual([]);
  });
  // A note written the old way, or an imported link whose paragraph came in a later request, waits for this pass: a host
  // that does not start it leaves the link showing as text and its embed as "not found" for good.
  it("the pass that finishes waiting notes is started by the server and by the browser version", () => {
    const starts = (file: string) => /^\s*startPeriodicJob\(\{ name: "block-marker-repair",/m.test(readFileSync(join(PACKAGES, "backend/src", file), "utf8"));
    expect(["server.ts", "browser/worker.ts"].filter((file) => !starts(file))).toEqual([]);
  });
});
