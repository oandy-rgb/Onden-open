// 網站畫面的入口。瀏覽器版沒有「網站」功能（發布需要伺服器），所以走得到的只有這兩步：打開網站畫面、照提示進設定 › 功能。
// 網站設計的存檔規則由 modules/website/studio/designDraft.test.tsx 驗。
export default {
  name: "網站畫面入口",
  open: "?view=website",
  steps: [
    ["照提示打開設定的功能頁", (page) => page.getByRole("button", { name: /打開.*功能/ }).click()],
  ],
};
