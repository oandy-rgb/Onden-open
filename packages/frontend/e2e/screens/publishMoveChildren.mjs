// 發布視窗的「搬到可發布空間」確認（列出全部會移的筆記）只在伺服器版出現：瀏覽器版不提供發布網站
// （lib/hostCapabilities.ts 的 publishing）。這支腳本只走得到瀏覽器版的網站頁，改前改後應該一樣。
export default {
  name: "網站頁（瀏覽器版）",
  open: "?view=notes",
  steps: [["打開網站頁", (page, { base }) => page.goto(`${base}?view=website`)]],
};
