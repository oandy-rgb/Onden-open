import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { BASE, publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test("wrapped tasks keep the note preview's text column and nested lists keep its spacing in public and offline space articles", async ({ page, browser, makeSiteNote }, info) => {
  const note = await makeSiteNote(`Fieldwork${Date.now()}`, [
    "- [ ] 回到觀測站以後，確認所有記錄都有寫下日期、地點、氣溫和風向，再把儀器的讀值逐一填進表格，和同組夥伴核對本週的變化。",
    "- [x] 核對完成以後，把所有原始數據放回資料夾，再把表格寄給同組夥伴。",
    "- 保留原始資料", "",
    "1. 到站前", "   - 核對路線", "   - 檢查電池，確認記錄器和備用儀器都能使用。",
    "2. 到站後", "   1. 記錄時間", "   2. 讀取氣溫", "3. 收拾器材",
    "", "記下觀察結果。", "", "- [ ] 彙整報告", "", "附錄", "", "- 雨量表", "",
    "- [ ] 整理**數據**與[報告](https://example.org/)", "  - 子項", "",
    "1. [ ] 準備儀器", "2. [x] 清點",
  ].join("\n"));
  const measure = async (tab: Page, surface: "app" | "live" | "zip", width: number) => {
    await tab.setViewportSize({ width, height: 844 });
    const root = tab.locator(surface === "app" ? ".note-document .obsidian-preview" : "[data-space-reader] .s-article__body");
    const rows = root.locator("ul > .task-list-item");
    await expect(rows).toHaveCount(4);
    const boxes = root.getByRole("checkbox");
    await expect(boxes.first()).not.toBeChecked();
    await expect(boxes.nth(1)).toBeChecked();
    await expect(boxes.last()).toBeChecked();
    if (surface !== "app") {
      for (const box of await boxes.all()) await expect(box).toHaveAttribute("aria-readonly", "true");
    }
    const name = surface + "-" + width;
    await tab.screenshot({ path: info.outputPath(name + ".png") });
    // Compare marker columns in em so the published theme can keep its own body size.
    const rich = rows.last();
    const child = await rich.locator("ul").boundingBox();
    const link = await rich.locator("a").boundingBox();
    expect.soft(child!.y, name).toBeGreaterThanOrEqual(link!.y + link!.height);
    const ordered = root.locator("ol > .task-list-item");
    await expect(ordered).toHaveCount(2);
    expect.soft(await ordered.first().evaluate(el => getComputedStyle(el).display), name).toBe("list-item");
    const markers = await root.locator("ul > li").evaluateAll(items => items.map(item => {
      const start = item.parentElement!.getBoundingClientRect().left;
      const target = item.querySelector(".md-checkbox") ?? item;
      const offset = target.getBoundingClientRect().left - start;
      const style = getComputedStyle(item);
      return { marker: style.listStyleType, indent: +(offset / parseFloat(style.fontSize)).toFixed(2) };
    }));
    await writeFile(info.outputPath(name + "-markers.json"), JSON.stringify(markers));
    const task = { marker: "none", indent: 0.25 };
    const bullet = { marker: "disc", indent: 1.5 };
    // Mixed siblings, ordinary children of a numbered item, and two standalone lists.
    expect.soft(markers, name).toEqual([task, task, bullet, bullet, bullet, task, bullet, task, bullet]);
    const metrics = await rows.evaluateAll(items => items.slice(0, 3).map(item => {
      const box = item.querySelector(".md-checkbox")!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(item);
      range.setStartAfter(item.querySelector(".md-checkbox")!);
      const lines = Array.from(range.getClientRects()).filter(rect => rect.width > 0);
      return {
        gap: +(lines[0].left - box.right).toFixed(1),
        offsets: lines.map(rect => +(rect.left - lines[0].left).toFixed(1)),
        overflow: item.scrollWidth - item.clientWidth,
      };
    }));
    await writeFile(info.outputPath(name + ".json"), JSON.stringify(metrics, null, 2));
    expect(metrics[0].offsets.length).toBeGreaterThan(1);
    for (const row of metrics) {
      expect.soft(row.overflow, name).toBeLessThanOrEqual(1);
      for (const dx of row.offsets) expect.soft(Math.abs(dx), name).toBeLessThanOrEqual(1);
    }
    const outline = root.locator("ol").first();
    await expect(outline.locator("li")).toHaveCount(7);
    const spacing = await outline.evaluate(list => {
      const rows = Array.from(list.querySelectorAll("li"));
      const gaps = rows.slice(1).map((item, i) => {
        const previous = rows[i];
        // A parent includes its children, but its own label occupies just one line.
        // A leaf can wrap on a phone, so use its actual bottom.
        const box = previous.getBoundingClientRect();
        const end = previous.contains(item) ? box.top + parseFloat(getComputedStyle(previous).lineHeight) : box.bottom;
        return Math.round(item.getBoundingClientRect().top - end);
      });
      return {
        gaps,
        after: Math.round(list.nextElementSibling!.getBoundingClientRect().top - list.getBoundingClientRect().bottom),
        markers: rows.map(row => getComputedStyle(row).listStyleType),
      };
    });
    await writeFile(info.outputPath(name + "-list.json"), JSON.stringify(spacing));
    await outline.scrollIntoViewIfNeeded();
    await tab.screenshot({ path: info.outputPath(name + "-list.png") });
    if (surface === "app") {
      expect(spacing.gaps).toEqual([4, 4, 4, 4, 4, 4]);
      expect(spacing.after).toBe(12);
      expect(spacing.markers).toEqual(["decimal", "disc", "disc", "decimal", "decimal", "decimal", "decimal"]);
    }
    expect.soft(await outline.evaluate(el => el.scrollWidth - el.clientWidth), name).toBeLessThanOrEqual(1);
    return { taskGaps: metrics.map(m => m.gap), spacing };
  };
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  const reference = new Map<number, Awaited<ReturnType<typeof measure>>>();
  for (const width of [1280, 390, 320]) reference.set(width, await measure(page, "app", width));
  await page.setViewportSize({ width: 1280, height: 844 });
  await switchNoteView(page, "edit");
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    await tab.goto(new URL(`/site/${note.slug}`, BASE).href);
    for (const [width, gaps] of reference) expect.soft(await measure(tab, "live", width)).toEqual(gaps);
    await readOfflineSite(browser, page, info, async offline => {
      await offline.goto(pathToFileURL(info.outputPath(`offline/site/${note.slug}/index.html`)).href);
      for (const [width, gaps] of reference) expect.soft(await measure(offline, "zip", width)).toEqual(gaps);
    });
  } finally { await reader.close(); }
});
