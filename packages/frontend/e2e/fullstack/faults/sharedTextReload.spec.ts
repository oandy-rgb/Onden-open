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

/** Refuse the first `times` downloads of a file. */
async function lose(page: Page, file: string, times: number): Promise<() => number> {
  let asked = 0;
  await page.route(`**/_astro/${file}*.js`, (route) =>
    (route.request().method() === "GET" && asked++ < times ? route.abort("connectionreset") : route.continue()));
  return () => asked;
}

test("9a: a file lost while the page opens keeps the shared words", { tag: FAULTS_TAG }, async ({ page }) => {
  const words = uniqueToken("shared");
  const asked = await lose(page, "BuilderWorkspace", 2);
  await page.goto(share(words));
  await expect(box(page)).toHaveValue(`Shared\n${words}`, { timeout: 30_000 });
  expect(asked(), "the file must have been refused and asked for again").toBeGreaterThan(2);
});

test("9b: the capture box's file lost, then Reload, keeps the shared words", { tag: FAULTS_TAG }, async ({ page }) => {
  const words = uniqueToken("shared");
  // Two: the request made ahead of the screen's own, and that one.
  await lose(page, "QuickCapture.", 2);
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
