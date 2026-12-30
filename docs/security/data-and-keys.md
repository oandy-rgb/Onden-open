# 敏感資料分級與密碼學清單

> 狀態：現行（最後確認 2026-12-26）
> 涵蓋：packages/backend/src/services/serverSecret.ts, packages/backend/src/services/webPush.ts, docker/backup/run.sh, packages/desktop/src/dataLayout.mjs

何時讀：新增會存秘密的欄位、金鑰、備份內容、或任何會把資料送出這台伺服器的功能時。
對應 ASVS 5.0.0：V11.1.2、V14.1.1、V14.1.2、V14.2.3（[對照表](asvs-l2.json)）。分級是 2026-12-26 為這份清單訂的，程式裡沒有對應的欄位或標記。

## 分級與保護要求

| 級 | 資料 | 要求 | 現在做到什麼 |
| --- | --- | --- | --- |
| A 秘密：外流就能冒用 | 各種憑證、密碼、伺服器金鑰、外部服務金鑰 | 能只存雜湊就只存雜湊；要拿回原文的加密存；不進記錄、事件、網址、備份匯出 | 見下面兩張表。存法的例外標★。**網址的例外**：邀請連結（`?invite=`）與 GitHub／Google 登入回呼（`?code=`）帶在網址裡，會進 nginx 存取記錄（[記錄](logging-and-outbound.md)） |
| B 私人內容 | 筆記、歷史版本、附件、任務、位置、email、AI 對話 | 讀取照[權限](authorization.md)；傳輸用 TLS；離開伺服器要有使用者開的開關；不寫進記錄 | 例外：GitHub 備份推送失敗時，檔名（取自筆記標題）會寫進後端記錄。靜態**不加密**（資料庫、附件、備份都是明文） |
| C 營運資料 | 來源位址、裝置資訊、事件紀錄、用量 | 只有擁有者與主機管理者看得到 | 保存期限多數沒訂（[記錄](logging-and-outbound.md)） |
| D 公開 | 發布到網站的內容 | 只出現使用者開了發布的內容 | `packages/backend/src/modules/website/publishing/` |

## A 級：存在哪裡

| 資料 | 存法 | 期限 |
| --- | --- | --- |
| 密碼 | scrypt 雜湊＋鹽（`account` 表） | 到改掉為止 |
| AI 金鑰、AI 登入的換發憑證、裝置憑證（伺服器端）、臨時工作階段、邀請、重新證明身分的票、配對密鑰 | 只存 SHA-256（原文是 32 位元組隨機值） | 見[登入](sign-in-and-sessions.md) |
| ★ 人的登入狀態 token | 資料庫 `session` 表存原值（函式庫預設） | 7 天滑動 |
| ★ GitHub／Google 給的 token | `account` 表原值（函式庫預設） | 到被覆蓋 |
| ★ 裝置端保存的裝置憑證 | 裝置本機資料庫原值（和筆記放一起） | 到移除 |
| AI 供應商金鑰、行事曆訂閱網址 | AES-256-GCM 加密（`packages/backend/src/services/serverSecret.ts`） | 到撤銷或刪除 |
| 推播訂閱（端點與金鑰） | 資料庫原值 | 到取消 |
| 登入密鑰 | `BETTER_AUTH_SECRET`，沒設就自動產生、存在內容磁碟區（權限 0600） | 不自動輪替 |
| `ONDEN_SECRET_KEY`、推播私鑰、資料庫密碼、OAuth 密鑰、GitHub token | 伺服器版只在部署的環境變數 | 不自動輪替 |
| ★ 桌面版的登入密鑰與 `ONDEN_SECRET_KEY` | 使用者資料夾的 `secrets.json`，原值（權限 0600，`packages/desktop/src/dataLayout.mjs`） | 不輪替 |

## 備份

- 排程備份（`docker/backup/run.sh`）：整個資料庫的 dump 加內容磁碟區，**沒有加密**，檔案權限只給擁有者；預設每天一次、各留 14 份。
  所以備份含資料庫與內容磁碟區裡的東西（上表的雜湊、原值與密文），**不含**只放在環境變數的金鑰；例外是自動產生的登入密鑰，它在內容磁碟區裡，tar 會帶走。
