// Guard: only lib/editorSyntax.ts calls CodeMirror's ensureSyntaxTree.
//
// ensureSyntaxTree parses further and returns the longer tree, but the state's
// syntaxTree() keeps the tree the state was made with. Calling it and then
// reading syntaxTree(state) — or handing the state to foldable() — reads half a
// tree in a long note (and, on a busy CI machine, in a short test). Every reader
// goes through parsedTree / parsedState instead, product code and tests alike.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OWNER = "lib/editorSyntax.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules") walk(p, out); }
    else if (/\.(tsx?|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}

/** Whether a source names ensureSyntaxTree outside comments. */
function callsEnsureSyntaxTree(source: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  return /\bensureSyntaxTree\b/.test(code);
}

describe("ensureSyntaxTree has one caller", () => {
  it("recognises a call and an import, and ignores a comment (negative control)", () => {
    expect(callsEnsureSyntaxTree('import { ensureSyntaxTree } from "@codemirror/language";')).toBe(true);
    expect(callsEnsureSyntaxTree("  ensureSyntaxTree(state, doc.length, 50);")).toBe(true);
    expect(callsEnsureSyntaxTree("// ensureSyntaxTree would read half a tree here\nconst x = 1;")).toBe(false);
    expect(callsEnsureSyntaxTree("/* see ensureSyntaxTree */ parsedTree(state, 1, 50);")).toBe(false);
  });

  it("no source other than lib/editorSyntax.ts uses it", () => {
    const self = relative(srcDir, fileURLToPath(import.meta.url));
    const offenders = walk(srcDir)
      .map((f) => relative(srcDir, f))
      .filter((f) => f !== OWNER && f !== self && callsEnsureSyntaxTree(readFileSync(join(srcDir, f), "utf8")));
    expect(offenders, "read the tree through parsedTree / parsedState (lib/editorSyntax)").toEqual([]);
  });
});
