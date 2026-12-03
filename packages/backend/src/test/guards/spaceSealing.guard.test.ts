// A space's sealing (`spaces.sealing`, migration 256) has ONE reader: spine/spaceSealing.ts `sealedSpacesOf` (docs/architecture/proposals/
// encrypted-personal-space-reserve-2026-12-03.md batch A, "守門"). Every question "is this space sealed, can the centre read its values?" goes through it,
// so the batch that encrypts changes one place, not every query that happened to look at the column. A reference to the column is an SQL template that
// names `sealing`, or a string literal "sealing" (a Kysely select or where).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
  });
}
const rel = (f: string) => relative(SRC, f).split("\\").join("/");

/** Whether a source names the column: in an SQL template (backticks), or as the string "sealing" / 'sealing'. Comments are left out first (they quote code in backticks). */
function namesSealingColumn(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
  const templates = code.match(/`[^`]*`/g) ?? [];
  return templates.some((t) => /\bsealing\b/.test(t)) || /["']sealing["']/.test(code);
}

// ratchet:list SPACE_SEALING_READERS
const MAY_NAME_THE_COLUMN: Record<string, string> = {
  "spine/spaceSealing.ts": "the one reader, sealedSpacesOf",
  "spine/stampedMerge/dbUnits.ts": "the unit `sealing` of spaces names its column, as every unit does: the merge reads and writes units through that table, never the meaning",
};

describe("only spine/spaceSealing.ts reads a space's sealing", () => {
  it("no other file names the column", () => {
    const naming = sourceFiles(SRC).filter((f) => namesSealingColumn(readFileSync(f, "utf8"))).map(rel).sort();
    expect(naming, "read a space's sealing through spine/spaceSealing.ts sealedSpacesOf").toEqual(Object.keys(MAY_NAME_THE_COLUMN).sort());
  });

  it("finds a query or a Kysely call that names it (negative control)", () => {
    expect(namesSealingColumn("await q(`SELECT id FROM spaces WHERE sealing <> 'none'`);")).toBe(true);
    expect(namesSealingColumn(`db.selectFrom("spaces").select(["id", "sealing"])`)).toBe(true);
    expect(namesSealingColumn("const header = { sealing: await sealedSpacesOf(ws) };")).toBe(false);
    expect(namesSealingColumn("// a comment that quotes `sealing` and `spaces.sealing`\nconst x = 1;")).toBe(false);
  });
});
