# 守門盤點（2026-12-09）

> 狀態：現行（最後確認 2026-12-09）
> 涵蓋：無（一次性盤點；數字是當天 origin/main `700e3c1a` 的樣子，不再更新）

擁有者 2026-12-09：「要不要整理一下目前的守門」→「先派第 2 件的盤點」。這份報告**只讀、不改任何守門、測試、基準或程式**。

## 怎麼讀這份報告

- **看過**＝我或子任務讀了檔頭、測試名稱與關鍵正規式，並對照真實程式查證；**推測**＝沒讀到或沒法驗證。
- 我自己（不是子任務）重新查證過的結論，會寫「已查證」。其他來自子任務的結論，寫「子任務讀過」，未逐條重驗。
- **沒量到耗時**：這個雲端環境沒裝 `node_modules`，vitest 起不來（四個子任務各試過，都停在 `Could not resolve 'vitest/config'`）。實際量到的只有不需依賴的腳本：`check-md-links` 11.3 秒、`ratchet` 0.8 秒、`surface --check` 0.7 秒。其餘耗時是檔頭註解寫的數字（`unusedCode` 約 2 秒、`lint:boundaries` 約 30 秒、`prOpenGate` 整條守門通道約 3.5 分鐘），或標「未量」。
- **查不出「從沒擋下過」**：公開庫與私人庫的 git 歷史壓成大合併 commit（多數守門檔只有 `5988df38`／#1746 一筆），沒辦法用 `git log` 看哪個守門因擋到事而改過。第 4 節的「從沒擋過」全是推測。
- 「一個守門一列」的逐檔表在**附錄 A**（176 列，從四份子報告整理，欄位已縮短；完整原表沒有進 repo）。第 1 節的總表以「類別」為單位，補上腳本、hook、CI 這些不是 `*.guard.test.ts` 的守門。

## 先看這幾件（已查證）

1. **`dupSweep` 的 tagViews 閥門正規式是死的。** `packages/backend/src/test/guards/dupSweep.guard.test.ts:48` 找 `pin_order ?? 0) - (b.pin_order`，真程式 `services/tagViews.ts:128` 寫成 `(Number(a.pin_order) || 0) - (Number(b.pin_order) || 0)`，連它自己指名的主人都比不到，所以「別處不准自己排 pin_order」永遠過。同一個檔 `:41`（區塊 id 的 `randomBytes(4)…`，主人 `blockNodes.ts` 早已不產 id）和 `:52`（`event_type IN (…)`，主人是空陣列，全 repo 零命中）同樣擋不到東西。三條都沒有負向對照，守門也不檢查「主人自己比得到」。
2. **`prOpenGate.guard.test.ts:149` 掃不到它要掃的檔。** `git ls-files "packages/*/scripts"` 回傳 0 筆，所以 2026-12-07 那則錯誤（`file://` 字串比對在中文路徑不跑）的守門漏掉 `packages/backend/scripts/drillInvariants.ts:478`，那行還是舊寫法：還原演練腳本在擁有者的 `~/桌面/…` 路徑下會靜默不跑。`docs/archive/mistakes/2026-12-07-716da117.md` 的「還沒擋住的」只寫「守門只掃兩個資料夾」，沒提到其中一個資料夾其實沒掃到。另有 `packages/frontend/e2e/browser-app/notePages.mjs:33` 用 `new URL(…).pathname` 當檔案路徑，同類問題（子任務讀過，未實測；守門不掃 e2e）。
3. **`dismissStack.guard.test.ts:44-45` 掃的資料夾名單有一個 `App`，已不存在**（現在是 `src/AppRoot.tsx`、`bootApp.ts`、`main.tsx`），`try/catch` 把缺的資料夾吞成空清單；`src/` 下的 `appShell`、`browserApp`、`pagebook`、`data` 也不在名單裡。這些檔案的 Esc 處理沒被掃。
4. **`scripts/allowlist-baseline.json` 不是 AGENTS.md 說的「已清零、每條規則必須是空物件」。** 目前有 27 條規則有項目，合計 1,396 處（`be-raw-sql` 763、`fe-css-spacing` 125、`fe-app-store-reach` 173、`fe-store-inline-selector` 94、`fe-css-max-width` 63、`fe-ts-*` 13 條共 109 處、其餘 `fe-css-*` 11 條共 257 處）。`scripts/allowlistLib.mjs:17-25` 的 `RATCHET_RULES` 把這些規則列為「逐檔計數、只減不增」的例外。AGENTS.md 只寫了 `be-raw-sql` 一個例外，文字與現況不符。另外 2026-12-06 新增的 13 條 `fe-ts-*` 規則是**先把今天的違規凍結成基準**，與 AGENTS.md「新增規則時先把現有違規清到 0 再加」相反（整組新規則是 ratchet 允許的）。
5. **「只准減少」的 `nodeStoreOwnership-baseline.json` 增加過**：`content_nodes.readers` 144 → 145（2026-11-22，`cfa2b4e5`）→ 146（2026-11-23，`bc3d386e`，訊息「used main's free slot」）。它的檔頭自承「降低不會失敗」，所以平常不會自己變小。

## 1. 總表

### 1.1 按類別（同類放在一起；逐檔看附錄 A）

「在哪裡跑」：**寫檔即檢查**＝`.claude/settings.json` 的 PostToolUse hook；**開 PR 前**＝PreToolUse hook 跑整條 `scripts/guard-lane.sh`；**CI 每次**＝`ci.yml` 每次 push／PR；**每日／每週**＝`scheduled.yml` 啟動 `ci.yml` 的 `extended`。

| 類別 | 怎麼擋 | 在哪裡跑 | 大約多久 | 主要檔案 | 看過／推測 |
|---|---|---|---|---|---|
| 平台全域、原生元素、樣式值的主人（`window`、`<button>`、顏色、間距…） | 掃程式文字（語法樹偵測）＋逐檔計數的基準 | **寫檔即檢查**（只有這一類）＋開 PR 前＋CI 每次 | 單檔約 1 秒（AGENTS.md 寫法）；整組未量 | `*/src/test/guards/allowlist/*`、`scripts/allowlistLib.mjs`、`scripts/checkEditedFile.mjs` | 看過 |
| 前端 import 分層 | lint 規則（`eslint.boundaries.config.js`） | 開 PR 前（守門通道單獨一步）；CI 的 frontend lint 是否含它未確認 | 約 30 秒（`guard-lane.sh` 註解） | `packages/frontend/eslint.boundaries.config.js` | 看過（接線）；規則本體推測 |
| 「某件事只准一個檔做」（前端約 28、後端 30 多、markdown 5 支） | 掃程式文字（正規式或語法樹） | 開 PR 前＋CI 每次 | 每支數百毫秒（推測） | 附錄 A 中怎麼擋＝「掃程式文字」的 95 列 | 看過；耗時推測 |
| 同步／戳記／權限／AI 邊界（後端 `stamped*`、`personalReads`、`sessionDeletes`、`neverLeaves`、`outboundFetch`、`aiRuntime`…） | 語法樹約 12 支、其餘文字掃描；少數測行為（`dbTypes`、`syncClasses`、`routeInput`） | 開 PR 前（無資料庫輪）＋CI 每次 | `dbTypes` 最重（起 PGlite 跑全部 migration，推測）；其餘未量 | `packages/backend/src/test/guards/*` | 看過 |
| 外觀與觸控（token、點擊目標、視窗寬度相依、hover） | 掃文字＋只減不增基準＋部分測行為 | 開 PR 前＋CI 每次；版面稽核 `layout:audit` 要建置瀏覽器版，**每日**才跑 | 未量 | `appearanceTokens`、`tapTargetBaseline`、`windowWidthDeps`、`hover-with-pointer`、`e2e/layout-audit/` | 看過 |
| 重複程式（逐字、同名匯出、近似） | 基準只減不增（jscpd、名稱表、正規化相似度） | 完整 vitest 內的 `dup.guard.test.ts`（開 PR 前＋CI 每次）；`npm run check` | 未量 | `scripts/dup*.mjs`、`dup-baseline.json`（100）、`dup-names-baseline.json`（99）、`dup-near-baseline.json`（7）；另有 13 支 `dup-b2-*`、`dupPatterns`、`dupSweep`、`dup-owners` | 看過 |
| 沒人用的程式 | 基準只減不增 | 開 PR 前（守門通道一步）＋markdown 的 `unusedCode.guard` | 約 2 秒（守門通道註解） | `scripts/unusedCode*.mjs`、`unused-code-baseline.json`（1,291 筆，另 2 筆 intentional、2 筆 leftover） | 看過 |
| 授權與第三方檔案 | 比對政策＋產生 `THIRD_PARTY_NOTICES.md` | 開 PR 前＋CI | 未量 | `scripts/thirdPartyNotices.mjs`、`licence-policy-baseline.json`、`licencePolicy`／`lockfileComplete`／`trackedNodeModules` guard | 看過 |
| 文件（連結、狀態行、程式引用、涵蓋、AGENTS 表格、目錄清單、審查歷史註解） | 掃文件＋基準 | 開 PR 前（`docs:covered` 另在守門通道）＋CI（markdown 套件 vitest 內 `docs.guard`） | `check-md-links` **11.3 秒（實測）** | `scripts/check-md-links.mjs`、`docs.guard`、`docsFreshness.guard`、`agentsTables.guard`、`entrypointsCatalog.guard`、`reviewHistoryComments.guard`、`mistakes.guard` | 看過 |
| 說明與更新紀錄 | 比對 diff（沒動使用者看得到的檔就不要求） | 開 PR 前 | 未量（git diff，應很快） | `scripts/changes.mjs`、`changesLib.mjs`、`prCardLib.mjs`（驗收卡） | 看過 |
| 只減不增本身 | 比對 `git merge-base HEAD origin/main` | 開 PR 前 | **0.8 秒（實測）** | `scripts/ratchet.mjs`、`ratchetLib.mjs`、`ratchet.guard`、`surface.mjs`＋`surface-baseline.json` | 看過 |
| 公開前（會公開什麼、驗收卡、金鑰樣式、鏡像） | 掃新增檔案與新增行 | 開 PR 前；`public-mirror.yml` 每次 push main 後 `verify.sh` | 未量 | `scripts/publishCheck.mjs`、`browserReleaseScan.mjs`、`public-mirror/*`、`publicMirror.guard`、`browserRelease.guard` | 看過（檔頭） |
| 相依漏洞、安全對照 | 比對基準（公告編號） | 開 PR 前（要連 npm registry）；ASVS 在 markdown 套件 vitest | 未量 | `scripts/audit.mjs`＋`audit-baseline.json`（99 筆）；`asvs.guard`、`docs/security/asvs-l2.json` | 看過 |
| CI 與合併流程本身（每個測試檔有人跑、已知紅燈到期、合併閘門、同一棵樹不重跑、改過的測試重跑 5 次、跳過要登記） | 讀 workflow 與清單、假 `gh` 自測 | 開 PR 前（`merge-gate-selftest`、`knownRed check`、`ciReach.guard`）；CI 每次（`repeat-changed`、`known-red-*`、`receipt`） | 未量 | `scripts/ciReachLib.mjs`、`ci/*`、`merge-gate-selftest.sh`、`repeat-changed-tests.sh`、`lib/skipGateReporter.mjs`、`ciScheduledReport.mjs`、`guardTimeout.guard` | 看過（檔頭） |
| 守門通道本身（一次跑完上述各步） | 見 1.2 | **開 PR 前**（`prOpenGate.mjs`，`gh pr create` 非草稿與 `gh pr ready`）；CI 的 `guard` job | 約 3.5 分鐘（`AGENTS.md`） | `scripts/guard-lane.sh`、`prOpenGate.mjs`、`prOpenGate.guard` | 看過 |
| ESLint 自訂規則（前端 5 條：`modals-through-ui-modal`、`reads-through-data`、`restrict-inline-style`、`time-through-labels`、`writes-through-data`；後端 4 條：`require-read-gate`、`no-route-writes`、`route-input`、`module-entry`；根目錄 `module-entry`） | lint | CI 的 lint job 每次；**後端 lint 另在守門通道**；寫檔即檢查**不跑** ESLint | 未量 | `packages/*/eslint-rules/`、`eslint-rules/`；例外清單 `route-input-exceptions.json`（25 檔 169 處）、`module-entry-allowlist.json`（前端 37、後端 0） | 看過（接線）；規則本體部分推測 |
| 測試的穩定度（隨機順序、5 次重跑、已知紅燈重播） | 重跑與 reporter | CI 每次；`known-red-replay` 只在每日 | 未量 | `repeat-changed`、`known-red-fresh`、`known-red-replay` jobs | 看過 |
| 每日／每週的長檢查（模糊、窮舉小範圍、瀏覽器版腳本、版面稽核、WebKit 掃描、正式站探測；每週：變異測試、長性質測試、Lean 證明…） | 行為測試為主 | **每日**／**每週**（`scheduled.yml`：台北 02:00／週日 04:00） | 每日 timeout 60–90 分鐘級（`ci.yml` matrix） | `ci.yml` 的 `scheduled-*` jobs | 看過（job 名稱與 timeout）；內容未逐項讀 |
| 不在 repo 內的 hook（合併只經 `mergeGate.sh`、派工前 `wip-gate`） | 本機 Claude Code 掛鉤 | 擁有者那台電腦 | — | `~/.claude/hooks/*`（見 mistakes 2026-11-16、2026-11-20） | **推測**（不在 repo，沒看到） |

