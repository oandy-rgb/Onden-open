// 在設定打開一個要先同意的功能：撥開關會先出現確認框（寫它會加什麼、碰得到什麼），按「開啟」後開關停在開的位置。
export default {
  name: "打開要先同意的功能",
  open: "?view=notes",
  steps: [
    ["離開打開著的筆記（手機回列表，桌面切到任務）", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      else await page.locator(".app-topbar").getByRole("button", { name: "日程" }).click();
    }],
    ["打開設定", async (page, { phone }) => {
      if (!phone) await page.locator(".app-topbar .topbar-settings").click();
      else {
        await page.getByRole("button", { name: /^我/ }).or(page.getByRole("button", { name: "帳號" })).click();
        await page.getByRole("button", { name: "設定", exact: true }).click();
      }
    }],
    ["打開「功能」", (page) => page.getByRole("dialog").getByRole("button", { name: /^功能/ }).first().click()],
    ["撥開「地圖」，先問一次", (page) => page.getByRole("switch", { name: "地圖" }).click()],
    ["按「開啟」", async (page) => {
      await page.locator(".module-import-confirm").getByRole("button", { name: "開啟", exact: true }).click();
      await page.locator(".module-import-confirm").waitFor({ state: "detached" });
    }],
  ],
};
