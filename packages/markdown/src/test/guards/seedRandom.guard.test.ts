// Guard: 隨機測試的種子每次都是新的，而且只有一個來源（業主 2026-11-18：「種子都隨機」）。
// 種子一律來自 scripts/lib/testSeed.mjs（各套件的 helpers/propsConfig.ts 轉出 PROPS_SEED、seedFrom）。
// 掃所有套件的測試檔與 e2e 腳本（語法樹，不比對文字），以下寫法算寫死或另起爐灶：
//   - 名字是 *seed* 的變數、迴圈計數器或指定：初值是數字、`?? 數字`、`? … : 數字`，或自己用 Math.random／Date.now 取
//   - 物件裡的 `seed: 數字`（fc.assert、fc.sample、模擬器的選項都算）
//   - random／seeded／rng／makeRng／mulberry32 這類產生器拿數字當種子
//   - 讀 process.env 的 *SEED* 變數又帶一個數字當預設（`positive(process.env.PROPS_SEED, 20261023)`）
// 固定的測試資料（種子只用來做出一份不變的輸入、或重放一個回歸案例）寫成 `fixedCase(種子, "一句理由")`：
// 包在 fixedCase 裡的數字不算寫死，但理由不能空。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { PACKAGES, TEST_FILES as FILES } from "./testSources";

const SEED_NAME = /seed$/i;
/** Functions that build a random stream from the number they get. */
const GENERATOR_FACTORY = /^(seeded|random|makeRng|rng|mulberry32)$/;
/** Where a test file may get a seed that is not the run's: the shared module itself. */
const SEED_HOME = /(^|\/)scripts\/lib\/testSeed\.mjs$/;

const isNumber = (node: ts.Node): boolean =>
  ts.isNumericLiteral(node) ||
  (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) ||
  (ts.isParenthesizedExpression(node) && isNumber(node.expression));

/** Does `node` fall back to a literal number (`x`, `x ?? 1`, `c ? env : 1`, `Number(env ?? 1)`)? */
function literalSeed(node: ts.Node): boolean {
  if (isNumber(node)) return true;
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.kind;
    if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) return literalSeed(node.right);
    return false;
  }
  if (ts.isConditionalExpression(node)) return literalSeed(node.whenTrue) || literalSeed(node.whenFalse);
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Number") return node.arguments.some(literalSeed);
  if (ts.isParenthesizedExpression(node)) return literalSeed(node.expression);
  return false;
}

/** Does `node` make its own random seed (Math.random, Date.now) instead of taking the run's? */
function ownRandom(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && ((n.expression.text === "Math" && n.name.text === "random") || (n.expression.text === "Date" && n.name.text === "now"))) found = true;
    if (!found) ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

const calleeName = (call: ts.CallExpression): string =>
  ts.isIdentifier(call.expression) ? call.expression.text : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : "";

const readsSeedVariable = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) && node.expression.getText() === "process.env" && /SEED/.test(node.name.text);

