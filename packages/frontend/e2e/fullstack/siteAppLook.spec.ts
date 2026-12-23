import { expect, type Page } from "@playwright/test";
import JSZip from "jszip";
import { test } from "./siteFixture";
import { hostDefaultDesign, hostSiteLook } from "./hostContract";
import { publishSite, saveSiteDesign, tagNote } from "./helpers";

// The site's colours and note font (design.app_look), frozen with the edition, on the live
// pages and in the download; without JavaScript.
const drawn = (tab: Page) => tab.evaluate(() => {
  const css = (selector: string) => getComputedStyle(document.querySelector(selector)!);
  return {
    page: css(".site-scope").backgroundColor,
    text: css(".s-article__body").fontFamily.split(",")[0]!.replace(/"/g, ""),
    current: css(".s-tree a[aria-current=page]").backgroundColor,
    header: document.querySelector(".s-frame-header")!.getBoundingClientRect().height,
  };
});
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

test("a published page and its download wear the publisher's colours and note font", async ({ page, browser, makeSiteNote }) => {
  const { look, light, dark, fallback } = hostSiteLook();
  const note = await makeSiteNote(`Look${Date.now()}`, "內文一段。");
  // A child, so the site has a note tree.
  await makeSiteNote(`Look child ${Date.now()}`, "子筆記。", { parentId: note.id });
  await tagNote(page.request, note.id, `標籤${Date.now()}`);
  // Saved on the site: the shared stack has been published before, so a look sent with the publish would not be taken.
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), app_look: look });
  await publishSite(page.request);
  const live = new URL(`/site/${note.slug}`, (await page.request.get("/site/")).url()).href;
  const download = await page.request.get("/api/export-static");
  expect(download.status()).toBe(200);
  const zip = await JSZip.loadAsync(await download.body());

  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    await reader.route("https://copy.invalid/**", async (route) => {
      const file = zip.file(decodeURIComponent(new URL(route.request().url()).pathname.slice(1)));
      if (!file) return route.fulfill({ status: 404 });
      const contentType = file.name.endsWith(".html") ? "text/html; charset=utf-8" : file.name.endsWith(".css") ? "text/css" : "application/octet-stream";
      await route.fulfill({ contentType, body: await file.async("nodebuffer") });
    });
    const tab = await reader.newPage();
    for (const url of [live, `https://copy.invalid/site/${note.slug}/index.html`]) {
      for (const width of [1280, 390]) {
        await tab.setViewportSize({ width, height: 844 });
        await tab.goto(url);
        const seen = await drawn(tab);
        expect(seen, `${url} at ${width}`).toMatchObject({ page: rgb(light.bg), text: "Noto Sans TC Variable" });
        if (width === 1280) expect(seen.current).toBe(rgb(light.selected));
        expect(seen.header, "one row, as the app's top bar").toBeLessThanOrEqual(50);
        await expect(tab.locator(".s-space-tags a")).toHaveCount(1);
      }
      await tab.emulateMedia({ colorScheme: "dark" });
      await tab.reload();
      expect((await drawn(tab)).page).toBe(rgb(dark.bg));
      await tab.emulateMedia({ colorScheme: "light" });
    }
    // The face is in the copy: the download needs no other host for it.
    expect(Object.keys(zip.files).some((name) => /noto-sans-tc.*\.woff2$/.test(name))).toBe(true);
    expect(Object.keys(zip.files).some((name) => /noto-serif-tc.*\.woff2$/.test(name))).toBe(false);
  } finally {
    await reader.close();
    // The site keeps its look: leave the shared site as other specs expect it.
    await saveSiteDesign(page.request, { ...hostDefaultDesign(), app_look: fallback });
    await publishSite(page.request);
    await saveSiteDesign(page.request, hostDefaultDesign());
  }
});
