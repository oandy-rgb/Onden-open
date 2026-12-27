import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Every address: @onden/markdown appCsp.ts SECURITY_HEADERS, written out because this script runs on plain Node
// (browserCacheHeaders.guard.test.ts compares the two).
const securityRule = [
  "/*",
  "  X-Content-Type-Options: nosniff",
  "  Referrer-Policy: strict-origin-when-cross-origin",
  "  Content-Security-Policy: frame-ancestors 'none'",
].join("\n");

/** Cloudflare Pages' `_headers` (other static hosts ignore the file): files under assets/ carry a hash of their content in
 *  the name, so they never change under one address and are kept for a year; every other file keeps its name from build to
 *  build (the page, the worker, snapshot.bin, the wasm) and must be asked about each time. The host's default for assets/
 *  is "ask every time" too, which sends a returning visitor back to the network for every chunk. Rules are listed per
 *  file, not as a catch-all, because a host joins the values of every rule that matches. The one catch-all carries the
 *  security headers, which no other rule names. */
export function cacheHeaders(root) {
  const revalidate = "  Cache-Control: public, max-age=0, must-revalidate";
  const loose = [];
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const path = `${prefix}/${name}`;
      if (statSync(p).isDirectory()) { if (path !== "/assets") walk(p, path); }
      else if (name !== "_headers") loose.push(path);
    }
  };
  walk(root, "");
  const rules = ["/", ...loose].map((path) => `${path}\n${revalidate}`);
  return [securityRule, `/assets/*\n  Cache-Control: public, max-age=31536000, immutable`, ...rules].join("\n\n") + "\n";
}
