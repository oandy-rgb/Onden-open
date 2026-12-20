#!/usr/bin/env node
// 把前端「從 lib/api 拿 @onden/contract 的線上型別」改成直接從 @onden/contract 拿。
// lib/api.ts 曾轉匯出 13 個型別；這支腳本改寫所有 import／export…from，之後 lib/api 只剩 HTTP client。
//
// 跑法（repo 根目錄）：
//   node scripts/codemods/apiTypesToContract.mjs          改寫檔案，印出改了哪些
//   node scripts/codemods/apiTypesToContract.mjs --check  只檢查；還有要改的就以 1 結束
//
// 冪等：第二次跑不會再改任何檔。main 動了就在新的 main 上重跑，不必手解衝突。
// 用 TypeScript 編譯器解析語法（不靠正規表示式）：
// - `import { api, type ContentNode } from "../lib/api"` 拆成兩句，保留非型別那一半；
// - 只拿這些型別的整句改指 @onden/contract；檔案裡已有 @onden/contract 的具名 import 就併進去；
// - `export type { FieldDef } from "../lib/api"` 同樣改指 @onden/contract；
// - `import("../lib/api").ContentNode` 型別查詢改成 `import("@onden/contract").ContentNode`。
// 守門 packages/frontend/src/test/guards/apiContractTypes.guard.test.ts 擋住回退。
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(join(repoRoot, "package.json"));
const ts = require("typescript");

/** The wire types lib/api used to re-export; they are declared in @onden/contract. */
export const CONTRACT_TYPES = Object.freeze([
  "AiSuggestion", "Bootstrap", "ContentNode", "DomainEvent", "FieldDef", "GraphPosition", "NodeAttribute",
  "NodeEdge", "NodeTask", "NotePointer", "SchemaField", "SiteConfig", "Workspace",
]);
const MOVED = new Set(CONTRACT_TYPES);
const CONTRACT = "@onden/contract";
const FRONTEND = join(repoRoot, "packages/frontend");
const API_FILE = join(FRONTEND, "src/lib/api");
const ROOTS = ["src", "scripts", "e2e"].map((d) => join(FRONTEND, d));

/** Does `specifier`, written in `file`, name packages/frontend/src/lib/api? */
function isApiModule(file, specifier) {
  if (!specifier.startsWith(".")) return false;
  const target = resolve(dirname(file), specifier).replace(/\.(ts|tsx|js)$/, "").replace(/\/index$/, "");
  return target === API_FILE;
}

const nameOf = (el) => (el.propertyName ?? el.name).text;
const elementText = (el, forceType) => {
  const imported = el.propertyName ? `${el.propertyName.text} as ${el.name.text}` : el.name.text;
  return `${forceType || el.isTypeOnly ? "type " : ""}${imported}`;
};

