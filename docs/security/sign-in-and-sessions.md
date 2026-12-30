# 登入途徑、密碼與登入時效

> 狀態：現行（最後確認 2026-12-26）
> 主題：登入與時效
> 涵蓋：packages/backend/src/auth.ts, packages/backend/src/authClientIp.ts, packages/backend/src/authPasswordRules.ts, packages/backend/src/services/participantSessions.ts, packages/backend/src/services/agentTokens.ts, packages/backend/src/services/aiSignIn.ts, packages/backend/src/services/aiSignInConsent.ts, packages/backend/src/services/actorInvites.ts, packages/backend/src/services/freshProof.ts, packages/markdown/src/sharedContract.ts

何時讀：改登入、密碼規則、限速、任何憑證的時效時。這份寫**現在的行為**；還沒做的寫「沒有」，要擁有者決定的列在最後。
標「函式庫預設」的來自 better-auth（版本見 `packages/backend/package.json`），Onden 沒有改，也沒有測試釘住；升級函式庫時要重查。
對應 ASVS 5.0.0：V6.1.1–6.1.3、V7.1.1–7.1.3、V7.6.1（[對照表](asvs-l2.json)）。

## 登入途徑與各自的防護

| 途徑 | 給誰 | 能做什麼 | 防護 | 時效 |
| --- | --- | --- | --- | --- |
| email＋密碼（`packages/backend/src/auth.ts`） | 人 | 依角色與空間（[權限規則](authorization.md)） | 密碼長度、依來源位址限速（見下）、註冊閘門 `ONDEN_SIGNUP`（預設只有第一個帳號，之後要邀請） | 見「人的登入時效」 |
| GitHub／Google（`packages/backend/src/auth.ts`，兩個環境變數都設了才出現） | 人 | 同上 | 提供者驗身分；同一個註冊閘門 | 同上 |
| 邀請連結 `ondi_`（`packages/backend/src/services/actorInvites.ts`） | 受邀的人 | 只用來註冊並認領成員 | 只存雜湊、一次性、綁受邀 email | 14 天 |
| 臨時工作階段 `onds_`（`packages/backend/src/services/participantSessions.ts`） | 擁有者在別人的電腦上 | 只有開的時候選的空間；不能做收不回的事、不能備份匯出、不能叫伺服器對外抓資料 | 開之前要重新輸入密碼；只存雜湊；請求數與傳入位元組有上限；權限永遠不超過開的人當下的權限 | 預設 3 小時、最長 24 小時 |
| AI 金鑰 `ondt_`（`packages/backend/src/services/agentTokens.ts`） | AI 程式 | `/api/mcp`，另可讀附件（照它讀得到的筆記）與匿名也能讀的公開路徑；唯讀或可寫；工具清單 | 只存雜湊、可撤銷（它接下、未結束的工作一起結束）、工具呼叫限速（[上限](inputs-and-limits.md)） | 建立時可設到期；**不設就不到期** |
| AI 登入（`packages/backend/src/services/aiSignIn.ts`） | AI 程式 | 同 AI 金鑰 | 要擁有者在同意頁答應（能讀或能改照程式自己要求的，只要求讀的只給讀，同意頁與伺服器同一條）；只在 https 或本機位址開放；依來源位址限速 | 連線期限由擁有者在同意頁選 1／7／30／90／365 天；存取憑證 1 小時，用換發憑證續；換發憑證每次更換，舊的再出現就結束整條連線（剛換掉 30 秒內的上一個只拒絕、不結束） |
| 裝置憑證 `ondp_`（`packages/backend/src/services/peerAdmission.ts`） | 擁有者自己的其他裝置 | 只有 `/api/peer/*`，**讀得到也寫得進整個工作區** | 擁有者確認配對碼並重新輸入密碼才發；伺服器端只存雜湊 | **不到期**，要手動移除（在伺服器網頁移除不用密碼；從另一台裝置移除要擁有者密碼） |
| 原生來源後門（`packages/backend/src/nativeBypass.ts`） | 本機開發 | 以系統帳號操作（等於擁有者） | 正式環境（`NODE_ENV=production`）一律關閉 | — |
| 瀏覽器版、內建的本機帳號（`packages/backend/src/browser/localSession.ts`） | 這個瀏覽器裡的那一個人 | 本機資料 | 密碼是公開常數，刻意的：資料庫只在這個瀏覽器裡 | — |
| 管理指令（`packages/backend/src/admin.ts`） | 能進容器的人 | 重設密碼、結束登入狀態 | 沒有網路入口 | — |

跨站寫入另有來源檢查（`packages/backend/src/app.ts`）：帶登入 cookie 的寫入，`Origin` 不在允許清單也不是自己的主機就 403。

## 密碼

- 長度 8–128（數字在 `packages/markdown/src/sharedContract.ts`，伺服器由 `packages/backend/src/authPasswordRules.ts` 套用）。沒有大小寫、數字、符號的組成要求。
- 雜湊：scrypt，每個密碼一組隨機鹽（函式庫預設）。
- **沒有**禁用字詞清單，**沒有**比對常見或外洩密碼（V6.1.2 要求的情境字詞清單：見「待決定」1）。
- App 裡**沒有**改密碼的畫面；忘記密碼用管理指令（[recovery](../self-host/recovery.md)）。

