// Self-test fixture (tool/selftest.mjs): a console error during the walk must fail it even though every step worked.
import { listMenu } from "../../../browser-app/helpers/phoneShell.mjs";

export default {
  name: "自我測試：途中有 console 錯誤",
  open: "?view=notes",
  steps: [["打開搜尋，同時頁面報錯", async (page, { phone }) => {
    await page.evaluate(() => console.error("自我測試故意的錯誤"));
    if (phone) {
      await page.getByRole("button", { name: "筆記列表" }).click();
      await listMenu(page, "搜尋筆記");
    } else await page.getByRole("button", { name: "搜尋筆記" }).click();
  }]],
};
