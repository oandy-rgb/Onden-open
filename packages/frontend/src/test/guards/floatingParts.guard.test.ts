// A lazily loaded part that is a menu, a bottom panel or a dialog is declared `floats: true`, so a missing file is a
// toast and nothing is put into the page where it would have been mounted (lib/lazyWithReload). A part that only uses
// one of those from inside says `floats: false`. Which parts are asked: those whose file draws a floating layer, and
// those named like one.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../..");
const LAYER_ELEMENT = /<(Modal|Sheet|Popover|Menu|Drawer|DockedSheet|ShellDialog)\b/;
const LAYER_NAME = /(Dialog|Sheet|Menu|Confirm|Picker|Popover|Palette|Modal|Panel|Host|Notice|Cheatsheet|Ask|Box|Player)$/;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "test" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !name.includes(".test.") ? [path] : [];
  });
}

function fileFor(from: string, spec: string): string | undefined {
  const base = resolve(dirname(from), spec);
  return [".tsx", ".ts", "/index.tsx", "/index.ts"].map((end) => base + end).find((path) => existsSync(path));
}

/** The text of each `lazyWithReload(...)` call with the name it is bound to, brackets matched. */
function declarations(text: string): { name: string; args: string }[] {
  const found: { name: string; args: string }[] = [];
  for (const match of text.matchAll(/(?:const (\w+) = |(\w+): )?\blazyWithReload\(/g)) {
    let depth = 1;
    let end = match.index + match[0].length;
    for (; depth > 0 && end < text.length; end++) depth += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
    found.push({ name: match[1] ?? match[2] ?? "", args: text.slice(match.index + match[0].length, end - 1) });
  }
  return found;
}

const files = sources(SRC).filter((path) => !path.endsWith("lib/lazyWithReload.ts"));
const loaders = new Map<string, string>();
for (const path of files) {
  for (const match of readFileSync(path, "utf8").matchAll(/(?:const|function) (load\w+)[^\n]*?import\("([^"]+)"\)/g)) {
    const target = fileFor(path, match[2]!);
    if (target) loaders.set(match[1]!, target);
  }
}

describe("floating parts", () => {
  it("every lazy menu, panel or dialog says whether it floats", () => {
    const undeclared: string[] = [];
    for (const path of files) {
      for (const { name, args } of declarations(readFileSync(path, "utf8"))) {
        const spec = /import\("([^"]+)"\)/.exec(args)?.[1];
        const target = spec ? fileFor(path, spec) : loaders.get(args.split(",")[0]!.trim());
        const drawsLayer = !!target && LAYER_ELEMENT.test(readFileSync(target, "utf8"));
        if ((drawsLayer || LAYER_NAME.test(name)) && !/\bfloats: (true|false)\b/.test(args)) {
          undeclared.push(`${relative(SRC, path)}: ${name} — add { floats: true } (a menu, panel or dialog) or { floats: false }`);
        }
      }
    }
    expect(undeclared).toEqual([]);
  });
});