/** Rewrites one file's text. Returns the same string when there is nothing to change. */
export function rewriteSource(text, file) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  /** @type {{ start: number, end: number, text: string }[]} */
  const edits = [];
  /** Moved import specifiers (as written inside braces, e.g. "ContentNode" or "Workspace as W"), by local name. */
  const toContractImport = new Map();
  let contractImport = null;

  const quoteOf = (lit) => sf.text[lit.getStart(sf)];

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.moduleSpecifier.text === CONTRACT) {
      const b = stmt.importClause?.namedBindings;
      if (!contractImport && b && ts.isNamedImports(b) && !stmt.importClause.name) contractImport = stmt;
      continue;
    }
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && isApiModule(file, stmt.moduleSpecifier.text)) {
      const clause = stmt.importClause;
      const bindings = clause?.namedBindings;
      if (!clause || !bindings || !ts.isNamedImports(bindings)) continue;
      const moved = bindings.elements.filter((el) => MOVED.has(nameOf(el)));
      if (moved.length === 0) continue;
      const kept = bindings.elements.filter((el) => !MOVED.has(nameOf(el)));
      for (const el of moved) toContractImport.set(el.name.text, el.propertyName ? `${el.propertyName.text} as ${el.name.text}` : el.name.text);
      if (kept.length === 0 && !clause.name) {
        edits.push(removeStatement(sf, stmt));
      } else {
        const q = quoteOf(stmt.moduleSpecifier);
        const typeKw = clause.isTypeOnly ? "type " : "";
        const parts = [];
        if (clause.name) parts.push(clause.name.text);
        if (kept.length) parts.push(`{ ${kept.map((el) => elementText(el, false)).join(", ")} }`);
        edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: `import ${typeKw}${parts.join(", ")} from ${q}${stmt.moduleSpecifier.text}${q};` });
      }
      continue;
    }
    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && isApiModule(file, stmt.moduleSpecifier.text)) {
      const clause = stmt.exportClause;
      if (!clause || !ts.isNamedExports(clause)) continue;
      const moved = clause.elements.filter((el) => MOVED.has(nameOf(el)));
      if (moved.length === 0) continue;
      const kept = clause.elements.filter((el) => !MOVED.has(nameOf(el)));
      const q = quoteOf(stmt.moduleSpecifier);
      const typeKw = stmt.isTypeOnly ? "type " : "";
      const lines = [];
      if (kept.length) lines.push(`export ${typeKw}{ ${kept.map((el) => elementText(el, false)).join(", ")} } from ${q}${stmt.moduleSpecifier.text}${q};`);
      lines.push(`export type { ${moved.map((el) => elementText(el, false).replace(/^type /, "")).join(", ")} } from ${q}${CONTRACT}${q};`);
      edits.push({ start: stmt.getStart(sf), end: stmt.getEnd(), text: lines.join("\n") });
    }
  }

  // import("../lib/api").ContentNode anywhere in a type position.
  const visit = (node) => {
    if (ts.isImportTypeNode(node) && node.qualifier && ts.isIdentifier(node.qualifier) && MOVED.has(node.qualifier.text)) {
      const arg = node.argument;
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal) && isApiModule(file, arg.literal.text)) {
        const lit = arg.literal;
        const q = quoteOf(lit);
        edits.push({ start: lit.getStart(sf), end: lit.getEnd(), text: `${q}${CONTRACT}${q}` });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  if (toContractImport.size > 0) {
    if (contractImport) {
      const clause = contractImport.importClause;
      const have = new Set(clause.namedBindings.elements.map((el) => el.name.text));
      const added = [...toContractImport].filter(([local]) => !have.has(local)).map(([, spec]) => spec);
      if (added.length) {
        const existing = clause.namedBindings.elements.map((el) => elementText(el, false));
        const all = [...existing, ...added.map((s) => (clause.isTypeOnly ? s : `type ${s}`))];
        const q = quoteOf(contractImport.moduleSpecifier);
        edits.push({
          start: contractImport.getStart(sf), end: contractImport.getEnd(),
          text: `import ${clause.isTypeOnly ? "type " : ""}{ ${all.join(", ")} } from ${q}${CONTRACT}${q};`,
        });
      }
    } else {
      // Put the new import where the first lib/api import that gave them up was, so it stays in the import block.
      const anchor = sf.statements.find((s) => ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && isApiModule(file, s.moduleSpecifier.text)
        && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings)
        && s.importClause.namedBindings.elements.some((el) => MOVED.has(nameOf(el))));
      const q = quoteOf(anchor.moduleSpecifier);
      const line = `import type { ${[...toContractImport.values()].join(", ")} } from ${q}${CONTRACT}${q};`;
      const own = edits.find((e) => e.start === anchor.getStart(sf) || (e.start <= anchor.getStart(sf) && e.end >= anchor.getEnd()));
      if (own && own.text === "") own.text = line + "\n";
      else if (own) own.text = `${own.text}\n${line}`;
    }
  }

  if (edits.length === 0) return text;
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** Removes a whole statement line (with its line break), leaving surrounding lines untouched. */
function removeStatement(sf, stmt) {
  const text = sf.text;
  const start = stmt.getStart(sf);
  let end = stmt.getEnd();
  if (text[end] === "\r") end++;
  if (text[end] === "\n") end++;
  return { start, end, text: "" };
}

function* sourceFiles(dir) {
  let entries;
  try { entries = readdirSync(dir); } catch { return; }
  for (const name of entries) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) yield* sourceFiles(path);
    else if (/\.(ts|tsx|mts)$/.test(name) && !name.endsWith(".d.ts")) yield path;
  }
}

/** Rewrites every frontend file; returns the repo-relative paths it changed (or would change, with write=false). */
export function run({ write }) {
  const changed = [];
  for (const root of ROOTS) {
    for (const file of sourceFiles(root)) {
      const text = readFileSync(file, "utf8");
      if (!/\bapi\b/.test(text)) continue;
      const next = rewriteSource(text, file);
      if (next === text) continue;
      changed.push(relative(repoRoot, file));
      if (write) writeFileSync(file, next);
    }
  }
  return changed;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check");
  const changed = run({ write: !check });
  for (const f of changed) console.log(`${check ? "要改" : "已改"}：${f}`);
  console.log(`${changed.length} 個檔${check ? "還從 lib/api 拿 @onden/contract 的型別" : "改成從 @onden/contract import"}`);
  if (check && changed.length > 0) process.exit(1);
}