### 1.2 守門通道 `scripts/guard-lane.sh` 的每一步（已讀原檔）

| 步驟 | 內容 | 備註 |
|---|---|---|
| 1 markdown 全套 vitest | 含跨套件守門（35 支 `*.guard.test.ts`） | 耗時未量；`docs.guard` 內會跑 `check-md-links`（11 秒） |
| 2 site 測試 | | |
| 3–5 pairing／relay／ai-answerer typecheck＋測試 | | |
| 6 後端 lint | 含 `require-read-gate`、`route-input` 等 | |
| 7 後端守門資料夾（無資料庫輪） | `src/test/guards`（約 55 支） | `src/test/` 頂層的靜態守門（`importCycles.test.ts`、`sqlTextIdOrder.test.ts`、`schemaDrift.test.ts`）**不在這一步**，只在 CI 後端 job 跑；見第 6 節 |
| 8 前端守門資料夾（無資料庫輪） | `src/test/guards`（約 75 支） | |
| 9 前端 import 分層 | `lint:boundaries` | 約 30 秒 |
| 10 unused code | | 約 2 秒 |
| 11 授權與 notices | | |
| 12 ratchet | | 0.8 秒（實測） |
| 13 change notes | | |
| 14 公開前（`publishCheck guard`） | 驗收卡、新檔案、金鑰樣式 | |
| 15 已知紅燈清單（`knownRed check`） | 目前 1 筆，到期 2026-12-18，已延一次 | |
| 16 合併閘門自測 | 假 `gh` | |
| 17 相依漏洞 | 要連 registry | 雲端沙盒若擋外連會失敗（推測） |
| 18 `docs:covered` | 比對 origin/main 與 PR 文字 | 公開庫沒有基準時算「跳過」（exit 2） |

### 1.3 兩個 hook（`.claude/settings.json`，已讀）

- **PostToolUse（寫檔即檢查）**：每次 Write／Edit／MultiEdit 後跑 `scripts/checkEditedFile.mjs`，**只**用前後端 `allowlist/fileRules.ts` 的規則（平台全域、原生元素、樣式值、`be-raw-sql` 等）檢查那一個檔。ESLint、`*.guard.test.ts`、dup、unused 都不在這裡。只在 Claude Code session 生效，人手改檔不經過它。
- **PreToolUse（開 PR 前）**：`gh pr create`（非草稿）與 `gh pr ready` 之前跑 `scripts/prOpenGate.mjs` → `guard-lane.sh`（約 3.5 分鐘；同一個 commit、同一份說明過了就記住）。PR 說明寫「守門略過：<原因>」或開成草稿可跳過。**已經開著的 PR 再推送不經過它**（`mistakes/2026-12-07-46474624`）。

## 2. 重複：兩個以上守門擋同一件事

| 主題 | 守門（檔案:行） | 建議 |
|---|---|---|
| 後端 `process.env`／`console`／`setInterval` 只能在指定檔 | `allowlist/fileRules.ts:41-44`（`be-process-env`、`be-console`、`be-set-interval`）＝`dup-b2-infra.guard.test.ts:32-34`＝`eslint.config.js:93,97`（`no-restricted-properties`、`no-console`，同一份例外 json）；`be-set-interval` 另與 `backgroundWriters.guard.test.ts:16` 部分重疊 | 三處擋同一件。留 `fileRules`（會進寫檔即檢查）與 ESLint 其一，其餘拿掉 |
| 後端 route 不得直接寫 SQL | `fileRules.ts` 的 `be-route-pool-query`（`ROUTE_SQL_OWNERS` 空）＋ESLint `no-route-writes`＋`be-raw-sql`＋`src/test/routeWrites.test.ts` | 同上 |
| 請求輸入單一入口 | ESLint `route-input`（169 處例外）＋`dup-b2-input.guard.test.ts:35,67`＋`dupSweep.guard.test.ts:65`＋`jsonBodyDoor.guard.test.ts:36` | 留 ESLint 與 `jsonBodyDoor` |
| 「哪些事件算儲存」 | `dupSweep.guard.test.ts:52`（**死的**）＋`history.guard.test.ts:59` | 拿掉 `dupSweep` 那條 |
| 區塊 id 只一處產生 | `dupSweep.guard.test.ts:44`（**死的**）＋markdown `dup-b2-constants.guard.test.ts:80` | 同上 |
| 同步戳記觸發器「讓路」、`structure_log` 不外送、migration 「後者＝前者加一行」 | `stampedImport:55`＋`stampedMergeCallers:33`；`stampTablesServerSide:38`＋`stampedBundle:20-23`；`syncStampPut:18-36`＋`orderStampSet:20-25`＋`notAnEditFields:39-49` | 各組併成一支（都各自解析 SQL 檔） |
| 刪 actors／session 不得消失 | `sessionDeletes.guard.test.ts:150`＋`neverLeaves.guard.test.ts:83` | 併成一支 |
| 前端 `position: fixed`、z-index、十六進位顏色、`@media` 寬度 | `allowlist/css.ts:118`＋`ui-owners.guard.test.ts`＋`windowWidthDeps.ts:55`；`boardChrome.guard.test.ts:58-65`＋`dup-b2-ui.guard.test.ts:56-60,188-198`＋`allowlist.guard.test.ts:27-55` | 以 `allowlist/` 為主人，其餘拿掉或併入 |
| 平台全域與「只准一個檔」類（`maxTouchPoints`、sessionStorage、剪貼簿、page-hide、history/popstate、十六進位／SHA-256） | `ink.guard`、`interactionOwners`、`nav-ui`、`shared-helpers` 與 `allowlist/owners.ts` 至少 8 件重疊（子任務讀過） | 搬進 `fileRules.ts`，一份主人表、寫檔就擋 |
| 「只准主人」機制的五套規則表 | markdown 的 `ownership:91`、`dup-b2-constants:84`、`dup-b2-text:11`、`render-parity:63`、`crossPackage:16`；`site.guard:25` 與 `tasks-time:23` 手寫版 | 一個規則表檔＋一個測試檔 |
| `tasks-time`、`site`、`aiVendorNames`、`dup-b2-test-helpers` | 前端／後端／markdown（／site）各一份同名檔 | 同名同內容的併成跨套件一份（要看實際差異，推測） |
| 掃檔輔助 | 前端至少 8 檔自寫 `walk()`（`accountPrefs:15`、`browserApp:11`、`dialogFocus:14`、`editorSyntaxTree:16`、`e2eClientProtocol:12`、`history:14`、`answerDoor:24`…），`sources.ts` 已有共用 `sourceFiles` | 改用共用 |
| `parityList.guard.test.ts:12` 只確認 `ratchet.guard.test.ts:12` 認得一份檔；`trackedNodeModules.guard.test.ts:22` 重述 `:15` | | 併入 |
| 文件檢查 | `docs.guard`（跑 `check-md-links`）、`docs:covered`（守門通道）、`docsFreshness.guard` | 邏輯本來就在同一支腳本，只是被叫三次；未量成本，先不動 |
| 主題＋「被取代要連到新的」 | PR #2510 的新規則（見第 7 節） | |

## 3. 只掃程式文字、不測行為的守門

粗分（以附錄 A 的「怎麼擋」欄，我自己按關鍵字分的）：176 列中，**掃程式文字約 95**、測行為約 31、基準類約 20、語法樹約 9、其他約 20、lint 1。有負向對照的約 100、沒有的約 49、不適用約 27。

**本來就只能掃文字（要抓的是「又寫了一份」或「又用了某個名字」）**：「只准主人」類。測行為看不到別處是否又手寫一份。建議的方向不是改成測行為，而是**一律用語法樹（已有 `allowlist/detect.ts`）而不是正規式**，並要求每條規則有：(a) 負向對照樣本、(b) 「主人自己比得到」的檢查（`dupSweep` 就缺這個）、(c) 掃描名單不為空的斷言。

**可以改成測行為**（子任務讀過，我沒逐一驗證）：
- `accountPrefs.guard`：前後端 key 一致，可由後端匯出 `PREF_SCHEMAS`、前端匯出常數直接比對，不必用正規式切原始碼。
- `tagBraces.guard`：「各檔都呼叫 `isTagList`」可改成對各讀取器餵 `{ f(); }` 比輸出（`tagBraces.test.ts` 已有一部分）。
- `stickerFields.guard:42`：`:32` 已測行為，文字版可拿掉。
- `hover-with-pointer.guard:49-54`：只確認建置接上外掛，前五個已測行為。
- `aiSettingsPage`／`aiVendorNames`：字串資料部分已是測資料，原始碼部分只能掃。

**脆弱的文字掃描**（可能誤擋或漏擋）：`regionBoundary`（JSX 形狀正規式）、`narrowColumn`（靠縮排）、`sheetHeader:35`（遇到第一個 `/>` 提早收尾）、`inkPaper:15`（連註解裡的 `dark` 也擋）、`imeKeys:12`（函式裡有 `composing` 或 `keyCode` 就算過）。

