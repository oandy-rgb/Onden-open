# 可攜後端：同一套 Hono 後端放進別的環境

> 狀態：現行（最後確認 2026-12-22）。第 1 批（地基）已實作並測試。承接實驗 PR #1140（`docs/research/browser-trial/`）。
> 第 2 批（瀏覽器 App 本體）已實作：見 [browser-app.md](browser-app.md) 與本文 §8。第 3 批（PR 預覽網址＋WebKit／iOS 測試）與桌面 App（PR #1133）共用這一批。
> 正式伺服器行為不變：預設仍是真 Postgres（`pg` Pool）＋pgroonga＋`AsyncLocalStorage`＋`node:*`。
> 涵蓋：packages/backend/src/app.ts, packages/backend/src/server.ts, packages/backend/src/db.ts, packages/backend/src/dbPglite.ts, packages/backend/src/requestContext.ts, packages/backend/src/services/textSearch.ts, packages/backend/src/dbKysely.ts

## 1. 怎麼拆（已實作）

| 責任 | 入口（catalog） | 說明 |
| --- | --- | --- |
| 組裝 | `src/app.ts`（`be-app`） | 只組路由與中介層：沒有 top-level await、不監聽埠、不跑遷移與背景工作。任何環境都能 import。守門：`guards/portableBackend.guard.test.ts`。請求本文大小與每人每分鐘寫入次數的上限（`services/requestLimits.ts`）只在伺服器生效（`deviceKind()` 是 null），桌面版與瀏覽器版不限。 |
|  | 公開路徑 | `app.ts` 的 `PUBLIC_PATHS` 之外，自己節點傳輸開著時（2026-12-19 起預設開，只有 `ONDEN_PEER_TRANSPORT=0` 或 `off` 才關）另有 `/api/peer/pair/request`、`/pair/collect`、`/api/peer/node` 不需登入（`peerTransportOn()` 才算公開；營運者須知：[deploy.md](../agents/deploy.md)「環境」）。 |
| Node 開機 | `src/server.ts` | 遷移、背景工作、`serve()`。`npm start`／`dev`、Dockerfile、persona 腳本改指它；測試改 import `app.ts`。 |
| 資料庫 | `src/db.ts`＋`src/dbPglite.ts`（`be-db`） | `db.ts` 仍是唯一 import `pg` 的檔（守門規則 `be-pg-driver`）。`ONDEN_DB_DRIVER=pglite` 時 `pool` 換成 `PglitePool`；`q()`、`withTransaction`、`withSavepoint`、`withReadSnapshot` 不變。 |
| 跨實例鎖 | `db.ts` `withLeaderLock` | 原本 `backgroundJobs`、`outbox`、`tasks/scheduler` 各寫一份「pool.connect＋pg_try_advisory_lock」，收成一個。PGlite 只有一個程序，直接執行。要在請求結束後繼續握著的鎖用 `tryHoldLock`（全部放在一條專用連線上；PGlite 只記在程序內）。 |
| 遷移來源 | `src/dbMigrations.ts`（`be-migration-source`） | 預設讀 `db/migrations`；沒有檔案系統的環境用 `useMigrationSource()` 注入。`portableMigrationSql` 拿掉 PGlite 沒有的 `age`、`pgroonga`、`pg_stat_statements`，其餘 SQL 與正式版逐字相同。 |
| 請求上下文 | `src/requestContext.ts`（`be-request-context`） | 見 §3。 |
| Node 內建模組 | `src/nodeBuiltins.ts`（`be-node-builtin`） | `process.getBuiltinModule` 呼叫時才找；瀏覽器打包不必 alias。 |
| 搜尋 | `src/services/textSearch.ts`（`be-text-search`） | 見 §4。 |

### 1.1 PGlite 單一連線（§ 實驗發現的死結）

PGlite 只有一條連線，而後端假設「握著交易的 client 之外，另有連線可以 `pool.query`」。`dbPglite.ts` 兩條規則：

1. `connect()` 是 FIFO 互斥鎖：誰握著 client，誰就獨佔資料庫直到 `release()`；兩個請求的交易不會交錯。等待者有逾時（預設 10 秒，同 `PG_CONNECT_TIMEOUT_MS`），錯誤訊息與 `pg` 相同；放棄等待的人不會讓鎖卡住。
2. 在交易裡呼叫 `pool.query()`（`db.ts` 的交易 context 回答「現在在哪個交易」）就用該交易的 client。例如 `blobs.putBlob` 原本刻意走另一條連線，現在跟著交易提交或回滾；它以內容雜湊為鍵、冪等，無影響。其餘約 160 處 `pool.query` 在 PGlite 上同理：**語意差異**是「原本會先於交易提交」的寫入現在跟著交易；整合測試在 PGlite 上全跑過（§6）。 真 Postgres 上刻意分開提交的那種（`db.ts` `queryOnSeparateConnection`）另有自己的 2 條連線：呼叫者已握著一條交易連線，再向同一個 `pool` 要會在連線全被握住時死結（一次很多存檔時除了一筆全部 503）。

