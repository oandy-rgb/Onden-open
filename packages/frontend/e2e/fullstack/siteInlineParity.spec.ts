import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { BASE, publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";
import { readOfflineSite } from "./siteArchive";

test("space articles preserve highlights, corrections and inline code from note preview without scripts", async ({ page, browser, makeSiteNote }, info) => {
  const note = await makeSiteNote(`Review${Date.now()}`, [
    "考前筆記：<mark>先檢查索引</mark>，~~略過邊界~~ 改為 <u>確認長度</u>。",
    "取值前先呼叫 `checkIndex(i)`。",
    "長名稱也能換行：`" + "validation".repeat(10) + "`。",
    "```js\ncheckIndex(i);\n```",
  ].join("\n\n"));
  const check = async (tab: Page, surface: "app" | "live" | "zip", width: number, scheme: "light" | "dark") => {
    await tab.setViewportSize({ width, height: 844 });
    await tab.emulateMedia({ colorScheme: scheme });
    const root = tab.locator(surface === "app" ? ".note-document .obsidian-preview" : "[data-space-reader] .s-article__body");
    await expect(root.locator("mark")).toHaveText("先檢查索引");
    await expect(root.locator("del")).toHaveText("略過邊界");
    await expect(root.locator("u")).toHaveText("確認長度");
    await expect(root.locator("p code").first()).toHaveText("checkIndex(i)");
    await expect(root.locator("pre code")).toBeVisible();
    const label = `${surface}-${scheme}-${width}`;
    await tab.screenshot({ path: info.outputPath(label + ".png") });
    const metrics = await root.evaluate(body => {
      const css = (selector: string) => getComputedStyle(body.querySelector(selector)!);
      const mark = css("mark"), del = css("del"), code = css("p code"), prose = css("p");
      return {
        styles: {
          markPadding: mark.padding, markRadius: mark.borderRadius, markUsesInk: mark.color === prose.color,
          dimmed: del.color !== prose.color, strike: del.textDecorationLine, underline: css("u").textDecorationLine,
          codePadding: code.padding, codeRadius: code.borderRadius, codeBorder: code.borderTopWidth,
          codeScale: +(parseFloat(code.fontSize) / parseFloat(prose.fontSize)).toFixed(2),
          blockBorder: css("pre code").borderTopWidth,
        },
        colors: { mark: mark.backgroundColor, ink: mark.color, deleted: del.color, code: code.backgroundColor, line: code.borderTopColor },
        overflow: body.scrollWidth - body.clientWidth,
      };
    });
    await writeFile(info.outputPath(label + ".json"), JSON.stringify(metrics, null, 2));
    expect.soft(metrics.overflow, label).toBeLessThanOrEqual(1);
    return metrics;
  };
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  const preview = await check(page, "app", 1280, "light");
  expect.soft(preview.styles).toMatchObject({ dimmed: true, strike: "line-through", underline: "underline", markUsesInk: true, codeBorder: "1px", blockBorder: "0px" });
  expect.soft((await check(page, "app", 390, "light")).styles).toEqual(preview.styles);
  await page.setViewportSize({ width: 1280, height: 844 });
  await switchNoteView(page, "edit");
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const read = async (tab: Page, surface: "live" | "zip") => {
    await tab.goto(surface === "live" ? new URL(`/site/${note.slug}`, BASE).href
      : pathToFileURL(info.outputPath(`offline/site/${note.slug}/index.html`)).href);
    const light = await check(tab, surface, 1280, "light");
    const dark = await check(tab, surface, 390, "dark");
    const narrow = await check(tab, surface, 320, "light");
    for (const result of [light, dark, narrow]) expect.soft(result.styles, surface).toEqual(preview.styles);
    expect.soft(light.colors, surface).toEqual(preview.colors);
    expect.soft(narrow.colors).toEqual(light.colors);
    for (const key of Object.keys(light.colors) as (keyof typeof light.colors)[]) {
      expect.soft(dark.colors[key], surface + " " + key).not.toEqual(light.colors[key]);
    }
    return { light, dark, narrow };
  };
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    const live = await read(await reader.newPage(), "live");
    await readOfflineSite(browser, page, info, async tab => { expect(await read(tab, "zip")).toEqual(live); });
  } finally { await reader.close(); }
});

test("author colors still override space emphasis in public and offline articles", async ({ page, browser, makeSiteNote }, info) => {
  const note = await makeSiteNote(`Custom${Date.now()}`, "自訂 <mark>重點</mark>、~~舊用法~~ 與 `format()`。");
  const design = { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } };
  const css = "mark { background: #345678; color: #fff; } del { color: #123456; } .s-article__body p code { background: #defabc; }";
  await saveSiteDesign(page.request, { ...design, css });
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  const check = async (tab: Page) => {
    const body = tab.locator("[data-space-reader] .s-article__body");
    await expect(body.locator("mark")).toHaveCSS("background-color", "rgb(52, 86, 120)");
    await expect(body.locator("mark")).toHaveCSS("color", "rgb(255, 255, 255)");
    await expect(body.locator("del")).toHaveCSS("color", "rgb(18, 52, 86)");
    await expect(body.locator("code")).toHaveCSS("background-color", "rgb(222, 250, 188)");
  };
  try {
    await publishSite(page.request);
    const tab = await reader.newPage();
    await tab.goto(new URL(`/site/${note.slug}`, BASE).href);
    await check(tab);
    await readOfflineSite(browser, page, info, async offline => {
      await offline.goto(pathToFileURL(info.outputPath(`offline/site/${note.slug}/index.html`)).href);
      await check(offline);
    });
  } finally {
    await reader.close();
    await saveSiteDesign(page.request, design);
  }
});
