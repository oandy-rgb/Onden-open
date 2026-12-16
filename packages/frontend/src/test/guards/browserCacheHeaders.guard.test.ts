// The browser build's `_headers` (scripts/browserCacheHeaders.mjs): hashed files under assets/ are kept for a year, every
// other file (the page, the worker, snapshot.bin) is asked about each time, and no unhashed file falls under the long rule.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cacheHeaders } from "../../../../../scripts/browserCacheHeaders.mjs";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function site(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "onden-headers-"));
  roots.push(root);
  for (const file of files) {
    const path = join(root, file);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "x");
  }
  return root;
}

describe("the browser build's cache headers", () => {
  it("keeps hashed assets for a year and revalidates the files whose names do not change", () => {
    const text = cacheHeaders(site(["index.html", "worker.js", "snapshot.bin", "sw.js", "temp/index.html", "assets/index-abc123.js", "_headers"]));
    const rules = new Map(text.trim().split("\n\n").map((block) => { const [path, ...lines] = block.split("\n"); return [path, lines.join("\n").trim()]; }));
    expect(rules.get("/assets/*")).toBe("Cache-Control: public, max-age=31536000, immutable");
    for (const path of ["/", "/index.html", "/worker.js", "/snapshot.bin", "/sw.js", "/temp/index.html"]) {
      expect(rules.get(path), path).toBe("Cache-Control: public, max-age=0, must-revalidate");
    }
    // The hashed file is only under the long rule, and the headers file does not list itself.
    expect([...rules.keys()].filter((path) => path.startsWith("/assets/"))).toEqual(["/assets/*"]);
    expect(rules.has("/_headers")).toBe(false);
  });
});
