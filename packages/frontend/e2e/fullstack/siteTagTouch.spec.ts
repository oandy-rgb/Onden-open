import { expect, type Locator, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { BASE, publishSite, ready, saveSiteDesign, tagNote } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test.use({ hasTouch: true });

test("short article and tag names keep touch targets on both legs of the trip", async ({ page, browser, makeSiteNote }, info) => {
  const note = await makeSiteNote("雨", "午後短暫陣雨");
  const tag = await tagNote(page.request, note.id, "水");
  await tagNote(page.request, note.id, "風");
  const size = (link: Locator) => link.evaluate(el => {
    const { width, height } = el.getBoundingClientRect();
    return { width, height, row: el.parentElement!.clientWidth };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, `/?view=notes&node=${tag}`);
  const member = page.locator(".tag-member-list button").filter({ hasText: "雨" }).first();
  await expect(member).toBeVisible();
  const reference = await size(member);
  await writeFile(info.outputPath("app.json"), JSON.stringify(reference));
  await page.screenshot({ path: info.outputPath("app.png") });
  expect(reference.width).toBeCloseTo(reference.row, 0);
  expect(reference.height).toBeGreaterThanOrEqual(44);
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const visit = async (tab: Page, source: "live" | "zip") => {
    for (const width of [1280, 390, 320]) {
      await tab.setViewportSize({ width, height: 844 });
      await tab.goto(source === "live" ? new URL(`/site/${note.slug}`, BASE).href
        : pathToFileURL(info.outputPath(`offline/site/${note.slug}/index.html`)).href);
      const file = source + "-" + width;
      const tags = tab.locator(".s-article__tags a");
      await expect(tags).toHaveCount(2);
      const shortcut = tags.filter({ hasText: "水" });
      const target = await size(shortcut);
      await tab.screenshot({ path: info.outputPath(file + "-article.png") });
      // The last few pixels of the padded shortcut must still open this tag, not its neighbour.
      await shortcut.tap({ position: { x: target.width - 3, y: 22 } });
      await expect(tab.locator(".s-tag__title")).toHaveText("水");
      const back = tab.locator(".s-w--tagnotes").getByRole("link", { name: "雨", exact: true });
      const title = await size(back);
      await writeFile(info.outputPath(file + ".json"), JSON.stringify({ target, title }));
      await tab.screenshot({ path: info.outputPath(file + "-tag.png") });
      for (const hit of [target, title]) expect.soft(Math.min(hit.width, hit.height), file).toBeGreaterThanOrEqual(44);
      if (width < 480) expect.soft(title.width, file).toBeCloseTo(title.row, 0);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await back.tap({ position: { x: title.width - 3, y: 22 } });
      await expect(tab.locator("article h1")).toHaveText("雨");
    }
  };
  const reader = await browser.newContext({ javaScriptEnabled: false, hasTouch: true, storageState: { cookies: [], origins: [] } });
  try {
    await visit(await reader.newPage(), "live");
    await readOfflineSite(browser, page, info, async tab => visit(tab, "zip"));
  } finally { await reader.close(); }
});
