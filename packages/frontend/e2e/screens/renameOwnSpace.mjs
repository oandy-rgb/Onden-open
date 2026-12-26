// 把「只有我」改名：設定的「空間與成員」有重新命名、沒有刪除；改過之後筆記標題下的鎖頭旁寫新名字。
const openSpaces = async (page, { phone }) => {
  if (phone) {
    await page.getByRole("button", { name: "返回筆記列表" }).click();
    await page.getByRole("button", { name: /^我/ }).first().click();
    await page.getByRole("button", { name: "設定", exact: true }).click();
  } else await page.locator(".app-topbar .topbar-settings").click();
  await page.locator('[data-tab="spaces"]').first().click();
};
const settings = (page) => page.locator(".spaces-and-members");

export default {
  name: "把只有我改名",
  open: "?view=notes",
  steps: [
    ["打開一則自己的筆記", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.long}&lens=editor`);
      await page.locator(".space-chip").first().waitFor();
    }],
    ["打開空間與成員，選自己的空間", async (page, ctx) => {
      await openSpaces(page, ctx);
      // 手機的清單收在「空間」底下。
      if (ctx.phone) await settings(page).locator(".sm-space-picker").click();
      await settings(page).locator(".sm-row-main", { hasText: "只有我" }).click();
    }],
    ["按重新命名", (page) => settings(page).getByRole("button", { name: "重新命名" }).click()],
    ["打新名字並送出", async (page) => {
      await settings(page).getByLabel("空間名稱").fill("我的抽屜");
      await settings(page).locator("form").getByRole("button", { name: "重新命名" }).click();
      await settings(page).getByText("我的抽屜").first().waitFor();
    }],
    ["回到筆記，看鎖頭旁的名字", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.long}&lens=editor`);
      await page.locator(".space-chip", { hasText: "我的抽屜" }).first().waitFor();
    }],
  ],
};
