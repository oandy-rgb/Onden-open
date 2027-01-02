import { test, expect } from "@playwright/test";
import { ready, openMembers, syncBadge } from "./helpers";

// Phone (390x844): Spaces and members (the old Users & Agents panel) and 「More」, where the account is.
test.use({ viewport: { width: 390, height: 844 } });

test("Spaces and members on a phone: opens from the account sheet, a person is a page with a way back", async ({ page }) => {
  await ready(page, "/");
  const screen = await openMembers(page);
  await expect(screen.getByRole("heading", { name: "Spaces" })).toBeVisible();
  await screen.locator("li.sm-row[data-person-type=human] .sm-row-main").first().click();
  await expect(screen.locator(".sm-page")).toBeVisible();
  const back = screen.getByRole("button", { name: /^(Back|返回)/ });
  expect((await back.boundingBox())!.height, "Back is a 44px touch target").toBeGreaterThanOrEqual(44);
  await back.click();
  await expect(screen.locator(".sm-page")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll").toBe(true);
});

test("no top bar: 「More」 holds the account, its touch row is big enough, a dot only when something is wrong", async ({ page, context }) => {
  await ready(page, "/");
  // A phone opens on a note: the list is one step back.
  await page.getByRole("button", { name: "Back to notes list" }).click();
  await expect(page.locator(".app-topbar")).toHaveCount(0);
  await expect(page.locator(".topbar-pane-switch")).toHaveCount(0);

  const more = page.locator(".mobile-bottom-nav").getByRole("button", { name: /^More/ });
  // Online and synced: nothing floats on 「More」.
  await expect(page.locator(".status-dot").filter({ visible: true })).toHaveCount(0);
  await expect(syncBadge(page)).toHaveCount(0);
  await more.click();
  const who = page.locator(".mobile-more-who");
  await expect(who).toBeVisible();
  expect((await who.boundingBox())!.height, "the account row is a 44px touch target").toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");

  // Offline: a dot on 「More」, and its name says why.
  await context.setOffline(true);
  await expect(syncBadge(page)).toBeVisible();
  // This page only connects to its server, and says that rather than just 「offline」.
  await expect(more).toHaveAccessibleName(/Can't reach your server/);
  await context.setOffline(false);
  await expect(syncBadge(page)).toHaveCount(0, { timeout: 30_000 });
});
