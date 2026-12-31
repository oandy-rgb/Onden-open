# 驗證與完成條件

> 狀態：現行（最後確認 2026-11-14）
> 涵蓋：scripts/uiChangeLib.mjs, scripts/ci/screensGate.sh, packages/frontend/e2e/screens/tool/*.mjs, scripts/ci/guardTiers.json, scripts/ci/mustFixLib.mjs, scripts/ci/guardTiers.mjs, packages/frontend/e2e/webkitScanSpecs.ts, packages/frontend/e2e/playwright.webkit-scan.config.ts, scripts/guard-lane.sh, scripts/fast-lane.sh, scripts/repeat-changed-tests.sh, scripts/repeat-changed-selftest.sh, scripts/lib/runWithTimeLimit.mjs, scripts/ci/sameTreeReceipt.sh, scripts/ci/greenRunLib.sh, scripts/ci/knownRedLib.mjs, scripts/ci/pgShardLib.mjs, scripts/ci/pgShardPlan.mjs, scripts/ci/pgShardDurations.mjs, packages/backend/src/test/helpers/workerDatabase.ts, scripts/lib/skipGateReporter.mjs, scripts/desktopCheck.mjs, scripts/parity-known-differences-baseline.json, packages/backend/src/test/helpers/pgliteSkipList.ts, packages/backend/src/test/helpers/pgliteSkips.ts, packages/backend/scripts/realPostgresTests.mjs, packages/frontend/e2e/parity/run.mjs, packages/frontend/e2e/fullstack/cloud-stack.mjs, packages/frontend/e2e/browser-app/run-all.mjs, packages/frontend/scripts/client-writes/capture.mjs, packages/frontend/src/lib/keys.ts, packages/markdown/src/graphemes.ts, packages/markdown/src/test/helpers/unicodeText.ts, scripts/mutationGate.mjs, scripts/mutationGateLib.mjs, scripts/mutation-hot-files.json

何時讀：決定驗證範圍、寫測試、回報完成時。精簡版在 [AGENTS.md](../../AGENTS.md)。部署相關的兩條在 [deploy.md](deploy.md)。
原文自 2026-10-22 之前的 AGENTS.md 逐字搬入，只調整相對連結與標題層級。

- 檢查本次設計是否出現警訊：一個小改動牽動很多入口、轉呼叫層持續增加、選項旗標越來越多、
  兩個模組必須交叉閱讀，或介面註解必須解釋大量內部步驟。指出原因並在本批範圍內處理。
- 測試用來驗證行為，不代替介面設計；不為迎合某個 mock 而把正式 API 拆碎。
  紅燈轉綠燈後，仍檢查呼叫者是否更容易理解與正確使用。
- 針對改動的不變條件測試，不以檔案數或測試數作為完成指標。
  權限重構涵蓋允許與拒絕、workspace／scope 邊界及撤權；交易重構涵蓋事件回滾、重試去重；
  保存與復原涵蓋輸入保留、後續編輯、衝突，以及涉及的離線重連情境。
- 政策有逐筆與集合查詢兩種實作時，驗證兩者可見結果一致；行為不變的重構可用新舊實作對照測試。
- 讀取端換資料來源時（例如歷史清單從事件改讀版本表），對照測試的樣本要列舉**每一種會寫那個值的節點種類**（筆記、白板、標籤、系統筆記……），不是只取「目前有清單的那幾種」；沒被比到的持有者，換來源時舊資料就會悄悄消失（[舊紀錄](../archive/mistakes/) 2026-11-23「標籤頁白板的舊手寫版本」）。
- 從對應套件目錄執行相關 `npm test -- <測試路徑>`、`npx tsc --noEmit`、`npm run lint`；
  影響前端建置或載入時執行 `npm run build`。純文件改動檢查內容與連結即可。
- 資料庫整合測試使用隔離測試資料庫。確認哪些測試實際執行，不能把跳過的整合測試當成通過。
- 影響介面的變更使用瀏覽器檢查桌面與手機尺寸，關注文字密度、留白、控制項重疊、溢出、焦點及保存回饋。
  手機 viewport 測試須如實標示，不能宣稱已完成真機驗證。
- 以效能為理由修改設計時，先建立有代表性的量測，再向下一層定位成本；修改後以相同條件比較。
  例如筆記開啟延遲應區分載入、查詢與渲染，不能只因刪掉一層呼叫就宣稱變快。
  參考作者的 [Always Measure One Level Deeper](https://www.cl.cam.ac.uk/teaching/2425/P56/files/ousterhout2018always.pdf)
  （Communications of the ACM，2018；屬於補充論文）。
- 測試不得靠運氣穩定（2026-11-15）：不加重試、不單靠拉長等待、不跳過；找出原因並移除。
  - 共用資料庫與順序：檔案和檔內測試每輪隨機排序，測試不得假設工作區的模組開關、設定或殘留資料是某個狀態
    （自己先設成要的狀態）；一個檔案有多個頂層 `describe` 時，結束共用資源（`pool.end()`、伺服器、時鐘）只放檔案層級的
    `afterAll`（守門：`packages/backend/src/test/guards/testFileTeardown.guard.test.ts`）。
  - 時間：用「備援／退避／逾時」的真實時鐘斷言前，先把測試要看的值固定住（例如把 `next_attempt_at` 設到一小時後），
    或讓資料庫在同一個敘述裡算出兩端的差；背景的 fire-and-forget 作業（路由的 `void drainOutbox(...)`）可能在測試讀取前或後完成，
    要等「第 N 次失敗」而不是「再多一次」。
  - 掃整個 repo 的守門不靠預設 5 秒：`test/guards/` 資料夾與 `*.guard.test.*` 的每個測試檔一律用 `scripts/lib/guardTimeout.mjs` 的時限（120 秒；各套件 `vitest.config.ts` 的 `setupFiles` 掛 `guardTimeoutSetup.mjs`），新守門不必自己記得加數字；
    單一測試要更久仍可在 `it` 第三個參數寫自己的。掃檔時間跟檔案數與同時跑的守門數成正比（守門通道一次跑整個資料夾），時限是用來抓卡住，不是量速度。
    守門：`packages/markdown/src/test/guards/guardTimeout.guard.test.ts`（有守門的套件沒掛、或守門檔實際時限不是這個值就失敗；非守門檔不受影響）。
  - 「接近線性」的測試：能計步就計步；正規表示式與第三方剖析器無法計步時，量這個執行緒的 CPU 時間
    （`packages/markdown/src/linearTiming.testing.ts` 的 `timed`／`fastestMs`；不是牆上時鐘，也不是整個行程的 CPU 時間），
    取最快的一批，比值的上限留足餘裕。
  - 前端測試不得連到網路：`src/test/setup.ts` 讓任何沒被 stub 的 `fetch`／`WebSocket`／`EventSource`／`XMLHttpRequest`
    立刻讓當下的測試失敗並寫出網址（`helpers/noRealNetwork.ts`）。畫面一掛載就載資料、而測試不關心的檔案，
    第一個 import 放 `./helpers/offlineNetwork`（整個檔案網路都是斷的，請求立刻失敗）；要回應就自己 `vi.stubGlobal("fetch", …)`。
    渲染資訊面板（`NodeInspector`）的檔案，在測試前 `await loadNoteFunctionModules()`，避免測試結束時模組還在動態載入。
- 端對端不得只記錄不斷言（業主 2026-11-18：「都改成檢查」）：spec 量到的每個值都是 `expect`，不寫進 `out` 物件再 `console.log`。
  期望值來自成文規則（`docs/agents/decisions-*.md`、`docs/decisions/`、`docs/architecture/`、產品程式的註解、i18n 字典、spec 檔頭），
  在該行旁用一句短註解寫出處；規則是**最新**的決定，探針當年量到的舊值不算依據（功能改版後探針過時，改成現行流程再斷言）。
  成文規則存在而產品沒做：獨立成 `test("FINDING: …")` 並 `test.fail()`，標題後一句寫產品實際怎麼做（沒有任何決定或改版能解釋的差異才用）。
  找不到成文規則：照現況斷言並在該行寫 `// pinned: today's behaviour, no written rule`，PR 說明列出讓擁有者決定。
  量到的耗時、截圖路徑這類無法檢查的值不留在 spec 裡，PR 說明列出。
  等「不會發生的事」（沒有多一次寫入、畫面不再變）時用有上限的 `expect.poll(…, { timeout }).…catch(() => {})` 後再斷言結果，不用固定睡眠。
- 完成時說明：哪些入口已遷移、呼叫者少理解哪些概念、保留了哪些行為、測試結果和剩餘限制。
  當本批使用案例已符合契約且驗證通過，停止擴大重構。

## 測試種類一覽（2026-11-17）

業主 2026-11-17：「根據目前有的測試種類添加適合的對應測試」。先看問題屬於哪一格，再把測試放進那一種；一個問題**類別**優先用一個機制（守門或共用測試）抓整類，不要每個畫面各寫一條。
「抓不到」那一欄是這種測試的盲點：碰到那類問題，要換另一種測試或兩種一起用。

| 種類 | 檔案在哪 | 怎麼跑 | 擅長抓 | 抓不到 |
| --- | --- | --- | --- | --- |
| 單元／元件／整合 | `packages/{backend,frontend,markdown,site,contract}/src/test/*.test.ts(x)`（前端 happy-dom；後端整合測試連隔離資料庫） | 各套件 `npm test -- <路徑>`；後端雲端用 `npm run test:pglite` | 單一函式、元件、路由的行為與權限允許／拒絕；交易、事件、復原的不變條件 | 真瀏覽器的版面與觸控；兩台裝置同時動作；建置後才出現的錯 |
| 守門（guard） | `packages/*/src/test/guards/*.guard.test.ts`、`eslint-rules/`、`scripts/*baseline*.json`、`allowlist/owners.ts` | 前端與後端完整 vitest；`scripts/guard-lane.sh`；`npm run ratchet:check`、`dup:check`、`dup:names`、`dup:near:check` | 一整類的違規（誰能用平台全域物件、重複的工具函式、文件過時、根元素少了 `touch-action`）；基準只准減少 | 行為對不對；規則沒寫到的新種類 |
| 性質（property） | `packages/*/src/test/properties/*.property.test.ts`（fast-check，`helpers/propsConfig.ts`） | `npm run test:props`；每晚 `test:props:long`（`PROPS_SEED` 重現） | 隨機輸入組合下的不變條件（合併不掉字、排序穩定、保存時序、手寫合併與順序無關） | 真實渲染、網路、瀏覽器的事件順序 |
| 蛻變（metamorphic） | `searchPrefix.metamorphic*.test.ts`（前端與後端各一） | 同上，在各套件 `npm test` 內 | 沒有標準答案、但「輸入變一點、輸出關係固定」的功能（搜尋前綴變長，結果只會變少） | 絕對答案對不對 |
| 模糊（fuzz）／變異（mutation） | `vitest.fuzz.config.ts`；`stryker.config.mjs` | `npm run test:fuzz`、`test:fuzz:long`；`npm run test:mutation` | 解析器與編輯指令吃到怪輸入不崩；測試本身有沒有牙齒 | 版面、同步、權限 |
| 契約（contract） | `packages/contract`；`backend/src/test/apiContract.integration.test.ts`、`nodeContract.integration.test.ts`、`e2e/fullstack/hostContract.ts` | 後端 `npm test`；`npm run parity` | 前後端、三個宿主對同一支 API 的形狀與語意一致 | 畫面 |
| 同步模擬（syncSimulator） | `backend/src/test/syncSimulator.integration.test.ts`＋`helpers/syncSim/`；`syncSimulatorMembers`；前端 `syncFaultSimulation.integration.property.test.ts` | `cd packages/backend && npm run test:pglite -- src/test/syncSimulator.integration.test.ts`；`SYNC_SIM_SEED`、`SYNC_SIM_RUNS`（兩台打字的 property 是 `SYNC_SIM_TYPING_RUNS`）、`SYNC_SIM_REPLAY`；失敗訊息印出的 `SYNC_SIM_PATH` 只重放縮小後的那一個案例 | 多台裝置（含離線、回應遺失、延遲）對同一個空間寫入後，內容一致、不掉資料；「同時」＝兩個以同一個 base 出發的保存 | 真的用戶端程式（syncEngine、本機資料庫 worker）；畫面有沒有把別台的變動畫出來 |
| 資料庫故障（dbFaults） | `backend/src/test/dbFaults.integration.test.ts`＋`helpers/dbFaults/`（真 Postgres；PGlite 上具名跳過） | `cd packages/backend && npm run test:db-faults`（`DATABASE_URL` 指向 `_test`）；`FAULT_SEED`、`FAULT_RUNS`、`FAULT_STEPS`、`FAULT_DEVICES`；`FAULT_PG_CONTAINER=<容器>` 時重啟那個 Postgres 容器（沒設就改成拒絕連線一下）；失敗訊息印出重跑指令。每晚 `scheduled-db-faults` 跑 3 輪 × 40 步，真 Postgres 完整套件帶 1 輪 × 8 步 | 後端行程在 Postgres 斷掉交易中的連線、leader lock 與 LISTEN 的連線、整台重啟、行程在交易中被殺之後：行程還活著、確認過的寫入都在、沒做完的寫入沒留下半套、同一個冪等鍵不重做、背景工作恢復，加入的裝置交換到安靜後一致 | 斷線發生在哪個微秒（同一個種子重跑的是同一個故事，不是同一個時序）；瀏覽器、前端離線佇列 |
| 寫到一半出錯（每一條寫入路由＋瀏覽器儲存） | `backend/src/test/properties/writeFault.property.integration.test.ts`（真 Postgres 與 PGlite）；前端 `properties/multiTab.property.test.ts` 的 storage faults | 一般測試帶；`PROPS_SEED`、`WRITE_FAULT_ROUTE="POST /api/…"` 只重放一條路由；`PROPS_RUNS`（`test:props:long`）跑全部路由 | 請求的某一個寫入敘述遇到磁碟滿、逾時、連線被砍、回應遺失：要嘛全寫、要嘛全沒寫，重送只寫一次；瀏覽器磁碟滿、配額用完、交易中止時，說過已保存或已排隊的字不掉，存不下的有說 | 請求回應之後的背景工作（那是 dbFaults）；真瀏覽器的配額行為 |
| 三宿主對照（parity） | `packages/frontend/e2e/parity/` | `npm run parity`（`--hosts node,desktop,browser`） | 同一份劇本在伺服器、桌面版、瀏覽器版的回應一致 | 畫面；多台裝置 |
| 桌面版（desktop） | `packages/desktop/test`、`scripts/desktopCheck.mjs` | `npm run desktop:check` | 打包漏檔、桌面版啟動 | 版面 |
| 全端 e2e | `packages/frontend/e2e/fullstack/*.spec.ts`（Playwright，兩個瀏覽器環境＝兩台裝置） | `npm run e2e:cloud-stack -- --run …`（見下節） | 真的伺服器＋真的前端、多台裝置、SSE 即時更新、真手指／筆事件 | 慢；PGlite 版抓不到真 Postgres 才有的差異 |
| 瀏覽器版連續腳本 | `packages/frontend/e2e/browser-app/*.mjs`（`run-all.mjs`、`smoke.mjs`、`dayWalk.mjs`、`dayWalkTablet.mjs`、`offlineOpen.mjs`（斷網打開與換版；改 `browser-sw/`、`lib/keptProgram.ts`、`scripts/browserProgram.mjs` 時要跑）；`run-all.mjs` 會跑它們，`npm run e2e:day-walk-tablet` 單跑）；貼紙面板 `stickerPanel.mjs`（點一下放三個、桌面拖放、改名、刪除再放回、放下後永久刪除貼紙頁面逐字不變；改 `components/stickers`、`placeSticker` 或貼紙工具列按鈕時要跑，桌面與手機視窗） | 根目錄 `ONDEN_PEER_TRANSPORT=0 npm run build:browser` 後，在 `packages/frontend` 跑 `node e2e/browser-app/<腳本>` | 同一段使用流程不重置地走完（一路上每一步下一個控制項看得到、按得到）；觸控與平板尺寸 | 兩台裝置（瀏覽器版的後端在頁面 worker 裡，一個環境一個資料庫） |
| 畫面前後對照（screens gate） | `packages/frontend/e2e/screens/`（作者的操作腳本與 `tool/`）；判斷 `scripts/uiChangeLib.mjs`；CI `scripts/ci/screensGate.sh` | 動到畫面的 PR 自動跑（`ci.yml` 的 `Screens — before/after`，沒動到畫面幾秒就過）；本機 `npm run screens -- --dir dist-browser <腳本>`；自測 `npm run screens:selftest`（也在每天的排程） | 改後的建置上某步做不到、某步之後沒反應、console 錯誤／沒接住的例外、每張都和 main 一樣（腳本看錯畫面；「畫面不變：<原因>」放行）；全域樣式改比普查聯絡表 | 好不好看、合不合需求（合併閘門要「畫面已看：」逐點通過，由人判斷）；腳本沒走到的狀態；實機的觸控、手寫筆延遲、螢幕鍵盤 |
| 版面稽核（layout-audit） | `packages/frontend/e2e/layout-audit/`；平板組基準 `e2e/layout-audit-tablet.baseline.json` | `npm run layout:audit`；平板 `npm run layout:audit:tablet`（手動跑，沒有接進 CI 或 run-all）；規則自測 `npm run layout:audit:selftest` | 可按的東西被蓋住、重疊、文字被切、浮層出視窗、橫向捲軸、手機點擊目標 | 內容對錯、顏色、好不好看；WebKit 與真機 |
| 地圖頁 | `packages/frontend/e2e/browser-app/mapPage.mjs`（兩則筆記貼上地點→兩根圖釘→小卡→「打開」→拿掉地點後圖釘消失，再讓 WebGL 被收走後自己重畫；桌面、平板與手機視窗，`run-all.mjs` 會跑；改 `modules/map` 或 `components/notePlace` 時要跑） | 依瀏覽器版連續腳本的方式建置後，在 `packages/frontend` 跑 `node e2e/browser-app/mapPage.mjs` | 圖釘、底圖和背景程式 | 實機手勢 |
| 無障礙（a11y） | `packages/frontend/src/test/a11y/`（axe、對比度、圖示按鈕名稱） | 前端 `npm test` | 缺名稱、對比不足 | 實際螢幕閱讀器 |
| 效能 | `bench-budgets.json`、`scripts/bench/`、`vitest.perf.config.ts`、`packages/frontend/scripts/check-boot-bundle.mjs`；大白板的格時間 `packages/frontend/e2e/browser-app/bigBoardPerf.mjs`（只印數字，`run-all.mjs` 會跑它，所以建不出白板或操作不了會紅） | `npm run bench`、`npm run bench:check`；前端 `npm run build`（這次改動多了多少開機 JS：`npm run boot:delta`，自動挑 `origin/main` 或 `origin/base/*` 裡分出來的點並印出是哪個 commit；疊在別張 PR 的分支上要帶 `-- <那個分支>`） | 開機 JS 大小、查詢耗時退步 | 真機的體感 |
| 探針（probes） | `packages/frontend/e2e/probes/`、`fullstack/zz*.spec.ts` | `npm run e2e:probes` | 只印數值、找問題；不是驗收 | 保護（綠燈不代表受保護） |

**預期失敗怎麼寫**（已知缺陷、修正在別的分支）：不 skip、不讓 CI 紅，各種測試用自己既有的寫法——vitest 用 `itFailsBecause(/失敗訊息/)`（缺陷修好、或換了別的原因失敗都變紅；不寫裸的 `it.fails`）、Playwright 用 `test.fail`、
版面稽核用基準檔（修好的只提示請刪；新違規才失敗）、瀏覽器版連續腳本用 `report.expectFail`（印 XFAIL；轉綠時失敗，提醒刪掉）。每一條要在註解寫明實測日期與對應的修正，並證明它在缺陷存在時是因為缺陷而紅，不是寫錯。

**尚未存在**：外觀普查（分支 `test/style-census`）還沒合併，這裡沒有它的一列；合併後補上。

## 驗收分層：每個 PR（雲端）／合併前（筆電）／每晚（雲端）

業主筆電只有 7 GB，所有完整驗收排隊會超過一小時。能在雲端（沒有 docker、沒有真 Postgres）跑的都搬到雲端，筆電只留雲端做不到的。
雲端的後端是 PGlite（`ONDEN_DB_DRIVER=pglite`，單連線、無 pgroonga／pgvector，差異見 [portable-backend.md](../architecture/portable-backend.md)）。

| 層 | 在哪 | 跑什麼 |
| --- | --- | --- |
| 每個 PR | 雲端 | 相關測試、`npx tsc --noEmit`、`npm run lint`、守門（前端完整 vitest 內的 `*.guard.test.ts`、`npm run dup:check`、`npm run changes:check`）；後端 PGlite 完整套；瀏覽器版（`dist-browser`）冒煙 `e2e/browser-app/smoke.mjs`（`run-all.mjs` 跑完各引擎後接著跑 `addDeviceFile.mjs`（帶到另一台裝置：兩個全新瀏覽器副本、2,000 則筆記的檔案、帶入中途被關掉，Chromium 與 390×844 手機視窗；會印檔案大小、時間與分頁記憶體）與 `handwritingTab.mjs`：筆記的「手寫」分頁——新增、畫、新增一頁、切回內容打字、重新整理、拿掉分頁再加回，筆畫都在；桌面淺色／深色與手機；功能腳本含 `localEditionNoGate.mjs`：本機版沒有登出、成員確認做不完也不鎖畫面，卡住之前的筆記還在；`handwritingBorn.mjs`：從 ＋ 與空狀態新建手寫筆記，開在「手寫」分頁、畫一筆、重新整理後筆跡還在，桌面 1280 與平板 1204 視窗；`sameTabReopen.mjs`：同一分頁再開同一網址、上一頁／下一頁回來都開得起來，兩個分頁同時開仍擋，用打開上一頁快取的完整 Chromium）；改 UI 時 `layout:audit`（`test/layout-audit` 合併後）；改到下表「桌面版與三宿主對照」所列路徑的 PR 加 `npm run desktop:check` 與 `npm run parity`（每個 PR 的 CI 只跑守門；這兩個在本機跑，或手動觸發 CI 的 `parity` 工作） |
| 合併前（一批 PR 一次） | 筆電 | 只跑後端需要真 Postgres 的部分、`npm run build`、B 類全端 e2e（下表）、WebKit 冒煙 |
| 每天、每週 | 公開庫的 GitHub CI（`.github/workflows/scheduled.yml` 啟動 `ci.yml`，`extended=daily`／`weekly`；擁有者 2026-11-22：只排每天與每週，不跟推送跑） | 每天：完整全端 e2e、模糊測試（`test:fuzz`，種子每次不同）、`test:astro`、`parity:test`、瀏覽器版 `run-all.mjs`（含全部功能腳本）、`e2e:slides`、`e2e:touch-hold`、`layout:audit` 與兩個工具的自我測試、圖表檢查、WebKit／iPhone／iPad 掃描（`e2e:webkit-scan`）；每週：三個套件的變異測試（後端分三份，`ONDEN_MUTATION_SHARD`）、`test:props:long`（一個套件一個工作，後端用 `vitest --shard` 分六份）、`style:census`、`bench` + `bench:check`、長期累積模擬（`bench -- --only=longrun`，自己一個工作，[performance-budgets.md](../performance-budgets.md)「長期模式」）（另有手動的 `extended=bench`：只跑 `bench` 與 `bench:check`，給校準時間預算用，見 [performance-budgets.md](../performance-budgets.md)）；每個工作有自己的 `timeout`（都在兩小時內），卡住時是帶紀錄的紅燈，不是沒有紀錄的取消。結果在公開庫標籤 `scheduled-checks` 的同一個 issue 留言（工作、測試名稱、種子、執行連結，不貼紀錄原文）；全端 e2e 只列 `packages/frontend/e2e/known-red-baseline.json` 以外的新紅，那份清單只准減少 |

**真 Postgres 分成 12 個分片，依每個測試檔的耗時分配**（2026-12-21，原本 4 個、用 `vitest --shard` 的路徑雜湊分）：`ci.yml` 的 `backend-postgres`（工作名「Backend — real Postgres (n/12)」）每片有自己的 Postgres，片內同時跑幾個檔（下一段）；分片仍照各檔耗時的總和平分。原本檔案一個接一個跑（共用一個測試資料庫），一片的時間就是它所有檔案的總和；雜湊分法不看耗時，最慢的一片 109 分鐘、最快的 56 分鐘（公開 run 50728896796）。現在每片自己執行 `node scripts/ci/pgShardPlan.mjs <n> 12`，從同一個 commit 算出這一片的檔案清單，再 `npx vitest run <清單>`：測試檔是 `vitest list` 在 `packages/backend` 選出的全部（所以新檔不用登記就會被跑到），依 `scripts/ci/pg-shard-durations.json`（`{ "檔案路徑": 秒數 }`，只放這兩樣）把最長的檔先放進目前最空的一片（`scripts/ci/pgShardLib.mjs`），分片 1 先扣掉它之後要跑的前端資料庫測試（實際約 3.5 分鐘）。每片固定開銷（checkout、`npm ci`、建 Postgres 映像、載入 schema）約 1.5 分鐘。腳本印的預估分鐘數是各檔耗時總和乘上 `WALL_FACTOR`（公開 run 量到的「整步時間 ÷ 各檔總和」）。一片的下限是它最長的單檔，預估看不到這件事：現在最長的是 `stampedInboxScale`（只有一個測試，約 27 分鐘）和 `noteMergeNodes`（約 24 分鐘）。分片的 Postgres 關掉 `fsync`、`synchronous_commit`、`full_page_writes`：伺服器跟著工作一起丟掉，也沒有測試讓它斷電或重啟。
性質與守門：① **不漏不重**——耗時檔沒登記的新檔用平均耗時照樣分進某一片，登記了但已刪掉的檔直接忽略，耗時過時只會讓某片變慢、不會漏檔；守門通道的 `node scripts/ci/pgShardPlan.mjs check`（和 `pgShardPlan.guard.test.ts`）檢查 12 片的聯集恰好等於 vitest 選出的檔案、每個檔只在一片、沒有哪片是空的（空片視為設定錯誤，不是綠），也檢查沒有檔案路徑是另一個的一部分（vitest 的檔案參數是「路徑包含」比對，每片執行前還會用 `vitest list` 核對選出的恰好是這一片的檔）。② **決定性**——清單只由檔案清單、耗時檔與分片數決定，各片在自己的機器上獨立算也互斥且完整。③ 分片數寫在工作名、測試步驟名、`pgShardPlan.mjs` 的第二個參數與 matrix 清單，另外 `scripts/ci/knownRedLib.mjs` 的 `POSTGRES_SHARDS` 與 `scripts/ci/greenRunLib.sh` 的 `GREEN_RUN_WANT`（必跑工作的總數，現在 25）也各算一次；守門通道的 `node scripts/ci/knownRed.mjs check`（`postgresShardProblems`、`unitShardProblems`、`ciResultsProblems`；單元測試的分片數是 `UNIT_SHARDS`，見下面「後端單元測試」）查它們一致，也查測試步驟剛好是「`npx vitest run $files`」、沒有 `--shard` 或別的篩選、沒有 `if:`。公開 CI 少出現一個分片（12 個只啟動 11 個）時必跑工作只有 24 個，收據與合併閘門都不當作全綠（`scripts/merge-gate-selftest.sh` 有這個情境）。④ 「skipped 的測試讓該片失敗」（`pgliteSkipList.ts`）、上傳結果與只在分片 1 做的前端資料庫步驟都照舊。
**更新耗時檔**（公開 run 量到的是和別的檔同時跑時的單檔時間，比單獨跑長；分片只比彼此的長短，所以照用）：耗時會隨機器與測試改動飄（同一個檔兩趟之間的差，中位數約 13–23%、90 百分位約 40%），所以耗時檔用幾趟綠的公開 run 的中位數。`gh run download <run id> --repo oandy-rgb/Onden-open --pattern 'test-results-backend-postgres-*' --dir <資料夾N>`（每趟一個資料夾），再 `node scripts/ci/pgShardDurations.mjs <資料夾1> <資料夾2> <資料夾3>`（多趟取中位數；`--print` 只印不寫），把更新後的 `scripts/ci/pg-shard-durations.json` 當一般 PR 提交。**什麼時候更新**：job 摘要（Actions 頁的「真 Postgres 分片 n/12」）出現警告時——最慢一片預估超過 45 分鐘、或超過 10% 的檔案沒有耗時資料、或有超過 10% 的耗時項目對應的檔已不存在——就更新；沒有警告也至少每個月一次，加了單檔幾分鐘以上的整合測試之後也順手更新。警告不擋合併；過時的資料只會讓 CI 變慢。改分片數時要一起改上面第③點列的幾處與 `scripts/merge-gate-selftest.sh` 的 `green()`，並用 `node scripts/ci/pgShardPlan.mjs check` 與耗時檔重新模擬最慢一片。舊的 4 分片名稱（`(4/4)`）閘門不再認得：在這個改動合併之前就跑完公開 CI 的合併列車，要重新推上去跑一次。

**真 Postgres 上一次跑幾個測試檔**（2026-12-24）：每個 vitest worker 有自己的資料庫（建好 schema 的 `onden_test` 複製成 `onden_w1_test`…）和自己的工作目錄（後端把媒體、備份、網站的 git 庫寫在 `<cwd>/content`），都在 `packages/backend/src/test/helpers/workerDatabase.ts`，測試檔不用知道。worker 數是 `ONDEN_TEST_WORKERS`，沒設就是核心數、最多 4；`ONDEN_TEST_WORKERS=1`、PGlite、沒有資料庫的輪次和以前一樣一次一個檔。4 個 worker 的連線池加起來可以接近 Postgres 預設的 100 條上限，所以 CI 起的伺服器帶 `-c max_connections=300`；本機遇到 `too many clients` 就同樣調高，或設較少的 worker。`ONDEN_TEST_DB_KEEP=1` 也保留各 worker 的資料庫，並補套新的 migration。寫測試要知道的只有兩件：`pg_locks`、`pg_stat_activity` 看得到整台伺服器所有資料庫，查詢要自己限定 `current_database()`；同一台伺服器上的固定名稱（自己建的資料庫、埠）要加隨機字尾或用 0 號埠。耗時超過 120 秒的檔先開始、其餘照種子隨機（`helpers/longestFirstSequencer.ts`）；`--sequence.seed=<n>` 仍能單獨重放一個檔，整輪裡哪些檔排在同一個資料庫上則看當時誰先空出來。幾個檔搶同一批核心，所以預設的測試與 hook 時限跟 worker 數成正比放寬（時限只用來抓卡住）。一個檔超過幾分鐘就拆成幾個（共用部分放 `helpers/`），例如 `anchorsReplicated*`、前端的 `searchPrefix*.metamorphic`。

**後端單元測試分成 4 個分片**（2026-12-23）：原本一個工作要 48 分鐘，其中無資料庫單元測試 39 分鐘。現在是兩個工作：「Backend — lint · typecheck · PGlite」（`backend`：lint、型別檢查、只在 PGlite 跑的測試）和「Backend — lint · typecheck · unit (n/4)」（`backend-unit`）。分法和真 Postgres 同一套（`pgShardPlan.mjs unit <n> 4`，耗時在 `scripts/ci/unit-shard-durations.json`；守門通道的 `check` 兩套都查）。五個工作名都以 `Backend — lint` 開頭是刻意的：閘門要求的必跑工作是 25 個，分片前的舊閘門（20 個）看到新的 run 會數到 25 個而拒絕，不會漏看某一片的紅。反過來，分片前就跑完的 run 只有 20 個，新閘門也不認。所以：**合併這個改動本身，要在測過的那個 commit 的 checkout 裡跑 `scripts/ci/mergeGate.sh`**（用新版閘門）；這個改動合併前就推上去跑完的合併列車，要併入新 main 再推一次。更新耗時檔：`gh run download <run id> --repo oandy-rgb/Onden-open --pattern 'test-results-backend-unit-*' --dir <資料夾>`，再 `node scripts/ci/pgShardDurations.mjs --unit <資料夾>…`。改分片數要一起改 `ci.yml`、`knownRedLib.mjs` 的 `UNIT_SHARDS`、`greenRunLib.sh` 的 `GREEN_RUN_WANT` 與 `merge-gate-selftest.sh`。

時間花在哪（2026-12-23 本機量，26 分鐘）：載入測試檔 13 分鐘、跑測試 11 分鐘。1131 個檔裡 721 個在這一輪整檔略過，仍然照樣載入整個程式；還沒處理。最慢的檔（含 `beforeAll`）：`stampedExhaustive.test.ts` 120 秒、`permanentDeleteRef/exhaustive.test.ts` 109 秒、`permanentDeleteRef/compaction.test.ts` 89 秒。

**每個測試都要有 CI 在跑**（擁有者 2026-11-22）：`packages/markdown/src/test/guards/ciReach.guard.test.ts`（在守門通道）用 `scripts/ciReachLib.mjs` 從會自己啟動的 workflow（push、pull_request、schedule）一路追 `npm run`、`cd`、`vitest`、`node`、`bash` 與它們啟動的腳本，找出沒有任何工作會跑的測試檔（vitest 由 `vitest list` 判斷歸屬）與檢查指令（`test`、`check`、`lint`、`e2e`… 開頭或 `:check` 結尾）。新加的測試或指令沒進 CI 就失敗：把它放進 `ci.yml` 的工作或 `scripts/guard-lane.sh`，或在 `scripts/ci-reach-baseline.json` 寫明刻意不跑的理由（只准減少）。`covered` 一欄是「同一個檢查在另一個測試裡跑」，守門會查那個測試真的有人跑、而且用到同一個模組。已知看不到的（note-91 審查 #1947）：工作的 `if:` 不看（`ci.yml` 裡的工作都算有在跑，刪掉 `scheduled.yml` 或寫 `if: false` 守門仍綠）；環境變數前綴不看（`test:pglite`、`test:fuzz:long` 和一般跑法算同一個）；Playwright 的 `--grep`、`--project` 與測試裡的 skip 不看，檔案歸屬從設定檔文字讀（守門環境沒裝 Playwright；`testMatch` 是算出來的設定不認領任何檔案，`run.sh --config <檔>` 算那份設定）。`vitest run <路徑>` 只算那個資料夾，用執行時才算出的清單（`$files`）的那一行什麼都不算。

**手動、不在任何 CI 工作裡**：`packages/frontend/e2e/browser-app/run-all.mjs`（先 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`：「加入我的裝置」預設開著時第一次打開是空白、沒有範例筆記，這些腳本一開頭就檢查範例筆記，所以和 CI 一樣建成關著的版本）。它跑瀏覽器版冒煙之後的各個功能腳本，結尾是 `dayWalk.mjs`——一個學生的一天走成**一次連續的操作**（開站、建立面板、打字、傳 PDF、搜尋、手寫、放大、重新整理），桌面 1280 與平板 1204×714（`layout-audit/env.mjs` 的 `TABLET_PROFILES`）各一輪；步驟在 `walk/steps.mjs`，新的一天是新的步驟清單。已知會紅的標 `XFAIL`（變綠會失敗）；沒有「時有時無就放行」這一類（見 PR #1830 的審查）。等瀏覽器版冒煙測試回到綠，再決定要不要給它一個 CI 工作。
`run-all.mjs` 也由每日排程的 `scheduled-browser` 跑，上面「手動」是指本機單獨跑的方式。觸控點擊的回歸腳本 `tapBelowLastLine.mjs`（點最後一行下面的空白：Pixel 5、平板、iPhone、桌面，鍵盤開著與從沒聚焦兩種起點；手指與手寫筆斷言有焦點、游標在文件尾、接著打的字出現在最後；滑鼠不變：只在編輯框內放游標）也在 `run-all.mjs` 裡；改編輯器的觸控或結尾空間時單獨跑 `node e2e/browser-app/tapBelowLastLine.mjs --profile pixel5`。記一筆只貼一個網址（`captureLinkBookmark.mjs`：桌面 1280×800 與 820×1180 觸控視窗；瀏覽器版不提供書籤，所以驗的是「沒建成 → 一般筆記保留網址」與建立選單沒有書籤）也在功能清單裡。

**完整全端 e2e 沒跑要看得出來**：手動開的 CI run 不帶 `fullstack=true`、或公開庫的 push（每個分支與每次合併後的 main）commit 訊息沒有 `ci-fullstack: true`（`public-push.sh --fullstack` 才會寫）時，六個 `Full-stack E2E (…)` 工作是 skipped，只有 `@critical` 子集跑過。這種 run 另有一個名字以「NOT RUN —」開頭的工作（GitHub 沒有中性結論，它是綠勾，所以靠名字和 summary 第一行說明）；填了 `grep` 卻沒帶 `fullstack=true` 時它會多一則警告。**驗收或合併前列出每個工作的名字與結論**，不只看整體是不是綠的；有 `NOT RUN` 或 skipped 的 Full-stack 工作，就不能寫成「完整 e2e 通過」。每個 Full-stack 工作的 summary 會分專案列出通過、失敗、略過的數量；`grep` 只跑標題符合的測試，summary 會註明不是完整套件。失敗時上傳的只有 Playwright 輸出資料夾（`out/`）裡的文字快照與失敗截圖，不含各 spec 自己存到 `shots/` 的截圖（公開庫的 artifact 任何人可下載，不上傳 trace 或登入狀態）。

**動到固定層、停靠面板或宿主高度，就在版面檢查加或更新一個畫面**（`packages/frontend/e2e/layout-audit/screens.mjs`，說明在該資料夾的 README）：固定層＝手機底部導覽列（含凸出的 ＋）、同步列、頂欄、停靠面板（`ui/SheetDock`）；宿主高度＝筆記的 PDF／手寫頁、各模組「排滿一屏」的畫面。
這類問題（下緣被切、被別的層蓋住、手機上工具列在底部導覽列後面）舊的規則看不到，是因為沒有畫面把那個狀態打開；規則 R1（兩個固定層）、R15（被裁切的控制項）、R16（排滿一屏的面，底部工具列剛打開就要在視窗內）會在畫面存在時抓到。
各個畫面的固定層用 `npm run layout:audit -- --layers` 印出。頂欄與底部導覽列的高度只在 `styles/chrome-heights.css`（`global.css` 引入、開機就載入）寫一次，守門 `chromeHeights.guard.test.ts` 擋新的 `100dvh - <數字>px`。

**新增或修改測試後、合併前**：跑 `npm run test:repeat-changed`（`scripts/repeat-changed-tests.sh [次數]`，預設 5）。它找出相對 `git merge-base HEAD origin/main`
新增或修改的 `*.test.ts(x)`（backend、frontend、markdown、site、contract），逐檔單獨連跑，任何一次失敗就停下並印出是哪個檔第幾次；沒有改到測試就印一句話、結束碼 0。套件的 vitest 設定排除的檔（`*.fuzz.test.ts`、`*.lean.test.ts`，各有自己的設定）不連跑、逐一印出略過；哪些被排除由 vitest 讀設定回答（`scripts/lib/vitestCollects.mjs`），不在腳本裡另列副檔名。
後端沿用 PGlite（`ONDEN_DB_DRIVER` 與 `DATABASE_URL` 未設時用 `pglite` 與 `onden_cloud_test`）。不穩定的測試要找出原因，不是重跑到過。
每一輪用新的隨機 shuffle 種子（`--sequence.seed`），失敗時印出檔、第幾次、種子與重跑指令；`MAX_FILES=N` 限制檔數（超過時跑改最多行的 N 檔，沒跑的列出，不無聲略過）。一輪一輪跑（每檔先跑一次，再每檔第二次……）；`REPEAT_BUDGET_SECONDS=N` 限制時間：目前為止最久的一次若會跑過 N 秒就不再開新的一次，沒跑的列出（一次都沒跑的檔另外列），已跑的都過就算過（不讓工作逾時被取消、什麼都沒列）。
每一次另有自己的時限 `REPEAT_RUN_LIMIT_SECONDS`（預設 1500 秒；最慢的 `noteMergeNodes` 在 CI 約 600 秒、較慢的 2 核機器約 1060 秒），`REPEAT_END_SECONDS`（CI：2280）再保證沒有一次跑過工作時限附近；超過就整個行程群組砍掉（`scripts/lib/runWithTimeLimit.mjs`）、算紅，印出檔、兩個種子（順序的與 `PROPS_SEED`）與最後 200 行。
CI 的 `repeat-changed` 工作（非 main 的 push 與 PR）以 `MAX_FILES=12`、`REPEAT_BUDGET_SECONDS=1680`（工作上限 45 分鐘）跑 5 次，結果也是 same-tree receipt 的必要工作；`scripts/repeat-changed-selftest.sh` 用 `scripts/ci/fixtures/` 的互相依賴測試檔證明它會紅，也證明被設定排除的改動檔不會讓它紅、旁邊一般的改動檔照樣連跑。

**新的守門看語法樹，不比對文字**：新守門優先寫成 ESLint 自訂規則，或用 TypeScript 語法樹判斷（例子：後端 `test/guards/allowlist/detect.ts` 的 `sqlInterpolationSites`、
markdown 守門的 `test/guards/sources.ts` 的 `nameLengthLimitSites`／`buildsHexColourRegExp`／`declaresName`）。文字比對只留給「檔案是否存在」「清單是否一致」這類。
理由：同一行出現別的欄位的數字、換行、`[\da-f]` 換寫法、拆成兩個字串，都能繞過或誤傷一條逐行的正規表示式；語法樹看的是「哪個屬性、哪個呼叫」。
讀取權限關卡（`eslint-rules/require-read-gate.js`）同理：`gateEvidence.js` 只認呼叫或使用，不認 import 或註解。守門自己要有「擋得住違規樣本、不誤擋擁有者」的測試，誤判過的寫法補進去。

**每次合併前都要過守門通道**：`scripts/guard-lane.sh`（筆電約 3.5 分鐘，雲端也能跑）。Claude 的 session 開 PR 時會自動先跑一次（`.claude/settings.json` 的 PreToolUse hook → `scripts/prOpenGate.mjs`；草稿不跑，說明裡「守門略過：<原因>」放行），所以退件會在開 PR 前就被擋下，不必等合併列車。公開庫的 CI 手動啟動時也會跑它（`gh workflow run ci.yml --repo oandy-rgb/Onden-open --ref <分支>`；PR 說明有「不需要更新說明」時加 `-f pr_body=不需要更新說明`），所以推公開庫的那一次同時是守門的那一次，不必在筆電另跑。它依序跑 markdown 套件完整測試（裡面的守門會掃前後端原始碼）、
site 套件測試、後端與前端的 `src/test/guards/`（後端另加讀寫兩道總守門 `readGuard.test.ts`、`spineGate.test.ts`，它們不在那個資料夾）、`ratchet:check`、`changes:check`、公開前的三道檢查（`scripts/publishCheck.mjs`：PR 的驗收卡，只在 PR 的 CI 帶著 PR 說明時讀；這個分支新增的圖片、影片、壓縮檔、資料庫檔、金鑰檔與超過 1 MiB 的檔，加進來像金鑰的文字，鏡像本來就會拿掉的路徑（`scripts/public-mirror/removed-paths.json`，例如 `docs/` 底下的截圖）不算，看過確定要公開就在 PR 說明寫一行「公開前已看過：<原因>」；會帶進公開提交的那幾行（`ratchet-override:`、「文件不需要更新：」「公開前已看過：」）裡像 IP 或金鑰的文字，私人提交訊息的其餘部分不會公開、不查。原本只在 `public-push.sh`，它現在呼叫同一份）、合併閘門的自我測試（`scripts/merge-gate-selftest.sh`）、`audit:check`（`scripts/audit.mjs`：正式出貨套件的安全公告以 GHSA 編號比對 `scripts/audit-baseline.json`，多了就擋、修掉的要刪掉；要連 npm 公告資料庫，查不到時以 2 結束；分成 critical／high 與 moderate／low 兩步，見下面的「守門分級」；多久內要處理、哪些看不到見 [dependencies.md](../security/dependencies.md)）。只跑自己那個套件的 PR 仍可能弄壞這些：
2026-11-10 的 main 同時帶著過期的資料庫型別檔、五個紅的 markdown 守門和一個紅的 site 測試，每個都是「自己的套件全綠」的 PR 合進來的。
合併的人在 PR 分支（已併入最新 main）上跑，紅的不合併；雲端任務的驗證清單也要列這一條。它不取代完整套件。實際合併只經過合併閘門 `scripts/ci/mergeGate.sh`（2026-11-23；規則見 `scripts/public-mirror/README.md`）：它查公開 CI 對測過的那棵樹全綠（或紅的都靠下面的已知紅清單放行）、PR 的 base 是 main、PR 測完沒再推、審查結論可合併；動到畫面的 PR 另要那一輪的 `Screens — before/after` 綠、審查留言有「畫面已看：」逐點通過（第 4b 項）。

**main 已知紅清單與逐則結果**（擁有者 2026-12-03 採用，PR #2307 的提案；issue #2309）：`scripts/ci/known-red-on-main.json` 列 main 上本來就紅的單一測試，每筆有 `test`（和 vitest 印的一樣：檔案路徑 > 測試名稱）、`jobs`、`issue`、`area`（issue 指名的檔；測試檔的 import 閉包另外算）、`signature`（失敗訊息的正規表示式）、`evidence`（沒有車上 PR 的 main 也紅的證據：run 連結或重放指令與結果）、`added`、`until`。
守門通道跑 `node scripts/ci/knownRed.mjs check`（`scripts/ci/knownRedLib.mjs`）：欄位齊全、`until` 最多 `added` 加 7 天、延期只能一次而且 `extended` 要附擁有者同意的連結（最多到加 14 天；和 `origin/main` 那一份比，`added` 不能改）、最多 5 筆；同時查 `ci.yml` 每個必跑的 vitest 工作都寫出並上傳逐則結果。
逐則結果：`ONDEN_TEST_RESULTS=<檔>` 時 vitest 另外寫一份 JSON（`scripts/lib/testResultsReporter.mjs`，多一個 `onden` 欄位記測試以外的錯誤與 skip gate 的發現；skip gate 在紅的一輪也會算，只是不另外讓它失敗），CI 以 `test-results-*` artifact 上傳；測試步驟之後的步驟在測試紅了也照跑，紅燈不會讓後面的測試或建置沒跑到。
合併閘門（`scripts/ci/mergeGate.sh` 第 1 項，判斷在 `scripts/ci/knownRedGate.mjs`／`knownRedLib.mjs` 的 `judgeRedRun`）：必跑工作紅的時候，下面全部成立才放行——那個工作的每一則失敗都在清單上、列了這個工作、失敗訊息符合那一筆的 `signature`；這班車的改動（`origin/main` 到測過的 commit）沒有碰到那些條目的範圍；每一筆都還沒到期。沒有逐則結果的紅（建置、型別檢查、lint、guard lane、只跑改到的測試、逾時或取消、測試以外的錯誤、沒列的略過、整個檔案或 hook 出錯）一律不放行；閘門輸出逐則列出「靠清單放行」的紅與 issue。到期的條目不管紅綠都擋住每一班車。收據（`sameTreeReceipt.sh`）照舊只認真的綠。閘門也拒絕 base 不是 main 的 PR（#2272：疊在別張分支上的 PR 被合進那條分支，main 沒有它）。
**修正附「修之前會紅」的測試**（擁有者 2026-12-23，見 [mistakes.md](mistakes.md)）：每個 bug 修正都要，審查員核對。機器只核對有寫錯誤紀錄的那些：`Repeat changed tests` 工作的一個步驟（`scripts/mistakesRed.mjs`，非 main）對這次新增的紀錄引用的測試，取 merge-base 的產品程式、疊上這次 diff 的測試側檔案、只跑那個測試，要因斷言失敗而紅。紀錄的格式由 `mistakes.guard.test.ts`（MUST-FIX）查。
**守門分級：BLOCK 與 MUST-FIX**（擁有者 2026-12-10：「改成不會擋合併 但之後一定要修」，再選「停所有合併，直到修完」、期限 3 天）。`scripts/ci/guardTiers.json` 是唯一一份清單：守門通道的每一步（`laneSteps`）、每個 workflow 的每個工作（`ciJobs`，寫成 `<檔案>#<工作鍵>`）、必跑工作裡分級和工作不同的步驟（`ciSteps`，目前只有前端的「Boot bundle budget」）、每個 `*.guard.test.ts` 加上幾個擁有者點名的非守門測試（`guardTests`：伺服器與復原的拒絕用字、i18n 鍵完整度、「AI 可以讀」用字），各一個 tier 和一行理由。
- **block**（紅了不能合併）：所有行為測試（單元、整合、e2e、真 Postgres、重跑改過的測試）、參考模型與逐步對照、新種子、migration／schemaDrift／資料形狀、權限與安全邊界（`personalReads`、`sessionDeletes`、`neverLeaves`、`outboundFetch`、`aiRuntime`、`routeInput`、`require-read-gate`…）、公開前掃描（`publishCheck`）、critical／high 安全公告、建置與型別錯誤、合併閘門自己的檢查（已知紅清單、分級與帳本、閘門自測、`ratchet`：基準只減不增裡有安全公告與 route-input 例外，MUST-FIX 的紅不靠放寬基準過）。**沒列在清單上的一律算 block**，並讓 `guardTiers.guard.test.ts` 與守門通道的「guard tiers and must-fix ledger」紅。
- **must-fix**（不擋合併，3 天內要修）：更新說明、文件連結／狀態行／涵蓋／新鮮度（`check-md-links`、`docs:covered`、`docsFreshness`、`agentsTables`、`entrypointsCatalog`、`reviewHistoryComments`）、重複與沒人用的程式的基準、樣式與允許清單（`allowlist`、外觀 token、點擊目標）、開機 JS 預算、拒絕用字與 i18n 完整度、moderate／low 安全公告，以及其他不保護資料或權限的掃文字主人規則。逐檔的分級與理由就在清單裡。

怎麼運作（同一套已知紅機制，`scripts/ci/mustFixLib.mjs`）：
- 守門通道把每一步的輸出與 vitest 逐則結果寫到 `GUARD_LANE_RESULTS`（CI 上傳成 `guard-lane-tiers`），最後 `node scripts/ci/guardTiers.mjs lane` 分類：must-fix 步驟紅、或某個 vitest 步驟紅的只有 must-fix 測試檔，印成警告並附帳本提示，通道照樣通過；其餘的紅讓通道失敗。所以 `prOpenGate` 也只擋 block。
- 合併閘門（`mergeGate.sh` 第 1 項）把公開 CI 的紅分成三種：已知紅清單放行的、must-fix（通道的 `guard-lane.json`；CI 工作裡 must-fix 測試檔或 must-fix 步驟的紅，`judgeRedRun` 帶分級判斷）、其他（擋）。分級與帳本讀 `origin/main` 那一份，一班車不能把自己的紅改成 must-fix。合併之後（第 6 項），在測過的那棵樹上通過的檢查從帳本刪掉、關掉 issue；新的 must-fix 紅加進 `scripts/ci/must-fix-on-main.json`（`check`、`prs`、`detail`、`issue`、`added`、`due`＝加 3 天），每筆開一張 issue，帳本由閘門自己開 PR 合進 main。
- 帳本只由閘門增加：分支加一筆或改期限，守門通道的 `guardTiers.mjs check` 擋下；分支可以整筆刪掉，但那個檢查在這棵樹上必須通過（通道會確認）。
- **任何一筆過了 `due`（台北日期），閘門停掉所有合併**（第 1b 項，綠的也停）：只收一張 PR，它的 run 裡至少一筆過期的檢查通過，而且沒有帳本以外的新 must-fix 紅。合併後那一筆被刪掉，凍結解除。
- 自我測試（`scripts/merge-gate-selftest.sh`）：只有 must-fix 紅→合併並記帳；block 紅→擋；過期的條目→每張 PR 都擋；修好過期條目的 PR→放行並銷帳；沒分級的守門→分級檢查紅。

**重跑只給機器的問題**（擁有者 2026-12-03 決定，取代 2026-11-28 的「重跑一次」）：測試失敗一律不重跑。不是這班車造成的，附 main 上也紅的證據加進清單，閘門自己會放行；是這班車造成的，退回 PR。只有測試之前的步驟失敗（checkout、安裝、建 Postgres 映像、建資料庫），或工作逾時又沒有任何測試結果，才算機器問題，可以重跑失敗的工作。
**紅燈是不是 main 自己的（2026-12-24，目前關閉）**：`ci.yml` 的 `mains-own` 工作把清單和 MUST-FIX 都不管的紅，在 merge base 上用同一顆種子、同一種資料庫重放兩次；閘門打開開關後，只有兩次都同樣紅、且符合其他條件的才放行，並自動記進清單。關閉時只印出會放行什麼。條件、開關與缺口：[red-is-mains-own-2026-12-24.md](../architecture/proposals/red-is-mains-own-2026-12-24.md)。

清單上的測試在 main 的 run 裡變綠，`ci.yml` 的 `known-red-fresh` 工作（只在公開庫的 main）就紅，要把那一筆刪掉。`node scripts/ci/knownRed.mjs area "<test>"` 印出一筆涵蓋的檔案（import 閉包、套件的 setup 檔、資料庫測試的遷移與 `schema.sql`）。測試：`packages/markdown/src/test/guards/knownRedOnMain.guard.test.ts`。

**離線的端對端 spec 先等「離線就緒」（2026-11-18）**：`setOffline(true)` 之前呼叫 `expectOfflineReady(page)`（`e2e/fullstack/helpers.ts`）。harness 要等閒置時的離線預熱
（`lib/offlineWarmup.ts`）才有延後載入的畫面；之前離線，第一個還沒載入的畫面會讓 `AppErrorBoundary` 取代整個 app，排隊的寫入沒人送，看起來像「離線的修改沒有到伺服器」。
守門：`src/test/guards/e2eOfflineReady.guard.test.ts`（既有未等待的檔案列在 `NOT_YET_WAITING`，只准減少）。

**e2e 的選擇器必須指向現在還畫得出來的東西**：`packages/frontend/src/test/guards/e2eSelectors.guard.test.ts` 檢查非 `zz*` 的 e2e 腳本用到的 class 與 `data-testid` 都在 `src/`（或 `packages/site/src`）找得到
（函式庫自己的 class 如 `cm-*`、`react-flow*` 除外）。對已不存在的 class 寫 `toHaveCount(0)`／`toBeHidden()` 永遠是綠的，點擊再加 `.catch(() => {})` 就是沒點。
沒修好的記在 `e2e-selectors-baseline.json`（今天的數字，只准減；修好的項目一定要從清單刪掉，測試會擋殘留）。要斷言「不存在」，用 role／標籤，不是舊 class。

**把 e2e 探針改成檢查，補充（上面那條之外；2026-11-18 檢視／查詢八支）**：交出前每個 `FINDING` 拿掉 `test.fail()` 跑一次，確認失敗的是規則那一行、不是前置
（setUp 壞掉時 `test.fail()` 也是綠的）；「預期失敗」的檢查若要看一個會在幾百毫秒內消失的狀態，等應用程式自己的下一個信號（例如佇列的第二次重試）再看，不要搶在重讀之前。
測試自己開的瀏覽器環境一律經 `viewChecks.ts` 的 `contextsClosedAfterEach` 開，測試結束（含停在失敗行）就關：沒關的環境留著一個會一直同步的 app 頁面，後面每支 spec 都變慢（一支 35 秒的 spec 變 8 分鐘）。
等「別的用戶端的改動即時出現在已開的頁面」前，先用 `readyLive` 等頁面的即時串流（`GET /api/events/stream`）開好；之前的改動只靠慢的備援輪詢。
大量建立資料要在開任何 app 頁面之前做完（頁面開著時連續建立會讓單連線的 PGlite 堆疊停頓）。手機點擊目標的量法同 layout-audit R7（`viewChecks.ts` 的 `clickableSize`：沿元素中心線量實際點得到的長度，`::after` 擴大的範圍算）。

### 後端：每一輪都說明自己是哪一種（2026-11-14）

後端與前端的 vitest 每一輪結尾都印一行 `[tests] mode: <模式>. ran N, skipped M; DB-gated files: ran X, skipped Y.`，
**跳過了不該跳過的測試就失敗**（`scripts/lib/skipGateReporter.mjs`）。以前約 457 個檔、2,905 個測試躲在 `describe.skipIf(!isTestDb…)` 後面，
沒有資料庫時整批消失、結束碼 0，沒有任何一條通道會失敗。現在只有五種合法的跑法：
（同一個回報器在 `[tests] mode` 行之後，另外列出「關閉資料庫時還有背景工作在跑」的測試檔：檔名 → 登記者與個數；只記錄、不失敗，資料來自 `dbClose.ts` 的警告行，兩邊格式一起改。）

| 跑法 | 指令 | 模式 | 什麼可以跳過 |
| --- | --- | --- | --- |
| PGlite（雲端每個 PR） | `cd packages/backend && npm run test:pglite` | `pglite` | 只有 `src/test/helpers/pgliteSkipList.ts` 的 `PGLITE_SKIPS` 列的檔案與個數（`// ratchet:list`，只准減） |
| 真 Postgres（合併前、CI） | `cd packages/backend && npm test`，`DATABASE_URL` 指向 `_test` 資料庫 | `postgres` | 只有同檔 `POSTGRES_SKIPS`（只在 PGlite 才有意義的測試） |
| 明說無資料庫 | `cd packages/backend && npm run test:no-db` | `no-database` | 任何（資料庫測試會跳過，結尾印出跳了多少） |
| 守門通道、fast lane | `scripts/guard-lane.sh`、`scripts/fast-lane.sh`（自己帶 `ONDEN_TESTS_WITHOUT_DATABASE=1`） | `no-database` | 同上；它們本來就不需要資料庫 |
| 前端 | `cd packages/frontend && npm run test:no-db`（沒有資料庫的整套）；`syncFaultSimulation.integration.property.test.ts` 要真 Postgres，在 CI 的後端 job 跑 | `no-database` 或 `postgres` | 前端只檢查「讀 `process.env.DATABASE_URL` 的檔」：沒資料庫又不是 `test:no-db` 就失敗 |

`test:props`、`test:props:long` 與單檔 `npx vitest run <檔>` 也是同一套：要嘛帶 `ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test`（或真 Postgres 的 `_test` URL），要嘛明說 `ONDEN_TESTS_WITHOUT_DATABASE=1`。
沒有資料庫、又沒說是無資料庫輪（例如直接 `npx vitest run`）就失敗，訊息會說兩條路。用 `-t <名稱>` 篩選的輪只回報、不失敗。
PGlite 跳過清單是「檔案：個數」且要**剛好相等**：跳過比清單多就失敗（新增了沒登記的跳過），比清單少也失敗（請把個數降下來，清單只准減少）。
新增 `needsSecondConnection`／`needsPostgresServer`／`needsPgroonga` 的測試要同時在清單登記，PR 說明寫為什麼它在 PGlite 上沒有意義。

每一輪另外把 `os.tmpdir()` 指到一個本輪專用的資料夾（`src/test/globalSetup.ts`）；結束時裡面還有東西（測試建了暫存資料夾沒刪）就失敗並列出名稱。測試自己用 `afterAll` 刪掉建立的暫存目錄。

### 後端：PGlite 完整套與只需真 Postgres 的部分

- 雲端（每個 PR）：`cd packages/backend && npm run test:pglite`（＝ `ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test vitest run --maxWorkers=3`，模式 `pglite`）。
  真 Postgres 才有意義的測試用 `needsSecondConnection`／`needsPostgresServer`／`needsPgroonga`（`src/test/helpers/pgliteSkips.ts`）在 PGlite 上具名跳過，原因寫在名稱裡；跳過的不算通過。
- 「PGlite 上也會過、但只有真 Postgres 才抓得到錯」的測試檔，在檔內寫一行 `// realPostgresAlso: <原因>`，`test:real-pg` 就會挑到它。
  該標的情況：測試涉及交易內外的可見性（交易 client 與連線池是兩條連線，PGlite 只有一條所以讀得到未提交的列）、
  `queryOnSeparateConnection` 的呼叫者、或任何「單一連線讓錯誤隱形」的行為。不要整個套件都標；完整套件在真 Postgres 另外跑。
- 守門：後端測試預設開啟 `ONDEN_FORBID_POOL_QUERY_IN_TRANSACTION`（`vitest.config.ts`）：交易中呼叫 `pool.query` 會丟錯，
  讀取請用 `q()`；刻意要在交易外提交的寫入（如 `blobs.putBlob`）用 `db.ts` 的 `queryOnSeparateConnection` 並寫原因。
- 同一行程內要好幾個資料庫的同步測試（`helpers/stampedWorld.ts` 的 `openNode`、`helpers/distSim/realNode.ts` 的 `onNode` 與 `RealNode`，`helpers/stampedBundleWorld.ts` 建在它們上面）兩種引擎都跑同一份測試內容：
  PGlite 時一個節點是一個 PGlite；真 Postgres 時一個節點是 `DATABASE_URL` 那台伺服器上的一個資料庫（`helpers/distSim/postgresNodes.ts`：
  從每輪一個、用全部 migration 從零建的範本複製，`onNode` 把後端唯一的連線池指到它，`close` 刪掉它）。名稱 `onden_node_<輪>_<載入>_<n>_test`（`<載入>` 是每次載入這個模組各自不同的隨機段：vitest 每個測試檔重新載入，流水號從 1 重數，一個檔沒刪掉的資料庫不會撞到後面的檔）；
  `globalSetup` 在一輪結束時刪掉自己這輪的、下一輪開始時刪掉沒有連線的舊輪殘留。節點仍是一次一個（`onNode` 的鎖），所以兩個節點不會真的同時寫。
  離開節點時（兩種引擎一樣）`onNode` 會等 `awaitAllDispatchers()`（路由回應後才跑的派生寫入）與 `awaitVersionStatistics()`（歷史讀取觸發的背景統計更新）——`RealNode.close()` 刪資料庫前也等這兩個——並確認沒有任何連線還在外面，否則報錯並印出那條連線最後的 SQL 與取得它的堆疊（`connectionLedger.ts`）；接縫本身有 `nodeDatabaseSwitch.integration.test.ts`。
  只有 PGlite 才有的東西（瀏覽器版封裝的 tar）不得放進這類檔案的共用測試：另放小檔，只在 PGlite 輪註冊（不是跳過，所以不進 `POSTGRES_SKIPS`）。
- 筆電（合併前）：`cd packages/backend && npm run test:real-pg`（模式 `postgres`）（`packages/backend/scripts/realPostgresTests.mjs` 由上述標記找出檔案再交給 vitest；`-- --list` 只列檔案）。
  需要 `DATABASE_URL` 指向 `_test` 結尾的真 Postgres。檔案裡沒被標記的測試也會一起跑（是 PGlite 結果的超集），這是刻意的：標記是測試層級，檔案層級較簡單。
  跳過的原因分三類：`needsSecondConnection`（鎖等待、佇列中的寫入者、跨連線快照、別處持有的 advisory lock）、
  `needsPostgresServer`（自己的 `pg` 連線、`statement_timeout`、連線池計數、連線逐出、數萬列規模）、`needsPgroonga`（分詞器、`&@~` 運算子、Unicode 折疊）。

### 桌面版與三宿主對照：`desktop:check`、`parity`

同一個後端有三種跑法：伺服器（Node + 真 Postgres）、桌面版（Electron，後端是打包進去的 Node 22 跑 PGlite）、瀏覽器版（頁面 worker 裡的 PGlite）。
桌面版曾在一天內壞兩次（stage 漏了 `@onden/contract`、上傳圖片時後端 SIGSEGV），都是手動打包才發現。三宿主對照曾因 migration 200 在第 1 步就失敗、一週沒人發現（它不在任何 CI 工作裡）；
現在兩者都在 CI 的手動工作 `parity`（`gh workflow run ci.yml --ref <分支>`；其他重工作同樣只在要求時跑）：先 `desktop:check`，再跑全 PGlite 的三宿主對照，最後把 Node 欄換成工作自己的真 Postgres 再跑一次（前一步失敗也會跑，一次看到兩個結果）。

| 改到這些路徑的 PR | 要跑（本機，或在 CI 手動觸發 `parity` 工作） |
| --- | --- |
| `packages/backend`、`packages/markdown`、`packages/contract`、`packages/site`、`packages/desktop`、根目錄 `package.json`／`package-lock.json` | `npm run desktop:check`、`npm run parity` |
| `packages/frontend`（只動 UI、不動 API） | 既有的 `e2e/browser-app/smoke.mjs` 就夠（動到側欄／標籤列／檢視分頁或週看板的「按住後拖」（`lib/touchHold`）時加 `npm run e2e:touch-hold`：用 CDP 送真觸控序列，需先 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`；動到簡報 `modules/slides/` 的版面、表格或匯出時加 `npm run e2e:slides`：真瀏覽器量表格有沒有超出投影片、PPTX 位置是否一致，需先 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`）；改到 `src/browserApp`、`dist-browser` 的建置時加 `npm run parity -- --hosts browser`；改鍵盤與游標（`useEditorKeyboard`）時，`run-all.mjs` 跑 `caretClearOfBar.mjs`（Pixel 5、平板、iPhone 視窗，瞬間與分段升起）、`caretKeyboardMatrix.mjs`、`typeAtTheEnd.mjs`、`shortTypingLayout.mjs`、`keyboardBarTabletLandscape.mjs`（主要指標不是手指的平板：螢幕鍵盤升起後的功能列與短版面，以及縮小但不是鍵盤的對照）、`typingShortMotion.mjs`（頂端列與分頁列讓開的動畫：正文不跟著動、減少動態一步到位）與 `typingShortAnticipate.mjs`（看過鍵盤後點下去就預先讓開；鍵盤沒來約 0.7 秒後撤回）；改手寫頁的「引用」、區域嵌入或 `inkRegion` 時加 `npm run e2e:quote-region`（packages/frontend，先 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`；`run-all.mjs` 也會跑）；改頁面清單（`note_pages`、`modules/handwriting/NotePagesBook`、`@onden/markdown/note-pages`）時加 `npm run e2e:note-pages`（先 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`；`run-all.mjs` 也會跑）；改「手寫」分頁的文字框與圖片（`hooks/usePageLayerSources`、`HandwritingPane` 的接線）時加 `node e2e/browser-app/handwritingLayers.mjs`（PDF 頁上插入、搬移、拉大、打字、重新整理、刪頁再復原；桌面與平板尺寸各一輪，模擬不是真機；`run-all.mjs` 的功能清單也跑它）；改手寫／PDF 的停靠工具列（`InkToolbar`）或手機版面頁面區的高度時加 `node e2e/browser-app/inkToolbarPhone.mjs`（手機四種視窗：每顆按鈕完整可見、至少 44px、手指與模擬筆按得到；`run-all.mjs` 的功能清單也跑它）；改任務刪除（`taskWriter.remove`、`DELETE /api/nodes/:id` 的任務行）時加 `node e2e/browser-app/deleteLineTask.mjs`（`run-all.mjs` 的功能清單也跑它）；改任務頁的行事曆（`modules/daily/day/TimeGrid`、`DayPane`、`MonthBoard`、`lib/taskDrag`）時加 `node e2e/browser-app/tasksCalendar.mjs desktop|tablet|phone`（滑鼠拖到時段、平板長按拖、手機直向週只排到哪天與轉橫；`run-all.mjs` 的功能清單三個都跑）與 `timelineDrag.mjs`；改多行段落做成任務（`taskBox.ts`、`editorBlocks` 的任務標籤過濾器）時加 `node e2e/browser-app/multilineTask.mjs`（桌面 1440 與 390 寬各一輪，`run-all.mjs` 也跑；它在拿掉修正的版本上會紅）；改手寫頁或白板選取框的搬移、縮放（`lib/ink/frameTransform.ts`、`useInkRegionFrame`、`useInkSelectionScale`）時加 `node e2e/browser-app/pageFrameMove.mjs`（桌面與手機視窗：搬移後位置變、拉角後等比例變大、復原一次退一步；`run-all.mjs` 的功能清單也跑它）；改編輯器每次按鍵會跑的東西（畫區塊的欄位 `lib/editorRegions` 與其使用者、`MarkdownEditor` 的 render 與 update listener、編輯器旁讀全文的窗格）時跑 `src/test/hugeNoteKeystroke.test.tsx`，並用 `node e2e/browser-app/hugeNoteTyping.mjs` 量 58 萬字筆記在手機視窗、CPU 4 倍降速下每次按鍵的處理時間、長工作與堆積裡的全文份數（`--save-profiles` 存 CPU 取樣；`run-all.mjs` 以寬鬆上限跑它）；改頂端列、底部導覽、系統內縮（`styles/chrome-heights.css` 的 `--onden-safe-*`）或放大／全螢幕的窗格時加 `node e2e/browser-app/safeArea.mjs`（桌面、平板橫放、手機：把四個內縮變數設成有狀態列、手勢列與側邊缺口的值，量沒有可按的東西落在被蓋的邊帶裡、頂端列與頁面往下讓、寫作模式與短版面也讓；沒有內縮時頂端列仍是原本的 48px；Chromium 模擬 `env()` 不了，所以用變數代替，不是真機；`run-all.mjs` 的功能清單也跑它）；改根元素的 `touch-action`、全站選字規則（`styles/global.css`）或自己處理兩指的畫面時加 `node e2e/browser-app/noPageZoom.mjs [tablet|mobile-chrome]`（平板與手機視窗：真的兩指觸控撐開，整頁維持 100%；介面按鈕與分頁不能選字、筆記內文能選；把舊的 `manipulation` 放回去同樣兩指會放大，當對照；`run-all.mjs` 的功能清單兩個視窗都跑）|

**`npm run desktop:check`**（`scripts/desktopCheck.mjs`，一個指令、一個結果；前提是根目錄已 `npm ci`、Linux x64）：
裝桌面依賴 → `test:leaving`（離開前詢問，真的 Electron）→ `test:applinks`（什麼能交給系統打開，真的 Electron）→ 打包（`stage.mjs` 建 markdown／site／contract／backend／frontend，`electron-builder` 只產 `release/linux-unpacked`，不做 AppImage）→ `desktop:test` →
把打包後的資料夾**複製到 repo 外**（才不會悄悄用到根目錄的 `node_modules`）→ `test/smoke.mjs --app`（沒有 `DISPLAY` 就包 `xvfb-run`）。結尾逐項列通過／失敗與秒數。首次約 5～8 分鐘（建前端、裝依賴、下載 Electron 與 Node 22）。
後端 dist 會 import 的 `@onden/*` 套件只有一份清單：`packages/backend/docker/runtime-packages.json`，`stage.mjs` 讀它，Dockerfile 的建置與 COPY 行由
`packages/backend/src/test/guards/runtimePackages.guard.test.ts` 對照（後端 vitest 內）；後端多 import 一個套件而清單、Dockerfile、`package.json` 沒跟上，測試就失敗。

**`npm run parity`**（`packages/frontend/e2e/parity/`）：一份**劇本**（`script.mjs`）只用 App 自己用的 HTTP API，依序做：建立／改標題內文／移動／刪除／復原筆記、樹狀、`[[連結]]` 與反向連結、
標籤與標籤欄位、屬性（含多值）、任務（勾選、日期、重複）、白板卡片位置、手寫（`ink_data`）、上傳圖片、段落連結（`[[筆記/段落]]`）、中文與英文搜尋、歷史版本與還原、完整備份 zip 的內容，
最後幾步探「宿主能力」（推播、抓網頁標題、AI 金鑰存放、外部行事曆、RSS、`/site/*`）。
原本那一段之後，`areas/*.mjs` 再接十三區（每區都有讀、有寫、有檢查結果；`script.mjs` 的 `AREAS` 是順序，備份還原放最後因為它會換掉整個工作區的內容）：
收件匣與待審（`inbox.mjs`：快速擷取、AI 建議的接受／拒絕、「直接改」事件的接受／拒絕）、寄件匣在後端看得到的行為（同鍵重送、舊 base 的三方合併與衝突、離線佇列依序送出再整串重送）、
同步（`reads.mjs`：開機回應、增量、游標前進）、查詢與檢視、日記與行程、歷史與事件（`history.mjs`：版本、事件列表、用事件復原、復原被拒、垃圾桶）、連結圖、
空間與成員（`spaces.mjs`：共用空間、view／edit 成員、搬進搬出、邀請、權杖撤銷）、偏好與工作區設定、匯入匯出與備份還原（`io.mjs`）、其他功能與搜尋（`misc.mjs`）。
只想跑某幾區時加 `--only inbox,sync`（略過原本那一段；各區自己建立需要的筆記）。三個**宿主轉接器**（`hosts/*.mjs`）各提供一個 `request()`：

| 宿主 | 怎麼跑 | 前提 |
| --- | --- | --- |
| `node`（基準） | `packages/backend/dist/server.js`。有 `DATABASE_URL`（`_test` 結尾）就在那台真 Postgres 上新建一個資料庫（跑完刪掉）；沒有就 `ONDEN_DB_DRIVER=pglite`，並印出「真 Postgres 那一欄沒跑」（具名跳過，**不算通過**） | `npm run build -w packages/backend` |
| `desktop` | Playwright `_electron` 開打包後（複製到 repo 外）的執行檔，用 App 的建立帳號畫面註冊，之後從 Node 端帶 cookie 與 `origin` 呼叫它的本機網址；沒有 `DISPLAY` 自動包 `xvfb-run` | `npm run desktop:pack`（或 `--desktop-app <執行檔>`） |
| `browser` | Chromium 開 `dist-browser`（靜態伺服器 `e2e/browser-app/serve.mjs`），請求在頁面內 `fetch`；圖片與 zip 走同源 `/__parity/in`、`/__parity/out`，不經 `page.evaluate` | `ONDEN_PEER_TRANSPORT=0 npm run build:browser` |

每一步的回應先**正規化**（`normalize.mjs`：各宿主產生的 id 換成劇本裡的名字、時間戳與計數器拿掉、標了 `unordered` 的清單排序），再與 Node 那一欄逐欄比對（`compare.mjs`）。
位置欄位（`order_stamp`、`order_key`、備份裡的 `sort_order`）換成**名次**而不是拿掉：`order_stamp` 是寫入當下的時鐘讀數、每次不同；`order_key` 與 `sort_order` 取決於同一層還有哪些筆記，而宿主會多出劇本沒建的兄弟（桌面版視窗自己開出今天的日記、瀏覽器版的範例筆記）。
名次保留「誰在誰前面、誰與誰同位」，丟掉文字本身；`order_key` 在同一個 `parent_id` 內、整份紀錄排名，`order_stamp` 整份紀錄排一次，`sort_order` 是一份備份當下的名次所以每一步各排各的（見 `normalize.mjs` 開頭的註解與 `parity.test.mjs`）。備份還原後的兄弟順序另在劇本裡比對（`siblingOrder`：還原前、還原後的標題順序）。
bootstrap、議程、備份 zip 這類含整個工作區的回應，只比劇本自己建立的東西（`projections.mjs`）；預設資料（內建標籤、瀏覽器版的範例筆記）不在比對範圍。
**已知差異**在 `scripts/parity-known-differences-baseline.json`：每條寫明哪一步、哪個宿主、哪個欄位、為什麼是設計（指向文件段落），`bug: true` 的是還沒修的錯誤、不是設計。
不在清單上的差異 → 失敗；清單上的差異消失了 → 印「可以移除」。檔名帶 `baseline`，所以 `npm run ratchet:check` 與 `ratchet.guard.test.ts` 會擋「新增一條」（只准減少；真的要新增要 `ratchet-override`）。
結尾逐宿主印通過步數／失敗差異／已知差異。參數：`--hosts node,desktop,browser`（`node` 永遠會跑）、`--verbose`（逐步印回應）、`--desktop-app <檔>`、`--keep`。對照測試自己的測試：`npm run parity:test`。

- CI 手動工作 `parity`：第一步 `npm run parity`（Node 欄是 PGlite）。三個宿主共用同一個資料庫引擎，所以這一輪抓的是**宿主**差異（打包、橋接、環境），不是 PGlite vs Postgres 的差異；第二步用 `--database-url` 把 Node 欄換成真 Postgres（見下一條）。
- 筆電（合併前）：`DATABASE_URL=postgres://…/onden_cloud_test npm run parity`。Node 欄換成真 Postgres（pgroonga），搜尋排序與分詞的差異會在這裡出現，**第一次跑要把新差異判成設計（加進清單）或錯誤**。
- 不在對照範圍（沒有 HTTP 入口可以觀察）：瀏覽器版不跑的週期工作（RSS 抓取、推播提醒迴圈、外部日曆抓取、事件修剪）、git 筆記備份（`content/` 的 git 倉庫）、網站發佈。這幾項的依據是 [browser-app.md §7](../architecture/browser-app.md)，不是測試。
- 新增一步時：劇本只用 `api.call(步驟名, 方法, 路徑, 選項)`；回傳含 id 就用 `api.name("名字", id)` 登記；步驟名是已知差異清單的鍵，不要隨便改（同名第二次出現會自動變成「名 #2」）。
  選項：`project`（只留該比較的欄位——流水號、隨機權杖、各宿主排序不同的清單不要留）、`headers`（`Idempotency-Key`、`Authorization: Bearer` 權杖）、`raw`（原始位元組的請求本文，備份上傳用）。
  搜尋這類真 Postgres（pgroonga）與 PGlite 排序不同的步驟，投影成排序過的標題集合，只比結果集合、不比順序。

### 全端 e2e：不用 docker 的雲端堆疊

```sh
cd packages/frontend
npm run e2e:cloud-stack -- --run bash -c 'cd e2e && npx playwright test --project=chromium $(ls fullstack/*.spec.ts | grep -v /zz)'
```

`e2e/fullstack/cloud-stack.mjs` 一個指令做完：build（後端、前端；`--skip-build` 沿用上次）→ 後端 `node dist/server.js`（PGlite、資料放暫存目錄）→
Astro node 伺服器 → 以 Node 內建 http 做同源轉發（取代 compose 的 nginx，聽 `:5099`，`E2E_BASE` 原樣可用）→ 跑 `--run` 後面的指令 → 收掉全部程序並刪暫存資料。
不帶 `--run` 就起好等 Ctrl-C。內部埠自動挑空的，`E2E_PORT` 可換對外埠（同時起兩套時用，另設 `E2E_STORAGE` 避免 storageState 檔相撞）。
首次 build 約 1.5 分鐘；全套 spec 的耗時與結果見 PR 說明。

- **時區寫死**：後端與瀏覽器端（`--run` 的子程序）都是 `TZ=UTC`，與 compose 的 backend、playwright 容器一致（兩者都沒設 TZ），日期類 spec 因此與筆電行為一致。兩邊必須同一個時區：瀏覽器時區與工作區時區不同時，擁有者會看到「旅行時詢問」卡片（`TimeZoneAsk`），它會擋住點擊；`E2E_BROWSER_TZ` 可覆寫，但要連工作區時區一起設。
- **轉發不重用連線**（2026-11-18）：同源轉發每個請求自己開一條連線。Node 預設重用連線，而後端的 keep-alive 逾時是 5 秒；後端被長請求占住時（單連線 PGlite 上一個 `/api/sync` 可停 12 秒）逾時的計時器先於已寫進該連線的請求執行，轉發收到 ECONNRESET 回 502，完整套件跑到後面常在建資料的 API 呼叫上看到。這是雲端堆疊的環境差異（C 類），不是產品。
- **瀏覽器版本**：預裝的 Chromium 版本若與 `e2e/package.json` 釘的 Playwright 不同，腳本在暫存目錄建符號連結對應，不需要 `playwright install`。
- **B 類略過**：`E2E_CLOUD=1`（`--run` 自動設）時 `playwright.config.ts` 略過 `scaleIntegrity.spec.ts`：它灌 5000+ 筆記，PGlite（單連線）跑 4 分多鐘，之後每個 API 都逾時，會連累字母序在它後面的所有 spec。留給筆電的真 Postgres。
- **站內 feed 位址**：`rssReader`／`composition` 讓後端抓自己的 `/site/feed.xml`；compose 裡是 `http://nginx`，雲端用 `E2E_FEED_ORIGIN`（`cloud-stack.mjs` 設為轉發的 loopback 位址，`helpers.ts` 的 `FEED_ORIGIN`）。
- **`zz*` 探針**：沒有 `expect`、只印數值的探針已搬到 `e2e/probes/`（不屬於任何驗收，綠燈不代表受保護；跑法：`npm run e2e:probes`，見該資料夾的 README）。留在 `fullstack/` 的 `zz*` 是有斷言的。上面的指令 `grep -v /zz` 仍然排除它們。用 `e2eContainer`／`psql`／`docker exec` 的探針需要 docker 與真 Postgres，不在雲端堆疊跑；它們在 `helpers.ts` 會因沒有 `E2E_COMPOSE_PROJECT` 而具名跳過。
- **失敗分類**（回報全端 e2e 結果時分開列，不混在一起）：A＝舊測試本來就壞（產品改了、spec 沒跟上；在 docker 的筆電上也會失敗）；
  B＝需要真 Postgres（pgroonga 全文搜尋、第二條連線、PG 專有行為；留給筆電）；C＝雲端堆疊的環境差異（轉發、SSR、時區、路徑、背景工作；要修啟動腳本或輔助，不改產品）。

## WebKit／iPhone／iPad 掃描

Safari 的引擎壞法和 Chromium 不同。設定檔是 `packages/frontend/e2e/playwright.webkit-scan.config.ts`（三個專案：桌面 Safari、iPhone 13、iPad Pro 11），
spec 清單只有一份 `packages/frontend/e2e/webkitScanSpecs.ts`：`@critical` 的 spec、跨引擎 spec 與所有手寫／墨水 spec；每個 spec 在同一張表裡寫明跑在哪些專案（webkit、mobile-safari、ipad；只依桌面版面的 spec 只跑 webkit），沒寫專案、寫了不存在的專案或檔名不存在，載入設定時直接拋錯，不會悄悄不跑。
新增要掃的 spec 只改那個清單。

- 跑：在 `packages/frontend` 執行 `npm run e2e:webkit-scan`（等於 `bash e2e/fullstack/run.sh --config playwright.webkit-scan.config.ts`，自己建隔離的堆疊並收掉）；需要 docker。
- 失敗是發現，不是在掃描這一步修產品；結果記在對應的 PR 或 issue。排程在公開庫另有 PR 負責，它呼叫這個 npm script。

## 輸入法（IME）組字測試

手機面板的鍵盤升降另由 `run-all.mjs` 的 `phonePanelMotion.mjs` 和 `phoneAiPanel.mjs` 驗證。用一般動畫逐幀量面板、輸入框與筆記的位置，檢查額外移動、最大單幀位移、焦點與復位。鍵盤要模擬兩種：只有可視區變矮（iOS），和整個視窗變矮（Android，`windowKeyboard`）；只測前一種時，Android 上面板先衝到頂端再掉兩次沒有被抓到（2026-12-25）。這是 Chromium 模擬可視區高度，不能取代實機組字及鍵盤平移測試。手機上其他的面板由同一輪的 `phoneEveryPanel.mjs` 逐幀檢查（一個動作只動一次、減少動態時不閃錯位置；本機 4 核約 2 分 20 秒）：新的面板加進它的清單。

使用者主要用注音／拼音，輸入法的錯是資料錯（多字、少字、殘留拉丁字母、組字中被送出）。
改編輯器或任何文字輸入元件（輸入框、標題、標籤輸入、重新命名、搜尋、⌘K、快速捕捉、補全選單、白板卡片、屬性欄位）的 PR，這三組**必跑**：

- 靜態守門：`npm test -- src/test/guards/imeKeys.guard.test.ts`。在 Enter／Escape／Tab／方向鍵上做事的 keydown 處理，
  必須經過 `lib/keys.ts`（`isEnterKey`／`isEscapeKey`／`isImeComposing`／`onEnter`）或讀 CodeMirror 的 `view.composing`，網站的 `.astro` 腳本也一樣；
  自己讀事件的 `isComposing`／`keyCode` 不算（Safari 選字的 Enter 到的時候 `isComposing` 已經是 false，只剩 `keyCode` 229）；
  新的例外只准寫進該檔的 `NO_TEXT_FIELD` 並寫明為什麼那裡不可能有文字欄位。
- 真瀏覽器 e2e（Chromium，用 CDP 的 `Input.imeSetComposition`／`Input.insertText` 模擬組字；
  helper 在 `e2e/fullstack/imeHelpers.ts`）：`imeEditor`（編輯器各位置）、`imeCompletion`（`/` `[[` `#` `@` 選單）、
  `imeInputs`（標題、搜尋、⌘K、+標籤、重新命名、快速捕捉、白板卡片、屬性、檢視分頁重新命名）。
  執行：`cd packages/frontend/e2e && npx playwright test --project=chromium imeEditor imeCompletion imeInputs`。
- 新增輸入元件時，在 `imeInputs.spec.ts` 加一個案例：組字中按 Enter 不送出、Esc 不關閉、完成後 Enter 才送出最終文字。

自動測不到：實體 Android／iOS 鍵盤（Gboard、三星鍵盤、iOS 注音）與 Safari。CDP 只模擬 Chromium 的組字事件，
不模擬各家鍵盤的事件順序（例如 Android 在 `keydown` 回報 `key: "Unidentified"`、組字結束後才補 `compositionend`）。

### 輸入法手動檢查清單（改編輯器或輸入元件的 PR，有實機時各跑一次；結果寫進 PR）

用實機注音或拼音（Android：Gboard 與三星鍵盤各一次；iOS：內建注音；桌面 Safari：注音）：

1. 筆記內文行首、行尾各打一句中文：不多字、不少字、不重複，沒有殘留的拉丁字母或注音符號。
2. 在 `[[連結]]`、`**粗體**`、`#標籤` 的緊接後面打中文（Obsidian 長期有「連結後多一個字母」的問題）。
3. 清單項目、待辦項目、表格格子、引用區塊、標題行裡打中文，選字用 Enter、空白鍵、點候選字各一次。
4. 組字到一半按 Enter 選字：不換行、不送出、不開選單項目。
5. 組字到一半改字、按 Esc／退格取消：留下的文字與預期一致，沒有殘留。
6. 輸入 `/`、`[[`、`#` 後用中文組字當查詢：選單隨最終文字篩選；組字中 Enter 只是選字。
7. 筆記標題、側欄搜尋、⌘K（或手機的搜尋）、新增標籤、重新命名：選字 Enter 不送出，完成後才送出。
8. 快速捕捉與白板卡片：打中文、選字 Enter 不存檔；存檔後內容就是最終文字。
9. 組字中等候數秒（自動儲存）或讓另一台裝置改同一則筆記：組字不被打斷，也沒有被換掉。
10. 重新整理後，剛才輸入的中文都在，沒有注音符號殘留。

## 模糊測試（fuzz）

解析不可信文字的程式（Markdown 管線、SVG 消毒、匯入器、解碼器、搜尋語法）有 `*.fuzz.test.ts`，
用 fast-check 加上 `src/test/fuzz-corpus/` 的惡意種子；一般 `npm test` 不跑它們。

- 在 repo 根目錄 `npm run test:fuzz`（約 30 秒）或 `npm run test:fuzz:long`（每項次數乘 20）；也可在單一套件目錄執行同名指令。
- 每次執行會在開頭印出 `[fuzz] seed=…`（沒設 `FUZZ_SEED` 時就是這一輪的 `PROPS_SEED`，見下方「種子」）；重現失敗：`FUZZ_SEED=<seed> npm run test:fuzz`，fast-check 會印出縮小後的反例。
- 已確認、尚未修的缺陷寫成具名的 `itFailsBecause(/失敗訊息/)("FINDING …", …)`（`scripts/lib/expectedFailure.mjs`；不寫裸的 `it.fails`，它對任何失敗都通過，`bareItFailsReporter` 會讓整輪失敗；每份 `packages/*/vitest*.config.*` 都接上它，由 `expectedFailure.guard.test.ts` 守門），註解寫輸入與影響；修好後該案例會變紅，改回 `it` 即可。
  交換測試的失敗若來自測試結尾（全域的收尾檢查，不是測試本文的斷言），`itFailsBecause` 接不到它：這類維持裸的 `it.fails`，並列在 `scripts/bare-it-fails-baseline.json`（只准減少）。
  一般性質測試只略過屬於這些缺陷的輸入，其餘仍照常檢查。
- 新增惡意種子：加到對應的 `fuzz-corpus/*.json`（名稱 → 輸入字串）；種子只放無害的標記字串。
- 需要資料庫的匯入寫入路徑不在其中；它們的純函式層與請求驗證在內。

## 中文與 Unicode

使用者主要寫繁體中文，文字在每一層都要被正確處理：截斷、搜尋、命名、排序、強調、匯出匯入。這一批以隨機測試（fast-check）為主，
範例測試只當回歸。

- **產生器**：`packages/markdown/src/test/helpers/unicodeText.ts`。前端、後端以相對路徑 import（和 `htmlHazards.ts`、`linearTiming.testing.ts` 同一做法），
  不另抄第二份。涵蓋：常用繁中字（佔多數）、罕用字、CJK 擴充區（代理對）、全形標點與全形英數、全形空白 U+3000、注音、emoji（ZWJ 家庭、國旗、膚色、
  變體選擇字元）、組合字元與 NFD 形式、零寬字元與 BOM、NBSP、`\r\n`，以及 Markdown 語法片段（`**`、`*`、反引號、`[[ ]]`、`#`、`>`、`- [ ]`、`|`、`$`）的隨機交錯。
  常用字有權重，怪字元每片段機率低、但幾個片段內幾乎一定出現。常用入口：`unicodeText`、`unicodeMultiline`、`markdownText`、`titleText`、
  `hostileTitle`（檔名與網址的惡意標題，含全形括號、Windows 禁用字元、超過 255 位元組）、`proseBody`、`searchCorpus`／`pieceOf`（前後端搜尋共用同一批筆記與查詢）。
- **放在哪、誰會跑**：各套件的 `src/test/properties/*.property.test.ts`（需要資料庫的叫 `*.integration.property.test.ts`，沒有 `_test` 資料庫就跳過）。
  `npm -w packages/<套件> run test:props:long`（`PROPS_RUNS=5000`，每則測試的時限放寬到 10 分鐘（`--testTimeout=600000`，三個套件同一條，預設 5 秒跑不完五千次），種子和一般執行一樣每次新的並印在輸出開頭，可用 `PROPS_SEED` 重現）會跑到它們；根目錄的 `npm run test:props` 只跑後端。
  靜態守門在 `packages/markdown/src/test/guards/textCut.guard.test.ts`。
- **並排返回與前進**：前端 `paneForwardBranch.property.test.ts` 用兩份獨立的頁面清單比對 `useSplitView`。兩側開同一篇後各自返回、交換、換分頁，再讓其中一側改開任務，確認另一側仍可前進。接著隨機交錯前進、返回、換分頁與開頁。這裡驗窗格自己的紀錄，瀏覽器事件與浮層另由 `backNavigation.property.test.ts` 驗證。
- **多裝置同步的故障模擬**：`packages/frontend/src/test/properties/syncFaultSimulation.integration.property.test.ts`（`npm run test:sync-sim`）。
  每台「裝置」跑前端真正的寫入佇列、本機副本與同步引擎，`fetch` 接到後端真正的 `app`（真 Postgres），中間的網路可丟請求、丟回應、
  重複送達、延遲亂序、假在線（逾時）、整段停機；裝置可離線、重開。需要 `DATABASE_URL` 指向已建好 schema 的 `…_test` 資料庫（先跑過後端測試即可），沒有就跳過。
  同一個檔案的第二個性質「客戶端在任何一步死掉再重啟」（`Crash`、`Resume` 指令）：頁面在兩次儲存請求之間、帶著或不帶 pagehide、送出中的請求到或沒到伺服器、
  開著的 IndexedDB 交易保留或捨棄時死掉，用同一份本機儲存重新開機（走 `attachConnectivity`，和 App 一樣）；檢查「告知已保存的內文行、標題、建立不消失」、
  「同一冪等鍵只套用一次」、「裝置認為自己在線時，佇列在安靜時間內自己動」、以及原有的收斂與佇列排空。沒有真 Postgres 時用
  `ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test`（測試自己跑 migration）。
  已知問題以 `itFailsBecause(/…/)("KNOWN: …", …)` 留在檔尾，隨機測試預設繞開；`PROPS_INCLUDE_KNOWN=1` 不繞、`SIM_STRICT_RETRY=1` 也要求「已生效寫入的重送要回成功」，`SIM_STATS=1` 印出實際打到哪些故障。
- **種子**（業主 2026-11-18「種子都隨機」）：每次執行都是新的種子，所有套件與 e2e 腳本只有一個來源 `scripts/lib/testSeed.mjs`
  （各套件的 `src/test/helpers/propsConfig.ts` 轉出 `PROPS_SEED`、`seedFrom`、`fixedCase`、`PROPS_RUNS`、`INCLUDE_KNOWN`）。
  vitest 設定檔呼叫 `pinRunSeed()`：一輪取一個、開頭印一行 `[seed] PROPS_SEED=…`，worker 繼承，所以同一輪每個測試檔的種子相同；
  setup 檔用 `seedFastCheck` 把 fast-check 自己的預設種子也設成它，沒寫 `seed` 的 `fc.assert` 一樣能重放。全端 e2e 的 `run.sh` 在主機上取種子再傳進容器；
  容器只掛 `e2e/`，其他載入方式（`check:specs`、`playwright test --list`、沒經過 `run.sh`）由 `e2e/playwright.config.ts` 呼叫 `e2e/runSeed.ts` 取一個新的、同樣印出。
  新種子找到的紅燈是發現，不重試、不改回固定種子（處理方式見下面「找到反例怎麼處理」）。
- **已知類別清單**（業主 2026-11-30）：已知、還沒修的缺陷一直讓某個隨機屬性在新種子上紅（別人的 PR 也跟著紅），就把那個屬性列進
  `scripts/known-class-seeds-baseline.json`：一筆＝測試名稱、所在檔、issue、同檔釘住它的 `itFailsBecause` 標題（`pins`；裸的 `it.fails` 不算釘住）、一個今天會過的種子（字串）。
  測試用 `knownClassSeed("<名稱>")`（或 `seedFrom("<變數>", "<名稱>")`、後端 `check(…, 次數, knownClassSeed(…))`、`roundTripRuns({ knownClass })`）取種子：
  - **PR 的執行**（一般 `vitest run`、CI 的 push／PR）：列出的屬性用列出的種子，其他隨機測試照舊每次新的。開頭在 `[seed]` 那一行下面逐筆印出哪些測試用了列出的種子，不探索。
  - **每天的排程**（`ci.yml` 的 `extended=daily`，整個 workflow 帶 `PROPS_ALL_FRESH=1`）：清單不生效，每個隨機測試都用這一輪的新種子；紅了照舊開 issue，不重跑。
    本機重放：`PROPS_ALL_FRESH=1 PROPS_SEED=<種子>`（失敗訊息印的就是這行）。
  - **單檔很久的測試**（一個檔的時間是它那片真 Postgres 的下限）：用 `dailyOr(全量, 平常)`（`scripts/lib/testSeed.mjs`）決定做多少，每天的排程跑全量。目前：`noteSaveOldViewRandom`（200／40 段）、`stampedInboxScale`（5,000／2,000 篇）。
  - **只准減少**：`npm run ratchet:check` 比對 `origin/main`，多一筆或多一個 pin／issue 要擁有者的 `ratchet-override`。
  - **修好就刪**：守門 `packages/markdown/src/test/guards/knownClassSeeds.guard.test.ts`。修好時被釘住的 `itFailsBecause` 會轉紅、必須改成 `it`，守門就紅到這一筆被刪掉
    （連同 `knownClassSeed` 呼叫）；測試還在要一筆清單上沒有的名稱（例如問題沒修就刪掉那一筆）也紅，測試本身也會丟錯。
    不在測試裡查 issue 狀態（守門環境沒有 `gh`）：pin 是修好的那張 PR 自己一定會動的東西，所以在同一張 PR 擋；沒修就關掉的 issue 不會被抓到，那時屬性照樣會紅，留著是對的。
  - 沒列的：用 `INCLUDE_KNOWN` 繞開觸發情境的（例如 `stampedMergeSim`「4.10 move cycles」，#2137）不會因那個類別紅，不需要列。
- **重現**：`PROPS_SEED=<種子>` 重放整輪，`PROPS_RUNS=<次數>` 設每個屬性的次數：`PROPS_SEED=<種子> PROPS_RUNS=<次數> npm -w packages/<套件> exec vitest -- run <測試檔>`。
  只重放一個檔時也可以用它自己的變數（`seedFrom("<變數>")`，沒設時用 `PROPS_SEED`）：

  | 變數 | 檔案 | 說明 |
  | --- | --- | --- |
  | `SYNC_SIM_SEED` | `syncSimulator.integration`、`syncSimulatorMembers.integration` | 另有 `SYNC_SIM_RUNS`（預設 200）、`SYNC_SIM_MEMBERS_RUNS`（預設 100）、`SYNC_SIM_PATH`、`SYNC_SIM_REPLAY`；輪數不足（主模擬器 60 分鐘、成員 8 分鐘的上限截斷）算失敗 |
  | `DS_SEED` | `distributedSyncSimulator` | 單一種子；整組是 `PROPS_SEED`、`PROPS_SEED+1`…（`DS_SEEDS` 個） |
  | `PROPS_SEED` ＋ `STAMPED_SIM_SEEDS=1` | `stampedMergeSim` | 每個情境的種子是 `PROPS_SEED`、`+1`… |
  | `PROPS_SEED` ＋ `DS_REAL_SEEDS=1` | `distributedSyncRealSim.integration` | star = mesh 的計畫也用它 |
  | `COLLAB_ROOM_SEED` | `collabRoomsRandom.integration` | 共編房間的隨機來去（兩種合併引擎輪流，第 i 回合的種子是它 +i）；紅燈印出整串步驟，`COLLAB_ROOM_TRACE=<那串 JSON 或檔案路徑>`（加 `COLLAB_ROOM_ENGINE=ot` 或 `eg-walker`）不經產生器重放 |
  | `ONDEN_SAW_SEED` | `stampedSawThreeNodes.integration` | 起點；測 `BASE`、`+1`、`+2` |
  | `MERGE_INVARIANT_SEED` | `mergeCrossFieldSim` | |
  | `ROUNDTRIP_SEED` | 匯出匯入來回（`helpers/roundTripArb.ts`） | |
  | `TASK_LINE_SEED` | `taskLineDeleteUndo.property.integration` | |
  | `TYPING_MODEL_SEED` | `modules/collab/typingModel` | 離線打字契約的模型，第 i 輪的種子是它 +i；`TYPING_MODEL_ROUNDS`（預設 200，每輪 120 步） |
  | `FUZZ_SEED` | `*.fuzz.test.ts` | |
  | `SAVE_KEEPS_SEED`、`SAVE_KEEPS_WORDS_SEED` | `saveKeepsUndecidedVersion.integration` | 三台真路由隨機存檔與交換（`SAVE_KEEPS_NOTES` 則，預設 6）；SQL 與 TS 的「字都在」比對 |
  | `MANY_NODES_SEED`、`MANY_NODES_TRACE` | `noteMergeManyNodes.integration.property` | 第 i 個故事的種子是它 +i（帶紅的那次的 `PROPS_RUNS`）；`MANY_NODES_TRACE=<步驟檔>` 不經產生器重跑那一串步驟 |
  | `NOTE_NODES_SEED` | `noteNodesModel` | 第 i 回合的種子是它 +i（幾台一起寫一則筆記、隨機互相交換的純模型） |
  | `PROPS_SEED` ＋ `PRODUCT_N=1` | `eg-walker-bench/bench/src/product/random.test.ts` | 第 i 組的種子是 `PROPS_SEED`+i：紅燈印的種子單獨重放（`npm run test:compare`，[研究台 README](../research/eg-walker-bench/bench/README.md)） |
  | `TIEBREAK_SEED`、`CONFLICT_SEED` | 研究台的 `tiebreak`、`conflictModel` 測試 | 起點；沒設用 `PROPS_SEED` |
| `TEST_SEED` | `lib/editorAfterBlock.test.ts` | |
  | `E2E_RANDOM_SEED` | `e2e/fullstack/faults/randomSync.spec.ts` | 預設 12 輪；`run.sh` 傳入 `PROPS_SEED` |
  | `SEED`、`SPLIT_SEED`、`KEYBOARD_SEED` | `e2e/browser-app` 的 `touchSelection`、`splitNoteWraps`、`caretKeyboardMatrix` | |
  | `OFFLINE_OPEN_SEED`、`KEPT_PROGRAM_SEED` | `e2e/browser-app/offlineOpen.mjs`（切斷下載的位置）、`src/test/keptProgramWorker.test.ts` | |

- **固定的測試資料**：種子只用來做出一份不變的輸入（量預算的那一份筆跡、手寫的情境、`fc.sample` 檢查產生器走得到哪裡）或重放一個回歸案例時，
  寫成 `fixedCase(種子, "一句理由")`。守門 `packages/markdown/src/test/guards/seedRandom.guard.test.ts` 掃每個測試檔與 e2e 腳本：
  寫死的預設種子（`?? 數字`、`let seed = 7`、`for (let seed = 1; …)`、`seed: 數字`、`makeRng(數字)`）、自己用 `Math.random`／`Date.now` 取種子、
  沒寫理由的 `fixedCase` 都會紅；例外清單 `FIXED_SEED_STILL_OPEN` 是空的（只准減少，每項要寫理由）。
- **已知問題**：隨機回合排除已知問題的觸發情境時，一律用共用開關 `INCLUDE_KNOWN`（`PROPS_INCLUDE_KNOWN=1` 放回），並在同檔用 `itFailsBecause(/…/)("FINDING …", …)` 釘住字面反例。
- **每輪只開一部分操作**（swarm testing）：唯一主人 `scripts/lib/swarm.mjs`（哪些開、數到幾次、沒碰到就紅）；`saveTiming`、同步模擬器、斷網模擬、
  `stampedMergeSim` 的均勻組合在用。哪些開由本輪種子決定，所以 `PROPS_SEED` 一樣重放；每輪結尾印命中表。「沒碰到就紅」不能靠運氣：用固定清單（`saveTiming`、同步模擬器）、每一輪次固定的開頭（斷網模擬）或連續種子輪流偏重（合併模擬）保證。
- **種子要能重播**：用種子的產生器，一個種子只能寫出一串東西。從資料庫讀回來再挑對象時，挑選要依種子自己決定的順序：
  `packages/backend/src/test/helpers/distSim/rng.ts` 的 `inSeedOrder`（依這一輪自己取的名字排，例如筆記或標籤的標題、指標的前綴、訂閱的標題，
  或產生器用 rng 做出的 id；逐字元比較，所以 Postgres 與 PGlite 一樣；同名的兩列直接報錯），或測試自己依建立順序記的清單。
  不依伺服器或 `randomUUID` 給的 id 排（`ORDER BY id`），也不用沒有 `ORDER BY` 的查詢、`Math.random`、真的時鐘。否則紅的種子重播不出來，也釘不成固定案例。
  守門：`packages/backend/src/test/seedReplay.integration.test.ts`（同一個種子在兩組新資料庫上各跑一次 `stampedBundleWorld` 的 `writeFor`，
  以名字寫出的寫入序列與結果必須相同；改回依 id 挑就紅）。
- **釘軌跡，不釘種子**：種子只在產生器不變時重播得出同一串寫入。`stampedSawThreeNodes` 紅的時候，另外把實際跑過的每一步（路由呼叫、直接寫列、
  永久刪除、修改包的讀與收、時鐘快了多少）寫成 `test-results/traces/*.json`（CI 在 test-results artifact 的 `traces/`），並印出路徑。
  重放（不經產生器）：`ONDEN_TRACE=<檔> npx vitest run src/test/stampedTraceReplay.integration.test.ts`。要釘住一個發現，把那個檔移到
  `packages/backend/src/test/traces/`。新的隨機測試要錄：世界用 `manyPeers`、把抽寫入那段包進 `traced()`、性質寫在 `helpers/traceChecks.ts`。
  產生器本來就容忍的拒絕照原樣重放；讓那次紅停下來的那一個拒絕（軌跡裡標 `stopped`）重放時仍要紅，產品改成收下後就照性質判斷。
  只錄得到經過 `stampedBundleWorld` 漏斗的寫入（`Peer.call`、`writeAsOwner`、`purgeAsOwner`、`bundleFor`／`take`／`resendAll`）。
- **找到反例怎麼處理**：小錯同一個 PR 修掉，並把種子與最小反例寫成同檔案的 `describe("regressions …")` 固定案例；會改變行為的，用 `itFailsBecause(/…/)("FINDING …", …)`
  寫下最小反例，另在 PR 列出讓擁有者決定。目前行為尚待決定的（全形／半形、零寬字元、排序語系）寫成「current behaviour」案例，改行為時它會變紅。
- **截斷使用者文字一律走 `@onden/markdown` 的 `graphemes.ts`**（`cutToUnits`、`cutToGraphemes`、`cutToCodePoints`、`cutToBytes`、`ellipsize`）。
  `String#slice(0, N)` 會切在字素中間（半個家庭 emoji、孤立代理字元「�」、少了重音的字母）。守門測試統計各檔的原始 `.slice(0, N)`，新增的必須是 id、日期、
  雜湊或清單並調高 `textCut.baseline.json`；移除後用 `UPDATE_TEXTCUT_BASELINE=1 npx vitest run src/test/guards/textCut` 降低。
  `snippet.ts` 在本機資料庫 worker 的打包裡，所以它自己帶一份最小的字素邊界函式，不 import `graphemes.ts`。
- **強調與中文標點**：解析器用 CJK 友善規則（`packages/markdown/src/cjkEmphasis.ts`，`remarkCjkEmphasis`），編輯器的即時預覽用同一個判斷（`cjkAttentionSides`，
  `frontend/src/lib/editorCjkEmphasis.ts`）；`frontend/src/test/properties/cjkEmphasis.property.test.ts` 要求兩邊找到相同的粗體／斜體範圍。
- **改到文字處理時必跑**：改截斷、摘要、片段、搜尋比對、slug／檔名、連結名稱、強調規則、字數、編輯器擴充、匯出匯入的任何程式前後，
  在 markdown、frontend、backend 各跑 `npm run test:props` 與守門測試。後端的資料庫案例需要 `DATABASE_URL` 指向 `_test` 結尾的資料庫；
  雲端沒有 docker 時，用 `scripts/persona/boot.sh` 前三步（apt、擴充編譯、Postgres 叢集與 schema）原生開 Postgres 16 + pgroonga，
  再以 `ONDEN_TEST_DB_KEEP=1` 沿用該資料庫（`globalSetup` 預設會重建，而 schema.sql 是 PG18 傾印，PG16 要先刪掉 `SET transaction_timeout` 那行）。

## 舊版前端對新版後端（版本偏差）

部署很頻繁，而 PWA 與桌面分頁會開著好幾天，所以「舊程式碼對新後端」每天都在發生：離線佇列裡舊程式記下的寫入會在新路由上重播，
舊的解碼器要讀新版的 bootstrap／sync 回應。兩個後端整合測試守這件事，它們讀 `packages/backend/src/test/fixtures/client-writes/<commit>/`：

- `clientWritesReplay.integration.test.ts`：把每一版前端的 writer 實際送出的請求（方法、路徑、Idempotency-Key、JSON body，含離線佇列存的那一份）
  在目前後端重播。通過＝每個請求都成功且資料列的結果等於使用者原本的意思（不是只看狀態碼），或被明確設計的、舊版畫面有訊息的 4xx 拒絕
  （`DESIGNED_REFUSALS`）。5xx、泛用的 `bad_request`、舊版沒有訊息的代碼都算相容性問題，列在 `KNOWN_INCOMPATIBLE` 並以 `it.fails` 標記，附修正建議。
- `clientReadsDecode.integration.test.ts`：執行各版留存的 `decodeBootstrapWire` 與 `applySyncDelta`，對目前後端的回應解碼，
  結果須與目前前端解碼器相同（筆記、標籤、任務、關聯、權限旗標）。

規則：保留最近 N 個正式版本（目前 4 個）。部署新版前執行 `npm run capture:client-writes -- <commit>` 並提交新目錄，刪最舊一版。
`transcribed.json` 是少數在元件裡才組出的請求（設定頁的成員與金鑰），由人照原始碼抄下，重新擷取時會保留。
擷取程式在 `packages/frontend/scripts/client-writes/`：它把 `captureWrites.harness.ts` 複製進該版本的 worktree、用該版自己的 vitest 執行，
所以記錄到的是那一版 writer 真正組出的請求。新增 writer 或情境時改這個 harness，再對每一版重新擷取。

## 變異測試（核心程式碼）

測試通過不等於程式碼被保護。變異測試（StrykerJS）故意改動程式碼，看有沒有測試因此失敗；沒有失敗的改動叫「存活變異」，
代表那一行可以被改壞而沒人發現。不在 `npm test` 內，需要時手動跑：

- 後端、前端、markdown 各自在套件目錄執行 `npm run test:mutation`（核心檔案清單在該套件的 `stryker.config.mjs`），
  單一檔案用 `npm run test:mutation:file -- src/spine/authority.ts`。結果在 `reports/mutation/`（已忽略，不進版本控制）；
  已開啟增量模式，重跑只重算有變動的部分。
- 後端要有測試資料庫（`DATABASE_URL` 指向 `_test` 結尾的資料庫）。整合測試共用同一個資料庫，所以只開一個 worker；
  跑之前先重建資料庫，殘留資料多了會讓 `spaceOverview` 等測試逾時。測試清單在 `vitest.mutation.config.ts`，
  新增核心檔案的測試時加進去。
- 每週的 CI 把後端的核心檔案分給三個工作：`ONDEN_MUTATION_SHARD=2/3 npm run test:mutation` 只跑清單中輪流分到的那一份（沒設就全跑）。
  markdown 的 `vitest.mutation.config.ts` 只列碰到三個被改動檔案的測試：整套測試裡有檢查生成檔內容的測試，Stryker 就地改檔時會紅，在改動任何程式之前就停在第一次試跑。
- 沒有 AGE／pgroonga／pgvector 的環境，用 `ONDEN_MUTATION_SKIP_TESTS` 列出跑不起來的測試檔（逗號分隔）。
- 結果與解讀見 [docs/archive/research/mutation-2026-10-24.md](../archive/research/mutation-2026-10-24.md)。

### 變異測試：改到的行（CI 閘門）

上面的整套變異測試是報告，沒有門檻，也不在 CI。閘門只看一件事：**這個分支改到的行上，有沒有活下來的變異**。
不算整體分數、不做分數棘輪（分數隨重構跳動）；單位是「你改的那一行上、沒有測試殺掉、又沒有被解釋的變異」。

- 受保護的檔案只在 [scripts/mutation-hot-files.json](../../scripts/mutation-hot-files.json)：「改錯了會靜默弄壞資料」的檔
  （合併核心 `spine/stampedMerge` 的純函式部分、三方內文合併 `eventLog/body*.ts`、段落合併 `noteMerge`、段落錨點的移動 `blockAnchors`、即時共編 `collab/engine.ts`、
  重複任務 `tasks/recurrence.ts`、`aiSuggestionBlocks.ts`；前端待送與被拒寫入的 `writeRecovery.ts`／`pendingNoteProjection.ts`／`pendingWriteTargets.ts`；
  markdown 的排序鍵、頁面格式合併、區塊解析 `blocks.ts`、存檔修補 `textPatch.ts`、任務句子與日期 `taskParse.ts`／`dateParse.ts`），
  每個條目寫理由。`excluded` 是範圍內但不做變異測試的檔（理由：殺它的測試要資料庫，這個 job 不啟動 Postgres）。
  範圍內新增的檔既不在 `entries` 也不在 `excluded` 就失敗，清單裡的路徑找不到檔也失敗（改名不會讓清單悄悄變成「沒東西要測」）。
- 執行：`npm run mutation:gate`（對 `git merge-base HEAD origin/main`；找不到 origin/main 就失敗）。`-- --plan` 只印會 mutate 哪些行；
  `-- --full` 對受保護檔的每一行跑（第一次盤點用，很久：實測約每個變異 2.4 秒，要分檔跑）。
  Stryker 設定在各套件的 `stryker.changedLines.config.mjs`，殺變異的測試清單在同套件的 `vitest.mutation.changedLines.config.ts`
  （只列純測試、不碰資料庫；`coverageAnalysis: perTest`，一個變異只重跑碰到它的測試）。直接 import 受保護檔的測試要列進去：
  `packages/markdown/src/test/guards/mutationList.guard.test.ts` 漏列就紅並寫出該加在哪（要資料庫的測試命名為 `*.integration.test.ts`；太慢而不列的在守門的 `TOO_SLOW`，只准減少；經 helper 間接 import 的守門看不到，自己列）。同一個守門也用閘門的 `checkHotList` 查全部追蹤中的檔：受保護範圍裡沒登記的檔在開 PR 前就紅。
- 沒有改到清單內的檔：幾秒內略過並在 job 摘要寫明。改到了：失敗訊息列出每個存活變異的檔、行、變異內容，
  以及可直接貼進例外清單的鍵。「沒有測試涵蓋」也算存活。
- 處理存活變異：先寫一個變異版會失敗的測試。真的是等價變異（改了不改變任何行為）才進
  [scripts/mutation-exceptions-baseline.json](../../scripts/mutation-exceptions-baseline.json)：鍵是 `檔 | 變異器 | 原程式 => 變異後`（不含行號），值寫為什麼等價。
  這份清單走 `npm run ratchet:check`，只准減少；加條目要擁有者在 PR 說明寫明並用 `ratchet-override`。不為了過閘門而加。
- 這些設定固定種子（`PROPS_SEED=1`）、隨機測試跑得比 `npm test` 少，Stryker 的逾時寬限是 10 秒：一個變異要重跑碰到它的測試，測試多大、
  會不會卡住的變異等多久，就是閘門的時間。固定種子只讓隨機測試每次抽到一樣的內容；逾時和計時仍看機器快慢。新加的大型隨機測試要能用
  環境變數縮小，並在那份設定裡縮小。插樁下程式慢很多，看時間的斷言寫成乘上 `TIMING_SLACK`
  （`packages/backend/src/test/helpers/timingSlack.ts`；閘門放寬 10 倍，所以閘門裡這類斷言抓得比 `npm test` 少）。
- CI：`mutation-gate` job（`.github/workflows/ci.yml`）和其他重型 job 一樣，推到公開庫的分支（不含 main）與手動啟動都會跑；沒改到清單內的檔幾秒就略過。15 分鐘上限。
  它**不在**綠燈判定的必要工作裡（`greenRunLib`）：15 分鐘上限與每個變異約 2.4 秒的耗時還沒在 GitHub runner 上實測過，要不要擋合併由擁有者決定。
  本機量過：改動小的幾秒到十分鐘（含試跑）；前端整檔改 `pendingNoteProjection`＋`pendingWriteTargets`（299 個變異）在很忙的機器上 644 秒，
  整批合併分支（235 個變異）1705 秒，超過上限。公開 CI 的機器上還沒量。
  超過上限時縮小「一個變異重跑哪些測試」（改那份 vitest 設定），不要縮小檔案清單。
- 閘門自己的負向對照：`npm run mutation:gate:selftest`（`scripts/mutationGate.selftest.mjs`，用 `scripts/mutationGateFixture` 的小套件跑真的 Stryker）：
  改了條件沒有測試 → 失敗；同一改動加殺它的測試 → 通過；清單外的改動 → 略過；例外清單只放行那一個變異；範圍內新檔未登記 → 失敗；清單路徑改名 → 失敗。
  改閘門、清單或這兩份設定的分支，CI 會先跑它。
