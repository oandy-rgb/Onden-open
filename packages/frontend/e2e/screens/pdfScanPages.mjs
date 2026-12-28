// A note whose pages are scans, one of each kind pdf.js decodes with its WebAssembly files (CCITT, JBIG2, JPEG 2000):
// the pages show their pictures, and when those files cannot be had a page says so instead of staying blank.
import { partlyBrokenPdf, scanPdf } from "../../src/test/helpers/scanPdf.mjs";
import { apiOf, uploadPdf } from "../browser-app/lib/pdfNote.mjs";

const NOTE = "00000000-0000-4000-8000-0000000e3280";
const PARTLY = "00000000-0000-4000-8000-0000000e3281";
const sharp = (page, n) => page.locator(`[data-pdf-page="${n}"][data-pdf-picture="sharp"]`);

/** A note of the PDF `bytes`. */
async function pdfNote(page, id, title, bytes) {
  const url = await uploadPdf(page, bytes, "scan.pdf");
  const call = apiOf(page);
  await call("POST", "/api/nodes", { id, title, markdown: "" });
  await call("PUT", `/api/nodes/${id}/attributes/pdf_url`, { value: url, value_type: "text" });
  await page.waitForTimeout(800);
}

async function openScan(page, base, id = NOTE) {
  await page.goto(`${base}?view=notes&node=${id}&lens=editor`);
  await sharp(page, 1).waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1500);
}

export default {
  name: "掃描的 PDF",
  open: "?view=notes",
  steps: [
    ["打開掃描的 PDF：第一頁有黑條", async (page, { base }) => {
      await pdfNote(page, NOTE, "掃描頁（測試）", scanPdf(["ccitt", "jbig2", "jpx"]));
      await openScan(page, base);
    }],
    ["捲到第三頁（JPEG 2000 是灰色）", async (page) => {
      await page.locator('[data-pdf-page="3"]').scrollIntoViewIfNeeded();
      await sharp(page, 3).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1000);
    }],
    ["解碼檔拿不到時：頁面上有一句話", async (page, { base }) => {
      // Answered with nothing rather than refused: a refused request is a console error of its own.
      await page.context().route("**/pdfjs/**", (route) => route.fulfill({ body: "", contentType: "text/javascript" }));
      await openScan(page, base);
      await page.locator('[data-pdf-page="1"] .pdf-page-unshown').waitFor({ timeout: 30_000 });
    }],
    ["只缺一張小圖：那句話在頁面上緣，字照樣讀得到", async (page, { base }) => {
      await pdfNote(page, PARTLY, "缺一張小圖（測試）", partlyBrokenPdf());
      await openScan(page, base, PARTLY);
      await page.locator('[data-pdf-page="1"] .pdf-page-unshown').waitFor({ timeout: 30_000 });
    }],
  ],
};
