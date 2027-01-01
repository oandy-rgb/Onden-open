// 匯入資料夾的結果：對不到段落的舊連結要在結果裡說出來。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

// 兩篇筆記：一個連結對得到段落，一個對不到。
const VAULT = { "目標.md": "二分搜尋要先排序 ^abc123\n", "來源.md": "見 [[目標#^abc123]] 與 [[目標#^gone99]]\n" };

/** 把資料夾交給選擇器（無頭瀏覽器選不了真的資料夾，所以在頁面裡做出同樣的檔案清單）。 */
const chooseVault = (page) => page.evaluate((vault) => {
  const input = document.querySelector("input[type=file][webkitdirectory]");
  const transfer = new DataTransfer();
  for (const [name, text] of Object.entries(vault)) {
    const file = new File([text], name, { type: "text/markdown" });
    Object.defineProperty(file, "webkitRelativePath", { value: `匯入示範/${name}` });
    transfer.items.add(file);
  }
  Object.defineProperty(input, "files", { value: transfer.files, configurable: true });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}, VAULT);

export default {
  name: "匯入資料夾：對不到段落的連結",
  open: "?view=notes",
  steps: [
    ["打開設定的匯入資料夾", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await openSettings(page);
      } else await page.locator(".app-topbar .topbar-settings").click();
      await page.getByRole("dialog").getByRole("button", { name: /資料與備份/ }).first().click();
      await page.getByRole("button", { name: /匯入資料夾/ }).first().click();
    }],
    ["選資料夾", chooseVault],
    ["開始匯入", async (page) => {
      await page.getByRole("button", { name: "開始匯入" }).click();
      await page.locator(".settings-import-result-list").scrollIntoViewIfNeeded();
    }],
  ],
};
