import { expect, type Page } from "@playwright/test";
import { noiseRecording, recording } from "./siteRecording.mjs";
import { downloadSite, measureSiteDownload, readOfflineSite } from "./siteArchive";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { publishSomeHierarchy, test } from "./siteFixture";
import { hostDefaultDesign } from "./hostContract";
import { PAGE, keepOffSite, publishSite, ready, saveSiteDesign, switchNoteView } from "./helpers";

// Capture real frames in the test browser. A MediaRecorder stream need not
// include a finite duration, so check its decoded size and playback instead.
async function visuals(page: Page) {
  const { png, webm } = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#155d70";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL().split(",")[1];
    ctx.fillStyle = "#b75b23";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const stream = canvas.captureStream(12);
    try {
      const recorder = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp8" });
      const recorded = new Promise<Blob>((resolve, reject) => {
        recorder.ondataavailable = e => resolve(e.data);
        recorder.onerror = () => reject(new Error("Could not record lesson video"));
      });
      recorder.start();
      const start = performance.now();
      do {
        await new Promise(requestAnimationFrame);
        ctx.fillStyle = performance.now() - start < 750 ? "#b75b23" : "#41643b";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      } while (performance.now() - start < 1500);
      recorder.stop();
      return { png, webm: Array.from(new Uint8Array(await (await recorded).arrayBuffer())) };
    } finally {
      for (const track of stream.getTracks()) track.stop();
    }
  });
  return { image: Buffer.from(png, "base64"), video: Buffer.from(webm) };
}

async function upload(page: Page, name: string, mimeType: string, buffer: Buffer) {
  const response = await page.request.post("/api/media", {
    headers: PAGE, multipart: { file: { name, mimeType, buffer } },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return (await response.json() as { url: string }).url;
}

test("a lesson with audio, an image and video works in preview, the scriptless space and the unpacked offline site", async ({ page, browser, makeSiteNote }, info) => {
  await publishSomeHierarchy(makeSiteNote);
  test.setTimeout(90000);
  const title = `Lesson${Date.now()}`;
  const wav = recording();
  const { image, video } = await visuals(page);
  const audioUrl = await upload(page, "lesson.wav", "audio/wav", wav);
  const imageUrl = await upload(page, "slide.png", "image/png", image);
  const videoUrl = await upload(page, "lesson.webm", "video/webm", video);
  const note = await makeSiteNote(title, [
    "Listen to the note.", `![Concert A](${audioUrl})`, `![Lesson slide](${imageUrl})`, `![Clip](${videoUrl})`, "End of lesson.",
  ].join("\n\n"));
  const check = async (tab: Page, surface: "app" | "live" | "zip") => {
    const body = tab.locator(surface === "app" ? ".obsidian-preview" : "[data-space-reader] .s-article__body");
    const player = body.locator("audio[controls]");
    await expect(player).toBeVisible();
    const speed = body.locator("[data-audio-speed]");
    if (surface === "app") await expect(speed).toBeVisible();
    else await expect(speed).toBeHidden();
    await expect.poll(() => player.evaluate((a: HTMLAudioElement) => a.duration)).toBeCloseTo(2);
    const slide = body.locator('img[alt="Lesson slide"]');
    const clip = body.locator("video[controls]");
    await expect(slide).toBeVisible();
    await expect(clip).toBeVisible();
    await expect.poll(() => slide.evaluate((el: HTMLImageElement) => [el.naturalWidth, el.naturalHeight])).toEqual([640, 360]);
    await expect.poll(() => clip.evaluate((el: HTMLVideoElement) => [el.videoWidth, el.videoHeight])).toEqual([640, 360]);
    for (const width of surface === "app" ? [1280, 820, 390] : [1280, 820, 390, 320]) {
      await tab.setViewportSize({ width, height: 844 });
      await player.scrollIntoViewIfNeeded();
      await tab.screenshot({ path: info.outputPath(`lesson-${surface}-${width}.png`) });
      const area = await body.getByText("Listen to the note.", { exact: true }).boundingBox();
      const box = await player.boundingBox();
      expect.soft(Math.abs(box!.width - area!.width), surface + " width " + width).toBeLessThan(2);
      expect.soft(Math.abs(box!.x - area!.x), surface + " left " + width).toBeLessThan(2);
      expect.soft(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      for (const media of [slide, clip]) {
        const frame = await media.boundingBox();
        const label = `${surface} ${width} ${media}`;
        expect.soft(frame!.x, label).toBeGreaterThanOrEqual(area!.x - 1);
        expect.soft(frame!.x + frame!.width, label).toBeLessThanOrEqual(area!.x + area!.width + 1);
        expect.soft(Math.abs(frame!.height - frame!.width * 9 / 16), label).toBeLessThan(2);
      }
      await clip.scrollIntoViewIfNeeded();
      await tab.screenshot({ path: info.outputPath(`visuals-${surface}-${width}.png`) });
    }
    for (const media of [player, clip]) {
      await media.press("Space");
      await expect.poll(() => media.evaluate((el: HTMLMediaElement) => el.currentTime)).toBeGreaterThan(0.75);
    }
  };
  await ready(page, `/?view=notes&node=${note.id}`);
  await switchNoteView(page, "preview");
  await check(page, "app");
  await page.setViewportSize({ width: 1280, height: 844 });
  await switchNoteView(page, "edit");
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false } });
  await publishSite(page.request);
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    const tab = await reader.newPage();
    await tab.goto(new URL(`/site/${note.slug}`, page.url()).href);
    await check(tab, "live");
    // The server may re-encode uploaded PNGs to WebP. Match the anonymous reader's copy.
    const served = await reader.request.get(new URL(imageUrl, tab.url()).href);
    expect(served.ok()).toBe(true);
    const image = await served.body();
    await readOfflineSite(browser, page, info, async offline => {
      await offline.setViewportSize({ width: 320, height: 844 });
      await offline.goto(pathToFileURL(info.outputPath("offline/site/index.html")).href);
      await offline.locator(".s-space-notes > .s-space-fold summary").click();
      await offline.locator(".s-tree").getByRole("link", { name: title, exact: true }).click();
      await check(offline, "zip");
      for (const [selector, bytes] of [["audio", wav], ["img", image], ["video", video]] as const) {
        const src = await offline.locator(`.s-article__body ${selector}`).evaluate((el: HTMLMediaElement | HTMLImageElement) => el.currentSrc);
        expect(src.startsWith(pathToFileURL(info.outputPath("offline/media")).href + "/"), selector).toBe(true);
        expect((await readFile(new URL(src))).equals(bytes), selector).toBe(true);
      }
    });
  } finally {
    await reader.close();
  }
});

