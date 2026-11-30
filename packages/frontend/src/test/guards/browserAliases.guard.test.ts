// The browser build's alias table (scripts/browserAliases.mjs, checked at the start of `npm run build:browser`): every alias
// points at a file that exists, in the same version of the package that the package's user loads. Checked on the real
// installed tree, and on small made-up trees where an alias is broken on purpose: those must fail, naming the alias.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { browserAliases, checkBrowserAliases, type AliasTable } from "../../../../../scripts/browserAliases.mjs";

const root = join(__dirname, "../../../../..");
const backend = join(root, "packages/backend");
const shims = join(backend, "browser-shims");

let work: string;
beforeEach(() => { work = mkdtempSync(join(tmpdir(), "browser-aliases-")); });
afterEach(() => { rmSync(work, { recursive: true, force: true }); });

function writePackage(dir: string, name: string, version: string, files: string[] = ["index.js"]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version, main: "index.js" }));
  for (const f of files) writeFileSync(join(dir, f), "module.exports = {};");
}

/** A user package "app" that loads dep@1.0.0 from its own node_modules, while a newer dep@2.0.0 sits further up. */
function tree(): { table: AliasTable; usedDir: string; newerDir: string } {
  const app = join(work, "packages/app");
  writePackage(app, "app", "1.0.0");
  const usedDir = join(app, "node_modules/dep");
  const newerDir = join(work, "node_modules/dep");
  writePackage(usedDir, "dep", "1.0.0");
  writePackage(newerDir, "dep", "2.0.0");
  const table: AliasTable = {
    aliases: { dep: join(usedDir, "index.js") },
    sources: { dep: { name: "dep", userDir: app, via: [] } },
  };
  return { table, usedDir, newerDir };
}

describe("browser build aliases", () => {
  it("the real table is fine: every file exists and is the version its user loads", () => {
    const table = browserAliases({ root, backend, shims });
    expect(Object.keys(table.aliases).length).toBeGreaterThan(10);
    expect(checkBrowserAliases(table, { shims })).toEqual([]);
  });

  it("accepts an alias that points at the copy its user loads", () => {
    expect(checkBrowserAliases(tree().table, { shims })).toEqual([]);
  });

  it("fails an alias that points at a file that does not exist, naming the alias", () => {
    const { table, usedDir } = tree();
    table.aliases.dep = join(usedDir, "gone.js");
    const problems = checkBrowserAliases(table, { shims });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("「dep」");
    expect(problems[0]).toContain("不存在");
  });

  it("fails an alias that points at another version than its user loads, naming the alias and both versions", () => {
    const { table, newerDir } = tree();
    table.aliases.dep = join(newerDir, "index.js"); // the file exists, but the app loads 1.0.0
    const problems = checkBrowserAliases(table, { shims });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("「dep」");
    expect(problems[0]).toContain("2.0.0");
    expect(problems[0]).toContain("1.0.0");
  });

  it("fails a hard-coded package path that no user was declared for", () => {
    const { table, newerDir } = tree();
    table.aliases.other = join(newerDir, "index.js");
    expect(checkBrowserAliases(table, { shims }).join("\n")).toContain("「other」");
  });

  it("fails, and does not hang, when the user's package cannot be found at all (only a Node built-in of that name exists)", () => {
    const { table } = tree();
    table.sources.dep = { name: "events", userDir: join(work, "packages/app"), via: [] };
    const problems = checkBrowserAliases(table, { shims });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("「dep」");
  });
});
