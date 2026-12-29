// 側欄的筆記樹：全部展開，看哪些筆記列在樹上、掛在哪裡。桌面的鈕在側欄上方，手機在「筆記列表」的「⋯」裡。
import { listMenu } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "側欄筆記樹",
  open: "?view=notes",
  steps: [
    ["全部展開筆記樹", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "全部展開");
      } else await page.getByRole("button", { name: "展開", exact: true }).click();
    }],
  ],
};
