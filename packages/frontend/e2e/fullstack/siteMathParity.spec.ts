import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test("wide equations scroll to both ends in preview, scriptless space and offline ZIP", async ({ page, browser, makeSiteNote }, info) => {
  const row = Array.from({ length: 30 }, (_, i) => i + 1).join(" & ");
  const matrix = String.raw`\begin{bmatrix}${row} \\ ${row}\end{bmatrix}`;
  const note = await makeSiteNote(`Math${Date.now()}`, [
    "令 $x_1$ 為第一項。", "$$\nx_1 + x_2\n$$", "$$\n" + matrix + "\n$$", "行內矩陣 $" + matrix + "$。", "下一段。",
  ].join("\n\n"));
  const check = async (tab: Page, surface: "app" | "live" | "zip") => {
    const body = tab.locator(surface === "app" ? ".note-document .obsidian-preview" : "[data-space-reader] .s-article__body");
    await expect(body.locator(".katex-display")).toHaveCount(2);
    await expect(body.locator(".katex-html")).toHaveCount(4);
    await expect(body.locator(".katex-error")).toHaveCount(0);
    await tab.evaluate(() => document.fonts.ready.then(() => true));
    for (const width of surface === "app" ? [1280, 390] : [1280, 390, 320]) {
      await tab.setViewportSize({ width, height: 844 });
      const label = `${surface}-${width}`;
      await tab.screenshot({ path: info.outputPath(label + ".png") });
      const measure = await body.evaluate(root => {
        const blocks = root.querySelectorAll<HTMLElement>(".katex-display");
        const short = blocks[0];
        const parts = short.querySelectorAll(".katex-html > .base");
        const left = parts[0].getBoundingClientRect().left;
        const right = parts[parts.length - 1].getBoundingClientRect().right;
        const inline = root.querySelector(".katex")!;
        const prose = inline.closest("p")!;
        const frame = short.getBoundingClientRect();
        const style = getComputedStyle(short);
        const wide = [...root.querySelectorAll<HTMLElement>(".katex-html")].slice(2).map(html => {
          // A display formula scrolls itself; an inline one stays text and the paragraph that holds it scrolls.
          const scroller = html.closest<HTMLElement>(".katex-display") ?? html.closest<HTMLElement>("p")!;
          const content = html.querySelector(".base")!;
          scroller.scrollLeft = 0;
          const box = scroller.getBoundingClientRect();
          const start = content.getBoundingClientRect().left - box.left;
          scroller.scrollLeft = scroller.scrollWidth;
          const end = box.right - content.getBoundingClientRect().right;
          const travel = scroller.scrollLeft;
          return { width: box.width, travel, start, end, vertical: scroller.scrollHeight - scroller.clientHeight, overflow: getComputedStyle(scroller).overflowX };
        });
        return {
          bodyOverflow: root.scrollWidth - root.clientWidth,
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
          padding: [style.paddingTop, style.paddingBottom].map(value => parseFloat(value) / parseFloat(style.fontSize)),
          centerOffset: Math.abs(left + right - frame.left - frame.right) / 2,
          shortOverflow: short.scrollWidth - short.clientWidth,
          inlineLines: Math.round(prose.getBoundingClientRect().height / parseFloat(getComputedStyle(prose).lineHeight)),
          wide,
        };
      });
      await writeFile(info.outputPath(label + ".json"), JSON.stringify(measure, null, 2));
      await tab.screenshot({ path: info.outputPath(label + "-end.png") });
      await body.locator(".katex-display, .katex").evaluateAll(nodes => nodes.forEach(node => { node.scrollLeft = 0; }));
      expect.soft(measure.bodyOverflow, label).toBeLessThanOrEqual(1);
      expect.soft(measure.pageOverflow, label).toBeLessThanOrEqual(1);
      for (const padding of measure.padding) expect.soft(padding, label).toBeCloseTo(.25);
      expect.soft(measure.centerOffset, label).toBeLessThan(1);
      expect.soft(measure.shortOverflow, label).toBe(0);
      expect.soft(measure.inlineLines, label).toBe(1);
      for (const wide of measure.wide) {
        expect.soft(wide.vertical, label).toBeLessThanOrEqual(1);
        expect.soft(wide.overflow, label).toBe("auto");
        expect.soft(wide.travel, label).toBeGreaterThan(0);
        expect.soft(wide.start, label).toBeGreaterThanOrEqual(-1);
        expect.soft(wide.end, label).toBeGreaterThanOrEqual(-1);
      }
    }
  };
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  await check(page, "app");
  await page.setViewportSize({ width: 1280, height: 844 });
  await switchNoteView(page, "edit");
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    await tab.goto(new URL(`/site/${note.slug}`, page.url()).href);
    await check(tab, "live");
  } finally { await reader.close(); }
  await readOfflineSite(browser, page, info, async tab => {
    await tab.goto(pathToFileURL(info.outputPath(`offline/site/${note.slug}/index.html`)).href);
    await check(tab, "zip");
  });
});
