#!/usr/bin/env node
// 「引用」 an area of a scanned PDF page, and search into a PDF's text (issue #2497, PR B), in a real engine with real text recognition:
// the self-made sample (lib/scanSample.mjs) as a note's pages, read by the 「手寫」 tab →
//   1. the 「引用」 tool, a frame around the last line, 「加到內容」 → the note's text ends with the area's embed;
//   2. another note holding that embed is found by search by a word that is only in the picture (the quoted area's text), and the
//      note quoting another area is not;
//   3. the PDF note is found too, with the page and line of the hit; opening it from the search palette scrolls its 「手寫」 tab to that
//      line (the line's text is near the top of the view).
// Desktop (1280×800) and the owner's tablet size (1204×714, touch), one pass each.
//   npm run build:browser (repo root), then: node e2e/browser-app/regionQuoteText.mjs [desktop|tablet] [--dir dist-browser] [--shots <folder>]
// The pointer is a mouse (Playwright's mouse events), on the tablet size too; the owner's tablet is tested by hand.
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";
import { apiOf, untilOf, uploadPdf, makePdfPagesNote, openPagesTab, pickTool, servePdfWorker } from "./lib/pdfNote.mjs";
import { scanSampleBytes } from "./lib/scanSample.mjs";

const which = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "desktop";
const vp = which === "tablet" ? { id: "tablet", width: 1204, height: 714, touch: true } : VIEWPORTS.find((v) => v.id === "1280");
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  [${which}] ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };
const shotsDir = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
const shoot = async (page, name) => { if (shotsDir) await page.screenshot({ path: `${shotsDir}/quote-${which}-${name}.png` }); };

const browser = await launch();
const site = await startSite(process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : "dist-browser");
try {
  const { page, errors, context } = await openApp(browser, site, vp, { seed: false });
  await servePdfWorker(context);
  const call = apiOf(page);
  const until = untilOf(page);
  const attr = async (id, key) => (await call("GET", `/api/nodes/${id}/attributes?keys=${key}`)).find((a) => a.key === key)?.value ?? null;
  const body = async (id) => (await call("GET", `/api/nodes/${id}`)).markdown ?? "";

  const url = await uploadPdf(page, scanSampleBytes(), "scan.pdf");
  const NOTE = "00000000-0000-4000-8000-0000000b2497";
  const TITLE = "Scanned botany";
  const tab = await makePdfPagesNote(call, { id: NOTE, title: TITLE, url });
  await waitSaved(page);
  await openPagesTab(page, site, { id: NOTE, tab });
  check(await until(async () => JSON.parse((await attr(NOTE, "pdf_lines")) ?? "{}")["r1:1"]?.source === "ocr", 180_000), "the scanned page is read");
  const lines = JSON.parse(await attr(NOTE, "pdf_lines"))["r1:1"].lines;
  const last = lines.find((l) => /Photosynthesis/i.test(l.text));
  check(!!last, "the last line is among the recognised lines", JSON.stringify(lines.map((l) => l.text)));

  // 1 — 引用 a frame around the last line
  await pickTool(page, "quote");
  const sheet = await page.locator('[data-page-key="r1:1"] .page-ink-surface').boundingBox();
  const k = sheet.width / 1000;
  const [x, y, w, h] = last.box;
  await page.mouse.move(sheet.x + (x - 15) * k, sheet.y + (y - 15) * k);
  await page.mouse.down();
  await page.mouse.move(sheet.x + (x + w + 15) * k, sheet.y + (y + h + 15) * k, { steps: 12 });
  await page.mouse.up();
  const add = page.locator(".ink-region-bar .ink-region-copy").first();
  check(await until(async () => (await add.count()) === 1), "a frame around the line offers 「加到內容」");
  await shoot(page, "1-frame");
  await add.click();
  const embedRe = /!\[\[[^\]]*\|ink=r1:1@\d+,\d+,\d+,\d+\]\]/;
  check(await until(async () => embedRe.test(await body(NOTE))), "the note's text ends with the area's embed", JSON.stringify((await body(NOTE)).slice(-80)));
  const embed = embedRe.exec(await body(NOTE))?.[0] ?? "";
  await waitSaved(page);

  // 2 — a note quoting that area is found by a word only in the picture; one quoting another area is not
  const QUOTING = "00000000-0000-4000-8000-0000000b2498";
  const OTHER = "00000000-0000-4000-8000-0000000b2499";
  await call("POST", "/api/nodes", { id: QUOTING, title: "Quoting note", markdown: `What I want to remember:\n\n${embed}\n` });
  const first = lines[0].box;
  await call("POST", "/api/nodes", { id: OTHER, title: "Quoting another line", markdown: `![[${TITLE}|ink=r1:1@${Math.round(first[0] - 10)},${Math.round(first[1] - 10)},${Math.round(first[2] + 20)},${Math.round(first[3] + 20)}]]\n` });
  await waitSaved(page);
  const found = await call("GET", `/api/nodes/search?q=${encodeURIComponent("Photosynthesis")}`);
  const quoting = found.find((r) => r.id === QUOTING);
  check(quoting?.quoted === true && /Photosynthesis/i.test(quoting.snippet?.text ?? ""), "search finds the note quoting the area by a word in the picture", JSON.stringify(quoting ?? null));
  check(!found.some((r) => r.id === OTHER), "and not the note quoting another line");
  const pdf = found.find((r) => r.id === NOTE);
  check(pdf?.pdf_hit?.page === "r1:1" && Math.abs(pdf.pdf_hit.y - y) < 2, "the PDF note is found with the page and line of the hit", JSON.stringify(pdf?.pdf_hit ?? null));

  // 3 — opened from the search palette: its 「手寫」 tab at that line
  await page.goto(`${site.base}?view=notes&node=${QUOTING}&lens=editor`);
  const palette = page.locator(".palette-modal");
  check(await until(async () => {
    if ((await palette.count()) > 0) return true;
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+k");
    await page.waitForTimeout(500);
    return (await palette.count()) > 0;
  }, 30_000), "Ctrl+K opens the search palette");
  await page.keyboard.type("Photosynthesis");
  const row = page.locator(".palette-modal .palette-item", { hasText: TITLE }).first();
  check(await until(async () => (await row.count()) === 1, 15_000), "the search palette lists the PDF note");
  await row.click();
  await page.locator('[data-page-key="r1:1"]').waitFor({ timeout: 60_000 });
  const lineAtTop = async () => {
    const span = await page.locator(".pdf-text-layer span", { hasText: "Photosynthesis" }).first().boundingBox();
    const scroller = await page.locator(".pagebook-scroll, .pagebook").first().boundingBox();
    return span && scroller && span.y >= scroller.y - 2 && span.y <= scroller.y + scroller.height * 0.4 ? `${Math.round(span.y - scroller.y)} px below the top` : false;
  };
  const near = await until(lineAtTop, 20_000);
  check(near, "the 「手寫」 tab is scrolled to the line of the hit", String(await lineAtTop()));
  await shoot(page, "2-jumped");

  check(errors.length === 0, "no page errors", errors.join(" | "));
} finally {
  await browser.close();
  await site.close?.();
}
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log(`\nall checks passed [${which}]`);
