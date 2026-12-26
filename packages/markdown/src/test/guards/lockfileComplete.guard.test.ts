// package-lock.json holds every package its packages need, and takes each one from the npm registry with a checksum
// (scripts/lockfileCompleteLib.mjs).
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unresolvedDependencies, untrustedSources } from "../../../../../scripts/lockfileCompleteLib.mjs";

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

describe("lockfile sources", () => {
  const entry = (resolved?: string, integrity: string | undefined = "sha512-x") => ({ version: "1.0.0", resolved, integrity });

  it("refuses a package from anywhere but the npm registry, or one without a checksum", () => {
    const lock = {
      packages: {
        "": {},
        "node_modules/ok": entry("https://registry.npmjs.org/ok/-/ok-1.0.0.tgz"),
        "node_modules/git": entry("git+ssh://git@github.com/x/y.git#abc"),
        "node_modules/tarball": entry("https://example.com/t.tgz"),
        "node_modules/lookalike": entry("https://registry.npmjs.org.example.com/t.tgz"),
        "node_modules/no-sum": entry("https://registry.npmjs.org/n/-/n-1.0.0.tgz", ""),
        "node_modules/nowhere": entry(undefined),
      },
    };
    expect(untrustedSources(lock).map((line) => line.split(" ")[0])).toEqual(
      ["node_modules/git", "node_modules/tarball", "node_modules/lookalike", "node_modules/no-sum", "node_modules/nowhere"],
    );
  });

  it("does not ask a source of our own workspaces, their links, or files shipped inside another package", () => {
    const lock = { packages: { "packages/x": {}, "node_modules/x": { link: true, resolved: "packages/x" }, "node_modules/a/node_modules/b": { inBundle: true } } };
    expect(untrustedSources(lock)).toEqual([]);
  });

  it("asks a bundled entry that does name a download", () => {
    const lock = { packages: { "node_modules/a/node_modules/b": { inBundle: true, resolved: "https://example.com/b.tgz", integrity: "sha512-x" } } };
    expect(untrustedSources(lock)).toEqual(["node_modules/a/node_modules/b comes from https://example.com/b.tgz"]);
  });

  it("refuses a lockfile it cannot read instead of passing it", () => {
    expect(() => untrustedSources({ lockfileVersion: 1, dependencies: { a: {} } } as never)).toThrow(/packages/);
  });

  it("every committed package-lock.json takes all its packages from the registry", () => {
    const lockfiles = execFileSync("git", ["ls-files", "--", "*package-lock.json"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    expect(lockfiles).toContain("package-lock.json");
    for (const file of lockfiles) expect(untrustedSources(JSON.parse(readFileSync(join(ROOT, file), "utf8"))), file).toEqual([]);
  });
});
