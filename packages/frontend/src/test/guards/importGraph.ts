// The static import graph of the app's source (tests excluded), for the guards that look at who imports whom.
// A cycle counts only through imports that run at load time: `import type`, `export type`, an import whose every
// name is `type` (the compiler drops it), and `import()` can't make a module read a value before its owner has set
// it, so they are not edges. `importsOf` can list them too, for a rule about who may name a file at all.
// Imports are read from the syntax tree, so a statement folded over several lines counts like a one-line one.
import { existsSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { readSource, sourceFiles, SRC } from "./sources";

function resolveSpecifier(from: string, specifier: string): string | null {
  const base = join(dirname(from), specifier);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** True when the compiler erases this import/export statement: nothing of it runs at load time. */
function typeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true;
    const clause = node.exportClause;
    return !!clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly);
  }
  const clause = node.importClause;
  if (!clause) return false; // `import "./x"` runs the module
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  return !!bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0 && bindings.elements.every((e) => e.isTypeOnly);
}

type ImportUse = { to: string; line: number; specifier: string };

/** Relative imports in `text` (the source of `file`): the specifier and 1-based line of each. Load-time ones only
 *  unless `everyKind`, which adds type-only ones and `import()`. Exported for the guard's own self-test. */
export function relativeImportsIn(file: string, text: string, { everyKind = false } = {}): { specifier: string; line: number }[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: { specifier: string; line: number }[] = [];
  const add = (literal: ts.Expression) => {
    if (!ts.isStringLiteralLike(literal) || !literal.text.startsWith(".")) return;
    found.push({ specifier: literal.text, line: source.getLineAndCharacterOfPosition(literal.getStart(source)).line + 1 });
  };
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      if (everyKind || !typeOnly(node)) add(node.moduleSpecifier);
    } else if (everyKind && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0]) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Imports of one file: absolute paths of other source files, with the line of each. By default only the ones that
 *  run at load time; `everyKind` adds type-only and `import()` ones. */
export function importsOf(file: string, { everyKind = false } = {}): ImportUse[] {
  return relativeImportsIn(file, readSource(file), { everyKind }).flatMap(({ specifier, line }) => {
    const to = resolveSpecifier(file, specifier);
    return to ? [{ to, line, specifier }] : [];
  });
}

export const rel = (file: string): string => relative(SRC, file);

/** Every shortest cycle through `entry`, one per file that imports it from inside the cycle: the file names
 *  from `entry` around and back to `entry`. */
export function cyclesThrough(entry: string): string[][] {
  const edges = new Map<string, string[]>();
  for (const file of sourceFiles(".")) edges.set(file, importsOf(file).map((i) => i.to));
  const parent = new Map<string, string>([[entry, ""]]);
  const queue = [entry];
  for (let head = 0; head < queue.length; head++) {
    for (const next of edges.get(queue[head]) ?? []) {
      if (parent.has(next)) continue;
      parent.set(next, queue[head]);
      queue.push(next);
    }
  }
  const cycles: string[][] = [];
  for (const [file, targets] of edges) {
    if (!targets.includes(entry) || !parent.has(file)) continue;
    const path = [file];
    while (path[0] !== entry) path.unshift(parent.get(path[0])!);
    cycles.push([...path, entry]);
  }
  return cycles.sort((a, b) => a.length - b.length || rel(a[1]).localeCompare(rel(b[1])));
}