**沒有負向對照、又是純文字掃描**（最先補的）：後端 `dupSweep`、`anchorFindBudget`、`serverSecret`、`aiRuntime`、`systemActor`、`stampTablesServerSide`、`syncStampPut`、`orderStampSet`；markdown 的 `crossPackage`、`site`；前端 `accountPrefs`、`aiSettingsPage`、`aiVendorNames`、`allowlist.guard`（它的對照在 `allowlistRules`）。

## 4. 可能已經沒用的

### 4.1 擋不到東西（已查證的標「已查證」）

- **`dupSweep.guard.test.ts:41,48,52`**：三條都永遠過（已查證 `:48`；`:41`、`:52` 子任務用 grep 確認零命中）。其餘 7 條規則的主人檔比得到。
- **`prOpenGate.guard.test.ts:149` 的 `git ls-files "packages/*/scripts"` 回 0 筆**（已查證）。要寫 `packages/*/scripts/` 或 `:(glob)`。實際保證其實是同檔 `:154-166` 在中文名稱暫存資料夾裡真的執行 hook 的測試。
- **`dismissStack.guard.test.ts:44-45`**：`App` 已不存在，被 `try/catch` 吞掉（已查證）；`appShell`、`browserApp`、`pagebook`、`data` 不在名單。
- **擋的東西在 `src` 已不存在**（子任務 grep 確認 0 筆，我沒逐一重驗）：`ink-shapes`（`PdfPageShapeSurface`、`colorId`）、`ink`（`loadPageDrawings`、`applyPageEdits`、`PageEditState`、`penShortcutRef`）、`lineWords`（`moduleLineWord`、`ALT_LINE_WORD`）、`paragraph-tools:16`（`paragraphFunctions.ts`）、`nav-ui:91`（`graphFocus.ts`）、`tasks-time:87`（`localDateId`）。它們還能擋「把已拿掉的東西又加回來」，但這種「防復活」守門是否值得留，要問擁有者。
- **空名單、對應測試對空物件什麼也不檢查**：`ui-owners:34,38,42`（`FIXED_KEPT`、`FIXED_NOTICES`、`FIXED_SELECTORS_KEPT`）、`input-font:107`、`sheet:34`；`BREAKPOINTS_PENDING`、`Z_PENDING`、`DEAD_CLASSES`、`PENDING2`（`fe-a` 報告）。`dup-b2-interaction-b.guard.test.ts:44-49` 的 `owners: []`，只擋一次早已完成的搬移。
- **「只守不會發生的事」**：`syncClasses:28`（`ds_` 表已被 migration 258 刪掉）、`singleWorkspaceHead`。
- **嚴格但空的清單不算失效**：`tasks-time.baseline.json`＝`{}`、後端 `module-entry-allowlist.json`＝`{}`、`ROUTE_SQL_OWNERS`＝[]，這些是「容許 0 筆」。

### 4.2 只在特定路徑、特定機器失效

