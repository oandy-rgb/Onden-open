// An HTTP/1.1 server (this stack, and a self-hosted one without HTTPS) gives a browser six connections per address,
// shared by every tab, and a tab's live stream holds one for as long as it is open. A real browser hides the tab a new
// one opens over; headless Chromium calls every page visible, so each older page is told it is hidden here.
import { test, expect, type Page } from "@playwright/test";
import { ready } from "../helpers";
import { FAULTS_TAG, skipUnlessRequested } from "./faultKit";

test.beforeEach(skipUnlessRequested);

const TABS = 8;

const hide = (page: Page) => page.evaluate(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  document.dispatchEvent(new Event("visibilitychange"));
});

test("a browser with many tabs open still opens one more", { tag: FAULTS_TAG }, async ({ context }) => {
  test.setTimeout(8 * 45_000);
  let last: Page | null = null;
  for (let i = 1; i <= TABS; i++) {
    if (last) await hide(last);
    last = await context.newPage();
    await ready(last);
  }
  await expect(last!.locator(".app-topbar nav").first()).toBeVisible();
});
