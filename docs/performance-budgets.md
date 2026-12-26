# 效能預算與基準測試

> 狀態：現行（最後確認 2026-12-03）
> 涵蓋：bench-budgets.json, scripts/bench/check.mjs, scripts/bench/calibrate.mjs, scripts/bench/tightenAfter.mjs, packages/backend/scripts/bench/run.ts, packages/frontend/scripts/check-worker-bundle.mjs, packages/frontend/scripts/check-app-css.mjs

20k 篇筆記的工作區是 Onden 的規模目標。2026-10-24 效能審查（分支 `review/2026-10-24-performance` 的 `docs/archive/research/review-2026-10-24/performance.md`）量過這個規模，
這份基準測試把那些量測變成可重複的指令，並用預算擋住退步。它是 `packages/frontend/scripts/check-worker-bundle.mjs`、`check-app-css.mjs`
（建置大小守門）在執行期的延伸。

## 在你自己的機器上跑

需要本機 Postgres 16（帳號 `onden`／`onden`，可建立資料庫），已經 `npm ci`：

```
npm run bench          # 第一次會先建 onden_bench 並種資料（約 3 分鐘），再量後端（Postgres 與 PGlite）、前端、建置大小
npm run bench:check    # 和 bench-budgets.json 比，超過預算就失敗，並印出表格
```

後端同一組量測跑兩種資料庫 driver：

- **Postgres**：上面的 `onden_bench`，指標名 `backend.<項目>`。
- **PGlite**：和測試的 `ONDEN_DB_DRIVER=pglite` 同一套（`db.ts` 的 `migrate()` 建一個記憶體裡的 PGlite），每次量之前用同一份種子資料
  （`packages/backend/scripts/bench/seed.ts` 的 `seedRows`）重種，指標名 `backend.pglite.<項目>`。PGlite 是單執行緒的 WASM，種資料比 Postgres 慢很多。
  全文搜尋在 PGlite 上量：那裡的搜尋本來就是可攜引擎（`services/textSearch.ts`），桌面版與瀏覽器版用的就是它。
  `npm run bench -- --only=backend --driver=pglite` 只跑這一半。

- 資料庫連線用 `BENCH_DATABASE_URL`（預設 `postgres://onden:onden@localhost:5432/onden_bench`）。
  資料庫名稱必須以 `_bench` 結尾，否則種資料與量測都拒絕執行，不會碰到正式或測試資料庫。
- 重新種資料：`npm run bench:seed`。固定的 PRNG 種子，每次產生同樣的 20,300 個節點（20,000 篇筆記＋300 個標籤）、
  40,000 筆 node_tags、60,000 筆屬性、60,000 條邊、150,000 筆事件、一份含 20,000 篇的發佈快照。
- 選項：`npm run bench -- --runs=15`（每項重複次數，預設 9）、`--reuse-build`（沿用現有的 `packages/frontend/dist`）、
  `--only=backend|frontend|bundle`、`--driver=postgres|pglite`（後端只跑一種）。`bench:check` 只比這次量了的部分
  （`bench-results.json` 的 `meta.parts`），沒量的印「not run」。
- 沒有 `pgroonga` 的 Postgres 載不了完整的 `schema.sql`；種資料時會自動去掉 `pgroonga`、`vector`
  （`packages/backend/scripts/bench/common.ts` 的 `stripSchemaSql`：pgroonga 走和測試、PGlite 同一個 `portableMigrationSql`，新遷移加的 pgroonga 索引也會去掉；
  清單在同檔的 `SCHEMA_SKIPS`，`packages/backend/src/test/benchSchemaStrip.test.ts` 拿真的 `schema.sql` 檢查），全文搜尋兩項因此標為「略過」，不當成 0。
  在有 `pgroonga` 的機器上跑會量到，再補上預算。
- 結果寫在 `bench-results.json`（不進版控）；中間檔在 `.bench/`。

## 量什麼

