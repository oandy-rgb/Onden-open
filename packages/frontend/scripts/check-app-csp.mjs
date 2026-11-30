// After `astro build`: every inline <script> in the built app pages must be allowed by the app page's
// Content-Security-Policy, and every hash the policy lists must still be used (@onden/markdown appCsp.ts,
// APP_INLINE_SCRIPT_HASHES). Without this an edit to index.astro's theme script, or an Astro upgrade that changes
// its island loader, would leave the page running a script the policy forbids, which shows up only in the reports
// (and, once enforcing, as a page that never starts).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { APP_INLINE_SCRIPT_HASHES } from "../../markdown/src/appCsp.ts";

const CLIENT = fileURLToPath(new URL("../dist/client/", import.meta.url));
const PAGES = ["index.html", "404.html"];
const POLICY = "packages/markdown/src/appCsp.ts (APP_INLINE_SCRIPT_HASHES)";

/** The CSP hash of each inline script that runs in `html` (no `src`, and a JavaScript or module type).
 *  Example: inlineScriptHashes('<script>a()</script><script src="/x.js"></script>') → ["sha256-…"] (one entry) */
function inlineScriptHashes(html) {
  return [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attrs]) => !/\ssrc\s*=/i.test(attrs) && /^(|text\/javascript|module)$/i.test(/\stype\s*=\s*["']?([^"'\s>]*)/i.exec(attrs)?.[1] ?? ""))
    .map(([, , body]) => `sha256-${createHash("sha256").update(body, "utf8").digest("base64")}`);
}

const listed = new Set(APP_INLINE_SCRIPT_HASHES);
const used = new Set();
const problems = [];
for (const page of PAGES) {
  for (const hash of inlineScriptHashes(readFileSync(CLIENT + page, "utf8"))) {
    used.add(hash);
    if (!listed.has(hash)) problems.push(`${page} has an inline script the policy does not allow: add "${hash}" to ${POLICY}`);
  }
}
for (const hash of listed) {
  if (!used.has(hash)) problems.push(`"${hash}" is in ${POLICY} but no built page has that script: remove it`);
}
if (problems.length) {
  console.error(`check-app-csp: ${problems.length} problem(s)\n  ${problems.join("\n  ")}\nThen update docker/nginx/nginx.conf: packages/backend/src/test/nginxSecurityHeaders.test.ts prints its lines.`);
  process.exit(1);
}
console.log(`check-app-csp: ${used.size} inline script(s) in ${PAGES.join(", ")}, all allowed by the app page's policy`);
