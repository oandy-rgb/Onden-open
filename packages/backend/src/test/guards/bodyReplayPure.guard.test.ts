// Guard: the Eg-walker replay (services/bodyReplay) stays a pure function that no write path can reach (proposal eg-walker-step2-2026-12-20
// §3.1). It reads no database, clock or randomness. It is reached through one caller in the product, the paragraph merge (services/noteMerge/compose.ts),
// behind a switch that is off (eg-walker-step3-2026-12-24); the shadow mode asks that module what it would answer.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "../..");
const ENGINE = "services/bodyReplay/";
/** The product files that import the engine: the paragraph merge, and the edit log reader (its budget). */
const CALLERS = ["services/noteMerge/compose.ts", "services/bodyLineage.ts"]; // the last reads only the budget
/** The one file outside the folder the engine may take anything from: the shape of an edit, itself importing nothing. */
const SHAPE = "spine/bodyEditOps.ts";

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "test") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

const code = (text: string) => text.split("\n").filter((line) => !/^\s*(\/\/|\/?\*)/.test(line)).join("\n");
/** Every module a file names, resolved to a path under src when it is relative. */
function imports(file: string, text: string): string[] {
  return [...code(text).matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g)].map((m) =>
    m[1]!.startsWith(".") ? relative(SRC, resolve(SRC, dirname(file), m[1]!)).replace(/\.js$/, ".ts") : m[1]!);
}
const impure = (text: string) => code(text).match(/\b(process|Date|performance|crypto|fetch|await|async|globalThis)\b|Math\.random|\bimport\s*\(/g) ?? [];

const files = sources(SRC).map((path) => ({ file: relative(SRC, path), text: readFileSync(path, "utf8") }));
/** The walk itself lives in the shared package (the live-editing engine runs it too, in the browser as well): held to the same purity. */
const SHARED = "@onden/markdown/replay";
const SHARED_DIR = join(SRC, "../../markdown/src/replay");
const shared = sources(SHARED_DIR).map((path) => ({ file: relative(SHARED_DIR, path), text: readFileSync(path, "utf8") }));
const engine = files.filter((f) => f.file.startsWith(ENGINE));

describe("the replay engine is pure", () => {
  it("sees imports and impurities", () => {
    expect(imports(`${ENGINE}x.ts`, 'import { q } from "../../db.js";\nawait import("pg");')).toEqual(["db.ts", "pg"]);
    expect(impure("const at = Date.now(); Math.random();")).toEqual(["Date", "Math.random"]);
  });

  it("imports only its own folder and the shape of an edit", () => {
    expect(engine.length).toBeGreaterThan(0);
    for (const { file, text } of engine) expect(imports(file, text).filter((to) => !to.startsWith(ENGINE) && to !== SHAPE && to !== SHARED), file).toEqual([]);
    expect(shared.length).toBeGreaterThan(0);
    for (const { file, text } of shared) expect([...code(text).matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]!).filter((to) => !/^\.\/[\w]+\.js$/.test(to)), file).toEqual([]);
    const shape = files.find((f) => f.file === SHAPE)!;
    expect(imports(SHAPE, shape.text)).toEqual([]);
  });

  // The walk goes to browsers too (the live-editing engine), and BSD-2 wants its notice to go with it. There is one copy of the text; every web
  // build puts it into its output and checks it is there (frontend scripts/codeNotices.mjs).
  it("every web build carries the licence notice of the walk, from the same text as the server's", () => {
    const frontend = (path: string) => readFileSync(join(SRC, "../../frontend", path), "utf8");
    expect(frontend("scripts/codeNotices.mjs")).toContain('source: "packages/backend/notices/eg-walker-reference.txt"');
    for (const config of ["astro.config.mjs", "vite.browser.config.ts", "vite.capacitor.config.ts"]) expect(frontend(config), config).toContain("codeNotices()]");
  });

  it("reads no clock, randomness, environment or anything that waits", () => {
    for (const { file, text } of [...engine, ...shared]) expect(impure(text), file).toEqual([]);
  });

  it("only the paragraph merge imports it", () => {
    const importers = files.filter((f) => !f.file.startsWith(ENGINE) && !CALLERS.includes(f.file) && imports(f.file, f.text).some((to) => to.startsWith(ENGINE) || `${to}/` === ENGINE))
      .map((f) => f.file);
    expect(importers, "重播引擎只給段落合併用（CALLERS）；別的寫入路徑不能依賴它。").toEqual([]);
  });
});
