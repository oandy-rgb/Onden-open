// Body write guard (D27): a note body is written in one way. Whoever UPDATEs
// content_nodes.markdown also runs the body pipeline (services/
// bodySideEffects.ts applyBodyChange): wikilink edges, block ids, backup,
// module content hooks (search embedding) and the cascade. A file that writes
// the column without it leaves the body unlinked, unindexed and unbacked —
// the Notion row-page import did (importNotionDatabase.ts attachBody).
//
// Source scan, like readGuard.test.ts: every non-test file that sets the
// markdown column must also call applyBodyChange.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative, sep } from "node:path";

const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "test" ? [] : sourceFiles(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

// `SET … markdown = …` in SQL, a built assignment (`markdown = $n` pushed
// onto a SET list), or the `set("markdown", …)` column helper.
const WRITES_BODY = /\bSET\b[^`;]*?\bmarkdown\s*=|[`"']markdown\s*=\s*\$|\bset\(\s*["']markdown["']/i;

describe("body write guard (D27)", () => {
  it("every file that writes content_nodes.markdown runs applyBodyChange", () => {
    const offenders = sourceFiles(srcDir)
      .filter((file) => !file.endsWith("bodySideEffects.ts"))
      .filter((file) => {
        const text = readFileSync(file, "utf8");
        return WRITES_BODY.test(text) && !text.includes("applyBodyChange(");
      })
      .map((file) => relative(srcDir, file).split(sep).join("/"));
    expect(offenders).toEqual([]);
  });

  // What a write leaves standing beside a body, and so what the note shows after it, is worked out in one place (migration 325): every writer of the column
  // goes through applyBodyChange, and nobody else refreshes the projection for a write made here.
  it("every file that writes a node's columns through applyNodeColumns runs applyBodyChange", () => {
    const callers = sourceFiles(srcDir).filter((file) => /(?<!function )\bapplyNodeColumns\(/.test(readFileSync(file, "utf8")));
    expect(callers.length).toBeGreaterThanOrEqual(3);
    expect(callers.filter((file) => !readFileSync(file, "utf8").includes("applyBodyChange("))).toEqual([]);
    const setsBody = /\bupdateTable\(\s*["']content_nodes["']\s*\)\s*\.set\(\{[^}]*\bmarkdown\b/;
    expect('db.updateTable("content_nodes").set({ markdown: text })').toMatch(setsBody);
    expect(sourceFiles(srcDir).filter((file) => setsBody.test(readFileSync(file, "utf8")))).toEqual([]);
  });

  it("only the body pipeline, a received bundle and a join refresh the shown text", () => {
    const callers = sourceFiles(srcDir).filter((file) => /(?<!function )\brefreshShownBodies\(/.test(readFileSync(file, "utf8").replace(/^\s*(\/\/|\*).*$/gm, "")))
      .map((file) => relative(srcDir, file).split(sep).join("/")).sort();
    expect(callers).toEqual(["services/bodySideEffects.ts", "services/receivedDerivation.ts", "services/stampedJoin.ts"]);
  });

  it("the scan sees the known body writers", () => {
    const writers = sourceFiles(srcDir)
      .filter((file) => WRITES_BODY.test(readFileSync(file, "utf8")))
      .map((file) => relative(srcDir, file).split(sep).join("/"));
    expect(writers).toEqual(expect.arrayContaining(["modules/importers/notion/database.ts"]));
    // A save and an event-history undo write the body through nodeUpdate's applyNodeColumns
    // (a column list the scan above cannot see), then each runs applyBodyChange itself.
    const read = (file: string) => readFileSync(join(srcDir, file), "utf8");
    expect(read("services/nodeUpdate.ts")).toMatch(/NODE_COLUMNS = \[[^\]]*"markdown"[\s\S]*applyBodyChange\(/);
    expect(readFileSync(join(srcDir, "services/eventRestore/restore.ts"), "utf8")).toMatch(/applyNodeColumns\([\s\S]*applyBodyChange\(/);
  });
});
