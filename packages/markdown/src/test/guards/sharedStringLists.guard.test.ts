// Guard: the same list of strings is not written out in both the backend and the frontend, nor retyped on one side
// when the shared contract already defines it.
//
// A list both sides type — the columns a wire format may leave out, the values the server validates and the app
// offers — is a contract written twice; when one side gains an entry the other does not, nothing fails until a user
// sees it. Such a list has one definition in @onden/markdown (sharedContract.ts, and syncProtocol.ts next to it for the
// sync wire formats), and both sides import it from `@onden/markdown/contract`.
//
// What counts: an array literal in product code (no tests, no fixtures) with 3 or more distinct string literals.
// Two arrays match when they hold the same strings, in any order. A list fails when it is written in two of: backend,
// frontend, the shared contract files (CONTRACT_FILES). crossPackage.guard.test.ts only sees the names it
// lists; dup:check's threshold is longer than such a list and dup:near only compares functions, so this reads the
// syntax tree of every file.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { FILES, type SourceFile } from "./sources";

const PACKAGES = fileURLToPath(new URL("../../../../", import.meta.url));
/** Where a shared list lives. A list here retyped in backend or frontend fails too: import it instead. */
const CONTRACT_FILES = ["markdown/src/sharedContract.ts", "markdown/src/syncProtocol.ts", "markdown/src/rollupOps.ts"];
const SHARED_HOME = "packages/markdown/src/sharedContract.ts (a sync wire format: syncProtocol.ts next to it), imported on both sides from @onden/markdown/contract";

/**
 * The same strings on both sides by coincidence, not one contract: key = the strings sorted and joined with ",".
 * Each says why the two lists may differ some day without anything breaking.
 */
// ratchet:list SHARED_STRING_LIST_COINCIDENCES
const COINCIDENCES: Record<string, string> = {};

type Site = { path: string; line: number };

/** Every array literal in `file` with 3+ distinct string literals, keyed by those strings (sorted, joined with ","). */
function stringLists(file: SourceFile): Array<{ key: string; site: Site }> {
  const source = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, file.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Array<{ key: string; site: Site }> = [];
  const visit = (node: ts.Node) => {
    if (ts.isArrayLiteralExpression(node)) {
      const strings = [...new Set(node.elements.filter(ts.isStringLiteralLike).map((e) => e.text))].sort();
      if (strings.length >= 3) {
        found.push({ key: strings.join(","), site: { path: file.path, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 } });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Which of the three places a file is in, or null for one this guard does not read. */
const sideOf = (path: string): "backend" | "frontend" | "contract" | null =>
  CONTRACT_FILES.includes(path) ? "contract" : path.startsWith("backend/") ? "backend" : path.startsWith("frontend/") ? "frontend" : null;

/** The lists written in two or more of backend, frontend and the contract files, each with where it is. `files` paths
 *  start with the package folder (backend/…, frontend/…, markdown/…), as FILES gives them. */
function listsOnTwoSides(files: SourceFile[]): Map<string, Site[]> {
  const byKey = new Map<string, Site[]>();
  for (const file of files.filter((f) => sideOf(f.path) !== null)) {
    for (const { key, site } of stringLists(file)) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key)!.push(site);
    }
  }
  return new Map([...byKey].filter(([, sites]) => new Set(sites.map((s) => sideOf(s.path))).size >= 2));
}

const describeSites = (key: string, sites: Site[]) =>
  `[${key.split(",").map((s) => JSON.stringify(s)).join(", ")}] is written in ${sites.map((s) => `packages/${s.path}:${s.line}`).join(" and ")}: define it once in ${SHARED_HOME}`;

// FILES drops comment lines (so a list in prose is not code); read the files as written for the line numbers.
const PRODUCT: SourceFile[] = FILES
  .filter((f) => sideOf(f.path) !== null)
  .map((f) => ({ path: f.path, text: readFileSync(join(PACKAGES, f.path), "utf8") }));

describe("a list of strings the backend and the frontend both need is written once", () => {
  const both = listsOnTwoSides(PRODUCT);

  it("no list of 3+ strings appears in two of backend, frontend and the shared contract", () => {
    const offenders = [...both].filter(([key]) => !(key in COINCIDENCES)).map(([key, sites]) => describeSites(key, sites));
    expect(offenders, offenders.join("\n")).toEqual([]);
  });

  it("every coincidence still matches (a stale entry is deleted, so the list only shrinks)", () => {
    expect(Object.keys(COINCIDENCES).filter((key) => !both.has(key))).toEqual([]);
  });

  it("catches a copy: the same strings in another order, on the other side, with both places in the message", () => {
    const files: SourceFile[] = [
      { path: "backend/src/services/x.ts", text: 'export const A = ["parent_id", "space_id", "last_actor"] as const;' },
      { path: "frontend/src/lib/x.ts", text: 'const B = [\n  "last_actor", "parent_id", "space_id",\n];' },
      { path: "frontend/src/lib/y.ts", text: 'const C = ["parent_id", "space_id"]; const D = ["a", "b", "c"];' },
      { path: "site/src/z.ts", text: 'const E = ["a", "b", "c"];' },
    ];
    const found = listsOnTwoSides(files);
    expect([...found.keys()]).toEqual(["last_actor,parent_id,space_id"]);
    expect(describeSites("last_actor,parent_id,space_id", found.get("last_actor,parent_id,space_id")!))
      .toBe('["last_actor", "parent_id", "space_id"] is written in packages/backend/src/services/x.ts:1 and packages/frontend/src/lib/x.ts:1: define it once in ' + SHARED_HOME);
  });

  it("catches a side that retypes a list the shared contract defines", () => {
    const found = listsOnTwoSides([
      { path: "markdown/src/syncProtocol.ts", text: 'export const L = ["class_tag_ids", "label_tag_ids", "recent_actors"] as const;' },
      { path: "frontend/src/lib/data/x.ts", text: 'for (const k of ["class_tag_ids", "label_tag_ids", "recent_actors"]) void k;' },
      { path: "markdown/src/other.ts", text: 'const M = ["a", "b", "c"];' },
      { path: "backend/src/y.ts", text: 'const N = ["a", "b", "c"];' },
    ]);
    expect([...found.keys()]).toEqual(["class_tag_ids,label_tag_ids,recent_actors"]);
  });

  it("the guard still sees product code on both sides and the contract", () => {
    expect(CONTRACT_FILES.every((path) => PRODUCT.some((f) => f.path === path))).toBe(true);
    expect(PRODUCT.some((f) => f.path.startsWith("backend/src/services/"))).toBe(true);
    expect(PRODUCT.some((f) => f.path.startsWith("frontend/src/lib/"))).toBe(true);
    expect(PRODUCT.some((f) => /\.test\./.test(f.path) || f.path.includes("/fixtures/"))).toBe(false);
  });
});
