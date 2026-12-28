# 記錄清單、安全事件與對外連線

> 狀態：現行（最後確認 2026-12-26）
> 涵蓋：packages/backend/src/logger.ts, packages/backend/src/services/safeFetch.ts, packages/backend/src/services/hubCall.ts, packages/backend/src/services/eventVisibility.ts, docker/nginx/nginx.conf

何時讀：加記錄、查事故、新增任何讓伺服器連外的功能時。
對應 ASVS 5.0.0：V13.1.1、V16.1.1、V16.2.3、V16.3.3（[對照表](asvs-l2.json)）。下面是用本專案的 `compose.yaml` 跑時的樣子。

## 記錄清單

| 來源 | 記什麼 | 格式 | 存哪裡 | 保留 |
| --- | --- | --- | --- | --- |
| 後端（`packages/backend/src/logger.ts`） | 每個請求的方法、路徑（不含查詢字串）、狀態、耗時、來源位址、是誰（`actor`／`token_id`／`session_id`／`peer` 的 id）；帳號建立、登入、登入結束；背景工作與錯誤（含堆疊） | 帶 UTC 時間的 `時間 [標籤] 訊息`；`LOG_FORMAT=json` 為一行一個 JSON；控制字元跳脫，email 與權杖遮掉；`LOG_LEVEL` 控制等級 | 標準輸出 → Docker | 沒設定 |
| 登入函式庫（`packages/backend/src/accessLog.ts`） | 函式庫的訊息，只留錯誤物件，不記送進來的值 | 同後端 | 同上 | 同上 |
| nginx 存取記錄（`docker/nginx/nginx.conf`） | 來源位址（經內附 Caddy 時是它傳來的位址；Tailscale 或自架代理後面預設是代理的位址）、時間、網址路徑（**不含查詢字串**，referer 也是）、狀態、大小、瀏覽器字串 | 自訂的 `onden` | 官方映像把它接到標準輸出 → Docker | 同上 |
| nginx 錯誤記錄 | 代理與請求錯誤 | 預設 | 同上 | 同上 |
| PostgreSQL（含 `pg_stat_statements`） | 伺服器訊息；失敗的語句與錯誤細節（可能帶欄位值）；查詢統計 | 預設 | Docker；統計在資料庫裡 | 同上 |
| Caddy（選用） | 只有它自己的運作訊息，沒開存取記錄 | 預設 | Docker | 同上 |
| 備份容器 | 寫了哪個檔、失敗原因 | 文字 | Docker | 同上 |
| 網站前端容器 | 程式本身的輸出；本專案沒有另外設定存取記錄 | 文字 | Docker | 同上 |
| 事件紀錄（資料庫 `domain_events`） | 誰在何時改了什麼 | 資料列 | 資料庫與它的備份 | 見下 |
| 桌面版、瀏覽器版 | 後端的同一套輸出 | 同上 | 本機主控台或程序輸出 | 不保存 |

- 誰能看：Docker 記錄要能登入主機的人；事件紀錄依[權限規則](authorization.md)「事件紀錄誰看得到」。
- 保留：`compose.yaml` **沒有**設定記錄輪替或期限，實際由主機的 Docker 設定決定。
- 事件紀錄：**筆記類**事件超過 7 天會每天清掉一部分（還原需要的與最新一筆留下，`packages/backend/src/db.ts` `pruneEvents`）；
  其他事件（含下面的安全事件）不清。背景工作佇列：完成 7 天、失敗 30 天後刪。
- 後端的請求記錄不記請求內容、查詢字串、cookie、憑證。內容政策回報只記規則、被擋來源與檔案行號。
- **例外**：nginx **錯誤**記錄在後端連不上時會寫整個網址（含查詢字串）。
- **例外**：未預期錯誤的訊息與堆疊可能引用到筆記內容。

## 安全事件

現在有留下的：