- 桌面版自己的更新前備份含資料庫、附件與 `secrets.json`（`packages/desktop/src/safeUpdate.mjs`），同樣沒有加密。
- App 內下載的備份與匯出只含下載者讀得到的內容，不含登入憑證。
- 加密的異地複本是另外的步驟（[deploy.md](../agents/deploy.md)「備份的加密複本」）。`ONDEN_SECRET_KEY` 要和備份分開保管。

## 會離開伺服器的 B 級資料

清單上的每一項都要使用者自己開或自己放的：

| 去哪裡 | 送什麼 | 開關 |
| --- | --- | --- |
| AI 供應商 | 該次工作讀到的筆記內容 | 擁有者放金鑰；AI 在哪些空間是成員 |
| 接上來的 AI 程式（MCP） | 工具讀到的內容 | 發金鑰；同上 |
| GitHub 備份與網站 | 筆記 | 設定 token 與儲存庫；空間的「備份」「發布」 |
| 公開網站 | 發布的筆記 | 空間的「發布」，單則可排除 |
| 瀏覽器的推播服務 | 任務標題與時間（依推播協定加密），不含內文 | 使用者訂閱 |
| 網站統計 | 訪客資訊（不是筆記） | 站主自己選 |
| 使用者自己的其他裝置 | 整個工作區 | 配對 |

App 本身另外有一條路：筆記裡引用的外部圖片、影音與嵌入框，由**瀏覽器直接**向第三方抓，對方看得到你的來源位址。
目前的內容政策允許任何 https 圖片與框，而且只回報不擋（[決定](../decisions/app-content-security-policy.md)）。
**沒有**一個測試保證 App 不把資料送給第三方。

## 密碼學清單

| 用途 | 演算法 | 金鑰 | 在哪裡 |
| --- | --- | --- | --- |
| 傳輸 | TLS | 憑證由內附的 Caddy 向 Let's Encrypt 取得與更新，或使用者自己的代理；沒設定就是明文 http | [https.md](../self-host/https.md) |
| 密碼雜湊 | scrypt（N=16384、r=16、p=1、64 位元組） | 每密碼隨機鹽 | better-auth 預設 |
| 登入 cookie 簽章 | HMAC-SHA256 | 登入密鑰 | better-auth 預設 |
| 秘密欄位加密 | AES-256-GCM，隨機 IV | `ONDEN_SECRET_KEY`（32 位元組）。現在寫的是第 1 版格式，只綁資料列不綁用途 | `packages/backend/src/services/serverSecret.ts` |
| 憑證雜湊 | SHA-256 | 無 | `packages/backend/src/utils.ts` |
| 隨機值（憑證、id、IV） | Node `crypto` | 系統亂數 | 各服務 |
| 推播 | Web Push（VAPID 簽章、內容加密） | VAPID 金鑰對 | `packages/backend/src/services/webPush.ts`（`web-push` 套件） |
| 傳到我的手機 | X25519、HKDF-SHA256、ChaCha20-Poly1305 | 每次臨時金鑰 | [專文](../architecture/send-to-phone-crypto.md)；App 目前沒有接上 |
| 完整性（不是防竄改） | SHA-256（備份、模型檔）、SHA-1（git 物件） | 無 | 各服務 |
| 資料庫連線 | 預設不加密（同一個 compose 網路內） | 資料庫密碼 | `compose.yaml` |

**沒有自動輪替工具**，也沒有「這些演算法何時要換」的排定。手動換法：

- `ONDEN_SECRET_KEY`：[deploy.md](../agents/deploy.md)「`ONDEN_SECRET_KEY` 與備份分管」（換掉後存著的密文讀不回來，要重貼）。
- 登入密鑰：[recovery.md](../self-host/recovery.md)「懷疑帳號被盜怎麼辦」。
- 推播金鑰對：換掉後每台裝置要重新訂閱（[deploy.md](../agents/deploy.md)「`VAPID_*` 與鎖屏提醒」）。

## 待決定（擁有者）

1. 備份要不要預設加密。建議要：鑰匙另存；代價是鑰匙不見就還原不了。
2. ★ 三項要不要加密或改存雜湊。建議先開函式庫的 OAuth token 加密；登入狀態 token 跟函式庫走。
3. 金鑰輪替。建議給 `ONDEN_SECRET_KEY` 做重新加密的工具，換鑰匙就不必重貼。
4. B、C 級保存期限。建議先訂記錄與備份的天數，筆記本身不設期限。