## 限速與鎖定

| 對象 | 限制 | 依什麼算 | 在哪裡 |
| --- | --- | --- | --- |
| `/api/auth/` 下的登入、註冊、改密碼、改 email | 10 秒 3 次 | 來源位址＋路徑 | 函式庫預設；**只在正式環境啟用**，存在記憶體（重啟歸零） |
| `/api/auth/` 其他路徑 | 10 秒 100 次 | 同上 | 同上 |
| 重新證明身分（輸入密碼） | 連錯 5 次鎖 15 分鐘，之後每錯一次加倍，最長 1 天 | 帳號，存在資料庫 | `packages/backend/src/services/freshProof.ts` |

AI 登入與裝置配對的限速與筆數上限見[上限](inputs-and-limits.md)。

- 來源位址只認 `X-Real-IP`（`packages/backend/src/authClientIp.ts`），由本專案的 nginx 覆寫（[決定](../decisions/login-no-code-real-ip.md)）。
  沒有經過 nginx 就直接把後端開出去，這個值可以由呼叫者自己填。前面有其他代理而 nginx 看到的都是代理的位址時，所有人共用同一個限速額度
  （[HTTPS](../self-host/https.md)）。
- 登入**不會鎖帳號**，所以別人猜錯密碼不會把你鎖在外面；代價是換很多位址慢慢猜不會被帳號層級擋下。
- 重新證明身分的鎖定會：握有你登入狀態的人可以故意猜錯讓你暫時無法重新證明；鎖定會留下 `FRESH_PROOF_LOCKED` 事件。

## 人的登入時效

全部是函式庫預設，`packages/backend/src/auth.ts` 沒有設定 `session`：

| 項目 | 現在 |
| --- | --- |
| 到期 | 7 天；使用中每過 1 天往後延。沒有絕對上限：一直在用就一直有效 |
| 閒置 | 沒有另外的閒置時限（最多就是 7 天沒用） |
| 同時幾個 | **沒有上限** |
| cookie | `HttpOnly`、`SameSite=Lax`；`BETTER_AUTH_URL` 是 https 時加 `Secure` |
| 登出 | 只結束這一台的登入狀態 |
| 看清單、登出其他裝置 | 函式庫有 API，App **沒有畫面**；管理指令可以結束某帳號全部 |
| 敏感操作再驗證 | 見下 |

**要**重新輸入密碼（`packages/backend/src/services/freshProof.ts`）：複製整個工作區的快照、開臨時工作階段、收新裝置、**從裝置上**移除裝置。

**不用**：下載備份、還原備份、Markdown 匯出、邀請成員與重發邀請、移除成員、轉移擁有者、建立 AI 金鑰、同意 AI 登入、
新增 AI 供應商金鑰、打開公開網站、永久刪除與清空垃圾桶、在伺服器網頁上移除裝置。

管理指令重設密碼或結束登入狀態，**不會**停用 AI 金鑰、AI 登入、裝置憑證、臨時工作階段。帳號被盜時要做的步驟在
[recovery.md](../self-host/recovery.md)。

## 和 GitHub／Google 的關係

- 提供者只用來確認身分。之後拿到的是一般的 Onden 登入狀態，時效規則同上，和提供者那邊的登入**無關**。
- 在 GitHub／Google 登出、撤銷授權或停用帳號，已經存在的 Onden 登入**不會**跟著結束；Onden 登出也不會登出提供者。
- 沒有要求提供者重新驗證。只用社群登入的人沒有密碼，做不了上表需要重新輸入密碼的操作。
- 同一個 email 已經有密碼帳號時，社群登入不會自動併進去（函式庫預設：本機 email 沒驗證過就不併，而 Onden 不寄驗證信）。
- 提供者給的 token 由函式庫存在資料庫的 `account` 表，沒有另外加密（函式庫預設）。

## 待決定（擁有者）

附的是建議，沒有實作。改時效或鎖定會改變使用者的操作。

1. 密碼禁用字詞。建議清單：`onden`、這台伺服器的網域名稱、使用者自己的 email 帳號名與顯示名稱；並擋常見密碼。只擋新設定的密碼，不動既有的。
2. 登入時效。建議維持 7 天滑動，另加絕對上限（例如 90 天），並寫明這是自架、個人裝置為主的取捨。
3. 同時登入數。建議不設上限，改成提供「登入中的裝置」清單與登出按鈕。
4. AI 金鑰與裝置憑證不到期。建議 AI 金鑰建立時預設給到期日；裝置憑證維持不到期，但清單顯示最後使用時間。
5. 重設密碼是否一併撤銷 AI 金鑰、裝置與臨時工作階段。建議不自動撤銷，指令執行完印出提醒（現在只有 `--help` 提醒 AI 金鑰，重設的輸出沒有）。
