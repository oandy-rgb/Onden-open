# 搜尋與查詢統一：先查現況（2026-12-08）

> 狀態：歷史紀錄（寫於 2026-12-08，main 484452e4；只讀程式與文件，沒有改程式、沒有跑測試）

擁有者 2026-12-08：「搜尋統一先去查」。要評估的想法：一個引擎回答「我的東西裡有什麼」；每個功能＝一個查詢＋一種畫法；AI 的範圍＝一個查詢；發布把查詢結果凍結；使用者不寫查詢語法。
三層原則（`docs/decisions/three-layers-folder-moc.md`）在分支 `origin/docs/three-layers-principle`（PR 號碼無法確認，見第 5 節）。
標記：**看過**＝我讀了那段程式（檔案:行）；**推測**＝由文件或名稱推得、沒讀實作；**掃描**＝引自 2026-11-14 掃描報告、這次沒重驗。

## 1 總表：今天有幾條搜尋與查詢路

「在哪裡算」欄：SQL＝伺服器 Postgres；JS＝瀏覽器程式；本機＝裝置上的 sql.js 鏡像（要被拿掉）。

| 路 | 入口 | 在哪裡算 | 能篩什麼 | 日期語意 | 上限與分頁 | 即時更新 | 權限範圍 | 主要檔案 | 依據 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 筆記搜尋（側欄、指令面板、`((`） | `reads.notes.search` | 先 SQL，離線退本機，沒結果再 JS 錯字容忍 | 文字、`#標籤`、`key:value`（離線的 `key:value` 不篩） | 無 | 前端 30 筆；伺服器文字少於 2 字回空；無分頁 | 輸入即查，無訂閱 | `readableScopeSql` 推進 SQL | `lib/data/noteSearch.ts:51-85`、`services/nodeSearch.ts`、`routes/nodes.ts:61-67` | 看過 |
| 　伺服器全文 | `GET /api/nodes/search` | SQL：有 pgroonga 用它，沒有（PGlite、桌面、瀏覽器版）用 `pg_trgm`＋`ILIKE`；含 PDF 文字 | 同上，另可含任務 | 無 | 預設 30 | 無 | 同上；排除系統筆記 | `services/textSearch.ts:1-45` | 看過 |
| 　本機索引 | `localCopy.search` | 本機：FTS5 trigram，不行退 `LIKE` | 只有文字與 `#標籤`（標籤在前端另濾） | 無 | 50 筆後前端切 30 | 無 | 鏡像只有此裝置讀得到的 | `lib/localDbWorker.ts:1505-1555`；PDF 文字不在鏡像（`:47`） | 看過 |
| 　錯字容忍 | Fuse.js | JS，掃已載入的筆記 | 標題、內文 | 無 | 30 | 無 | 記憶體裡已有的筆記 | `noteSearch.ts:140-165` | 看過 |
| 　語意搜尋 | `moduleReads.semantic` | 伺服器向量（功能開啟才有） | 純文字 | 無 | 補滿到 30 | 無 | 同伺服器 | `noteSearch.ts:87-98` | 看過（實作端沒讀） |
| 檢視（表格、看板、月曆、卡片） | `…/views/:id/exec` | SQL | 欄位篩選運算（eq、contains、範圍…）、排序、分組；來源＝一個標籤的成員或一則筆記的子頁 | 內建時間欄位照 UTC（見第 2 節） | 每頁預設 200、最多 500；偏移分頁，有 `total` | `useLiveRefetch("changed")` | 先取可讀 id 清單再 `id = ANY(…)` | `services/collectionViewQuery.ts:82,112`、`filter/sqlClauses.ts`、`tagViews.ts:371-378`、`noteViews.ts:276` | 看過 |
| `onden-query` 區塊 | `POST /api/query` | SQL | 標籤（多個＝OR）、`where`（API 支援範圍；區塊語法只能寫等於）、排序 | 同檢視的 SQL 編譯器 | `limit` 預設 50、最多 200，超過回 400；偏移分頁 | 無（只在區塊文字變時查一次） | `readableScopeSql` | `services/nodeQuery.ts:79,131-176`、`markdown/src/queryBlocks.ts:104-118`、`OndenQueryBlock.tsx:50-76` | 看過 |
| `onden-base` 區塊 | `BaseRenderer` | JS，瀏覽器算 | `hasTag`、`hasLink`、屬性比較；`inFolder` 恆為假 | 屬性日期以日期瞬間比（`compareAttribute`） | 無 | 隨記憶體筆記變 | 只能算已送到瀏覽器的筆記（檔頭自述「不是授權」） | `markdown/src/basesEval.ts`、`lib/basesEval.ts` | 看過 |
| 發布凍結 | 發布與匯出時 | 伺服器：`onden-query` 走 `runNodeQuery`，`onden-base` 走同一份 JS 計算器 | 同上，只列已發布頁 | 發布當下 | 每區塊 `FROZEN_ROWS_MAX`＝200 | 不更新（定案） | 以發布者身分，再限已發布頁 | `modules/website/publishing/queryBlocks.ts`、`queryBlocks.ts:26` | 看過 |
| MCP `searchNodes` | AI 工具 | SQL，同 `nodeSearch` | 同筆記搜尋 | 無 | 預設 20、最多 50 | 無 | 同上（actor 推進 SQL） | `services/agentTools/searchNodes.ts` | 看過 |
| MCP `queryView` | AI 工具 | SQL，走 `executeTagView` | 同檢視；只認標籤上的檢視 | 同檢視 | 最多 200、固定從 0 開始、只回 `count`＝本頁列數，沒有 `total`／`next` | 無 | 同檢視 | `agentTools/queryView.ts` | 看過 |
| 任務議程 | `/api/tasks/agenda` | SQL，分桶在 SQL 的 `CASE` | 狀態、日期 | **工作區時區與日界**（`localDayId`） | 無分頁，全給 | 掃描未查 | `readableScopeSql` | `modules/tasks/agenda.ts`、`services/tasksStore.ts:156-168` | 看過 |
| 任務桶（前端） | 日記頁等 | JS，`taskBucket` | 同上 | 前端「今天」 | — | — | — | `lib/tasks/journalBuckets.ts`；與 SQL 由 `taskBucketRule.integration.test.ts` 對齊 | 看過（測試名稱） |
| 複習 | `/api/review/*` | SQL 取卡、JS 判到期與每日上限 | 範圍、到期、新卡 | 工作區日（`localDayId`） | 每日上限 | 掃描未查 | `readableScopeSql` | `modules/review/service.ts:247,361,384-394` | 看過 |
| 歷史 | `/api/history/*` | SQL | 某天儲存、刪除、某時刻狀態 | 工作區時區＋日界（`sqlDayStart`） | `limit` 最多 200、`offset` 最多 100000 | 掃描未查 | 讀取範圍由 `services/history/readableNotes.ts` 限定（推測：未讀其內容） | `routes/history.ts:78-94`、`services/history/bodyEvents.ts:59-69` | 看過 |
| 日記／日曆 | `/api/day/:date/lens`；日記由前端開 | 伺服器唯讀 lens；日記建立在前端 | 一天 | 工作區日 | — | — | — | `modules/daily/index.ts`、`lib/data/dayNotes.ts` | 看過（lens 實作沒讀） |
| RSS | `/api/rss/items` | SQL | 來源、「人」的聲音 | 發布／抓取時間排序 | 游標分頁 | 無 | 可讀來源 id 推進 SQL | `modules/rss/routes.ts:206-221` | 看過 |
| 收件匣 | `/api/inbox` | SQL | 操作者、事件類型、`since` | 時間篩 | 預設 100、最多 500，只有 `limit` | 掃描未查 | `inboxQueue(actor…)` | `routes/inbox.ts:252-263` | 看過 |
| 外部行事曆 | `/api/external-calendars/events` | 伺服器；來源是外部訂閱 | 日期窗 | `from`／`to` 為日，至多 62 天 | 窗限制 | 無 | 本人的訂閱 | `external_calendars/routes.ts:94-102` | 看過 |
| 筆記內尋找 | 編輯器 | JS，CodeMirror 內建搜尋 | 這則文字 | 無 | 無 | — | — | `MarkdownEditor.tsx:85` | 看過（只讀 import） |
| 網站搜尋 | 發布網站 | 靜態：建站時 Pagefind 建索引，瀏覽器載入 | 標題、標籤、內文 | 無 | Pagefind 預設 | 無（凍結） | 只含已發布頁 | `publishing/siteSearchIndex.ts`、`lib/siteSearch.ts` | 看過 |
| 地圖 | — | — | — | — | — | — | — | 倉庫裡找不到地圖模組，也找不到 PR #2511 | 無法確認 |

