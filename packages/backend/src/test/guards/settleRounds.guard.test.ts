// How far a sync test exchanges before it compares is decided in one place: `settleOver` (helpers/stampedBundleWorld.ts), round after round until a round stores
// nothing. A loop that exchanges a written-in number of rounds is a second stop rule: it stays green only while the number happens to be enough (issue #2074).
// Found here: a `for` with a literal bound whose body does nothing but exchange (by a primitive or a function of the file that reaches one) and assert. A scenario that writes, then exchanges, then writes
// again is no such loop. Not found: the same exchanges written out one statement after another.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..", "..");

const testFiles = (dir: string, inTest = false): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === "vendor" ? [] : testFiles(path, inTest || name === "test");
  return name.endsWith(".ts") && (inTest || name.endsWith(".test.ts")) ? [path] : [];
});

/** The calls that send from one node to another: each reads what one node holds (delivering one bundle already read, twice, is no round). */
const PRIMITIVES = ["exchange", "resendAll", "bundleFor", "readChangeBundle", "settleOver", "settleBoth", "exchangeAll"];
/** A call that declares tests: what its callback does is not done by the loop around it. */
const DECLARES = new Set(["describe", "it", "test"]);

const callName = (call: ts.CallExpression): string => ts.isIdentifier(call.expression) ? call.expression.text
  : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : "";

const calls = (node: ts.Node, names: ReadonlySet<string>): boolean => {
  if (ts.isCallExpression(node) && DECLARES.has(callName(node))) return false;
  return (ts.isCallExpression(node) && names.has(callName(node))) || node.getChildren().some((c) => calls(c, names));
};

/** The primitives, and every function this file declares that reaches one (a local wrapper, whatever it is named). */
function senders(source: ts.SourceFile): ReadonlySet<string> {
  const local: [string, ts.Node][] = [];
  const collect = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) local.push([node.name.text, node.body]);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) local.push([node.name.text, node.initializer.body]);
    ts.forEachChild(node, collect);
  };
  collect(source);
  const names = new Set(PRIMITIVES);
  for (let size = 0; size !== names.size;) {
    size = names.size;
    for (const [name, body] of local) if (calls(body, names)) names.add(name);
  }
  return names;
}

/** `for (let r = 0; r < 3; …)` or `for (const r of [1, 2])`. */
function literalBound(loop: ts.Node): boolean {
  if (ts.isForStatement(loop)) return !!loop.condition && ts.isBinaryExpression(loop.condition) && ts.isNumericLiteral(loop.condition.right)
    && (loop.condition.operatorToken.kind === ts.SyntaxKind.LessThanToken || loop.condition.operatorToken.kind === ts.SyntaxKind.LessThanEqualsToken);
  if (!ts.isForOfStatement(loop)) return false;
  const over = ts.isAsExpression(loop.expression) ? loop.expression.expression : loop.expression;
  return ts.isArrayLiteralExpression(over) && over.elements.length > 0 && over.elements.every(ts.isNumericLiteral);
}

/** `expect(…)`, with whatever matcher hangs on it. */
const asserts = (node: ts.Expression): boolean => ts.isAwaitExpression(node) || ts.isPropertyAccessExpression(node) || ts.isCallExpression(node)
  ? (ts.isCallExpression(node) && callName(node) === "expect") || asserts(node.expression) : false;

/** Nothing but exchanging: inner loops, sends, assertions, and the count of what was stored with its early way out. */
function onlyExchanges(node: ts.Statement, names: ReadonlySet<string>): boolean {
  const all = (s: ts.Statement) => onlyExchanges(s, names);
  if (ts.isBlock(node)) return node.statements.every(all);
  if (ts.isForStatement(node) || ts.isForOfStatement(node)) return all(node.statement);
  if (ts.isIfStatement(node)) return all(node.thenStatement) && !node.elseStatement;
  if (ts.isReturnStatement(node) || ts.isBreakStatement(node) || ts.isContinueStatement(node)) return true;
  if (ts.isVariableStatement(node)) return node.declarationList.declarations.every((d) => !d.initializer || ts.isNumericLiteral(d.initializer) || calls(d.initializer, names));
  return ts.isExpressionStatement(node) && (calls(node.expression, names) || asserts(node.expression));
}

export function fixedRoundLoops(file: string, text: string): string[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const names = senders(source);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isForStatement(node) || ts.isForOfStatement(node)) && literalBound(node) && calls(node.statement, names) && onlyExchanges(node.statement, names)) {
      found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("a sync test exchanges until a round stores nothing, never a written-in number of rounds", () => {
  it("no test loop exchanges a fixed number of rounds: use settleOver (test/helpers/stampedBundleWorld.ts)", () => {
    expect(testFiles(SRC).flatMap((path) => fixedRoundLoops(relative(SRC, path).split("\\").join("/"), readFileSync(path, "utf8")))).toEqual([]);
  });

  it("finds the ways the loop was written", () => {
    for (const loop of [
      "for (let r = 0; r < 3; r++) { await exchange(a, b); await exchange(b, a); }",
      "for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);",
      "for (let r = 0; r < 2; r++) for (const x of peers) expect((await exchange(x, a)).rejected).toEqual([]);",
      "for (let round = 0; round < 6; round++) { let stored = 0; for (const [f, t] of pairs) stored += (await take(t, await bundleFor(f, t))).stored; if (stored === 0) return; }",
      "for (const round of [1, 2]) await settleBoth(a, b);",
      "for (let r = 0; r < 2; r++) { const ab = await exchange(a, b); expect(ab.rejected).toEqual([]); }",
    ]) expect(fixedRoundLoops("x.ts", loop), loop).toEqual(["x.ts:1"]);
  });

  it("sees through a wrapper the file declares, whatever its name", () => {
    for (const wrapper of [
      "const pass = async (f, t) => { const bundle = await bundleFor(f, t); delete bundle.seenParents; await take(t, bundle); };",
      "async function pass(f, t) { return exchange(f, t); }",
      "const once = (f, t) => exchange(f, t); const pass = (f, t) => once(f, t);",
    ]) expect(fixedRoundLoops("x.ts", `${wrapper}\nfor (let r = 0; r < 2; r++) await pass(a, b);`), wrapper).toEqual(["x.ts:2"]);
  });

  it("leaves a scenario that writes between exchanges, and a loop over the peers", () => {
    for (const loop of [
      "for (let round = 0; round < 2; round++) { await writeFor(a, rng, 30); await exchange(a, b); }",
      "for (const p of peers) await exchange(a, p);",
      "for (let i = 0; i < 3; i++) await note(a, i);",
      "const bundle = await bundleFor(a, b); for (let i = 0; i < 2; i++) await take(b, bundle);",
      "for (const n of [50, 200]) it(`n ${n}`, async () => { await exchange(a, b); });",
    ]) expect(fixedRoundLoops("x.ts", loop), loop).toEqual([]);
  });
});
