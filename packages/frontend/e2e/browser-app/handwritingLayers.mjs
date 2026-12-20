#!/usr/bin/env node
// Text boxes and pictures on a note's 「手寫」 tab with PDF pages, in a real engine:
//   1. 「插入」 a picture on the PDF's first page → drag it → pull a corner (bigger) → the Text tool, a box, typed;
//   2. reload → the picture and the box are still there, the picture where it was left, the same size;
//   3. ⋯ › 「刪除這一頁…」 → the picture and the box leave with the page (on screen and stored) → 「復原」 → both come back.
// Two windows: a desktop (1280 × 800) and the owner's tablet size (1204 × 714, touch screen, two device pixels). The pointer is
// Playwright's mouse on both: no finger or pen, and the tablet window is an emulation, not the device.
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/handwritingLayers.mjs [chromium|tablet] [--dir dist-browser] [--shots dir]
// Without an engine both windows run. Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved, VIEWPORTS, TABLET_PROFILES } from "../layout-audit/env.mjs";
import { appApi, smallPdf, smallPng, until } from "./lib/pageNote.mjs";

const arg = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : null;
const RUNS = [
  { name: "chromium", vp: VIEWPORTS.find((v) => v.id === "1280") },
  { name: "tablet", vp: TABLET_PROFILES.find((v) => v.id === "tablet-1204") },
].filter((run) => !arg || run.name === arg);
const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite(process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : "dist-browser");
for (const { name, vp } of RUNS) {
  console.log(`\n== ${name} (${vp.width}×${vp.height})`);
  const { page, errors, context } = await openApp(browser, site, vp, { seed: false });
  try {
    await context.route("**/pdf.worker.min.mjs", (route) => route.fulfill({ path: new URL("../../public/pdf.worker.min.mjs", import.meta.url).pathname, contentType: "text/javascript" }));
    const shot = async (label) => { if (shots) await page.screenshot({ path: join(shots, `${name}-${label}.png`) }); };
    const { call, attr, upload } = appApi(page);
    const wait = (probe, ms) => until(page, probe, ms);
    const NOTE = "00000000-0000-4000-8000-0000000e2487";
    const url = await upload(smallPdf(2), "lecture.pdf", "application/pdf");
    await call("POST", "/api/nodes", { id: NOTE, title: "手寫分頁的圖和字", markdown: "" });
    await call("PUT", `/api/nodes/${NOTE}/attributes/note_pages`, { value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: url, from: 1, to: 2 }] }), value_type: "text" });
    const view = await call("POST", `/api/nodes/${NOTE}/views`, { name: "PDF", layout: "handwriting" });
    await waitSaved(page);
    const KEY = "r1:1";
    const sheet = () => page.locator(`[data-page-key="${KEY}"]`);
    const open = async () => {
      await page.goto(`${site.base}?view=notes&node=${NOTE}&lens=editor&tab=${view.id}`);
      await sheet().waitFor({ timeout: 60_000 });
      await page.locator(`[data-page-key="${KEY}"] [data-pdf-page]`).waitFor({ state: "attached", timeout: 30_000 });
      await page.waitForTimeout(800);
    };
    const pictures = async () => { try { return JSON.parse(await attr(NOTE, "page_images"))?.pages?.[KEY]?.images ?? []; } catch { return []; } };
    const boxes = async () => { try { return JSON.parse(await attr(NOTE, "page_text"))?.pages?.[KEY]?.boxes ?? []; } catch { return []; } };
    /** Where the picture is on its page, in CSS pixels from the page's corner. */
    const placed = async () => {
      const [img, at] = await Promise.all([sheet().locator("[data-page-image]").first().boundingBox(), sheet().boundingBox()]);
      return img && at ? { x: Math.round(img.x - at.x), y: Math.round(img.y - at.y), w: Math.round(img.width), h: Math.round(img.height) } : null;
    };
    const dragBy = async (locator, dx, dy) => {
      const b = await locator.boundingBox();
      const x = b.x + b.width / 2, y = b.y + b.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
      await page.mouse.move(x + dx, y + dy, { steps: 4 });
      await page.mouse.up();
    };

    await open();
    check(await page.locator("[data-ink-insert]").count() === 1, "the toolbar has 「插入」 on a PDF 手寫 tab");
    check(await page.locator('[data-ink-tool="text"]').count() === 1, "and the Text tool");

    // 1 — insert, move, resize, a text box.
    await page.locator('[data-ink-insert-input="library"]').setInputFiles(smallPng());
    check(await wait(async () => (await pictures()).length === 1), "the inserted picture is stored under the PDF page's key", JSON.stringify(await pictures()));
    await sheet().locator("[data-page-image]").first().waitFor({ timeout: 15_000 });
    // Over the PDF page's picture, under the strokes.
    const stack = await sheet().evaluate((el) => {
      const pdf = el.querySelector("[data-pdf-page]"), art = el.querySelector(".page-image-layer--art"), ink = el.querySelector(".page-ink-surface");
      const before = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
      return { pdfUnderPictures: before(pdf, art), picturesUnderInk: before(art, ink) || (art && ink && Number(getComputedStyle(art).zIndex || 0) <= Number(getComputedStyle(ink).zIndex || 0)) };
    });
    check(stack.pdfUnderPictures, "the picture sits over the PDF page", JSON.stringify(stack));
    const inserted = (await pictures())[0];
    await dragBy(sheet().locator("[data-page-image-box]").first(), 90, 70);
    check(await wait(async () => { const p = (await pictures())[0]; return p && (p.x !== inserted.x || p.y !== inserted.y); }), "dragging moves it (stored)", JSON.stringify((await pictures())[0]));
    const moved = (await pictures())[0];
    await sheet().locator("[data-page-image-box]").first().click();
    await dragBy(sheet().locator('[data-page-image-handle="se"]').first(), 60, 45);
    check(await wait(async () => { const p = (await pictures())[0]; return p && p.w > moved.w + 5; }), "a corner makes it bigger (stored)", `${moved.w} → ${(await pictures())[0]?.w}`);
    await page.locator('[data-ink-tool="text"]').first().click();
    const at = await sheet().boundingBox();
    const view0 = page.viewportSize();
    await page.mouse.click(at.x + at.width * 0.15, Math.max(at.y, 0) + Math.min(at.height, view0.height - Math.max(at.y, 0)) * 0.75);
    await page.locator(`[data-page-key="${KEY}"] .page-text-input`).first().waitFor({ timeout: 10_000 });
    await page.keyboard.type("第三週重點");
    check(await wait(async () => (await boxes()).some((b) => b.text === "第三週重點")), "the typed box is stored under the same page", JSON.stringify(await boxes()));
    await page.locator('[data-ink-tool="hand"]').first().click();
    const before = { picture: (await pictures())[0], at: await placed() };
    await shot("1-added");

    // 2 — reload.
    await waitSaved(page);
    await open();
    check(await sheet().locator("[data-page-image]").count() === 1, "after a reload the picture is on the page");
    check((await sheet().locator("[data-page-text-box]").allInnerTexts()).some((t) => t.includes("第三週重點")), "and the text box with its words");
    const after = { picture: (await pictures())[0], at: await placed() };
    check(JSON.stringify([after.picture?.x, after.picture?.y, after.picture?.w, after.picture?.h]) === JSON.stringify([before.picture.x, before.picture.y, before.picture.w, before.picture.h]), "stored where and as big as it was left", JSON.stringify(after.picture));
    check(!!after.at && !!before.at && Math.abs(after.at.x - before.at.x) <= 2 && Math.abs(after.at.y - before.at.y) <= 2 && Math.abs(after.at.w - before.at.w) <= 2, "drawn in the same place on the page", `${JSON.stringify(before.at)} → ${JSON.stringify(after.at)}`);
    await shot("2-reloaded");

    // 3 — delete the page, then undo.
    await sheet().evaluate((el) => el.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(400);
    await page.locator("[data-pdf-more]").first().click();
    await page.locator("[data-page-delete]").click();
    const dialog = page.locator(".confirm-dialog");
    await dialog.waitFor();
    await dialog.locator(".ui-btn--danger").click();
    check(await wait(async () => (await page.locator(`[data-page-key="${KEY}"]`).count()) === 0), "the page left the tab, its picture and box with it");
    check(await wait(async () => (await pictures()).length === 0 && (await boxes()).length === 0), "and left page_images and page_text");
    await shot("3-deleted");
    await page.locator(".toast-action").first().click();
    check(await wait(async () => (await sheet().locator("[data-page-image]").count()) === 1), "「復原」 brings the page back with its picture");
    check(await wait(async () => (await sheet().locator("[data-page-text-box]").count()) === 1), "and its text box");
    check(await wait(async () => (await pictures()).length === 1 && (await boxes()).length === 1), "and both are stored again");
    await shot("4-undone");
    check(errors.length === 0, "no page errors", errors.join(" | "));
  } catch (error) {
    if (shots) await page.screenshot({ path: join(shots, `${name}-failed.png`) }).catch(() => {});
    check(false, `${name}: the script ran to the end`, String(error?.stack ?? error).slice(0, 400));
  }
  await context.close();
}
await browser.close();
await site.close?.();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
