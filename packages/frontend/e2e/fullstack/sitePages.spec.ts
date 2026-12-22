import { pathToFileURL } from "node:url";
import { downloadSite, readOfflineSite } from "./siteArchive";
import { test } from "./siteFixture";
import { expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import JSZip from "jszip";
import { hostDefaultDesign } from "./hostContract";
import { BASE, keepOffSite, markPublished, publishSite, requireAdmin, saveSiteDesign, searchPublishedSite, siteDesign, tagNote, H, PAGE, PNG_1X1_B64, ready, switchNoteView } from "./helpers";

// The published site's pages (docs/architecture/proposals/publish-redesign-2026-10-24.md
// §3, §4, §6): the home page is the owner's design rendered on the server, every
// published note has an article page, every tag the site shows has a tag page,
// and the header search is the only client JavaScript. Assertions read the
// SERVED HTML (what a reader or crawler receives before any script runs), and the
// browser only where layout or the search island is the point.

// The page's own controls, which do something on the page and go nowhere: the header search's open and close (a popover
// since #1928, SiteFrames.tsx) and the reader's light/dark switch (foot box). Any other <button> in the served HTML would be
// navigation through a button.
const navigatingButtons = (html: string) =>
  (html.match(/<button[^>]*>/g) ?? []).filter((tag) => !/class="[^"]*\bs-(search__open|search__close|scheme)\b/.test(tag));

/** The tag page the served site has for a tag name, from the design `/api/site` carries. */
async function tagPageOf(request: APIRequestContext, name: string): Promise<{ slug: string; rows: Array<{ slug: string; title: string }> } | undefined> {
  const site = await (await request.get("/api/site")).json();
  const pages = Object.values(site.payload?.presentation?.design?.tag_pages ?? {}) as Array<{ name: string; slug: string; rows: Array<{ slug: string; title: string }> }>;
  return pages.find((p) => p.name === name);
}

const html = async (request: APIRequestContext, path: string) => (await request.get(path)).text();

/** The row button's name carries the edition's date (so a screen reader can tell rows apart); the dialog's confirm button is the bare label. */
const deletion = { name: /^(Delete edition|刪除這一版).+/ };
/** Any button that starts with the label, with or without a date: the live row must have none of them. */
const anyDeletion = { name: /^(Delete edition|刪除這一版)/ };
const confirmDeletion = { name: /^(Delete edition|刪除這一版)$/ };

async function openPublishLog(page: Page) {
  await page.setViewportSize({ width: 1400, height: 900 });
  await ready(page, "/?view=website");
  await page.locator(".ss-advanced > summary").click();
  await page.getByRole("button", { name: /^(Old home page canvas|舊的首頁畫布)$/ }).click();
  const rows = page.locator(".tl-publish-row");
  await expect(rows.nth(1)).toBeVisible();
  await expect(rows.first().getByRole("button", anyDeletion)).toHaveCount(0);
  return rows;
}

async function confirmRemoval(page: Page, editionId: string) {
  const [removed, refreshed] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith(`/api/snapshots/${editionId}/remove`) && r.request().method() === "POST"),
    page.waitForResponse(r => r.url().endsWith("/api/snapshots") && r.request().method() === "GET"),
    page.getByRole("alertdialog").getByRole("button", confirmDeletion).click(),
  ]);
  // A full log can replace the deleted row with the next older edition.
  const snapshots = await refreshed.json() as Array<{ id: string }>;
  const ids = snapshots.map(row => row.id);
  expect(ids).not.toContain(editionId);
  await expect(page.locator(".tl-publish-row")).toHaveCount(ids.length);
  return { removed, ids };
}

test("a stale publish log drops the missing edition when another tab deleted it first", async ({ page, context }, info) => {
  test.setTimeout(90_000);
  await publishSite(page.request);
  const previous = await (await page.request.get("/api/site")).json();
  await publishSite(page.request);
  const live = await (await page.request.get("/api/site")).json();
  expect(live.id).not.toBe(previous.id);

  const rows = await openPublishLog(page);
  const other = await context.newPage();
  const stale = await openPublishLog(other);
  await stale.nth(1).getByRole("button", deletion).click();
  await expect(other.getByRole("alertdialog")).toBeVisible();
  await rows.nth(1).getByRole("button", deletion).click();
  const { removed, ids } = await confirmRemoval(page, previous.id);
  expect(removed.status()).toBe(200);
  expect(ids[0]).toBe(live.id);

  const writes: string[] = [];
  other.on("request", r => {
    if (r.method() === "POST" && r.url().includes("/api/snapshots/")) writes.push(new URL(r.url()).pathname);
  });
  const second = await confirmRemoval(other, previous.id);
  expect(second.removed.status()).toBe(404);
  expect(await second.removed.json()).toMatchObject({ error: "snapshot_missing" });
  await expect(other.getByText(/This edition is no longer available|找不到這一版/)).toBeVisible();
  expect(second.ids).toEqual(ids);
  await expect(stale).toHaveText(await rows.allTextContents());
  await other.screenshot({ path: info.outputPath("missing-edition.png") });
  await expect(stale.first().getByRole("button", anyDeletion)).toHaveCount(0);
  expect(writes).toEqual([`/api/snapshots/${previous.id}/remove`]);
  expect((await (await page.request.get("/api/site")).json()).id).toBe(live.id);
});

// Delete the edition immediately before the live one. Check the actual selection even
// when two releases have identical dates and note counts in the studio.
async function removePreviousEdition(page: Page, editionId: string) {
  const rows = await openPublishLog(page);
  const count = await rows.count();
  const dialog = page.getByRole("alertdialog");
  await rows.nth(1).getByRole("button", deletion).click();
  await dialog.getByRole("button", { name: /^(Cancel|取消)$/ }).click();
  await expect(rows).toHaveCount(count);
  await rows.nth(1).getByRole("button", deletion).click();
  expect((await confirmRemoval(page, editionId)).removed.status()).toBe(200);
}

async function serveZip(reader: BrowserContext, zip: JSZip, mounts = ["/"]) {
  // No fallback to the running SSR server, its search or its API.
  await reader.route("**/*", async route => {
    const url = new URL(route.request().url());
    const mount = mounts.find(path => url.pathname.startsWith(path));
    const file = url.origin === "https://copy.invalid" && mount && zip.file(decodeURIComponent(url.pathname.slice(mount.length)));
    if (!file) return route.fulfill({ status: 404 });
    const contentType = file.name.endsWith(".html") ? "text/html; charset=utf-8" : file.name.endsWith(".css") ? "text/css" : file.name.endsWith(".js") ? "text/javascript" : "application/octet-stream";
    await route.fulfill({ contentType, body: await file.async("nodebuffer") });
  });
}

test("space graph and article neighbors follow public links and withdrawals without scripts on the site and in its ZIP", async ({ page, browser, makeSiteNote }, info) => {
  const request = page.request;
  const stamp = Date.now();
  const a = `Course${stamp}`, b = `ChapterOnVirtualMemoryAndPageReplacement${stamp}`, c = `Exercise${stamp}`;
  const isolated = `Independent${stamp}`, hidden = `Private${stamp}`;
  await makeSiteNote(c, "Exercises");
  await makeSiteNote(hidden, `See [[${b}]]`, { privateNote: true });
  const chapter = await makeSiteNote(b, `See [[${c}]] and [[${hidden}]]`);
  await makeSiteNote(a, `Read [[${b}]] and [[${c}]]`);
  await makeSiteNote(isolated, "No references");
  const graphPath = "/site/links/graph/";
  const design = hostDefaultDesign();
  await saveSiteDesign(request, design);
  await publishSite(request);
  expect((await request.get(graphPath)).status()).toBe(404);
  expect(await html(request, "/site/")).not.toContain(graphPath);
  expect(await html(request, "/site/static-pages.json")).not.toContain(graphPath);
  expect(await html(request, "/site/sitemap.xml")).not.toContain(graphPath);
  await saveSiteDesign(request, { ...design, reading: { cover: true, preview: true, space: true } });
  await publishSite(request);
  expect(await html(request, "/site/sitemap.xml")).toContain(graphPath);
  const edition = await (await request.get("/api/site")).json();
  const exercise = edition.payload.nodes.find((n: { title: string }) => n.title === c);
  const live = (await request.get("/site/")).url();

  for (const withdrawn of [false, true]) {
    if (withdrawn) await keepOffSite(request, chapter.id);
    const download = await request.get("/api/export-static");
    expect(download.status()).toBe(200);
    const zip = await JSZip.loadAsync(await download.body());
    expect(zip.file("site/links/graph/index.html")).toBeTruthy();
    for (const copy of [false, true]) {
      const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
      try {
        if (copy) await serveZip(reader, zip);
        const tab = await reader.newPage();
        const home = copy ? "https://copy.invalid/site/index.html" : live;
        const graphUrl = new URL(graphPath + (copy ? "index.html" : ""), home).href;
        const graph = tab.locator('[data-frame="graph"]');
        const rows = graph.locator(".s-graph-row");
        const neighbors = tab.locator("details.s-neighbors");
        for (const width of [320, 1280]) {
          const capture = async (view: string) => {
            const name = `${view}-${copy ? "zip" : "live"}-${withdrawn ? "withdrawn" : "published"}-${width}`;
            await tab.screenshot({ path: info.outputPath(name + ".png"), fullPage: true });
            expect.soft(await tab.evaluate(() => document.documentElement.scrollWidth), name).toBeLessThanOrEqual(width);
          };
          await tab.setViewportSize({ width, height: 844 });
          await tab.goto(home);
          await tab.locator('header nav a[href*="links/graph"]').click();
          await expect(tab).toHaveURL(graphUrl);
          await expect(graph).toBeVisible();
          await expect(graph).not.toContainText(hidden);
          const links = await rows.evaluateAll(items => items.map(item =>
            Array.from(item.querySelectorAll("a"), link => link.textContent!.trim())));
          const ours = links.filter(row => row[0]?.includes(String(stamp)));
          expect(ours.sort()).toEqual((withdrawn ? [[a, c], [c], [isolated]] : [[a, b, c], [b, c], [c], [isolated]]).sort());
          await capture("graph");
          if (withdrawn) {
            await expect(graph).not.toContainText(b);
            await graph.getByRole("link", { name: a, exact: true }).click();
            await expect(tab.locator("article h1")).toHaveText(a);
            await expect(neighbors.locator("a", { hasText: b })).toHaveCount(0);
            continue;
          }
          await rows.filter({ hasText: a }).getByRole("link", { name: b, exact: true }).click();
          await expect(tab.locator("article h1")).toHaveText(b);
          const summary = neighbors.locator(":scope > summary");
          if (!(await neighbors.evaluate(el => el.hasAttribute("open")))) await summary.click();
          await expect(neighbors.locator(".s-incoming a")).toHaveText([a]);
          await expect(neighbors.locator(".s-outgoing a")).toHaveText([c]);
          await expect(neighbors).not.toContainText(hidden);
          await capture("neighbors");
          await neighbors.locator("a.s-whole-graph").click();
          await expect(tab).toHaveURL(graphUrl);
          await expect(graph).toBeVisible();
        }
      } finally { await reader.close(); }
    }
  }
  await saveSiteDesign(request, design);
  await publishSite(request);
  expect((await request.get(graphPath)).status()).toBe(404);
  const past = await html(request, `/site/history/${edition.id}/${exercise.slug}/`);
  expect(past).toContain("Exercises");
  expect(past).not.toContain(graphPath);
  expect(past).not.toContain("s-neighbors");
});

