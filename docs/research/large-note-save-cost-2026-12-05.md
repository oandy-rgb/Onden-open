# 大筆記每次存檔付出多少：量測（2026-12-05，issue #2392）

> 狀態：歷史紀錄

量的是一則跟擁有者的書籤清單**同樣形狀**的測試筆記（不是擁有者的資料）：601,727 字、13,518 行、6,000 個網址連結、UTF-8 約 1,048 KB。
在中間打一個字，照編輯器的路徑存檔（`draftActions` → `noteWriter.patch` → 寫入佇列 → `patchedBody` 轉成 `markdown_patch`）。

重跑：

- 伺服器：`cd packages/backend && DATABASE_URL=postgres://…/onden_test npx vitest run src/test/largeNoteSaveCost.integration.test.ts`
  （`packages/backend/src/test/largeNoteSaveCost.integration.test.ts`；要看每條 SQL 的時間，伺服器要預載 `pg_stat_statements`，CI 的映像有）
- 裝置：`cd packages/frontend && npx vitest run --config vitest.perf.config.ts scripts/bench/largeNoteSave.perf.ts`
  （`packages/frontend/scripts/bench/largeNoteSave.perf.ts`；每週的 bench 工作也會跑）

環境與限制：雲端容器、Node 22、**真 Postgres 16**＋pgvector＋pg_trgm＋pg_stat_statements。**沒有 pgroonga**（這台機器連不到 Groonga 的套件來源），
所以搜尋索引量到的是 pg_trgm 的 GIN 索引，不是正式環境的 pgroonga；手機上的時間沒有量（下面裝置端的毫秒是桌機 CPU 上的 Node，手機慢幾倍是估計，不是量測）。
測試筆記是合成文字，壓縮率比真實網址清單高；「壓縮後」的大小在真資料上會大一些。

## 結論先講

| 項目 | 每次存檔付整份嗎 | 量到的大小 | 要不要修 |
| --- | --- | --- | --- |
| 1. 送到伺服器的請求 | **不是**：已經是差異 | 143 bytes | 不用改 |
| 1b. 伺服器回給存檔裝置的回應 | **是** | 1,062 KB | 要（改回應格式 → 先在 issue 寫方案） |
| 1c. 送出前存進本機佇列的紀錄（在線也會存） | **是**，而且整份兩次（本文＋基準） | 2,130 KB | 要（本機佇列格式 → 先寫方案） |
| 2. 伺服器處理時間 | 部分是：本文在程式與資料庫之間來回好幾次 | 約 90–115 ms／次，其中資料庫 28–43 ms | 跟著 2b、1b 一起減 |
| 2b. 備份的 outbox 列 | **是**，兩列各帶整份本文 | 每列約 100 KB（壓縮後），寫入約 10 ms | 要（outbox 內容格式 → 先寫方案） |
| 3. 歷史 | **是**：每個版本存一份完整本文（同內容用雜湊去重） | 原文 1,048 KB，壓縮後約 102 KB／版 | 要評估（歷史格式 → 先寫方案） |
| 4. 別的裝置同步 | **是**：同步回應帶整份本文 | 1,063 KB／次 | 要（`SYNC_DATA_SHAPE_VERSION` → 先寫方案） |
| 5. 搜尋索引 | 是，但這是資料庫索引本身的做法 | 包在 `content_nodes` 的 UPDATE 裡（約 10 ms，含 trgm 索引） | 先不改（說明見下） |

最大的兩筆是**同步回應**和**存檔回應**：每次存檔，存檔的裝置要收回約 1 MB，每台別的裝置也要各下載約 1 MB。

## 1. 每次存檔送出什麼

- 編輯器停手 1.5 秒存一次（`packages/frontend/src/lib/persistScheduler.ts:39`，`SAVE_DEBOUNCE_MS.overview`，每打一個字重新計時；2026-12-22 起連續打字不停時最晚 5 秒存一次，`SAVE_MAX_WAIT_MS`）。
  一次停手送一次。
