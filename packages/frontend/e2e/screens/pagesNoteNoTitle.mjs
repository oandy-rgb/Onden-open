// 只有「PDF」或「手寫」分頁的筆記：頁面直接從分頁列下面開始，上方沒有筆記名字；名字在筆記清單，也從那裡改。
import { makePdf } from "../probes/pdfScrollEnv.mjs";
import { apiOf, makePdfPagesNote, openPagesTab, uploadPdf } from "../browser-app/lib/pdfNote.mjs";

const PDF = "00000000-0000-4000-8000-0000000e3740";
const INK = "00000000-0000-4000-8000-0000000e3741";

export default {
  name: "PDF 與手寫頁上方沒有標題",
  open: "?view=notes",
  steps: [
    ["打開 PDF 筆記", async (page, { base }) => {
      const url = await uploadPdf(page, makePdf({ pages: 3 }), "screens.pdf");
      const tab = await makePdfPagesNote(apiOf(page), { id: PDF, title: "2409.00000v1", url });
      await openPagesTab(page, { base }, { id: PDF, tab });
      await page.waitForTimeout(1200);
    }],
    ["從清單改名", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "返回筆記列表" }).click();
      await page.locator(".obsidian-page-button", { hasText: "2409.00000v1" }).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "重新命名", exact: true }).click();
      await page.locator(".sb-rename-input").fill("改過名字的 PDF");
      await page.locator(".sb-rename-input").press("Enter");
      await page.locator(".obsidian-page-button", { hasText: "改過名字的 PDF" }).first().waitFor();
    }],
    ["打開只有手寫的筆記", async (page, { base }) => {
      const call = apiOf(page);
      await call("POST", "/api/nodes", { id: INK, title: "手寫（假資料）", markdown: "" });
      const { id } = await call("POST", `/api/nodes/${INK}/views`, { name: "手寫", layout: "handwriting", pin_order: 0 });
      await call("POST", `/api/nodes/${INK}/views`, { name: "Content", layout: "content", visible_fields: [], layout_config: { hidden: true }, pin_order: 1 });
      await page.goto(`${base}?view=notes&node=${INK}&lens=editor&tab=${id}`);
      await page.locator(".page-ink-surface").first().waitFor();
      await page.waitForTimeout(800);
    }],
  ],
};
