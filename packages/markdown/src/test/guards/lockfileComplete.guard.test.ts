// package-lock.json holds every package its packages need (scripts/lockfileCompleteLib.mjs).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unresolvedDependencies } from "../../../../../scripts/lockfileCompleteLib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../../..");
const pkg = (extra: Record<string, unknown> = {}) => ({ version: "1.0.0", ...extra });

describe("lockfile completeness", () => {
  it("finds a dependency that no entry supplies (the 2026-12-01 shape: a workspace's nested package without tar)", () => {
    const lock = { packages: { "": pkg(), "packages/frontend": pkg(), "packages/frontend/node_modules/@capacitor/cli": pkg({ dependencies: { tar: "^7.5.3" } }) } };
    expect(unresolvedDependencies(lock)).toEqual(["packages/frontend/node_modules/@capacitor/cli -> tar"]);
  });

  it("follows Node's lookup: nested first, then each parent, then the root", () => {
    const lock = {
      packages: {
        "": pkg({ devDependencies: { a: "1" } }),
        "node_modules/a": pkg({ dependencies: { b: "1", c: "1" } }),
        "node_modules/a/node_modules/b": pkg({ dependencies: { c: "1" } }),
        "node_modules/c": pkg(),
        "packages/x": pkg({ dependencies: { "@s/d": "1" } }),
        "packages/x/node_modules/@s/d": pkg({ dependencies: { c: "1" } }),
      },
    };
    expect(unresolvedDependencies(lock)).toEqual([]);
  });

  it("does not find a package that sits only under a sibling", () => {
    const lock = { packages: { "": pkg(), "node_modules/a": pkg({ dependencies: { b: "1" } }), "node_modules/z/node_modules/b": pkg() } };
    expect(unresolvedDependencies(lock)).toEqual(["node_modules/a -> b"]);
  });

  it("allows optional, bundled and optional-peer dependencies to be absent, but not required peers", () => {
    const lock = {
      packages: {
        "": pkg(),
        "node_modules/a": pkg({
          dependencies: { inside: "1" },
          bundleDependencies: ["inside"],
          optionalDependencies: { platform: "1" },
          peerDependencies: { maybe: "1", must: "1" },
          peerDependenciesMeta: { maybe: { optional: true } },
        }),
      },
    };
    expect(unresolvedDependencies(lock)).toEqual(["node_modules/a -> must"]);
  });

  it("checks devDependencies only for our own packages (installed packages' dev tools are never installed)", () => {
    const lock = { packages: { "": pkg({ devDependencies: { gone: "1" } }), "node_modules/a": pkg({ devDependencies: { alsoGone: "1" } }) } };
    expect(unresolvedDependencies(lock)).toEqual(["(root) -> gone"]);
  });

  it("this repo's package-lock.json is complete", () => {
    expect(unresolvedDependencies(JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")))).toEqual([]);
  });
});
