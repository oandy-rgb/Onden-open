// A new note is never made in the older handwriting shape (the whole drawing in the `ink_data` attribute): 新增, 插入 and
// import make a note whose pages are listed (@onden/markdown noteHandwriting). The guard reads the syntax tree of every
// package's source for code that SETS `ink_data` as an attribute: a `{ key, value }` of it, or an argument of a `set…` call.
// Saving a drawing that already is one (the ink writer's own request) is not creating one and is not matched.
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { FILES } from "./sources";

// Only shrinks. Once the older notebooks on the server are converted these go too.
// ratchet:list KEPT
const KEPT: Record<string, string> = {
  "backend/src/modules/importers/markdown/note.ts": "a drawing imported before this change is that shape: importing the file again updates it in place",
  "backend/src/services/pdfPageConversion.ts": "takes an older PDF note's drawing into its pages, and puts it back on request",
};

const isInkData = (e: ts.Expression): boolean =>
  (ts.isStringLiteralLike(e) && e.text === "ink_data") || (ts.isIdentifier(e) && e.text === "INK_DATA_ATTR") || (ts.isAsExpression(e) && isInkData(e.expression));
const named = (p: ts.ObjectLiteralElementLike, name: string) =>
  (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && ts.isIdentifier(p.name) && p.name.text === name;

export function setsInkData(path: string, text: string): boolean {
  let found = false;
  const walk = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node) && node.properties.some((p) => named(p, "value"))
      && node.properties.some((p) => ts.isPropertyAssignment(p) && named(p, "key") && isInkData(p.initializer))) found = true;
    if (ts.isCallExpression(node) && /(^|\.)set[A-Za-z]*$/.test(node.expression.getText()) && node.arguments.some(isInkData)) found = true;
    ts.forEachChild(node, walk);
  };
  walk(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

describe("no new note in the older handwriting shape", () => {
  const writers = FILES.filter((f) => f.text.includes("ink_data") || f.text.includes("INK_DATA_ATTR")).filter((f) => setsInkData(f.path, f.text)).map((f) => f.path);

  it("only the files kept with a reason set ink_data", () => {
    expect(writers.filter((path) => !(path in KEPT)), "make a paged note: @onden/markdown pagedNoteShape / drawingAsPagedNote").toEqual([]);
  });

  it("every kept file still does (a file that stopped is taken off the list)", () => {
    expect(Object.keys(KEPT).filter((path) => !writers.includes(path))).toEqual([]);
  });

  it("the guard sees the ways of writing it, and leaves reading it alone", () => {
    for (const source of [
      `create({ attributes: [{ key: "ink_data", value: doc }] })`,
      `const a = { key: INK_DATA_ATTR, value }`,
      `propertyWriter.set(id, "ink_data", doc)`,
      `await setAttribute(ws, id, INK_DATA_ATTR, value)`,
    ]) expect(setsInkData("x.ts", source), source).toBe(true);
    for (const source of [`attributeValues(id, ["ink_data"])`, `const k = { key: "ink_data" }`, `values.get("ink_data")`]) expect(setsInkData("x.ts", source), source).toBe(false);
  });
});