- 寫入者組的請求是**整份本文＋整份基準**（`packages/frontend/src/lib/data/noteWriter.ts:236`，基準來自 `packages/frontend/src/lib/data/draftActions.ts:316-320`）：2,130 KB。
- 真正送出去前，寫入佇列把它換成差異（`packages/frontend/src/lib/data/writeQueue.ts:54`、`:122` → `packages/frontend/src/lib/data/patchedBody.ts:55`）：
  **143 bytes**。基準不用送：差異裡帶基準的雜湊，伺服器用自己存的本文或這則筆記的歷史版本找回基準（`packages/backend/src/services/patchedValue.ts`）。
  所以「三方合併需要基準」已經不用整份送了。
- 但送出之前，佇列會先把**整份請求**（本文＋基準，2,130 KB）記到本機（`packages/frontend/src/lib/data/writeQueue.ts:258` →
  `packages/frontend/src/lib/localDbWorker.ts:1330`）：一列 sql.js、一筆 IndexedDB 日誌（嚴格耐久），在線也一樣，送成功後才刪。
  記錄時還會把整份請求再解析一次找目標（`packages/frontend/src/lib/localDbWorker.ts:1343`）。
- 伺服器的回應帶整份筆記（`packages/backend/src/services/nodeUpdate.ts:584`）：**1,062 KB**。前端用它判斷「有沒有被合併進別人的修改」
  （`draftActions.ts` 比對 `saved.markdown !== pending.draft`）。

裝置端時間（桌機 Node，9 次中位數；手機沒量）：

| 步驟 | 時間 |
| --- | --- |
| 組請求（`JSON.stringify` 2 MB） | 2.4 ms |
| 複製給 worker（`structuredClone`） | 0.9 ms |
| 佇列找目標（解析整份請求） | 2.3 ms |
| 佇列列寫入＋刪除（sql.js） | 9.4 ms |
| 本機副本更新（`upsertNodeInto`） | 4.5 ms（Node 的 sql.js 沒有 FTS5，全文索引那段沒量到） |
| 轉成差異（`patchedBody`：兩次 SHA-256 加比對） | 11.2 ms |
| IndexedDB 日誌寫 2 MB、整個本機資料庫匯出 | 只量大小，沒量時間（Node 沒有 IndexedDB） |

合計約 30 ms 的 CPU，加上一筆 2 MB 的 IndexedDB 寫入；手機上估計是幾倍。

## 2. 伺服器每次存檔做什麼

真 Postgres，5 次存檔：中位數 **91–113 ms**（幾輪之間的範圍），提交後的派生（`syncAuthorizedNodeAttributes`）另外約 9 ms，不在請求時間內。
`pg_stat_statements`：每次存檔約 66 條 SQL、資料庫執行 28–43 ms，前幾名：

| SQL | 每次存檔 | 為什麼大 |
| --- | --- | --- |
| `UPDATE content_nodes SET markdown … RETURNING *` | 10–12 ms | 新的一列（約 1 MB，TOAST 壓縮）＋全文索引更新；回傳整列 |
| `INSERT INTO outbox …`（git_commit、github_backup 兩列） | 約 10 ms | 兩列各帶整份本文（`packages/backend/src/services/outbox.ts:331`，由 `packages/backend/src/services/bodySideEffects.ts:98` 每次存檔排入） |
| `pg_advisory_xact_lock` ×4 | 約 6 ms | 等鎖 |
| `INSERT INTO blobs …` | 0.1–6 ms | 這個版本的整份本文（`packages/backend/src/services/blobs.ts:32`） |
| 其他（連結表、事件、版本、錨點…） | 每條 < 1.2 ms | 已經是增量 |

逐項：

- **三方合併**：基準等於伺服器目前的本文時（一般情況）不跑 diff3（`packages/backend/src/services/nodeUpdate.ts:446-454`）；有別台的修改才跑。
  量到一次要合併的存檔（另一台改了開頭、這台在結尾加一行）約 **251 ms**，比一般存檔多約 150 ms，是整份逐行比對；
  只在兩台同時改時發生，而且合併本來就要看整份，**不改**。差異套用與驗證：`resolvePatched`（`packages/backend/src/services/nodeUpdate.ts:126`）
  含兩次整份 SHA-256，約 8 ms。必要（驗證差異套在哪一份上），不改。
