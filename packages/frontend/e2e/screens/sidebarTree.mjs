// 側欄的筆記樹：全部展開，看哪些筆記列在樹上、掛在哪裡。桌面的鈕在側欄上方，手機在「筆記列表」的「更多」裡。
export default {
  name: "側欄筆記樹",
  open: "?view=notes",
  steps: [
    ["全部展開筆記樹", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await page.locator(".sidebar-sort-dropdown").getByRole("button", { name: "更多" }).click();
        await page.getByRole("menuitem", { name: "全部展開" }).click();
      } else await page.getByRole("button", { name: "展開", exact: true }).click();
    }],
  ],
};
