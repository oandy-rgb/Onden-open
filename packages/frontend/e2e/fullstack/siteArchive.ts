import { expect, type Browser, type Page, type TestInfo } from "@playwright/test";
import { unzipSync } from "fflate";
import JSZip from "jszip";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

async function downloadSiteBytes(page: Page) {
  const download = await page.request.get("/api/export-static");
  expect(download.ok()).toBe(true);
  return download.body();
}

export async function downloadSite(page: Page) {
  const bytes = await downloadSiteBytes(page);
  const zip = await JSZip.loadAsync(bytes);
  // JSZip keys entries by path. Check the central directory count as well
  // so another copy under the same name cannot silently replace the first.
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThanOrEqual(0);
  expect(bytes.readUInt16LE(end + 10)).toBe(Object.keys(zip.files).length);
  return { zip, zipBytes: bytes.length };
}

async function unpackSite(zip: JSZip, info: TestInfo) {
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue;
    const out = info.outputPath("offline", file.name);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, await file.async("nodebuffer"));
  }
}

// JSZip does not expose compressed sizes. Count all entries, but only
// inflate the article pages and media that the measurement verifies.
// The download is the whole site: pages that other specs published and left public are in its
// history too. `ownsHistory` says which history file is the caller's, and only those are counted.
export async function measureSiteDownload(page: Page, ownsHistory: (name: string) => boolean = () => true) {
  const bytes = await downloadSiteBytes(page);
  let mediaCompressed = 0, historyCompressed = 0, unpacked = 0;
  const media: string[] = [];
  const archive = unzipSync(bytes, {
    filter({ name, size, originalSize }) {
      unpacked += originalSize;
      if (name.startsWith("media/")) {
        media.push(name);
        mediaCompressed += size;
      }
      if (name.startsWith("site/history/") && ownsHistory(name)) historyCompressed += size;
      return name.startsWith("media/") || name.endsWith(".html");
    },
  });
  const mediaBytes = media.reduce((sum, path) => sum + archive[path].length, 0);
  return { archive, media, sizes: { mediaBytes, mediaCompressed, historyCompressed, unpacked, zipBytes: bytes.length } };
}

// A ZIP should open on a device that has never seen the site. Start offline
// with no live reader cache, app storage, sign-in cookies or JavaScript.
export async function readOfflineSite(browser: Browser, page: Page, info: TestInfo, visit: (tab: Page) => Promise<void>) {
  const reader = await browser.newContext({ offline: true, javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    await unpackSite((await downloadSite(page)).zip, info);
    const tab = await reader.newPage();
    expect(await tab.evaluate(() => navigator.onLine)).toBe(false);
    await visit(tab);
  } finally {
    await reader.close();
    await rm(info.outputPath("offline"), { recursive: true, force: true });
  }
}
