// 收件匣「留著」：記兩筆，按其中一筆的「留著」它離開待整理、留在筆記裡；通知上的「復原」把它放回來。
import { IDS } from "../layout-audit/seed.mjs";

const capture = (words) => async (page) => {
  await page.keyboard.press("Control+Shift+n");
  await page.locator(".quick-capture-textarea").fill(words);
  await page.keyboard.press("Control+Enter");
  await page.getByText("已放進收件匣").first().waitFor();
  await page.keyboard.press("Escape");
};

export default {
  name: "收件匣留著",
  open: `?view=notes&node=${IDS.childB}&lens=editor`,
  steps: [
    ["記兩筆，先進收件匣", async (page) => {
      await capture("期末專題想法\n用排程模擬器當題目")(page);
      await capture("跟同學借作業系統課本")(page);
    }, { still: "手機上記完關掉面板就回到原本那則筆記" }],
    ["打開收件匣", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByRole("button", { name: "收件匣" }).or(page.getByRole("tab", { name: "收件匣" })).first().click();
    }],
    ["留著「期末專題想法」", (page) => page.getByRole("button", { name: "留著「期末專題想法」" }).click()],
    ["按「復原」放回收件匣", (page) => page.getByRole("button", { name: "復原", exact: true }).click()],
    // 直接打開（重新整理、平板轉向）時收件匣是筆記版面裡的一格，不是抽屜或面板
    ["直接打開收件匣那一頁", async (page, { base }) => {
      await page.goto(`${base}?view=capture`);
      await page.getByRole("button", { name: "留著「期末專題想法」" }).waitFor();
    }],
  ],
};
