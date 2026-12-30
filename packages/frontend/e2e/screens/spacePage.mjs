// 空間自己的頁：按側欄的空間名打開，再進日記與收件匣。手機從「筆記列表」按空間名。
export default {
  name: "空間頁",
  open: "?view=notes",
  steps: [
    ["按空間名打開空間頁", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.locator(".sb-space-heading__open").first().click();
    }],
    ["按 ⋯：每個功能一項「不列出」", async (page, { phone }) => {
      await page.locator(phone ? ".phone-page-head__more" : ".space-page-head button").click();
      await page.getByRole("menuitem", { name: "不列出日記" }).waitFor();
    }],
    ["選一項先問，取消就不變", async (page) => {
      await page.getByRole("menuitem", { name: "不列出日記" }).click();
      await page.getByRole("button", { name: "不列出", exact: true }).waitFor();
    }],
    ["取消", (page) => page.getByRole("button", { name: "取消", exact: true }).click()],
    ["打開日記", (page) => page.locator(".space-page-row[data-feature='daily'] .space-page-open").click()],
    ["回空間頁，打開收件匣", async (page) => {
      await page.locator(".space-page-back").click();
      await page.locator(".space-page-row[data-feature='capture'] .space-page-open").click();
    }],
  ],
};
