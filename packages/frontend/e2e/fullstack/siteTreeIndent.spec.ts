import { expect, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { BASE, phoneNotesHome, publishSite, ready, saveSiteDesign } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test.use({ hasTouch: true, singlePublishingSpace: true });

async function visitTreeCopies(browser: Browser, page: Page, info: TestInfo, visit: (tab: Page, source: "live" | "zip") => Promise<void>) {
  const reader = await browser.newContext({ javaScriptEnabled: false, hasTouch: true, storageState: { cookies: [], origins: [] } });
  try {
    await visit(await reader.newPage(), "live");
    await readOfflineSite(browser, page, info, async tab => visit(tab, "zip"));
  } finally { await reader.close(); }
}

for (const nested of [false, true]) test(nested
  ? "space trees match sidebar title indents through depth eight and keep deeper notes reachable"
  : "flat space trees keep the same sidebar title column without any branch arrows", async ({ page, browser, makeSiteNote }, info) => {
  const notes: { id: string; slug: string; title: string }[] = [];
  let parentId: string | undefined;
  const count = nested ? 11 : 2;
  for (let i = 0; i < count; i++) {
    const title = `第${i}節`;
    const note = await makeSiteNote(title, `內容 ${i}`, { parentId });
    notes.push({ ...note, title });
    if (nested) parentId = note.id;
  }
  const leaf = notes.at(-1)!;
  // Measure the first glyph's origin. Links and buttons have different hit areas.
  const column = (label: Locator) => label.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects()[0].left;
  });
  const record = async (tab: Page, surface: string, xs: number[]) => {
    const file = surface + "-" + tab.viewportSize()!.width;
    const indent = xs.map(x => x - xs[0]);
    await writeFile(info.outputPath(file + ".json"), JSON.stringify({ xs, indent }));
    await tab.screenshot({ path: info.outputPath(file + ".png") });
    return { xs, indent };
  };
  const app = async (width: number) => {
    await page.setViewportSize({ width, height: 920 });
    if (width === 390) await phoneNotesHome(page);
    else await ready(page, `/?view=notes&node=${leaf.id}`);
    const xs = [];
    for (const note of notes) {
      const row = page.locator(`.obsidian-sidebar [data-sb-id="${note.id}"]`);
      const label = row.locator(".sb-item-title").first();
      await expect(label).toHaveText(note.title);
      if (await row.getAttribute("data-sb-expanded") === "false") await row.locator(".obsidian-group-toggle").first().tap();
      xs.push(await column(label));
    }
    await page.locator(`.obsidian-sidebar [data-sb-id="${notes[0].id}"]`).evaluate(row => row.scrollIntoView({ block: "start" }));
    return record(page, "app", xs);
  };
  const desktop = await app(1280);
  const phone = await app(390);
  expect(phone).toEqual(desktop);
  expect(desktop.indent).toEqual(notes.map((_, i) => nested ? i * 16 : 0));
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const visit = async (tab: Page, source: "live" | "zip") => {
    await tab.goto(source === "live" ? new URL(`/site/${leaf.slug}`, BASE).href
      : pathToFileURL(info.outputPath(`offline/site/${leaf.slug}/index.html`)).href);
    const tree = tab.locator(".s-space-notes .s-tree");
    for (const width of [1280, 390, 320]) {
      await tab.setViewportSize({ width, height: 920 });
      if (width === 390) await tab.locator(".s-space-notes .s-space-fold summary").click();
      await expect(tree.locator("details[open]")).toHaveCount(nested ? 8 : 0);
      if (!nested) await expect(tree.locator("summary")).toHaveCount(0);
      const xs = [];
      for (const note of notes) {
        const link = tree.getByRole("link", { name: note.title, exact: true });
        await expect(link).toBeVisible();
        xs.push(await column(link));
      }
      const { indent } = await record(tab, source, xs);
      expect.soft(indent, source + width).toEqual(notes.map((_, i) => desktop.indent[Math.min(i, 8)]));
      expect.soft(xs[0]).toEqual(phone.xs[0]);
      const targets = await tree.locator("summary").evaluateAll(arrows => arrows.map(arrow => {
        const box = arrow.getBoundingClientRect();
        const title = arrow.parentElement!.previousElementSibling!.getBoundingClientRect();
        return { size: Math.min(box.width, box.height, title.width, title.height), overlap: box.right > title.left };
      }));
      for (const target of targets) {
        expect(target.size).toBeGreaterThanOrEqual(44);
        expect(target.overlap).toBe(false);
      }
      expect(await tree.evaluate(el => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBe(0);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    const previous = notes.at(-2)!;
    const link = tree.getByRole("link", { name: previous.title, exact: true });
    if (nested) await link.click();
    else {
      // The space left of a flat title must still open the article.
      const box = await link.boundingBox();
      expect(box!.x).toBe(12);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      await link.tap({ position: { x: 6, y: 22 } });
    }
    await expect(tab.locator("article h1")).toHaveText(previous.title);
  };
  await visitTreeCopies(browser, page, info, visit);
});

test("space tree type distinguishes branches from leaves even on the current article", async ({ page, browser, makeSiteNote }, info) => {
  const branch = await makeSiteNote("講義", "章節");
  const leaf = await makeSiteNote("線性代數", "向量", { parentId: branch.id });
  const titleStyle = (label: Locator) => label.evaluate(el => {
    const style = getComputedStyle(el);
    return { size: parseFloat(style.fontSize), weight: style.fontWeight, current: !!el.closest('.active, [aria-current="page"]') };
  });
  const row = (id: string) => page.locator(`.obsidian-sidebar [data-sb-id="${id}"]`);
  const measureApp = async (id: string, width: number) => {
    await page.setViewportSize({ width, height: 920 });
    if (width === 390) await phoneNotesHome(page);
    else {
      await ready(page, `/?view=notes&node=${id}`);
      await expect(row(id).locator(".obsidian-page-button").first()).toHaveClass(/\bactive\b/);
    }
    const group = row(branch.id);
    await expect(group).toBeVisible();
    if (await group.getAttribute("data-sb-expanded") === "false") await group.locator(".obsidian-group-toggle").first().tap();
    const child = row(leaf.id).locator(".sb-item-title");
    await expect(child).toBeVisible();
    const metrics = [await titleStyle(group.locator(".sb-item-title").first()), await titleStyle(child)];
    const file = width === 390 ? "app-390" : "app-1280-" + (id === branch.id ? "branch" : "leaf");
    await writeFile(info.outputPath(file + ".json"), JSON.stringify(metrics));
    await page.screenshot({ path: info.outputPath(file + ".png") });
    return metrics;
  };
  const currentLeaf = await measureApp(leaf.id, 1280);
  const currentBranch = await measureApp(branch.id, 1280);
  const phone = await measureApp(leaf.id, 390);
  expect(phone).toEqual([
    { size: 13, weight: "600", current: false },
    { size: 13, weight: "400", current: false },
  ]);
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const visit = async (tab: Page, source: "live" | "zip") => {
    await tab.goto(source === "live" ? new URL(`/site/${leaf.slug}`, BASE).href
      : pathToFileURL(info.outputPath(`offline/site/${leaf.slug}/index.html`)).href);
    const tree = tab.locator(".s-space-notes .s-tree");
    const parent = tree.getByRole("link", { name: "講義" });
    const child = tree.getByRole("link", { name: "線性代數" });
    for (const [article, expected] of [["leaf", currentLeaf], ["branch", currentBranch]] as const) {
      if (article === "branch") await parent.click();
      for (const width of [1280, 390, 320]) {
        await tab.setViewportSize({ width, height: 920 });
        if (width === 390) await tab.locator(".s-space-notes .s-space-fold summary").click();
        await expect(child).toBeVisible();
        for (const scale of [1, 1.25]) {
          await tab.evaluate(factor => { document.documentElement.style.fontSize = factor === 1 ? "" : "20px"; }, scale);
          const file = [source, width, article, scale].join("-");
          const metrics = [await titleStyle(parent), await titleStyle(child)];
          await writeFile(info.outputPath(file + ".json"), JSON.stringify(metrics));
          await tab.screenshot({ path: info.outputPath(file + ".png") });
          expect.soft(metrics, file).toEqual(expected.map(row => ({ ...row, size: row.size * scale })));
          for (const link of [parent, child]) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        }
      }
    }
  };
  await visitTreeCopies(browser, page, info, visit);
});
