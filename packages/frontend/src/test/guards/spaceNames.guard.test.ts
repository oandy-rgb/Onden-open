// A space is named to people by `spaceLabel` (lib/spaces.ts): the stored name of an unnamed personal space is the word
// "personal", and the default space's is not what the app calls it. So a file that works with spaces does not draw a
// space variable's `name` itself. A text scan over the usual variable names (`s`, `sp`, `space`); a space held under
// another name gets past it.
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { describe, expect, it } from "vitest";
import { sourceFiles, SRC } from "./sources";

/** `{s.name}`, `${space.name}`, `>{sp.name}<`, `label: sp.name`. */
const DRAWN = /(\{\s*|\blabel:\s*)(s|sp|space)!?\.name\b(?=\s*[}<,)?])/;
const worksWithSpaces = (source: string) => /from "[./]*(\/lib)?\/(spaces|spacesState)"|useSpaces/.test(source);
export const drawsSpaceName = (source: string): boolean => worksWithSpaces(source) && source.split("\n").some((line) => DRAWN.test(line));

describe("space names are drawn through spaceLabel", () => {
  it("finds a name drawn directly, and leaves spaceLabel and data alone", () => {
    const using = (line: string) => `import { useSpaces } from "../../lib/spaces";\n${line}`;
    expect(drawsSpaceName(using("<option key={s.id}>{s.name}</option>"))).toBe(true);
    expect(drawsSpaceName(using("rows={spaces.map((sp) => ({ id: sp.id, label: sp.name }))}"))).toBe(true);
    expect(drawsSpaceName(using("<option key={s.id}>{spaceLabel(s)}</option>"))).toBe(false);
    expect(drawsSpaceName(using("spaceLabel({ kind: space.kind, name: space.name })"))).toBe(false);
  });

  it("no file does", () => {
    const found = sourceFiles(".").filter((file) => drawsSpaceName(readFileSync(file, "utf8"))).map((file) => relative(SRC, file));
    expect(found).toEqual([]);
  });
});
