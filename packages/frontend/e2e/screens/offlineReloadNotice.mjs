// 離線狀態切換筆記：發送 offline/online 事件並在筆記間切換，確認連線狀態更新與通知元件正常不報錯。
// 本 PR 唯一的畫面改動為 DeviceNoticesShown 在「有新版本且離線」點重載鈕時的 toast，瀏覽器版離線建置無伺服器版本檢查、不會觸發該橫幅。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "離線狀態切換筆記",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [
    ["觸發離線事件並開長筆記", async (page, { phone }) => {
      await page.evaluate(() => window.dispatchEvent(new Event("offline")));
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await (phone ? page : page.locator(".obsidian-sidebar")).getByText("版面檢查用的長筆記").first().click();
    }],
    ["恢復連線並回父筆記", async (page, { phone }) => {
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      await (phone ? page : page.locator(".obsidian-sidebar")).getByText("有子筆記的父筆記").first().click();
    }],
  ],
};
