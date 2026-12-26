// 打開一個沒開啟的功能（舊連結、上一頁）：整頁的「已關閉」提示要在內容欄置中、正常寬度。
export default {
  name: "功能已關閉的整頁提示",
  open: "?view=notes",
  steps: [["打開還沒開啟的網站功能", (page, { base }) => page.goto(`${base}?view=website`)]],
};