- **段落錨點／區塊**：`moveAnchorsForBodyChange`、`syncBlockNodes` 各 < 1 ms：已經增量。
- **反向連結與連結表**：`syncWikilinkEdges`／`note_link_index` 約 2 ms＋0.4 ms：這則筆記是網址連結，不是 `[[ ]]`，所以幾乎沒事做。
- **標籤、任務、屬性**：`deriveFromBody` 約 2 ms；提交後的屬性派生約 9 ms。
- **搜尋索引**：見第 5 節。
- **embedding**：語意模組預設關閉，這次沒有排入；打開時會再多一列帶整份文字的 outbox（`packages/backend/src/modules/semantic/index.ts:77-81`）。
- 本文在程式與資料庫之間大約來回 7 次（讀進來 `FOR UPDATE`、顯示用本文讀兩次、UPDATE 送出與 `RETURNING *` 收回、blobs、outbox 兩列），
  這是請求時間扣掉 SQL 執行後剩下的大部分。

每次存檔各表增加（5 次平均，含尚未回收的舊列）：`outbox` 100–210 KB、`content_nodes` 50–105 KB、`blobs` 0–104 KB、其他 < 7 KB。

## 3. 歷史

- 每次存檔一個版本（`note_versions` 一列，約 1–2 KB），本文用雜湊存在 `blobs`（`packages/backend/src/services/nodeUpdate.ts:502`）：
  **每個版本一份完整本文**，不是差異。同一份內容只存一次（雜湊去重），但打字後每個版本都不同。
- 量到：8 個版本、8 份不同本文；每份原文 1,048 KB，資料庫壓縮後 **102 KB**（合成文字壓縮率高，真實網址清單會更大）。
- 沒有合併或稀疏化：版本參照的 blob 不會被回收（`packages/backend/src/services/maintenance/prune.ts` 只回收沒人參照的）。
- 打字一小時估算：一次停手 1.5 秒存一次，每分鐘 4–10 次停手 → **240–600 個版本**，**壓縮後約 24–61 MB**（原文 250–630 MB）。

## 4. 同步

- 別台裝置拿到的是**整份**：同步回應裡這則筆記帶完整本文（`packages/backend/src/services/sync/delta.ts:48`），量到 **1,063 KB**，產生約 30 ms。
- 打字一小時，另一台在線的裝置要下載約 **250–640 MB**（每次存檔一次）。
- 收到後本機副本整列更新＋全文索引重建（`packages/frontend/src/lib/localMirror.ts:71`），整個本機資料庫隔一陣子整份匯出一次（合併排程，不是每次）。

## 5. 搜尋

- 伺服器：本文欄位上的全文索引（正式環境 pgroonga，這裡是 pg_trgm GIN）在每次 UPDATE 時對新的一列整份重算，算在上面的 UPDATE 約 10 ms 裡。
  這是 Postgres 索引一列的方式（一列一筆），要改只能把大筆記切成多列存，是資料格式的大改；量到的成本不大，**先不改**。
  pgroonga 的實際成本沒量到，要在有 pgroonga 的機器（CI 的映像）上補一次。
- 裝置：本機 FTS5 每次存檔整份重建（`packages/frontend/src/lib/localMirror.ts:71`）；Node 的 sql.js 沒有 FTS5，時間沒量到。

## 下一步（要改格式的，先在 issue 寫方案、不直接改）

1. 同步回應帶差異（裝置已有的版本雜湊＋差異；找不到基準就退回整份），動 `SYNC_DATA_SHAPE_VERSION`。
2. 存檔回應不帶整份本文：沒有合併時回雜湊，合併了才帶本文（或差異），動 `CLIENT_PROTOCOL`。
3. 備份 outbox 不帶本文：同一則筆記只保留一列，送出時再讀當時的本文。
4. 本機佇列在線時不先記整份請求，或記成差異。
5. 歷史：評估把連續存檔合併成一個版本，或用差異存版本；會影響歷史還原，最後做。
