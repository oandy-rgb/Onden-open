// 打開時：打開 App 停在上次離開的地方（沒有就是最近改的筆記），再到設定看「打開時」的預設。
// 手機從筆記列表右上的帳號鈕進設定，桌面用頂列的齒輪。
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
        await page.getByRole("button", { name: /^我/ }).first().click();
        await page.getByRole("button", { name: "設定", exact: true }).click();
      }
      if (phone) while (await page.locator(".settings-back").count()) await page.locator(".settings-back").click();
      await page.locator('[data-tab="appearance"]').first().click();
      await page.locator('[data-setting-id="appearance.navigation"] button').first().click();
      await page.locator('[data-setting-id="home.landing"]').scrollIntoViewIfNeeded();
    }],
  ],
};
