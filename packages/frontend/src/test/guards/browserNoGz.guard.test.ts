// The browser build must not leave anything fetched at run time named "*.gz" (scripts/browserNoGzFetch.mjs, run at the end of
// `npm run build:browser`): Android's asset packager unpacks ".gz" assets and drops the suffix, so the Capacitor shell would 404.
// The checker is run on small made-up folders (a ".gz" file, a ".gz" address in a script must fail naming the file),
// and on the real build folder when one exists.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findFetchedGzFiles } from "../../../../../scripts/browserNoGzFetch.mjs";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "browser-no-gz-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe("fetched .gz files", () => {
  it("accepts a folder whose compressed files are named .bin and whose scripts name them", () => {
    writeFileSync(join(dir, "snapshot.bin"), "x");
    writeFileSync(join(dir, "worker.js"), 'fetch(new URL("./snapshot.bin",import.meta.url));new URL("./vector.bin",import.meta.url);const label="pgdata.tar.gz";');
    expect(findFetchedGzFiles(dir)).toEqual([]);
  });

  it("names a file that ends in .gz", () => {
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "vector.tar.gz"), "x");
    expect(findFetchedGzFiles(dir)).toEqual(["sub/vector.tar.gz（檔名以 .gz 結尾）"]);
  });

  it("names a script that loads a .gz address", () => {
    writeFileSync(join(dir, "worker.js"), 'import.meta;new URL("./pgcrypto.tar.gz",import.meta.url);fetch("snapshot.tar.gz")');
    expect(findFetchedGzFiles(dir)).toEqual(["worker.js（程式載入 ./pgcrypto.tar.gz）", "worker.js（程式載入 snapshot.tar.gz）"]);
  });

  const built = join(__dirname, "../../../dist-browser");
  it.skipIf(!existsSync(join(built, "worker.js")))("the real build folder has none", () => {
    expect(findFetchedGzFiles(built)).toEqual([]);
  });
});
