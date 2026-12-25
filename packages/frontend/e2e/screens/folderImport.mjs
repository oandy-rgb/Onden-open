// 匯入一個有壞標籤和非 UTF-8 檔的資料夾，看匯入結果。
// 資料夾在頁面裡組出來再交給選擇框（setInputFiles 給整個資料夾時在無頭瀏覽器會停住）。
const chooseVault = (input) => input.evaluate((el) => {
  const file = (name, parts) => Object.defineProperty(new File(parts, name), "webkitRelativePath", { value: `示範資料夾/${name}` });
  const files = new DataTransfer();
  files.items.add(file("壞標籤.md", ['---\ntags: [讀書, "#井號"]\n---\n內文\n']));
  files.items.add(file("舊編碼.md", [new Uint8Array([0xa4, 0xa4, 0xa4, 0xe5, 0x0a])])); // Big5
  el.files = files.files;
  el.dispatchEvent(new Event("change", { bubbles: true }));
});

export default {
  name: "匯入資料夾",
  open: "?view=notes",
  steps: [
    ["打開設定的資料頁", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await page.getByRole("button", { name: /^我/ }).first().click();
        await page.getByRole("button", { name: "設定", exact: true }).click();
        while (await page.locator(".settings-back").count()) await page.locator(".settings-back").click();
      } else await page.locator(".app-topbar .topbar-settings").click();
      await page.locator('[data-tab="data"]').first().click();
    }],
    ["選資料夾", async (page) => {
      await page.getByRole("button", { name: "匯入資料夾" }).first().click();
      await chooseVault(page.locator("input[webkitdirectory]"));
      await page.getByRole("button", { name: "開始匯入" }).scrollIntoViewIfNeeded();
    }],
    ["匯入結果", async (page) => {
      await page.getByRole("button", { name: "開始匯入" }).click();
      await page.getByRole("button", { name: "匯入另一個資料夾" }).scrollIntoViewIfNeeded();
    }],
  ],
};