**標籤頁**沒有獨立的搜尋入口（沒找到對應程式，推測由檢視與側欄承擔）。

## 2 重複與不一致（兩條路對同一件事答案不同）

1. **「某天」是哪一天。** 檢視篩選「更新時間 is 2026-11-14」：`sqlClauses.ts:107-110` 把日期轉成 `timestamptz` 後比相等，連線時區固定 UTC（`db.ts:53`），所以只對上 UTC 午夜那一瞬間，等於永遠空。歷史的「這天被改的筆記」用工作區時區與日界（`bodyEvents.ts:59-69`），任務議程也是（`tasksStore.ts:156`）。台北使用者問「11/14 改了什麼」，檢視與歷史答案不同。（掃描 M2 的同一件事，這次對照程式確認仍在。）
2. **權限範圍兩種做法。** `nodeQuery`、`nodeSearch`、議程、複習把 `readableScopeSql` 寫進 SQL；檢視先用 `readableNodeIdSet` 取出全部可讀 id，再 `id = ANY($3)`（`tagViews.ts:378`、`collectionViewQuery.ts:112`）。AGENTS.md 的規則是不先全量取出；這是不是登記過的例外，這次沒查到。一萬則筆記時，每次開檢視都帶一萬個 id。
3. **上限五種。** 檢視 200／500、`onden-query` 50／200（超過報錯）、凍結 200、搜尋 30、MCP 搜尋 20／50、MCP `queryView` 200 且不能翻頁。AI 看到 `count` 會以為是全部，其實不是。
4. **同一條搜尋，三個後端。** 一個字的查詢走裝置索引（`noteSearch.ts:54-58`）、其餘走伺服器；離線的 `key:value` 被略過；PDF 文字只有伺服器找得到（`localDbWorker.ts:47`）。錯字容忍比對的是記憶體裡的 `markdown`，而精簡開機的筆記可以是空字串（`api.ts:24-28`），所以這一層漏的筆記不固定。
5. **`onden-query` 與 `onden-base` 答案不同。** 前者是 SQL，只能列標籤與屬性，區塊語法寫不出範圍（`queryBlocks.ts:104-118`，`where` 只存字串，掃描 M8）；後者是 JS，只算瀏覽器已有的筆記，`inFolder` 恆假。同一個「某標籤、某屬性」寫在兩種區塊，結果的筆記數可以不同。
6. **更新方式不同。** 檢視有 `useLiveRefetch`（`CollectionView.tsx:137`）；`onden-query` 區塊沒有（`OndenQueryBlock.tsx` 無此呼叫）；`onden-base` 隨記憶體變。

