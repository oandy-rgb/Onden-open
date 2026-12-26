// 並排雙欄啟用與獨立導覽：桌面點「並排」開右欄並點右欄標題切換啟用側，點頂欄「日程」確認開在右欄（左欄留原筆記），最後關掉使用中的日程頁回到單欄。
// 手機版面依業主決議不提供並排，改走單欄列表切筆記與返回。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "並排啟用與雙欄導覽",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [
    ["開啟並排並啟用右欄", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        return;
      }
      await page.getByRole("radio", { name: "並排" }).click();
      await page.locator(".split-pane .split-pane-name").waitFor();
      await page.locator(".split-pane .split-pane-name").click();
    }],
    ["右欄啟用時開日程頁", async (page, { phone }) => {
      if (phone) {
        await page.getByText("版面檢查用的長筆記").first().click();
        return;
      }
      await page.getByRole("button", { name: /^(任務|日程)$/ }).click();
    }],
    ["關掉使用中的那一頁（日程）", async (page, { phone }) => {
      if (phone) {
        await page.goBack();
        return;
      }
      await page.getByRole("button", { name: /^關掉「(任務|日程)」$/ }).click();
    }],
  ],
};