/** Line numbers where a test fixes a seed in source, makes its own, or calls fixedCase without a reason. */
export function fixedSeedLines(path: string, text: string): number[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, /\.(mjs|js)$/.test(path) ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  const lines = new Set<number>();
  const hit = (node: ts.Node) => lines.add(file.getLineAndCharacterOfPosition(node.getStart()).line + 1);
  const badSeedValue = (value: ts.Node) => literalSeed(value) || ownRandom(value);
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && SEED_NAME.test(node.name.text) && node.initializer && badSeedValue(node.initializer)) hit(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) && SEED_NAME.test(node.left.text) && literalSeed(node.right)) hit(node);
    if (ts.isPropertyAssignment(node) && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.name.text === "seed" && badSeedValue(node.initializer)) hit(node);
    if (ts.isCallExpression(node)) {
      const name = calleeName(node);
      if (GENERATOR_FACTORY.test(name) && node.arguments[0] && isNumber(node.arguments[0])) hit(node);
      if (node.arguments.some(readsSeedVariable) && node.arguments.some(isNumber)) hit(node);
      if (name === "fixedCase") {
        const reason = node.arguments[1];
        if (!reason || (ts.isStringLiteralLike(reason) && reason.text.trim() === "")) hit(node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...lines].sort((a, b) => a - b);
}

// ratchet:list FIXED_SEED_STILL_OPEN
/** Files that still fix a seed in a randomized test: path → why. Empty; an entry needs its reason and only ever goes away. */
const FIXED_SEED_STILL_OPEN: Record<string, string> = {};

const read = (p: string) => readFileSync(join(PACKAGES, p), "utf8");

describe("randomized tests take the run's fresh seed", () => {
  it("no test or e2e script fixes a seed in source or makes its own", () => {
    const found = FILES.filter((p) => !(p in FIXED_SEED_STILL_OPEN) && !SEED_HOME.test(p)).flatMap((p) => fixedSeedLines(p, read(p)).map((line) => `${p}:${line}`));
    expect(found, "寫死或自己取種子：改用 helpers/propsConfig 的 PROPS_SEED／seedFrom(\"<重放變數>\")（scripts/lib/testSeed.mjs）；固定的測試資料寫 fixedCase(種子, \"理由\")").toEqual([]);
  });

  it("every exception still fixes a seed and says why", () => {
    const stale = Object.entries(FIXED_SEED_STILL_OPEN).filter(([p, why]) => !why.trim() || !FILES.includes(p) || fixedSeedLines(p, read(p)).length === 0).map(([p]) => p);
    expect(stale, "已經不寫死種子了（或沒寫理由）：從 FIXED_SEED_STILL_OPEN 刪掉").toEqual([]);
  });

  it("the three propsConfig files take the seed from the shared module", () => {
    for (const p of ["markdown/src/test/helpers/propsConfig.ts", "backend/src/test/helpers/propsConfig.ts", "frontend/src/test/helpers/propsConfig.ts"]) {
      expect(read(p), p).toMatch(/from "\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/scripts\/lib\/testSeed\.mjs"/);
      expect(read(p), p).not.toMatch(/process\.env\.PROPS_SEED/);
    }
  });
});

describe("the detector", () => {
  const lines = (src: string) => fixedSeedLines("x.test.ts", src);
  it("catches every way of fixing a seed", () => {
    expect(lines("const SEED = Number(process.env.SEED ?? 20261115);")).toEqual([1]);
    expect(lines("const seed = process.env.PROPS_SEED ? Number(process.env.PROPS_SEED) : 20261114;")).toEqual([1]);
    expect(lines("export const PROPS_SEED = positive(process.env.PROPS_SEED, 20261023);")).toEqual([1]);
    expect(lines("let seed = 7;")).toEqual([1]);
    expect(lines("for (let seed = 1; seed <= 5; seed++) {}")).toEqual([1]);
    expect(lines("const next = random(20261014);")).toEqual([1]);
    expect(lines("const rnd = seeded(20261116);")).toEqual([1]);
    expect(lines("fc.assert(p, { seed: 20261023, numRuns: 5 });")).toEqual([1]);
    expect(lines("fc.sample(arb, { seed: 1, numRuns: 5 });")).toEqual([1]);
    expect(lines("const sim = pdfInkSim({ seed: 21 });")).toEqual([1]);
    expect(lines("seed = 3;")).toEqual([1]);
  });
  it("catches a seed a test makes for itself instead of taking the run's", () => {
    expect(lines("const SEED = process.env.S ? Number(process.env.S) : Math.floor(Math.random() * 2 ** 31);")).toEqual([1]);
    expect(lines("const BASE_SEED = Number(process.env.X ?? Date.now() % 1_000_000);")).toEqual([1]);
  });
  it("leaves the run's seed and marked fixed cases alone", () => {
    expect(lines("const seed = Number(process.env.S ?? PROPS_SEED);\nconst a = 1;")).toEqual([]);
    expect(lines('const SEED = seedFrom("SYNC_SIM_SEED");')).toEqual([]);
    expect(lines("const next = random(PROPS_SEED);")).toEqual([]);
    expect(lines("for (let seed = PROPS_SEED; seed < PROPS_SEED + 5; seed++) {}")).toEqual([]);
    expect(lines('const sim = pdfInkSim({ seed: fixedCase(21, "the envelope the budget was measured on") });')).toEqual([]);
    expect(lines('const rng = makeRng(fixedCase(3, HAND));')).toEqual([]);
  });
  it("wants a reason for a fixed case", () => {
    expect(lines("const rng = makeRng(fixedCase(3));")).toEqual([1]);
    expect(lines('const rng = makeRng(fixedCase(3, ""));')).toEqual([1]);
  });
  it("reads .mjs scripts", () => {
    expect(fixedSeedLines("e.mjs", "const SEED = Number(process.env.SEED ?? 5);")).toEqual([1]);
  });
});
