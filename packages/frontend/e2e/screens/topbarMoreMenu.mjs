// 電腦頂列「更多」裡的項目：按右鍵有選單，能開在右邊。手機沒有並排，只打開底部的「更多」。
export default {
  name: "更多裡的項目開在右邊",
  open: "?view=notes",
  steps: [
    ["打開更多", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "更多", exact: true }).last().click();
      else await page.locator("button.topbar-more-btn").click();
    }],
    ["在歷史上按右鍵", async (page, { phone }) => {
      if (!phone) await page.locator('.topbar-more-item[data-destination="timeline"]').click({ button: "right" });
    }, { still: "手機沒有右鍵選單" }],
    ["開在右邊", async (page, { phone }) => {
      if (!phone) await page.getByRole("menuitem", { name: "開在右邊" }).click();
    }, { still: "手機沒有並排" }],
  ],
};
