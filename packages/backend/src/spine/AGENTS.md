# spine/

寫入、授權、事件與交易的共用機制。全域規則見[根目錄 AGENTS.md](../../../../AGENTS.md)與 [backend-rules.md](../../../../docs/agents/backend-rules.md)。
**`spine/` 不得 import `services/`**（ESLint 擋）；spine 需要的規則放在 `spine/`。

| 要做的事 | 一律用 | 守門 |
| --- | --- | --- |
| 寫入狀態並留下事件 | `mutate.ts` | ESLint；規則 `docs/agents/backend-rules.md` |
| 寫一個人自己的資料或設定（偏好、複習進度、已讀、訂閱設定、行事曆），不留事件 | `mutate.ts` 的 `mutatePersonal`（同一把鎖、同一個交易、同一個來源標記；測試中 `q()` 在它之外寫已標記的個人資料表會丟錯，例外用 `allowUnstampedWrite`，次數只減不增） | `stampedWrites.guard.test.ts` |
| 判斷操作者能不能做 | `authority.ts`（`requirePerson` 是「只准人」的唯一拒絕） | `dup-b2-responses.guard.test.ts` |
| 事件鎖後重讀當前 actor | `currentActor.ts` | 無專屬守門，靠審查 |
| 工作區事件附加鎖 | `eventLock.ts` 的 `lockEventAppend` | `dupSweep.guard.test.ts` |
| 系統 actor | `systemActor.ts` | `systemActor.guard.test.ts` |
| 交易與 savepoint | `eventTransaction.ts`、`txHooks.ts` | 無專屬守門，靠審查 |
| 重試去重（冪等鍵） | `idempotency.ts` | 無專屬守門，靠審查 |
| 兩個節點各自改過的、帶來源標記的資料合成同一個結果（單位、列、欄位、JSON 鍵、跨列規則；純函式，還沒接線） | `stampedMerge/`（說明在它的 README.md；證明在 `test/stampedMergeSim.test.ts`；下一批「修改包」才有產品呼叫者） | `test/stampedMerge.test.ts`、`test/stampedMergeSim.test.ts` |
| 把別處的版本歷史（帶原始時間的內文版本）寫進新工作區 | `importedHistory.ts` 的 `appendImportedVersions`（只准擁有者；驗雜湊、去重） | 靠審查；契約 [backup-move.md](../../../../docs/architecture/backup-move.md) |
| 把一個工作區連同每筆的來源標記原樣寫入**空的**資料庫（加入第二台裝置的快照） | `stampedImport.ts`（唯一入口；只有 `services/stampedJoin.ts` 呼叫；沒有 `sync_join` 的加入中狀態一律拒絕；本機 `next_seq` 不動） | `stampedImport.guard.test.ts` |
| 收下另一個節點的修改包（content_nodes 的單位，一包一個交易；拒收規則與錯誤碼見 `stampedMerge/README.md`「修改包」） | `stampedImport.ts` 的 `applyChangeBundle`（讀：`../services/stampedBundle.ts` 的 `readChangeBundle`；格式與切點：`stampedBundle.ts`；資料形狀版本：`syncDataShape.ts`） | `stampedMergeCallers.guard.test.ts`、`stampedBundle.guard.test.ts` |
| 收下一個大的修改包而不讓存檔等（一段一個交易、經收件匣 `sync_inbox`，行程中途死了開機自己接著做完，結果和一次收完相同；收件匣不空時對別的包回 `peer_busy`） | `stampedImport.ts` 的 `receiveChangeBundle`（開機：`resumeChangeBundles`）；收件匣與分段計畫在 `stampedInbox.ts`；合併本身和 `applyChangeBundle` 走同一個接縫（`mergeBundleItems`） | `stampedMergeCallers.guard.test.ts`；整合測試 `stampedInbox`、`stampedInboxScale`，純函式 `stampedInboxPlan` |
| 收下別台的標記前檢查時鐘 | `stamps.ts` 的 `assertForeignClockWithinBound`（超前 10 分鐘整批拒收） | 無專屬守門；整合測試 stampClockBound 驗證 |
| 匯出前補沒有任何標記的列（開機種子寫的）的創世標記 | `stamps.ts` 的 `stampUnstampedRowsAsGenesis`（只有 `services/stampedSnapshot.ts` 呼叫） | 整合測試 stampedSnapshotTwoProcess 驗證 |
| 哪些表被快照帶走、怎麼讀怎麼寫 | `syncClasses.json` 的 `snapshot` 欄位＋`snapshotTables.json`（匯出、匯入、摘要都只讀這兩份） | `syncClasses.guard.test.ts`；整合測試 syncClasses 驗證兩份清單一致 |
| 新增一條本機寫入路徑：寫事件、寫帶標記的列，還是兩者都不寫 | `writePathClasses.json`（每條一行：`event+stamp`／`stamp-only`／`event-only`／`received`／`none`，不是 `event+stamp` 要寫理由；`none` 也包含節點身分與標記簿記，不新增 stamp、不改內容列、不寫事件）。**涵蓋八種單位**，都從程式本身列舉、沒登記就紅：組裝後 app 的寫入路由、`listTools()` 的寫入工具、`SYSTEM_JOBS`、`startPeriodicJob` 呼叫（讀原始碼；取別名、`import * as`、變數傳參等讀不懂的寫法也紅）、outbox 的效果種類（載入時記錄的，加上所有產品原始碼裡 `registerOutboxEffect(` 的字面種類；讀不懂的寫法紅）、三個開機區塊 `boot`（`server.ts`）／`browserBoot`（`browser/worker.ts`、`browser/prepareSnapshot.ts`）／`desktopBoot`（`packages/desktop/src/serverEntry.mjs`）：開機檔從本套件具名匯入的名字，只要在匯入句以外**被提到**（呼叫、當參數傳入、賦值、放進陣列或物件）就要有登記；`import * as`、預設匯入、未列名的 `import()`、`require()` 就紅；只寫 `import "./x.js"` 的副作用匯入也要有一條登記（以 `import "./x.js"` 為名），沒有就紅。**不在範圍**：`src/admin.ts`（容器內管理指令：重設密碼、撤銷登入，手動執行，寫 better-auth 的表）、better-auth 開機建表（`(await auth.$context).runMigrations()` 是函式庫物件的方法，名單列不出來）、桌面版 Electron 外殼檔（不碰資料庫，只啟動上面那支伺服器進入檔）、`browser/makeOldCopy.ts`（舊資料庫樣本，不是開機路徑）、路由回應之後才發生的寫入（還原工作、AI run 的寫入，後者就是 agent 工具）、開機函式內部碰到什麼、`POST /api/mcp/protocol`、migration、不經這八種單位的寫入（新腳本、`startPeriodicJob` 之外的計時器）。每條登記的 `seen` 說驗證到哪：`derived`（實際跑一次，從 `domain_events` 與 `sync_stamps` 推出分類，與登記相同）、`partial`（有跑但只看到一部分，`notSeen` 寫缺了什麼，不算推導）、`static`（沒跑，分類來自讀程式，note 寫明，`notRun` 必填寫明為什麼沒跑），測試核對這個欄位。`RUNS` 重現的是工作或步驟的本體，不是已註冊的工作本身（略過領導鎖與 `onlyOnDuty`） | 整合測試 `test/writePathClasses.integration.test.ts`（檔頭逐項列出涵蓋與不涵蓋；同一個冪等鍵重送不動事件 head、`sync_clock.next_seq`、stamp 數；全表版本是 `test/idempotentRetrySweep.integration.test.ts`） |

守門測試在 `src/test/guards/`。
