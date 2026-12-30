// 手機的筆記清單：資料夾和筆記靠明暗分、左右 24px、底部淡出、底部列的 ＋。多加一個空的共用空間看空空間的樣子。
// 電腦（1440）應該和改前一樣。
import { listMenu } from "../browser-app/helpers/phoneShell.mjs";

const openList = async (page, phone) => {
  if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
};

export default {
  name: "手機筆記清單",
  open: "?view=notes",
  steps: [
    ["淺色：筆記清單，含一個空的空間", async (page, { phone }) => {
      await page.evaluate(() => fetch("/api/spaces", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "讀書會" }) }));
      await page.reload();
      await openList(page, phone);
      await page.getByRole("button", { name: "讀書會", exact: true }).waitFor();
    }],
    ["展開資料夾", async (page, { phone }) => {
      if (phone) await listMenu(page, "全部展開");
      else await page.getByRole("button", { name: "展開", exact: true }).click();
    }],
    ["打開一篇，再回清單：手機上點過的那列不留底色，電腦上打開的那篇有標出來", async (page, { phone }) => {
      await page.locator(".obsidian-sidebar .obsidian-page-button", { hasText: "子筆記丙" }).first().click();
      if (phone) await page.getByRole("button", { name: "返回" }).first().click();
    }, { still: "手機上點過的那列不該留下任何底色，所以和前一張一樣" }],
    ["深色", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["深色：打開搜尋，選到一筆結果", async (page, { phone }) => {
      if (phone) await listMenu(page, "搜尋筆記");
      else await page.getByRole("button", { name: "搜尋筆記" }).click();
      await page.keyboard.type("子筆記");
    }],
  ],
};
