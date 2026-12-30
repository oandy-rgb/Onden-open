// 手機每一頁最上面只有一排（筆記清單與它的 ⋯、分頁、「更多」第一列、帳號、各主要畫面）；電腦版面不變。
const more = (page) => page.locator(".mobile-bottom-nav").getByRole("button", { name: /^更多/ });
const go = (page, query) => page.goto(new URL(query, page.url()).toString());

export default {
  name: "手機最上面一排",
  open: "?view=notes",
  steps: [
    ["進筆記清單", async (page, { phone }) => {
      if (!phone) return go(page, "?view=tasks");
      await page.locator(".omt-back").click();
      await page.getByRole("tab", { name: "筆記", exact: true }).waitFor();
    }],
    ["清單的 ⋯（電腦：關係圖）", async (page, { phone }) => {
      if (!phone) return go(page, "?view=graph");
      await page.locator(".phone-page-head__more:visible").click();
    }],
    ["標籤分頁（電腦：歷史）", async (page, { phone }) => {
      if (!phone) return go(page, "?view=timeline");
      await page.keyboard.press("Escape");
      await page.getByRole("tab", { name: "標籤", exact: true }).click();
    }],
    ["底部「更多」（電腦：收件匣）", async (page, { phone }) => {
      if (!phone) return go(page, "?view=capture");
      await more(page).click();
    }],
    ["歷史", async (page, { phone }) => {
      if (!phone) return go(page, "?view=timeline");
      await page.getByRole("dialog").getByRole("button", { name: "歷史" }).click();
    }],
    ["日程", async (page, { phone }) => {
      if (!phone) return go(page, "?view=tasks");
      await page.locator(".mobile-bottom-nav").getByRole("button", { name: "日程" }).click();
    }],
    ["關係圖", (page) => go(page, "?view=graph")],
  ],
};
