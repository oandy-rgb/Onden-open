// 設定 › 資料與備份 in the browser version: what the page offers for this device's copy (no restore there).
export default {
  name: "資料與備份：這台裝置的副本",
  open: "?view=notes",
  steps: [
    ["打開資料與備份", async (page) => {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent("onden:open-settings", { detail: "data" })));
      await page.getByText("完整備份", { exact: true }).first().waitFor();
    }],
    ["捲到頁尾", (page) => page.getByText("下載這台裝置的副本", { exact: true }).evaluate((el) => {
      for (let box = el.parentElement; box; box = box.parentElement) if (box.scrollHeight > box.clientHeight) box.scrollTop = box.scrollHeight;
    })],
  ],
};
