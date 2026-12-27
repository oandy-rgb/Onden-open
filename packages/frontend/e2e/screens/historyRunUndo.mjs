// 「歷史」畫面：AI 修改的卡片和復原的結果（components/history/WorkspaceHistoryUndoCard.tsx）。假資料沒有 AI 的修改，
// 所以這裡只走歷史畫面本身（變更／最近刪除兩個分頁）；復原結果多的那一行由 src/test/workspaceHistory.test.tsx 涵蓋。
export default {
  name: "歷史畫面",
  open: "?view=timeline",
  steps: [
    ["看最近刪除", (page) => page.getByRole("tab", { name: "最近刪除" }).first().click()],
    ["回到變更", (page) => page.getByRole("tab", { name: "變更" }).first().click()],
  ],
};
