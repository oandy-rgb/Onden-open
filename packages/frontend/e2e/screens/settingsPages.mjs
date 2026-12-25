// 設定的其他頁：資料與備份（收合與按開）、編輯器工具列、導覽列、語言與時間、功能與一個功能的頁、外觀、帳號、關於。
// 手機從筆記列表右上的帳號鈕進設定，桌面用頂列的齒輪。
const openSettings = async (page, { phone }) => {
  if (!phone) { await page.locator(".app-topbar .topbar-settings").click(); return; }
  await page.getByRole("button", { name: "返回筆記列表" }).click();
  await page.getByRole("button", { name: /^我/ }).first().click();
  await page.getByRole("button", { name: "設定", exact: true }).click();
};
/** 開某一頁：手機先回到清單。 */
const openPage = async (page, { phone }, tab) => {
  if (phone) while (await page.locator(".settings-back").count()) await page.locator(".settings-back").click();
  await page.locator(`[data-tab="${tab}"]`).first().click();
};
const openRow = (page, id) => page.locator(`[data-setting-id="${id}"] button`).first().click();

export default {
  name: "設定的其他頁面",
  open: "?view=notes",
  steps: [
    ["打開資料與備份", async (page, ctx) => { await openSettings(page, ctx); await openPage(page, ctx, "data"); }],
    ["按開完整備份", (page) => openRow(page, "data.full_backup")],
    // the browser version has no "restore this device's copy" (settings/registry.tsx: a server's host only)
    ["按開從備份還原", async (page) => {
      await openRow(page, "data.full_backup_restore");
      await page.locator('[data-setting-id="data.full_backup_restore"]').scrollIntoViewIfNeeded();
    }],
    ["打開編輯器工具列", async (page, ctx) => { await openPage(page, ctx, "notes"); await openRow(page, "notes.toolbar"); }],
    ["打開導覽列", async (page, ctx) => { await openPage(page, ctx, "appearance"); await openRow(page, "appearance.navigation"); }],
    ["打開外觀", (page, ctx) => openPage(page, ctx, "appearance")],
    ["打開語言與時間", (page, ctx) => openPage(page, ctx, "language")],
    ["打開功能", (page, ctx) => openPage(page, ctx, "modules")],
    ["打開複習的頁", (page) => page.locator('[data-module="review"] .module-row-open').click()],
    ["打開帳號", (page, ctx) => openPage(page, ctx, "account")],
    ["打開關於", (page, ctx) => openPage(page, ctx, "about")],
  ],
};
