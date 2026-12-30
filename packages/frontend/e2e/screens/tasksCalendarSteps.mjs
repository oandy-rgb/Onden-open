// 任務行事曆切換週：打開日程頁的週檢視，依序點上一週與下一週，檢視前後切換按鈕的排列與互動。
import { showSpan } from "../browser-app/helpers/schedulePhone.mjs";

export default {
  name: "任務行事曆切換週",
  open: "?view=tasks",
  steps: [
    ["切到上一週", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("tab", { name: "行事曆" }).click();
        await showSpan(page, "週");
      }
      await page.getByRole("button", { name: "上一週" }).click();
    }],
    ["切回下一週", (page) => page.getByRole("button", { name: "下一週" }).click()],
  ],
};
