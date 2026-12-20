// The server's wire shapes (ContentNode, Bootstrap, Workspace…) are declared once, in @onden/contract, and are
// imported from there. lib/api is the HTTP client and the server's address; it used to re-export thirteen of them,
// so ~380 imports reached the shapes through the transport. Both directions are closed here:
//  - no file takes those types from lib/api (scripts/codemods/apiTypesToContract.mjs finds them — the same check its
//    --check runs — and fixes them when run without it);
//  - lib/api re-exports nothing of @onden/contract (an `export … from "@onden/contract"`, an `export { X }` of an
//    imported contract name, or `export type X = ContractX` with nothing added).
// A failure: import the type from @onden/contract instead.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { CONTRACT_TYPES, rewriteSource, run } from "../../../../../scripts/codemods/apiTypesToContract.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript") as typeof import("typescript");

const FIX = "改從 @onden/contract import（或在 repo 根目錄跑 node scripts/codemods/apiTypesToContract.mjs）";
const API_FILE = join(__dirname, "../../lib/api.ts");

/** The names lib/api.ts passes on from @onden/contract, unchanged. */
function contractReexports(text: string): string[] {
  const sf = ts.createSourceFile("api.ts", text, ts.ScriptTarget.Latest, true);
  const fromContract = new Set<string>();
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === "@onden/contract") {
      const b = s.importClause?.namedBindings;
      if (b && ts.isNamedImports(b)) for (const el of b.elements) fromContract.add(el.name.text);
    }
  }
  const found: string[] = [];
  for (const s of sf.statements) {
    if (ts.isExportDeclaration(s)) {
      const fromIt = !!s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) && s.moduleSpecifier.text === "@onden/contract";
      if (fromIt && !s.exportClause) found.push("*");
      if (s.exportClause && ts.isNamedExports(s.exportClause)) {
        for (const el of s.exportClause.elements) {
          const local = (el.propertyName ?? el.name).text;
          if (fromIt || (!s.moduleSpecifier && fromContract.has(local))) found.push(el.name.text);
        }
      }
    }
    if (ts.isTypeAliasDeclaration(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      && ts.isTypeReferenceNode(s.type) && !s.type.typeArguments && ts.isIdentifier(s.type.typeName) && fromContract.has(s.type.typeName.text)) {
      found.push(s.name.text);
    }
  }
  return found;
}

describe("wire types come from @onden/contract, not lib/api", () => {
  it("no file takes @onden/contract's types from lib/api", () => {
    const offenders = run({ write: false }).map((file) => `${file}：從 lib/api 拿 @onden/contract 的型別；${FIX}`);
    expect(offenders, FIX).toEqual([]);
  });

  it("lib/api re-exports nothing of @onden/contract", () => {
    const names = contractReexports(readFileSync(API_FILE, "utf8"));
    expect(names, `lib/api.ts 不轉匯出 @onden/contract 的型別（${names.join("、")}）：呼叫者${FIX}`).toEqual([]);
  });

  // Negative controls: the checks go red when the old shapes come back.
  it("goes red on an import of one of the types from lib/api", () => {
    const file = join(__dirname, "../../components/Example.tsx");
    for (const name of CONTRACT_TYPES) {
      const back = `import { api, type ${name} } from "../lib/api";\n`;
      expect(rewriteSource(back, file), name).not.toBe(back);
    }
  });

  it("goes red on a re-export from lib/api", () => {
    const head = `import type { Bootstrap, Tag as WireTag } from "@onden/contract";\n`;
    expect(contractReexports(`${head}export type { ContentNode, Workspace } from "@onden/contract";`)).toEqual(["ContentNode", "Workspace"]);
    expect(contractReexports(`${head}export * from "@onden/contract";`)).toEqual(["*"]);
    expect(contractReexports(`${head}export type { Bootstrap };`)).toEqual(["Bootstrap"]);
    expect(contractReexports(`${head}export type Boot = Bootstrap;`)).toEqual(["Boot"]);
    expect(contractReexports(`${head}export type Tag = Omit<WireTag, "x"> & { x?: number };`)).toEqual([]);
  });
});
