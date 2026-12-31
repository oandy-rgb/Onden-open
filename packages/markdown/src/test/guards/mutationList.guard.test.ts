// The changed-lines mutation gate runs only the tests its packages' vitest configs list. A test that guards a protected file
// (scripts/mutation-hot-files.json) and is not listed does not run there, so the gate reports the lines it guards as untested.
// Rule: a test that imports a protected file of its own package is in that package's list, unless it needs a database
// (named *.integration / *.lean / *.fuzz) or is named below as too slow. An import through a helper is not followed.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { checkHotList, globToRegExp } from "../../../../../scripts/mutationGateLib.mjs";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const CONFIG = "vitest.mutation.changedLines.config.ts";
const PACKAGES = ["packages/backend", "packages/frontend", "packages/markdown"];
const hotList = JSON.parse(readFileSync(join(ROOT, "scripts/mutation-hot-files.json"), "utf8")) as { entries: { pattern: string }[] };
const hot: RegExp[] = hotList.entries.map((e) => globToRegExp(e.pattern));

/** Tests left out because every mutant that reaches them would pay their run time again. Seconds: the whole file, one core. */
// ratchet:list mutationGateSlowTests
const TOO_SLOW = [
  "packages/backend/src/test/stampedExhaustive.test.ts", // 62 s (nearly all of it before the first test)
  "packages/backend/src/test/mergeCrossFieldSim.test.ts", // 53 s
  "packages/backend/src/test/stampedLifeAlgebra.test.ts", // 16 s
  "packages/backend/src/test/properties/anchorPath.property.test.ts", // 14 s
  "packages/backend/src/test/stampedMergePlanted.test.ts", // 11 s
];

/** The protected files `source` (at `path`) imports at run time: `import` and `export … from` of a relative path. */
function hotImports(path: string, source: string): string[] {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false).statements.flatMap((st) => {
    if (!(ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) || !st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier)) return [];
    const clause = ts.isImportDeclaration(st) ? st.importClause : undefined;
    const named = clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements : undefined;
    if (ts.isImportDeclaration(st) ? clause?.isTypeOnly || named?.every((e) => e.isTypeOnly) : st.isTypeOnly) return [];
    const spec = st.moduleSpecifier.text;
    if (!spec.startsWith(".")) return [];
    const target = `${posix.join(posix.dirname(path), spec).replace(/\.js$/, "")}.ts`; // the frontend imports without an extension
    return hot.some((re) => re.test(target)) ? [target] : [];
  });
}

const testFiles = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === "node_modules" ? [] : testFiles(`${dir}/${e.name}`))
    : /\.test\.tsx?$/.test(e.name) && !/\.(integration|lean|fuzz)\.test\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []);

/** The test paths of the config's `include`, from the repository root. */
const listedIn = (pkg: string) => [...readFileSync(join(ROOT, pkg, CONFIG), "utf8").matchAll(/^\s*"(src\/[^"]+\.test\.tsx?)",/gm)].map((m) => `${pkg}/${m[1]}`);

const guardsHot = (file: string) => hotImports(file, readFileSync(join(ROOT, file), "utf8"));

describe("the mutation gate lists the tests of the protected files", () => {
  it("reads imports as it should", () => {
    const at = "packages/backend/src/test/x.test.ts";
    expect(hotImports(at, `import { a } from "../spine/stampedMerge/unit.js";`)).toEqual(["packages/backend/src/spine/stampedMerge/unit.ts"]);
    expect(hotImports(at, `import type { A } from "../spine/stampedMerge/unit.js";\nimport { type B } from "../spine/stampedMerge/unit.js";`)).toEqual([]);
    expect(hotImports(at, `import { c } from "../db.js";`)).toEqual([]);
  });

  // The gate asks this of the files a branch changed; asked of every file here, a file nobody registered is red before a PR.
  it("every file in the protected folders is in the list or left out with a reason", () => {
    const tracked = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").filter(Boolean);
    expect(checkHotList(hotList, tracked, tracked)).toEqual([]);
  });

  for (const pkg of PACKAGES) {
    it(`${pkg}: every database-free test that imports a protected file is listed`, () => {
      const listed = new Set(listedIn(pkg));
      const ownHot = (f: string) => guardsHot(f).filter((t) => t.startsWith(`${pkg}/`));
      const missing = testFiles(`${pkg}/src`).filter((f) => !listed.has(f) && !TOO_SLOW.includes(f) && ownHot(f).length > 0)
        .map((f) => `${f} imports ${ownHot(f).join(", ")}: add "${f.slice(pkg.length + 1)}" to \`include\` in ${pkg}/${CONFIG}`);
      expect(missing, "the mutation gate would report the lines these tests guard as untested (a test that needs a database is named *.integration.test.ts)").toEqual([]);
    });

    it(`${pkg}: every listed test is a file`, () => {
      expect(listedIn(pkg).length).toBeGreaterThan(0);
      expect(listedIn(pkg).filter((f) => !existsSync(join(ROOT, f))), `${pkg}/${CONFIG} lists files that do not exist; vitest skips them without a word`).toEqual([]);
    });
  }

  it("a test left out as too slow still exists, imports a protected file and is not also listed", () => {
    const listed = PACKAGES.flatMap(listedIn);
    expect(TOO_SLOW.filter((f) => !existsSync(join(ROOT, f)) || guardsHot(f).length === 0 || listed.includes(f))).toEqual([]);
  });
});
