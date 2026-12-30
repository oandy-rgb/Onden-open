// 本機版的面板（帳號 → 說筆記存在哪的那一行）：只有一份筆記的一般情形。第二份筆記、打不開存放處這兩種狀態假資料做不出來，
// 在 ../browser-app/storeStays.mjs 用真的瀏覽器驗。
import { openAccount } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "本機版面板",
  open: "?view=notes",
  steps: [
    ["打開本機版面板", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await openAccount(page);
      } else await page.locator(".user-chip").first().click();
      await page.getByRole("button", { name: /只存在這個瀏覽器/ }).first().click();
    }],
  ],
};
