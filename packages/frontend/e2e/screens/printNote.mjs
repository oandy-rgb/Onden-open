// 列印／另存 PDF：選了之後選單收起來；列印視窗打不開時畫面上說得出原因（手機上不會被底部選單蓋住）。
// 無頭瀏覽器沒有列印視窗，所以把列印框的 print() 換成丟例外，看失敗時的畫面。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "列印筆記",
  open: `?view=notes&node=${IDS.long}`,
  steps: [
    ["打開匯出選項", async (page) => {
      await page.getByRole("button", { name: "更多動作" }).filter({ visible: true }).first().click();
      const item = page.getByRole("menuitem", { name: "列印／另存 PDF", exact: true });
      if (!(await item.isVisible())) await page.getByRole("menuitem", { name: /^匯出/ }).click();
    }],
    ["選列印，列印視窗打不開", async (page) => {
      await page.evaluate(() => new MutationObserver(() => {
        const view = document.getElementById("note-export-print")?.contentWindow;
        if (view) view.print = () => { throw new Error("refused"); };
      }).observe(document.body, { childList: true }));
      await page.getByRole("menuitem", { name: "列印／另存 PDF", exact: true }).click();
      await page.getByText("沒辦法打開列印視窗").first().waitFor();
    }],
  ],
};
