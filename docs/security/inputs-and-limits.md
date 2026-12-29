# 輸入規則、檔案與用量上限

> 狀態：現行（最後確認 2026-12-26）
> 涵蓋：packages/markdown/src/mediaTypes.ts, packages/markdown/src/noteLimits.ts, packages/markdown/src/sharedContract.ts, packages/backend/src/routes/params.ts, packages/backend/src/routes/oauth.ts, packages/backend/src/routes/mcpSessions.ts, packages/backend/src/services/backupFile.ts, packages/backend/src/services/aiSignIn.ts, packages/backend/src/services/peerAdmission.ts, packages/backend/src/services/agentSessionGuard.ts, packages/backend/src/services/participantSessions.ts, packages/backend/src/services/cspReports.ts, packages/backend/src/services/pdfRaster.ts, packages/backend/src/services/agentTools/rateLimit.ts, packages/backend/src/services/agentRuntime/api/limits.ts, docker/nginx/nginx.conf

何時讀：新增路由、上傳功能或耗資源的功能時。數字的依據是程式常數；這裡改不了行為，程式改了要回來改這份。
對應 ASVS 5.0.0：V2.1.1–2.1.3、V5.1.1、V15.1.3（[對照表](asvs-l2.json)）。

## 單一欄位（後端檢查）

通則（`packages/backend/src/routes/params.ts`、`packages/backend/src/httpError.ts`）：JSON 壞掉、鍵重複或只差大小寫、型別不對都回 400；
路徑裡的 id 只收 UUID、bigint 或附件 id 的格式；資料庫存不下的文字（U+0000、落單的代理字元）回 400。

| 輸入 | 格式與上限 |
| --- | --- |
| 筆記標題／內文 | 500／2,000,000（UTF-16 單位，`packages/markdown/src/noteLimits.ts`） |
| 任務標題 | 去頭尾空白後 1–500 |
| 任務時間、結束時間 | `HH:MM`（24 小時制） |
| 標籤名／檢視名／空間名／AI 名／裝置名 | 200／80／80／80／80 |
| 密碼 | 長度見[登入](sign-in-and-sessions.md) |
| 搜尋字串 | 最多 200 |
| 邀請 email | 去空白轉小寫後要有 `@` |
| 底線開頭的屬性 | 只收清單上的鍵，值照各鍵格式（`packages/backend/src/services/systemAttributes.ts`） |
| 外部服務網址（AI 供應商） | http／https，不能帶帳密、查詢字串、`#` |
| 伺服器位址（裝置加入） | https（本機位址可 http），不能帶路徑與帳密 |

## 欄位之間要互相吻合

| 組合 | 規則 | 在哪裡 |
| --- | --- | --- |
| 任務時間與結束時間 | 兩者一起送時，結束要晚於開始 | `packages/backend/src/modules/tasks/fields.ts` |
| 筆記與上層 | 同一空間、不成環、標籤只能在標籤下而筆記不能放在不合的種類下 | `packages/backend/src/services/nodeTree.ts`、`packages/backend/src/services/parentKind.ts` |
| 白板與卡片 | 個人空間的筆記要先移到白板的空間才放得上別的空間的白板 | `packages/backend/src/services/boardWrites.ts` |
| 邀請連結與註冊 email | 要是受邀的那個 email | `packages/backend/src/services/actorInvites.ts` |
| AI 供應商的輸入與輸出單價 | 兩個都填或都不填 | `packages/backend/src/services/aiCredentials.ts` |
| 臨時工作階段的空間與權限 | 不超過開的人當下的權限 | `packages/backend/src/services/participantSessions.ts` |

## 檔案上傳

類型與大小的唯一一張表是 `packages/markdown/src/mediaTypes.ts`；不在表上的副檔名拒收。

| 上傳功能 | 允許 | 上限 |
| --- | --- | --- |
| 附件 `POST /api/media` | jpg、jpeg、png、gif、webp、avif | 50 MB |
| | svg、ico | 2 MB |
| | pdf | 200 MB |
| | docx、xlsx、pptx、eml、txt | 50 MB |
| | mp3、m4a、wav、oga、ogg、aac、flac | 200 MB |
| | mp4、webm、mov、ogv | 500 MB（整個請求 501 MB） |
| 提問附檔 `POST /api/ai/panel-chat/:nodeId/files` | PDF；能讀成文字的檔案（先在裝置上讀成文字） | PDF 15 MB、文字 1 MB；一題 3 個、一段對話 10 個 |
| 快照匯入 `POST /api/snapshot`（從自己的另一台裝置搬來） | 快照的逐行資料 | 16 GB（nginx `16384m`） |
| 備份還原 `POST /api/backup/restore/upload` | 本專案備份格式的 zip | 16 GB（`ONDEN_MAX_BACKUP_MB`；nginx 要改成同一個數字） |
| 其他 `/api/` 請求 | — | 20 MB（**nginx 擋的**；沒有 nginx 的版本沒有這道一般上限） |

