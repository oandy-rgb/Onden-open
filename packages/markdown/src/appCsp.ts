// The app page's Content-Security-Policy, defined once for every host that serves the app's HTML:
//   - the server: docker/nginx/nginx.conf carries the header text (backend nginxSecurityHeaders.test.ts compares it with this file);
//   - the desktop app: packages/desktop/src/webServer.mjs loads the built copy of this file;
//   - the e2e stack without docker: packages/frontend/e2e/fullstack/cloud-stack.mjs loads this source.
// The Android app and the browser version are files with no server in front, so nothing here reaches them yet.
// Why each source is allowed, how to switch to enforcing and what to read in the reports first:
// docs/decisions/app-content-security-policy.md.
// The same hosts send SECURITY_HEADERS (below) on every answer, not only on app pages.
// No imports: the desktop app and plain Node scripts load this one file on its own.

/** "report-only": the browser only reports what the policy would block (nothing changes for the person).
 *  "enforce": the browser blocks it. The one switch; nginx.conf's header line follows it (the test above prints the new line). */
export const APP_CSP_MODE: AppCspMode = "report-only";

export type AppCspMode = "report-only" | "enforce";

/** Where browsers post violation reports (backend routes/cspReport.ts). Same origin as the page on every host. */
export const APP_CSP_REPORT_PATH = "/api/csp-report";

/** The sha256 of each inline <script> in the built app pages (packages/frontend/dist/client/index.html and 404.html):
 *  the status-bar rule of appShell/statusBarBoot.js, the theme-before-paint script and the boot failure script of index.astro, Astro's two island loaders, and the theme script of 404.astro.
 *  `npm run build` (packages/frontend/scripts/check-app-csp.mjs) fails when a page has an inline script not listed here,
 *  or when a listed one is in no page; its message gives the hash to put here. */
export const APP_INLINE_SCRIPT_HASHES: readonly string[] = [
  "sha256-yRL4/g4EjahGad8zYRSbOQOYI7UpHtdICZbvcluktPQ=", // appShell/statusBarBoot.js: the status-bar rule, in the head
  "sha256-Oq0JriVY4cqxwtlT/17ZbHiC+bF7NWFxaJvJVlRifsA=", // index.astro: theme before the first paint
  "sha256-7zf2542p1qPbePtxdGyACAIKwwJejQsC8RQz0Hd1t38=", // appShell/bootFailureBoot.js: the loading screen's answer to code that did not arrive
  "sha256-eIXWvAmxkr251LJZkjniEK5LcPF3NkapbJepohwYRIc=", // Astro: client:only loader
  "sha256-SaCkFfPruIdTXT8/97JArQmGxiJAL2o4bBDvSgJ5y3Q=", // Astro: <astro-island> element
  "sha256-Lhb4+xBRA7iCmKj6kDF1J8NLHwnAdmi745vvO9SGAxQ=", // 404.astro: theme
];

/** On every answer of every host (pages, files, API, errors): never read as another content type, only the origin
 *  as referrer to another site, never framed. A policy a route or page already has is kept beside the framing one
 *  (nginx adds it only to answers that have none, so /site pages keep their own `frame-ancestors 'self'`).
 *  Enforced from the start, unlike the app page's policy: the app's own answers also carry X-Frame-Options: DENY.
 *  The backend (responseHeaders.ts), the desktop app (webServer.mjs) and the relay (packages/relay/src/handler.ts)
 *  send this constant; nginx.conf and the browser version's Cloudflare headers files (scripts/browserCacheHeaders.mjs,
 *  scripts/deploy-clients.sh) write the same values out, each held to it by a test. */
export const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "frame-ancestors 'none'",
} as const;

/** Each directive with its sources, in header order. The reason for every source is in the decision document. */
const APP_CSP_DIRECTIVES: ReadonlyArray<readonly [directive: string, sources: readonly string[]]> = [
  ["default-src", ["'self'"]],
  ["script-src", ["'self'", "'wasm-unsafe-eval'", ...APP_INLINE_SCRIPT_HASHES.map((hash) => `'${hash}'`)]],
  ["style-src", ["'self'", "'unsafe-inline'"]],
  ["img-src", ["'self'", "data:", "blob:", "https:"]],
  ["media-src", ["'self'", "data:", "blob:", "https:"]],
  ["font-src", ["'self'", "data:"]],
  ["connect-src", ["'self'"]],
  ["worker-src", ["'self'"]],
  ["frame-src", ["https:"]],
  ["object-src", ["'none'"]],
  ["base-uri", ["'none'"]],
  ["form-action", ["'self'"]],
  ["frame-ancestors", ["'none'"]],
  ["report-uri", [APP_CSP_REPORT_PATH]],
];

/** The header an app page carries: its name follows `mode`, its value is APP_CSP_DIRECTIVES in order.
 *  Example: appCspHeader() → { name: "Content-Security-Policy-Report-Only", value: "default-src 'self'; script-src 'self' …; report-uri /api/csp-report" } */
export function appCspHeader(mode: AppCspMode = APP_CSP_MODE): { name: string; value: string } {
  return {
    name: mode === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only",
    value: APP_CSP_DIRECTIVES.map(([directive, sources]) => [directive, ...sources].join(" ")).join("; "),
  };
}

/** Whether a response from the app's own origin carries the policy: an HTML page that is not the published site
 *  (/site and /site/…, which have their own headers) and not the API (/api…, whose files set their own, routes/media.ts).
 *  Example: appCspApplies("/", "text/html; charset=utf-8") → true; appCspApplies("/site", "text/html") → false */
export function appCspApplies(pathname: string, contentType: string | undefined): boolean {
  return /^text\/html\b/i.test(contentType ?? "") && !/^\/(site|api)(\/|$)/.test(pathname);
}
