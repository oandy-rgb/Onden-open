// lib/data/index.ts is the data layer's one entry for everyone outside it. Two things keep that entry from
// depending on the order of its own export lines:
//   (a) no file inside lib/data/ imports the entry (`./index`, `.`, `../data`, `../../lib/data`…);
//   (b) no load-time import chain leads from the entry back to itself — also not through a module outside
//       lib/data (lib/spaces, lib/accountPrefStore, lib/ink/store…) that the data layer imports and that
//       imports the entry in turn.
// Before 2026-12, three such chains existed and the entry's export order carried "this line must come after
// that one" comments: a reordered line made the app start with a value that was not set yet.
//
// A failure names the file and line. Fix it where it is named:
//   - a file in lib/data: import the sibling file that has what you need, not the entry;
//   - a chain through a module outside lib/data: the data layer must not import that module. Move the small part
//     the data layer needs into lib/data (as lib/data/spaceList does for lib/spaces) or into a leaf file that
//     imports nothing from lib/data (lib/spacesState, lib/inkVersionNotice, lib/accountPrefCore). Don't copy it.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cyclesThrough, importsOf, rel, relativeImportsIn } from "./importGraph";
import { SRC, sourceFiles } from "./sources";

const ENTRY = join(SRC, "lib/data/index.ts");

describe("lib/data entry", () => {
  it("is not imported by any file inside lib/data (type-only and import() included)", () => {
    const uses = sourceFiles("lib/data").flatMap((file) =>
      importsOf(file, { everyKind: true })
        .filter((i) => i.to === ENTRY)
        .map((i) => `${rel(file)}:${i.line} imports the entry ("${i.specifier}") — import the sub-file that has what you need instead`));
    expect(uses).toEqual([]);
  });

  it("is on no load-time import cycle", () => {
    const cycles = cyclesThrough(ENTRY).map((cycle) =>
      `${cycle.map(rel).join(" -> ")}\n   ${rel(cycle[cycle.length - 2])} imports the entry; ${rel(cycle[1])} must not depend on it — see this file's header for the fix`);
    expect(cycles).toEqual([]);
  });
});

// The guard reads imports from the syntax tree; these samples keep it that way (a line-by-line text match missed a
// statement folded over several lines, which a formatter produces on its own).
describe("import reader behind the guard", () => {
  const specs = (text: string, everyKind = false) =>
    relativeImportsIn("sample.ts", text, { everyKind }).map((i) => `${i.specifier}@${i.line}`);

  it("sees an import folded over several lines, at the line of its path", () => {
    expect(specs('import {\n  reads as readsFromEntry,\n} from "../data";\n')).toEqual(["../data@3"]);
    expect(specs('export {\n  a,\n  b,\n} from "./x";\n')).toEqual(["./x@4"]);
    expect(specs('import "./sideEffect";\nimport Def, * as all from "./both";\n')).toEqual(["./sideEffect@1", "./both@2"]);
  });

  it("leaves type-only imports and import() out of the load-time graph, but lists them for everyKind", () => {
    const text = [
      'import type { A } from "./typeOnly";',
      'import { type B, type C } from "./namesAllType";',
      'export type { D } from "./reexportType";',
      'import { type E, f } from "./mixed";',
      'const lazy = () => import("./lazy");',
    ].join("\n");
    expect(specs(text)).toEqual(["./mixed@4"]);
    expect(specs(text, true)).toEqual(["./typeOnly@1", "./namesAllType@2", "./reexportType@3", "./mixed@4", "./lazy@5"]);
  });

  it("ignores package imports and imports named only in comments", () => {
    expect(specs('import { x } from "react";\n// import { y } from "./commented";\n/* import "./block"; */\n')).toEqual([]);
  });
});
