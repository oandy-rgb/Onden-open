// 打開時：打開 App 停在上次離開的地方（沒有就是最近改的筆記），再到設定看「打開時」的預設。
// 手機從「更多」的帳號那一列進設定，桌面用頂列的齒輪。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "打開時",
  open: "",
  steps: [
    ["打開 App", async (page) => {
      await page.locator(".cm-content, .mobile-bottom-nav").filter({ visible: true }).first().waitFor();
    }, { still: "打開後停著的畫面就是要比的" }],
    ["打開設定的打開時", async (page, { phone }) => {
      if (!phone) await page.locator(".app-topbar .topbar-settings").click();
      else {
        const back = page.getByRole("button", { name: "返回筆記列表" });
        if (await back.isVisible()) await back.click();
        await openSettings(page);
      }
      if (phone) while (await page.locator(".settings-back").count()) await page.locator(".settings-back").click();
      await page.locator('[data-tab="appearance"]').first().click();
      await page.locator('[data-setting-id="appearance.navigation"] button').first().click();
      await page.locator('[data-setting-id="home.landing"]').scrollIntoViewIfNeeded();
    }],
  ],
};
