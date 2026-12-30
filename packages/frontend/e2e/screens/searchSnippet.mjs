// A word that only a note's text holds, far enough into the line that a phone's width cuts it: the result line keeps
// the word in view, in the sidebar's search and in the command palette.
import { listHead, listMenu } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "搜尋摘要",
  open: "?view=notes",
  steps: [
    ["打開側欄搜尋", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "搜尋筆記");
      } else await page.getByRole("button", { name: "搜尋筆記" }).click();
    }],
    ["打「標題」", (page) => page.keyboard.type("標題")],
    ["用指令面板找「中括號」", async (page, { phone }) => {
      if (phone) await listHead(page).getByRole("button", { name: "搜尋", exact: true }).click();
      else await page.keyboard.press("ControlOrMeta+k");
      await page.locator(".palette-item-label").first().waitFor();
      await page.keyboard.type("中括號");
      await page.locator(".palette-item-snippet").first().waitFor();
    }],
  ],
};
