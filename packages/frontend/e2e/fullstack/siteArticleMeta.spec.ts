import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { BASE, publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test.use({ hasTouch: true });

test("mobile article details use the full caption size just as in the note preview", async ({ page, browser, makeSiteNote }, info) => {
  const note = await makeSiteNote("觀測日誌", "海面平靜，東北方有零星雲層。\n\n## 下午\n\n風向轉南。");
  const measure = async (tab: Page, surface: "app" | "live" | "zip", width: number) => {
    await tab.setViewportSize({ width, height: 844 });
    const app = surface === "app";
    const title = tab.locator(app ? ".note-document .obsidian-title-input" : ".s-article__title");
    const details = tab.locator(app ? ".note-document .note-meta-line" : ".s-article__meta");
    const prose = tab.locator(app ? ".note-document .obsidian-preview > p" : ".s-article__body > p").first();
    await expect(prose).toBeVisible();
    await tab.evaluate(() => document.fonts.ready);
    // Measure the visible words. A correctly sized container can still hold smaller text.
    const captions = details.locator(app ? ".note-edited-line time" : ".s-date");
    await expect(captions).toHaveCount(app ? 1 : 2);
    const file = surface + "-" + width;
    const proseSize = await prose.evaluate(el => getComputedStyle(el).fontSize);
    for (const scale of app ? [1] : [1, 1.25]) {
      await tab.evaluate(factor => { document.documentElement.style.fontSize = factor === 1 ? "" : "20px"; }, scale);
      const label = file + "-" + scale;
      const captionSize = await details.evaluate(el => getComputedStyle(el).fontSize);
      const sizes = await captions.evaluateAll(items => items.map(item => getComputedStyle(item).fontSize));
      await writeFile(info.outputPath(label + ".json"), JSON.stringify({ captionSize, sizes, proseSize }));
      await tab.screenshot({ path: info.outputPath(label + ".png") });
      expect(captionSize).toBe((app ? 12 : 12.5 * scale) + "px");
      for (const size of sizes) expect.soft(size, label).toBe(captionSize);
      await expect(title).toHaveCSS("font-size", (app ? 26 : 24 * scale) + "px");
      // A published article follows the reader's browser text size; the app keeps its own.
      await expect(prose).toHaveCSS("font-size", app ? proseSize : 17 * scale + "px");
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await tab.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  };
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  for (const width of [390, 320]) await measure(page, "app", width);
  await page.setViewportSize({ width: 1280, height: 844 });
  await switchNoteView(page, "edit");
  const design = { ...hostDefaultDesign(), reading: { cover: false, preview: false } };
  await saveSiteDesign(page.request, design);
  await publishSite(page.request);
  const visit = async (tab: Page, source: "live" | "zip", custom: boolean) => {
    await tab.goto(source === "live" ? new URL(`/site/${note.slug}`, BASE).href
      : pathToFileURL(info.outputPath(`offline/site/${note.slug}/index.html`)).href);
    if (custom) {
      await tab.setViewportSize({ width: 390, height: 844 });
      const date = tab.locator(".s-article__meta time");
      await expect(date).toHaveCSS("font-family", "monospace");
      await expect(date).toHaveCSS("font-size", "15px");
      await expect(tab.locator(".s-article__meta .s-reading")).toHaveCSS("font-size", "12.5px");
      await tab.screenshot({ path: info.outputPath(source + "-custom.png") });
      return;
    }
    for (const width of [390, 320]) await measure(tab, source, width);
  };
  const reader = await browser.newContext({ javaScriptEnabled: false, hasTouch: true, storageState: { cookies: [], origins: [] } });
  try {
    const live = await reader.newPage();
    for (const custom of [false, true]) {
      if (custom) {
        await saveSiteDesign(page.request, { ...design, css: "time.s-date { font: 15px monospace; }" });
        await publishSite(page.request);
      }
      await visit(live, "live", custom);
      await readOfflineSite(browser, page, info, async tab => visit(tab, "zip", custom));
    }
  } finally {
    await reader.close();
    await saveSiteDesign(page.request, design);
  }
});
