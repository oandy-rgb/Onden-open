// 同步狀態只放帳號面板：手機斷線時底部導覽列上方不再多出一塊，狀態在右上角頭像的帳號面板。
// 瀏覽器版沒有伺服器，面板只有「只存在這台」那一行；「等待」「卡住」要完整堆疊才走得到（syncStatusWhy 測試與 PR 的截圖）。
export default {
  name: "同步狀態只在帳號面板",
  open: "?view=tasks",
  steps: [
    ["斷線後看底部導覽列", (page) => page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      window.dispatchEvent(new Event("offline"));
    }), { still: "改後斷線不再在底部加一塊；改前會多出同步列" }],
    ["打開帳號面板", (page) => page.locator(".user-chip").click()],
  ],
};
