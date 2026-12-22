import { expect, test } from "@playwright/test";
import { ready } from "./helpers";

test("the journal date keeps its size when the external calendar settings load", async ({ page, context }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  // Hold only the settings stylesheet. Offline warm-up normally brings it in after the calendar.
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await context.route(/\/CalendarsSetting\.[^/]+\.css$/, async route => {
    await held;
    await route.continue();
  });
  const title = page.locator(".day-pane .cal-title");
  const measure = () => title.evaluate(el => {
    const { fontSize, fontWeight } = getComputedStyle(el);
    const { width, height } = el.getBoundingClientRect();
    return { fontSize, fontWeight, width, height };
  });
  await ready(page, "/?view=daily");
  await expect(title).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const settingsLoaded = () => page.evaluate(() =>
    Array.from(document.styleSheets).some(sheet => sheet.href?.includes("/CalendarsSetting.")));
  expect(await settingsLoaded()).toBe(false);
  const before = await measure();
  await page.screenshot({ path: test.info().outputPath("daily-before.png") });
  release();
  await expect.poll(settingsLoaded).toBe(true);
  const after = await measure();
  await page.screenshot({ path: test.info().outputPath("daily-after.png") });
  await test.info().attach("date measurements", { body: JSON.stringify({ before, after }), contentType: "application/json" });
  expect(after).toEqual(before);
});