| 項目 | 呼叫的真實程式 |
| --- | --- |
| `backend.bootstrap_lean` | `buildBootstrap`，完整內文、lean2 編碼（受 5,000 篇上限；審查 #8 的慢路徑，只重複 3 次） |
| `backend.bootstrap_slim` | `buildBootstrap`，`?bodies=none`＋lean2（20k 篇客戶端實際走的路） |
| `backend.sync_delta_empty` / `_500_events` | `buildSyncDelta`，沒有新事件／最後 500 筆事件（500 篇不同的筆記） |
| `backend.search_common_word` / `_rare_word` | `searchNodes`（需要 pgroonga） |
| `backend.node_query_sort_attribute` | `runNodeQuery({ sort: "-status", limit: 50 })` |
| `backend.tag_catalog` | `readTagCatalog` |
| `backend.served_site_load` / `media_visibility_check` | `loadServedSite`、`servedSiteShowsMedia`（35 MB 級的發佈快照） |
| `backend.event_list_page` | `GET /api/events?limit=50` 的路由處理 |
| `backend.pglite.*` | 上面每一項（含兩項搜尋，用可攜引擎），同一份程式在 PGlite 上 |
| `backend.commit_5000_notes` | 一筆交易用 `createNote` 建 5,000 則之後的 COMMIT（延後的檢查都在它裡面跑）；最多量 3 次、不暖機；最後才跑，跑完刪掉那些筆記並清掉 `bench_seed`，下一次重新種資料（事件只能附加、刪不掉） |
| `frontend.*` | 在 Node 裡用真的 sql.js：`decodeBootstrapWire`、`persistBootstrapInto`（空資料庫冷啟）、`applySyncDelta`（500 筆 upsert 對 20k）、`patchNode` 之後的 `tagMemberCounts` |
| `bundle.*` | 正式建置後的 gzip 大小：入口 chunk（`AppRoot`）、登入路徑（island 入口＋ React renderer＋它們的靜態 import 閉包，不含 `import()`） |

每項先暖機 2 次（丟棄），再量 N 次，報告中位數與 p95；預算只比中位數。桌機 CPU 實測值不是手機數字。

## 預算與雜訊

`bench-budgets.json` 的 `median` 是上限；每週檢查只比中位數。

- **後端（`backend.*`、`backend.pglite.*`）的預算是公開 CI 的 ubuntu-24.04 runner 的**：`mainMedian` 是那台 runner 上
  兩次完整 `extended=bench` 執行中較大的中位數，上限＝`mainMedian`×1.3 與 `mainMedian`＋10 ms 較大者往上取整（100 以下取整數，以上取三位有效數字）。
  Postgres 的放 `budgets`，PGlite 的放 `pgliteBudgets`（兩組分開，因為它們是兩種引擎，各自校準）。
  在其他機器（筆電、雲端容器）量到的數字只當參考，不寫進預算。
  例外：`backend.commit_5000_notes` 的預算是伺服器的語句逾時 15,000 ms（產品的界線，不是 main 的倍數；它取代了整合測試裡會被 CI 負載拉長的同一條斷言，#1996），校準只更新它的 `mainMedian`。
- 前端（`frontend.*`）的預算也由同一台 CI runner 的數字校準（下一節，擁有者 2026-12-04 確認）；`notTightened` 裡還列著的三項
  與 `frontend.decode_bootstrap_wire` 在第一次校準前仍是寫下它們的那台機器的數字。
- 建置大小（`bundle.*`）是確定的，在哪台機器量都一樣：實測×1.1。
- `uncalibrated` 列出還沒有 CI runner 數字的後端預算：裡面有項目時 `bench:check` 失敗（結果欄印 `UNCALIBRATED`）。
  量到了卻沒有預算、也不在 `pending` 的指標同樣失敗（`NO BUDGET`）。
- `pending`：量不到、還沒有預算的指標與原因（例如 Postgres 上要 pgroonga 的搜尋）。`notTightened`：已知太鬆、追蹤在別處的預算（只印出）。

共用機器的雜訊可到 ±15%：失敗時先重跑，真正的退步每次都會重現。

