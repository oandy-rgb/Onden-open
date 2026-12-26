// 指令面板搜尋超過 8 筆：列出前 8 筆後寫出還有幾筆，按下去在原地列出全部。先用 API 放 12 則標題相同開頭的假筆記。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "指令面板還有幾筆",
  open: `?view=notes&node=${IDS.childB}&lens=editor`,
  steps: [
    ["放 12 則假筆記", async (page) => {
      await page.evaluate(async () => {
        for (let i = 1; i <= 12; i += 1) {
          await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: `演算法筆記 ${i}`, markdown: "" }) });
        }
      });
      await page.reload();
      await page.getByRole("textbox").first().waitFor();
    }, { still: "筆記建在背後，目前這一則畫面不變" }],
    ["打開指令面板打「演算法」", async (page) => {
      await page.keyboard.press("Control+k");
      await page.locator(".palette-modal input").fill("演算法");
      await page.locator(".palette-item", { hasText: "演算法筆記" }).first().waitFor();
    }],
    ["捲到第 8 筆下面", (page) => page.locator(".palette-item").nth(8).scrollIntoViewIfNeeded()],
    ["按「還有 4 筆，看全部」", (page) => page.getByRole("button", { name: "還有 4 筆，看全部" }).click()],
  ],
};
