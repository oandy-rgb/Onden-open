// 設定 › 外觀 › 顏色 › 自訂：打開兩個取色器，換一個紙張顏色。手機從筆記列表右上的帳號鈕進設定，桌面用頂列的齒輪。
const openSettings = async (page, { phone }) => {
  if (!phone) { await page.locator(".app-topbar .topbar-settings").click(); return; }
  await page.getByRole("button", { name: "返回筆記列表" }).click();
  await page.getByRole("button", { name: /^我/ }).first().click();
  await page.getByRole("button", { name: "設定", exact: true }).click();
};

export default {
  name: "自訂顏色",
  open: "?view=notes",
  steps: [
    ["打開外觀", async (page, ctx) => {
      await openSettings(page, ctx);
      await page.locator('[data-tab="appearance"]').first().click();
    }],
    ["按「自訂」", async (page) => {
      const custom = page.getByRole("button", { name: "自訂", exact: true });
      await custom.click();
      await page.getByLabel("紙色").scrollIntoViewIfNeeded();
    }],
    ["把紙張換成淡藍", (page) => page.getByLabel("紙色").fill("#eef2fa")],
    ["把紙張換成鮮紅", (page) => page.getByLabel("紙色").fill("#f9076b")],
    ["把紙張換成黑色（套用不了）", (page) => page.getByLabel("紙色").fill("#000000")],
  ],
};