## 3 已有的共用零件

- 篩選運算只有一個 SQL 編譯器：`services/filter/sqlClauses.ts`，檢視與 `onden-query` 共用。
- 屬性值的比較與排序規則在 `@onden/markdown`（`compareAttribute`、`compareAttributeOrder`），前後端兩邊用，已有對照夾具。
- 查詢區塊語法 `parseQuerySpec`、搜尋語法 `parseSearchQuery`、`taskBucket`、日期運算都在 `@onden/markdown`。
- 讀取範圍：`readableScopeSql`（SQL）與 `readableNodeIdSet`（集合）；分頁 `services/paging.ts`；工作區日 `localDay.ts`。
- 文字比對引擎 `textSearchEngine()` 已有「伺服器／可攜」兩版，同一份呼叫端。
- 最重要的一個：**後端本來就能跑在 PGlite 上**（桌面版、瀏覽器版、雲端測試；`docs/architecture/portable-backend.md`）。

## 4 統一引擎：三種設計

**今天的事實前提。** 2026-12-03 擁有者定了所有裝置都當 PGlite 節點、sql.js 整個拆（`docs/architecture/proposals/phone-pglite-node-2026-11-30.md` 第 8 節第 4、6 題）。節點跑的是同一份後端。**還沒做**：今天的手機與桌機網頁仍走伺服器加 sql.js 鏡像；`reads.notes.search` 的「離線退回本機」要改問本機節點，提案已寫明要改。伺服器在跑的：全部查詢路（上表）。本機版（瀏覽器版）有：後端整套都在 Worker 裡，所以搜尋與查詢都有，但文字搜尋是 `ILIKE`，沒有 pgroonga。

### A　同一套 SQL，伺服器 Postgres 與裝置 PGlite 都跑

