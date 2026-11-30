import { test, expect, type Page } from "@playwright/test";
import { ready, BASE, H } from "./helpers";

// The app page's Content-Security-Policy (packages/markdown/src/appCsp.ts, sent by nginx): the page carries it, and
// opening a note with math, a PDF and a pen stroke on it makes the browser report nothing. While the policy only
// reports, a violation changes nothing on screen, so this spec is what notices one before the policy is enforced.

// Minimal single-page PDF (one blank A4-ish page), the same as pdfInk.spec.ts.
const TINY_PDF = Buffer.from(
  `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<<>>>>endobj
xref
0 4
0000000000 65535 f
0000000009 00000 n
0000000052 00000 n
0000000101 00000 n
trailer<</Size 4/Root 1 0 R>>
startxref
178
%%EOF`,
);

type Violation = { directive: string; blocked: string; source: string; line: number };

/** Every CSP violation the page has fired so far (collected from the first script on, by the init script below). */
const violations = (page: Page) => page.evaluate(() => (window as unknown as { __cspViolations: Violation[] }).__cspViolations);

test("the app page sends its CSP, and math, a PDF and a drawing break none of it", { tag: "@critical" }, async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "chromium-scoped: pdf.js + drawing, like pdfInk.spec.ts");
  await page.addInitScript(() => {
    const seen: Violation[] = [];
    (window as unknown as { __cspViolations: Violation[] }).__cspViolations = seen;
    document.addEventListener("securitypolicyviolation", (e) => {
      seen.push({ directive: e.effectiveDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber });
    });
  });

  const shell = await page.request.get("/");
  const policy = shell.headers()["content-security-policy-report-only"] ?? shell.headers()["content-security-policy"];
  expect(policy, "the app page has no Content-Security-Policy header").toBeTruthy();
  expect(policy).toContain("report-uri /api/csp-report");
  expect(policy).toMatch(/script-src 'self'/);

  const stamp = Date.now();
  const media = await (await page.request.post("/api/media", {
    headers: { origin: BASE },
    multipart: { file: { name: `csp${stamp}.pdf`, mimeType: "application/pdf", buffer: TINY_PDF } },
  })).json() as { url: string };
  const math = await (await page.request.post("/api/nodes", {
    ...H, data: { title: `CSP math ${stamp}`, markdown: `Intro ${stamp}\n\nInline $a^2 + b^2$ here.\n\n$$\n\\frac{1}{2}\n$$\n` },
  })).json() as { id: string };
  const paper = await (await page.request.post("/api/nodes", { ...H, data: { title: `CSP paper ${stamp}`, markdown: "" } })).json() as { id: string };
  expect((await page.request.put(`/api/nodes/${paper.id}/attributes/pdf_url`, { ...H, data: { value: media.url, value_type: "text" } })).ok()).toBeTruthy();

  await ready(page, `/?view=notes&node=${math.id}`);
  await expect(page.locator(".cm-content .katex").first()).toBeVisible({ timeout: 20_000 });
  // Each page load starts a new list: read this one before the next navigation.
  expect(await violations(page)).toEqual([]);

  await ready(page, `/?view=notes&node=${paper.id}`);
  await expect(page.locator(".pdf-node-content [data-page-key], .pdf-node-content canvas").first()).toBeVisible({ timeout: 20_000 });
  await page.locator('[data-ink-tool="pen"]').click();
  const box = (await page.locator(".pdf-node-content").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 20, { steps: 8 });
  await page.mouse.up();
  // Going back to Select commits the stroke; only a committed stroke is drawn as the page's SVG (pdfInk.spec.ts).
  await page.locator('[data-pdf-tool="select"]').click();
  await expect.poll(async () => {
    const attrs = (await (await page.request.get(`/api/nodes/${paper.id}/attributes`)).json()) as Array<{ key: string; value: string }>;
    return attrs.some((a) => a.key === "ink_data");
  }, { timeout: 10_000 }).toBe(true);
  await expect(page.locator(".page-ink-svg path").first()).toBeVisible({ timeout: 10_000 });

  expect(await violations(page)).toEqual([]);
});

test("a report the browser sends for a violation reaches the server and is taken (204)", async ({ page, browserName }) => {
  // Only chromium sends report-uri reports reliably in headless runs; the other engines are covered by the header test above.
  test.skip(browserName !== "chromium", "chromium-scoped: report delivery");
  await ready(page, "/");
  // The backend's origin guard sits in front of the report route: a report the browser sends with its own Origin
  // (or none) must still be taken, or a missing `[csp]` log line would read the same as no violation at all.
  const delivered = page.waitForResponse((res) => new URL(res.url()).pathname === "/api/csp-report", { timeout: 20_000 });
  // An image from another origin: img-src allows https: only, so http:// is a violation (reported, not blocked).
  await page.evaluate(() => { new Image().src = "http://127.0.0.1:1/csp-probe.png"; });
  expect((await delivered).status()).toBe(204);
});
