// The body merge by lines (`mergeBody`, services/eventLog/bodyMergeMoves.ts) has one door: services/noteMerge, which decides between it and the merge by
// paragraphs. A save, a view or a transfer that called it itself would keep merging the old way when the rule moves. The one exception is the restore of
// an event (services/eventRestore/restore.ts): it takes a change back out of a body, which is not two writers' texts meeting.
// Any naming of it counts, not only a call: handed on as a value it merges just the same. Pure file check, no database.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
  return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [path] : [];
});
const rel = (f: string) => relative(SRC, f).split("\\").join("/");

/** Where it is defined and passed on, and who may use it. */
const MAY_NAME = [/^services\/eventLog\/(bodyMergeMoves|index)\.ts$/, /^services\/noteMerge\//, /^services\/eventRestore\/restore\.ts$/];
/** Read from the syntax tree: a comment names it freely, and a comment opener inside a string hides nothing. */
function namesIt(text: string, name = "mergeBody"): boolean {
  const visit = (n: ts.Node): boolean =>
    ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && n.text === name) || (ts.forEachChild(n, visit) ?? false);
  return visit(ts.createSourceFile("f.ts", text, ts.ScriptTarget.Latest));
}
const outside = (file: string, text: string) => namesIt(text) && !MAY_NAME.some((allowed) => allowed.test(file));

describe("mergeBody is used by the note merge only", () => {
  it("no other product file names it", () => {
    const found = sourceFiles(SRC).filter((f) => outside(rel(f), readFileSync(f, "utf8"))).map(rel);
    expect(found, "merge two texts through services/noteMerge (mergeSavedText and the rest), not mergeBody").toEqual([]);
  });
  it("sees a call, a value handed on and an alias, and not a comment", () => {
    expect(outside("services/nodeUpdate.ts", "const r = mergeBody(base, a, b);")).toBe(true);
    expect(outside("services/shownBody.ts", "shownBodyOf(unit, base, mergeBody);")).toBe(true);
    expect(outside("routes/nodes.ts", 'import { mergeBody as merge } from "../services/eventLog/index.js";')).toBe(true);
    expect(outside("services/shownBody.ts", "// merged by `mergeBody`\n/* mergeBody( */")).toBe(false);
    expect(outside("services/noteMerge/index.ts", "mergeBody(base, a, b)")).toBe(false);
    // a comment opener inside a string hides nothing after it
    expect(outside("app.ts", 'app.use("/api/sync/*", x);\nmergeBody(base, a, b);\n/* end */')).toBe(true);
  });
});

// `mergeSavedText` merges texts no stored note's history speaks for. A write over a stored note goes through `mergeSave`, which also reads the moves its
// writers recorded and says what to keep beside the body: a writer that merged the texts itself would merge them worse, with nothing failing.
const TEXTS_ONLY = [/^services\/noteMerge\//, /^services\/paragraphUnion\.ts$/, /^services\/history\/agentRunUndo\.ts$/];

describe("a write over a stored note is merged by mergeSave", () => {
  it("no other product file merges three texts itself", () => {
    const found = sourceFiles(SRC).filter((f) => namesIt(readFileSync(f, "utf8"), "mergeSavedText") && !TEXTS_ONLY.some((may) => may.test(rel(f)))).map(rel);
    expect(found, "merge a write over a stored note through services/noteMerge mergeSave").toEqual([]);
  });
});
