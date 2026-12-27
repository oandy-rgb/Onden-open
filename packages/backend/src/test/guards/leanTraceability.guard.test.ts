// formal/lean/TRACEABILITY.md stays a complete map between the Lean theorems and the tests of the merge core:
//   - every theorem formal/lean/proofs.txt lists (proved or sorry) has exactly one row in the first table, and the table names no other;
//   - each row names a test (`file › fragment`) or says why none ("未涵蓋："); a test's file exists under src/test and the fragment is in its code
//     (a line that is not a comment);
//   - every randomized or exhaustive test file of the merge core (`isMergePropertyTest` below) has a row in the second table, which maps it to theorems
//     (each in proofs.txt) or says what the model lacks ("模型沒有："), and names no file that is not one;
//   - the counts line of the document is what the tables say.
// The negative controls at the end feed broken copies of the document and of the test tree to the same check.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const TEST_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEAN_DIR = join(TEST_DIR, "../../../../formal/lean");
const DOC = "formal/lean/TRACEABILITY.md";
const THEOREMS_HEADING = "## 定理 → 實作端的測試";
const TESTS_HEADING = "## 合併核心的性質測試 → 定理";
const NOT_COVERED = "未涵蓋：";
const NOT_MODELLED = "模型沒有：";

/** The theorem names proofs.txt lists (`proved <name>` and `sorry <name>`). */
function theoremsOf(proofs: string): string[] {
  return proofs.split("\n").map((l) => /^(?:proved|sorry)\s+(\S+)/.exec(l.trim())?.[1]).filter((n): n is string => !!n);
}