test("long public topics and article titles wrap in the garden, code scrolls locally", async ({ page, makeSiteNote }, info) => {
  const stamp = Date.now();
  const topic = `OperatingSystemsAndMemoryManagement${stamp}`;
  const title = `LectureNotesOnDemandPagingAndPageReplacement${stamp}`;
  const code = "0123456789abcdef".repeat(12);
  const url = `https://example.org/${"chapter".repeat(14)}`;
  const note = await makeSiteNote(title, [
    "## 記憶體分頁", `[${url}](${url})`, "```text\n" + code + "\n```",
    "多頁講義的內文。\n\n".repeat(30), "最後一段。",
  ].join("\n\n"));
  await tagNote(page.request, note.id, topic);
  const design = hostDefaultDesign();
  await saveSiteDesign(page.request, { ...design, boxes: { ...design.boxes,
    "home.hero": null, "home.list": [{ widget: "topics", variant: "list" }, { widget: "topics", variant: "chips" }],
    "note.meta": { widget: "meta", variant: "tags" },
  } });
  await publishSite(page.request);
  for (const width of [390, 320, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const checkWidth = async (name: string) => {
      await page.screenshot({ path: info.outputPath(`garden-${name}-${width}.png`) });
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), `${name} at ${width}`).toBeLessThanOrEqual(width);
    };
    await page.goto("/site/");
    const links = page.locator(".s-topics a", { hasText: topic });
    await expect(links).toHaveCount(2);
    await expect(page.locator("[data-space-reader]")).toHaveCount(0);
    await checkWidth("topics");
    const counts = page.locator(".s-topics li").filter({ hasText: topic }).locator(".s-count");
    await expect(counts).toHaveCount(2);
    for (const count of await counts.all()) await expect.soft(count).toBeInViewport({ ratio: 1 });
    await links.last().click();
    await expect(page.locator(".s-tag__title")).toHaveText(topic);
    await checkWidth("tag");
    await page.getByRole("link", { name: title, exact: true }).click();
    await expect(page.locator("article h1")).toHaveText(title);
    await expect(page.locator(".s-article__tags a", { hasText: topic })).toBeVisible();
    await expect(page.locator("article a", { hasText: url })).toHaveAttribute("href", url);
    const pre = page.locator("article pre");
    await expect(pre).toContainText(code);
    await checkWidth("article");
    const scrollsLocally = await pre.evaluate(el => [el, ...el.querySelectorAll("code")].some(node => {
      if (!["auto", "scroll"].includes(getComputedStyle(node).overflowX)) return false;
      node.scrollLeft = node.scrollWidth;
      return node.scrollLeft > 0;
    }));
    expect.soft(scrollsLocally).toBe(true);
    const end = page.getByText("最後一段。", { exact: true });
    await end.scrollIntoViewIfNeeded();
    await expect(end).toBeInViewport();
  }
});