| 位置 | 問題 | 狀態 |
|---|---|---|
| `packages/backend/scripts/drillInvariants.ts:478` | `import.meta.url === \`file://${process.argv[1]}\`` 在 `~/桌面/…` 不跑（還原演練不會執行） | 2026-12-14 已修（改用 `pathToFileURL`；守門的 pathspec 改成真的掃到 `packages/*/scripts`；`restore-drill.sh` 沒寫出快照就停下） |
| `packages/frontend/e2e/browser-app/notePages.mjs:33` | `new URL(…).pathname` 當檔案路徑給 Playwright | 未修；守門不掃 e2e（子任務讀過） |
| `scripts/wip.mjs:10`、`publishCheck.mjs:140`、`prCardLib.mjs:65` | 用 `endsWith(basename)` 判斷主程式 | 目前檔名是 ASCII，安全；同名別檔會被誤判為主程式（脆弱、不壞） |
| `scripts/checkEditedFile.mjs`、`browserNoGzFetch.mjs`、`prOpenGate.mjs` | 原本的 `file://` 比對 | 已在 2026-12-07 改成比對路徑 |
| `sidebarToggleReach.guard.test.ts:7`、`dismissStack`（經 `test/a11y/sourceFiles.ts:6`） | 用 `process.cwd()`，不在 `packages/frontend` 底下跑會失敗或掃空 | 前者會大聲失敗；後者推測 |
| `sources.ts` 的 `findUses`、後端 `blockRef.guard:24`、`browserFsShim:25` | 沒轉 Windows 的 `\`，例外清單在 Windows 不生效 | 只影響 Windows 開發者（推測） |
| `scripts/guard-lane.sh` 第 17 步（audit） | 需要 npm registry | 沙盒擋外連時會失敗（推測） |

### 4.3 過期的例外理由

「pending：有一張開著的 PR 正在改這個檔」這類理由沒有 PR 編號也沒有日期：`input-font:26-28`、`ui-owners:46,127-129,175`、`interactionOwners:35`、`dup-b2-input:30`、`dup-b2-responses:57`、`dup-b2-logic`／`dup-b2-ui`／`dup-owners` 的 `refactor/dates-unify`（2026-10-30）。`global.css` 重複的 `@keyframes spin`（:151、:295）與 `OverviewEditor.tsx` 三個 `setTimeout(… setUploadError(null))`（:540、553、565）至今還在。`dup.guard.test.ts:148` 的檔頭寫「GitHub Actions is off」，與現在的 CI 矛盾。`imeKeys.guard.test.ts:6` 指向不存在的 `e2e/fullstack/imeComposition.spec.ts`。

### 4.4 「從沒擋下過」

查不出（歷史壓成大 commit）。能從檔頭或訊息確定擋過真事的只有：`browserFsShim`（2026-12-08 補 `writeSync`）、`notAnEditFields`（migration 240 曾退回舊清單）、`orderStampSet`（2026-11-16 找到）、`nodeStoreOwnership`（兩次調基準）。**建議先加一個辦法**：守門失敗時在 CI 記一筆「哪個守門擋了哪個 PR」（例如沿用 `scripts/lib/testResultsReporter.mjs` 的逐測試結果），累積一個月就能回答這一題，而不是靠猜。

## 5. 只減不增的基準

數字是 2026-12-09 的 origin/main（我用 `git rev-list --before` 比對各日期的檔案；「粗算」是把檔內數字相加）。

| 基準 | 現況 | 最近有沒有在減 | 放寬過嗎 |
|---|---|---|---|
| `allowlist-baseline.json` | 27 條規則有項目、合計 1,396 處（`be-raw-sql` 763） | `be-raw-sql` 889 → 773 → 763（11-27→12-02→12-09）；`fe-css-*` 從約 3,900 處（11-27，含後來拿掉的規則）降到 257（12-02），之後沒再動；`fe-ts-*` 12-06 新增 109 | 整組新規則是 ratchet 允許的，不算放寬；但與 AGENTS.md 文字不符（見前） |
| `unused-code-baseline.json` | 1,291 筆（粗算） | 1,333（11-20）→ 1,319 → 1,317 → 1,291，持續緩降 | 無 |
| `dup-baseline.json` | 100 | 129 → 119 → 100，12-02 後沒再降 | 無 |
| `dup-names-baseline.json` | 99 | 118 → 102 → 102 → 99 | 無 |
| `dup-near-baseline.json` | 7 | 10 → 7（12-02 前），之後沒動 | 無 |
| `appearance-token-baseline.json` | 259 | 271（11-27）→ 259，12-02 後沒動 | 12-01 兩次「新增 token 名字」有附擁有者連結的 override |
| `tap-target-baseline.json` | 786（兩種尺寸各 12 組） | 812 → 786，12-02 後沒動 | 無 |
| `window-width-deps-baseline.json` | 384（粗算） | 404 → 395 → 385 → 384，緩降 | 無 |
| `textCut.baseline.json` | 123（粗算，87 檔） | **從 2026-11-16 起 0 次減少**（只有 1 個 commit） | 無 |
| `reviewHistoryComments.baseline.json` | 112（粗算，49 檔） | 119（12-02）→ 112 | 無 |
| `nodeKind.baseline.json` | 22 檔 | 只有 2 個 commit | 無 |
| `nodeStoreOwnership-baseline.json` | 11 項（`content_nodes.readers` 146） | 沒減 | **放寬過**：144 → 145 → 146（上一節） |
| `audit-baseline.json` | 99 筆公告（粗算） | 97（12-02）→ 99（12-09） | 12-04 `b4ee2ab2` 用 `ratchet-override` 接受 2 筆 DOMPurify 公告 |
| `ci-reach-baseline.json` | 23（粗算） | 24 → 23，12-02 後沒動 | 無 |
| `known-red-on-main.json` | 1 筆，到期 2026-12-18 | — | 已延期 1 次（上限 1 次） |
| `bench-budgets.json`、`parity-known-differences-baseline.json`（40）、`surface-baseline.json`（3）、`e2e/layout-audit/baseline.json`（7）、`e2e-selectors-baseline.json`（9 個死選擇器，各是一個永遠不會失敗的 e2e 檢查）、`licence-policy-baseline.json` | 稀少變動（1–4 個 commit） | 多數 2026-11-16～11-29 後沒動 | `bench-budgets` 11-23 `babed2b7` 加預算用過 override |
| 測試檔裡的 `ratchet:list` 例外陣列 | 153 處標記，約 30 個檔 | `moduleState.UNREGISTERED` 104 項（子任務重算：全是真違規） | — |

**`ratchet-override` 次數**：`git log origin/main -E --grep='^ratchet-override: '` 回 **39 個 commit**（合併 commit 會重複帶同一行，實際次數較少），日期 2026-11-15～12-06。**要求附擁有者連結是 2026-11-29 左右才進**（`32b375e3`、`34401bc0`）；那之前的約 25 個沒有這道關。12-01 到 12-06 的約 10 個大多寫「擁有者同意」，其中至少 3 個是「新增 token 名字／例外清單的擁有者同意連結」補上的。**我沒有逐個點開連結核對**，也分不出留言是不是擁有者本人寫的（腳本也分不出，AGENTS.md 已說審查員要核對）。

**基準不在 `ratchet:check` 範圍內的**：`dup-b2-ui.guard.test.ts:82-83,155` 的 31、35、38 是普通常數，沒有 `ratchet:list` 標記，`ratchet.mjs` 應該管不到（推測，沒讀 `ratchetLib` 的比對邏輯到這一層）。`window-width-deps-baseline.json` 是否被 `JSON_FILES` 規則涵蓋：檔名含 `baseline` 且在 `src/test/guards/`，所以**會**涵蓋（`ratchetLib.mjs` 的 `JSON_FILES`，已讀）。

## 6. 缺口

### 6.1 `mistakes/` 裡「還沒擋住的」現況

237 筆紀錄；「還沒擋住的」欄位：寫「無」6 筆、沒有這一欄 52 筆（多為較舊的格式或把內容寫在「機制」裡）、內文含「尚無機制」74 筆、寫「全部」2 筆、其餘有內容但不是「尚無機制」103 筆。**我沒有逐筆驗證現況**（175 筆有內容）；下面只列我實際對過 repo 的：

| 項目（紀錄日期） | 現況 |
|---|---|
| 靜態守門放在 `src/test/` 頂層，守門通道沒跑到（12-03 `15b06a34`） | **仍開著**：`importCycles.test.ts`、`sqlTextIdOrder.test.ts`、`schemaDrift.test.ts` 還在 `packages/backend/src/test/` 頂層，守門通道第 7 步只跑 `src/test/guards`；CI 後端 job 會跑到，開 PR 前不會 |
| 「從零跑 migration」與「載入 schema.sql」函式定義沒比對（12-01） | `schemaDrift.test.ts` 存在（名稱符合紀錄建議）；是否真比對函式定義沒讀 |
| 探針式 e2e 量了沒斷言（11-18） | 47 個 `zz*.spec.ts` 還在，其中 `zzAuditEditor`、`zzAuditLostResponse`、`zzAuditProbes` 仍有 `console.log`；**沒找到掃「印出卻沒 expect」的守門** |
| 守門只掃 `scripts/` 與 `packages/*/scripts` 的 `file://`（12-07） | 見 4.2：其中一個資料夾沒掃到，且 e2e 沒掃 |
| 已開著的 PR 再推送不經過開 PR 前守門（12-07） | 仍開著（hook 只擋 `gh pr create`／`ready`） |
| 守門訊息教人自己提高基準（12-01 `a607382a`） | `allowlistLib.mjs:86` 現在寫「請改用主人入口，不要記基準」；其他守門訊息沒逐一查 |
| 「只在特殊路徑才壞的入口」其他寫法（12-07） | 4.2 列出 |
| 其餘約 170 筆 | **未查**，建議由擁有者決定要不要一次性逐筆標「已解／仍開／不做」 |

### 6.2 新類別：產品程式寫死地區

**目前沒有守門**（`packages/*/src/test/guards`、`scripts/*.mjs`、ESLint 規則裡找不到 Taipei、緯度、時區寫死之類的檢查）。我對 `origin/main` 的非測試程式用 grep 找，**結果：寫死地區的「行為」0 處，資料表與註解 12 處左右**（grep 範圍：IANA 時區名、`Taipei`／`Taiwan`／`台北`／`臺灣`、`+08:00`、`UTC+8`、緯經度、`weather`／`geolocation`／`sunrise`／`天氣`）：

- 預設時區：後端 `localDay.ts:69` 是 `ONDEN_TIMEZONE`，沒設就 **UTC**，不是台北；前端 `workspaceTime.ts:23` 也加 `UTC`。
- **資料表**（合理，是「讓使用者選」的清單）：`workspaceTime.ts:39-52`（約 80 個城市的中文名，含台北）、`timeZoneCountries.ts:232`（`TW: "Asia/Taipei"` 這類國家→時區表）、`timeZoneAliases.ts:12`（台灣城市別名）、`markdown/calendar.ts:77-82`（IANA 舊名→新名）。
- **註解**提到台北／台灣：`localDay.ts:4`、`sync/bootstrap.ts:312`（「before 08:00 in Taipei」）、`settings/deviceCopy.ts:47`、`markdown/siteHead.ts:74`。
- **語言預設值**（產品選擇，依你的定義不算）：`exportZip.ts:599,606`、`routes/export.ts:19` 預設 `zh-TW`、`builtinSkills.ts:124`「Traditional Chinese (Taiwan)」。
- 緯度、經度、天氣、日出：**0 處**。
- 不在產品程式但相關：`scheduled.yml` 的「02:00 Taipei」註解、`scripts/persona/personas.tsv:69` 的時區測試者。
- **沒查到的**：英文以外的地名（高雄、新竹等）我只對 `台北|臺北|高雄|新竹|台灣大學|NTU` 與 `Taipei|Taiwan` 找過，沒做更廣的地名詞表；`packages/site` 與 `.astro` 只搜了含在 `packages/*/src` 內的；`docs/` 的範例不算。
- 所以「在 main 上有幾處」的答案是：**寫死的地區行為 0 處（grep 範圍內）**，要不要為這個類別加守門，取決於擁有者是否想防「未來出現」（見第 7、8 節）。如果要加，建議做成一份「允許出現地名的檔案」清單（上面那 3 個資料表檔），其他檔案不許出現 IANA 時區名字面值，放在 `allowlist/fileRules.ts`（寫檔即檢查）。

## 7. 建議（按價值排序，分批）

原則：不能放寬只減不增的清單；拿掉守門前，先寫出它擋的類別由誰接手。

| 批 | 做什麼 | 價值 | 估計大小 | 接手者／備註 |
|---|---|---|---|---|
| **1 修洞（先做）** | (a) `dupSweep` 三條死規則：修正規式並補「主人自己必須比得到」檢查＋負向對照，或確認別的守門接手後刪；(b) `prOpenGate.guard.test.ts:149` 的 pathspec 修正，並把 `drillInvariants.ts:478` 改成比對路徑，順便改 `notePages.mjs:33`；(c) `dismissStack` 的資料夾名單改成「由 `src/` 實際子資料夾推出」並去掉 `try/catch`（掃到 0 檔就失敗）；(d) AGENTS.md 的「已清零」一段與 `RATCHET_RULES` 對齊 | 高：目前是「以為有擋、其實沒擋」 | 約 1 個 PR、4–6 個檔；各自修前紅修後綠即可驗證 | (a) 的類別本來就由 `tagViews`、`newBlockId`、`bodyEventSql` 的主人處理；(d) 只改文件 |
| **2 通用的「主人自己比得到」＋「清單不為空」檢查** | 一個共用 helper（放 `sources.ts` 或各套件 helper），所有「只准主人」類守門用；它讓「規則悄悄失效」這一類（本次 4.1 大半）有一個機制 | 高：一個機制擋整類，符合「一類問題一個機制」 | 1 個 PR，新 helper ＋ 套到約 15 支 | 守門通道已有；不放寬任何清單 |
| **3 搬到更早的關卡** | 把與 `allowlist/owners.ts` 重疊的文字掃描（`interactionOwners`、`nav-ui`、`ink`、`shared-helpers`、`ui-owners` 的 `position:fixed`）併入 `allowlist/fileRules.ts`，因此進**寫檔即檢查**；把 `src/test/` 頂層的 3 個靜態守門搬進 `src/test/guards/`（或讓守門通道多跑一步） | 中高：agent 寫檔當下就看到，少一輪 CI | 2 個 PR；每個約 3–5 支守門併入 | 原守門刪除前，`fileRules` 規則要有等價的負向測試（沿用 `allowlistRules.guard`） |
| **4 合併重複** | 第 2 節表中標「併成一支」的：後端 `process.env`／`console`／`setInterval` 三處擋同一件事留兩處；`stamped*` 三組；markdown「只准主人」五套規則表；`sessionDeletes`＋`neverLeaves`；前端 `walk()` 改用 `sourceFiles` | 中：少讀少維護，不增加保護 | 3–4 個 PR，每個 2–5 支 | 合併前後的失敗案例要一樣（各併一次，拿掉規則時對應測試要變紅） |
| **5 改成測行為** | 第 3 節的 `accountPrefs`、`tagBraces`、`stickerFields`、`hover-with-pointer` 文字部分 | 中低：這幾支本來就不脆弱 | 1 個 PR | — |
| **6 拿掉擋已不存在東西的守門** | 第 4.1 清單（`ink-shapes`、`ink`、`lineWords`、`paragraph-tools`、`nav-ui:91`、`tasks-time:87`、`ui-owners` 空清單項目）：**先問擁有者**要不要保留「防復活」 | 低中：省維護，不省 CI 時間（各數百毫秒） | 1 個 PR | 若拿掉：「已刪除的名字又被加回」類別沒人接手（可由程式審查或 `unusedCode` 間接擋） |
| **7 加新守門** | (a)「印出卻沒 expect」的 e2e 掃描（11-18 缺口）；(b) 守門失敗記錄（第 4.4）；(c) 產品程式的 IANA 時區字面值只許在 3 個資料表檔（第 6.2，擁有者決定後）；(d) `dup-b2-ui` 的 31、35、38 補 `ratchet:list` 標記 | 中 | 各 0.5 個 PR | 只加不放寬 |
| **8 例外理由整理** | 4.3 的「open PR」理由改成連結或日期，過期的當場修或刪 | 低中 | 1 個 PR | 例外只減不增，這是減 |

## 8. 要先問擁有者的問題與沒能確認的事

**問題**

1. AGENTS.md 寫 `allowlist-baseline.json`「已清零、每條規則必須是空物件」，實際有 27 條規則、1,396 處在 `RATCHET_RULES` 列為只減不增。要改文字（承認這是現況），還是要排程清到 0？另外 `fe-ts-*` 13 條「先凍結今天的數量」的做法，與「新增規則時先清到 0」是否算你同意的例外？
2. 第 6 批：已不存在的東西的「防復活」守門，要留還是拿掉？
3. `nodeStoreOwnership` 的基準被放寬過兩次（144→146）；要不要改成「降低就必須同步降低基準」（現在降低不會失敗）？
4. 產品程式寫死地區要不要加守門？「語言預設值不算」我照辦；時區城市名稱的資料表我歸為「合理」，是否同意？
5. `drillInvariants.ts:478`、`notePages.mjs:33` 這兩處我是唯讀沒動；要在批 1 一起修嗎？
6. `ratchet-override` 的 39 個 commit（11-29 前沒有連結要求的約 25 個）要不要補查？
7. `.claude/settings.json` 的寫檔即檢查只含允許清單；要不要把更多「只准主人」類放進去（批 3），還是維持只有那一類？

**沒能確認**

- **耗時**：全部守門（vitest）都沒量到；沒有 `node_modules`，也不能裝（任務限唯讀）。建議在有依賴的機器上跑 `scripts/guard-lane.sh` 並讀它自己印的每一步秒數。
- **哪個守門真的擋過事**：歷史壓成大 commit，查不出。
- **mistakes 約 170 筆的現況**：沒逐筆查。
- **每日、每週 job 的內容**：只讀了 job 名稱與 timeout，沒逐項讀。
- **`~/.claude/hooks/*`**（合併閘門的本機掛鉤、派工前的 `wip-gate`）：不在 repo，沒看到。
- 子任務（共四個）逐檔表中標「看過」的 173 列、標「推測」的 3 列；我本人逐條重驗的只有第一節「先看這幾件」與 4.1 的前三項；其餘是子任務的讀取結果。
- 完整 origin/main 是 `700e3c1a`；PR #2510 在另一條分支（分支名 coediting-phase-2-cleanup），我沒檢出它的內容，只讀了它的說明。

## 9. PR #2510（issue #2509）與現有守門的關係

PR #2510 現況：開著、非草稿、25 個檔案。**只改文件與文件檢查器**（`scripts/check-md-links.mjs`、型別宣告、測試），把文件裡的規則變成守門，加兩條：(a) 「已被取代」的文件，狀態行至少要連到一份存在且現行的文件（只寫程式名稱不算）；(b) 同一個 `> 主題：<名稱>` 只能有一份現行文件，部分過時、提案、被取代的要寫「（以 [文件](路徑) 為準）」。規則文字寫進 `docs/agents/docs-freshness.md`。

與現有守門的關係（只讀了 PR 說明，沒檢出程式）：
- **不是新守門**：加在現有的 `check-md-links.mjs`，由 markdown 套件的 `docsFreshness.guard.test.ts`（目前 505 行的單一測試檔）涵蓋、守門通道第 1 步與 `docs.guard` 會跑。依 `docs-freshness.md` 的「一類問題一個機制」，沒有另開腳本。
- **補洞，不重複**：現有檢查看單一文件（連結、狀態行、程式引用、涵蓋）；新規則是第一個要對照**另一份文件**的檢查。
- **成本**：`check-md-links` 目前 11.3 秒，加規則後會略增（沒量）；它被叫三次（守門通道、`docs.guard`、`docs:covered`），建議在批 4 一起看要不要共用結果。
- **預防再出現**：PR 說明提到全庫跑新規則時抓到兩份舊文件（`distributed-sync.md` 狀態行只有 `ds_ops` 之類程式名稱、`views-as-modules.md` 只連提案），已一併修，所以這個類別有過一次真的「抓到東西」的證據。
- **需要擁有者確認**的 4 點在 PR 說明，與本報告無關。

## 附錄 A：逐檔表（176 列）

欄位由四份子報告的原表縮短而來（每格 ≤ 約 50 字）。「在哪裡跑」依各節標題。耗時一律未量。含少數輔助檔（`sources.ts`、`aiDirectWriteDoors.ts`）與 ESLint 規則列。

### 前端守門（`packages/frontend/src/test/guards/`）

在哪裡跑：守門通道＋CI 每次（前端完整 vitest）。耗時：全部「未量」（見第 8 節）。

| 檔名 | 擋哪一類 | 怎麼擋 | 負向對照 | 可改測行為？ | 看過/推測 |
|---|---|---|---|---|---|
| accountPrefs.guard.test.ts | 保存與偏好（帳號偏好範圍） | 掃程式文字 | 否（只有「掃得到 15 個以上」的非空檢查 :54… | 部分可：前後端 key 一致可改成匯出常數直接比對，不必用正規式切原始碼 | 看過 |
| agentsTables.guard.test.ts | 文件（AGENTS.md 表格不過期） | 其他（比對產生結果＋檢查檔名存在） | 是（:29-33 `withBlock` 自測） | 否：本來就是比對檔案內容 | 看過 |
| aiSettingsPage.guard.test.ts | 使用者介面文字（不出現 AI 廠商與模型名） | 掃程式文字 | 否（沒有餵違規樣本；只有「檔數 >15、字串數 >… | 可：字串部分已經是測資料；原始碼部分只能掃文字（英文 key 在原始碼裡） | 看過 |
| aiVendorNames.guard.test.ts | 使用者介面文字（AI 中立，不出現廠商名） | 掃程式文字（共用 `scripts/lib/vendorNames.mjs`） | 否（只有檔數 >300 的非空檢查 :22-24） | 部分可：zh-TW 部分是測資料；程式碼部分只能掃文字 | 看過 |
| allowlist.guard.test.ts | 平台全域／原生元素／樣式（允許清單） | 基準只減不增（呼叫 `checkRule`） | 否（負向對照在另一個檔 `allowlistRul… | 否：規則本質是掃文字／AST；改行為測不到「誰用了 window」 | 看過（基準數字用 python 讀… |
| allowlistBoundaries.guard.test.ts | 程式分層（import 邊界） | lint 規則（跑 ESLint boundaries）＋基準只減不增 | 是（:37-75 用虛擬檔證明違規會被抓、`esl… | 否：本來就是 lint | 看過 |
| allowlistRules.guard.test.ts | 平台全域／原生元素／樣式（偵測器自測） | 其他（自測；74 個 `it`） | 是（這個檔就是負向對照） | 否 | 部分看過（中段推測） |
| appShell.guard.test.ts | 建置與外殼（`<head>` 單一來源） | 掃程式文字＋部分測行為（呼叫 `viewportContent`、`renderAppHe… | 是（:12 的 `HAND_WRITTEN` 正規… | 部分可：HTML 內容那三條可改成真的跑 build 後讀輸出 | 看過 |
| appStoreSurface.guard.test.ts | 共用程式碼（window 事件名稱數量） | 基準只減不增（`checkSurface`） | 部分（:21-24 確認偵測器仍找得到兩個已知名稱） | 否 | 看過 |
| appearanceTokens.guard.test.ts | 樣式與顏色（token 集合不增） | 基準只減不增＋文件比對 | 是（:36-50 四個自測） | 否 | 看過 |
| browserAliases.guard.test.ts | 建置與外殼（瀏覽器版 alias 表） | 測行為（真的檢查檔案存在、版本一致） | 是（:55-83 故意弄壞 alias 的小樹） | 不適用：已是測行為 | 部分看過（:1-30、30-90） |
| browserApp.guard.test.ts | 建置與外殼（瀏覽器版不進一般 build） | 掃程式文字 | 否 | 部分可：「一般 build 不載入瀏覽器版」可改成 build 後比對 bundle 內容，`check-bo… | 部分看過（:1-25 與 :26-… |
| browserNoGz.guard.test.ts | 建置與外殼（Android 殼不能抓 .gz） | 測行為（用小資料夾跑 `findFetchedGzFiles`） | 是（:26-32 兩個違規樣本） | 不適用 | 看過 |
| browserRelease.guard.test.ts | 發布前掃描（金鑰、內網位址、機器路徑不外流） | 測行為（真的跑 `scanText`/`scanFolder`/`deploy`） | 是（:26-36 各類違規樣本、:101-106 … | 不適用 | 看過 |
| changes.guard.test.ts | 使用者介面文字（`changes/*.md` 不含技術字、日期不在未來） | 測行為（解析每個檔、比對日期） | 是（:22-23 日期自測；技術字正規式沒有獨立負… | 不適用 | 看過 |
| changesCheck.guard.test.ts | 文件／交付紀律（改使用者可見程式要加 changes） | 測行為（`checkChanges`） | 是 | 不適用 | 看過 |
| checkEditedFile.guard.test.ts | 寫檔即檢查（hook 本身） | 測行為（含真的 spawn 一個 node 行程 :91-99） | 是（:19-34 違規樣本） | 不適用 | 看過 |
| color-swatches.guard.test.ts | 共用程式碼（色票只有一個畫法） | 掃程式文字 | 否 | 可：可以改成渲染元件，斷言畫面上用的是 `ColorSwatchRow` | 看過 |
| createList.guard.test.ts | 功能模組邊界（建立清單只有內建種類） | 部分測行為（比對 `BUILTIN_CREATE_KINDS`、`MODULES`）＋掃程… | 否 | 部分可：第 1、3 項已是測資料；第 2 項（`createEntry` 字串）可改成型別 | 看過 |
| dataEntryCycle.guard.test.ts | 程式分層（資料層入口不循環） | 測行為（用 TypeScript 語法樹建 import 圖 `cyclesThrough… | 是（:40-64 import 讀取器自測） | 不適用：已讀語法樹 | 看過 |
| dialogFocus.guard.test.ts | 無障礙與焦點（對話框焦點） | 掃程式文字＋基準只減不增 | 否（沒有違規樣本；有「過期例外」檢查 :58、:7… | 可：「對話框開啟後焦點在主要輸入框」本身已由 `test/dialogInitialFocus.test.ts… | 看過 |
| dismissStack.guard.test.ts | 無障礙與焦點（Esc／返回鍵走同一個堆疊） | 掃程式文字＋基準只減不增（3 個 `ratchet:list`） | 否 | 可（部分）：Back 鍵行為可用元件測試（按 Esc 後只關最上層）取代；「只有堆疊建立 CloseWatch… | 看過 |
| dup-b2-interaction-a.guard.test.ts | 共用程式碼（5 項瀏覽器工作各有一個主人） | 掃程式文字（允許清單） | 是（:70-73 每條規則自測） | 否：本質是「誰可以碰這個瀏覽器 API」；其中一部分已與 `allowlist` 的「平台全域」規則重複 | 看過 |
| dup-b2-interaction-b.guard.test.ts | 共用程式碼（長按、震動、指標捕捉、ResizeObserver、自動儲存計時） | 掃程式文字（允許清單，`reasons`／`temporary` 只減不增） | 是（:130-133） | 否：同上 | 看過 |
| dup-b2-logic.guard.test.ts | 共用程式碼＋日期／權限（今天、白板判斷、父層走訪、複數、uuid、capabi… | 掃程式文字（允許清單；`PLURAL_SUFFIX_BASELINE` 基準只減不增） | 是（每段末尾「the checks fire on… | 部分可：#12 權限那兩條可改成測行為（對 `useIsOwner` 行為），其餘（`getHours(`、`… | 看過 |
| dup-b2-test-helpers.guard.test.ts | 重複程式（e2e 輔助只有一個入口） | 掃程式文字 | 是（:44-50） | 否 | 看過 |
| dup-b2-text.guard.test.ts | 共用程式碼（`MarkdownRenderer` 與 `<mark>` 只走指… | 掃程式文字（允許清單，例外只減不增） | 部分（:16-22 自測允許清單機制；:43-47… | 否 | 看過 |
| dup-b2-ui.guard.test.ts | 樣式與顏色（斷點、空狀態、關閉鈕、focus ring、z-index、chi… | 基準只減不增＋掃程式文字（CSS 與 TSX） | 是（每段「self-check」） | 否：CSS 規則只能掃文字；部分（對比度、focus ring 可見）可由 `layout:audit` 瀏覽… | 看過 |
| dup-b2-wording.guard.test.ts | 使用者介面文字（固定用語：需要連線、已複製、字數上限、AI） | 掃程式文字（對 `ZH_TW` 字典是測資料） | 是（:31-33 只有 B3 有自測；B4/B6/… | 部分可：字典部分已是測資料；`t("Copied to clipboard")` 這種呼叫端字串只能掃文字 | 看過 |
| dup-owners.guard.test.ts | 共用程式碼（空白標題、子節點排序、標題過濾、標籤判斷、`#` 去除） | 掃程式文字（允許清單，`PENDING` 只減不增） | 是（每段「catches a hand-writt… | 否 | 看過 |
| dup.guard.test.ts | 重複程式（逐字／同名匯出／近似重複） | 基準只減不增（呼叫 `scripts/dupLib.mjs`、`dupNearLib.mj… | 是（:177-225 型別與名稱掃描器自測；:27… | 不適用 | 看過 |
| e2e-selectors-baseline.json | 測試健康（e2e 腳本找已不存在的 class） | 基準只減不增 | 不適用（資料檔） | 不適用 | 看過 |
| e2eClientProtocol.guard.test.ts | 同步與版本相容（e2e 腳本不手寫 client protocol 數字） | 掃程式文字 | 否 | 可：可改成讓腳本一律從 `sharedContract` 匯入，再靠型別／執行就會失敗；或在 e2e 起跑時比… | 看過 |
| e2eOfflineReady.guard.test.ts | 測試健康（離線 e2e 先等 offline-ready） | 掃程式文字＋基準只減不增（`NOT_YET_WAITING` 19 項） | 是（:40-44） | 否：e2e 規格內容只能掃 | 看過 |
| e2eSelectors.guard.test.ts | 測試健康（e2e 找不到的選擇器） | 基準只減不增 | 是（:27-38 讀取器自測） | 不適用 | 看過 |
| e2eSelectors.ts | （輔助檔，給上面使用） | — | — | — | 看過 |
| editorSyntaxTree.guard.test.ts | 編輯器（只有一處呼叫 `ensureSyntaxTree`） | 掃程式文字 | 是（:32-37 負向對照，含註解不算） | 否：問題是「誰呼叫了某函式」 | 看過 |
| editorUserEdit.guard.test.ts | 編輯器（使用者編輯要帶 scrollIntoView） | 掃程式文字（括號配對切出 `.dispatch(` 引數） | 是（:44-47） | 可：可改成元件測試——在 jsdom 模擬 Enter 後確認 `scrollIntoView` 效果被送出 | 看過 |
| entrypointsCatalog.guard.test.ts | 文件（共用入口清單與程式一致） | 測行為（讀 catalog、用 TypeScript 編譯範例程式） | 是（:62-73 檔案不存在、匯出缺少會失敗） | 不適用 | 看過 |
| everyJournalAtTheDoor.guard.test.ts | 保存與離線（編輯日誌都要由 storeOps 處理） | 掃程式文字 | 否 | 可：可改成真的在 `storeOps` 對每種日誌餵一筆伺服器資料，確認未回覆欄位不被覆蓋（行為測試），文字比… | 看過 |
| fieldDraft.guard.test.ts | 保存與離線（失焦存檔的輸入框離開頁面也要存） | 掃程式文字（用 TypeScript 語法樹找 `onBlur`）＋基準只減不增 | 是（:66-70） | 部分可：「頁面隱藏時存檔」可用元件測試模擬 `pagehide`（行為） | 看過 |
| fileIntake.guard.test.ts | 共用程式碼（檔案種類 → 筆記，只有 `lib/fileIntake` 決定） | 掃程式文字 | 否 | 部分可：行為測試已在 `fileIntake` 自己的測試（推測，未讀） | 看過 |
| allowlist/（css.ts、cssFiles.ts、detect.ts、fileRul… | （輔助：允許清單的偵測器與主人表） | — | — | — | 推測（只確認檔案存在） |
| hover-with-pointer.guard.test.ts | 樣式：觸控螢幕 hover 殘留 | 測行為（餵 postcss 外掛樣本，:18-47）＋一個掃文字（:49-54 讀 `as… | 有（:45-46 前後對照） | 前五個已是測行為。:49-54 只是確認「建置有接上外掛」，可改成跑一次 build 後讀 `check-ap… | 看過 |
| importGraph.ts | （輔助檔，非守門）匯入圖、找循環 | 輔助 | — | — | 看過 |
| infoPanelTestImports.guard.test.ts | 測試穩定（資訊面板測試載入殘留） | 掃程式文字：`readdirSync(TESTS)` 只掃 `src/test/` 這一層… | 否 | 否：它管的是測試檔的樣子 | 看過 |
| ink-shapes.guard.test.ts | 重複程式（手寫形狀、墨水顏色只有一個擁有者） | 掃程式文字（`findUses`/`readFileSync`+`toMatch`） | 否（沒有自我測試） | 否（owner 規則）；:20-23 的 `toMatch` 鎖死一整行程式碼寫法，改名就壞，偏脆 | 看過 |
| ink.guard.test.ts | 重複程式（手寫／PDF／媒體整併） | 掃程式文字 | 否 | 否（owner 規則）。:77-83 「mediaInsert 的每個匯出都被非測試程式用到」是死碼檢查，工具… | 看過 |
| inkPaper.guard.test.ts | 樣式（紙永遠白，不隨深色主題反轉） | 混合：:35-37 測行為（`themedStrokeColor`）；其餘掃文字 | 有（:31-36 對照） | 文字部分：:15 禁止出現字 `\bdark\b`，檔裡出現英文單字 dark（含註解）就失敗，反而過嚴；真正… | 看過 |
| inkToolState.guard.test.ts | 重複程式（筆工具狀態只在 useInkPen） | 掃程式文字 | 有（:16-23，含「白名單非空」和正負樣本，是這… | 否（owner 規則）；可改成 ESLint `no-restricted-syntax` | 看過 |
| input-font.guard.test.ts | 樣式（手機輸入框字級不得低於 16px） | 掃 CSS 文字＋解析 TSX 的 className＋基準只減不增（`EXCEPTION… | 有（:144-161） | 要看實機才算數；已有 `layout-audit`/`style-census` 量位置。這支只能掃文字（受 … | 看過 |
| lineWords.guard.test.ts | 重複程式（任務行用字由伺服器決定） | 掃程式文字 | 否 | 否；舊名 `moduleLineWord`、`ALT_LINE_WORD`、`lineWord` 在 src … | 看過 |
| moduleState.guard.test.ts | 狀態清理（模組層狀態要登記清除，否則測試互相污染） | 掃程式文字＋只減不增清單（`UNREGISTERED`，104 項，:16-121） | 否（沒有自我測試，正規式 :126 沒有樣本） | 部分可：test/setup.ts 在每次測試後會清登記的狀態，可以改成「執行時讀登記表」；但「沒登記的狀態」… | 看過（重算過） |
| narrowColumn.guard.test.ts | 樣式（窄欄版面：分頁條、面板樣式隨元件、容器查詢） | 掃 CSS／TSX 文字 | 否 | 版面問題原本就該量位置：註解 :7 自己說「量的版本是 `e2e/browser-app/tabletView… | 看過 |
| note-pages.guard.test.ts | 重複程式（筆記頁面 key、頁面清單、PDF 開啟） | 掃程式文字 | 否 | 否（owner 規則） | 看過 |
| noteSearch.guard.test.ts | 重複程式（搜尋筆記只有一個入口） | 掃程式文字 | 否 | 否；可併入 allowlist 規則 | 看過 |
| page-images.guard.test.ts | 重複程式（頁面圖片寫入／畫圖層／上傳只有一處） | 掃程式文字 | 否 | 否 | 看過 |
| page-text.guard.test.ts | 重複程式（頁面文字框） | 掃程式文字 | 否 | 否 | 看過 |
| paragraph-tools.guard.test.ts | 重複程式／產品決定（段落工具單一清單、不要「這段」按鈕） | 混合：:26-33 測行為（import 真的 `BAR_TOOLS`）；其餘掃文字 | 有（:27-32 對真資料斷言） | 文字部分（:16-23）可併入 tag-function-catalog | 看過 |
| prOpenGate.guard.test.ts | 流程（開 PR 前先跑守門；寫檔 hook 路徑問題） | 測行為（把 hook 當程式餵 JSON，:28-142）；:148-153 掃程式文字；… | 有（大量） | 已是測行為。:148-153 的 file:// 掃文字有 :154-166 的實測互補 | 看過 |
| regionBoundary.guard.test.ts | 錯誤處理（錯誤邊界要包住每個模組畫面） | 掃程式文字（靠正規式比對 JSX 形狀，:19、:24-25、:30、:34） | 否 | 可：渲染這幾個元件並丟例外，確認只有那一區壞掉（行為）。目前形狀比對很脆，JSX 換行、加屬性就失敗 | 看過 |
| rootTouchRule.ts | （輔助檔）觸控根規則的常數與解析 | 輔助 | — | — | 看過 |
| runtimeFiles.guard.test.ts | 建置（執行時載入的檔案要在每個 build 裡） | 混合：求值 vite 設定的外掛（:65-70，行為）＋掃文字（:55-61、:135） | 有（:104-110 防空掃描；:123-131 … | 已盡量用設定求值；其餘只能掃 | 看過 |
| settingsPageSize.guard.test.ts | 樣式（設定視窗尺寸只由外框決定） | 掃 CSS 文字 | 否 | 要量位置才算數，layout-audit 可接手 | 看過 |
| shared-helpers.guard.test.ts | 重複程式（updated_at 排序、下載、hex/SHA、clamp01、月… | 掃程式文字 | 否 | 否（owner 規則）；:66-74 掃 `draftActions.ts` 的字串型態，偏脆 | 看過 |
| sheet.guard.test.ts | 樣式（底部面板只有一個元件） | 掃 CSS 文字 | 有（:49-55） | 否；實機才準 | 看過 |
| sheetHeader.guard.test.ts | 重複程式（`<CloseButton` 只在標準標頭用） | 掃程式文字＋只減不增 `CLOSE_BUTTON_KEPT`（4 項，:13-18） | 否 | 否 | 看過 |
| sidebarToggleReach.guard.test.ts | 樣式（側欄 ▸ 觸控範圍只有一條規則） | 掃 CSS 文字 | 否 | 否 | 看過 |
| sources.ts | （輔助檔）讀檔快取、`sourceFiles`、`codeLines`、`fi… | 輔助 | — | — | 看過 |
| sourcesCache.guard.test.ts | 測試工具自己（快取不能給過期內容） | 測行為 | 有 | 已是測行為 | 看過 |
| springOpen.guard.test.ts | 重複程式（spring-open 計時器） | 掃程式文字 | 否 | 否 | 看過 |
| tag-function-catalog.guard.test.ts | 登記完整（模組標籤要有功能與範例） | 測行為（import 真的 `MODULES`、`FUNCTION_EXAMPLES`） | 有（對真實資料斷言兩個方向） | 已是測行為 | 看過 |
| tapAreaOneRule.guard.test.ts | 樣式／觸控（隱形點擊區由一條規則擺位置） | 掃 CSS＋TSX 文字（自己寫 `rulesOf`，:14） | 有（:64-67 「確認有找到東西」） | 量位置才準（2026-11-15 在平板量到的問題）。layout-audit 可接手 | 看過 |
| tapDelay.guard.test.ts | 樣式／觸控（根的 touch-action） | 掃 CSS 文字 | 有（:26 檢查沒有被改回去） | 註解 :8 說行為由 `e2e/browser-app/noPageZoom.mjs` 量（在）。文字版是便宜… | 看過 |
| tapDelayEntries.guard.test.ts | 樣式／觸控（每個頁面入口都載入 global.css） | 掃程式文字＋兩個 `it.fails`（:42、:45） | 有（`it.fails` 是反向保證，只要有人補上… | 否 | 看過 |
| tapTargetBaseline.guard.test.ts | 樣式／觸控（點擊目標 44px 基準） | 基準只減不增＋測比較函式行為 | 有（:30-51） | 已是行為（比較函式）。真正的量測要瀏覽器、手動跑（:3-4），所以**實際的「點擊目標變多」沒有任何自動關卡擋… | 看過 |
| text-compare.guard.test.ts | 重複程式（版本比較只用 `@codemirror/merge`） | 掃 import | 否 | 否；是依賴管理題，也可用 ESLint `no-restricted-imports` | 看過 |
| ui-owners.guard.test.ts | 重複程式／樣式（`position: fixed`、`role="switch… | 掃程式文字＋四份例外清單（`FIXED_KEPT`、`FIXED_NOTICES`、`FI… | 有（:18-24、:89-99、:113-119、… | 否 | 看過 |
| windowWidthDeps.ts | （輔助檔）數「跟視窗走」的次數 | 輔助 | — | — | 看過 |
| window-width-deps-baseline.json | 基準（17 組 × 4 種，只減不增） | 基準 | — | — | 推測 |
| windowWidthDeps.guard.test.ts | 樣式／版面（版面依賴視窗寬度的次數只減不增） | 基準只減不增（:19-26 兩向都檢查，會要求把基準往下調） | 否（但 :24-27 「基準不得高於現況」就是反向… | 它是統計文字出現次數，沒辦法改成行為 | 看過 |
| allowlist/owners.ts | 資料：誰可以用平台全域／原生元素／顏色資料 | 資料（驅動 allowlist 規則）；`// ratchet:list` 標記 10 組 | — | — | 看過 |
| allowlist/cssFiles.ts | （輔助檔）列出所有 .css | 輔助 | — | — | 看過 |
| allowlist/css.ts | 樣式規則偵測器（19 種：顏色、圓角、陰影、z-index…） | 掃 CSS（postcss 語法樹）；規則只減不增（基準已清零，嚴格模式） | 有（在 `allowlistRules.guard… | 無法改成行為（是設計紀律） | 看過 |
| allowlist/detect.ts | TS 偵測器（平台全域、原生元素、搜尋框、store 直接讀寫、鍵盤狀態…） | 掃程式文字（語法樹，不是正規式）；402 行 | 有（在 `allowlistRules.guard… | 無法（是設計紀律）。語法樹比正規式穩，是這批裡最可靠的做法 | 部分看過 |
| allowlist/fileRules.ts | 規則集中（寫檔 hook 與守門測試共用） | 掃程式文字；單檔入口 `frontendViolations` | 有（見 `checkEditedFile.guar… | — | 看過 |

### 後端守門（`packages/backend/src/test/guards/`）與後端 ESLint 規則

在哪裡跑：守門通道（無資料庫輪）＋CI 每次；ESLint 規則在後端 lint。耗時：全部「未量」（見第 8 節）。

| 檔名 | 擋哪一類 | 怎麼擋 | 負向對照 | 可改測行為？ | 看過/推測 |
|---|---|---|---|---|---|
| aiAnswererToolNames.guard.test.ts | AI 邊界 | 測行為（比對兩份清單） | 否（清單不等就紅，等同自帶對照） | 不是文字掃描，已是行為 | 看過（全） |
| aiDirectWriteDoors.ts（輔助） | AI 邊界 | 基準只減不增（`ratchet:list ai-direct-write-doors`） | 見整合測試（我沒讀） | 不適用 | 看過（全）；整合測試部分推測 |
| aiRuntime.guard.test.ts | AI 邊界／祕密 | 掃程式文字 | 否（沒有「違規會被抓」的假檔；靠清單完全相等） | 部分可：「suggest 工作階段不能直接寫」已有行為測試的話可取代 :44；「金鑰只在 api/ 讀」只能掃… | 看過（全） |
| aiVendorNames.guard.test.ts | AI 邊界／文案 | 掃程式文字（共用 `scripts/lib/vendorNames.mjs`） | 有（:16-20 證明協定資料夾真的有名字、檔數 … | 否：要擋的是文字本身 | 看過（全） |
| allowlist.guard.test.ts | 分層／平台全域（process.env、console、setInterval… | 允許清單＋基準只減不增（`scripts/allowlist-baseline.json`） | 有（`allowlistRules.guard.t… | 否：原始碼規則；但「偵測器」已用語法樹做（`detect.ts`），比純 regex 好 | 看過（全） |
| allowlistRules.guard.test.ts | 同上（測偵測器本身） | 測行為（餵假程式碼） | 有（整檔就是正反例） | 已是測行為 | 看過（全） |
| anchorFindBudget.guard.test.ts | 同步／效能 | 掃程式文字 | 否 | 否：它是「誰用了這個名字」，行為由別的量測守（檔頭提到） | 看過（全） |
| backgroundWriters.guard.test.ts | 事件與交易（背景寫入／關池） | 掃程式文字＋例外清單（13 項，檔內 `ratchet:list backgroundWr… | 否（無假檔；靠例外表「不得過期」反向守） | 否：要找「誰開了計時器」只能掃 import／呼叫；可改成語法樹但價值小 | 看過（全） |
| backupCoverage.guard.test.ts | 備份 | 資料表對照（讀 schema.generated）＋基準只減不增（11 個缺口） | 有（缺表會紅；缺口清單必須等於實際） | 已接近測行為（讀 schema），不是原始碼文字；但它只證明「有登記」不證明「真的備到」→ 真的備到要靠還原演… | 看過（全） |
| blockRef.guard.test.ts | 重複程式（區塊連結規則一處決定） | 掃程式文字（跨 markdown／backend／frontend 三套件，逐行排除註解） | 否 | 部分：「兩條寫入路徑都維持索引」可改成整合測試（改內文後 `note_block_refs` 有更新）；其餘只… | 看過（全） |
| bodyAnchors.guard.test.ts | 同步／內文寫入 | 掃程式文字＋清單 | 有（:66-83 偵測器正反例） | 部分可：「改內文後錨點會跟著搬」是行為，應有整合測試覆蓋；表清單那條已是讀資料 | 看過（全） |
| browserFsShim.guard.test.ts | 可攜性（瀏覽器版） | 測行為（import 殼並比對名稱） | 否（但 2026-12-08 剛因它補了 `wri… | 已是行為（比對匯出） | 看過（全） |
| conflictRule.guard.test.ts | 同步（衝突規則） | 測行為（讀 `UNIT_SOURCES` 資料） | 有 | 已是資料比對 | 看過（全） |
| dbTypes.guard.test.ts | 資料庫型別 | 測行為（真的重新產生並比對） | 否（但本身就是「過期必紅」） | 已是行為 | 看過（全） |
| dup-b2-infra.guard.test.ts | 重複程式／平台全域 | 掃程式文字＋例外 json | 有（:57-60 planted copy） | 否（原始碼規則） | 看過（部分，前 65 行） |
| dup-b2-input.guard.test.ts | 重複程式／請求輸入 | 掃程式文字＋「待搬」清單（4 組 `ratchet:list`：uuid-param-pe… | 有（:97-106 假檔） | 否 | 看過（部分） |
| dup-b2-responses.guard.test.ts | 重複程式／錯誤回應與權限回絕 | 掃程式文字＋例外（`R4_EXCEPTIONS` 7 項、`R7_BASELINE`） | 有（「finds a planted copy」） | 否 | 看過（部分） |
| dup-b2-test-helpers.guard.test.ts | 重複程式／測試資料庫安全 | 掃程式文字（含 `scripts/`、後端 src） | 有（:58-62） | 否 | 看過（部分） |
| dupPatterns.guard.test.ts | 重複程式／權限（async 判斷漏 await）、LIKE 跳脫、下載標頭、4… | 掃程式文字（部分用括號配對） | 有（每條都有 self-check：:112、:1… | R1 可改：用 TypeScript 語法樹 + 型別（`no-floating-promises`／`no-… | 看過（部分） |
| freshProof.guard.test.ts | 權限／身分（新鮮證明票券） | 掃程式文字 | 推測有（檔內有 3 個斷言，未細讀是否含負例） | 否 | 看過（檔頭＋測試名） |
| functionRefs.guard.test.ts | 重複程式／標籤功能來源 | 掃程式文字＋基準只減不增（`FUNCTION_LEGACY_READS`） | 否 | 否 | 看過（檔頭＋測試名） |
| history.guard.test.ts | 重複程式（歷史規則） | 掃程式文字＋例外 | 有（:93-99 planted copy） | :69 的「無循環相依」可換成專用循環偵測（`madge`／ESLint `import/no-cycle`） | 看過（檔頭＋測試名） |
| jsonBodyDoor.guard.test.ts | 請求輸入（重複鍵 body） | 掃程式文字 | 有 | 可：改成送一個重複鍵 body 看是否 400（行為測試，若已有就可拿掉這個） | 看過（檔頭＋測試名） |
| neverLeaves.guard.test.ts | 同步（資料不離開節點） | 掃 migration／schema 文字＋讀資料 | 有（檔頭宣稱；:93） | 觸發器那條已有整合測試（`sessionActorKept.integration.test.ts`，需 DB… | 看過（檔頭＋測試名） |
| nodeStoreOwnership.guard.test.ts ＋ nodeStoreOwn… | 重複程式／節點資料表擁有權 | 基準只減不增（11 個計數） | 否（計數器） | 否（計數） | 看過（檔頭＋測試名＋baselin… |
| notAnEditFields.guard.test.ts | 同步／migration 一致性 | 掃 migration 文字（讀檔，不連 DB） | 有 | 已有整合測試 `stampedBundle.integration.test.ts` 比對真資料庫；這是無 D… | 看過（檔頭＋測試名） |
| orderKeyWriters.guard.test.ts | 重複程式／排序 | 掃程式文字＋清單（`ORDER_KEY_WRITERS`） | 有（:62 pattern 測試） | 否 | 看過（檔頭＋測試名＋regex） |
| orderStampSet.guard.test.ts | 同步／migration 一致性 | 掃 migration 文字 | 否 | 否（比對兩份 SQL 文字，無法改成行為；行為由整合測試比兩個資料庫 digest） | 看過（檔頭＋測試名） |
| personalReads.guard.test.ts | 權限（個人資料讀取歸屬） | 語法樹（逐函式）＋清單（`PERSONAL_READERS`、`PERSONAL_HELP… | 有（:167-190 self-test 4 個） | 已是語法樹 | 看過（檔頭＋測試名） |
| portableBackend.guard.test.ts | 可攜性（桌面／瀏覽器版） | 掃程式文字 | 推測否 | 部分：「app.ts 不 listen」可改為「import app 不開 port」的行為測試 | 看過（檔頭＋測試名） |
| publishSnapshotReads.guard.test.ts | 重複程式（發布快照讀取） | 掃程式文字＋兩組基準 | 否 | 否 | 看過（檔頭＋測試名） |
| receiveMintsNoVersion.guard.test.ts | 同步（收包不得自造版本） | 語法樹（`ts.preProcessFile` 走 import 圖） | 有 | 已是 import 圖分析，不改 | 看過（檔頭＋測試名） |
| restoreRenewsNodeId.guard.test.ts | 備份／還原＋同步 | 掃 shell、SQL、migration 文字；會呼叫 `scripts/lib/ren… | 有（:117） | 前兩條已有 `restore-drill.sh` 做真還原；掃 shell 文字是便宜的第一層。可保留 | 看過（檔頭＋測試名） |
| routeInput.guard.test.ts | 請求輸入（測 ESLint 規則） | 測行為（用 ESLint `RuleTester` 風格的案例）＋基準 json（`esl… | 有 | 已是行為 | 看過（檔頭＋測試名） |
| runtimePackages.guard.test.ts | 打包／部署 | 讀設定檔（`docker/runtime-packages.json`、`Dockerfi… | 否 | 已接近行為（讀設定）；真正驗證要 `docker build`／桌面打包 | 看過（檔頭＋測試名） |
| scopedSyncSlug.guard.test.ts | 同步 | 讀資料 | 否 | 已是讀資料 | 看過（檔頭＋測試名） |
| serverSecret.guard.test.ts | 祕密／AI 邊界 | 掃程式文字 | 推測否 | 否 | 看過（檔頭＋測試名） |
| sessionDeletes.guard.test.ts | 權限（暫時 session 不得刪不可復原的東西） | 語法樹逐函式＋清單（`session-deletes-unguarded`） | 有 | 已是語法樹；行為由 session 整合測試（檔頭） | 看過（檔頭＋測試名） |
| shownBodyNeverTravels.guard.test.ts | 同步（衍生資料不外送） | 掃程式文字＋清單（`SHOWN_BODY_TABLE_READERS`、`STORED_B… | 有 | 否 | 看過（檔頭＋測試名） |
| singleWorkspaceHead.guard.test.ts | 同步（前提釘住） | 掃程式文字 | 否 | 可：行為上「兩個 workspace 的 head」現在不存在；這條是前提釘住，未來多工作區時才變紅 | 看過（檔頭＋測試名） |
| site.guard.test.ts | 重複程式（圖片抓取規則） | 掃程式文字＋例外 | 推測否 | 否 | 看過（檔頭＋測試名） |
| snapshotLimitedScope.guard.test.ts | 權限（快照僅限擁有者） | 語法樹／掃文字 | 有 | 否 | 看過（檔頭＋測試名） |
| spaceSealing.guard.test.ts | 權限／加密預留 | 掃程式文字＋基準（`SPACE_SEALING_READERS`） | 有 | 否 | 看過（檔頭＋測試名） |
| stampTablesServerSide.guard.test.ts | 同步（戳記表留在伺服器） | 掃程式文字＋檔案清單 | 推測否 | 否 | 看過（檔頭＋測試名） |
| stampedBundle.guard.test.ts | 同步 | 掃程式文字 | 推測否 | 「合併 SQL 不以文字比 key」（:47，提到效能：二次方）應由效能預算守門（`bench`）接手，文字守… | 看過（檔頭＋測試名） |
| stampedEndingReach.guard.test.ts | 測試品質（收包測試的包裝不得漏） | 讀 export 清單＋測試檔 | 有（:54 keysNamingNothing） | 已是行為（動態 import 取 export） | 看過（檔頭＋測試名） |
| stampedImport.guard.test.ts | 同步／權限（快照匯入入口） | 掃程式文字＋4 組清單（`STAMPED_IMPORT_CALLERS`、`STAND_A… | 有 | 否 | 看過（檔頭＋測試名） |
| stampedMergeCallers.guard.test.ts | 同步 | 掃程式文字 | 推測否 | 否 | 看過（檔頭＋測試名） |
| stampedWrites.guard.test.ts | 同步／事件與交易 | 掃程式文字＋基準（`stamped-writes-outside-entry`、`stam… | 推測否 | 部分：執行期那層已是行為 | 看過（檔頭＋測試名） |
| syncClasses.guard.test.ts | 同步（資料表分類） | 讀資料＋基準（`sync-class-undecided`） | 有 | 已是讀資料 | 看過（檔頭＋測試名） |
| syncStampPut.guard.test.ts | 同步／migration 一致性 | 掃 migration 文字 | 否 | 否（同 orderStampSet） | 看過（檔頭＋測試名） |
| systemActor.guard.test.ts | 權限（system 身分） | 掃程式文字＋兩組清單（`SYSTEM_ACTOR_USERS`、`DIRECT_SYSTE… | 推測否 | 否 | 看過（檔頭＋測試名） |
| taskLineExits.guard.test.ts | 重複程式／輸出一致（任務行方框） | 掃程式文字＋清單（`taskLineRawReads`） | 有（:66 掃描仍命中） | 部分：端到端「匯出內容的任務方框＝任務狀態」是行為測試，更貼近目的 | 看過（檔頭＋測試名） |
| testFileTeardown.guard.test.ts | 測試品質 | 語法樹（寫探針檔後解析） | 有（:72 探針） | 已是語法分析 | 看過（檔頭＋測試名） |
| viewRefs.guard.test.ts | 重複程式（凍結欄位 `collection_views`） | 掃程式文字＋兩組基準（`VIEWS_COLUMN_NAMED`、`STAR_WITHOUT… | 否 | 否 | 看過（檔頭＋測試名） |

### markdown 套件的跨套件守門與根目錄 ESLint 規則

在哪裡跑：守門通道（markdown 全套）＋CI 每次；ESLint 規則在各套件 lint。耗時：全部「未量」（見第 8 節）。

| 檔名 | 擋哪一類 | 怎麼擋 | 負向對照 | 可改測行為？ | 看過/推測 |
|---|---|---|---|---|---|
| asvs.guard.test.ts | 安全標準對照 | 其他：驗證表格＋基準只減不增 | 是（`:57` 起整組負向對照） | 不適用：查的是文件對照表，不是程式行為 | 看過（檔頭＋清單） |
| audit.guard.test.ts | 依賴漏洞 | 基準只減不增 | 是（`:23` 新增漏洞被拒） | 不適用 | 看過 |
| ciReach.guard.test.ts | CI 覆蓋 | 其他：掃 workflow 與測試檔清單 | 是（`:22` 起用暫存 repo） | 不適用：本來就是讀設定檔 | 看過 |
| ciScheduledReport.guard.test.ts | CI 回報 | 測行為（餵 log 給 `compose`） | 是 | 不適用 | 看過 |
| crossPackage.guard.test.ts | 重複程式（前後端共用常數） | 掃程式文字（只許主人） | 部分：`:29` 只確認看得到主人，沒有「違規會被… | 否：要找的是「又自己寫了一份」，只能看文字 | 看過 |
| diagramUpload.guard.test.ts | 惡意上傳（圖表） | 測行為（餵惡意圖表） | 是（整檔就是惡意案例） | 已是測行為 | 看過 |
| docs.guard.test.ts | 文件 | 測行為（跑 `scripts/check-md-links.mjs`） | 檢查器本身的負向對照在 `docsFreshnes… | 已是測行為 | 看過 |
| docsFreshness.guard.test.ts | 文件 | 測行為（暫存資料夾裡的假文件） | 是 | 已是測行為 | 看過（清單，沒逐行） |
| dup-b2-constants.guard.test.ts | 重複程式 | 掃程式文字（只許主人）＋樣本 | 是（`:94` 樣本必須比得到） | 否：找重複寫法只能看文字 | 看過 |
| dup-b2-text.guard.test.ts | 重複程式（Markdown 文字） | 掃程式文字（只許主人） | 是（`:19`） | 否 | 看過 |
| guardTimeout.guard.test.ts | 守門自身（逾時） | 測行為（量實際逾時） | 是（`:41` 非守門檔保持原限制） | 已是 | 看過 |
| knownRedOnMain.guard.test.ts | 合併閘門（已知紅） | 測行為（餵清單） | 是（每條規則有負向） | 已是 | 看過（檔頭＋清單） |
| licencePolicy.guard.test.ts | 授權 | 測行為＋跑真檢查 | 是（`:15` 表格案例） | 已是 | 看過 |
| lockfileComplete.guard.test.ts | 依賴（鎖檔） | 測行為 | 是（`:12`） | 已是 | 看過 |
| mistakes.guard.test.ts | 文件（犯錯紀錄格式） | 測行為 | 是（`:44`、`:49`、`:55`） | 已是 | 看過 |
| nodeKind.guard.test.ts | 重複程式（節點種類） | 基準只減不增（數字串數量） | 是（`:40` 確認看得到真實用法） | 否：要抓「寫死字串」只能看文字 | 看過 |
| ownership.guard.test.ts | 重複程式 | 掃程式文字（只許主人）；`:122` 起用語法樹 | 是（`:100`、`:138`、`:167`） | 部分已改用語法樹（`buildsHexColourRegExp`），其餘否 | 看過 |
| parityList.guard.test.ts | 三宿主對照 | 基準只減不增（確認 ratchet 認得這份檔） | 是（`:24`） | 不適用 | 看過 |
| prCard.guard.test.ts | 發布前（驗收卡） | 測行為 | 是（`:24`） | 已是 | 看過 |
| publicMirror.guard.test.ts | 發布前（公開庫同步） | 測行為（兩個暫存 repo 跑 `verify.sh`） | 是（`:72`、`:81`） | 已是 | 看過 |
| publishCheck.guard.test.ts | 發布前（外洩） | 測行為 | 是 | 已是 | 看過 |
| ratchet.guard.test.ts | 只減不增 | 基準只減不增 | 是（`:53`、`:62`、`:87`） | 不適用 | 看過 |
| render-parity.guard.test.ts | 重複程式（網站與匯出渲染） | 掃程式文字（只許主人） | 是（`:70` 樣本） | 否（另有 `frontend/.../renderParity.test.tsx` 測行為） | 看過 |
| reviewHistoryComments.guard.test.ts | 註解規則（審查歷史） | 基準只減不增 | 是（`:226` 起大量） | 否：看的就是註解文字 | 看過（檔頭＋清單） |
| site.guard.test.ts | 重複程式（閱讀時間） | 掃程式文字（只許主人） | 部分（`:35` 只確認看得到主人） | 否 | 看過 |
| sources.ts | （輔助：共用走訪與規則形狀） | 其他 | 無（被別的守門用） | 不適用 | 看過（開頭，後半推測） |
| stickerFields.guard.test.ts | 重複程式（貼圖欄位） | 測行為＋掃 `sticker.ts` 文字（`:42`） | 是（`:46`） | 部分：`:32` 已是測行為，`:42` 是文字 | 看過 |
| surface.guard.test.ts | API 表面寬度 | 基準只減不增 | 部分（`:46` 數字定義正確，沒有「變寬會紅」案… | 不適用 | 看過 |
| tagBraces.guard.test.ts | 標籤規則（行尾 `{…}`） | 掃程式文字 | 否 | 部分可：`packages/markdown/src/test/tagBraces.test.ts` 已測行為… | 看過 |
| tasks-time.guard.test.ts | 任務與時間 | 掃程式文字＋基準（`tasks-time.baseline.json` 是 `{}`） | 是（`:85`） | 否 | 看過 |
| textCut.guard.test.ts | 文字切斷（emoji） | 基準只減不增 | 是（`:46`） | 否 | 看過 |
| trackedNodeModules.guard.test.ts | 版本控制衛生 | 其他：`git ls-files` | 否 | 不適用 | 看過 |
| unusedCode.guard.test.ts | 沒人用的程式 | 基準只減不增 | 是（`:31`、`:84`） | 不適用 | 看過 |
| workflowRepository.guard.test.ts | CI 設定 | 掃程式文字（workflow） | 是（`:31`） | 否：workflow 只能看文字 | 看過 |
| 基準檔 nodeKind／textCut／reviewHistoryComments／task… | （基準） | — | — | — | 看過 |