test("two articles and their earlier editions share one recording until its owner goes off site", async ({ page, browser, makeSiteNote }, info) => {
  test.setTimeout(90000);
  const wav = recording();
  const url = await upload(page, "shared.wav", "audio/wav", wav);
  const filename = url.split("/").at(-1)!;
  const stamp = Date.now();
  const owner = await makeSiteNote(`Lecture${stamp}`, `Lesson\n\n![Lecture](${url})`);
  const other = await makeSiteNote(`Review${stamp}`, `Review\n\n![Replay](${url})`);
  await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false } });
  await publishSite(page.request);
  const { id } = await (await page.request.get("/api/site")).json() as { id: string };
  const paths = (slug: string) => [`site/${slug}/index.html`, `site/history/${id}/${slug}/index.html`];
  const reader = await browser.newContext({ javaScriptEnabled: false, storageState: { cookies: [], origins: [] } });
  try {
    for (const stage of ["first", "second", "withdrawn"] as const) {
      if (stage === "second") await publishSite(page.request);
      if (stage === "withdrawn") await keepOffSite(page.request, owner.id);
      const withdrawn = stage === "withdrawn";
      const audio = await reader.request.get(url);
      if (withdrawn) expect([403, 404]).toContain(audio.status());
      else expect((await audio.body()).equals(wav)).toBe(true);
      for (const path of ["/api/site", `/site/${other.slug}/`, "/site/feed.xml"]) {
        const served = await reader.request.get(path);
        expect(served.ok(), path).toBe(true);
        expect((await served.text()).includes(filename), path).toBe(!withdrawn);
      }
      const { zip, zipBytes } = await downloadSite(page);
      const copies: string[] = [];
      for (const file of Object.values(zip.files)) {
        if (file.dir) continue;
        const content = await file.async("nodebuffer");
        if (content.includes(wav)) copies.push(file.name);
        if (withdrawn) expect.soft(file.name.includes(filename) || content.includes(filename), file.name).toBe(false);
      }
      expect(copies).toEqual(withdrawn ? [] : [`media/${filename}`]);
      const pages = [owner, other].flatMap(note => paths(note.slug).slice(0, stage === "first" ? 1 : 2));
      for (const path of pages) {
        const file = zip.file(path);
        if (withdrawn && paths(owner.slug).includes(path)) {
          expect(file).toBeNull();
          continue;
        }
        expect(file, path).not.toBeNull();
        const sources = await page.evaluate(({ html, path }) => {
          const doc = new DOMParser().parseFromString(html, "text/html");
          return Array.from(doc.querySelectorAll("article audio"), a =>
            new URL(a.getAttribute("src")!, "https://copy.invalid/" + path).pathname);
        }, { html: await file!.async("string"), path });
        expect.soft(sources, path).toEqual(withdrawn ? [] : [`/media/${filename}`]);
      }
      const mediaBytes = await zip.file(`media/${filename}`)?.async("nodebuffer");
      expect(mediaBytes?.equals(wav) ?? false).toBe(!withdrawn);
      await writeFile(info.outputPath(stage + ".json"), JSON.stringify({ zipBytes, copies: copies.length, mediaBytes: mediaBytes?.length ?? 0 }));
    }
  } finally { await reader.close(); }
});