3. `end()` 之後，`query()`／`connect()`／`database()`（含已取得的 client）一律拒絕，與 `pg` 的 `Cannot use a pool after calling end on the pool` 同義；以前會悄悄開第二個資料庫（`memory://` 是空的）。重新開始必須是新的 `PglitePool`，產品裡沒有這條路（桌面關閉、`admin.ts`、建置腳本都是 `end()` 後離開）。 **界線**：這只保護「有呼叫 `end()`」的關閉；瀏覽器版的 worker 從不 `end()`，被瀏覽器終止（分頁關閉、bfcache 淘汰）時沒有任何事件，「結束後丟錯」不涵蓋那條路（那是存檔與 #1877 處理的另一類）。建置腳本（`prepareSnapshot.ts`、`makeOldCopy.ts`）在傾印前 `awaitAllDispatchers()`，結束走 `pool.end()`（先排空），不直接 `pglite.end()`。

4. PGlite 是單人模式的 Postgres，沒有 checkpointer：WAL 不會因為量大自己回收。連線交還後，池子最多每秒看一次「上次 checkpoint 之後寫了多少 WAL」，超過 `max_wal_size` 就排一個 `CHECKPOINT`（`recycleWal`，和一般 client 一樣排隊拿連線，不會跑進別人的交易）。記憶體相關的啟動設定（`PGLITE_SETTINGS`：小的 `shared_buffers`、WAL、`maintenance_work_mem`）也在 `dbPglite.ts`，數字與理由見 [browser-app.md §4.1](browser-app.md#41-記憶體與-wal2026-12-08)。

5. PGlite 沒有 autovacuum：表的統計不會自己更新，連線在表還小時快取的計畫（外鍵檢查、觸發器裡的查詢）也就不會重做，工作區一筆一筆長大後每次存檔會把整張表讀一遍（issue #2001）。所以每第 32 次寫入在自己的交易裡由 `spine/senderStatistics.ts` `refreshStatisticsOfGrowingTables` 用 autovacuum 的門檻檢查 `db.ts` `TABLES_A_NOTE_WRITE_FILLS`，過期的表就分析；伺服器上 autovacuum 已經做了，這個檢查什麼都不做。

另外對齊 `pg` 的行為：`bigint`／`numeric` 回字串（事件游標、`parseBigintId` 依賴）；沒有參數的字串走簡單協定（可含多個語句，遷移檔需要；大量寫入（`db.ts` `withBulkWrites`）的交易開頭也靠它，把 `BEGIN` 與交易內的規劃設定放在同一趟）；對已中止的交易 `COMMIT` 回 `command: "ROLLBACK"`（`db.ts` 因此把它判為失敗，不是成功）。

### 1.2 Node 專屬清單與處理狀態

「已收」＝已在 catalog 入口後面，瀏覽器版只要換入口實作；「第 2 批」＝瀏覽器版要處理（處理結果見 §8 與 browser-app.md）。

| 項目 | 狀態 |
| --- | --- |
| `pg` 連線池 | **已收**：`db.ts`（守門 `be-pg-driver`），底下可換 PGlite。 |
| `node:async_hooks` `AsyncLocalStorage`（7 處） | **已收**：`requestContext.ts`（守門 `be-async-hooks`）。better-auth 自己另有一份 ALS（`@better-auth/core/async_hooks`）：第 2 批打包時 alias 到同一個串行堆疊替身（`browser-shims/asyncHooks.mjs`），因為它的 browser 條件用單一全域變數、兩個請求同時會互相覆蓋。 |
| `node:fs` 讀遷移檔 | **已收**：`dbMigrations.ts` 的 `useMigrationSource`。 |
| 開機段（top-level await、`serve()`、背景工作） | **已收**：`server.ts`。 |
| 定時工作／advisory lock | **已收**：`backgroundJobs.ts` 的 `startPeriodicJob` ＋ `withLeaderLock`；PGlite 不搶鎖。第 2 批的決定：只啟動工作區時鐘、dispatcher catch-up、任務模組的排程，且每一次都經 worker 的佇列（`useJobRunner`）；outbox、RSS、推播提醒、外部行事曆、事件修剪不啟動。 |
| pgroonga 搜尋 | **已收**：`services/textSearch.ts`，資料庫有就用，沒有用可攜版。 |
| `node:fs` 媒體儲存（`services/mediaStore.ts`、`media.ts`、`MEDIA_DIR`） | **已收（第 4 批）**：全部經 `services/mediaFiles.ts` 的 `MediaFiles` 接口（`mediaFiles()`／`useMediaFiles()`；伺服器預設是磁碟，瀏覽器版是 OPFS／IndexedDB）。第 2 批曾關閉上傳，理由與後來的做法見 browser-app.md §6、§14。 |
| `node:fs` 其他（`auth.ts` 密鑰檔 `content/.auth-secret`、`git.ts`、備份暫存、匯出） | **第 2 批已處理**：auth 密鑰每次啟動隨機產生（本機登入每次重簽，不必存）；`git.ts`、備份暫存不提供；匯出改走 fflate。 |
| `node:crypto`（約 37 檔：`randomUUID`、`createHash`、AES 一處） | **第 2 批已處理**：`browser-shims/crypto.mjs`（`@noble/hashes` 同步 SHA-256；WebCrypto 是非同步的，`sha256Hex` 是同步呼叫）。AES（API 金鑰加密）試用版不提供。 |
| `Buffer`、`node:path`、`node:url`、`node:events`、`node:util` | **第 2 批已處理**：`buffer`、`path-browserify`、`events`、小型 `url`／`util` 替身（`isDeepStrictEqual` 為結構比較）。 |
| `node:stream`、`zlib`（備份 zip） | **已處理**：後端本身只用 fflate 寫讀 zip（`services/zip.ts`，伺服器與瀏覽器版同一份，不再有 `archiver`／`yauzl` 替身）；瀏覽器版只替換底層：`browser-shims/vfs.mjs`（記憶體檔案系統，`node:fs`、`fs/promises` 的替身）、`stream.cjs` 補了 `Readable.fromWeb`／`toWeb`、`Transform`、`pipeline`，見 browser-app.md §12.3。 |
| `sharp`（原生模組，圖片縮圖） | **已收（第 4 批）**：`services/imageCodec.ts` 的 `imageCodec()`／`useImageCodec()`；伺服器預設 sharp，瀏覽器版用 `createImageBitmap`＋`OffscreenCanvas`（browser-app.md §14.4）。 |
| `safeFetch.ts`（`node:http/dns/net`）、RSS、頁面中繼資料 | 瀏覽器版不提供（CORS、SSRF 防護依賴 DNS）。 |
| `simple-git`、`@octokit`、`web-push`、`pagefind` | 瀏覽器版不提供（路由層回 404＋白話說明）。 |
| MCP 伺服器（`@modelcontextprotocol/sdk`） | 瀏覽器版不提供。 |
| SSE 即時通知（`routes/events.ts`） | **第 2 批已處理**：頁面的 `EventSource` 替身經橋讀串流（worker 在佇列外轉發記憶體內的通知；`rows` 框的讀取權限過濾會查資料庫，經 `PglitePool` 的鎖排隊）。資料庫在提交時發的「哪些列變了」通知（`LISTEN onden_rows`，`db.ts` 的 `listenToChannel`）兩種 driver 都支援：真 Postgres 用池外一條專門的連線，PGlite 用 `onNotification`；試用版只允許一個分頁（Web Locks），沒有用 `BroadcastChannel`。 |
| 瀏覽器禁止的標頭（`cookie`、`origin`、`set-cookie`） | **第 2 批已處理**：`localSession.ts` 用 Proxy 換掉 `headers`（含 session cookie 與 `origin`）。 |

### 1.3 資料夾上的資料庫每次提交都刷到磁碟（已實作）

PGlite 原樣從不刷盤：啟動參數帶 `-F`、`fdatasync` 什麼都不做、Node 檔案系統沒有 `fsync`，COMMIT 回報時資料只在作業系統快取。資料夾上的 PGlite（桌面版）由 [`pgliteDiskFs.ts`](../../packages/backend/src/pgliteDiskFs.ts) 補上 `fsync`，並用 `fsync=on`、`wal_sync_method=fsync` 啟動；`memory://` 與瀏覽器版（自己的檔案系統）不變。

- 刷盤失敗：程序直接結束（不能回錯誤給 Postgres：PGlite 裡的 PANIC 會在查詢中無限迴圈）。下次開啟由 WAL 復原；桌面版會說後端停了。
- 新建的資料庫在開好後整個資料夾刷一次（initdb 寫入時用的檔案系統刷不了）。
- 磁碟說「資料夾不能刷」時（Windows，和某些網路磁碟或特殊檔案系統）只略過資料夾；資料夾回報讀寫錯誤（`EIO`）、或任何檔案刷盤失敗，一律照上面「刷盤失敗」處理。
- 成本：每次存檔多 2 次刷盤；第一次啟動（建庫加全部 migration）在慢磁碟上明顯變長。被強制結束後的第一次重開也一樣：整個資料庫要重刷約三千次（正常關閉後只要幾次）；每次刷盤要 57 ms 以上的磁碟，會超過電腦版等後端的 180 秒。

## 2. 資料庫選擇與設定

| 設定 | 意義 |
| --- | --- |
| `ONDEN_DB_DRIVER=pglite` | 用 PGlite（預設真 Postgres）。 |
| `ONDEN_PGLITE_DIR` | PGlite 資料位置；預設 `memory://`（Node 可給資料夾，瀏覽器的 `idb://`、`opfs-ahp://` 由第 2 批的開機檔給）。 |
| `ONDEN_PGLITE_SNAPSHOT` | `dumpDataDir()` 產生的 tar：第一次開啟從它還原，不必重跑 150 支遷移（測試與桌面預建庫用）。 |
| `ONDEN_SEARCH_ENGINE=portable\|pgroonga` | 強制搜尋引擎；預設依資料庫有沒有 pgroonga 自動選。 |

PGlite 開機時另外 `CREATE EXTENSION vector, pgcrypto, pg_trgm`。每支遷移在 PGlite 上跑的是 `portableMigrationSql(檔案) + trigramStandInSql(檔案)`：被拿掉的 pgroonga 索引，在**同一支遷移、同一個交易**裡換成 `pg_trgm` GIN 替身（001 → `content_nodes_trgm_idx`、245 → `node_attributes_pdf_text_trgm_idx`，後者建在 245 自己的 `pdf_text_plain(value)` 上），供可攜搜尋。替身跟著它依賴的物件一起建，所以用較舊的遷移清單跑 `migrate()`（舊副本工具）也不會碰到還不存在的函式（#2457；以前這兩句寫死在遷移迴圈之後）。這些只在 PGlite 路徑做，正式伺服器的結構不變。
`openPglite` 另外帶著 `amcheck` 的檔案（約 22 KB gzip），只給瀏覽器版的背景損壞檢查用：檢查在自己的交易裡 `CREATE EXTENSION amcheck` 再回滾，資料庫不會多出它的函式（[browser-app.md](browser-app.md) §22）。同一個檢查用到 `dbPglite.ts` 的 `onHeldConnection`（在已握住的連線上用 Kysely 的 `sql` 樣板，不走 `q()`）與 `db.ts` 的 `openPgliteCopy`（把存著的副本另外開成一個記憶體資料庫，不碰正在用的那個）。

## 3. 請求上下文：結論

**問題**：後端用 `AsyncLocalStorage` 傳交易（`db.ts`）、cascade 根操作者（`spine/mutate`）、commit／rollback hooks（`spine/txHooks`）、冪等鍵、agent 工具鏈、標籤派送鏈、MCP 請求的 actor。瀏覽器沒有它；zone.js 會換掉全域 `Promise`，實驗要把 async/await 降級才勉強可用，不採用。

**介面**（`requestContext.ts`）：`createContextSlot<T>()` 回傳 `{ run(value, fn), getStore() }`，正好是後端對 ALS 用到的全部（實測 7 處都只用 `run`／`getStore`）。底下是 `ContextProvider`：

- Node（預設）：`AsyncLocalStorage`，程式行為與以前逐字相同。
- 串行堆疊（`createSerialContextProvider()`）：`run()` 把值推進堆疊，`fn` 的 Promise 結束時彈出；`getStore()` 回最內層。不用 zone.js、不碰全域 Promise。瀏覽器版在 import `app.ts` 之前 `useContextProvider(createSerialContextProvider())`。

**足夠的條件**（`test/requestContext.test.ts` 用同一組契約測試跑兩種 provider）：

1. 在 `run()` 裡跨 await、微任務、計時器都拿得到值；巢狀時內層遮蔽外層、結束後還原；丟例外也還原。
2. **宿主一次只跑一個流程**：請求、背景工作都要排進同一個佇列。PGlite 本來就只有一條連線，連線互斥鎖已經讓資料庫操作排隊，所以「一次一個請求」不是額外限制（實驗：20 個並行寫入也是排隊）。

**不足的地方**（測試明確釘住，不默默放寬）：

- 兩個流程交錯時，後一個會讓前一個讀到它的值（測試「overlapping flows」）。例：請求 A 在 await 中，背景工作 B 啟動並進入自己的 `run()`，A 恢復後 `getStore()` 回 B 的交易。所以瀏覽器宿主**不可以**讓背景工作（`setInterval`、outbox、`startDispatcherCatchup`）在請求處理中途自己開跑；要把它們也送進同一個佇列，或只在佇列空閒時啟動。
- 請求裡要放著繼續做的工作（還原、外部效果的第一次傳送、晚一步的衍生更新）一律用 `backgroundJobs.ts` 的 `startAfterRequest`，不自己 `void`。Node 立刻開始；瀏覽器主機收著，等請求最後一個交易結束，才在同一個佇列工作裡一個一個做（`browser/hostQueue.ts`）。還沒走這個入口的：API 模式的 agent 執行與即時共編的存檔（瀏覽器版沒有金鑰、也沒有多人），以及公開網站的搜尋資料包（瀏覽器版不供應網站）。
- 請求回應「之後」才跑的工作：Node 的 ALS 會讓 `setTimeout` 回呼仍拿到原上下文；堆疊版拿不到（測試「a timer started inside run()」）。逐項看後端這類工作：
  - **after-commit hooks**（`txHooks`）：在 `withTxHookScope` 內，於 `storage.run()` 結束後同步執行，不依賴上下文延續，兩種 provider 行為相同。
  - **hook 裡的 fire-and-forget**（`notifyChanged`、`drainOutbox` 的即時觸發）：hooks 在 `withTransaction` 的 COMMIT 之後、呼叫者自己的上下文裡執行（已在交易的 `run()` 之外），所以兩種 provider 看到的都是「不在交易裡」，走 `pool`；行為相同。
  - **outbox／dispatcher catch-up／週期工作**：本來就從 timer 起頭、以 `pool`／`withTransaction` 自己開交易，不指望繼承上下文。
- 所以第 2 批的結論是：**堆疊版夠用，前提是單一佇列**；佇列要放在瀏覽器橋層（每個 `/api/*` 請求與每個背景工作都排進去），不放進後端。若之後要真正的並行，等 TC39 AsyncContext 在目標瀏覽器（含 Safari）可用再換 provider，後端不必改（未查證各瀏覽器支援狀況）。

## 4. 搜尋：兩個實作

`nodeSearch.ts` 只負責「工作區、標籤、屬性、`readableScopeSql`、LIMIT」，文字比對、排序、摘要關鍵字向 `TextSearchEngine.build(alias, queryText, params)` 要四段 SQL：`match`、`order`、`keywords`、`pdfText`（摘要的第二個來源）。**`readableScopeSql` 仍在同一條 SQL 的 WHERE 裡**，LIMIT 落在已授權的列上；沒有應用程式複過濾。結果形狀（`id,title,slug,node_type,snippet,is_task`）不變。資料庫有 pgroonga 就用它，否則可攜版（`ONDEN_SEARCH_ENGINE` 可強制）。

| | pgroonga（正式伺服器） | 可攜版（PGlite、沒有 pgroonga 的 Postgres） |
| --- | --- | --- |
| 比對 | 每個詞 `欄位 &@~ '"詞"'`（加引號的片語，`C++`、`don't`、括號都是原字；不用 `&@`：逐列比對時它會漏掉「哈哈哈好」裡的「哈哈好」；`a OR b` 寫在同一個條件 `'"a" OR "b"'`，分成兩個會被 PostgreSQL 18 併成 `&@~ ANY(…)`，走索引時一筆都找不到），整句查詢要在標題、內文或 PDF 文字其中一處成立 | 每個詞 `ILIKE '%詞%'`（只跳脫 `%`、`_`、`\`），成立的規則相同。PDF 文字是 `pdf_text` 的頁文字（`pdf_text_plain`，一頁一行，不是 JSON），內文沒有命中時摘要取自它；只靠它命中的筆記排在標題、內文命中之後 |
| 查詢語法 | 兩邊同一套（`parseTextQuery`）：詞（AND）、`"片語"`、`a OR b`、`-排除`，OR 結合較緊（`a b OR c`＝a 且 (b 或 c)），只打 `or` 時就是找 or 這個字。其他字元都是詞的一部分；Groonga 的括號分組、`*` 萬用字元、欄位限定**不再是語法**（2026-12-22） | 同左 |
| 只有排除（`-x`） | 不命中 | 不命中（一致；App 也不再拿它做容錯、意思或離線比對） |
| 排序 | 標題相同 → 標題開頭相同 → `pgroonga_score` | 標題相同 → 標題開頭相同 → 自訂分數（詞在標題 1000＋內文出現次數，上限 999，各詞相加）。**第三層以後的相關性不同**，`pgroonga_score` 無法重現 |
| 摘要關鍵字 | 解析出的詞組成 `ARRAY[...]`（片語整個、排除的詞不算） | 同左 |
| 索引 | pgroonga 索引（PDF 文字：`node_attributes_pdf_text_pgroonga_idx`） | 1 字、2 字詞＝循序掃描（pgroonga 引擎對 1–2 個字的拉丁字母／數字詞也用這組條件，再加上自己的比對）；3 字以上用 `pg_trgm` GIN（實驗：1 萬篇約 3 ms，無索引 2 字詞約 160 ms，10 萬篇會到秒級）。**2026-12-02 查到**：標題、內文的式子包在 `coalesce` 裡，對不上 `content_nodes_trgm_idx`，真 Postgres 的查詢計畫是循序掃描（[錯誤紀錄](../archive/mistakes/2026-12-02-af7c4192.md)）；PDF 文字的式子沒有包，用得到它的索引 |
| 標題前綴的召回 | `&@~` 比對整個 token：`Note 6` 找得到 `Note 6 draft`，找不到黏在一起的 `Note 60`（不是排序問題，是召回） | `ILIKE` 子字串：兩者都找到。排序四級（相同 → 開頭 → 整句包含 → 其餘）兩邊一樣，`textSearchEngines.integration.test.ts` 的黏字案例只在可攜版斷言 |
| 大小寫、全形半形 | pgroonga 正規化 | `ILIKE` 只處理大小寫；全形半形**不做**；Unicode 的 NFC／NFD 兩種拼法**都比對**（與前端離線搜尋一致）。pgroonga 引擎對 1–2 個字的拉丁字母／數字詞是兩者聯集，所以全形仍找得到 |

**一個字的契約（2026-11-18）**：`TextSearchEngine.build` 對任何查詢文字都有定義（一個字以上回答；任何標點都不會出錯，詞裡的字元不會被刪改），詞在標題或內文是子字串（漢字，以及 1–2 個字的拉丁字母／數字，兩個引擎一致）。3 個字元以上的拉丁字母／數字詞兩邊仍不同（pgroonga 整字，可攜任意子字串）。pgroonga 的正規化把注音輕聲 `˙`（U+02D9）和它**前面**的字母合成一個帶點的字母（索引裡 `abc˙` 是 `abċ`），所以拉丁字母結尾的詞，pgroonga 引擎同時問「詞」和「詞＋˙」兩種（走同一個索引），`abc˙ 筆` 找得到 `abc`（代價：`abċ` 這種本來就帶點的字母也算符合；排除詞也一樣，`-juz` 會連只寫 `już` 的筆記一起排除）。`˙` 把兩段字母黏在一起時（`abc˙de`）在 pgroonga 仍是一個長詞，和 `abcde` 一樣只找得到整個詞；1–2 個字的照子字串找。要讓 3 字以上的詞任意位置都找得到需要 trigram 索引，是擁有者的決定。路由、AI 工具、語意搜尋都沒有長度規則（守門 `oneGraphemeSearch.guard.test.ts`）；請求中止時 `db.qUntilAborted` 取消查詢：取消指令走連線池外的一條專用連線，被放棄的請求用過的連線直接關掉（晚到的取消打不到下一個查詢），排隊中就被放棄的不執行。

**1–2 字詞的循序掃描（2026-12-22，本機 Postgres 16＋pgroonga 3.2.0、每篇約 600 字元、查不到任何結果的 `zz`）**：2 萬篇 p50 約 550 ms、p95 約 740 ms；有命中時（含排序）5 千篇約 150–210 ms、2 萬篇約 440–690 ms，同一批資料查整個詞 `quick` 約 130／360 ms。個人工作區的規模可接受；要到數萬篇再考慮 ngram 索引。這類詞的 `ILIKE` 一律包 `coalesce`：讓 pgroonga 索引回答 `ILIKE` 會漏掉詞中間的字。

契約測試（`test/textSearchEngines.integration.test.ts`）：同一份語料、兩個引擎都要通過「命中集合相同、標題兩層排序相同、排除與片語、摘要標亮」；不要求相關性順序。pgroonga 那一組只在有擴充的資料庫跑——**雲端沒有 pgroonga，這一組在本批沒有實跑**，正式伺服器／業主筆電的 CI 才會跑它。

## 5. 第 2 批（瀏覽器 App）要的接口

1. `import { app } from "./app.js"`，呼叫 `app.fetch(request)`；不必切原始碼。
2. 在 import `app.ts` 之前依序：`useContextProvider(createSerialContextProvider())`、`useMigrationSource(內嵌 SQL)`；環境變數 `ONDEN_DB_DRIVER=pglite`、`ONDEN_PGLITE_DIR=idb://…|opfs-ahp://…`（`config.ts` 讀 `process.env`，注入一個 `process` 物件即可）。
3. 開機檔（`worker.ts`）自己做 Node `server.ts` 該做的事中瀏覽器需要的：`migrate()`、`loadWorkspaceClock`、`auth.$context.runMigrations()`、選用背景工作；全部排進同一個佇列（§3）。
4. 打包 alias：`node:crypto`、`Buffer`、`node:path/url/events/util`、`node:fs`（媒體與密鑰檔，§1.2 第 2 批項目）、better-auth 的 ALS。`pg` 不必 alias：`db.ts` 只在 `ONDEN_DB_DRIVER` 不是 pglite 時才 `new pg.Pool`（import 仍在，bundle 可把 `pg` 設為 external／空殼）。
5. PGlite 的持久化（`idb://` 慢一個數量級、`opfs-ahp://` 不支援 Safari）與 WebKit／iOS 實測屬第 2、3 批；本批只提供 `ONDEN_PGLITE_DIR`／`ONDEN_PGLITE_SNAPSHOT` 兩個接口。

## 6. 後端測試在 PGlite 上跑

```bash
cd packages/backend
ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://onden:onden@localhost:5432/onden_test npx vitest run
```

- `DATABASE_URL` 只是讓既有的「`_test` 資料庫才跑整合測試」守門通過，PGlite 路徑不連它。
- `globalSetup` 只遷移一次、存成 tar（約 3.5 秒、42 MiB）；每個測試檔的 worker 從它開自己的記憶體 PGlite。因此**檔與檔之間完全隔離**，比共用一個 `onden_test` 更嚴格。
- 正式伺服器與業主筆電的 CI 仍以真 Postgres＋pgroonga 為準；PGlite 是「沒有 Postgres 的環境也能跑整合測試」的第二條路，不是取代。

## 7. PGlite 上的測試結果與跳過清單（2026-11-01，雲端實跑）

完整 `npx vitest run`（552 個測試檔，`ONDEN_DB_DRIVER=pglite`）：**5165 個測試：5077 通過、0 失敗、88 跳過**，約 50 分鐘。
跳過的 88 個含本來就會跳過的（例如需要 pgroonga／外部服務的測試自己的 `skipIf`）與本批新增的明確標記（`test/helpers/pgliteSkips.ts`，只在 PGlite 為真，真 Postgres 全跑）：

| 標記 | 數量 | 意義 |
| --- | ---: | --- |
| `needsSecondConnection` | 41 處（含 `it.each` 展開更多案例） | 測試握著一個交易、另用第二條連線（鎖等待、「排隊的寫入者」、跨連線快照、別處持有 advisory lock）。涵蓋 `createNodeAuthority`、`tagMembershipAuthority`、`actorWriteAuthority`、`coreConsistency`、`syncSnapshot`、`readSnapshot`、`bootstrapSnapshot`、`eventTransaction`、`backupRestoreConcurrency`、`outbox`／`schedulerLeaderLock` 的跨實例鎖案例等。 |
| `needsPostgresServer` | 11 處 | 測的是 Postgres 伺服器本身：自己的 `pg` 連線（遷移 127 的暫存資料庫、`migration.integration`）、`statement_timeout`、連線池計數、連線驅逐、伺服器斷掉借出中的連線（`pg_terminate_backend`：交易、領導鎖的連線斷了，行程不能跟著結束），以及灌兩萬筆的 `scale`（PGlite 跑超過一小時）。 |
| `needsPgroonga` | 3 處 | `searchUnicode` 中釘住 pgroonga 分詞器／運算子的案例（可攜版的差異見 §4）。 |

沒有默默放寬：其餘所有測試（含 `searchSnippets`、`searchNodesReadPolicy`、權限矩陣、復原、同步、匯入、備份還原）都在 PGlite 上通過。
雲端**沒有 pgroonga 也沒有 Postgres 伺服器**：pgroonga 引擎、真 Postgres 上的 `withLeaderLock` 互斥、`needs*` 跳過的案例，本批都**沒有實跑**，須由正式伺服器／業主筆電的 CI 以真 Postgres 確認。

過程中順手修的真問題（兩邊都適用）：備份上傳丟棄時先刪 meta 再刪 zip（原本可能短暫回「not_zip」而非 404）；`aiRuntimeApi` 預覽測試沒處理「附上時執行已結束」；`dbPglite` 契約測試不依賴執行順序。

## 8. 第 2 批的結果（瀏覽器版）

- 完整設計、數字與沒做到的項目：[browser-app.md](browser-app.md)。這一批對後端本身只加了**四個注入點**（第 4 批又加兩個：`useMediaFiles`、`useImageCodec`）（正式伺服器行為不變）：`db.ts` 的 `useDatabaseSnapshot`（首次開啟從打包好的快照開始）、`backgroundJobs.ts` 的 `useJobRunner`（週期工作經宿主的佇列）、`config.ts` 的 `setEnvironment`（宿主在 import 前設環境）、`dbPglite.ts` 的 `loadDataDir` 可回 `undefined`。其餘都在 `src/browser/`（worker 入口）與 `browser-shims/`（只在打包時用的 Node 替身）。
- §3 的結論成立：串行堆疊 provider 在「所有請求與背景工作經同一佇列」下夠用；佇列放在 worker 入口（`src/browser/queue.ts`），不放進後端。
- §5 的接口清單全部用上：`app.fetch`、`useContextProvider`、`useMigrationSource`、`ONDEN_DB_DRIVER`、快照；`ONDEN_PGLITE_DIR` 在瀏覽器版固定 `memory://`；瀏覽器版另外交給 PGlite 一個會記下改了哪些位元組的記憶體檔案系統（`useDatabaseFilesystem`），存檔只寫改過的部分（理由見 browser-app.md §4）。
- 第 1 批留下兩個過期的文件路徑註解（`dbMigrations.ts` 提到不存在的 `services/search/portableSearch.ts`、`app.ts` 提到已不存在的 `routes/rss.ts`）與一個過期的守門例外，這批順手修正（markdown 的 `dup-b2-constants.guard.test.ts` 因此從失敗變通過）。

## 9. 怎麼寫新查詢：`db`（有型別的 SQL）

新的資料庫查詢一律用 `db`（`packages/backend/src/dbKysely.ts`，Kysely），不再手寫 `q()`／`client.query` 的 SQL 字串。

```ts
import { db } from "../dbKysely.js";
const row = await db.selectFrom("workspaces").select(["time_zone", "day_start_hour"]).where("id", "=", workspaceId).executeTakeFirst();
```

- **走哪個連線**：`db` 的 driver 最後呼叫 `q()`。所以在 `withTransaction`／`mutate()`／savepoint 裡就用那個交易的連線（一起提交、一起回滾），在外面用 pool；真 Postgres 與 PGlite 都一樣。以後 `q()` 加的檢查（例如核心表寫入必須在交易內）Kysely 也自動經過同一處。不要用 `db.transaction()`（會丟錯）；交易一律由 `withTransaction`／`mutate()` 開。
- **型別從哪來**：`src/dbSchema.generated.ts`，由 `kysely-codegen` 從「跑完全部 migrations 的 PGlite」產生，勿手改。`bigint`／`numeric` 欄位在這個專案回傳字串（和 `pg` 一樣），`timestamptz` 是 `Date`。
- **改了 migration 之後**：在 `packages/backend` 跑 `npm run db:types` 並一起提交。忘了的話 `src/test/guards/dbTypes.guard.test.ts` 會失敗並提醒（它在獨立的記憶體 PGlite 上重跑 migrations 再比對，約 6 秒）。
- **舊的手寫 SQL**：`be-raw-sql` 規則逐檔計數，只准減不准增，新檔案是 0（`scripts/allowlist-baseline.json`）；改掉一個檔的查詢後用 `npm run allowlist:baseline` 降基準。複雜的 SQL（遞迴 CTE、`readableScopeSql` 這類權限範圍片段）可以在 Kysely 查詢裡用 `sql` 模板，或暫時留在舊檔；權限判斷的 SQL 這一批沒有動。
- **權限範圍與其他 `$n` 片段**：`readableScopeSql`、`readableSpaceScopeSql`、`seenSql`、`notMutedSql` 寫出的是帶 `$1…` 的文字，並把值推進一個 `params` 陣列。放進 `db` 查詢用 `numberedSql(文字, params)`（`dbKysely.ts`）：`params` 從空陣列開始（工作區等其他值由 Kysely 自己綁），文字裡每個 `$n` 在原處各綁一次值（同一個值用三次就送三次；PostgreSQL 用實際的值規劃，計畫相同）。例：`.where(numberedSql(readableSpaceScopeSql(actor, "r", params), params))`。
- **把手寫 SQL 改成 `db` 時**（be-raw-sql 的每一批）：只改寫法不改邏輯；陣列參數留 `sql\`id = ANY(${ids}::uuid[])\``（不要換成 `where("id", "in", ids)`，那會變成一串參數與不同的計畫）；`LIMIT` 會被 Kysely 綁成參數（`LIMIT $2`），結果相同；`INSERT … RETURNING` 取代 `rowCount` 時用回傳列數；`UPDATE`／`DELETE` 的影響列數是 `numUpdatedRows`／`numDeletedRows`（bigint）；`pg` 給的 `timestamptz` 是 `Date`，原本的泛型寫 `string` 的地方用一個小函式收口（例：`rss/items.ts` 的 `toStagingRow`），不要到處斷言。改完要有測試證明：寫入 `jsonb`／陣列／`timestamptz`／`bytea` 欄位的值與 `pg_typeof` 沒變，寫入在 `withTransaction`／`mutatePersonal` 裡隨交易回滾（範例：`src/test/rssStorage.integration.test.ts`）。
- **靜態檢查看得到 `db`（2026-11-18 業主決定）**：`spineGate`（寫入要走 spine）與讀取分類（`require-read-gate.js`、`readGuard.test.ts`）原本靠 SQL 文字（`INSERT INTO`、`FROM content_nodes`）找語句，改成 `db` 後會看不到；現在由 `eslint-rules/kyselyCalls.js` 用語法樹依表名與呼叫（`selectFrom`／`*Join`／`from`／`insertInto`／`updateTable`／`deleteFrom`）找。`rss_staging`／`rss_subscriptions`／`content_nodes` 的每一句型別讀取必須在同一句帶讀取範圍（呼叫 `readableScopeSql`／`readableSpaceScopeSql`…，或 `numberedSql(…)` 且函式內建了範圍），不然要列在 `src/test/helpers/kyselySites.ts` 的 `REVIEWED_UNSCOPED_READS`（寫理由與確切句數，多一句就紅）；寫入要在 spine 呼叫裡，不然列進 `spineGate.test.ts` 的 `SERVICE_WRITE_HELPERS`（寫理由）。還沒人看過的檔案在同一個檔案的三份只減不增清單（`READERS_NOT_YET_CLASSIFIED`、`READ_SITES_NOT_YET_REVIEWED`、`WRITE_SITES_NOT_YET_REVIEWED`）裡：**每一批把自己檔案的項目從這三份清單搬到上面的審過清單／`GATED`／`INTERNAL`，並寫理由，不要整檔放行。** 自測：在 `save.ts` 加一句沒帶範圍的讀取，`readGuard.test.ts` 會紅。另有四張存筆記內容的表（`node_attributes`、`blobs`、`note_versions`、`node_edges`）：讀它們的檔案要整檔分類（SQL 文字與 `db` 都算），進 `require-read-gate.js` 的 `STORES`（讀的是呼叫者已限定範圍的 id，並點名呼叫者，`readGuard.test.ts` 檢查它們存在且 import 它）、`NOTE_DATA_COVERED`（同時讀 `content_nodes`、原本的分類也適用）或不讀 `content_nodes` 時的 `GATED`／`INTERNAL`／`DEFERRED`；這四張表尚未逐句檢查範圍，已分類檔案裡新增的一句讀取不會被擋。
- **已示範的地方**：`services/workspaceTime.ts` 的 `readSetting`、`services/aiRoles.ts` 的 MCP 最後使用時間。

