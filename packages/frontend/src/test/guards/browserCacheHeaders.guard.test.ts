// The browser build's `_headers` (scripts/browserCacheHeaders.mjs): hashed files under assets/ are kept for a year, every
// other file (the page, the worker, snapshot.bin) is asked about each time, and no unhashed file falls under the long rule.
// Both `_headers` the repo writes (the build's, and the one scripts/deploy-clients.sh replaces it with) also carry
// @onden/markdown SECURITY_HEADERS for every address.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SECURITY_HEADERS } from "@onden/markdown/contract";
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

/** The header lines a `_headers` text gives every address (its `/*` rule, up to the next rule). */
function everyAddress(text: string): Record<string, string> {
  const lines = text.split("\n");
  const start = lines.indexOf("/*");
  const found: Record<string, string> = {};
  for (let i = start + 1; start >= 0 && lines[i]?.startsWith("  "); i++) {
    const [name, ...value] = lines[i]!.trim().split(": ");
    found[name!] = value.join(": ");
  }
  return found;
}

describe("the security headers of the browser version's static host", () => {
  it("are on every address of the build's _headers", () => {
    expect(everyAddress(cacheHeaders(site(["index.html", "assets/index-abc123.js"])))).toMatchObject(SECURITY_HEADERS);
  });

  it("are on every address of the _headers the published browser version is uploaded with", () => {
    // deploy-clients.sh writes its own file over the build's: run that very command and read what it wrote.
    const script = readFileSync(join(__dirname, "../../../../../scripts/deploy-clients.sh"), "utf8");
    const command = script.split("\n").find((line) => line.includes('> "$out/public/_headers"'))!;
    const out = site(["public/index.html"]);
    execFileSync("bash", ["-c", command], { env: { ...process.env, out } });
    expect(everyAddress(readFileSync(join(out, "public/_headers"), "utf8"))).toMatchObject({ ...SECURITY_HEADERS, "X-Robots-Tag": "noindex, nofollow" });
  });
});
