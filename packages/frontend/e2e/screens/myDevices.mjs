// 「我的裝置」（設定 › 資料與備份）：瀏覽器版是沒有伺服器的試用版，不列伺服器與連著的裝置，所以改前改後一樣（PR 說明寫「畫面不變」）。
// 有伺服器時的改前改後在完整堆疊上看（e2e/fullstack/cloud-stack.mjs）。
export default {
  name: "我的裝置（試用版沒有）",
  open: "?view=notes",
  steps: [
    ["回到筆記列表", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      else await page.locator(".app-topbar").getByRole("button", { name: /^(任務|日程)$/ }).click();
    }],
    ["打開設定", async (page, { phone }) => {
      if (!phone) await page.locator(".app-topbar .topbar-settings").click();
      else {
        await page.getByRole("button", { name: /^我/ }).or(page.getByRole("button", { name: "帳號" })).click();
        await page.getByRole("button", { name: "設定", exact: true }).click();
      }
    }],
    ["打開「資料與備份」", (page) => page.getByRole("dialog").getByRole("button", { name: /^資料與備份/ }).first().click()],
  ],
};