// Keep the article count and the byte length of each upload fixed. The ZIP
// directory separates the compressed media from revisions, search and headers.
test.describe("static download size", () => {
  test.use({ singlePublishingSpace: true });
  for (const mode of ["none", "shared", "distinct"] as const) {
    test(`four articles over three releases, attachments: ${mode}`, async ({ page, makeSiteNote }, info) => {
      test.setTimeout(90000);
      const files = new Map<string, Buffer>();
      const notes = [];
      let source = "";
      for (let i = 0; i < 4; i++) {
        if (mode === "distinct" || (mode === "shared" && i === 0)) {
          // Deterministic, hard-to-compress samples instead of the repeating tone.
          const wav = noiseRecording(i);
          const url = await upload(page, `lesson-${i}.wav`, "audio/wav", wav);
          source = url.replace(/^\/api\//, "");
          files.set(source, wav);
        }
        const text = "Lesson notes" + (source ? `\n\n![Lecture](/api/${source})` : "");
        const note = await makeSiteNote(`Lecture ${i}`, text);
        notes.push({ slug: note.slug, source });
      }
      expect(files.size).toBe(mode === "none" ? 0 : mode === "shared" ? 1 : 4);
      await saveSiteDesign(page.request, { ...hostDefaultDesign(), reading: { cover: false, preview: false } });
      const releases: string[] = [];
      for (let edition = 1; edition <= 3; edition++) {
        await publishSite(page.request);
        // The ZIP holds every public page of the site, other specs' too: count only the four of this test.
        const mine = (name: string) => notes.some(({ slug }) => name.endsWith(`/${slug}/index.html`));
        const { archive, media, sizes } = await measureSiteDownload(page, mine);
        expect(media.sort()).toEqual([...files.keys()].sort());
        for (const [path, wav] of files) expect(wav.equals(archive[path]), path).toBe(true);
        for (const { slug, source } of notes) {
          const paths = [`site/${slug}/index.html`, ...releases.map(id => `site/history/${id}/${slug}/index.html`)];
          for (const path of paths) {
            const html = Buffer.from(archive[path]).toString();
            if (source) expect(html.includes("../".repeat(path.split("/").length - 1) + source), path).toBe(true);
            else expect(html, path).not.toContain("<audio");
          }
        }
        const history = Object.keys(archive).filter(name => name.startsWith("site/history/") && mine(name));
        expect(history).toHaveLength(notes.length * releases.length);
        expect(sizes.mediaCompressed > 0).toBe(mode !== "none");
        expect(sizes.historyCompressed > 0).toBe(edition > 1);
        await writeFile(info.outputPath(`${mode}-${edition}.json`), JSON.stringify({
          mode, edition, history: history.length, files: media.length, ...sizes,
        }) + "\n");
        const site = await page.request.get("/api/site");
        expect(site.ok()).toBe(true);
        releases.push((await site.json()).id);
      }
    });
  }
});