/** The rows (cells, trimmed) of the first table after `heading`. */
function tableAfter(md: string, heading: string): string[][] {
  const lines = md.split("\n");
  const at = lines.findIndex((l) => l.trim() === heading);
  if (at < 0) return [];
  const rows: string[][] = [];
  let i = at + 1;
  while (i < lines.length && !lines[i]!.trim().startsWith("|")) i++;
  for (; i < lines.length && lines[i]!.trim().startsWith("|"); i++) {
    const cells = lines[i]!.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    if (cells.every((c) => /^-+$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1);
}

const spans = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
/** `file › fragment` or `file`: a test reference (a span that names a test file). */
const testRefs = (cell: string): { file: string; fragment?: string }[] =>
  spans(cell).filter((s) => /\.test\.ts(\s›|$)/.test(s)).map((s) => {
    const [file, fragment] = s.split(" › ") as [string, string | undefined];
    return fragment === undefined ? { file } : { file, fragment };
  });
const theoremRefs = (cell: string): string[] => spans(cell).filter((s) => s.startsWith("Onden."));

/**
 * A randomized or exhaustive test file of the merge core: under src/test (not a guard); in the merge core's area (its name has `stamp`, it is in
 * permanentDeleteRef/, or it imports the core or one of its simulators); and it draws its cases (fast-check, a seeded generator, an exhaustive walker,
 * a simulator's generator).
 */
function isMergePropertyTest(path: string, text: string): boolean {
  if (!path.endsWith(".test.ts") || path.startsWith("guards/")) return false;
  const area = /stamp/i.test(path.split("/").pop()!) || path.startsWith("permanentDeleteRef/")
    || /from "[^"]*(spine\/stampedMerge\/|helpers\/stampedSim\/|helpers\/permanentDeleteRef\/|helpers\/syncSim\/|helpers\/leanDifferential|helpers\/stampedDbVsModel)/.test(text);
  const drawn = /from "(fast-check|[^"]*(distSim\/rng|stampedSim\/(scenarios|exhaustive|runner|tree)|permanentDeleteRef\/(explore|properties)|syncSim\/ops|leanDifferential|stampedDbVsModel)[^"]*)"/.test(text);
  return area && drawn;
}

/** A fragment is in the file's code: on a line that is not a comment. */
const inCode = (text: string, fragment: string): boolean =>
  text.split("\n").some((l) => l.includes(fragment) && !/^\s*(\/\/|\/?\*)/.test(l));

type Input = { md: string; proofs: string; tests: ReadonlyMap<string, string> };

/** Every way the document is out of step with proofs.txt and the test tree (empty when it is not). */
function traceabilityProblems({ md, proofs, tests }: Input): string[] {
  const problems: string[] = [];
  const theorems = theoremsOf(proofs);
  const known = new Set(theorems);
  const checkRef = (where: string, r: { file: string; fragment?: string }) => {
    const text = tests.get(r.file);
    if (text === undefined) problems.push(`${where}：測試檔 ${r.file} 不存在`);
    else if (r.fragment !== undefined && !inCode(text, r.fragment)) problems.push(`${where}：${r.file} 的程式碼裡找不到「${r.fragment}」`);
  };

  const first = tableAfter(md, THEOREMS_HEADING);
  if (!first.length) problems.push(`找不到「${THEOREMS_HEADING}」的表`);
  const rowsOf = new Map<string, number>();
  let covered = 0, notCovered = 0;
  for (const [name = "", cell = ""] of first) {
    const theorem = theoremRefs(name)[0] ?? name;
    rowsOf.set(theorem, (rowsOf.get(theorem) ?? 0) + 1);
    if (!known.has(theorem)) problems.push(`第一張表的 ${theorem} 不在 proofs.txt`);
    const refs = testRefs(cell);
    for (const r of refs) checkRef(theorem, r);
    // a reason may name a test of something else (the reference model's): the row is still not covered
    if (cell.startsWith(NOT_COVERED)) { if (cell.length > NOT_COVERED.length + 1) notCovered++; else problems.push(`${theorem}：「${NOT_COVERED}」後面沒寫原因`); }
    else if (refs.length) covered++;
    else problems.push(`${theorem}：沒有測試，也沒寫「${NOT_COVERED}原因」`);
  }
  for (const t of theorems) {
    const n = rowsOf.get(t) ?? 0;
    if (n !== 1) problems.push(n ? `${t} 在第一張表有 ${n} 列` : `${t}（proofs.txt）在第一張表沒有一列`);
  }

  const second = tableAfter(md, TESTS_HEADING);
  if (!second.length) problems.push(`找不到「${TESTS_HEADING}」的表`);
  const listed = new Set<string>();
  let mapped = 0, notModelled = 0;
  for (const [test = "", , cell = ""] of second) {
    const ref = testRefs(test)[0];
    if (!ref) { problems.push(`第二張表的「${test}」不是測試檔`); continue; }
    checkRef("第二張表", ref);
    listed.add(ref.file);
    const ts = theoremRefs(cell);
    for (const t of ts) if (!known.has(t)) problems.push(`${ref.file}：${t} 不在 proofs.txt`);
    if (ts.length) mapped++;
    else if (cell.includes(NOT_MODELLED)) notModelled++;
    else problems.push(`${ref.file}：沒有對應的定理，也沒寫「${NOT_MODELLED}模型缺什麼」`);
  }
  for (const [path, text] of tests) {
    if (isMergePropertyTest(path, text) && !listed.has(path)) problems.push(`${path} 是合併核心的隨機或窮舉測試，第二張表沒有它`);
  }
  for (const path of listed) {
    const text = tests.get(path);
    if (text !== undefined && !isMergePropertyTest(path, text)) problems.push(`第二張表的 ${path} 不是合併核心的隨機或窮舉測試（守門的規則找不到它）`);
  }

  const counts = `定理 ${theorems.length} 條：實作端有測試 ${covered} 條、未涵蓋 ${notCovered} 條。性質測試 ${second.length} 個：對應到定理 ${mapped} 個、模型沒有 ${notModelled} 個。`;
  if (!md.includes(counts)) problems.push(`統計那一行要寫成「${counts}」`);
  return problems;
}

function testTree(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".ts")) out.set(relative(TEST_DIR, path).split("\\").join("/"), readFileSync(path, "utf8"));
    }
  };
  walk(TEST_DIR);
  return out;
}

const real = (): Input => ({ md: readFileSync(join(LEAN_DIR, "TRACEABILITY.md"), "utf8"), proofs: readFileSync(join(LEAN_DIR, "proofs.txt"), "utf8"), tests: testTree() });

