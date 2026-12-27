// 鍵盤焦點只有一圈（原本按鈕是兩圈、資訊欄分頁沒有圈），以及高對比模式（forced-colors）下焦點和選中都看得到。
import { IDS } from "../layout-audit/seed.mjs";

/** 讓這一個元素得到「鍵盤的」焦點：先按一下 Shift，之後的 focus() 就算鍵盤操作。 */
const focusByKeyboard = async (page, target) => {
  await page.keyboard.press("Shift");
  await target.focus();
};
const openSettings = async (page, { phone }) => {
  if (!phone) { await page.locator(".app-topbar .topbar-settings").click(); return; }
  await page.getByRole("button", { name: "返回筆記列表" }).click();
  await page.getByRole("button", { name: /^我/ }).first().click();
  await page.getByRole("button", { name: "設定", exact: true }).click();
};

export default {
  name: "鍵盤焦點",
  open: `?view=notes&node=${IDS.long}&lens=editor`,
  steps: [
    ["焦點在一顆按鈕上", async (page, { phone }) => {
      const button = phone ? page.getByRole("button", { name: "返回筆記列表" }) : page.locator(".app-topbar .topbar-settings");
      await focusByKeyboard(page, button);
    }],
    ["打開設定，焦點在搜尋框", async (page, ctx) => {
      await openSettings(page, ctx);
      await focusByKeyboard(page, page.locator(".settings-search input"));
    }],
    ["打開外觀，焦點在一個分段選擇上", async (page) => {
      await page.locator('[data-tab="appearance"]').first().click();
      await focusByKeyboard(page, page.getByRole("radio", { name: "標準", exact: true }).first());
    }],
    ["高對比模式：選中的格子和焦點", async (page) => {
      await page.emulateMedia({ forcedColors: "active" });
      await page.keyboard.press("Tab");
    }],
    ["高對比模式：開關看得到", async (page, { phone }) => {
      if (phone) while (await page.locator(".settings-back").count()) await page.locator(".settings-back").click();
      await page.locator('[data-tab="language"]').first().click();
    }],
    ["回到筆記，焦點在資訊欄的分頁上", async (page, { phone }) => {
      await page.emulateMedia({ forcedColors: "none" });
      // 手機要從外觀這一頁退回清單，才關得掉設定，再從筆記列表點回那一則。
      if (phone) while (await page.locator(".settings-back").count()) await page.locator(".settings-back").click();
      await page.getByRole("button", { name: "關閉", exact: true }).first().click();
      if (phone) {
        await page.getByText("版面檢查用的長筆記").first().click();
        await page.getByRole("button", { name: "資訊" }).click();
      }
      await focusByKeyboard(page, page.locator(".info-panel-tab.is-active").first());
    }],
  ],
};
