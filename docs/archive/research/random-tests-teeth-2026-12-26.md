# 隨機測試抓不抓得到已修過的錯（2026-12-26）

> 狀態：歷史紀錄（寫於 2026-12-26）引用的提交、測試與檔名是寫作當時的。

派工單 #3357 列 206。挑 25 個「掉字、重複、各台不同、多看到」的已修錯誤，逐個把產品修正暫時退回，用新種子跑現有的隨機測試，看抓不抓得到；再挑 8 個抓不到的補到抓得到。底版是 `base/115`。

## 怎麼量

- 只退回產品程式，修正帶來的測試保留。退回在另一個暫時的工作目錄做，沒有提交。
- 每顆種子跑一輪該錯誤所在區域的隨機測試檔。**只有隨機屬性紅才算抓到**；修正時加的固定案例紅不算（另欄列出）。
- 隨機屬性紅了，同一顆種子再在乾淨程式上跑一次；兩邊一樣紅就不算。
- 抓到就停。最多 20 顆；後端的合併規則組（S1–S7）與 M6、V1 一輪要幾分鐘，S1 跑 12 顆，其餘 8 顆。
- 資料庫用 PGlite。
- 「退回有效」：25 個都另外跑修正自己附的測試確認紅（退回真的把錯帶回來）。

### 測試組

| 組 | 檔案 |
| --- | --- |
| 存檔 | 前端 `saveTiming`、`writeQueueModel`、`localDbSharedQueue`、`multiTab`、`syncDeltaReplay` 五個 property，加 `typedTextNeverReplacedByOlder`、`stuckDraftToRecovery`、`gateHoldsEveryUnansweredEdit` |
| 白板 | `canvasWriter`、`boardStoredCards`、`boardPasteText`、`boardTree`、`boardImportExport`、`editorCommands`、`editorChangeLog` |
| 共編 | `collabSignOut`、`collabJoin`（V2 另加 `multiTab`；F7 另跑含 `collabLeave` 的一組） |
| markdown | E2：`embedExtractWriteBack`；M4：`nodePositions`、`remarkLinearBrackets`、`micromarkLinear` 與六個 property |
| 合併規則 | `stampedRows`、`stampedRowsVsStore`、`stampedMergeAlgebra`、`stampedMergeSim`、`mergeCrossFieldSim`、`stampedSnapshot`、`stampedLaterWins`、`stampedFurthest`、`stampedWrittenWins`、`stampedPartialTheorems`、`stampedSawExactness` |
| 其他後端 | 各列在表內 |

**沒跑**：`syncSimulator`、`syncSimulatorMembers`（PGlite 上一顆 2–4 分鐘）、`syncFaultSimulation`、`stampedBundle`／`stampedSawThreeNodes`／`deletedTogether` 等重的整合檔（一顆約 15 分鐘）。所以下表的「抓不到」是指上面這些組抓不到。

## 結果

「顆」是第幾顆種子抓到；「固定案例」是同一組裡修正時加的固定案例有沒有紅，或另外確認退回有效時紅的數目。

| # | 修正提交：退回的是什麼 | 測試組 | 隨機測試 | 補上了嗎 |
| --- | --- | --- | --- | --- |
| F1 | 4fae09820：重試的存檔收下後接著打字，重試過的行多一次 | 存檔 | 20 顆抓不到 | 補：`stuckDraftToRecovery` 新屬性 |
| F2 | 53b1ab7c0：兩筆被拒互相抵銷時用錯底稿 | 存檔 | 第 4 顆 | |
| F3 | 58be7384e：排空佇列時，換過號碼的列被跳過，較新的先送 | 存檔 | 20 顆抓不到 | 補：`writeQueueModel` |
| F4 | f84e92db7：補排的存檔排到較晚的後面 | 存檔 | 20 顆抓不到 | 補：`queueRowOrder` |
| F5 | 6e3343c68：重試成功的修改被舊草稿的刪除紀錄拿掉 | 存檔 | 20 顆抓不到 | 沒補（見下） |
| F6 | eed6014f7：開機下載逾時清掉期間抓到的工作區 | 存檔 | 20 顆抓不到 | 補：`multiTab` |
| F7 | b0de81eb1：斷線時登入過期讓字變兩份 | 存檔、共編 | 存檔組、共編組各 20 顆都抓不到 | 沒補 |
| F8 | 32c0ef520：別台的字進編輯器後還給重試，字重複或復活 | 存檔 | 第 2 顆 | |
| E1 | 9201f9dd8：卡片編輯中被別處改過，打字蓋掉對方 | 白板 | 20 顆抓不到 | 補：`cardEditElsewhere` |
| E2 | 651da71e3：嵌入寫回到另一段一樣的字 | markdown | 第 1 顆 | |
| M1 | 06f1b1bab：兩邊各收掉不同的空行，段落黏在一起 | `noteConflictRandom`（`RSEEDS` 給新種子） | 20 顆抓不到 | 補：`paragraphUnionBlankLines` |
| M2 | bfc9ba6c3：一大段貼上被當成改太多 | 六個 `bodyMerge*`／`bodyPatch`／`bodyEditOps` property | 20 顆抓不到 | 沒補 |
| M3 | a1513c351：認不出的段落跨種類一對一 | `noteMerge*`、`noteNodesModel`、`noteMergeChaos` | 20 顆抓不到 | 補：`noteMergeKinds`（把固定情境的字與前後段落隨機化） |
| M4 | 9d089ba7f：`&…;` 讓補位置算錯，標籤露出、字掉 | markdown | 第 1 顆 | |
| M5 | d127db65d：撤回 AI 帶走它兩次寫入之間別人打的字 | `historyRunUndo` | 20 顆抓不到 | 補：`historyRunUndoBetween` |
| M6 | 924ecc53d：別台傳來的改名沒替舊段落補紀錄 | 標籤四個 property＋`receivedDerivation` | 8 顆抓不到 | |
| S1 | d514e41ee：永久刪除沒說那一列還在不在 | 合併規則 | 12 顆抓不到 | |
| S2 | 020fdf2a9：建立的照抄沒跟著建立結束 | 合併規則 | 8 顆抓不到 | |
| S3 | 1b623b57f：移除沒丟掉它看過的值 | 合併規則 | 8 顆抓不到 | |
| S4 | 9928de1aa：「列還在不在」太晚才判斷 | 合併規則 | 8 顆抓不到 | |
| S5 | 9194d5bc0：重新釘上的捷徑被舊移除拿走 | 合併規則 | 8 顆抓不到 | |
| S6 | 391df2d4b：排序鍵沒跟著顯示的父層 | 合併規則 | 8 顆抓不到 | |
| S7 | ff3b23b6e：舊版的手動值經轉手沒記成手動 | 合併規則 | 8 顆抓不到 | |
| V1 | 126e91843：讀不到來源筆記還給相近筆記 | `sessionReadsOwn`、`permissions` | 8 顆抓不到 | |
| V2 | 725d1fbc5：其他分頁登出後還留別人的整篇文字 | 共編＋`multiTab` | 20 顆抓不到 | |

