// The contract of TextSearchEngine.build: every query text is DEFINED (it answers or matches nothing), so a typed prefix of
// query syntax is never an error, no placeholder is left without a value, and a term reaches the database as it was typed
// (no character dropped or rewritten). Needs no database.
import { describe, expect, it } from "vitest";
import { pgroongaEngine, portableEngine } from "../services/textSearch.js";
import { SEARCH_SYNTAX_PREFIXES } from "./helpers/searchSyntaxPrefixes.js";

const HOSTILE = [...SEARCH_SYNTAX_PREFIXES, "", "  "];

const ENGINES = [["pgroonga", pgroongaEngine], ["portable", portableEngine]] as const;

/** The quoted phrases of every `a OR b` condition among the parameters pgroonga is given. */
const phrases = (params: unknown[]): string[] => params.flatMap((p) => (typeof p === "string" && p.startsWith("\"") ? p.split(" OR ") : []));

const built = (engine: typeof pgroongaEngine, typed: string) => {
  const params: unknown[] = ["workspace"];
  return { sql: engine.build("n", typed, params), params };
};

// What is looked for: the highlighted terms (the params `keywords` refers to), the same in both engines.
const lookedFor = (engine: typeof pgroongaEngine, typed: string): unknown[] => {
  const { sql, params } = built(engine, typed);
  return [...sql.keywords.matchAll(/\$(\d+)/g)].map((m) => params[Number(m[1]) - 1]);
};

describe.each(ENGINES)("%s: the typed text is looked for as written", (name, engine) => {
  it.each([
    ["C++", ["C++"]], ["g++", ["g++"]], ["i++", ["i++"]], ["Dijkstra's", ["Dijkstra's"]], ["don't", ["don't"]],
    ["Newton's law", ["Newton's", "law"]], ["C++ 指標", ["C++", "指標"]],
    ["(", ["("]], ["-", ["-"]], ["()", ["()"]], ["\"kafka", ["kafka"]], ["(kafka", ["(kafka"]], ["kafka)", ["kafka)"]], ["~kafka", ["~kafka"]],
    ["+kafka", ["+kafka"]], ["kafka:", ["kafka:"]], ["*kafka", ["*kafka"]], ["kafka*", ["kafka*"]], ["100:300", ["100:300"]],
    ["https://kafka.io", ["https://kafka.io"]], ["C:\\", ["C:\\"]], ["\"exact phrase\" -kafka", ["exact phrase"]], ["kafka OR", ["kafka"]], ["OR", ["OR"]],
  ])("%j is looked for as %j", (typed, terms) => {
    expect(lookedFor(engine, typed)).toEqual(terms);
    const { params } = built(engine, typed);
    for (const term of terms) {
      const escaped = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
      // pgroonga gets the term as a quoted phrase, where only `"` and `\` are escaped; ILIKE gets it escaped for LIKE only.
      if (name === "pgroonga") expect(phrases(params), typed).toContain(`"${term.replace(/["\\]/g, "\\$&")}"`);
      else expect(params, typed).toContain(escaped);
    }
  });
  it.each(["", "  ", "OR OR", "-a", "-kafka", "--kafka", "\"\""])("%j asks for nothing", (typed) => {
    const { sql, params } = built(engine, typed);
    expect(sql.match).toBe("false");
    expect(params).toEqual(["workspace"]);
  });
});

describe("every query text is defined by both engines", () => {
  const placeholders = (sql: string): number[] => [...sql.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  it.each(ENGINES)("%s: no hostile prefix leaves a placeholder without a value", (_name, engine) => {
    for (const text of HOSTILE) {
      const params: unknown[] = ["workspace"];
      const sql = engine.build("n", text, params);
      const used = placeholders(`${sql.match} ${sql.order} ${sql.keywords}`);
      for (const index of used) expect(index, JSON.stringify(text)).toBeLessThanOrEqual(params.length);
      // every value pushed is used (Postgres cannot type an unused parameter)
      for (let index = 2; index <= params.length; index++) expect(used, `${JSON.stringify(text)} leaves $${index} unused`).toContain(index);
    }
  });
  it("pgroonga also reads one or two Latin letters or digits with the portable engine's condition", () => {
    for (const text of ["q", "7", "qu", "é"]) {
      const { match } = pgroongaEngine.build("n", text, ["w"]);
      expect(match, text).toContain("ILIKE");
      expect(match, `${text}: pgroonga's own match is kept, for what its normaliser folds (full-width digits)`).toContain("&@~ ");
    }
    for (const text of ["筆", "kafka", "C++"]) {
      const { match } = pgroongaEngine.build("n", text, ["w"]);
      expect(match, text).toContain("n.title &@~ ");
      expect(match, text).not.toContain("ILIKE");
    }
  });
  it("pgroonga is also asked for a word that ends in a Latin letter with the neutral tone ˙ after it, and for no other", () => {
    const asked = (text: string): string[] => phrases(built(pgroongaEngine, text).params);
    expect(asked("kafka")).toEqual(['"kafka"', '"kafka˙"']);
    for (const text of ["筆", "C++", "100"]) expect(asked(text), text).toEqual([`"${text}"`]);
  });
  it("the portable engine looks for both spellings of a term", () => {
    const params: unknown[] = ["w"];
    portableEngine.build("n", "é", params);
    expect(params).toEqual(expect.arrayContaining(["%é%", "%é%"]));
  });
});