- **藏住的**：資料在哪、怎麼比對、權限怎麼限；呼叫端只給「查詢規格」。
- **呼叫範例**：`workspaceQuery({ source: { tag: "課程" }, where: [{ field: "due", op: "lte", value: today }], sort: "-updated_at", page })`。行事曆＝`where: 有日期`＋月曆畫法；複習＝`where: 到期`＋卡片畫法。
- **成本**：中。把 `executeView`、`runNodeQuery`、`searchNodes`、議程、歷史收成一個入口，其中檢視的權限改走 `readableScopeSql`。零件大多已存在。
- **會壞什麼**：PGlite 與 Postgres 的差異（排序規則、`pg_input_is_valid` 在 PGlite 版本上是否有，**沒驗證**）；pgroonga 與 `ILIKE` 排名不同，同一個查詢在伺服器與裝置的順序可能不同。
- **離線與本機版**：天然支援，節點上的答案和伺服器用同一份 SQL。
- **發布凍結**：發布時在伺服器跑同一個入口，`within` 限已發布頁，已經是現在的做法。
- **AI 範圍**：範圍＝規格；實際可讀集合永遠＝規格∩操作者的讀取範圍，規格只能縮小、不能放大。
- **手機一萬則**：**沒量**。已量的是平板 412 則：搜尋 0.03–0.69 秒、讀一則 6–20 ms，記憶體 0.6–1.15 GB（提案第 2 節）。一萬則的 `ILIKE`、檢視與記憶體都是推測。

### B　`@onden/markdown` 的純 TS 計算器

- **藏住的**：同一個計算器吃筆記陣列，前端、伺服器（發布時已經在這樣用）、AI 都能用。
- **呼叫範例**：`evaluate(spec, notes, ctx)`。
- **成本**：中到高：要把 SQL 篩選運算、排序、分組與全文搜尋都重寫成 TS，再與 SQL 對一遍。
- **會壞什麼**：必須先把筆記載進記憶體，但精簡開機的內文是空的；權限靠呼叫端先篩，檔頭自己寫「不是授權」；全文與錯字容忍的品質難比 SQL；分頁與 `total` 要自己做。
- **離線與本機版**：不依賴資料庫，所有裝置都能跑。
- **發布凍結、AI 範圍**：發布已可用；AI 需另外先取權限內的筆記，容易重走「先取出再另寫可見性」。
- **手機一萬則**：篩選本身是毫秒級（推測），但要把一萬則的內文放記憶體，與 A 的記憶體問題相同或更糟。

### C　規格是資料，SQL 是唯一執行器，TS 只當對照與小集合

A 加上一個 `@onden/markdown` 的**共用規格型別**（來源、篩選、排序、分頁、日期用工作區日），再保留一個小的 TS 評估器，只用在兩處：測試夾具對照 SQL（像標籤成員已有的 `tagMembershipParity.json`）、發布時對少量筆記。使用者不寫語法；檢視設定畫面產生規格。`onden-query`／`onden-base` 文字語法可以先留著，只是兩者都翻成同一個規格。

## 推薦：C（以 A 為執行器）

理由：後端已經能在裝置上跑，且擁有者已決定節點化，A 不需要新引擎；B 要把大半個 SQL 重寫成 JS，又要求筆記全載入，與「一萬則手機」衝突。C 比單純 A 多的只有「規格型別＋對照夾具」，那正是第 2 節幾個不一致的來源：日期語意、權限範圍、上限。

風險：（1）節點化還沒完成，統一前裝置端仍是 sql.js，不能同時改；（2）一萬則手機沒量過，要先量再承諾；（3）搜尋排名在 pgroonga 與 `ILIKE` 之間不會一致，需要擁有者接受「同裝置一致、跨裝置排名可略有差」；（4）日期語意要改成工作區日，會改變既有檢視的篩選結果，屬於改政策行為，要逐項列出受影響的檢視。

## 5 要問擁有者的與沒能確認的

要問：
1. 檢視的日期篩選改成工作區日界，可以嗎？（會讓既有「更新時間 is …」的檢視從永遠空變成有結果。）
2. 跨裝置的搜尋排名可略有不同，可以接受嗎？
3. 一個字的中文查詢要不要也走伺服器（今天走裝置索引）？
4. 文字語法 `onden-query`／`onden-base` 要不要最終只留一種？
5. 行事曆、地圖、複習各自是「規格＋畫法」還是留一部分自己的算法（複習的間隔重複演算法不是查詢）？

沒能確認：
- PR #2511（地圖）在這個倉庫查不到（回 404），倉庫裡也沒有地圖模組；地圖的讀取路無法評估。三層原則的 PR 號碼也沒查。
- 檢視、議程、複習、收件匣、RSS 的「即時更新」只確認了檢視與 `onden-query`，其餘寫「掃描未查」。
- 日記 lens 路由（`routes/day.ts`）與語意搜尋伺服器端沒細讀。
- PGlite 能否跑 `pg_input_is_valid`、一萬則的效能，都沒驗證。
- 標籤頁沒找到獨立搜尋入口。
- 掃描報告 2026-11-14 的幾項已修（檢視排序補了 `id`、日期屬性守門、`queryView` 走 `executeTagView`），這次以程式為準。