### 長期模式（`longrun.*`）

`npm run bench -- --only=longrun`：同一個工作區、三台節點、3,000 次寫入（少數筆記拿到大部分），量累積下來的東西：同步標記、其他版本頭、墓碑與它們每千次寫入的斜率、
`saw`／`seen` 的來源數、版本歷史、錨點、修改包與快照大小、新裝置加入與 PGlite 開啟時間（程式在 `packages/backend/src/test/longRun.longrun.test.ts`）。
不跑在一般的 `npm run bench` 裡；CI 每週一個自己的工作（「Scheduled weekly — long mode」），約 5 分鐘加安裝，報告在 artifact `longrun-report` 與工作摘要。
預算在 `longrunBudgets`。同一顆種子每次仍有約三分之一的上下（節點 id 每次不同，合併結果跟著不同），所以上限是三次實測最大值乘 1.5（斜率與 `seen_entries` 乘 2，時間乘 3）：
抓得到的是成倍的累積，抓不到每次刪除多留一列這種小漏。報告另寫三台收斂後是否一致；不一致是發現（開 issue），不讓這一輪失敗。

### 從 CI 校準時間預算

1. Actions → CI → Run workflow，分支選 main（或要校準的分支），`extended` 選 `bench`：只跑「Scheduled weekly — bench」這一個工作，
   內容是 `npm run bench`（全部項目）再 `npm run bench:check`。跑兩次（不要同時）。
2. 兩次各下載 artifact `bench-results`（裡面是 `bench-results.json`），存成兩個檔。
3. `node scripts/bench/calibrate.mjs <第一次的 bench-results.json> <第二次的 bench-results.json>`（先加 `--dry-run` 看會怎麼改）：
   對每個 `backend.*`、`backend.pglite.*`、`frontend.*` 取兩次中較大的 `median` 當 `mainMedian`，上限取「×1.3」與「＋10 ms」較大者再往上取整寫回，
   並從 `uncalibrated` 與 `notTightened` 刪掉。
   ＋10 ms 是給幾毫秒的小指標留的雜訊空間（`MIN_HEADROOM_MS`）：1.4 ms×1.3 只有 2 ms，換一台 runner 或碰到一次 GC 就超過。
   只收 `meta.imageOS` 是 `ubuntu24`、兩種 driver 都量了的檔；`frontend.*` 要兩個檔都量了前端才寫；`bundle.*` 不動。
4. 校準把某項上限或 `mainMedian` 調高時它會列出「RISES」（ratchet 兩個數字都比）：`npm run ratchet:check` 只准預算變小，調高要擁有者在 PR 寫原因並同意（`ratchet-override:`）。
5. 提交 `bench-budgets.json`，PR 說明寫出兩次執行的連結與舊值→新值。

## 改善合併後怎麼收緊

1. 進行中的效能 PR 把預計變快的項目寫進 `bench-budgets.json` 的 `tightenAfter`：
   `{ "<分支名>": { "due": "YYYY-MM-DD", "metrics": { "<指標>": "<為什麼會變快>" } } }`。`due` 是預計合併後兩週左右，給校準留時間。
2. 過了 `due`（UTC 日期），`npm run bench:check` 與每次 CI 都跑的守門（`packages/markdown/src/test/guards/benchBudgets.guard.test.ts`）
   就失敗，列出要收緊的項目；沒有 `due`、日期寫錯或沒有指標的條目立刻失敗。判斷只看日期（`scripts/bench/tightenAfter.mjs`），
   不看 git：合併當下不擋人（校準要在公開 CI 跑兩次，要好幾個小時），而公開庫的 main 是單一 parent 的同步 commit，
   用 git 判斷「已合併」在那裡永遠不成立。還沒合併就到期，把 `due` 往後延並在 PR 寫原因。
3. 照上一節在 CI 上量兩次、校準（建置大小隨手量，×1.1 手動寫），刪掉那個 `tightenAfter` 條目，同一個 PR 寫出舊值與新值。
