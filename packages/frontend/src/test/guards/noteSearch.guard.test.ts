// Searching notes has one path (lib/data/noteSearch.ts, reads.notes.search): the server first,
// this device's index when offline, a typo-tolerant match last. The sidebar and the command
// palette used to each run their own; a second door that queries /api/nodes/search or the local
// index itself brings back "same query, different notes".
//
// A failure names the file: call reads.notes.search instead.
import { describe, expect, it } from "vitest";
import { codeLines, findUses, sourceFiles } from "./sources";
import { entryHint } from "../../../../../scripts/entrypointsCatalog.mjs";

describe("one note search", () => {
  const files = sourceFiles(".");
  it("only noteSearch.ts asks the server's search or the local index for notes", () => {
    const uses = findUses(files, /\/api\/nodes\/search|\blocalCopy\.search\(/, ["lib/data/noteSearch.ts"]);
    expect(uses, entryHint("note-search")).toEqual([]);
  });

  // No door decides "this query is too short to ask the server": the server answers any text of one grapheme or more
  // (backend TextSearchEngine.build contract), and the device's index is only the offline fallback. A length rule in a file
  // that asks the search brings back "one character finds less than two". The check is NOT by variable name: in every file
  // that asks the search (and the on-device index itself) any floor-shaped length comparison fails — `< 2`, `<= 1`, `>= 2`,
  // `> 1`, a named constant, a spread `[...q].length`, `.min(2)`, `minLength`/`minMatchCharLength` — unless FLOOR_EXCEPTIONS names it.
  const FLOORS = [
    /\.length\s*(?:<\s*[2-9]|<=\s*[1-9]|>=\s*[2-9]|>\s*[1-9])\b/,
    /\.length\s*(?:<=?|>=)\s*[A-Za-z_][\w.]*/,
    /\b(?:[2-9]|[1-9]\d+)\s*(?:>|>=|<=|<)\s*[\w.\])]+\.length\b/,
    /\bz\.string\(\)\.min\(\s*[2-9]/,
    /\bmin(?:Match)?(?:Char)?(?:Length)\s*[:=(]\s*[2-9]/,
    /\bMIN_\w*(?:QUERY|SEARCH|CHARS|LENGTH)\w*/,
  ];
  /** A floor-shaped line that is not a search length rule, with the reason. Only shrinks (ratchet:list one-grapheme-floors). */
  // ratchet:list one-grapheme-floors
  const FLOOR_EXCEPTIONS: Array<{ file: string; line: RegExp; why: string }> = [
    { file: "lib/data/noteSearch.ts", line: /minMatchCharLength: 2/, why: "Fuse's typo-tolerant match runs only AFTER the exact answer found nothing (after the one exact answer, never instead of it); a one-character typo match is noise" },
    { file: "lib/data/noteSearch.ts", line: /\.length\s*>\s*0|\b(?:rows|hits|candidates)\.length\s*>=?\s*(?:limit\b|LOCAL_INDEX_LIMIT\b)|\bextra\.length\s*>\s*room\b|\blimit\s*-\s*found\.rows\.length/, why: "emptiness and how many rows a source returned against its limit, not a query length" },
  ];
  it("no file that asks the note search (or is the on-device index) has a length floor", () => {
    const asks = files.filter((file) => file.endsWith("lib/localDbWorker.ts") || codeLines(file).some((line) => /\breads\.notes\.search\(|\bsearchNotes\(|\/api\/nodes\/search|\blocalCopy\.search\(/.test(line)));
    expect(asks.length).toBeGreaterThan(3);
    // The worker is a big file of storage code: only its search (searchNodes … exportDatabase) is read.
    const linesOf = (file: string): string[] => {
      const all = codeLines(file);
      if (!file.endsWith("lib/localDbWorker.ts")) return all;
      const from = all.findIndex((line) => /^async function searchNodes\(/.test(line)), to = all.findIndex((line, at) => at > from && /^async function exportDatabase\(/.test(line));
      return all.map((line, at) => (at >= from && at < to ? line : ""));
    };
    const floors = asks.flatMap((file) => linesOf(file).flatMap((line, at) => {
      if (!FLOORS.some((floor) => floor.test(line))) return [];
      const rel = file.slice(file.indexOf("/src/") + 5);
      return FLOOR_EXCEPTIONS.some((ex) => ex.file === rel && ex.line.test(line)) ? [] : [`${rel}:${at + 1}  ${line.trim()}`];
    }));
    expect(floors, "the server answers one grapheme: do not add a length floor here (a floor shared by server and client belongs in @onden/markdown)").toEqual([]);
  });

  it("the floor patterns catch the shapes a variable-name check missed", () => {
    for (const line of ["if (paletteQuery.length < 2) return;", "q.length <= 1", "[...q].length >= 2", "query.length >= MIN_QUERY", "2 > text.length", "z.string().min(2)", "const MIN_SEARCH_CHARS = 2;"]) {
      expect(FLOORS.some((floor) => floor.test(line)), line).toBe(true);
    }
    for (const line of ["q.length === 0", "rows.length > 0", "if (!q.length) return;"]) expect(FLOORS.some((floor) => floor.test(line)), line).toBe(false);
  });
});
