import { expect, type Locator, type Page } from "@playwright/test";
import { pathToFileURL } from "node:url";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { BASE, publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test.use({ hasTouch: true });

test("child notes fill the touch row and every breadcrumb link is a 44px target in live and offline space articles", async ({ page, browser, makeSiteNote }, info) => {
  const root = await makeSiteNote("課程", "總覽");
  const parent = await makeSiteNote("課", "章節", { parentId: root.id });
  const child = await makeSiteNote("雨", "午後短暫陣雨", { parentId: parent.id });
  const size = (link: Locator) => link.evaluate(el => {
    const box = el.getBoundingClientRect();
    return { width: box.width, height: box.height, row: el.parentElement!.getBoundingClientRect().width };
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, `/?view=notes&node=${parent.id}`);
  await switchNoteView(page, "preview");
  const appChild = page.locator(".note-relations-children .tag-member-list--flat button").filter({ hasText: child.title }).first();
  await expect(appChild).toBeVisible();
  const appChildSize = await size(appChild);
  await page.setViewportSize({ width: 1280, height: 844 });
  await switchNoteView(page, "edit");
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const visit = async (tab: Page, source: "live" | "zip") => {
    for (const width of [390, 320]) {
      await tab.setViewportSize({ width, height: 844 });
      await tab.goto(source === "live" ? new URL(`/site/${parent.slug}`, BASE).href
        : pathToFileURL(info.outputPath(`offline/site/${parent.slug}/index.html`)).href);
      const childLink = tab.locator(".s-children__list a", { hasText: child.title });
      await expect(childLink).toBeVisible();
      const childSize = await size(childLink);
      await tab.screenshot({ path: info.outputPath(`${source}-${width}.png`) });
      expect.soft(childSize.height, `${source}-${width} child`).toBeGreaterThanOrEqual(44);
      expect.soft(childSize.width, `${source}-${width} child`).toBeGreaterThanOrEqual(childSize.row - 1);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await childLink.tap({ position: { x: Math.max(1, childSize.width - 3), y: 22 } });
      await expect(tab.locator("article h1")).toHaveText(child.title);
      // Three levels deep: root › parent. The first item has a "›" after it,
      // and the short one-character title is the case that used to be 12px wide.
      const trail = tab.locator(".s-breadcrumb a");
      await expect(trail).toHaveText([root.title, parent.title]);
      for (const [index, title] of [root.title, parent.title].entries()) {
        const box = await trail.nth(index).boundingBox();
        expect.soft(box?.height, `${source}-${width} breadcrumb ${title} height`).toBeGreaterThanOrEqual(44);
        expect.soft(box?.width, `${source}-${width} breadcrumb ${title} width`).toBeGreaterThanOrEqual(44);
      }
      const rootLink = trail.first();
      const rootBox = (await rootLink.boundingBox())!;
      await rootLink.tap({ position: { x: Math.max(1, rootBox.width - 3), y: 22 } });
      await expect(tab.locator("article h1")).toHaveText(root.title);
    }
  };
  const reader = await browser.newContext({ javaScriptEnabled: false, hasTouch: true, storageState: { cookies: [], origins: [] } });
  try {
    await visit(await reader.newPage(), "live");
    await readOfflineSite(browser, page, info, async tab => visit(tab, "zip"));
  } finally { await reader.close(); }
  expect(appChildSize.height).toBeGreaterThanOrEqual(44);
  expect(appChildSize.width).toBeGreaterThanOrEqual(appChildSize.row - 1);
});
