// Shared by the cross-package guards: every non-test source of markdown, site,
// backend and frontend, comments dropped, and the one rule shape they use —
// "only the owner may do X; anything else fails; an exception says why, and an
// exception that no longer matches fails too, so the list only shrinks". Also the
// one walk over a package's source (sourceFiles) and the per-file baseline
// comparison of the counting guards (overBaseline, belowBaseline).
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const PACKAGES = fileURLToPath(new URL("../../../../", import.meta.url));

export type SourceFile = { path: string; text: string };

/** Which files a walk keeps: these extensions, and folders with these names skipped on top of the usual ones. */
export type SourceWalk = { extensions?: string[]; skipDirs?: string[] };

const SKIPPED_DIRS = ["node_modules", "dist", "test", "fixtures", "__snapshots__", "migrations"];

/**
 * The absolute paths of the non-test source files under `dir`: `.ts`/`.tsx` unless `walk.extensions` says otherwise,
 * no `*.test.*`, `*.spec.*` or `*.testing.*` file, and nothing under a folder named node_modules, dist, test, fixtures,
 * __snapshots__, migrations or one of `walk.skipDirs`. A missing `dir` is an error (readdirSync throws).
 *   sourceFiles(join(PACKAGES, "desktop", "src"), { extensions: ["mjs", "cjs"] }) → [".../desktop/src/main.mjs", ...]
 */
export function sourceFiles(dir: string, walk: SourceWalk = {}): string[] {
  const extensions = walk.extensions ?? ["ts", "tsx"];
  const skipped = [...SKIPPED_DIRS, ...(walk.skipDirs ?? [])];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return skipped.includes(entry.name) ? [] : sourceFiles(path, walk);
    const ext = entry.name.slice(entry.name.lastIndexOf(".") + 1);
    return entry.name.includes(".") && extensions.includes(ext) && !/\.(test|spec|testing)\./.test(entry.name) ? [path] : [];
  });
}

/**
 * Baseline entries that are not a count (a whole number, 0 or more), as "path: baseline "5" is not a count". A baseline
 * is read from JSON at run time, so its type says nothing: `5 > "5"` is false and `true` compares as 1, which would let a
 * file through. Both comparisons below fail on these first.
 *   notCounts({ "a.ts": 2, "b.ts": "5", "c.ts": true }) → ['b.ts: baseline "5" is not a count', "c.ts: baseline true is not a count"]
 */
export const notCounts = (baseline: Record<string, unknown>): string[] =>
  Object.entries(baseline).filter(([, n]) => !Number.isInteger(n) || (n as number) < 0).map(([file, n]) => `${file}: baseline ${JSON.stringify(n)} is not a count`);

/**
 * The lines of a per-file count that went over its baseline (a file not in the baseline allows none), as
 * "path: found (baseline n)", after the baseline entries that are not a count (notCounts). For guards whose baseline
 * only ratchets down.
 *   overBaseline({ "a.ts": 3, "b.ts": 1 }, { "a.ts": 2, "b.ts": 1 }) → ["a.ts: 3 (baseline 2)"]
 */
export const overBaseline = (found: Record<string, number>, baseline: Record<string, number>): string[] => [
  ...notCounts(baseline),
  ...Object.entries(found).filter(([file, n]) => n > (baseline[file] ?? 0)).map(([file, n]) => `${file}: ${n} (baseline ${baseline[file] ?? 0})`),
];

/**
 * The other direction: baseline entries the files are now under (a file no longer found counts 0), same format, after
 * notCounts. A guard that fails on these makes the baseline follow every removal, so a removed hit cannot be traded for
 * a new one later.
 *   belowBaseline({ "a.ts": 1 }, { "a.ts": 2, "b.ts": 1 }) → ["a.ts: 1 (baseline 2)", "b.ts: 0 (baseline 1)"]
 */
export const belowBaseline = (found: Record<string, number>, baseline: Record<string, number>): string[] => [
  ...notCounts(baseline),
  ...Object.entries(baseline).filter(([file, n]) => (found[file] ?? 0) < n).map(([file, n]) => `${file}: ${found[file] ?? 0} (baseline ${n})`),
];

/** `text` without whole-line comments (prose that names a thing is not a use of it). */
export const code = (text: string) => text.split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join("\n");

