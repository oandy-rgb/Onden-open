// 手機帳號面板：同步狀態、設定、空間與成員、（有帳號時）登出是同一種列。
import { accountRow, moreTab } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "帳號面板的列對齊",
  open: "?view=notes",
  steps: [
    ["打開帳號", async (page, { phone }) => {
      // 手機的帳號在「更多」第一列；電腦在頂欄。
      if (phone) {
        await moreTab(page).click();
        await accountRow(page).click();
      } else {
        await page.getByRole("button", { name: /^我/ }).or(page.getByRole("button", { name: "帳號" })).click();
      }
      await page.getByRole("dialog", { name: "帳號" }).waitFor();
    }],
  ],
};
