// 「設定 › 外觀 › 資料夾旁顯示筆記數」：打開後，這台裝置的筆記清單在每個資料夾旁寫出裡面直接放了幾篇。
import { listMenu, openSettings } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "資料夾旁的筆記數",
  open: "?view=notes",
  steps: [
    ["設定 › 外觀：開關", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await openSettings(page);
      } else await page.locator(".app-topbar .topbar-settings").click();
      await page.locator('[data-tab="appearance"]').first().click();
      await page.getByRole("switch", { name: "資料夾旁顯示筆記數" }).scrollIntoViewIfNeeded();
    }],
    ["打開它", (page) => page.getByRole("switch", { name: "資料夾旁顯示筆記數" }).click()],
    ["回到筆記清單：數字在，而且展開的資料夾也有", async (page, { base, phone }) => {
      await page.goto(`${base}?view=notes`);
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "全部展開");
      } else await page.getByRole("button", { name: "展開", exact: true }).click();
      await page.locator(".sb-folder-count").filter({ visible: true }).first().waitFor();
    }],
  ],
};