export const FILES: SourceFile[] = ["markdown", "site", "backend", "frontend"]
  .flatMap((pkg) => sourceFiles(join(PACKAGES, pkg, "src")))
  .map((file) => ({ path: relative(PACKAGES, file).split(sep).join("/"), text: code(readFileSync(file, "utf8")) }));

export type OwnerRule = {
  /** What only the owner may do, in a few words (shown when the rule fails). */
  what: string;
  /** A line (or run of lines) of code that does it. With `detect`, only a cheap prefilter: `detect` has the final say. */
  pattern: RegExp;
  /** Judge the parsed file instead of its text (new guards: docs/agents/testing.md, "Guards read the syntax tree"). */
  detect?: (file: SourceFile) => boolean;
  /** Files that may. */
  owners: string[];
  /** Other files that match for a reason that is not "doing X again": path → why. */
  exceptions?: Record<string, string>;
};

/** Does `file` do what the rule forbids? */
export const matches = (rule: OwnerRule, file: SourceFile): boolean =>
  rule.pattern.test(file.text) && (rule.detect ? rule.detect(file) : true);

/** Paths in `files` that match the rule's pattern and are neither owner nor exception. */
export function violations(files: SourceFile[], rule: OwnerRule): string[] {
  const allowed = [...rule.owners, ...Object.keys(rule.exceptions ?? {})];
  return files.filter((f) => matches(rule, f) && !allowed.includes(f.path)).map((f) => f.path);
}

/** Owners and exceptions that do not match the pattern any more: delete them from the rule. */
export function staleAllowances(files: SourceFile[], rule: OwnerRule): string[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  return [...rule.owners, ...Object.keys(rule.exceptions ?? {})].filter((path) => {
    const file = byPath.get(path);
    return !file || !matches(rule, file);
  });
}

const NAME_OR_TITLE = /name|title/i;

/**
 * Does a JSX attribute talk about a name or title: its own name (not className), a string in it, or a value it reads
 * (`value={tagName}`)? Event handlers and the function being called are not looked at: `classNames(...)` and an
 * `onKeyDown` that happens to read `.name` say nothing about what the field holds.
 */
function mentionsNameOrTitle(attribute: ts.JsxAttributeLike, file: ts.SourceFile): boolean {
  if (ts.isJsxSpreadAttribute(attribute)) return false;
  const key = attribute.name.getText(file);
  if (key !== "className" && NAME_OR_TITLE.test(key)) return true;
  const found = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isStringLiteralLike(node) || ts.isIdentifier(node)) return NAME_OR_TITLE.test(node.text);
    if (ts.isCallExpression(node)) return node.arguments.some(found);
    if (ts.isPropertyAccessExpression(node)) return found(node.expression) || found(node.name);
    return ts.forEachChild(node, found) ?? false;
  };
  return !!attribute.initializer && found(attribute.initializer);
}

/**
 * Where a file types a length limit on a name or title: a zod property (or variable) whose key mentions name/title
 * and whose schema calls `.max(<number literal>)`, or a JSX element with `maxLength={<number literal>}` next to an
 * attribute that mentions name/title. A limit that comes from a constant (`.max(TAG_NAME_MAX)`) is the fix, not the
 * problem, and an unrelated `.max(500)` on the same line or object is not a name's limit.
 */
export function nameLengthLimitSites(path: string, text: string): number[] {
  const file = parseSource(path, text);
  const lines: number[] = [];
  const at = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
  const keyText = (name: ts.Node): string => (ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : "");
  const isNumber = (e: ts.Expression | undefined): boolean => !!e && ts.isNumericLiteral(e);
  const isMathObject = (e: ts.Expression): boolean => ts.isIdentifier(e) && e.text === "Math";
  /** `.max(<number>)` (one argument, not `Math.max`) anywhere in this schema, not crossing into a nested object (its own keys are judged on their own) or a function. */
  const hasNumberMax = (node: ts.Node): boolean => {
    if (ts.isObjectLiteralExpression(node) || ts.isFunctionLike(node)) return false;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "max" && !isMathObject(node.expression.expression) && node.arguments.length === 1 && isNumber(node.arguments[0])) return true;
    return ts.forEachChild(node, hasNumberMax) ?? false;
  };
  const visit = (node: ts.Node) => {
    if ((ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) && node.initializer && NAME_OR_TITLE.test(keyText(node.name)) && hasNumberMax(node.initializer)) lines.push(at(node));
    if (ts.isJsxAttribute(node) && node.name.getText(file) === "maxLength" && node.initializer && ts.isJsxExpression(node.initializer) && isNumber(node.initializer.expression)) {
      const others = node.parent.properties.filter((a) => a !== node);
      if (others.some((a) => mentionsNameOrTitle(a, file))) lines.push(at(node));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return lines;
}

function parseSource(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

/** Every declaration of `name` (function, variable, class, method, property): however it is spelled or exported. A shorthand `{ name }` and a destructured `const { name } = …` are uses, not definitions. */
export function declaresName(path: string, text: string, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    const named = node as ts.Node & { name?: ts.Node };
    if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node) || ts.isClassDeclaration(node) || ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node))
      && named.name && (ts.isIdentifier(named.name) || ts.isStringLiteralLike(named.name)) && named.name.text === name) found = true;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(parseSource(path, text));
  return found;
}

