// 「空間與成員」的新增 AI 角色：走到 @名稱那一步（欄位留空就自動挑名稱）。手機從帳號鈕進設定，桌面用齒輪。
export default {
  name: "新增 AI 角色",
  open: "?view=notes",
  steps: [
    ["打開空間與成員", async (page, { phone }) => {
      // AI 這個功能要開著，清單最後一列才有「新增 AI 角色」。
      await page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "ai", imported: true }) }));
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await page.getByRole("button", { name: /^我/ }).first().click();
        await page.getByRole("button", { name: "設定", exact: true }).click();
      } else await page.locator(".app-topbar .topbar-settings").click();
      await page.locator('[data-tab="spaces"]').first().click();
    }],
    ["按新增 AI 角色", (page) => page.getByRole("button", { name: "新增 AI 角色" }).click()],
    ["填名字", (page) => page.getByLabel("這個 AI 角色要叫什麼名字？").fill("小幫手")],
    ["到怎麼運作", (page) => page.getByRole("button", { name: "下一步" }).click()],
    ["到它的設定", (page) => page.getByRole("button", { name: "下一步" }).click()],
  ],
};
