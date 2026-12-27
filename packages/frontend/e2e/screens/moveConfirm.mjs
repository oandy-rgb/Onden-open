// 「移動到…」跨空間的確認畫面（MovePreviewSummary）：列出會一起搬的每一篇筆記。
// 發布視窗的同一段內容只在伺服器版出現（publishMoveChildren.mjs 的說明）。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "跨空間搬移確認",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [
    ["打開筆記的選單", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByRole("button", { name: /^有子筆記的父筆記/ }).first().click({ button: "right" });
    }],
    ["移動到…", (page) => page.getByRole("menuitem", { name: "移動到…" }).click()],
    ["點另一個空間的最上層", (page) => page.getByRole("treeitem", { name: "最上層" }).last().click()],
  ],
};
