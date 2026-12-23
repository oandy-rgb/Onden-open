import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { publishSomeHierarchy, test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test("space headings follow note preview on screen and in the scriptless offline copy", async ({ page, browser, makeSiteNote }, info) => {
  await publishSomeHierarchy(makeSiteNote);
  const note = await makeSiteNote(`Outline${Date.now()}`, [
    "## 重點", "# 第一章", "## 重點", "### 章節" + "Description".repeat(8), "#### 細節", "##### 摘錄", "###### 出處",
  ].map(title => title + "\n\n閱讀內容").concat("> [!note]\n> 複習摘要", "下一段").join("\n\n"));
  const title = `Course${Date.now()}`;
  const course = await makeSiteNote(title, [`## ${title}`, "# 第一章", `## ${title}`, `### ${title}`].join("\n\n"));
  const check = async (tab: Page, surface: "app" | "live" | "zip", width: number) => {
    await tab.setViewportSize({ width, height: 844 });
    const body = tab.locator(surface === "app" ? ".note-document .obsidian-preview" : "[data-space-reader] .s-article__body");
    const headings = body.locator("h1,h2,h3,h4,h5,h6");
    await expect(headings).toHaveCount(7);
    await expect(body.locator(".callout")).toHaveCSS("margin-block", "12px");
    const styles = await headings.evaluateAll(nodes => nodes.map(el => {
      const css = getComputedStyle(el);
      const size = parseFloat(css.fontSize);
      const ratio = (px: string, base = size) => +(parseFloat(px) / base).toFixed(3);
      return {
        tag: el.tagName, weight: css.fontWeight, size: ratio(css.fontSize, parseFloat(getComputedStyle(el.parentElement!).fontSize)),
        line: ratio(css.lineHeight), top: ratio(css.marginTop),
        bottom: ratio(css.marginBottom, /^H[456]$/.test(el.tagName) ? 1 : size),
        fits: el.scrollWidth <= el.clientWidth + 1,
      };
    }));
    const label = `${surface}-${width}`;
    await writeFile(info.outputPath(label + ".json"), JSON.stringify(styles, null, 2));
    await tab.screenshot({ path: info.outputPath(label + ".png"), fullPage: surface !== "app" });
    expect.soft(styles.every(style => style.fits), label).toBe(true);
    return styles;
  };
  const markers = async (tab: Page, surface: "app" | "live" | "zip", width: number) => {
    const outline = tab.locator(surface === "app" ? ".note-edge-outline" : ".s-space-contents .s-toc");
    const bars = outline.locator(".note-edge-bar");
    const sizes = await bars.evaluateAll(nodes => nodes.map(el => {
      const { width, height, top } = el.getBoundingClientRect();
      const link = el.closest("a");
      if (!link) return { width, height };
      const label = document.createRange();
      label.selectNodeContents(link);
      label.setStartAfter(el);
      const firstLine = label.getClientRects()[0];
      return { width, height, onFirstLine: !!firstLine && top >= firstLine.top && top + height <= firstLine.bottom };
    }));
    const label = `outline-${surface}-${width}`;
    await writeFile(info.outputPath(label + ".json"), JSON.stringify(sizes));
    expect.soft(await outline.evaluate(el => el.scrollWidth <= el.clientWidth + 1), label).toBe(true);
    if (surface !== "app") expect.soft(sizes.every(size => size.onFirstLine), label).toBe(true);
    return sizes.map(({ width, height }) => [width, height]);
  };
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  const preview = await check(page, "app", 1280);
  await expect(page.locator(".note-edge-outline")).toBeVisible();
  const appMarkers = await markers(page, "app", 1280);
  expect(appMarkers).toEqual([[12, 3], [18, 3], [12, 3], [8, 3]]);
  expect(preview.map(style => style.size)).toEqual([1.3, 1.65, 1.3, 1.15, 1, .9, .85]);
  expect(preview.slice(0, 4).map(({ top, bottom }) => [top, bottom])).toEqual([[0, .6], [1.3, .6], [1.3, .6], [1.3, .6]]);
  for (const width of [820, 390]) expect.soft(await check(page, "app", width)).toEqual(preview);
  await page.setViewportSize({ width: 1280, height: 844 });
  await switchNoteView(page, "edit");
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false } });
  await publishSite(page.request);
  const read = async (tab: Page, surface: "live" | "zip") => {
    await tab.goto(surface === "live" ? new URL(`/site/${note.slug}`, page.url()).href
      : pathToFileURL(info.outputPath(`offline/site/${note.slug}/index.html`)).href);
    for (const width of [1280, 820, 390, 320]) {
      expect.soft(await check(tab, surface, width), surface + width).toEqual(preview);
      const fold = tab.locator(".s-space-contents summary");
      if (await fold.isVisible()) await fold.click();
      expect.soft(await markers(tab, surface, width), surface + width).toEqual(appMarkers);
      await tab.screenshot({ path: info.outputPath(`markers-${surface}-${width}.png`) });
      if (await fold.isVisible()) await fold.click();
      expect.soft(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await tab.setViewportSize({ width: 1280, height: 844 });
    await expect(tab.locator(".s-toc a")).toHaveText(["重點", "第一章", "重點", "章節" + "Description".repeat(8)]);
    const links = tab.locator(".s-toc a");
    const firstBar = links.first().locator(".note-edge-bar");
    const plain = await firstBar.evaluate(el => getComputedStyle(el).backgroundColor);
    await links.first().hover();
    await expect(firstBar).not.toHaveCSS("background-color", plain);
    const accent = await firstBar.evaluate(el => getComputedStyle(el).backgroundColor);
    await tab.mouse.move(0, 0);
    await links.first().press("Tab");
    await expect(links.nth(1)).toBeFocused();
    await expect(links.nth(1).locator(".note-edge-bar")).toHaveCSS("background-color", accent);
    await expect(firstBar).toHaveCSS("background-color", plain);
    const ids = await tab.locator(".s-article__body h2").evaluateAll(nodes => nodes.map(node => node.id));
    expect(ids[1]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    await tab.locator(".s-toc").getByRole("link", { name: "重點", exact: true }).nth(1).click();
    expect(decodeURIComponent(new URL(tab.url()).hash)).toBe("#" + ids[1]);

    await tab.locator(".s-tree").getByRole("link", { name: title, exact: true }).click();
    await expect(links).toHaveText(["第一章", title, title]);
    const targets = await tab.locator(".s-article__body :is(h1,h2,h3)").evaluateAll(nodes => nodes.map(node => "#" + node.id));
    expect(new Set(targets).size).toBe(3);
    expect(await links.evaluateAll(nodes => nodes.map(node => node.getAttribute("href")))).toEqual(targets);
    for (const width of [1280, 390]) {
      await tab.setViewportSize({ width, height: 844 });
      if (width === 390) await tab.locator(".s-space-contents summary").click();
      await tab.screenshot({ path: info.outputPath(`outline-${surface}-${width}.png`) });
      for (const [i, target] of targets.entries()) {
        await links.nth(i).click();
        expect(decodeURIComponent(new URL(tab.url()).hash)).toBe(target);
        await expect(tab.locator(".s-article__body :target")).toHaveCount(1);
      }
    }
  };
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    await read(await reader.newPage(), "live");
  } finally {
    await reader.close();
  }
  await readOfflineSite(browser, page, info, tab => read(tab, "zip"));
});
