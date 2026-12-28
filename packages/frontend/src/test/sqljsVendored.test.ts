// The local database engine is served from public/sql.js, a copy of the installed package's wasm. The package's
// JavaScript calls into that wasm by minified names, so the copy and the package move in one change.
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const vendored = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "public", "sql.js");
const dist = dirname(createRequire(import.meta.url).resolve("sql.js"));

describe("vendored sql.js wasm", () => {
  it.each(readdirSync(vendored))("%s is the installed package's file", (file) => {
    expect(readFileSync(join(vendored, file)).equals(readFileSync(join(dist, file)))).toBe(true);
  });
});
