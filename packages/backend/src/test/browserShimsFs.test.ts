import { describe, expect, it } from "vitest";
// @ts-expect-error — a plain .mjs shim the browser build swaps in for node:fs (scripts/build-browser.mjs)
import { mkdirSync, realpathSync, writeFileSync } from "../../browser-shims/fs.mjs";

// admin.ts compares its entry file with realpathSync(process.argv[1]) (#2706); the browser app's node:fs
// stand-in has to answer it the way node:fs does, or importing admin.ts fails the browser build.
describe("browser shim: fs realpathSync", () => {
  it("gives the normalized path of a file that is there", () => {
    mkdirSync("/shim-realpath/a");
    writeFileSync("/shim-realpath/a/entry.js", "x");
    expect(realpathSync("/shim-realpath/./a/../a/entry.js")).toBe("/shim-realpath/a/entry.js");
    expect(realpathSync("/shim-realpath/a/")).toBe("/shim-realpath/a");
  });
  it("throws ENOENT for a path that is not there, like node:fs", () => {
    expect(() => realpathSync("/shim-realpath/missing.js")).toThrow(expect.objectContaining({ code: "ENOENT" }));
  });
});
