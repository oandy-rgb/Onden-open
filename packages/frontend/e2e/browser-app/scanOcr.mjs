#!/usr/bin/env node
// A scanned PDF page in a note (issue #2497, PR A), in a real engine with real text recognition (tesseract.js, its files served by the
// browser build itself under /ocr/): the self-made sample (lib/scanSample.mjs: four lines of Chinese and English drawn as a picture,
// no text layer) as a note's pages →
//   1. the 「手寫」 tab reads the page: the reading bar shows, then goes; `pdf_lines` holds the page as source "ocr" with boxes, and
//      `pdf_text` its text; the recognised text is like the sample's (similarity ≥ OCR_MIN_SIMILARITY);
//   2. the page has a text layer made of the recognised lines (the same pdf.js layer as a page with text): a word in it can be
//      selected (the selection reads it);
//   3. 「劃線」 over a recognised line → an excerpt in the note's text, a mark on the page; after a reload (no new reading) still there;
//   4. the server's search finds a recognised word.
// Desktop (1280×800) and the owner's tablet size (1204×714, touch), one pass each.
//   npm run build:browser (repo root), then: node e2e/browser-app/scanOcr.mjs [desktop|tablet|phone] [--dir dist-browser] [--shots <folder>]
// --shots: pictures of the page while it is read, after, and with the mark (for a pull request's evidence).
// The pointer is a mouse (Playwright's mouse events), on the tablet size too: a finger or a pen is not tested here (the owner's
// tablet is, by hand).
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";
import { apiOf, untilOf, uploadPdf, makePdfPagesNote, openPagesTab, pickTool, dragAcrossSpan, servePdfWorker } from "./lib/pdfNote.mjs";
import { SCAN_SAMPLE_LINES, scanSampleBytes, similarity } from "./lib/scanSample.mjs";

