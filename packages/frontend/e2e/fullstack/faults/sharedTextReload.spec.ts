// Scenario: words shared in the address (`/?capture=1&title=&text=`, an older installed manifest's share) while the
// page reloads before the capture box has them. They must still arrive, once.
// 9a: a file of the opening page does not arrive, so the app reloads itself.
// 9b: the capture box's own file does not arrive; the error screen's Reload brings the words back.
// 9c: the person reloads while the page is still opening.
// 9d: the person reloads after the box has them: still in its draft, once.
import { test, expect, type Page } from "@playwright/test";
import { FAULTS_TAG, skipUnlessRequested, uniqueToken } from "./faultKit";
import { ready } from "../helpers";

test.beforeEach(skipUnlessRequested);
// A service worker would answer for the files these tests take away.
test.use({ serviceWorkers: "block" });

const share = (words: string) => `/?capture=1&title=Shared&text=${words}`;
const box = (page: Page) => page.locator(".quick-capture-textarea");

/** Refuse a file for as long as the page's first opening lasts; a page opened after a reload gets it. By opening and not
 *  by count: how often one page asks again differs per browser (Chromium 148 keeps a failed import, 159 does not).
 *  Answers how many requests were refused. */
async function loseUntilReload(page: Page, file: string): Promise<() => number> {
  let openings = 0;
  let refused = 0;
  page.on("request", (request) => { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) openings++; });
  await page.route(`**/_astro/${file}*.js`, (route) => {
    if (route.request().method() !== "GET" || openings > 1) return route.continue();
    refused++;
    return route.abort("connectionreset");
  });
  return () => refused;
}

test("9a: a file lost while the page opens keeps the shared words", { tag: FAULTS_TAG }, async ({ page }) => {
  const words = uniqueToken("shared");
  const refused = await loseUntilReload(page, "BuilderWorkspace");
  await page.goto(share(words));
  await expect(box(page)).toHaveValue(`Shared\n${words}`, { timeout: 30_000 });
  expect(refused(), "the file must have been refused").toBeGreaterThan(0);
});

test("9b: the capture box's file lost, then Reload, keeps the shared words", { tag: FAULTS_TAG }, async ({ page }) => {
  const words = uniqueToken("shared");
  await loseUntilReload(page, "QuickCapture.");
  await page.goto(share(words));
  await page.locator(".app-error-boundary").getByRole("button", { name: /reload|重新載入/i }).click();
  await expect(box(page)).toHaveValue(`Shared\n${words}`, { timeout: 30_000 });
});

test("9c: a reload while the page is still opening keeps the shared words", { tag: FAULTS_TAG }, async ({ page }) => {
  const words = uniqueToken("shared");
  let held = true;
  await page.route("**/_astro/BuilderWorkspace*.js", (route) => (held ? new Promise<void>(() => {}) : route.continue()));
  await page.goto(share(words), { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => !location.search.includes("capture"));
  held = false;
  await page.reload();
  await expect(box(page)).toHaveValue(`Shared\n${words}`, { timeout: 30_000 });
});

test("9d: a reload after the box has them leaves them there once", { tag: FAULTS_TAG }, async ({ page }) => {
  const words = uniqueToken("shared");
  await page.goto(share(words));
  await expect(box(page)).toHaveValue(`Shared\n${words}`, { timeout: 30_000 });
  await page.reload();
  await ready(page);
  await expect(box(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+N");
  await expect(box(page)).toHaveValue(`Shared\n${words}`);
});