/**
 * Does the file build a regular expression (literal, `new RegExp("...")` or `RegExp("...")` with a string) that
 * accepts `#a1b2c3` but not `#a1b2cz`, `#ggg` or `a1b2c3`? That is a `#rrggbb` check however it is spelled
 * (`[0-9a-f]`, `[\da-fA-F]`, `[a-f0-9]`, split strings), which a text pattern can only guess at.
 */
export function buildsHexColourRegExp(path: string, text: string): boolean {
  const isHexColour = (re: RegExp): boolean => {
    try {
      // Any of the stored forms (either case, 6 or 8 digits); anchored or not. Never a non-colour or a missing `#`.
      return ["#a1b2c3", "#A1B2C3", "#a1b2c3d4", "#A1B2C3D4"].some((colour) => re.test(colour)) && !re.test("#ggg") && !re.test("a1b2c3");
    } catch { return false; }
  };
  const asRegExp = (source: string, flags: string): RegExp | null => { try { return new RegExp(source, flags); } catch { return null; } };
  const stringValue = (e: ts.Expression | undefined): string | null => {
    if (!e) return null;
    if (ts.isStringLiteralLike(e)) return e.text;
    if (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const l = stringValue(e.left), r = stringValue(e.right);
      return l !== null && r !== null ? l + r : null;
    }
    return null;
  };
  let found = false;
  const visit = (node: ts.Node) => {
    if (ts.isRegularExpressionLiteral(node)) {
      const m = /^\/(.*)\/([a-z]*)$/s.exec(node.text);
      const re = m && asRegExp(m[1], m[2].replace(/[gy]/g, ""));
      if (re && isHexColour(re)) found = true;
    } else if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text === "RegExp") {
      const source = stringValue(node.arguments?.[0]);
      const flags = stringValue(node.arguments?.[1]) ?? "";
      const re = source !== null && asRegExp(source, flags.replace(/[gy]/g, ""));
      if (re && isHexColour(re)) found = true;
    }
    if (!found) ts.forEachChild(node, visit);
  };
  visit(parseSource(path, text));
  return found;
}

export type TestTitle = { title: string; skipped: boolean; fails: boolean };

/** What may follow `it.` / `test.` and still declare a test (`test.describe` and `test.step` do not). A table test
 *  (`it.each(rows)("title %s", …)`) is named by the title as written. */
const TEST_MODIFIERS = new Set(["only", "skip", "todo", "fixme", "concurrent", "sequential", "fails", "skipIf", "runIf", "slow", "each", "for"]);

/**
 * The titles of the tests a file declares: the first argument of `it(…)` / `test(…)` (and `it.only`, `it.skip`,
 * `test.concurrent`, `it.skipIf(c)(…)`, `it.each(rows)(…)`, …) when it is a plain string.
 * `skipped`: the test, or a `describe` around it, is written `.skip`, `.todo` or `.fixme`, or `skipIf(true)` / `runIf(false)`
 * with the literal written in: such a test never runs. A condition that is not a literal (`skipIf(!db)`) is not counted
 * as a skip (the integration tests skip that way when no database is set, and CI sets one).
 * `fails`: written `it.fails` / `test.fails`, so it passes only while its assertion fails: it records a hole, it guards nothing.
 * Inside the test's own body, these are read too (whatever their condition, so a test that may skip itself never counts):
 * `test.skip(…)` / `test.fixme(…)` / `it.skip()` with no title, `ctx.skip(…)` / `testInfo.skip(…)` on any parameter of the
 * test function, or a `skip(…)` destructured from the first one → skipped; `test.fail(…)` with no title or `testInfo.fail(…)`
 * → fails.
 * Not seen: a skip or fail reached through another function the body calls, a parameter renamed again inside the body,
 * a conditional `test.skip(cond)` written beside the tests in a describe (it skips the whole group), and anything decided
 * at run time outside the file (an environment switch read by a helper, a config's grep or project).
 *   testTitles("a.test.ts", 'describe.skip("x", () => { it("y", () => {}); });') → [{ title: "y", skipped: true, fails: false }]
 */
