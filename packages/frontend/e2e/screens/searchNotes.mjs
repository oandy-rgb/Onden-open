// 搜尋筆記：打開搜尋、打「版面」，固定資料裡的長筆記出現在結果裡，點它就打開那則筆記。
// 手機從「筆記列表」的「⋯」進搜尋，桌面用側欄的「搜尋筆記」。
import { IDS } from "../layout-audit/seed.mjs";
import { listMenu } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "搜尋筆記",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [
    ["打開搜尋", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "搜尋筆記");
      } else await page.getByRole("button", { name: "搜尋筆記" }).click();
    }],
    ["打「版面」", (page) => page.keyboard.type("版面")],
    ["點結果裡的長筆記", (page) => page.getByText("版面檢查用的長筆記").first().click()],
  ],
};
