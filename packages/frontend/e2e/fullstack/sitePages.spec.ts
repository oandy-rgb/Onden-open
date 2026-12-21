import { test, expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";
import JSZip from "jszip";
import { hostDefaultDesign } from "./hostContract";
import { createPublishingSpace, defaultSpaceId, keepOffSite, markPublished, publishSite, requireAdmin, saveSiteDesign, searchPublishedSite, siteDesign, tagNote, H, PAGE, PNG_1X1_B64, ready } from "./helpers";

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

// A note is made in a space that publishes (it is on the site at the next publish), or with
// `privateNote` in the default space, which keeps its notes off the site (publish by space, 2026-11-10).
async function mk(request: APIRequestContext, title: string, markdown: string, { privateNote = false } = {}) {
  const space_id = privateNote ? await defaultSpaceId(request) : await createPublishingSpace(request);
  const res = await request.post("/api/nodes", { ...H, data: { space_id, title, markdown } });
  expect(res.ok(), `create ${title}`).toBeTruthy();
  return (await res.json()) as { id: string; slug: string };
}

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

async function serveZip(reader: BrowserContext, zip: JSZip) {
  // No fallback to the running SSR server, its search or its API.
  await reader.route("**/*", async route => {
    const url = new URL(route.request().url());
    const file = url.origin === "https://copy.invalid" && zip.file(decodeURIComponent(url.pathname.slice(1)));
    if (!file) return route.fulfill({ status: 404 });
    const contentType = file.name.endsWith(".html") ? "text/html; charset=utf-8" : file.name.endsWith(".css") ? "text/css" : "application/octet-stream";
    await route.fulfill({ contentType, body: await file.async("nodebuffer") });
  });
}

test("Onden space layout: the studio, the public note and the scriptless download share a tree and working headings", async ({ page, browser }, info) => {
  const stamp = Date.now();
  const request = page.request;
  const title = `Lecture${stamp}`;
  const other = `Reading${stamp}`;
  const hidden = `Unpublished${stamp}`;
  const home = await mk(request, `Garden${stamp}`, `Read [[${title}]]`);
  const chapter = await mk(request, title, "## Paging\n\nStart\n\n## Frames\n\n" + "Page table.\n\n".repeat(40) + "## Faults\n\nDone");
  const next = await mk(request, other, "See the next chapter. 記憶體分頁");
  const privateNote = await mk(request, hidden, "Private 記憶體分頁", { privateNote: true });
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
      await topicLink.click();
      await expect(tab.locator(".s-tag__title")).toHaveText(topic);
      await tab.locator(".s-frame-brand").click();
      await index.locator(".s-intro__title a").click();
      await expect(tab.locator("article h1")).toHaveText(`Garden${stamp}`);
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
        await tab.locator(".s-space-notes summary").press("Enter");
      }
      await expect(tree).toBeVisible();
      if (width < 960) await tab.locator(".s-space-notes summary").click();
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
      if (width < 960) await tab.locator(".s-space-notes summary").click();
      await expect(tree.locator("[aria-current=page]")).toHaveText(title);
      await tree.getByRole("link", { name: other, exact: true }).click();
      await expect(tab.locator("article h1")).toHaveText(other);
      await expect(tab.locator(".s-space-contents")).toHaveCount(0);
    }
  } finally { await reader.close(); }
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

