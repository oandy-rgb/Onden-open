// 按「建立」後不等新筆記打開就打字：整句都在新筆記的標題，原本那一則不變 (#2532)。
import { listMenu } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "建立後馬上打字",
  open: "?view=notes",
  steps: [
    ["打開建立面板，選文字筆記", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "建立");
      } else await page.getByRole("button", { name: "建立", exact: true }).first().click();
      await page.getByRole("dialog").getByRole("radio", { name: "筆記 · 文字" }).click();
    }],
    ["按「建立」，馬上打字", async (page) => {
      await page.getByRole("dialog").getByRole("button", { name: "建立", exact: true }).click();
      await page.keyboard.type("abcdefghijklmnopqrstuvwxyz", { delay: 30 });
    }],
  ],
};