遇到有問題的檔案（`packages/backend/src/services/media.ts`、`packages/backend/src/routes/media.ts`）：

- 太大回 413、類型不對或內容對不上回 400，什麼都不存。
- 圖片要能解碼成它宣稱的格式；pdf、office、ico 核對檔頭；**音訊、影片、eml、txt 不看內容**，照副檔名的類型原樣提供。
- 從 App 上傳的 jpg、png、webp、avif 會重新編碼、寬度最多 2400（照片的 EXIF 資訊隨之去掉）。**匯入**（資料夾匯入、備份還原）的圖片原樣保存，
  EXIF（可能含拍攝位置）保留；gif 一律原樣。SVG 清掉可執行內容，提供時另加沙箱政策。
- 一律 `nosniff`、檔名換成隨機 id。
- **沒有**防毒掃描、隔離區、每人容量上限；拒收也不另外記錄。

備份 zip（`packages/backend/src/services/backupFile.ts` 檔頭有完整規則）：版面必須和備份一模一樣；不收加密、重名、符號連結、
跳出資料夾的名稱；最多 200,000 個項目；解開總量不超過 max(512 MB, 檔案大小×200)，且不超過 max(8 GB, 上傳上限×2)；
單一 JSON 64 MB、單則歷史 1024 MB；讀完核對大小與雜湊，有一項壞掉整包拒收。

## 業務限制（每人與全站）

| 限制 | 數字 | 範圍 |
| --- | --- | --- |
| AI 工具呼叫 | 每分鐘 60 | 每個 AI（多發金鑰不加倍） |
| AI 跑法取工作／回報事件 | 每分鐘 60／240 | 每個 AI |
| AI 工作階段 | 同時 2、每小時 30（角色可調） | 每個角色 |
| AI 每月 token（API 跑法） | 開啟時擁有者要選上限數字或不設限 | 每個角色 |
| 一次 AI 工作階段 | 寫入 50 次；API 跑法 12 回合、每回合輸出 16,000 token、圖片 8 張共 12 MB | 每個工作階段 |
| 臨時工作階段 | 預設 20,000 次請求、256 MB；最高 100,000 次、1 GB | 每個工作階段 |
| AI 登入的限速 | 每分鐘 register 10、authorize 20、token 60 | 每來源位址 |
| AI 登入等待中的要求 | 每來源 10、全站 100；已登記的程式 200 | 全站 |
| 等待配對的裝置 | 同時 3、每來源每 10 分鐘 5 | 全站 |
| 內容政策違規回報 | 每分鐘 30 | 全站 |
| 登入與身分驗證 | 見[登入](sign-in-and-sessions.md) | — |

限速計數預設在單一程序的記憶體；`RATE_LIMIT_BACKEND=pg` 時工具那一組改用資料庫。
**沒有**：已登入的人一般讀寫的限速、每人筆記數或儲存容量上限。

## 耗資源的功能

| 功能 | 現在的保護 | 沒有的 |
| --- | --- | --- |
| 所有資料庫查詢 | 單句 15 秒逾時（`PG_STATEMENT_TIMEOUT_MS`）、取連線 10 秒逾時（`packages/backend/src/db.ts`）；寫入等不到工作區鎖回 503 | 整個請求的總時限 |
| 代理 | nginx 一般 API 120 秒、附件 300 秒、備份與快照 600 秒 | 直接用桌面版或本機版時沒有 |
| 備份還原 | 只有人能做；先查磁碟空間；同時最多檢查 2 包、各 8 分鐘；上傳檔 6 小時後丟 | — |
| 備份下載、Markdown 匯出 | 只有人能做 | 大小、頻率、同時數都沒限 |
| 搜尋 | 字串 200 | 頻率 |
| 整個工作區快照 | 只有擁有者且要重新輸入密碼，或配對過的裝置 | 頻率 |
| PDF 頁面轉圖 | 獨立執行緒、每頁 15 秒、同時 2 個、排隊 8 個、記憶體 512 MB | — |
| 語意搜尋模型 | 只有擁有者能下載，固定網址、大小與雜湊 | 索引沒有另外的配額 |
| 抓外部網址 | 逾時、大小、轉址次數上限（[對外連線](logging-and-outbound.md)） | 每人頻率（行事曆手動更新有冷卻） |
| AI | 上表（含每角色每月 token 上限）；費用算在擁有者自己的金鑰 | **金額**上限 |

## 待決定（擁有者）

1. 每人容量與附件總量上限。建議先只顯示用量，不擋。
2. 已登入的人的一般限速。建議對匯出、備份下載、快照各給寬鬆的同時數 1，不限一般讀寫。
3. 音訊、影片、文字類附件要不要核對內容。建議核對檔頭；要不要防毒掃描看是否開放給不認識的人。
