// A note whose pages are a PDF of made-up Chinese in many small Type 3 fonts: open it, select a line of its text, zoom in —
// the selection stays on the words.
import { makePdf } from "../probes/pdfScrollEnv.mjs";
import { apiOf, uploadPdf } from "../browser-app/lib/pdfNote.mjs";

const NOTE = "00000000-0000-4000-8000-0000000e3275";
const sure = (ok, what) => { if (!ok) throw new Error(what); };
const line = (page) => page.locator('[data-pdf-page="1"] .pdf-text-layer span[role="presentation"]').nth(30);

export default {
  name: "PDF 筆記的選字",
  open: "?view=notes",
  steps: [
    ["打開 PDF 筆記", async (page, { base }) => {
      const url = await uploadPdf(page, makePdf({ pages: 3, type3Fonts: 32, weight: 0.2 }), "screens.pdf");
      const call = apiOf(page);
      await call("POST", "/api/nodes", { id: NOTE, title: "PDF 選字（測試）", markdown: "" });
      await call("PUT", `/api/nodes/${NOTE}/attributes/pdf_url`, { value: url, value_type: "text" });
      await page.waitForTimeout(800);
      await page.goto(`${base}?view=notes&node=${NOTE}&lens=editor`);
      await line(page).waitFor({ timeout: 60_000 });
      await page.waitForTimeout(1500);
    }],
    ["拖過一行字", async (page) => {
      const box = await line(page).boundingBox();
      await page.mouse.move(box.x + 1, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width + 60, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();
      sure(await page.evaluate(() => String(getSelection()).length > 0), "沒有選到字");
    }],
    ["放大：選取仍在同樣的字上", async (page) => {
      const selected = await page.evaluate(() => String(getSelection()));
      const box = await line(page).boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -120);
      await page.keyboard.up("Control");
      await page.waitForTimeout(1500);
      sure((await page.evaluate(() => String(getSelection()))) === selected, "放大後選取變了");
      sure((await line(page).boundingBox()).width > box.width * 1.1, "沒有放大");
    }],
  ],
};
