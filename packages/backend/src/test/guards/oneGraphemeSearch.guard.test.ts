// One rule for "how short may a search be": none. services/nodeSearch.ts is the one place that decides a query is
// empty (no text, no filter); the HTTP route, the AI tool `searchNodes`, the semantic search and the engines must not add
// a length rule of their own (a person and the AI get the same answer for the same query). The contract is in
// services/textSearch.ts. The check is NOT by variable name: in every file that asks or implements the search, any
// floor-shaped length comparison fails unless FLOOR_EXCEPTIONS names it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const full = join(dir, name);
  if (statSync(full).isDirectory()) return name === "test" ? [] : walk(full);
  return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [full] : [];
});
const code = (file: string): string[] => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).split("\n").map((line) => (line.trim().startsWith("//") ? "" : line));

const FLOORS = [
  /\.length\s*(?:<\s*[2-9]|<=\s*[1-9]|>=\s*[2-9]|>\s*[1-9])\b/,
  /\.length\s*(?:<=?|>=)\s*[A-Za-z_][\w.]*/,
  /\b(?:[2-9]|[1-9]\d+)\s*(?:>|>=|<=|<)\s*[\w.\])]+\.length\b/,
  /\bz\.string\(\)\.min\(\s*[2-9]/,
  /\bMIN_\w*(?:QUERY|SEARCH|CHARS|LENGTH)\w*/,
];
/** A floor-shaped line that is not a search length rule, with the reason. Only shrinks (ratchet:list one-grapheme-floors-backend). */
// ratchet:list one-grapheme-floors-backend
const FLOOR_EXCEPTIONS: Array<{ file: string; line: RegExp; why: string }> = [
  { file: "services/textSearch.ts", line: /token\.length\s*>\s*1/, why: "a lone `-` is a word, `-x` is an exclusion (the query grammar), not a query length" },
  { file: "services/nodeSearch.ts", line: /found\.length\s*>=\s*limit/, why: "how many results are in hand against the page size, not a query length" },
];

describe("search length", () => {
  const asks = walk(SRC).filter((file) => {
    const rel = relative(SRC, file);
    return ["routes/nodes.ts", "services/nodeSearch.ts", "services/textSearch.ts", "services/agentTools/searchNodes.ts", "modules/semantic/routes.ts", "modules/semantic/semanticSearchTool.ts"].includes(rel)
      || code(file).some((line) => /\bsearchNodes\(|\bsemanticSearchNodes\(|\btextSearchEngine\(/.test(line));
  });
  it("lists the files that ask or implement the search", () => {
    expect(asks.length).toBeGreaterThan(5);
  });
  it("none of them has a length floor on the query", () => {
    const floors = asks.flatMap((file) => code(file).flatMap((line, at) => {
      if (!FLOORS.some((floor) => floor.test(line))) return [];
      const rel = relative(SRC, file);
      return FLOOR_EXCEPTIONS.some((ex) => ex.file === rel && ex.line.test(line)) ? [] : [`${rel}:${at + 1}  ${line.trim()}`];
    }));
    expect(floors).toEqual([]);
  });
  it("the AI tool's schema asks for at least one character, not two", () => {
    expect(readFileSync(join(SRC, "services/agentTools/searchNodes.ts"), "utf8")).toMatch(/query: z\.string\(\)\.min\(1\)/);
  });

  it("the floor patterns catch the shapes a variable-name check missed", () => {
    for (const line of ["if (paletteQuery.length < 2) return;", "q.length <= 1", "[...q].length >= 2", "query.length >= MIN_QUERY", "2 > text.length", "z.string().min(2)", "const MIN_SEARCH_CHARS = 2;"]) {
      expect(FLOORS.some((floor) => floor.test(line)), line).toBe(true);
    }
    for (const line of ["q.length === 0", "rows.length > 0", "if (!q.length) return;"]) expect(FLOORS.some((floor) => floor.test(line)), line).toBe(false);
  });
});