/** The recognised text must be at least this like the sample's (1 − edit distance / length, white space ignored). */
const OCR_MIN_SIMILARITY = 0.8;
const which = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "desktop";
const vp = which === "tablet" ? { id: "tablet", width: 1204, height: 714, touch: true } : VIEWPORTS.find((v) => v.id === (which === "phone" ? "pixel5" : "1280"));
const failures = [];
const shotsDir = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const shoot = async (page, name) => { if (shotsDir) await page.screenshot({ path: `${shotsDir}/scan-${which}-${name}.png` }); };
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  [${which}] ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite(process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : "dist-browser");
try {
  const { page, errors, context } = await openApp(browser, site, vp, { seed: false });
  await servePdfWorker(context);
  if (process.argv.includes("--verbose")) page.on("console", (m) => console.log("console:", m.type(), m.text().slice(0, 300)));
  const call = apiOf(page);
  const until = untilOf(page);
  const attr = async (id, key) => (await call("GET", `/api/nodes/${id}/attributes?keys=${key}`)).find((a) => a.key === key)?.value ?? null;
  const body = async (id) => (await call("GET", `/api/nodes/${id}`)).markdown ?? "";

  const url = await uploadPdf(page, scanSampleBytes(), "scan.pdf");
  const NOTE = "00000000-0000-4000-8000-0000000c2497";
  const tab = await makePdfPagesNote(call, { id: NOTE, title: "Scanned biology", url });
  await waitSaved(page);
  const ocrRequests = [];
  page.on("request", (r) => { if (new URL(r.url()).pathname.includes("/ocr/")) ocrRequests.push(new URL(r.url()).pathname); });

  // 1 — the page is read
  const started = Date.now();
  await openPagesTab(page, site, { id: NOTE, tab });
  check(await until(async () => (await page.locator("[data-scan-reading]").count()) === 1, 20_000), "the reading bar shows while the scanned page is read");
  await shoot(page, "1-reading");
  check(await until(async () => JSON.parse((await attr(NOTE, "pdf_lines")) ?? "{}")["r1:1"]?.source === "ocr", 180_000), "pdf_lines holds the page as recognised text", `${Math.round((Date.now() - started) / 1000)} s`);
  const stored = JSON.parse((await attr(NOTE, "pdf_lines")) ?? "{}")["r1:1"];
  const recognised = (stored?.lines ?? []).map((l) => l.text).join("\n");
  console.log(`recognised:\n${recognised}`);
  check(stored?.lines?.length >= 3 && stored.lines.every((l) => l.box.length === 4 && l.box[2] > 0 && l.box[3] > 0 && l.box[0] + l.box[2] <= 1001), "each line has a box on the page (1000 wide)", JSON.stringify(stored?.lines?.[0]?.box));
  const score = similarity(recognised, SCAN_SAMPLE_LINES.join("\n"));
  check(score >= OCR_MIN_SIMILARITY, `the recognised text is like the sample's (≥ ${OCR_MIN_SIMILARITY})`, score.toFixed(3));
  // pdf_text is written right after pdf_lines (lib/pdf/pdfPageText.ts): wait for it.
  check(await until(async () => JSON.parse((await attr(NOTE, "pdf_text")) ?? "{}")["r1:1"] === recognised, 20_000), "pdf_text holds the same text, made from the lines");
  check(ocrRequests.length > 0 && ocrRequests.every((p) => p.startsWith("/ocr/") || p.includes("/ocr/")), "the recognition files come from the site itself", [...new Set(ocrRequests)].join(", ").slice(0, 200));
  check(await until(async () => (await page.locator("[data-scan-reading]").count()) === 0, 20_000), "the reading bar goes when every page is read");
  await shoot(page, "2-read");

  // 2 — the text layer of the scanned page, and a word selected in it
  const layer = page.locator('.pdf-text-layer[data-pdf-text="ocr"]');
  check(await until(async () => (await layer.locator("span", { hasText: "Mitochondria" }).count()) >= 1, 20_000), "the scanned page has a text layer made of its recognised lines");
  const selected = await page.evaluate(() => {
    const span = [...document.querySelectorAll('.pdf-text-layer[data-pdf-text="ocr"] span')].find((s) => s.textContent.includes("Mitochondria"));
    if (!span) return "";
    const node = span.firstChild, at = node.textContent.indexOf("Mitochondria");
    const range = document.createRange();
    range.setStart(node, at); range.setEnd(node, at + "Mitochondria".length);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    return getSelection().toString();
  });
  check(selected === "Mitochondria", "a word of the scanned page can be selected", JSON.stringify(selected));
  const spanBox = await layer.locator("span", { hasText: "Mitochondria" }).first().boundingBox();
  const sheet = await page.locator('[data-page-key="r1:1"]').boundingBox();
  check(spanBox && sheet && spanBox.y > sheet.y && spanBox.y < sheet.y + sheet.height * 0.4 && spanBox.x > sheet.x, "the line's text sits where the line is on the page", JSON.stringify(spanBox));
  await page.evaluate(() => getSelection().removeAllRanges());

  // 3 — 劃線 over a recognised line, and still there after a reload
  await pickTool(page, "mark");
  await dragAcrossSpan(page, "Mitochondria", 0.6);
  const markButton = page.locator(".pdf-mark-bar .pdf-mark-action--main");
  check(await until(async () => (await markButton.count()) === 1), "a drag over the recognised words offers 「劃線」");
  await markButton.click();
  check(await until(async () => (await body(NOTE)).includes(`${url}#page=1:~:text=`)), "the note's text has an excerpt of the scanned page", JSON.stringify((await body(NOTE)).slice(0, 160)));
  check(await until(async () => (await page.locator("[data-pdf-mark]").count()) >= 1), "the page shows a mark over the words");
  await shoot(page, "3-marked");
  await waitSaved(page);
  const before = ocrRequests.length;
  await openPagesTab(page, site, { id: NOTE, tab });
  check(await until(async () => (await page.locator("[data-pdf-mark]").count()) >= 1, 30_000), "after a reload the mark is still drawn (found on the recognised lines)");
  check(ocrRequests.length === before && (await page.locator("[data-scan-reading]").count()) === 0, "and the page is not read again");

  // 4 — search finds a recognised word
  const found = await call("GET", `/api/nodes/search?q=${encodeURIComponent("Mitochondria")}`);
  check(found.some((n) => n.id === NOTE), "the server's search finds a recognised word", found.map((n) => n.title).join(", "));

  check(errors.length === 0, "no page errors", errors.join(" | "));
} finally {
  await browser.close();
  await site.close?.();
}
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log(`\nall checks passed [${which}]`);
