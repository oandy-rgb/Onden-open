// 日程頁：切到月、翻到下個月、手機開篩選（桌面換週）、回到某一天的檢視。手機這一列與分頁在步驟裡都會入鏡。
import { closeFilter, openFilter, showSpan } from "../browser-app/helpers/schedulePhone.mjs";

export default {
  name: "日程頁的一列控制",
  open: "?view=tasks",
  steps: [
    ["看月", async (page, { phone }) => {
      if (phone) { await page.getByRole("tab", { name: "行事曆" }).click(); await showSpan(page, "月"); }
      else await page.getByRole("radio", { name: "月", exact: true }).click();
    }],
    ["翻到下個月", (page) => page.getByRole("button", { name: "下個月" }).first().click()],
    ["手機打開篩選，桌面換成週", async (page, { phone }) => {
      if (phone) await openFilter(page);
      else await page.getByRole("radio", { name: "週", exact: true }).click();
    }],
    ["看一天", async (page, { phone }) => {
      if (phone) { await closeFilter(page); await showSpan(page, "天"); }
      else await page.getByRole("radio", { name: "一天", exact: true }).click();
    }],
  ],
};
