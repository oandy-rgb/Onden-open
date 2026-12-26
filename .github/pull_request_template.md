## 驗收卡

<!-- 業主只讀這一段（AGENTS.md「驗收卡」）。五欄都要有內容，白話、不寫檔名與雜湊；2026-11-21 起開的 PR 缺卡，守門通道擋、public-push.sh 不推。 -->
**改了什麼**：<!-- 一兩句，給使用者看的話 -->
**怎麼試**：<!-- 2–4 步 -->
**證據**：<!-- 修 bug：修前失敗、修後通過的輸出；改畫面：CI「Screens — before/after」的改前改後對照（下面「畫面」那段的腳本）＋實機；改 CI：綠的那一輪 -->
**測了什麼**：<!-- 一行 -->
**沒測到什麼**：<!-- 沒有實機、沒有 Postgres……；全都測到寫「無」。動到觸控／鍵盤／手寫一定要提實機 -->

## 畫面

<!-- 動到畫面時必填（判斷：scripts/uiChangeLib.mjs）：列出操作那個畫面的腳本，一行一個，例如
     - packages/frontend/e2e/screens/searchNotes.mjs
     寫法見 packages/frontend/e2e/screens/README.md。改全域樣式（設計 token、global.css）就寫「聯絡表」。
     每一步改前改後確實一模一樣時，在說明裡另寫一行「畫面不變：<原因>」。沒動到畫面就留空。 -->

## 做了什麼

<!-- 一到三句：改了哪個使用案例、減少了什麼理解負擔。 -->

## 重用了哪些既有入口

<!-- 列出這次改動呼叫的現成入口（路徑＋名稱），例如 `lib/noteLabel.ts` 的 `displayTitle`。
     不確定有沒有現成的，先看根目錄 AGENTS.md「這件事歸誰管」與各套件的 AGENTS.md。 -->

## 新寫的函式／元件為什麼不用現成的

<!-- 每個新的匯出函式、hook、元件各寫一行：為什麼上面列的入口不夠用。沒有新的就寫「沒有」。 -->

## 基準或例外有沒有動（只准減少）

<!-- `scripts/dup-baseline.json`、`scripts/dup-names-baseline.json`、`scripts/allowlist-baseline.json`、
     各 guard 測試的例外清單：寫「降了哪幾條」或「沒動」。只准減少；新增例外要在這裡說明理由。 -->

## 測試結果

<!-- 跑了什麼、結果如何；沒跑的也要寫（例如沒有 Postgres 所以整合測試沒跑）。
     使用者看得到的改動：`changes/` 已加，或另起一行寫「不需要更新說明」（要在行首；寫在註解裡不算）。
     新功能預設延後載入（`lazyWithReload`／動態 import）；`npm run build` 會印出開機 JS 與每個開機 chunk 最大的來源檔，
     開機 JS 有變大就寫前後 KiB 與原因。 -->

---

<!-- 以下由 agent 填入署名 -->