describe(`${DOC}: every theorem has a row, every merge-core property test has a row, every name exists`, () => {
  it("the document is in step with proofs.txt and the tests", () => {
    expect(traceabilityProblems(real())).toEqual([]);
  });

  it("finds the merge core's property tests it must (the rule is not empty, and reaches the ones the document was written for)", () => {
    const found = [...testTree()].filter(([p, t]) => isMergePropertyTest(p, t)).map(([p]) => p);
    expect(found.length).toBeGreaterThan(30);
    for (const f of ["stampedLifeAlgebra.test.ts", "stampedSawExactness.test.ts", "stampedPartialTheorems.test.ts", "leanModel.lean.test.ts", "permanentDeleteRef/exhaustive.test.ts", "stampedMergeSim.test.ts"]) expect(found).toContain(f);
  });

  describe("negative controls: a broken document or test tree is red, with the reason", () => {
    const base = real();
    const firstTheorem = theoremsOf(base.proofs)[0]!;
    const rowOf = (t: string) => base.md.split("\n").find((l) => l.startsWith(`| \`${t}\``))!;

    it("a theorem of proofs.txt without a row", () => {
      const md = base.md.replace(`${rowOf(firstTheorem)}\n`, "");
      expect(traceabilityProblems({ ...base, md })).toContain(`${firstTheorem}（proofs.txt）在第一張表沒有一列`);
    });
    it("a row for a theorem proofs.txt does not list", () => {
      const md = base.md.replace(rowOf(firstTheorem), rowOf(firstTheorem).replace(firstTheorem, "Onden.no_such_theorem"));
      expect(traceabilityProblems({ ...base, md })).toContain("第一張表的 Onden.no_such_theorem 不在 proofs.txt");
    });
    it("a test file that does not exist, and a fragment its code does not have", () => {
      const row = rowOf("Onden.merge_idem");
      const md = base.md.replace(row, row.replace("stampedLifeAlgebra.test.ts › idempotent", "stampedGone.test.ts › idempotent")
        .replace("stampedMergeAlgebra.test.ts › any order of two states, a state with itself", "stampedMergeAlgebra.test.ts › a name nobody wrote"));
      const p = traceabilityProblems({ ...base, md });
      expect(p).toContain("Onden.merge_idem：測試檔 stampedGone.test.ts 不存在");
      expect(p).toContain("Onden.merge_idem：stampedMergeAlgebra.test.ts 的程式碼裡找不到「a name nobody wrote」");
    });
    it("a fragment that is only in a comment does not count", () => {
      const tests = new Map(base.tests);
      tests.set("stampedLifeAlgebra.test.ts", "// it(\"idempotent\")\n");
      expect(traceabilityProblems({ ...base, tests })).toContain("Onden.merge_idem：stampedLifeAlgebra.test.ts 的程式碼裡找不到「idempotent」");
    });
    it("a row with neither a test nor a reason", () => {
      const row = rowOf("Onden.reachable_preachable");
      const md = base.md.replace(row, "| `Onden.reachable_preachable` | 之後再說 | |");
      expect(traceabilityProblems({ ...base, md })).toContain("Onden.reachable_preachable：沒有測試，也沒寫「未涵蓋：原因」");
    });
    it("a new property test of the merge core that the second table does not list", () => {
      const tests = new Map(base.tests);
      tests.set("stampedNewProperty.test.ts", 'import fc from "fast-check";\nimport { mergeStore } from "../spine/stampedMerge/store.js";\n');
      expect(traceabilityProblems({ ...base, tests })).toContain("stampedNewProperty.test.ts 是合併核心的隨機或窮舉測試，第二張表沒有它");
    });
    it("a listed test that the rule does not find, and a test row with neither theorems nor what the model lacks", () => {
      const row = base.md.split("\n").find((l) => l.startsWith("| `stampedRows.test.ts`"))!;
      const md = base.md.replace(row, "| `stampedRows.test.ts` | 列合併 | 之後再對 |").replace("| `stampedMergeSim.test.ts` |", "| `bodyMerge.test.ts` |");
      const p = traceabilityProblems({ ...base, md });
      expect(p).toContain("stampedRows.test.ts：沒有對應的定理，也沒寫「模型沒有：模型缺什麼」");
      expect(p).toContain("第二張表的 bodyMerge.test.ts 不是合併核心的隨機或窮舉測試（守門的規則找不到它）");
      expect(p).toContain("stampedMergeSim.test.ts 是合併核心的隨機或窮舉測試，第二張表沒有它");
    });
    it("a counts line the tables no longer say", () => {
      const md = base.md.replace(/定理 \d+ 條：/, "定理 1 條：");
      expect(traceabilityProblems({ ...base, md }).some((p) => p.startsWith("統計那一行要寫成"))).toBe(true);
    });
  });
});

// 段落合併的對拍比的是 services/noteMerge：只改那裡的改動也要跑 Lean 那個工作，不能只等每週那一輪。
describe("scripts/ci/leanTouched.sh: a change to the paragraph merge runs the Lean job", () => {
  it("every file of services/noteMerge is one of its paths", () => {
    const script = readFileSync(join(TEST_DIR, "../../../../scripts/ci/leanTouched.sh"), "utf8");
    const paths = new RegExp(/^PATHS='([^']+)'$/m.exec(script)![1]!);
    const files = readdirSync(join(TEST_DIR, "../services/noteMerge")).map((f) => `packages/backend/src/services/noteMerge/${f}`);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((f) => !paths.test(f))).toEqual([]);
  });
});
