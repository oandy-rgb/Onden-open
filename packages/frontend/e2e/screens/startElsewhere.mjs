// 「在外部 App 開始」：在設定替一個空間選打開方式（自訂連結寫錯當場說、換成 T3 Code 填專案），再打開筆記的「⋯」。
import { accountRow, moreTab } from "../browser-app/helpers/phoneShell.mjs";

const area = (page) => page.getByRole("region", { name: "在外部 App 開始" });

export default {
  name: "在外部 App 開始",
  open: "?view=notes",
  steps: [
    ["打開設定的 AI 頁", async (page, { phone }) => {
      // 手機從「更多」的帳號那一列進設定，桌面用頂列的齒輪。
      if (phone) {
        await moreTab(page).click();
        await accountRow(page).click();
        await page.getByRole("dialog", { name: "帳號" }).getByRole("button", { name: "設定" }).click();
      } else await page.getByRole("button", { name: "設定", exact: true }).first().click();
      await page.getByRole("dialog", { name: "設定" }).getByRole("button", { name: "AI", exact: true }).click();
      await page.getByRole("heading", { name: "在外部 App 開始" }).waitFor();
    }],
    ["選自訂連結，少了 {prompt}", async (page) => {
      await area(page).getByRole("combobox").first().selectOption("link");
      await page.getByRole("textbox", { name: /的連結$/ }).fill("myapp://go");
    }],
    ["改選 T3 Code，填專案", async (page) => {
      await area(page).getByRole("combobox").first().selectOption("t3code");
      const box = page.getByRole("textbox", { name: /的專案$/ });
      await box.fill("me/onden");
      await box.blur();
    }],
    ["打開筆記的選單", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await page.getByRole("button", { name: "更多動作" }).first().click();
      await page.getByRole("menuitem", { name: "在外部 App 開始" }).waitFor();
    }],
  ],
};
