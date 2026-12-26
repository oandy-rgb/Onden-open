import { test, expect } from "@playwright/test";
import { BASE } from "./helpers";

// The security headers as a browser receives them from the real stack (docker/nginx/nginx.conf in front of the
// backend and the page server): the same values packages/markdown/src/appCsp.ts SECURITY_HEADERS gives the other hosts.

test("every answer through nginx is nosniff, keeps the referrer to the origin and cannot be framed", { tag: "@critical" }, async ({ page, request }) => {
  const shell = await request.get("/");
  const asset = /\/_astro\/[^"' )]+\.js/.exec(await shell.text())?.[0];
  expect(asset, "the app page names no script file").toBeTruthy();
  // The app page, one of its files, the API signed in and refused, a missing address.
  const answers = [
    ["/", shell],
    [asset!, await request.get(asset!)],
    ["/api/nodes", await page.request.get("/api/nodes")],
    ["/api/nodes, not signed in", await fetch(`${BASE}/api/nodes`).then((r) => ({ headers: () => Object.fromEntries(r.headers) }))],
    ["/_astro/missing.js", await request.get("/_astro/missing.js")],
  ] as const;
  for (const [name, answer] of answers) {
    const headers = answer.headers();
    expect(headers["x-content-type-options"], name).toBe("nosniff");
    expect(headers["referrer-policy"], name).toBe("strict-origin-when-cross-origin");
    expect(headers["content-security-policy"], name).toContain("frame-ancestors 'none'");
  }
  expect((await page.request.get("/api/nodes")).headers()["cache-control"]).toBe("no-store");
  // A published page keeps its own framing rule (this origin only), not the app's.
  const site = await request.get("/site/");
  expect(site.headers()["content-security-policy"]).toBe("frame-ancestors 'self'");
});
