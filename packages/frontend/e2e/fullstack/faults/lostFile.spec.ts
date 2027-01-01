// One code file is lost on the way (the request dies; the server still has it), as measured in manyTabs: a screen is
// asked for again (lib/lazyWithReload), a part nobody opened is left out, and the loading screen before React reloads
// once and then says so (appShell/bootFailureBoot.js). In the open workspace only the part that is missing says so
// (components/MissingPart). No service worker, so that the page's own requests are seen.
import { test, expect, type Page } from "@playwright/test";
import { openSettingsFromAvatar, ready } from "../helpers";
import { FAULTS_TAG, editor, openNote, seedNote, setPageOffline, skipUnlessRequested } from "./faultKit";

test.beforeEach(skipUnlessRequested);
test.use({ serviceWorkers: "block" });

/** Cuts the first `times` requests whose file name matches; answers how many it has cut. */
async function lose(page: Page, file: RegExp, times = Infinity): Promise<() => number> {
  let lost = 0;
  await page.route(file, (route) => {
    if (route.request().method() !== "GET" || lost >= times) return route.fallback();
    lost++;
    return route.abort("aborted");
  });
  return () => lost;
}

/** Whether this browser remembers a code file that failed and never requests it again in the same page (Chromium 148, the
 *  one the pinned Playwright brings, does; 159 does not). There the page cannot get the file by asking once more: what is
 *  left is the error screen with its Reload. */
async function keepsFailedImports(page: Page): Promise<boolean> {
  let asked = 0;
  await page.route("**/_astro/lost-once-probe.js", (route) =>
    (asked++ === 0 ? route.abort("aborted") : route.fulfill({ contentType: "text/javascript", body: "export default 1;" })));
  return page.evaluate(async () => {
    const file = "/_astro/lost-once-probe.js";
    await import(file).catch(() => undefined);
    return import(file).then(() => false, () => true);
  });
}

const wholeAppError = (page: Page) => page.getByText("Couldn't load this part of Onden");

test("a screen whose file did not arrive is asked for again", { tag: FAULTS_TAG }, async ({ page }) => {
  await ready(page);
  test.skip(await keepsFailedImports(page), "this browser never requests a failed file again in the same page");
  const lost = await lose(page, /\/_astro\/SettingsModal\.[^/]*\.js$/, 2);
  let opened = 0;
  page.on("request", (request) => { if (request.isNavigationRequest()) opened++; });
  await openSettingsFromAvatar(page, "Language");
  expect(lost()).toBe(2); // the preload and the import
  expect(opened).toBe(0); // the screen came to the page that was already open
  await expect(wholeAppError(page)).toHaveCount(0);
});

test("a card nobody opened that cannot be fetched leaves the app standing", { tag: FAULTS_TAG }, async ({ page }) => {
  const lost = await lose(page, /\/_astro\/ShortcutsCheatsheet\.[^/]*\.js$/);
  await ready(page);
  await expect.poll(lost).toBeGreaterThan(await keepsFailedImports(page) ? 0 : 1);
  await page.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => {}); // the live stream keeps it busy
  await ready(page);
  await expect(wholeAppError(page)).toHaveCount(0);
  await expect(page.locator(".app-topbar nav").first()).toBeVisible();
});

test("the loading screen reloads once, then says so, when the app's code never arrives", { tag: FAULTS_TAG }, async ({ page }) => {
  let opened = 0;
  page.on("request", (request) => { if (request.isNavigationRequest()) opened++; });
  await lose(page, /\/_astro\/AppRoot\.[^/]*\.js$/);
  await page.goto("/?view=notes");
  await expect(page.locator("#app-initial-loading").getByRole("button", { name: "Reload" })).toBeVisible({ timeout: 20_000 });
  expect(opened).toBe(2);
});

// Reloaded and cut off before this device has every screen: what was not fetched yet cannot be opened. Only its own spot
// (or a toast, for a dialog) says so; the bars and the note stay, and it opens by itself once the connection is back.
test("offline right after a reload: a screen not on this device yet leaves the page standing", { tag: FAULTS_TAG }, async ({ page }) => {
  await ready(page);
  const note = await seedNote(page, "still being written");
  await openNote(page, note);
  test.skip(await keepsFailedImports(page), "this browser never requests a failed file again in the same page");
  await openNote(page, note);
  await setPageOffline(page, true);
  let opened = 0;
  page.on("request", (request) => { if (request.isNavigationRequest()) opened++; });

  await openSettingsFromAvatar(page);
  await expect(page.getByText("This part can't be opened right now")).toBeVisible();
  await expect(editor(page)).toContainText("still being written");
  await expect(page.locator(".app-topbar nav").first()).toBeVisible();
  await expect(page.getByText("Not available offline yet")).toHaveCount(0);

  await setPageOffline(page, false);
  await expect(page.getByRole("dialog")).toBeVisible(); // Settings, asked for again without a click
  expect(opened).toBe(0);
});

// Lost while the app is still opening (the workspace's own file): it comes up by itself, and never by reloading more than once.
// Where the browser keeps a failed file, each opening of the page has one try: lost in both, the screen says so and its
// Reload brings the app.
for (const [name, times, error] of [["once", 1, "failed"], ["twice", 2, "failed"], ["cut off once", 1, "aborted"], ["cut off twice", 2, "aborted"]] as const) {
  test(`the workspace's file is ${name.startsWith("cut") ? name : `lost ${name}`} while opening: the app still comes up`, { tag: FAULTS_TAG }, async ({ page }) => {
    await page.route("**/lost-once-page", (route) => route.fulfill({ contentType: "text/html", body: "<p>" }));
    await page.goto("/lost-once-page");
    const oneTryEach = await keepsFailedImports(page);
    let opened = 0;
    page.on("request", (request) => { if (request.isNavigationRequest()) opened++; });
    let lost = 0;
    await page.route(/\/_astro\/BuilderWorkspace\.[^/]*\.js$/, (route) =>
      (route.request().method() === "GET" && lost < times ? (lost++, route.abort(error)) : route.fallback()));
    if (oneTryEach && times === 2) {
      await page.goto("/?view=notes");
      await expect(wholeAppError(page)).toBeVisible({ timeout: 30_000 });
      expect([lost, opened]).toEqual([2, 2]);
      await page.getByRole("button", { name: "Reload" }).click();
      await expect(page.locator(".app-topbar nav").first()).toBeVisible({ timeout: 30_000 });
    } else {
      await ready(page);
      expect(lost).toBe(times);
      expect(opened).toBeLessThanOrEqual(2);
    }
    await expect(wholeAppError(page)).toHaveCount(0);
  });
}