export function testTitles(path: string, text: string): TestTitle[] {
  const file = parseSource(path, text);
  const out: TestTitle[] = [];
  /** The callee's root name (`it`, `test`, `describe`), the property names after it (`skip`, `each`, …), and whether a
   *  literal condition turns it off (`it.skipIf(true)(…)`, `describe.runIf(false)(…)`). */
  const chain = (callee: ts.Expression): { root: string; props: string[]; constOff: boolean } | null => {
    if (ts.isIdentifier(callee)) return { root: callee.text, props: [], constOff: false };
    if (ts.isPropertyAccessExpression(callee)) {
      const inner = chain(callee.expression);
      return inner && { ...inner, props: [...inner.props, callee.name.text] };
    }
    if (ts.isCallExpression(callee)) { // it.skipIf(cond)("title", …)
      const inner = chain(callee.expression);
      const last = inner?.props.at(-1);
      const cond = callee.arguments[0]?.kind;
      const off = (last === "skipIf" && cond === ts.SyntaxKind.TrueKeyword) || (last === "runIf" && cond === ts.SyntaxKind.FalseKeyword);
      return inner && { ...inner, constOff: inner.constOff || off };
    }
    return null;
  };
  /** What a test's body does to itself: `test.skip()` / `ctx.skip()` / `skip()` (skips), `test.fail()` (fails). */
  const bodyMarks = (fn: ts.ArrowFunction | ts.FunctionExpression | undefined): { skips: boolean; fails: boolean } => {
    const marks = { skips: false, fails: false };
    if (!fn) return marks;
    const param = fn.parameters[0]?.name;
    const ctxNames = new Set(fn.parameters.map((p) => p.name).filter(ts.isIdentifier).map((n) => n.text)); // vitest ctx, Playwright testInfo
    const skipName = param && ts.isObjectBindingPattern(param)
      ? param.elements.find((e) => (e.propertyName ?? e.name).getText(file) === "skip" && ts.isIdentifier(e.name))?.name.getText(file) ?? null
      : null;
    const look = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const c = chain(n.expression);
        const untitled = title(n.arguments[0]) === null;
        if (c && (c.root === "test" || c.root === "it") && untitled && c.props.length === 1) {
          if (["skip", "fixme"].includes(c.props[0])) marks.skips = true;
          if (c.props[0] === "fail") marks.fails = true;
        }
        if (c && ctxNames.has(c.root) && c.props.length === 1) {
          if (["skip", "fixme"].includes(c.props[0])) marks.skips = true;
          if (c.props[0] === "fail") marks.fails = true;
        }
        if (skipName && ts.isIdentifier(n.expression) && n.expression.text === skipName) marks.skips = true;
      }
      ts.forEachChild(n, look);
    };
    look(fn.body);
    return marks;
  };
  const title = (e: ts.Expression | undefined): string | null => (e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null);
  const visit = (node: ts.Node, skippedAbove: boolean) => {
    let skipped = skippedAbove;
    if (ts.isCallExpression(node)) {
      const c = chain(node.expression);
      const off = !!c && (c.constOff || c.props.some((p) => p === "skip" || p === "todo" || p === "fixme"));
      if (c && (c.root === "it" || c.root === "test") && c.props.every((p) => TEST_MODIFIERS.has(p))) {
        const name = title(node.arguments[0]);
        if (name !== null) {
          const inside = bodyMarks(node.arguments.find((a): a is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(a) || ts.isFunctionExpression(a)));
          out.push({ title: name, skipped: skipped || off || inside.skips, fails: c.props.includes("fails") || inside.fails });
        }
      }
      if (c && (c.root === "describe" || (c.root === "test" && c.props[0] === "describe"))) skipped = skipped || off;
    }
    ts.forEachChild(node, (child) => visit(child, skipped));
  };
  visit(file, false);
  return out;
}
