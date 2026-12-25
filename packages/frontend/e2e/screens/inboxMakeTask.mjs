// 收件匣「變成任務」：字裡的時間、重複、截止日跟著任務走。兩行的記一筆先留在收件匣，按下後到任務頁看那一列。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "收件匣變成任務",
  open: `?view=notes&node=${IDS.childB}&lens=editor`,
  steps: [
    ["記兩行，先進收件匣", async (page) => {
      await page.keyboard.press("Control+Shift+n");
      await page.locator(".quick-capture-textarea").fill("每天下午3點到4點讀書 下週一前\n帶筆記本");
      await page.keyboard.press("Control+Enter");
      await page.getByText("已放進收件匣").waitFor();
      await page.keyboard.press("Escape");
    }, { still: "手機上記完關掉面板就回到原本那則筆記" }],
    ["打開收件匣", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await page.getByRole("button", { name: "收件匣" }).or(page.getByRole("tab", { name: "收件匣" })).first().click();
    }],
    ["把這一筆變成任務", (page) => page.getByRole("button", { name: /每天下午3點.*任務/ }).click()],
    ["到任務頁看它", (page) => page.getByRole("button", { name: "任務", exact: true }).or(page.getByRole("link", { name: "任務", exact: true })).first().click()],
  ],
};