test("Onden space layout: the studio, the public note and the scriptless download share a tree and working headings", async ({ page, browser, makeSiteNote }, info) => {
  const stamp = Date.now();
  const request = page.request;
  const title = `Lecture${stamp}`;
  const other = `Reading${stamp}`;
  const hidden = `Unpublished${stamp}`;
  const home = await makeSiteNote(`Garden${stamp}`, `Read [[${title}]]`);
  const chapter = await makeSiteNote(title, "## Paging\n\nStart\n\n## Frames\n\n" + "Page table.\n\n".repeat(40) + "## Faults\n\nDone", { parentId: home.id });
  const next = await makeSiteNote(other, "See the next chapter. 記憶體分頁");
  const privateNote = await makeSiteNote(hidden, "Private 記憶體分頁", { privateNote: true });
  const topic = `OperatingSystemsAndMemoryManagement${stamp}`;
  for (const member of [chapter, next, privateNote]) await tagNote(request, member.id, topic);
  const design = hostDefaultDesign();
  await saveSiteDesign(request, design);
  await publishSite(request, { home_node_id: home.id });
  // The same public list before the owner opts in. This is also the layout
  // of sites saved before the reading switch existed.
  await page.goto("/site/");
  await expect(page.locator('[data-frame="home"]')).toContainText(title);
  await expect(page.locator("[data-space-reader]")).toHaveCount(0);
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await page.screenshot({ path: info.outputPath(`garden-home-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await ready(page, "/?view=website");
  await page.locator('.ss-bar [data-value="note"]').click();
  await page.getByRole("combobox", { name: "Note to preview" }).selectOption(chapter.id);
  const toggle = page.getByRole("switch", { name: /Onden space layout|Onden 空間版面/ });
  await expect(toggle).not.toBeChecked();
  const preview = page.locator(".ss-frame [data-space-reader]");
  await toggle.click();
  await expect(preview.locator(".s-tree [aria-current=page]")).toHaveText(title);
  await expect(preview.locator(".s-toc")).toContainText("Paging");
  const stored = async () => (await (await request.get("/api/workspace/config")).json()).chrome;
  await expect.poll(async () => (await stored()).reading.space).toBe(true);
  expect((await stored()).boxes).toEqual(design.boxes);
  await publishSite(request, { home_node_id: home.id });
  const tag = await tagPageOf(request, topic);
  expect(tag?.rows.map(row => row.title).sort()).toEqual([title, other].sort());
  const live = await request.get(`/site/${chapter.slug}`);
  expect(live.status()).toBe(200);
  const html = await live.text();
  expect(html).toContain("data-space-reader");
  expect(html).toContain(`href="/site/tag/${tag!.slug}/"`);
  expect(html).not.toContain(hidden);
  const download = await request.get("/api/export-static");
  expect(download.status()).toBe(200);
  const zip = await JSZip.loadAsync(await download.body());
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    await serveZip(reader, zip);
    const tab = await reader.newPage();
    for (const width of [1440, 768, 390, 320]) {
      await tab.setViewportSize({ width, height: 844 });
      await tab.goto("https://copy.invalid/site/index.html");
      const tree = tab.locator(".s-tree");
      const index = tab.locator('[data-frame="home"]');
      await expect(index.locator(".s-intro__title")).toHaveText(`Garden${stamp}`);
      await expect(tab.locator("main")).not.toContainText(hidden);
      await expect(tab.locator(".s-search__open")).toBeHidden();
      await expect(tree).toHaveCount(1);
      if (width < 960) await expect(tree).toBeHidden();
      else await expect(tree).toBeVisible();
      const topicLink = index.locator(".s-topics a", { hasText: topic });
      expect((await topicLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await tab.screenshot({ path: info.outputPath(`space-home-${width}.png`) });
      // Larger browser default text must resize the navigation and headings
      // without changing the published theme's own prose scale.
      const heading = index.locator(".s-intro__title");
      const brand = tab.locator(".s-frame-brand");
      const headingPx = width < 960 ? 24 : 32;
      await expect(heading).toHaveCSS("font-size", headingPx + "px");
      await expect(brand).toHaveCSS("font-size", "17px");
      const base = await index.evaluate(el => getComputedStyle(el).fontSize);
      await tab.evaluate(() => { document.documentElement.style.fontSize = "20px"; });
      await expect(index).toHaveCSS("font-size", base);
      await expect(heading).toHaveCSS("font-size", headingPx * 1.25 + "px");
      await expect(brand).toHaveCSS("font-size", "21.25px");
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await tab.screenshot({ path: info.outputPath(`space-larger-${width}.png`) });
      await tab.evaluate(() => document.documentElement.style.removeProperty("font-size"));
      const notesToggle = tab.locator(".s-space-notes > .s-space-fold summary");
      const branch = tree.locator(`summary[aria-label="Garden${stamp}"]`);
      const child = tree.locator("a", { hasText: title });
      if (width < 960) await notesToggle.click();
      await expect(child).toBeHidden();
      await branch.press("Enter");
      await expect(child).toBeVisible();
      await child.click();
      await expect(tab.locator("article h1")).toHaveText(title);
      if (width < 960) await notesToggle.click();
      await expect(child).toBeVisible();
      await expect(child).toHaveAttribute("aria-current", "page");
      const hit = await branch.boundingBox();
      expect(Math.min(hit!.height, hit!.width)).toBe(width < 960 ? 44 : 38);
      const titleSize = await tab.locator("article h1").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
      expect(titleSize).toBe(width < 960 ? 24 : 38);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await tab.screenshot({ path: info.outputPath(`space-tree-${width}.png`) });
      await branch.click();
      await expect(child).toBeHidden();
      await tree.getByRole("link", { name: `Garden${stamp}`, exact: true }).click();
      await expect(tab.locator("article h1")).toHaveText(`Garden${stamp}`);
      await tab.locator(".s-frame-brand").click();
      await topicLink.click();
      await expect(tab.locator(".s-tag__title")).toHaveText(topic);
      await tab.locator(".s-frame-brand").click();
      await index.locator(".s-intro__title a").click();
      await expect(tab.locator("article h1")).toHaveText(`Garden${stamp}`);
      await tab.locator(`.s-article__body a[data-note="${chapter.id}"]`).click();
      await expect(tab.locator("article h1")).toHaveText(title);
      await tab.locator(".s-frame-brand").click();
      await tab.locator('nav a[href*="updates/recent"]').click();
      const recent = tab.locator('[data-frame="recent"]');
      await expect(tree).toHaveCount(1);
      await expect(recent).not.toContainText(hidden);
      await expect(recent).not.toContainText(`Garden${stamp}`);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await recent.getByRole("link", { name: title, exact: true }).click();
      const toc = tab.locator(".s-toc");
      await expect(tab.locator("article h1")).toHaveText(title);
      await expect(tree).not.toContainText(hidden);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await tab.screenshot({ path: info.outputPath(`space-${width}.png`) });
      const shortcut = tab.locator(".s-article__tags a", { hasText: topic });
      expect((await shortcut.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await shortcut.click();
      await expect(tab.locator(".s-tag__title")).toHaveText(topic);
      await expect(tab.locator("main")).not.toContainText(hidden);
      await expect(tab.locator(".s-space-contents")).toHaveCount(0);
      if (width < 960) {
        await expect(tree).toBeHidden();
        await notesToggle.press("Enter");
      }
      await expect(tree).toBeVisible();
      if (width < 960) await notesToggle.click();
      const list = tab.locator(".s-w--tagnotes");
      await expect(list).toContainText(other);
      expect((await tab.locator(".s-w--tagfeed a").boundingBox())!.height).toBeGreaterThanOrEqual(44);
      const back = list.getByRole("link", { name: title, exact: true });
      expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await tab.screenshot({ path: info.outputPath(`space-tag-${width}.png`) });
      await back.click();
      await expect(tab.locator("article h1")).toHaveText(title);
      if (width < 960) {
        await expect(tree).toBeHidden();
        await expect(toc).toBeHidden();
        await tab.locator(".s-space-contents summary").press("Enter");
      } else {
        await expect(tree).toBeVisible();
        const body = await tab.locator("article").boundingBox();
        expect((await tree.boundingBox())!.x).toBeLessThan(body!.x);
        expect((await toc.boundingBox())!.x).toBeGreaterThan(body!.x + body!.width);
      }
      await toc.getByRole("link", { name: "Faults" }).click();
      await expect(tab.locator("article :target")).toHaveText("Faults");
      await expect(tab.locator("article :target")).toBeInViewport();
      if (width < 960) await notesToggle.click();
      await expect(tree.locator("[aria-current=page]")).toHaveText(title);
      await tree.getByRole("link", { name: other, exact: true }).click();
      await expect(tab.locator("article h1")).toHaveText(other);
      await expect(tab.locator(".s-space-contents")).toHaveCount(0);
    }
  } finally { await reader.close(); }
  const tablet = await browser.newContext({
    javaScriptEnabled: false, hasTouch: true, viewport: { width: 1204, height: 844 }, storageState: { cookies: [], origins: [] },
  });
  try {
    await serveZip(tablet, zip);
    const tab = await tablet.newPage();
    await tab.goto("https://copy.invalid/site/index.html");
    const tree = tab.locator(".s-tree");
    const arrow = tree.locator(`summary[aria-label="Garden${stamp}"]`);
    await arrow.tap();
    const child = tree.getByRole("link", { name: title, exact: true });
    await child.tap();
    await expect(tab.locator("article h1")).toHaveText(title);
    for (const target of [arrow, child, tree.getByRole("link", { name: `Garden${stamp}`, exact: true }), tab.locator(".s-toc a").first()]) {
      const box = await target.boundingBox();
      expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
    }
    await tab.screenshot({ path: info.outputPath("space-tree-touch-1204.png") });
    await arrow.tap();
    await expect(child).toBeHidden();
  } finally { await tablet.close(); }
  // Reuse this release for the scripted copies. These share a host but not a site.
  const copies = await browser.newContext({ hasTouch: true, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await copies.newPage();
    const tree = tab.locator(".s-space-notes .s-tree");
    const arrow = tree.locator(`summary[aria-label="Garden${stamp}"]`);
    const childLink = tree.getByRole("link", { name: title, exact: true });
    await serveZip(copies, zip, ["/one/", "/two/"]);
    const first = "https://copy.invalid/one/site/index.html";
    await tab.goto(first);
    await arrow.tap();
    await tab.goto("https://copy.invalid/two/site/index.html");
    await expect(arrow).toBeVisible();
    await expect(childLink).toBeHidden();
    await tab.goto(first);
    await expect(childLink).toBeVisible();
    await tab.setViewportSize({ width: 390, height: 844 });
    await tab.reload();
    await expect(tree).toBeHidden();
    await tab.locator(".s-space-notes > .s-space-fold summary").tap();
    await expect(childLink).toBeVisible();
    await tab.screenshot({ path: info.outputPath("remembered-copy-390.png") });

    const errors: string[] = [];
    tab.on("pageerror", e => errors.push(e.message));
    await tab.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new Error("storage blocked"); } }));
    await tab.reload();
    await tab.locator(".s-space-notes > .s-space-fold summary").tap();
    await expect(childLink).toBeHidden();
    await arrow.tap();
    await childLink.tap();
    await expect(tab.locator("article h1")).toHaveText(title);
    expect(errors).toEqual([]);
  } finally { await copies.close(); }
  // The same home page enhances its navigation with the existing search when script is on.
  const visitor = await browser.newPage({ baseURL: new URL(live.url()).origin, storageState: { cookies: [], origins: [] } });
  try {
    await searchPublishedSite(visitor, "/site/", "記憶體分頁", other);
    await expect(visitor.locator(".s-search__hit", { hasText: hidden })).toHaveCount(0);
    await visitor.locator(".s-search__hit", { hasText: other }).click();
    await expect(visitor.locator("article h1")).toHaveText(other);
  } finally { await visitor.close(); }
  await toggle.click();
  await expect(preview).toHaveCount(0);
  await expect.poll(async () => !!(await stored()).reading.space).toBe(false);
  expect((await stored()).boxes).toEqual(design.boxes);
});

// Compare the rendered palette, including a highlighted token, without
// pinning the test to today's RGB values.
async function codePalette(page: Page) {
  return page.locator("[data-space-reader] pre code.hljs").evaluate(code => {
    const style = getComputedStyle(code);
    return [style.backgroundColor, style.color, getComputedStyle(code.querySelector(".hljs-keyword")!).color];
  });
}

test("scriptless space articles keep the app preview's tasks, quote, table and code", async ({ page, browser, makeSiteNote }, info) => {
  const title = `Lab${Date.now()}`;
  const code = "if (index < length) {\n  read(index);\n}";
  const columns = Array.from({ length: 16 }, (_, i) => String(i + 1));
  const note = await makeSiteNote(title, [
    "> 先確認索引範圍。", "- [x] 寫下輸入\n- [ ] 驗證結果", "例外情況", "- 空陣列",
    "| 索引 | 值 |\n| --- | --- |\n| 0 | A |", "```js\n" + code + "\n```",
    [columns, columns.map(() => "---"), columns].map(row => row.join(" | ")).join("\n"),
  ].join("\n\n"));
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  const check = async (tab: Page, surface: "app" | "live" | "zip") => {
    const body = tab.locator(surface === "app" ? ".obsidian-preview" : "[data-space-reader] .s-article__body");
    await expect(body.locator("blockquote")).toHaveText("先確認索引範圍。");
    const tables = body.locator("table");
    await expect(tables.first().locator("th, td")).toHaveText(["索引", "值", "0", "A"]);
    // The table itself can be a full-width block with narrow rows inside.
    const row = await tables.first().locator("tr").first().boundingBox();
    const quote = await body.locator("blockquote").boundingBox();
    expect(Math.abs(row!.width - quote!.width)).toBeLessThan(2);
    if (surface !== "app" && tab.viewportSize()!.width <= 390) {
      await expect(tables.last().locator("th")).toHaveCount(columns.length);
      const headers = tables.last().locator("th");
      const digits = await headers.nth(9).evaluate(cell => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return range.getClientRects().length;
      });
      expect(digits, "10 fits on one line").toBe(1);
      expect(await tables.last().evaluate(table => {
        const frame = table.parentElement!;
        return frame.scrollWidth > frame.clientWidth && getComputedStyle(frame).overflowX === "auto";
      })).toBe(true);
    }
    await expect(body.locator("pre code.hljs")).toBeVisible();
    expect((await body.locator("pre code").innerText()).trimEnd()).toBe(code);
    const boxes = body.getByRole("checkbox");
    await expect(boxes).toHaveCount(2);
    await expect(boxes.first()).toBeChecked();
    await expect(boxes.last()).not.toBeChecked();
    await expect(body.locator("li")).toHaveText(["寫下輸入", "驗證結果", "空陣列"]);
    if (surface !== "app") {
      for (const box of await boxes.all()) await expect(box).toHaveAttribute("aria-readonly", "true");
      await expect(body.locator(".md-codeblock-copy")).toBeHidden();
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(tab.viewportSize()!.width);
    }
    await tab.screenshot({ path: info.outputPath(`body-${surface}-${tab.viewportSize()!.width}.png`) });
    expect.soft(await body.locator("li").evaluateAll(items => items.map(item => getComputedStyle(item).listStyleType))).toEqual(["none", "none", "disc"]);
    if (surface !== "app") await expect(body.locator("pre:has(> code.hljs)")).toHaveCSS("padding-left", "0px");
    // One measurement of both elements: the app preview may swap the block's nodes while it settles, and a size read from a
    // node that has since left the page is an empty string.
    await expect.poll(() => body.evaluate(root => {
      const pre = root.querySelector("pre");
      const code = pre?.querySelector("code");
      const size = pre && getComputedStyle(pre).fontSize;
      return Boolean(size) && code ? getComputedStyle(code).fontSize === size : false;
    })).toBe(true);
  };
  await check(page, "app");
  await switchNoteView(page, "edit");
  const design = { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } };
  await saveSiteDesign(page.request, design);
  await publishSite(page.request);
  const download = await page.request.get("/api/export-static");
  expect(download.ok()).toBe(true);
  const url = new URL(`/site/${note.slug}`, page.url()).href;
  // With scripting the reader can override the OS. Use these as the reference
  // for the same page with no script and for the static copy.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(url);
  const light = await codePalette(page);
  await page.locator("[data-s-scheme]").click();
  const dark = await codePalette(page);
  expect(dark).not.toEqual(light);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator("[data-s-scheme]").click();
  expect(await codePalette(page)).toEqual(light);
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    for (const surface of ["live", "zip"] as const) {
      if (surface === "zip") {
        await serveZip(reader, await JSZip.loadAsync(await download.body()));
        await tab.goto("https://copy.invalid/site/index.html");
        await tab.locator(".s-tree").getByRole("link", { name: title, exact: true }).click();
      } else await tab.goto(url);
      for (const width of [1440, 390, 320]) {
        await tab.setViewportSize({ width, height: 844 });
        await tab.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
        await check(tab, surface);
        expect.soft(await codePalette(tab)).toEqual(width === 390 ? dark : light);
      }
      await tab.setViewportSize({ width: 1440, height: 844 });
    }
    // A fixed design must win over both a conflicting OS and a previous
    // reader preference from the system-following version of this site.
    await reader.unrouteAll();
    for (const scheme of ["dark", "light"] as const) {
      const opposite = scheme === "dark" ? "light" : "dark";
      await page.emulateMedia({ colorScheme: opposite });
      await tab.emulateMedia({ colorScheme: opposite });
      await saveSiteDesign(page.request, { ...design, style: { ...hostDefaultDesign().style as object, scheme } });
      await publishSite(page.request);
      await page.goto(url);
      await tab.goto(url);
      await expect(page.locator("[data-s-scheme]")).toHaveCount(0);
      expect(await codePalette(tab)).toEqual(scheme === "dark" ? dark : light);
      expect(await codePalette(page)).toEqual(scheme === "dark" ? dark : light);
    }
  } finally { await reader.close(); }
});

test("space contents follow the visible section and keep native links in the public page and ZIP", async ({ page, browser, makeSiteNote }, info) => {
  const title = `Segments${Date.now()}`;
  const text = "A paragraph of lecture notes.\n\n".repeat(32);
  const sections = Array.from({ length: 24 }, (_, i) => `### 例題 ${i + 1}\n\nExample.\n\n`).join("");
  const chapter = await makeSiteNote(title, `## 記憶體\n\n${text}### 分頁\n\n${text}${sections}## 記憶體\n\nEnd.`);
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const live = await page.request.get(`/site/${chapter.slug}`);
  expect(live.ok()).toBe(true);
  const download = await page.request.get("/api/export-static");
  expect(download.ok()).toBe(true);
  const reader = await browser.newContext({ viewport: { width: 1440, height: 800 }, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    for (const copy of [false, true]) {
      if (copy) {
        await serveZip(reader, await JSZip.loadAsync(await download.body()));
        await tab.goto("https://copy.invalid/site/index.html");
        await tab.locator(".s-tree").getByRole("link", { name: title, exact: true }).click();
      } else await tab.goto(live.url());
      // The server streams the article in React boundaries and reveals them up to a few hundred milliseconds after load; the
      // browser also re-applies a fragment jump when they land. Start only once every boundary has been revealed.
      await tab.waitForFunction(() => !document.querySelector('template[id*="B:"], [hidden][id*="S:"]'));
      const links = tab.locator(".s-space-contents .s-toc a");
      const current = tab.locator('.s-toc a[aria-current="location"]');
      await expect(links).toHaveCount(27);
      await expect(links.first()).toHaveText("記憶體");
      await expect(links.last()).toHaveText("記憶體");
      await expect(current).toHaveCount(0);
      await links.last().click();
      await expect(tab.locator("article :target")).toBeInViewport();
      await expect(links.last()).toHaveAttribute("aria-current", "location");
      await tab.locator(".s-article__body h3").first().evaluate(el => el.scrollIntoView());
      await expect(current).toHaveText("分頁");
      await expect(current).toBeInViewport();
      await tab.mouse.move(0, 0);
      const plain = await links.first().locator(".note-edge-bar").evaluate(el => getComputedStyle(el).backgroundColor);
      await expect(current.locator(".note-edge-bar")).not.toHaveCSS("background-color", plain);
      await tab.screenshot({ path: info.outputPath(`contents-${copy ? "zip" : "live"}.png`) });
      await links.first().press("Enter");
      await expect(links.first()).toHaveAttribute("aria-current", "location");
      await expect(current).toHaveCount(1);
      await tab.evaluate(() => window.scrollTo(0, 0));
      await expect(current).toHaveCount(0);
      await tab.setViewportSize({ width: 390, height: 844 });
      await tab.locator(".s-space-contents summary").click();
      await links.last().click();
      await expect(links.last()).toHaveAttribute("aria-current", "location");
      await expect(tab.locator("article :target")).toBeInViewport();
      await tab.setViewportSize({ width: 1440, height: 800 });
    }
  } finally { await reader.close(); }
});

test("article links follow one tap while mouse and keyboard still preview on the public site and its copy", async ({ page, browser, makeSiteNote }, info) => {
  const stamp = Date.now();
  const source = `Course${stamp}`;
  const target = `ChapterOnVirtualMemory${stamp}`;
  const chapter = await makeSiteNote(target, "Virtual memory and paging.");
  const course = await makeSiteNote(source, `Read [[${target}]] for details.`);
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: true, preview: true, space: true } });
  await publishSite(page.request);
  const live = await page.request.get(`/site/${course.slug}`);
  expect(live.status()).toBe(200);
  const download = await page.request.get("/api/export-static");
  expect(download.status()).toBe(200);
  const zip = await JSZip.loadAsync(await download.body());
  const reader = await browser.newContext({ hasTouch: true, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    for (const copy of [false, true]) {
      if (copy) {
        await serveZip(reader, zip);
        await tab.goto("https://copy.invalid/site/index.html");
        await tab.locator('[data-frame="home"] a', { hasText: source }).first().click();
      } else await tab.goto(live.url());
      const link = tab.locator(`.s-article__body a[data-note="${chapter.id}"]`);
      const card = tab.locator(".s-preview");
      await tab.setViewportSize({ width: 1440, height: 900 });
      await link.hover();
      await expect(card.locator(".s-preview__title")).toHaveText(target);
      await expect(card.locator(".s-preview__open")).toHaveAttribute("href", (await link.getAttribute("href"))!);
      await tab.screenshot({ path: info.outputPath(`hover-${copy ? "copy" : "live"}.png`), animations: "disabled" });
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await tab.keyboard.press("Escape");
      await expect(card).toHaveCount(0);
      for (const width of [390, 1204]) {
        await tab.setViewportSize({ width, height: 844 });
        await link.tap();
        await expect(tab.locator("article h1")).toHaveText(target);
        await expect(card).toHaveCount(0);
        await tab.screenshot({ path: info.outputPath(`tap-${copy ? "copy" : "live"}-${width}.png`) });
        await tab.locator(`.s-backlinks a[data-note="${course.id}"]`).tap();
        await expect(tab.locator("article h1")).toHaveText(source);
      }
      await tab.keyboard.press("Tab");
      await link.focus();
      await expect(card.locator(".s-preview__title")).toHaveText(target);
      await link.press("Enter");
      await expect(tab.locator("article h1")).toHaveText(target);
    }
  } finally { await reader.close(); }
});

test("space layout: the way back from an old edition and the tree and contents links are touch-sized", async ({ page, browser, makeSiteNote }) => {
  const title = `Chapter${Date.now()}`;
  const chapter = await makeSiteNote(title, "## One\n\nA\n\n## Two\n\nB\n\n## Three\n\nC");
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  const first = await (await page.request.get("/api/site")).json() as { id: string };
  await publishSite(page.request);
  const live = await page.request.get(`/site/${chapter.slug}`);
  expect(live.ok()).toBe(true);
  const url = (path: string) => new URL(path, live.url()).href;
  const guest = { storageState: { cookies: [], origins: [] } };
  // The list of recent updates is a page of the site: it is in the sitemap, and the tree beside it stays out of the search index.
  const sitemap = await (await page.request.get("/site/sitemap.xml")).text();
  expect(sitemap).toContain("/site/updates/recent/");
  expect(await live.text()).toMatch(/<aside class="s-space-notes" data-pagefind-ignore=""/);
  const reader = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...guest });
  try {
    const tab = await reader.newPage();
    // The old edition's only way back to the current one is a line above the article; the space layout has no padding around it.
    for (const width of [390, 1280]) {
      await tab.setViewportSize({ width, height: 800 });
      await tab.goto(url(`/site/history/${first.id}/${chapter.slug}/`));
      const back = tab.locator(".s-edition-back a");
      await expect(back).toContainText(title);
      const box = (await back.boundingBox())!;
      expect(box.x, `back link at ${width}`).toBeGreaterThanOrEqual(16);
      expect(box.height, `back link at ${width}`).toBeGreaterThanOrEqual(44);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    // The wide layout (container 60rem and up) is a tablet's landscape: 44 px for a finger, 38 px for a mouse.
    await tab.setViewportSize({ width: 1204, height: 714 });
    await tab.goto(live.url());
    for (const panel of [".s-space-notes .s-tree a", ".s-space-contents .s-toc a"]) {
      expect((await tab.locator(panel).first().boundingBox())!.height, `${panel} with a mouse`).toBeCloseTo(38, 0);
    }
  } finally { await reader.close(); }
  const touch = await browser.newContext({ viewport: { width: 1204, height: 714 }, hasTouch: true, isMobile: true, ...guest });
  try {
    const tab = await touch.newPage();
    await tab.goto(live.url());
    for (const panel of [".s-space-notes .s-tree a", ".s-space-contents .s-toc a"]) {
      expect((await tab.locator(panel).first().boundingBox())!.height, `${panel} with a finger`).toBeGreaterThanOrEqual(44);
    }
  } finally { await touch.close(); }
});

test("the downloaded snapshot needs no script or server and lists only public releases", async ({ page, browser, makeSiteNote }, info) => {
  test.setTimeout(90_000);
  const request = page.request;
  const stamp = Date.now();
  const title = `Chapter${stamp}`;
  const upload = await request.post("/api/media", {
    headers: PAGE, multipart: { file: { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(PNG_1X1_B64, "base64") } },
  });
  expect(upload.ok()).toBeTruthy();
  const { url } = await upload.json() as { url: string };
  const chapter = await makeSiteNote(title, [`**FirstEdition${stamp}**`, `[[Retired${stamp}]]`, `![[Retired${stamp}]]`, `![photo](${url})`, `\`\`\`onden-query\ntags: history${stamp}\n\`\`\``, `\`\`\`js\nconst example = ${stamp};\n\`\`\``].join("\n\n"));
  const hidden = await makeSiteNote(`Private${stamp}`, `Secret${stamp}`, { privateNote: true });
  const removed = await makeSiteNote(`Retired${stamp}`, `Withdrawn${stamp}`);
  const home = await makeSiteNote(`Garden${stamp}`, `Read [[${title}]]`);
  await tagNote(request, removed.id, `history${stamp}`);
  await tagNote(request, home.id, `history${stamp}`);
  await saveSiteDesign(request, siteDesign({ homeNoteId: home.id }));
  const publish = () => publishSite(request, { home_node_id: home.id });
  const edit = async (markdown: string) => {
    const res = await request.patch(`/api/nodes/${chapter.id}`, { ...H, data: { markdown } });
    expect(res.ok(), await res.text()).toBeTruthy();
  };
  await publish();
  const first = await (await request.get("/api/site")).json();
  const publishedIds = first.payload.nodes.map((n: { id: string }) => n.id);
  expect(publishedIds).toContain(removed.id);
  expect(publishedIds).not.toContain(hidden.id);
  const guest = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  let picture: Buffer;
  try {
    const photo = await guest.request.get(url);
    expect(photo.status()).toBe(200);
    expect(photo.headers()["content-type"]).toMatch(/^image\//);
    picture = await photo.body();
    expect(picture.length).toBeGreaterThan(0);
    await edit(`Draft${stamp}`);
    await edit(`SecondEdition${stamp}`);
    await publish();
    await edit(`LaterEdit${stamp}`);
    await keepOffSite(request, removed.id);
    expect([403, 404]).toContain((await guest.request.get(url)).status());
  } finally { await guest.close(); }
  const served = await (await request.get("/api/site")).json();
  const oldUrl = `/api/site?edition=${first.id}`;
  const previous = await html(request, oldUrl);
  expect(previous).toContain(`FirstEdition${stamp}`);
  expect(JSON.stringify(served)).not.toContain(`FirstEdition${stamp}`);
  const download = await request.get("/api/export-static");
  expect(download.status()).toBe(200);
  const zip = await JSZip.loadAsync(await download.body());
  const forbidden = [hidden.id, removed.id, ...["Private", "Secret", "Retired", "Withdrawn", "Draft", "LaterEdit"].map(word => word + stamp)];
  forbidden.push(url.split("/").at(-1)!);
  for (const word of forbidden) expect((JSON.stringify(served) + previous).includes(word), word).toBe(false);
  for (const file of Object.values(zip.files)) {
    const bytes = await file.async("nodebuffer");
    expect(bytes.includes(picture), file.name).toBe(false);
    for (const word of forbidden) expect(file.name.includes(word) || bytes.includes(word), `${file.name}: ${word}`).toBe(false);
  }
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    await serveZip(reader, zip);
    const tab = await reader.newPage();
    for (const width of [1280, 390]) {
      await tab.setViewportSize({ width, height: 844 });
      await tab.goto("https://copy.invalid/site/index.html");
      await tab.getByRole("link", { name: title, exact: true }).first().click();
      await expect(tab.locator("article")).toContainText(`SecondEdition${stamp}`);
      await tab.locator(".s-frame-brand").click();
      await expect(tab).toHaveURL("https://copy.invalid/site/index.html");
      const updates = tab.locator('nav a[href*="updates/recent"]');
      expect((await updates.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await updates.click();
      const recent = tab.locator('[data-frame="recent"]');
      await expect(recent.locator("h1")).toBeVisible();
      await expect(tab.locator(".s-frame-brand")).toHaveAccessibleName(/\S/);
      const article = recent.getByRole("link", { name: title, exact: true });
      expect((await article.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await expect(recent).not.toContainText(`Retired${stamp}`);
      await expect(recent).not.toContainText(`Private${stamp}`);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await tab.screenshot({ path: info.outputPath(`recent-${width}.png`) });
      await article.click();
      await expect(tab.locator("article")).toContainText(`SecondEdition${stamp}`);
      await tab.screenshot({ path: info.outputPath(`article-${width}.png`) });
      const history = tab.locator("article details.s-releases");
      await history.locator(":scope > summary").click({ timeout: 3000 });
      await expect(history.locator("time")).toHaveCount(2);
      for (const [index, site] of [served, first].entries()) {
        await expect(history.locator("time").nth(index)).toHaveAttribute("datetime", new Date(site.created_at).toISOString());
      }
      await history.getByRole("link").click();
      await expect(tab.locator("article strong")).toContainText(`FirstEdition${stamp}`);
      await expect(tab.locator("article")).toContainText("photo");
      await expect(tab.locator('article img[alt="photo"]')).toHaveCount(0);
      await expect(tab.locator("article pre")).toContainText(`const example = ${stamp};`);
      await expect(tab.locator("article .onden-query-frozen-list")).toContainText(`Garden${stamp}`);
      expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await tab.screenshot({ path: info.outputPath(`history-${width}.png`) });
    }
  } finally { await reader.close(); }
  const remove = (id: string) => request.post(`/api/snapshots/${id}/remove`, { ...H, data: {} });
  expect((await remove(served.id)).status()).toBe(409);
  const versions = async () => {
    const res = await request.get(`/api/nodes/${chapter.id}/versions?raw=1`);
    expect(res.ok()).toBeTruthy();
    return await res.json() as Array<{ id: number; markdown: string }>;
  };
  await expect.poll(versions).toEqual(expect.arrayContaining([
    expect.objectContaining({ markdown: expect.stringContaining(`LaterEdit${stamp}`) }),
    expect.objectContaining({ markdown: expect.stringContaining(url) }),
  ]));
  const before = await versions();
  const chapterSlug = served.payload.nodes.find((n: { id: string }) => n.id === chapter.id).slug;
  const historyUrl = (id: string) => `/site/history/${id}/${chapterSlug}/`;
  const missingHistory = async (id: string, text: string) => {
    const response = await request.get(historyUrl(id));
    expect(response.status()).toBe(404);
    expect(await response.text()).not.toContain(text);
  };
  expect(await html(request, historyUrl(first.id))).toContain(`FirstEdition${stamp}`);
  await removePreviousEdition(page, first.id);
  await missingHistory(first.id, `FirstEdition${stamp}`);
  expect(await versions()).toEqual(before);
  const live = await (await request.get("/api/site")).json();
  expect(live.id).toBe(served.id);
  expect(JSON.stringify(live)).toContain(`SecondEdition${stamp}`);
  expect(await html(request, oldUrl)).not.toContain(`FirstEdition${stamp}`);
  expect(JSON.stringify(live)).not.toContain(`FirstEdition${stamp}`);
  const cleaned = await JSZip.loadAsync(await (await request.get("/api/export-static")).body());
  for (const file of Object.values(cleaned.files)) {
    expect((await file.async("nodebuffer")).includes(`FirstEdition${stamp}`), file.name).toBe(false);
  }
  await markPublished(request, removed.id);
  expect(await html(request, "/api/site")).not.toContain(removed.id);
  await publish();
  const again = await (await request.get("/api/site")).json();
  expect(again.payload.nodes.find((n: { id: string }) => n.id === removed.id)?.releases)
    .toEqual([{ at: new Date(again.created_at).toISOString() }]);
  expect(JSON.stringify(again)).not.toContain(`FirstEdition${stamp}`);
  expect(await html(request, historyUrl(served.id))).toContain(`SecondEdition${stamp}`);
  await keepOffSite(request, chapter.id);
  await missingHistory(served.id, `SecondEdition${stamp}`);
  expect(await html(request, `/api/site?edition=${served.id}`)).not.toContain(`SecondEdition${stamp}`);
  expect(await html(request, "/api/site")).not.toContain(`SecondEdition${stamp}`);
  await markPublished(request, chapter.id);
  await publish();
  await missingHistory(served.id, `SecondEdition${stamp}`);
  expect(await html(request, `/api/site?edition=${served.id}`)).not.toContain(`SecondEdition${stamp}`);
  expect(await html(request, "/api/site")).not.toContain(`SecondEdition${stamp}`);
});

test("the home page draws the saved design on the server, with the tagline under the site name", async ({ page, makeSiteNote }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const tag = `home${stamp}`;
  const marker = `HOMEMARK${stamp}`;
  const home = await makeSiteNote(`Home ${stamp}`, `# Home ${stamp}\n\n${marker} welcome.`);
  const first = await makeSiteNote(`First ${stamp}`, "# First\n\nbody");
  const second = await makeSiteNote(`Second ${stamp}`, "# Second\n\nbody");
  const tagId = await tagNote(page.request, first.id, tag);
  await tagNote(page.request, second.id, tag);
  for (const n of [home, first, second]) await markPublished(page.request, n.id);

  const cfg = await page.request.patch("/api/workspace/config", { ...H, data: { config: { brand: `Garden ${stamp}`, tagline: `Slowly ${stamp}`, locale: "en" } } });
  requireAdmin(cfg.status() !== 403, "config needs the owner; run on a fresh stack");
  await saveSiteDesign(page.request, siteDesign({ homeNoteId: home.id, tagId }));
  await publishSite(page.request, { home_node_id: home.id });

  const res = await page.request.get("/site/");
  expect(res.status()).toBe(200);
  const body = await res.text();
  expect(body).toContain('class="site-scope"');
  expect(body).toContain("s-cover");
  expect(body).toContain(marker); // the cover's note, first paragraph
  // the tag view lists both notes as real links
  expect(body).toContain(`href="/site/${first.slug}"`);
  expect(body).toContain(`href="/site/${second.slug}"`);
  // frame header: the site name is a link home, the tagline sits under it
  expect(body).toMatch(/<a class="s-frame-brand" href="\/site\/">/);
  expect(body).toContain(`Garden ${stamp}`);
  expect(body).toContain(`<p class="s-frame-tagline">Slowly ${stamp}</p>`);
  // nothing here navigates through a button
  expect(navigatingButtons(body)).toEqual([]);

  await page.goto("/site/", { waitUntil: "load" });
  await expect(page.locator(".s-frame-brand")).toBeVisible();
  await expect(page.locator(".s-view--list a", { hasText: `First ${stamp}` })).toHaveAttribute("href", new RegExp(`/site/${first.slug}$`));
  await page.screenshot({ path: "/tmp/pw-output/shots/site-home.png", fullPage: true });
});

test("with no saved design the home page is the default design", async ({ page, makeSiteNote }) => {
  const stamp = Date.now();
  const marker = `DEFAULTHOME${stamp}`;
  const home = await makeSiteNote(`Default home ${stamp}`, `# Default home\n\n${marker} is the first paragraph.\n\nSecond paragraph.`);
  await markPublished(page.request, home.id);
  // The home note is excluded from article lists. Supply a list entry here.
  const article = await makeSiteNote(`Default article ${stamp}`, "Listed by the default design.");
  const cleared = await page.request.patch("/api/workspace/config", { ...H, data: { chrome: null } });
  requireAdmin(cleared.status() !== 403, "config needs the owner; run on a fresh stack");
  await publishSite(page.request, { home_node_id: home.id });

  // The default design (the box model, 2026-11-01): an intro from the home note, then the article lists.
  const body = await html(page.request, "/site/");
  expect(body).toContain("site-scope");
  expect(body).toMatch(/data-box="home\.hero"[^>]*data-widget="intro"|data-widget="intro"[^>]*data-box="home\.hero"/);
  expect(body).toContain('data-box="home.list"');
  expect(body).toContain(`href="/site/${article.slug}"`);
  expect(body).toContain(marker);
});

test("a published note has an article page: title, date for date tags, tag links, body, reading time", async ({ page, makeSiteNote }) => {
  const stamp = Date.now();
  const tag = `topic${stamp}`;
  const marker = `ARTICLE${stamp}`;
  const target = await makeSiteNote(`Linked ${stamp}`, "# Linked\n\nthe wikilink target.");
  const article = await makeSiteNote(`Article ${stamp}`, `# Article ${stamp}\n\n${marker} text with [[Linked ${stamp}]].\n\n## Section ${stamp}\n\nmore\n\n## Second\n\nmore\n\n## Third\n\nmore`);
  await tagNote(page.request, article.id, "文章"); // the default date tag
  await tagNote(page.request, article.id, tag);
  for (const n of [target, article]) await markPublished(page.request, n.id);
  // The default note page shows date and reading time only; tag chips are a choice of the 資訊行 box.
  const design = hostDefaultDesign();
  await saveSiteDesign(page.request, { ...design, boxes: { ...design.boxes, "note.meta": { widget: "meta", variant: "all" } } });
  await publishSite(page.request);

  const res = await page.request.get(`/site/${article.slug}`);
  expect(res.status()).toBe(200);
  const body = await res.text();
  expect(body).toContain(`<h1 class="s-article__title">Article ${stamp}</h1>`);
  expect(body).toContain(marker);
  expect(body).toMatch(/<time class="s-date" datetime="\d{4}-\d{2}-\d{2}"/i); // 文章 is a date tag
  const topic = await tagPageOf(page.request, tag);
  expect(topic, "the topic tag has a page").toBeTruthy();
  expect(body).toContain(`href="/site/tag/${topic!.slug}/"`); // the tag chip is a link to its page
  expect(body).toContain(`href="/site/${target.slug}"`); // [[wikilink]] is a real anchor
  expect(body).toContain('class="s-toc"'); // table of contents (wide screens; three headings or more)
  // The canonical is the address readers use (APP_URL), port included (GAP-200).
  expect(body).toContain(`<link rel="canonical" href="${new URL(res.url()).origin}/site/`);
  expect(body).toMatch(/分鐘讀完|min read/); // reading time (frames.article.readingTime, on by default)
  // Nothing navigates through a button.
  expect(navigatingButtons(body)).toEqual([]);

  // The dated note shows its date itself; a note without a date tag shows no date of its own,
  // only when it was last updated (the 資訊行's 「Updated …」, siteWidgetData.metaPieces).
  const dateOnly = /<time class="s-date" dateTime="(\d{4}-\d{2}-\d{2})">\1<\/time>/;
  expect(body).toMatch(dateOnly);
  const plain = await makeSiteNote(`Plain ${stamp}`, "# Plain\n\nundated");
  await markPublished(page.request, plain.id);
  await publishSite(page.request);
  const plainBody = await html(page.request, `/site/${plain.slug}`);
  expect(plainBody).not.toMatch(dateOnly);
  expect(plainBody).toMatch(/<time class="s-date" dateTime="\d{4}-\d{2}-\d{2}">(Updated|更新)/);
});

test("an unknown or unpublished page is a 404 in the site frame, never a redirect", async ({ page, makeSiteNote }) => {
  const stamp = Date.now();
  const secret = `NOTPUBLIC${stamp}`;
  await makeSiteNote(`Visible ${stamp}`, "A site to visit.");
  const hidden = await makeSiteNote(`Hidden ${stamp}`, `# Hidden\n\n${secret}`, { privateNote: true });
  await publishSite(page.request);
  for (const path of [`/site/${hidden.slug}`, `/site/no-such-page-${stamp}`, `/site/tag/no-such-tag-${stamp}`]) {
    const res = await page.request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(404);
    const body = await res.text();
    expect(body, path).toMatch(/找不到這一頁|Page not found/);
    expect(body, path).toContain("s-frame-header"); // still in the site's frame
    expect(body, path).not.toContain(secret);
  }
});

test("a tag page lists the tag's published notes; a takedown removes a note everywhere without a republish", async ({ page, makeSiteNote }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const tag = `shelf${stamp}`;
  const home = await makeSiteNote(`Shelf home ${stamp}`, "# Shelf home\n\nintro");
  const keep = await makeSiteNote(`Keep ${stamp}`, "# Keep\n\nstays");
  const drop = await makeSiteNote(`Drop ${stamp}`, "# Drop\n\ngoes");
  const tagId = await tagNote(page.request, keep.id, tag);
  await tagNote(page.request, drop.id, tag);
  for (const n of [home, keep, drop]) await markPublished(page.request, n.id);
  await saveSiteDesign(page.request, siteDesign({ homeNoteId: home.id, tagId }));
  await publishSite(page.request, { home_node_id: home.id });

  const tagPage = await tagPageOf(page.request, tag);
  expect(tagPage, "the tag has a page").toBeTruthy();
  const tagUrl = `/site/tag/${tagPage!.slug}/`;
  const onTag = await page.request.get(tagUrl);
  expect(onTag.status()).toBe(200);
  const tagHtml = await onTag.text();
  expect(tagHtml).toContain(`<h1 class="s-tag__title">${tag}</h1>`);
  expect(tagHtml).toContain(`href="/site/${keep.slug}"`);
  expect(tagHtml).toContain(`href="/site/${drop.slug}"`);
  expect(await html(page.request, "/site/")).toContain(`href="/site/${drop.slug}"`);
  expect(await html(page.request, "/site/sitemap.xml")).toContain(tagUrl);

  // Take `drop` down: no publish in between.
  const off = await page.request.put(`/api/nodes/${drop.id}/attributes/_published`, { ...H, data: { value: "false", value_type: "bool" } });
  expect(off.ok()).toBeTruthy();
  await expect.poll(async () => (await html(page.request, "/site/")).includes(`href="/site/${drop.slug}"`), { timeout: 15_000 }).toBe(false);
  expect(await html(page.request, "/site/")).toContain(`href="/site/${keep.slug}"`);
  expect(await html(page.request, tagUrl)).not.toContain(`href="/site/${drop.slug}"`);
  expect((await page.request.get(`/site/${drop.slug}`, { maxRedirects: 0 })).status()).toBe(404);
});

test("the owner's CSS applies, scoped to the site, and cannot close its own style tag", async ({ page, makeSiteNote }) => {
  const stamp = Date.now();
  const mark = `css-${stamp}`;
  const node = await makeSiteNote(`Css ${stamp}`, "# Css\n\nbody");
  await markPublished(page.request, node.id);
  // The two `:has(&)` rules try to reach outside the site scope (GAP-246); @scope must keep them in.
  const css = `/* ${mark} */ .s-frame-brand { color: rgb(7, 8, 9); } :root:has(&) body { background-color: rgb(9, 8, 7); } `
    + `html:has(&) { outline: 5px solid rgb(9, 8, 7); } a{}</style><script>window.__pwned=1</script>`;
  const saved = await page.request.patch("/api/workspace/config", { ...H, data: { chrome: siteDesign({ homeNoteId: node.id, css }) } });
  requireAdmin(saved.status() !== 403, "config needs the owner; run on a fresh stack");
  expect(saved.ok(), await saved.text()).toBeTruthy();
  await publishSite(page.request, { home_node_id: node.id });

  const body = await html(page.request, "/site/");
  expect(body).toContain(mark);
  expect(body).toMatch(/@scope \(\.site-scope\) \{\s*:scope \{[^}]*\.s-frame-brand/s); // inside the site scope
  expect(body).not.toContain("</style><script>window.__pwned");

  await page.goto("/site/", { waitUntil: "load" });
  await expect(page.locator(".s-frame-brand")).toHaveCSS("color", "rgb(7, 8, 9)");
  await expect(page.locator("body")).not.toHaveCSS("background-color", "rgb(9, 8, 7)");
  await expect(page.locator("html")).not.toHaveCSS("outline-color", "rgb(9, 8, 7)");
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
});

test("the header search finds published notes with real links and the only script is the search", async ({ page, makeSiteNote }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const word = `searchable${stamp}`;
  const note = await makeSiteNote(`Search target ${stamp}`, `# Target\n\nthe word ${word} is inside.`);
  const priv = await makeSiteNote(`Search private ${stamp}`, `# Private\n\n${word} but never published.`, { privateNote: true });
  await markPublished(page.request, note.id);
  await saveSiteDesign(page.request, siteDesign({ homeNoteId: note.id }));
  await publishSite(page.request, { home_node_id: note.id });
  expect(priv.id).toBeTruthy();

  // The header's 「Search」 opens the search once the publish's index is built (the site_bundle job, after the response).
  await searchPublishedSite(page, "/site/", word, `Search target ${stamp}`);
  expect(await page.locator("astro-island").count()).toBe(0); // no framework island: the search is a small script over the Pagefind index
  const hit = page.locator(".s-search__hit", { hasText: `Search target ${stamp}` });
  await expect(hit).toHaveAttribute("href", new RegExp(`/site/${note.slug}/?$`)); // Pagefind's page address
  await expect(page.locator(".s-search__hit", { hasText: `Search private ${stamp}` })).toHaveCount(0);
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`/site/${note.slug}/?$`));
});

test("a renamed note's old address goes to its new one; taken down, it is a 404 (GAP-240)", async ({ page, makeSiteNote }) => {
  const stamp = Date.now();
  const node = await makeSiteNote(`Plan ${stamp}`, "# Plan\n\nbody");
  await markPublished(page.request, node.id);
  await publishSite(page.request);
  const oldPath = `/site/${node.slug}/`;
  expect((await page.request.get(oldPath)).status()).toBe(200);

  const renamed = await page.request.patch(`/api/nodes/${node.id}`, { ...H, data: { title: `Roadmap ${stamp}` } });
  expect(renamed.ok(), await renamed.text()).toBeTruthy();
  await publishSite(page.request);

  const moved = await page.request.get(oldPath, { maxRedirects: 0 });
  expect(moved.status()).toBe(301);
  expect(new URL(moved.headers()["location"]!, "http://x").pathname).toBe(`/site/roadmap-${stamp}/`);
  await page.goto(oldPath, { waitUntil: "load" });
  expect(new URL(page.url()).pathname).toBe(`/site/roadmap-${stamp}/`);
  const sitemap = await html(page.request, "/site/sitemap.xml");
  expect(sitemap).not.toContain(oldPath);

  // Taken down: neither address names it, and the old one no longer redirects.
  await keepOffSite(page.request, node.id); // 「不發布」: in a space that publishes, deleting the attribute would put it back
  const gone = await page.request.get(oldPath, { maxRedirects: 0 });
  expect(gone.status()).toBe(404);
  expect(await gone.text()).not.toContain(`roadmap-${stamp}`);
});

test("long space trees reveal the current article once without moving the reader", async ({ browser, page, makeSiteNote }, info) => {
  const parent = await makeSiteNote(`Fieldbook${Date.now()}`, "Index");
  const paragraphs = "Field notes.\n\n".repeat(25);
  const body = `## Start\n\n${paragraphs}## Middle\n\n${paragraphs}## End`;
  for (let i = 1; i <= 40; i++) await makeSiteNote(`Chapter ${i}`, body, { parentId: parent.id });
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await publishSite(page.request);
  // Pick a row well below the fold in the actual published order.
  await page.goto(`/site/${parent.slug}`);
  const links = page.locator(`.s-tree details[data-branch="${parent.id}"] a`);
  const link = links.nth(35);
  const last = new URL((await links.last().getAttribute("href"))!, BASE);
  const title = await link.innerText();
  const article = new URL((await link.getAttribute("href"))!, BASE);
  await page.goto(article.href);
  const fragment = await page.locator(".s-toc a").nth(1).getAttribute("href");
  const path = article.pathname.replace(/\/?$/, "/index.html");
  const { zip } = await downloadSite(page);
  for (const source of ["live", "zip", "static"] as const) {
    const reader = await browser.newContext({ hasTouch: true, javaScriptEnabled: source !== "static", storageState: { cookies: [], origins: [] } });
    try {
      if (source === "zip") await serveZip(reader, zip);
      const url = source === "zip" ? "https://copy.invalid" + path : article.href;
      for (const width of [1280, 390]) {
        const tab = await reader.newPage();
        await tab.setViewportSize({ width, height: 740 });
        await tab.goto(url);
        const panel = tab.locator(".s-space-notes .s-space-panel");
        const current = panel.locator('a[aria-current="page"]');
        const toggle = tab.locator(".s-space-notes summary[aria-controls]");
        if (width === 390) {
          await expect(panel).toBeHidden();
          await toggle.tap();
        }
        await expect(current).toHaveText(title);
        await expect(current).toBeVisible();
        if (source === "static") {
          await panel.locator(`details[data-branch="${parent.id}"] > summary`).click();
          await expect(current).toBeHidden();
          continue;
        }
        const name = source + "-" + width;
        await tab.screenshot({ path: info.outputPath(name + ".png") });
        await expect.soft(current, name).toBeInViewport({ ratio: 0.99, timeout: 1000 });
        expect.soft(await tab.evaluate(() => window.scrollY), name).toBe(0);
        await panel.evaluate(el => { el.scrollTop = 0; });
        if (width === 390) {
          await toggle.tap();
          await toggle.tap();
        }
        await tab.setViewportSize({ width, height: 720 });
        await expect(panel).toBeVisible();
        expect(await panel.evaluate(el => el.scrollTop)).toBe(0);
        if (width === 1280) {
          // Even the last item fits with the header still above the sticky list.
          await tab.goto(source === "zip" ? "https://copy.invalid" + last.pathname.replace(/\/?$/, "/index.html") : last.href);
          await expect(current).toBeInViewport({ ratio: 0.99 });
          expect(await tab.evaluate(() => window.scrollY)).toBe(0);
          await tab.goto(url + fragment);
          await expect(tab.locator(".s-article__body :target")).toBeInViewport();
          await expect.soft(current, name + "-fragment").toBeInViewport({ ratio: 0.99, timeout: 1000 });
          await tab.screenshot({ path: info.outputPath(name + "-fragment.png") });
        }
      }
    } finally { await reader.close(); }
  }
  await readOfflineSite(browser, page, info, async tab => {
    await tab.setViewportSize({ width: 390, height: 740 });
    await tab.goto(pathToFileURL(info.outputPath("offline" + path)).href);
    await tab.locator(".s-space-notes summary[aria-controls]").click();
    const current = tab.locator('.s-tree a[aria-current="page"]');
    await expect(current).toBeVisible();
    await tab.locator(".s-tree").getByRole("link", { name: /^Fieldbook/ }).click();
    await expect(tab.locator("article h1")).toHaveText(/^Fieldbook/);
  });
});

test("space readers remember manual branches only within one public site", async ({ page, browser, makeSiteNote }, info) => {
  const stamp = Date.now();
  const a = `Algebra${stamp}`, b = `Logic${stamp}`, child = `Vectors${stamp}`;
  const parent = await makeSiteNote(a, "Linear algebra");
  await makeSiteNote(child, "Vector spaces", { parentId: parent.id });
  const other = await makeSiteNote(b, "Logic");
  const design = { ...hostDefaultDesign(), reading: { cover: true, preview: true, space: true } };
  await saveSiteDesign(page.request, design);
  await publishSite(page.request);
  await makeSiteNote(`Proofs${stamp}`, "Proofs", { parentId: other.id });
  await publishSite(page.request);
  const live = (await page.request.get("/site/")).url();
  const reader = await browser.newContext({ hasTouch: true, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    const tree = tab.locator(".s-space-notes .s-tree");
    const arrow = tree.locator(`summary[aria-label="${a}"]`);
    const vectors = tree.getByRole("link", { name: child, exact: true });
    await tab.goto(live);
    await arrow.tap();
    await expect(vectors).toBeVisible();
    await tree.getByRole("link", { name: b, exact: true }).tap();
    await expect(tab.locator("article h1")).toHaveText(b);
    await tab.screenshot({ path: info.outputPath("remembered.png") });
    const stored = () => tab.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("s-branches:")).map(([, value]) => value));
    expect(await stored()).toEqual([JSON.stringify([parent.id])]);
    await expect(vectors).toBeVisible();
    await expect(tree.getByRole("link", { name: `Proofs${stamp}` })).toBeVisible();
    const history = tab.locator("article details.s-releases");
    await history.locator("summary").tap();
    await history.getByRole("link").tap();
    await expect(tab).toHaveURL(/\/site\/history\//);
    await expect(vectors).toBeHidden();
    await tab.goto(live);
    await expect(vectors).toBeVisible();
    await expect(tree.getByRole("link", { name: `Proofs${stamp}` })).toBeHidden();
    await arrow.tap();
    await tab.reload();
    await expect(vectors).toBeHidden();
    await tree.getByRole("link", { name: a, exact: true }).tap();
    await expect(vectors).toBeVisible();
    await tab.goto(live);
    await expect(vectors).toBeHidden();
    await arrow.tap();
    // A custom canvas has no tree. Visiting it must not forget the article branches.
    const legacy = { root: { props: {} }, content: [{ type: "stack", props: { id: "s", items: [] } }] };
    await saveSiteDesign(page.request, { ...design, preset: null, legacy_home: legacy });
    await publishSite(page.request);
    await tab.goto(live);
    await expect(tab.locator(".s-home")).toHaveCount(1);
    await expect(tree).toHaveCount(0);
    await tab.goto(new URL(other.slug, live).href);
    await expect(vectors).toBeVisible();
    await keepOffSite(page.request, parent.id);
    await tab.reload();
    await expect(tree).not.toContainText(a);
    expect(await stored()).toEqual([]);
  } finally { await reader.close(); }
});

test("space lecture notes keep equations and the published flowchart without scripts", async ({ page, browser, makeSiteNote }, info) => {
  const title = `Recurrence${Date.now()}`;
  const equation = "S_n = " + Array.from({ length: 14 }, (_, i) => "x_{" + (i + 1) + "}").join(" + ");
  const note = await makeSiteNote(title, [
    "序列的首項是 $x_1$。", "$$\n" + equation + "\n$$",
    "```mermaid\nflowchart LR\n  A[Input] --> B[Sum]\n```",
    "```mermaid\nstateDiagram-v2\n  Idle --> Running\n```",
    "```mermaid\nsequenceDiagram\n  Sender->>Reader: result\n```",
  ].join("\n\n"));
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false, space: true } });
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  const check = async (tab: Page, surface: "app" | "live" | "zip") => {
    const body = tab.locator(surface === "app" ? ".obsidian-preview" : "[data-space-reader] .s-article__body");
    await expect(body.locator(".katex annotation")).toHaveText(["x_1", equation]);
    const chart = body.locator(surface === "app" ? ".md-mermaid svg" : ".md-mermaid svg.dg");
    await expect(chart).toHaveCount(surface === "app" ? 3 : 2);
    await expect(chart.first()).toBeVisible();
    await expect(chart.first()).toContainText("Input");
    await expect(chart.first()).toContainText("Sum");
    await expect(chart.nth(1)).toBeVisible();
    await expect(chart.nth(1)).toContainText("Idle");
    await expect(chart.nth(1)).toContainText("Running");
    if (surface !== "app") {
      await expect(body.locator("pre code.language-mermaid")).toHaveText("sequenceDiagram\n  Sender->>Reader: result");
    }
    await tab.evaluate(() => document.fonts.ready);
    const width = tab.viewportSize()!.width;
    await tab.screenshot({ path: info.outputPath(`lecture-${surface}-${width}.png`) });
    const math = body.locator(".katex-display");
    const limits = await math.evaluate(el => {
      const content = el.querySelector(".katex-html")!;
      const frame = el.getBoundingClientRect();
      const start = content.getBoundingClientRect().left - frame.left;
      el.scrollLeft = el.scrollWidth;
      const end = frame.right - content.getBoundingClientRect().right;
      const distance = el.scrollLeft;
      el.scrollLeft = 0;
      return { start, end, distance, overflow: getComputedStyle(el).overflowX };
    });
    expect(limits.start).toBeGreaterThanOrEqual(-1);
    expect(limits.end).toBeGreaterThanOrEqual(-1);
    if (width === 320) expect(limits.distance).toBeGreaterThan(0);
    expect(limits.overflow).toBe("auto");
    expect.soft(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  };
  await check(page, "app");
  await switchNoteView(page, "edit");
  // Only a browser publish lays out this diagram before committing the snapshot.
  await ready(page, "/?view=website");
  await page.locator(".pub-publish-button").click();
  const dialog = page.locator(".publish-preview-dialog");
  await expect(dialog).toContainText(title);
  await dialog.locator(".publish-preview-confirm").click();
  await expect(dialog).toHaveCount(0);
  const download = await page.request.get("/api/export-static");
  expect(download.ok()).toBe(true);
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    await tab.goto(new URL(`/site/${note.slug}`, page.url()).href);
    for (const surface of ["live", "zip"] as const) {
      if (surface === "zip") {
        await serveZip(reader, await JSZip.loadAsync(await download.body()));
        await tab.goto("https://copy.invalid/site/index.html");
        await tab.locator(".s-tree").getByRole("link", { name: title, exact: true }).click();
      }
      for (const width of [1280, 320]) {
        await tab.setViewportSize({ width, height: 800 });
        await check(tab, surface);
      }
      await tab.setViewportSize({ width: 1280, height: 800 });
    }
  } finally { await reader.close(); }
});