test("space layout: the way back from an old edition and the tree and contents links are touch-sized", async ({ page, browser }) => {
  const title = `Chapter${Date.now()}`;
  const chapter = await mk(page.request, title, "## One\n\nA\n\n## Two\n\nB\n\n## Three\n\nC");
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

test("the downloaded snapshot needs no script or server and lists only public releases", async ({ page, browser }, info) => {
  test.setTimeout(90_000);
  const request = page.request;
  const stamp = Date.now();
  const title = `Chapter${stamp}`;
  const upload = await request.post("/api/media", {
    headers: PAGE, multipart: { file: { name: "photo.png", mimeType: "image/png", buffer: Buffer.from(PNG_1X1_B64, "base64") } },
  });
  expect(upload.ok()).toBeTruthy();
  const { url } = await upload.json() as { url: string };
  const chapter = await mk(request, title, [`**FirstEdition${stamp}**`, `[[Retired${stamp}]]`, `![[Retired${stamp}]]`, `![photo](${url})`, `\`\`\`onden-query\ntags: history${stamp}\n\`\`\``, `\`\`\`js\nconst example = ${stamp};\n\`\`\``].join("\n\n"));
  const hidden = await mk(request, `Private${stamp}`, `Secret${stamp}`, { privateNote: true });
  const removed = await mk(request, `Retired${stamp}`, `Withdrawn${stamp}`);
  const home = await mk(request, `Garden${stamp}`, `Read [[${title}]]`);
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

test("the home page draws the saved design on the server, with the tagline under the site name", async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const tag = `home${stamp}`;
  const marker = `HOMEMARK${stamp}`;
  const home = await mk(page.request, `Home ${stamp}`, `# Home ${stamp}\n\n${marker} welcome.`);
  const first = await mk(page.request, `First ${stamp}`, "# First\n\nbody");
  const second = await mk(page.request, `Second ${stamp}`, "# Second\n\nbody");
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

test("with no saved design the home page is the default design", async ({ page }) => {
  const stamp = Date.now();
  const marker = `DEFAULTHOME${stamp}`;
  const home = await mk(page.request, `Default home ${stamp}`, `# Default home\n\n${marker} is the first paragraph.\n\nSecond paragraph.`);
  await markPublished(page.request, home.id);
  const cleared = await page.request.patch("/api/workspace/config", { ...H, data: { chrome: null } });
  requireAdmin(cleared.status() !== 403, "config needs the owner; run on a fresh stack");
  await publishSite(page.request, { home_node_id: home.id });

  // The default design (the box model, 2026-11-01): an intro from the home note, then the article lists.
  const body = await html(page.request, "/site/");
  expect(body).toContain("site-scope");
  expect(body).toMatch(/data-box="home\.hero"[^>]*data-widget="intro"|data-widget="intro"[^>]*data-box="home\.hero"/);
  expect(body).toContain('data-box="home.list"');
  expect(body).toContain(marker);
});

test("a published note has an article page: title, date for date tags, tag links, body, reading time", async ({ page }) => {
  const stamp = Date.now();
  const tag = `topic${stamp}`;
  const marker = `ARTICLE${stamp}`;
  const target = await mk(page.request, `Linked ${stamp}`, "# Linked\n\nthe wikilink target.");
  const article = await mk(page.request, `Article ${stamp}`, `# Article ${stamp}\n\n${marker} text with [[Linked ${stamp}]].\n\n## Section ${stamp}\n\nmore\n\n## Second\n\nmore\n\n## Third\n\nmore`);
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
  const plain = await mk(page.request, `Plain ${stamp}`, "# Plain\n\nundated");
  await markPublished(page.request, plain.id);
  await publishSite(page.request);
  const plainBody = await html(page.request, `/site/${plain.slug}`);
  expect(plainBody).not.toMatch(dateOnly);
  expect(plainBody).toMatch(/<time class="s-date" dateTime="\d{4}-\d{2}-\d{2}">(Updated|更新)/);
});

test("an unknown or unpublished page is a 404 in the site frame, never a redirect", async ({ page }) => {
  const stamp = Date.now();
  const secret = `NOTPUBLIC${stamp}`;
  const hidden = await mk(page.request, `Hidden ${stamp}`, `# Hidden\n\n${secret}`, { privateNote: true });
  await publishSite(page.request);
  for (const path of [`/site/${hidden.slug}`, `/site/no-such-page-${stamp}`, `/site/tag/no-such-tag-${stamp}`]) {
    const res = await page.request.get(path, { maxRedirects: 0 });
    expect(res.status(), path).toBe(404);
    const body = await res.text();
    expect(body, path).toMatch(/找不到這一頁|Page not found/); // the site language an earlier test chose
    expect(body, path).toContain("s-frame-header"); // still in the site's frame
    expect(body, path).not.toContain(secret);
  }
});

test("a tag page lists the tag's published notes; a takedown removes a note everywhere without a republish", async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const tag = `shelf${stamp}`;
  const home = await mk(page.request, `Shelf home ${stamp}`, "# Shelf home\n\nintro");
  const keep = await mk(page.request, `Keep ${stamp}`, "# Keep\n\nstays");
  const drop = await mk(page.request, `Drop ${stamp}`, "# Drop\n\ngoes");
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

test("the owner's CSS applies, scoped to the site, and cannot close its own style tag", async ({ page }) => {
  const stamp = Date.now();
  const mark = `css-${stamp}`;
  const node = await mk(page.request, `Css ${stamp}`, "# Css\n\nbody");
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

test("the header search finds published notes with real links and the only script is the search", async ({ page }) => {
  test.setTimeout(150_000);
  const stamp = Date.now();
  const word = `searchable${stamp}`;
  const note = await mk(page.request, `Search target ${stamp}`, `# Target\n\nthe word ${word} is inside.`);
  const priv = await mk(page.request, `Search private ${stamp}`, `# Private\n\n${word} but never published.`, { privateNote: true });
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

test("a renamed note's old address goes to its new one; taken down, it is a 404 (GAP-240)", async ({ page }) => {
  const stamp = Date.now();
  const node = await mk(page.request, `Plan ${stamp}`, "# Plan\n\nbody");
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
