import { test, expect } from "@playwright/test";
import { phoneNotesHome, seedNodes } from "./helpers";

// Regression: the notes list's own tabs row must be the first thing on a phone screen, with the list right under it, and
// no blank band above either. .workspace-grid's overflow-x:hidden promoted overflow-y to `auto` (a scroll container), so
// the sticky row's top offset stacked on top of the grid's own padding. Fixed by overflow-x:clip on mobile. The row is
// the page head now (components/phone/PhonePageHead): there is no top bar above it.
test.use({ viewport: { width: 390, height: 844 } });

test("mobile: the list's tabs row is at the top of the screen, the list right under it", { tag: "@critical" }, async ({ page }) => {
  await seedNodes(page, 6, { title: (i) => `Flush ${i}`, token: `flush-${Date.now()}` });
  await phoneNotesHome(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  const head = page.locator(".obsidian-sidebar > .phone-page-head");
  const box = () => head.evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect();
    return { top: Math.round(top), gap: Math.round(el.nextElementSibling!.getBoundingClientRect().top - bottom) };
  });
  await expect.poll(async () => (await box()).top, { message: "no band above the tabs row" }).toBe(0);
  const { gap } = await box();
  expect(gap, "the list starts under the row, not behind it").toBeGreaterThanOrEqual(0);
  expect(gap, "no band between the row and the list").toBeLessThanOrEqual(16);
});