| 事件 | 在哪裡 |
| --- | --- |
| 成員建立、認領、邀請更新、改名、移除；擁有者轉移 | 事件紀錄（`ACTOR_*`、`WORKSPACE_OWNER_TRANSFERRED`） |
| AI 金鑰建立、改權限、撤銷、刪除；AI 供應商金鑰新增、撤銷 | 事件紀錄（`TOKEN_*`、`AI_CREDENTIAL_*`） |
| 空間建立、改開關、刪除、成員；工作區設定；備份還原 | 事件紀錄 |
| 臨時工作階段開與結束；重新證明身分被鎖 | 事件紀錄 |
| 管理指令重設密碼、結束登入 | 事件紀錄（`ADMIN_*`） |
| AI 工具呼叫與被拒（只記參數名與 id；同一原因的拒絕不逐次記） | 事件紀錄（`AGENT_TOOL_*`） |
| 加入、移除裝置 | **只有**後端記錄一行 |
| 身分在請求途中失效 | 後端記錄一行 |
| 帳號建立、登入、登入結束 | 後端記錄各一行 |
| 登入失敗、被拒的請求（401／403／429） | 後端記錄的請求行（警告，含來源位址） |
| 對外連線失敗或被擋下 | 後端記錄一行（只有錯誤代碼） |

**沒有另外記事件的**：回 200 但逐項拒絕的批次操作（永久刪除、審核建議、匯入、還原工作）；備份下載與匯出（只有一般請求行）。
後端記錄只在 Docker 裡，不在事件紀錄。

## 對外連線

伺服器連外的地方。**這張清單靠人維護**，沒有守門比對；`packages/backend/src/test/guards/outboundFetch.guard.test.ts` 管的是「臨時工作階段不能觸發」，不是這張清單。新增連外功能時要回來加一列。

**使用者給網址的**（都經 `packages/backend/src/services/safeFetch.ts`：只收 http／https、拒絕本機與私有位址、每次轉址重查、有逾時與大小上限）：

| 功能 | 檔案 |
| --- | --- |
| 書籤與連結預覽 | `packages/backend/src/services/pageMeta.ts` |
| 地點短網址 | `packages/backend/src/services/placeLink.ts` |
| 訂閱來源與文章 | `packages/backend/src/modules/rss/fetch.ts` |
| 外部行事曆 | `packages/backend/src/modules/external_calendars/refresh.ts` |
| AI 讀網頁來源 | `packages/backend/src/services/harness/scope.ts` |
| AI 程式登入時讀它公開的自我描述 | `packages/backend/src/services/aiSignIn.ts` |

`SAFE_FETCH_ALLOW_PRIVATE=1` 只在非正式環境放行私有位址（測試用）。

**擁有者設定的或固定的：**

| 對象 | 什麼時候 | 檔案 | 位址限制 |
| --- | --- | --- | --- |
| AI 供應商 | 跑 AI、查模型 | `packages/backend/src/services/agentRuntime/api/protocols/http.ts` | **擁有者填什麼連什麼**（含本機與私有位址）；不跟轉址；`ONDEN_AI_BASE_URL_OVERRIDE` 可整個改掉 |
| 自己的伺服器（裝置端） | 加入與交換；即時共編轉送（預設關，含打字與游標） | `packages/backend/src/services/hubCall.ts` | 只連配對時的位址，https 或本機 |
| GitHub | 備份、發布網站 | `packages/backend/src/services/githubBackup.ts`、`packages/backend/src/modules/website/publishing/githubPages.ts` | 固定服務；設了 token 才會 |
| 推播服務 | 任務提醒 | `packages/backend/src/services/webPush.ts` | 只收四家瀏覽器推播網域 |
| Hugging Face | 擁有者下載語意搜尋模型 | `packages/backend/src/services/modelFiles.ts` | 固定網址，轉址限同一家 |
| GitHub／Google 登入 | 有人社群登入 | better-auth | 固定 |
| 本專案前端 | 產生靜態網站 | `packages/backend/src/modules/website/publishing/staticSite.ts` | `SITE_SSR_URL` |

伺服器以外：啟用內附 https 時 Caddy 連 Let's Encrypt；部署時拉映像與套件。瀏覽器直接向第三方抓的內容見[資料](data-and-keys.md)。

## 待決定（擁有者）

1. 還要記哪些安全事件。建議：備份下載與匯出、裝置加入移除，各記時間、帳號、來源位址，不記內容。
2. 記錄保留多久。建議在 compose 設輪替（例如每個服務 10 MB × 5 份），安全事件留 90 天。
3. AI 供應商位址要不要限制。建議維持可填私有位址（本機模型要用），在設定畫面說明。
