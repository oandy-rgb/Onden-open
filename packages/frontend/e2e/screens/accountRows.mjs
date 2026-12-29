// 手機帳號面板：同步狀態、設定、空間與成員、（有帳號時）登出是同一種列。
export default {
  name: "帳號面板的列對齊",
  open: "?view=notes",
  steps: [
    ["打開帳號", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByRole("button", { name: /^我/ }).or(page.getByRole("button", { name: "帳號" })).click();
      await page.getByRole("dialog", { name: "帳號" }).waitFor();
    }],
  ],
};