25 個裡現有隨機測試抓到 4 個（F2、F8、E2、M4）。補完後是 12 個，其中 F1、M3、F6 的檢查偏固定情境（見下）。

「抓不到」只對 `base/115` 當時的測試與產品成立；之後的測試或產品改動可能改變結果。

固定案例：除了 M2 是既有的 `hugeNoteMerge` 紅，其餘每一個退回時都有修正附的（或既有的）固定測試紅。

## 補了什麼、為什麼原本抓不到

| # | 原因 | 補法 | 退回時 | 乾淨程式 |
| --- | --- | --- | --- | --- |
| E1 | 沒有任何隨機測試經過卡片編輯器 | 打字、別處加行、等自動存檔隨機交錯；別處的行不能少，打字那一行只能有一份 | 3/3 紅 | 5/5 綠 |
| F3 | 假的本機資料庫用號碼認列，也沒有「號碼換掉」這一步；歷史太短，佇列很少超過一列 | 假資料庫照真的用鍵認列；加一個先排 2–4 筆再亂來的屬性，只有它會換號碼 | 6/6 紅 | 4/4 綠 |
| F4 | 沒有測試讓補排的列亂序到達 | 真的本機副本 worker，亂序排入最多三筆 | 3/3 紅 | 6/6 綠 |
| F6 | 「第一次下載卡住、同時 refresh 成功」很少隨機湊到 | 偏固定情境：固定這三步，只有前後各最多四步與分頁、回哪個請求是隨機的 | 3/3 紅 | 6/6 綠 |
| M5 | 隨機計畫裡沒有人在 AI 兩次寫入之間打字 | 人與 AI 隨機交錯插段落再撤回；AI 的行只能留在跟人的行擠在一起的那一段 | 3/3 紅 | 6/6 綠 |
| M1 | 沒有只看空行的測試；`noteConflictRandom` 平常用固定種子 | 兩邊隨機收掉空行 | 3/3 紅 | 5/5 綠 |
| F1 | 沒有「伺服器一直沒回、又接著打字再存」的順序 | 固定情境：只有別台行數（1–3）與接著存的次數（1–3）是隨機的，一共 9 種 | 3/3 紅 | 5/5 綠 |
| M3 | 產生器沒有「段落加程式碼塊換成兩句」 | 固定情境：只有用的字與前後有沒有段落是隨機的 | 3/3 紅 | 6/6 綠 |

M3、F1、F6 是把固定情境的參數或前後步驟隨機化，能找到的新東西有限；其他五個是新的操作或順序。

`historyRunUndoBetween` 的缺口：人的行跟 AI 的行擠在同一段時，AI 的行留多少都算過（只要回應有說），回應說「保留」卻沒有東西被保留也不會紅。

## 耗時

本機 vitest 回報的測試時間（不含載入）。

| 檔案 | 改前 | 改後 |
| --- | --- | --- |
| `writeQueueModel`（純前端，上限 5 秒） | 8–9 秒（本來就超過） | 約 12 秒 |
| `multiTab`（純前端，上限 5 秒） | 約 33 秒（本來就超過） | 35–37 秒 |
| `stuckDraftToRecovery` | 約 3 秒 | 約 3 秒 |
| `cardEditElsewhere`（新） | | 1.4 秒 |
| `queueRowOrder`（新） | | 1 秒 |
| `paragraphUnionBlankLines`、`noteMergeKinds`（新） | | 0.1 秒內 |
| `historyRunUndoBetween`（新，要資料庫，上限 30 秒） | | 5 秒 |

## 量的時候發現、乾淨程式上就有的事

- **#3662**：四筆以上都走補排時，較早的存檔可能排到較晚的後面（釘成 `itFailsBecause`）。
- **#3690**：`localDbSharedQueue` 偶爾紅（種子 40607314、66554971）。
- **#3691**：`tags` 的隨機指令序列紅（種子 485632972）。
- `saveTiming` 在不少新種子上紅，訊息屬於 #3550、#3559 那兩類，另有「(typed here) is gone」的種子，沒有逐一比對是不是同一個原因。
- F5 試過在 `localDbSharedQueue` 加「撤掉草稿後立刻重試」的步驟：退回時紅，乾淨程式上也紅（訊息相同：`held by the tab after it saved, not on disk`，一次抽樣），分不出是產品還是模型，沒放進去。
- `noteConflictRandom` 沒設 `RSEEDS` 時跑固定的四組種子。
