# OWASP ASVS 5.0.0 第 2 級：第一次稽核（2026-11-28）

> 狀態：歷史紀錄

擁有者 2026-11-28 決定：「OWASP ASVS 拿來當事前驗收，寫成守門」。這份是第一次把 ASVS 5.0.0 第 2 級（含第 1 級）的每一項對照現在的程式碼逐項判斷的紀錄。
判斷的結果寫在對照表 `docs/security/asvs-l2.json`，以後以那份為準（守門 `packages/markdown/src/test/guards/asvs.guard.test.ts` 會檢查它）；這份文件記的是 2026-11-28 那天看到的依據，之後程式搬動了也不改寫。

## 怎麼判斷的

- **守住**：已經有一個 CI 在跑的測試，照行為檢查這一項的核心。只是「程式看起來有做」不算，部分涵蓋也不算；寫成 `it.fails` 的測試（記的是還沒修的洞）、或測試檔裡記著同一項還沒修的漏洞，也不算。
- **不適用**：這一項講的功能 Onden 根本沒有（例如沒有 GraphQL、WebSocket、WebRTC、OAuth 授權伺服器）。
- **缺口**：程式沒做到；或做到了但沒有測試；或 ASVS 要求的文件不存在。缺口依主題分成 12 張 issue。
- **人工**：只有機器真的查不了才用。這一輪沒有任何一項需要：要求文件的項目，文件不存在就是缺口。

條文以 CC BY-SA 授權，這裡只寫編號與白話的判斷，點編號看原文。程式位置是 2026-11-28 `main` 上的行號。

## 數字

| 狀態 | 項數 |
| --- | --- |
| 守住 | 35 |
| 不適用 | 60 |
| 缺口 | 158 |
| 人工 | 0 |
| 合計（L1＋L2） | 253 |

| 章 | 守住 | 不適用 | 缺口 |
| --- | --- | --- | --- |
| V1 編碼與消毒 | 10 | 8 | 9 |
| V2 驗證與業務邏輯 | 5 | 0 | 6 |
| V3 網頁前端 | 2 | 2 | 15 |
| V4 API | 0 | 6 | 4 |
| V5 檔案處理 | 3 | 1 | 5 |
| V6 身分驗證 | 1 | 12 | 22 |
| V7 登入狀態 | 4 | 0 | 14 |
| V8 授權 | 3 | 0 | 4 |
| V9 自帶內容的權杖 | 0 | 0 | 7 |
| V10 OAuth 與 OIDC | 0 | 22 | 7 |
| V11 密碼學 | 3 | 1 | 10 |
| V12 安全連線 | 0 | 1 | 8 |
| V13 設定 | 1 | 0 | 12 |
| V14 資料保護 | 0 | 0 | 9 |
| V15 安全程式與架構 | 0 | 0 | 13 |
| V16 記錄與錯誤處理 | 3 | 0 | 13 |
| V17 WebRTC | 0 | 7 | 0 |

## 風險最高的十個缺口

風險的意思：一台連得到網路的自架筆記伺服器，這個缺口有多可能導致帳號或資料被拿走（高＝有可能；中＝少了一層該有的防護；低＝文件或小地方）。

1. [V6.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md)（風險高，#2045）沒有多因素驗證（沒有 TOTP 或通行金鑰），也沒有寫下不用的理由；登入只靠一組密碼或一次 OAuth。 — `packages/backend/src/auth.ts:179`、`packages/backend/src/auth.ts:186`
2. [V12.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md)（風險高，#2055）預設部署整個 App（含登入與登入 cookie）都走 80 埠的明文 http，https 要自己開；伺服器在不是本機的 http 網址下也不拒絕、不警告。 — `compose.yaml:154-155`、`compose.yaml:51`、`docker/nginx/nginx.conf:49`
3. [V11.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md)（風險中，#2050）沒有金鑰管理政策與生命週期。自動產生的 content/.auth-secret 會被備份不加密地打包，旁邊就是含有效登入 token 的資料庫備份，拿到一份備份的人就能做出有效的登入 cookie。 — `docs/agents/deploy.md:225`、`packages/backend/src/auth.ts:33`、`scripts/backup.sh:119`
4. [V3.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md)（風險中，#2044）App 與 API 完全沒有 CSP（nginx 的測試甚至規定還不可以有），/site 只有 frame-ancestors，只有匯出檔用 meta 帶 CSP。只回報模式的 CSP 正在另一個分支做。 — `docker/nginx/nginx.conf:53-60`、`packages/backend/src/test/nginxSecurityHeaders.test.ts:26-28`、`packages/frontend/src/components/SiteHead.astro:31`
5. [V3.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md)（風險中，#2046）登入與取得登入狀態的回應會在 JSON 內容裡附上登入 token，頁面腳本讀得到；沒有攔截移除，也沒有測試檢查 HttpOnly。 — `packages/backend/src/app.ts:217`、`packages/backend/src/auth.ts:179-213`
6. [V3.5.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md)（風險中，#2044）公開網站（/site，含站主自訂 CSS）和上傳媒體跟登入中的 App 同一個網域、共用登入 cookie，沒有分開的主機名稱。 — `docker/nginx/nginx.conf:177-184`、`packages/frontend/src/components/SiteLayout.astro:45-49`、`packages/backend/src/routes/media.ts:69`
7. [V6.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md)（風險中，#2045）登入限速只有登入函式庫的預設值（每個 IP 短時間內幾次、存在記憶體、只有正式環境才開），沒有以帳號為單位的限速；測試是自己另建一個強制開啟限速的實例，實際出貨的設定從沒被測過。 — `packages/backend/src/auth.ts:179`、`packages/backend/src/auth.ts:206`、`packages/backend/docker/Dockerfile:56`
8. [V7.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md)（風險中，#2046）人的登入沒有絕對上限：只要每天有用，到期日就一直往後延，被偷的 cookie 可以一直有效；只有臨時登入有 24 小時的硬上限。 — `packages/backend/src/auth.ts:179`
9. [V13.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md)（風險中，#2047）對外請求只用「封鎖私有位址」的黑名單，不是允許目的地的白名單；AI 服務的呼叫用一般 fetch，連到任何設定的網址。 — `packages/backend/src/services/safeFetch.ts:1-13`、`packages/backend/src/services/safeFetch.ts:23-29`、`packages/backend/src/services/agentRuntime/api/protocols/http.ts:34`
10. [V16.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md)（風險中，#2049）登入成功、失敗、註冊、登出都沒有記錄，只剩一般請求記錄看得到狀態碼。 — `packages/backend/src/auth.ts:180`、`packages/backend/src/app.ts:162`

## 不在 ASVS 範圍內、另有機制管的

ASVS 講的是一般網頁應用程式。下面幾件事跟 Onden 的安全一樣重要，但 ASVS 沒有對應的項目，所以不在對照表裡，也不算「守住」；它們各有自己的文件與守門：

- **AI 代理的寫入權限**：用 API 跑的 AI 只能提建議；用 MCP 等其他方式跑的 AI 預設可以直接寫入（`packages/backend/src/services/agentSessions.ts:374`）。工具、權限、寫入與紀錄的規則見 [AI 協作的決定](../agents/decisions-ai-collaboration.md) 與 [代理委派](../architecture/agent-delegation.md)。
- **提示注入**：筆記、RSS 文章或網頁內容裡的文字可能引導 AI 呼叫工具。現在靠的是 AI 只能用被授權的工具、只看得到它所在空間的內容、API 跑法只能提建議；沒有專門的 issue，也沒有針對它的測試。
- **傳到我的手機的碰面點（relay）**：另外部署、只存加密過的片段。設計與加密見 [碰面點](../architecture/send-to-phone-relay.md)、[配對與加密](../architecture/send-to-phone-crypto.md)，獨立安全審查在 #1582、#1626、#1736。
- **分散式同步的信任界線**：收到的資料一律驗證；不受信任的電腦只能是一次登入、不能成為節點；被接納的節點說謊不在防禦範圍內。見 [同步的信任界線](../decisions/sync-trust-line.md)。

## 缺口的 issue

| 主題 | issue | 項數 |
| --- | --- | --- |
| CSP、防快取標頭與公開網站的網域 | #2044 | 7 |
| 登入、密碼規則與多因素驗證（TOTP） | #2045 | 26 |
| 登入狀態、cookie 與權杖的時效 | #2046 | 24 |
| 對外連線（SSRF）：允許清單與每條對外呼叫 | #2047 | 4 |
| 上傳與下載的檔案處理 | #2048 | 6 |
| 錯誤回應與記錄：安全事件要記，記錄不能被偽造 | #2049 | 11 |
| 機密與加密：備份加密、登入密鑰、金鑰輪替 | #2050 | 12 |
| 相依套件與供應鏈：安全公告與更新期限 | #2051 | 3 |
| 輸入驗證、注入與輸出編碼的剩餘缺口 | #2052 | 14 |
| 授權與業務限制：配額、每人限速、欄位層級權限 | #2053 | 7 |
| 安全文件：ASVS 要求寫下來的政策與清單 | #2054 | 22 |
| 設定與部署：預設 HTTPS、HSTS、容器權限 | #2055 | 22 |

## V1 編碼與消毒

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V1.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 缺口 | 大多數輸入由框架解碼一次後才檢查，但網站頁面又對路由參數再解一次碼，也沒有測試確認「只解一次、解完才檢查」。 | `packages/frontend/src/pages/site/[slug].astro:23`<br>`packages/backend/src/modules/website/routes.ts:229`<br>`packages/backend/src/routes/media.ts:75` | #2052（風險低） |
| [V1.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 守住 | 編碼在最後輸出時才做：產生 HTML 時跳脫，head 標籤逐一跳脫屬性，筆記存成 Markdown、顯示時才消毒。 | `packages/markdown/src/siteHead.ts:146`<br>`packages/markdown/src/sanitizeSchema.ts:30`<br>`packages/frontend/src/components/siteFrame/siteModel.ts:207` | `packages/markdown/src/siteHead.test.ts::escapes every user-controlled value`<br>`packages/frontend/src/components/siteFrame/siteReading.test.tsx::a title cannot close the script element`<br>`packages/markdown/src/sanitizeBehaviour.test.ts::drops script, style and event handlers but keeps the text` |
| [V1.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 缺口 | HTML 屬性和下載檔名標頭的編碼有測試，但 RSS feed 的 XML（標題跳脫、內文 CDATA 切分）沒有用惡意標題或含 ]]> 的內文測過。 | `packages/markdown/src/siteHead.ts:148`<br>`packages/backend/src/downloadHeaders.ts:17`<br>`packages/frontend/src/pages/site/_feedResponse.ts:33`<br>`packages/frontend/src/pages/site/_siteFeedBody.ts:26` | #2052（風險低） |
| [V1.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 缺口 | 網址協定只用一份允許清單，各種變形的 javascript: 都有測試；但這一項的另一半（網址放進不同情境時依情境編碼）沒有測試。 | `packages/markdown/src/urlSchemes.ts:8`<br>`packages/markdown/src/sanitizeSchema.ts:51` | #2052（風險低） |
| [V1.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 守住 | 放進 <script> 的 JSON 會跳脫，內嵌腳本會擋 </script，唯一放進 JS 的使用者值必須符合嚴格格式。 | `packages/frontend/src/components/siteFrame/siteModel.ts:207`<br>`packages/markdown/src/siteHead.ts:82` | `packages/frontend/src/components/siteFrame/siteReading.test.tsx::a title cannot close the script element`<br>`packages/markdown/src/siteHead.test.ts::renders boolean attributes bare and neutralises a closing script tag in script text`<br>`packages/markdown/src/siteHead.test.ts::ga4 only for a measurement id: a backslash, quote or newline in it emits no script` |
| [V1.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 守住 | SQL 都用參數，拼進 SQL 的只有固定片段或經檢查的欄位名，且有注入攻擊測試。 | `packages/backend/src/db.ts:195`<br>`packages/backend/src/sqlText.ts:16`<br>`packages/backend/src/test/guards/allowlist/fileRules.ts:27` | `packages/backend/src/test/securityAttacks.integration.test.ts::B. SQL injection through /api/events filters is neutralised`<br>`packages/backend/src/test/boundarySweep.integration.test.ts::D2. query where-clause with unknown keys returns cleanly (no 500, no rows invented)`<br>`packages/backend/src/test/guards/dupPatterns.guard.test.ts::R2: LIKE/ILIKE patterns built from parameters go through utils.ts escapeLike` |
| [V1.2.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 缺口 | git 用參數陣列執行、提交編號必須是十六進位（有行為測試），但 ai-answerer 的守門只比對原始碼文字，service.mjs 裡的 execFile 不在它的清單裡，沒有行為測試。 | `packages/backend/src/git.ts:42`<br>`packages/backend/src/git.ts:57`<br>`packages/ai-answerer/src/service.mjs:2` | #2052（風險低） |
| [V1.2.6](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | 沒有 LDAP 功能。 | `packages/backend/package.json` |  |
| [V1.2.7](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | 沒有 XPath 查詢。 | `packages/backend/src/modules/rss/fetch.ts:118` |  |
| [V1.2.8](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 守住 | 伺服器沒有 TeX 引擎，數學式用 KaTeX 畫且沒開 trust（連結、圖片、HTML 指令都不生效），並限制大小與展開次數，惡意指令有測試。 | `packages/markdown/src/core.ts:257` | `packages/markdown/src/publishedRenderHostile.test.ts::%j`<br>`packages/markdown/src/pipeline.test.ts::bounds KaTeX sizes` |
| [V1.2.9](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 守住 | 用使用者文字組正規式的兩處都先跳脫特殊字元；但只有 selectionMatch.ts 那一處有測試，agentReplyBlock.ts:29 沒有（兩份各寫的跳脫函式收成一份，見 #2078）。 | `packages/markdown/src/selectionMatch.ts:15`<br>`packages/backend/src/services/agentReplyBlock.ts:29` | `packages/markdown/src/selectionMatch.test.ts::treats pattern characters as plain text` |
| [V1.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 守住 | 筆記與 RSS 文章裡的 HTML 一律經同一份消毒規則才顯示，RSS 內容存檔前也先清過。 | `packages/markdown/src/sanitizeSchema.ts:30`<br>`packages/backend/src/modules/rss/sanitize.ts:15` | `packages/markdown/src/sanitizeBehaviour.test.ts::drops script, style and event handlers but keeps the text`<br>`packages/markdown/src/publishedRenderHostile.test.ts::the vectors really are read as elements: a harmless allowed element is found by the checker`<br>`packages/backend/src/modules/rss/sanitize.test.ts::strips script/style/iframe blocks, on* handlers and javascript: urls` |
| [V1.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 缺口 | 目前程式沒有用 eval 或 new Function，但沒有 lint 規則或測試防止之後加進來。 | `packages/backend/eslint.config.js`<br>`packages/frontend/eslint.config.js` | #2052（風險低） |
| [V1.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 守住 | 要進入危險情境的值（CSS、回應標頭、SQL 欄位名、標題）都先限制字元與長度。 | `packages/site/src/css.ts:99`<br>`packages/backend/src/downloadHeaders.ts:19`<br>`packages/backend/src/sqlText.ts:16` | `packages/site/src/designHostile.test.ts::CSS over the cap is dropped, not cut into something that parses differently`<br>`packages/backend/src/test/downloadHeaders.test.ts::keeps quotes, slashes and line breaks out of the header`<br>`packages/backend/src/test/boundarySweep.integration.test.ts::A3. a title at the 500-char cap round-trips; a 10k-char title is refused (W35)` |
| [V1.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 缺口 | 上傳的 SVG 依允許清單重建、含 DOCTYPE/ENTITY 直接拒收（有測試），但同一個測試檔記著兩個還沒修的清理漏洞：沒有冒號的 xlinkhref 外部參照會留下來（svgSanitize.fuzz.test.ts:97），沒關閉的 <style 加 CR 後會留下外部 url()（svgSanitize.fuzz.test.ts:106）；兩則都寫成 it.fails，部分涵蓋不算守住。 | `packages/backend/src/services/svgSanitize.ts:18`<br>`packages/backend/src/test/svgSanitize.fuzz.test.ts:97`<br>`packages/backend/src/test/svgSanitize.fuzz.test.ts:106` | #2048（風險中） |
| [V1.3.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 守住 | Markdown 在所有地方都會消毒，網站 CSS 去掉危險語法並鎖在自己的範圍內。 | `packages/markdown/src/sanitizeSchema.ts:30`<br>`packages/site/src/css.ts:99`<br>`packages/frontend/src/components/MarkdownRenderer.tsx:155` | `packages/site/src/css.test.ts::strips @import, also when escaped`<br>`packages/site/src/css.test.ts::puts every block inside an @scope, so selectors that point outside it match nothing (GAP-246)`<br>`packages/backend/src/test/customCss.test.ts::sanitises injected CSS (no </style escape in the output)`<br>`packages/markdown/src/sanitizeBehaviour.test.ts::drops script, style and event handlers but keeps the text`<br>`packages/markdown/src/publishedRenderHostile.test.ts::%j` |
| [V1.3.6](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 缺口 | 使用者給的網址（RSS、行事曆、網頁標題）走 safeFetch（只准 http(s)、擋內網、每次轉址重查，有測試），但那是「擋私有位址」的黑名單，不是允許清單；AI 服務網址用一般 fetch。 | `packages/backend/src/services/safeFetch.ts:23-29`<br>`packages/backend/src/modules/rss/fetch.ts:113`<br>`packages/backend/src/services/agentRuntime/api/protocols/http.ts:12` | #2047（風險中） |
| [V1.3.7](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | 沒有執行期樣板引擎，樣板在建置時編譯，不會用輸入組樣板。 | `packages/backend/package.json`<br>`packages/frontend/package.json` |  |
| [V1.3.8](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | JNDI 是 Java 的東西，Onden 全是 TypeScript/Node。 | `packages/backend/package.json` |  |
| [V1.3.9](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | 沒有用 memcache。 | `packages/backend/package.json` |  |
| [V1.3.10](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 缺口 | 記錄器先組成一個字串再交給 console，標題裡的格式符號不會被解讀，但沒有測試保證。 | `packages/backend/src/logger.ts:80`<br>`packages/backend/src/logger.ts:118` | #2052（風險低） |
| [V1.3.11](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | 伺服器不寄信，邀請是擁有者自己轉交連結。 | `packages/backend/src/auth.ts` |  |
| [V1.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | 程式是記憶體安全的 TypeScript，唯一的原生解析是圖片函式庫，屬於套件更新的問題（V15）。 | `packages/backend/src/services/imageCodec.ts`<br>`packages/backend/src/services/media.ts:207` |  |
| [V1.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 守住 | 數字輸入有範圍檢查，大數字編號送進資料庫前先檢查不超過上限。 | `packages/backend/src/routes/params.ts:11`<br>`packages/backend/src/routes/aiRuntime.ts:44` | `packages/backend/src/test/boundarySweep.integration.test.ts::C2. events since: 0 ok; negative/garbage 400; bigint overflow 400 (was 500)`<br>`packages/backend/src/test/boundarySweep.integration.test.ts::D1. query limit 0 / -1 / 10^9 → clean 400 (was 500)` |
| [V1.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 不適用 | 記憶體由垃圾回收管理，沒有手動配置與釋放。 | `packages/backend/src` |  |
| [V1.5.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L1 | 缺口 | RSS 用的解析器預設不展開外部實體，但沒有測試餵含外部實體的 feed 來確認；只有 SVG 上傳有測。 | `packages/backend/src/modules/rss/fetch.ts:118`<br>`packages/backend/src/modules/rss/opml.ts:22` | #2052（風險低） |
| [V1.5.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x10-V1-Encoding-and-Sanitization.md) | L2 | 守住 | 不信任的資料只用 JSON.parse 再逐欄檢查，沒有會還原物件型別的不安全反序列化。 | `packages/backend/src/routes/params.ts:16`<br>`packages/backend/src/services/backupFile.ts:278` | `packages/backend/src/test/backupRestoreAdversarial.integration.test.ts::only the system attributes that belong to a note come back from a crafted sidecar, with values Tasks could write`<br>`packages/site/src/designHostile.test.ts::__proto__ / constructor keys in a design pollute nothing` |

## V2 驗證與業務邏輯

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V2.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L1 | 缺口 | 驗證規則只寫在程式裡，沒有文件列出每種輸入應有的格式與限制。 | `packages/backend/src/routes/params.ts:1` | #2054（風險低） |
| [V2.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L2 | 缺口 | 沒有文件說明多個欄位之間要怎麼互相吻合（例如筆記的上層與空間、任務起訖時間、邀請信箱與連結）。 | `packages/backend/src/routes/params.ts:1` | #2054（風險低） |
| [V2.1.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L2 | 缺口 | 限制散在程式裡（上傳上限、AI 呼叫頻率、標題長度），沒有文件整理每人與全站的業務限制。 | `packages/markdown/src/mediaTypes.ts:25`<br>`packages/backend/src/routes/mcpSessions.ts:27`<br>`docs/self-host/https.md:76` | #2054（風險低） |
| [V2.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L1 | 缺口 | 大多數路由用 schema 驗證，但還有一批路由檔直接讀原始輸入（見 route-input 的例外清單），用行為測試檢查的只有抽樣的一部分。 | `packages/backend/eslint-rules/route-input-exceptions.json:2`<br>`packages/backend/src/routes/params.ts:26` | #2052（風險低） |
| [V2.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L1 | 守住 | 驗證在後端執行，測試直接送前端不會送的請求，後端照樣拒絕。 | `packages/backend/src/routes/params.ts:26`<br>`packages/backend/src/httpError.ts:125` | `packages/backend/src/test/boundarySweep.integration.test.ts::A3. a title at the 500-char cap round-trips; a 10k-char title is refused (W35)`<br>`packages/backend/src/test/boundarySweep.integration.test.ts::A10. PATCH with wrong-typed fields → clean 400, node untouched (was 500)` |
| [V2.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L2 | 守住 | 相關欄位會一起檢查：筆記不能當自己的上層，邀請連結必須配對到對的信箱。 | `packages/backend/src/routes/nodes.ts` | `packages/backend/src/test/boundarySweep.integration.test.ts::A7. create with parent_id === own id does NOT persist a self-cycle (fixed)`<br>`packages/backend/src/test/memberInvite.integration.test.ts::a link presented with a different email is refused and the invite stays` |
| [V2.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L1 | 守住 | 多步驟流程不能跳步：認領邀請一定要有連結，套用備份一定要是自己上傳的那份。 | `packages/backend/src/routes/invites.ts`<br>`packages/backend/src/routes/backup.ts` | `packages/backend/src/test/memberInvite.integration.test.ts::the right email WITHOUT the link claims nothing: it falls through to a new member in no shared space`<br>`packages/backend/src/test/memberInvite.integration.test.ts::a used link is refused for any other login`<br>`packages/backend/src/test/backupRestoreAdversarial.integration.test.ts::a retry of apply returns the same job, running or done; another person's job is not found` |
| [V2.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L2 | 缺口 | 每個檔案有上限，但沒有每人或全站的儲存、匯入或筆記數量配額，一個成員可以重複上傳大檔把硬碟塞滿。 | `packages/markdown/src/mediaTypes.ts:27`<br>`packages/backend/src/routes/media.ts:39`<br>`packages/backend/src/modules/importers/obsidian/import.ts:56` | #2053（風險中） |
| [V2.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L2 | 守住 | 寫入和事件在同一個交易裡，匯入或還原失敗時不會留下一半的資料。 | `packages/backend/src/spine/eventTransaction.ts`<br>`packages/backend/src/db.ts:334` | `packages/backend/src/test/importSafety.integration.test.ts::rolls back note, newly resolved tags, baseline and events on DB failure; retry succeeds`<br>`packages/backend/src/test/backupRestoreAdversarial.integration.test.ts::a batch failing after earlier ones committed undoes the restore` |
| [V2.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L2 | 守住 | 只能用一次的東西都擋住了重複使用：同一個信箱只能有一張等待中的邀請（資料庫的唯一索引，兩個同時送只有一個成功），建議的採納與冪等還原也一樣，同時送不會被用兩次。 | `packages/backend/src/services/actors.ts:147`<br>`packages/backend/db/migrations/119_actor_invite_email.sql:22` | `packages/backend/src/test/memberInvite.integration.test.ts::one waiting invite per address; two at once give one 409, not a 500`<br>`packages/backend/src/test/aiSuggestions.integration.test.ts::two devices accepting at once: one save, the other is told it was decided`<br>`packages/backend/src/test/eventRestoreAtomicity.integration.test.ts::concurrent restore-as-new requests with one key create only one copy` |
| [V2.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x11-V2-Validation-and-Business-Logic.md) | L2 | 缺口 | 只有登入、AI 呼叫和行事曆更新有頻率限制；登入後的一般 API（上傳、匯入、建筆記、發布、訂閱）沒有，JSON 請求大小也只靠 nginx 限制、後端本身不限。 | `packages/backend/src/services/agentTools/rateLimit.ts:5`<br>`packages/backend/src/routes/mcpSessions.ts:47`<br>`packages/backend/src/test/requestBodyLimit.integration.test.ts:46` | #2053（風險中） |

## V3 網頁前端

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V3.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 缺口 | 上傳的檔案（PDF、文字檔、SVG 等）直接在 App 同一個網域內聯顯示，只有 SVG 加了沙盒 CSP，沒有下載型 Content-Disposition 或 Sec-Fetch 檢查，SVG 沙盒標頭也沒有測試。 | `packages/backend/src/routes/media.ts:103-119`<br>`packages/markdown/src/mediaTypes.ts:67-86` | #2048（風險中） |
| [V3.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 缺口 | React 預設會跳脫文字，但有幾處直接用 innerHTML／dangerouslySetInnerHTML，沒有守門測試限制它們只能放清理過的內容。 | `packages/frontend/src/components/MarkdownRenderer.tsx:158`<br>`packages/frontend/src/lib/editorMath.ts:94`<br>`packages/frontend/src/lib/embedDom.ts:96`<br>`packages/frontend/src/modules/review/ReviewPanel.tsx:472` | #2052（風險低） |
| [V3.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 缺口 | 登入 cookie 只有在網址是 https 時才會加 Secure 和 __Secure- 前綴（compose 預設是 http），邀請 cookie 沒有 Secure，也沒有任何測試檢查 cookie 屬性。 | `packages/backend/src/auth.ts:185`<br>`packages/backend/src/auth.ts:206`<br>`compose.yaml:51`<br>`packages/frontend/src/lib/invite.ts:24-26` | #2046（風險中） |
| [V3.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | SameSite=Lax 只靠登入函式庫的預設值，沒有測試檢查登入 cookie 的 SameSite。 | `packages/backend/src/auth.ts:206`<br>`packages/frontend/src/lib/invite.ts:25` | #2046（風險低） |
| [V3.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | 沒有任何 cookie 用 __Host- 前綴；登入 cookie 最多只有 __Secure-，邀請 cookie 沒有前綴。 | `packages/backend/src/auth.ts:206`<br>`packages/frontend/src/lib/invite.ts:17` | #2046（風險低） |
| [V3.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | 登入與取得登入狀態的回應會在 JSON 內容裡附上登入 token，頁面腳本讀得到；沒有攔截移除，也沒有測試檢查 HttpOnly。 | `packages/backend/src/app.ts:217`<br>`packages/backend/src/auth.ts:179-213` | #2046（風險中） |
| [V3.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 缺口 | 沒有任何地方送 HSTS 標頭：nginx 沒加，選用的 Caddy 也沒設定。 | `docker/nginx/nginx.conf:58-60`<br>`docker/caddy/Caddyfile:10-17` | #2055（風險中） |
| [V3.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 缺口 | 後端只回應名單內的來源（正式環境拒絕 *），但名單永遠多加 http://localhost 與 capacitor://localhost 並允許帶憑證，也沒有後端測試確認名單外的來源拿不到允許標頭。 | `packages/backend/src/app.ts:94-100`<br>`packages/backend/src/app.ts:122-132` | #2055（風險低） |
| [V3.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | App 與 API 完全沒有 CSP（nginx 的測試甚至規定還不可以有），/site 只有 frame-ancestors，只有匯出檔用 meta 帶 CSP。只回報模式的 CSP 正在另一個分支做。 | `docker/nginx/nginx.conf:53-60`<br>`packages/backend/src/test/nginxSecurityHeaders.test.ts:26-28`<br>`packages/frontend/src/components/SiteHead.astro:31` | #2044（風險中） |
| [V3.4.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | nosniff 由 nginx 加（測試只讀設定文字），後端 API 本身不送，桌面版轉送 /api 的回應也沒有。 | `docker/nginx/nginx.conf:56-59`<br>`packages/backend/src/test/nginxSecurityHeaders.test.ts:12`<br>`packages/desktop/src/webServer.mjs:51-55` | #2044（風險低） |
| [V3.4.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | Referrer-Policy 只有 nginx 設、測試只讀設定文字，桌面版伺服器沒有送。 | `docker/nginx/nginx.conf:60`<br>`packages/desktop/src/webServer.mjs:99-105` | #2044（風險低） |
| [V3.4.6](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | App 與 API 的防嵌入只靠 X-Frame-Options，CSP frame-ancestors 只有 /site 頁有，也沒有行為測試。 | `docker/nginx/nginx.conf:43-46`<br>`packages/frontend/src/components/SiteHead.astro:31-32`<br>`packages/desktop/src/webServer.mjs:104` | #2044（風險低） |
| [V3.5.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 守住 | 帶 cookie 的寫入若 Origin 不是自己就拒絕，與 Content-Type 無關。 | `packages/backend/src/app.ts:198-208` | `packages/backend/src/test/originGuard.test.ts::refuses a cookie write from a foreign origin`<br>`packages/backend/src/test/originGuard.test.ts::does not take a lookalike host for the server's own`<br>`packages/backend/src/test/originGuard.test.ts::lets the listed origin and this server's own host through` |
| [V3.5.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 守住 | API 不靠預檢請求：來源守門對外來 Origin 的寫入與 MCP 一律拒絕。 | `packages/backend/src/app.ts:188-208` | `packages/backend/src/test/originGuard.test.ts::refuses a cookie write from a foreign origin`<br>`packages/backend/src/test/originGuard.test.ts::refuses the MCP endpoint from a foreign origin, even for a read method` |
| [V3.5.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L1 | 缺口 | 寫入都用 POST／PUT／PATCH／DELETE，但沒有測試保證 GET 不改狀態，有些 GET 會觸發對外抓取或建索引。 | `packages/backend/src/app.ts:198-202`<br>`packages/backend/src/modules/rss/routes.ts:236-244`<br>`packages/backend/src/modules/website/routes.ts:226-232` | #2053（風險低） |
| [V3.5.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | 公開網站（/site，含站主自訂 CSS）和上傳媒體跟登入中的 App 同一個網域、共用登入 cookie，沒有分開的主機名稱。 | `docker/nginx/nginx.conf:177-184`<br>`packages/frontend/src/components/SiteLayout.astro:45-49`<br>`packages/backend/src/routes/media.ts:69` | #2044（風險中） |
| [V3.5.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 不適用 | 沒有接收其他視窗 postMessage 的監聽器，只有同源的 Worker／Service Worker／SSE 通道。 | `packages/frontend/public/sw.js:82-86`<br>`packages/frontend/src/lib/browserAppMedia.ts:50-54` |  |
| [V3.7.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 不適用 | 沒有使用 Flash、Java applet 這類已淘汰的外掛技術。 | `packages/markdown/src/sanitizeSchema.ts:34` |  |
| [V3.7.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x12-V3-Web-Frontend-Security.md) | L2 | 缺口 | 程式沒有自己的伺服器端轉址；唯一的 OAuth 回呼網址靠登入函式庫的信任來源檢查，沒有測試確認外部網址會被拒絕。 | `packages/frontend/src/components/LoginForm.tsx:76`<br>`packages/backend/src/auth.ts:207-212` | #2052（風險低） |

## V4 API

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V4.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L1 | 缺口 | 多數文字回應有 charset，但 SVG 等類型沒有，也沒有測試全面檢查 Content-Type 與 charset。 | `packages/backend/src/routes/media.ts:104`<br>`packages/markdown/src/mediaTypes.ts:71` | #2055（風險低） |
| [V4.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 缺口 | 選用的 Caddy 會把所有 http 請求（含 /api）自動轉到 https，API 用 http 送出不會被發現。 | `docker/caddy/Caddyfile:10-17` | #2055（風險低） |
| [V4.1.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 缺口 | nginx／Caddy 會覆寫 X-Real-IP 與 X-Forwarded-For，但伺服器端只有讀設定文字的測試；X-Forwarded-Proto 會被原樣轉送，直接連後端時會信任任何 X-Real-IP。 | `docker/nginx/nginx.conf:34-37`<br>`docker/caddy/Caddyfile:13-16`<br>`packages/backend/src/authClientIp.ts:7-9` | #2055（風險低） |
| [V4.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 缺口 | HTTP 訊息邊界交給 nginx 與 Node 預設解析，沒有測試用衝突的 Transfer-Encoding／Content-Length 驗證整條代理鏈。 | `docker/nginx/nginx.conf:111-121`<br>`packages/desktop/src/webServer.mjs:49-62` | #2055（風險低） |
| [V4.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 不適用 | 沒有 GraphQL，API 是 REST。 | `packages/backend/src/app.ts:383-436` |  |
| [V4.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 不適用 | 沒有 GraphQL，就沒有 introspection 問題。 | `packages/backend/src/app.ts:383-436` |  |
| [V4.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L1 | 不適用 | 沒有 WebSocket，即時更新用 SSE。 | `docker/nginx/nginx.conf:68-80` |  |
| [V4.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 不適用 | 沒有 WebSocket 握手；SSE 是一般需要登入的 GET。 | `docker/nginx/nginx.conf:68-80` |  |
| [V4.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 不適用 | 沒有 WebSocket，也就沒有專用的 WebSocket token。 | `docker/nginx/nginx.conf:68-80` |  |
| [V4.4.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x13-V4-API-and-Web-Service.md) | L2 | 不適用 | 沒有 WebSocket，不存在從 HTTPS 登入轉成 WebSocket 的流程。 | `docker/nginx/nginx.conf:68-80` |  |

## V5 檔案處理

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V5.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L2 | 缺口 | 允許的檔案類型與大小（含解壓上限）只寫在程式常數，沒有文件按上傳功能列出，也沒寫遇到惡意檔案怎麼處理。 | `packages/markdown/src/mediaTypes.ts:60`<br>`packages/backend/src/services/backupFile.ts:17` | #2054（風險低） |
| [V5.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L1 | 守住 | 上傳依類型限制大小，後端在讀進記憶體前就擋，備份上傳超過上限也會拒絕。 | `packages/backend/src/routes/media.ts:30`<br>`packages/markdown/src/mediaTypes.ts:45`<br>`docker/nginx/nginx.conf:98` | `packages/backend/src/test/mediaUpload.integration.test.ts::refuses a file over its type's cap with file_too_large and the cap`<br>`packages/backend/src/test/mediaUpload.integration.test.ts::refuses a request over MAX_MEDIA_REQUEST_BYTES before reading it`<br>`packages/backend/src/test/backupUploadCap.test.ts::refuses an upload over the configured cap, by its stated length and by what arrives` |
| [V5.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L1 | 缺口 | 圖片會解碼或重新編碼，PDF/Office 會檢查檔頭，但音訊、影片、.eml、.txt 只看副檔名、不檢查內容。 | `packages/backend/src/services/media.ts:178`<br>`packages/backend/src/services/media.ts:194` | #2048（風險低） |
| [V5.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L2 | 缺口 | 備份 zip 在解開前會檢查解壓大小和壓縮比，也限制檔案數量，但沒有測試涵蓋「檔案太多」的拒絕。 | `packages/backend/src/services/backupFile.ts:181`<br>`packages/backend/src/services/backupFile.ts:299` | #2048（風險低） |
| [V5.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L1 | 不適用 | 伺服器沒有任何會執行上傳檔的機制，媒體由後端以固定類型串流送出。 | `packages/backend/src/services/mediaStore.ts:11`<br>`packages/backend/src/routes/media.ts:103` |  |
| [V5.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L1 | 守住 | 存檔用隨機名稱，讀檔名必須是媒體編號，zip 內的 ..、絕對路徑、符號連結都拒絕。 | `packages/backend/src/services/mediaStore.ts:24`<br>`packages/backend/src/routes/media.ts:75`<br>`packages/backend/src/services/backupFile.ts:13` | `packages/backend/src/test/mediaUpload.integration.test.ts::GET serves only media ids: traversal and temporaries are 404`<br>`packages/backend/src/test/backupRestore.integration.test.ts::refuses unsafe and unexpected entries, broken files and oversized uploads`<br>`packages/backend/src/test/exportLinksAndPaths.test.ts::a trashed note's slug can't make a nested or escaping path` |
| [V5.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L2 | 缺口 | 匯出、備份與筆記下載都有乾淨的下載檔名，但媒體（含 docx、eml、pdf、txt 附件）直接內嵌送出、沒有下載檔名標頭。 | `packages/backend/src/routes/media.ts:103`<br>`packages/backend/src/downloadHeaders.ts:17` | #2048（風險低） |
| [V5.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L2 | 守住 | 所有下載檔名都由同一個函式處理：去掉控制字元、引號、斜線，並限制長度。 | `packages/backend/src/downloadHeaders.ts:19` | `packages/backend/src/test/downloadHeaders.test.ts::keeps quotes, slashes and line breaks out of the header`<br>`packages/backend/src/test/downloadHeaders.test.ts::keeps a Chinese title readable in filename*` |
| [V5.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x14-V5-File-Handling.md) | L2 | 缺口 | 上傳與匯入的檔案在其他成員下載前沒有經過防毒掃描。 | `packages/backend/src/services/media.ts:194` | #2048（風險低） |

## V6 身分驗證

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V6.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 文件只說「用真實 IP 限速擋暴力破解」，沒寫限速數字、在哪裡設定（其實是 better-auth 預設值），也沒說怎麼避免被惡意鎖帳號。 | `docs/decisions/login-no-code-real-ip.md:13`<br>`packages/backend/src/authClientIp.ts:10`<br>`packages/backend/src/auth.ts:179` | #2054（風險低） |
| [V6.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 沒有文件列出密碼不能用的情境字詞（例如產品名或伺服器名稱）。 | `packages/markdown/src/sharedContract.ts:117`<br>`packages/backend/src/auth.ts:186` | #2054（風險低） |
| [V6.1.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 登入途徑有好幾條（帳密、GitHub/Google、AI 金鑰、臨時登入、開發用的本機來源後門、本機版內建帳號），但沒有一份文件把它們和各自的防護列在一起。 | `packages/backend/src/app.ts:235`<br>`packages/backend/src/auth.ts:103`<br>`packages/backend/src/services/agentTokens.ts:8`<br>`packages/backend/src/services/participantSessions.ts:40`<br>`packages/backend/src/browser/localSession.ts:18` | #2054（風險低） |
| [V6.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 最短 8 個字元（不是建議的 15），而且沒有後端測試確認實際的登入設定在註冊時會拒絕太短的密碼。 | `packages/markdown/src/sharedContract.ts:117`<br>`packages/backend/src/auth.ts:188`<br>`packages/frontend/src/components/LoginForm.tsx:189` | #2045（風險低） |
| [V6.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | App 裡沒有改密碼的畫面，只有登入函式庫原生的端點；救援文件卻叫人「到設定改密碼」，設定裡沒有這個選項。 | `packages/backend/src/app.ts:217`<br>`docs/self-host/recovery.md:35`<br>`packages/frontend/src/settings/AccountSetting.tsx:85` | #2045（風險中） |
| [V6.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 登入函式庫改密碼時要求輸入目前密碼，但 Onden 沒有測試，也沒有用到它的畫面。 | `packages/backend/src/auth.ts:179` | #2045（風險低） |
| [V6.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 密碼只檢查長度；註冊、改密碼或管理員重設時，都沒有比對常見密碼清單。 | `packages/backend/src/auth.ts:186`<br>`packages/backend/src/services/adminAccounts.ts:66` | #2045（風險中） |
| [V6.2.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 程式對密碼組成沒有規定（只看長度），但沒有測試釘住這點。 | `packages/backend/src/auth.ts:186`<br>`packages/backend/src/services/adminAccounts.ts:66` | #2045（風險低） |
| [V6.2.6](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 密碼欄是 type=password，但沒有 CI 會跑的測試檢查這點。 | `packages/frontend/src/components/LoginForm.tsx:183` | #2045（風險低） |
| [V6.2.7](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 表單有設密碼的 autocomplete，也沒擋貼上，但沒有測試確認密碼管理器和貼上一直能用。 | `packages/frontend/src/components/LoginForm.tsx:184` | #2045（風險低） |
| [V6.2.8](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 超過上限的密碼會被拒絕而不是截斷，但沒有測試確認密碼是照輸入原樣比對。 | `packages/markdown/src/sharedContract.ts:118` | #2045（風險低） |
| [V6.2.9](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 上限是 128，所以 64 字元的密碼可以用，但沒有測試用長密碼註冊或登入過。 | `packages/markdown/src/sharedContract.ts:118`<br>`packages/backend/src/auth.ts:189` | #2045（風險低） |
| [V6.2.10](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | Onden has no password expiry or forced rotation at all: the auth config sets none and nothing stores a password age. | `packages/backend/src/auth.ts:186` |  |
| [V6.2.11](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 沒有情境字詞清單，所以像產品名稱這種密碼也擋不住。 | `packages/backend/src/auth.ts:186` | #2045（風險低） |
| [V6.2.12](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 註冊和改密碼時都不比對外洩密碼資料（沒有離線清單，也沒有 k-匿名查詢）。 | `packages/backend/src/auth.ts:186`<br>`packages/backend/src/services/adminAccounts.ts:66` | #2045（風險中） |
| [V6.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 登入限速只有登入函式庫的預設值（每個 IP 短時間內幾次、存在記憶體、只有正式環境才開），沒有以帳號為單位的限速；測試是自己另建一個強制開啟限速的實例，實際出貨的設定從沒被測過。 | `packages/backend/src/auth.ts:179`<br>`packages/backend/src/auth.ts:206`<br>`packages/backend/docker/Dockerfile:56` | #2045（風險中） |
| [V6.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 伺服器一開始沒有任何登入帳號（第一個註冊的人是擁有者，System 角色不能登入），但沒有測試確認；本機版有個密碼公開的固定帳號，伺服器上沒有東西擋這組密碼。 | `packages/backend/src/auth.ts:122`<br>`packages/backend/src/browser/localSession.ts:18`<br>`packages/backend/src/services/freshProof.ts:124` | #2045（風險低） |
| [V6.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 沒有多因素驗證（沒有 TOTP 或通行金鑰），也沒有寫下不用的理由；登入只靠一組密碼或一次 OAuth。 | `packages/backend/src/auth.ts:179`<br>`packages/backend/src/auth.ts:186` | #2045（風險高） |
| [V6.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 各條途徑各有測過的限制（開發後門在正式環境強制關閉、bearer 金鑰只能用在 MCP），但沒有清單證明沒有別的途徑，而且只用 OAuth 的帳號做不到同等的再次驗證。 | `packages/backend/src/app.ts:235`<br>`packages/backend/src/app.ts:255`<br>`packages/backend/src/app.ts:273`<br>`packages/backend/src/nativeBypass.ts:1` | #2045（風險低） |
| [V6.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 缺口 | 管理員重設會產生夠強的隨機暫時密碼，但它不會過期也不強制更換，結果會變成長期密碼；邀請連結只能用一次，但可以撐 14 天。 | `packages/backend/src/admin.ts:29`<br>`docs/self-host/recovery.md:34`<br>`packages/backend/src/services/actorInvites.ts:19` | #2045（風險中） |
| [V6.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L1 | 不適用 | There are no password hints or secret questions anywhere in the backend or frontend. | `packages/frontend/src/components/LoginForm.tsx:179` |  |
| [V6.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 守住 | 忘記密碼只能由管理員在伺服器上下指令重設（沒有寄信重設）；重設會結束該帳號所有登入，也沒有多因素可被繞過。 | `docs/self-host/recovery.md:6`<br>`packages/backend/src/services/adminAccounts.ts:80`<br>`packages/backend/src/services/adminAccounts.ts:94` | `packages/backend/src/test/adminAccounts.integration.test.ts::reset-password: old password and old sessions stop working, the new one signs in` |
| [V6.4.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There is no MFA, so there is no lost-factor flow. | `packages/backend/src/auth.ts:179` |  |
| [V6.5.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There are no lookup secrets, out-of-band codes or TOTP. | `packages/backend/src/auth.ts:179` |  |
| [V6.5.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There are no lookup secrets (no recovery or backup codes). | `packages/backend/src/auth.ts:179` |  |
| [V6.5.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There are no lookup secrets, out-of-band codes or TOTP seeds. | `packages/backend/src/auth.ts:179` |  |
| [V6.5.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There are no lookup secrets or out-of-band authentication codes. | `packages/backend/src/auth.ts:179` |  |
| [V6.5.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There are no out-of-band requests or TOTP (the short fresh-proof ticket re-checks the password; it is not a factor). | `packages/backend/src/auth.ts:179` |  |
| [V6.6.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There is no phone or SMS one-time code. | `packages/backend/src/auth.ts:179` |  |
| [V6.6.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There is no out-of-band sign-in; the pairing digits are a compare-the-screens check for send-to-phone, not a way into an account. | `packages/pairing/src/pairing.ts:107` |  |
| [V6.6.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There is no code-based out-of-band sign-in (the pairing digits are compared by eye, not sent to the server). | `packages/pairing/src/pairing.ts:107` |  |
| [V6.8.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 登入函式庫以「提供者＋對方的使用者 id」記帳號，只靠已驗證的 email 跨提供者連結，但 Onden 沒有測試確認一個提供者不能接管另一個提供者或密碼使用者的帳號。 | `packages/backend/src/auth.ts:103` | #2045（風險低） |
| [V6.8.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 登入函式庫會驗 ID token 的簽章，但 Onden 沒有測試確認偽造的 ID token 會被拒絕。 | `packages/backend/src/app.ts:217` | #2045（風險低） |
| [V6.8.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 不適用 | There is no SAML: the only identity providers are GitHub and Google over OAuth/OIDC. | `packages/backend/src/auth.ts:103` |  |
| [V6.8.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x15-V6-Authentication.md) | L2 | 缺口 | 再次驗證對只用 OAuth 的帳號直接拒絕，而不是請提供者重新驗證；也沒有文件寫明提供者登入的強度。 | `packages/backend/src/services/freshProof.ts:31`<br>`packages/backend/src/services/freshProof.ts:50` | #2045（風險低） |

## V7 登入狀態

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V7.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 登入狀態的時效是登入函式庫預設值（7 天，每天自動延長），沒有文件寫下來，也沒說明理由。 | `packages/backend/src/auth.ts:179` | #2054（風險低） |
| [V7.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 沒有文件說一個帳號可以同時有幾個登入、到上限時怎麼處理；程式裡也沒有上限。 | `packages/backend/src/auth.ts:179` | #2054（風險低） |
| [V7.1.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 有 GitHub/Google 登入，但沒有文件說明 Onden 的登入和提供者那邊的登入怎麼對應（時效、登出、再驗證）。 | `packages/backend/src/auth.ts:93` | #2054（風險低） |
| [V7.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L1 | 守住 | 每個非公開請求都在伺服器端查資料庫裡的登入狀態（沒有 cookie 快取），刪掉的登入會立刻被拒。 | `packages/backend/src/app.ts:235`<br>`packages/backend/src/app.ts:262`<br>`packages/backend/src/app.ts:366` | `packages/backend/src/test/crossWorkspaceReadSweep.integration.test.ts::anonymous → 401 everywhere except the public allowlist (which must not 5xx or show A's restricted space)`<br>`packages/backend/src/test/memberRemoval.integration.test.ts::only the owner can remove; removal records the identity and ends the member's sessions` |
| [V7.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L1 | 缺口 | 人的登入每次都會產生新 token，但沒有測試確認；AI 用的金鑰則是長期固定的金鑰，過期時間可選、預設不過期。 | `packages/backend/src/services/actors.ts:434`<br>`packages/backend/src/services/agentTokens.ts:12` | #2046（風險低） |
| [V7.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L1 | 缺口 | 登入 token 來自密碼學等級亂數、長度足夠，臨時登入與 AI 金鑰是 32 個隨機 bytes，但沒有測試檢查登入 token 的隨機性或長度。 | `packages/backend/src/services/participantSessions.ts:79`<br>`packages/backend/src/services/agentTokens.ts:14` | #2046（風險低） |
| [V7.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L1 | 缺口 | 登入時會建立新的登入狀態，但沒有測試確認；再次驗證只發一次性票券，不會換掉登入 token。 | `packages/backend/src/services/freshProof.ts:14` | #2046（風險低） |
| [V7.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 唯一的閒置逾時是登入函式庫預設的 7 天，Onden 沒有自己設定、沒有說明理由，也沒有測試。 | `packages/backend/src/auth.ts:179` | #2046（風險中） |
| [V7.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 人的登入沒有絕對上限：只要每天有用，到期日就一直往後延，被偷的 cookie 可以一直有效；只有臨時登入有 24 小時的硬上限。 | `packages/backend/src/auth.ts:179` | #2046（風險中） |
| [V7.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L1 | 缺口 | 登出會在伺服器刪掉那筆登入，但沒有測試在登出後確認舊 cookie 被拒；前端測試把這個呼叫換成假的。 | `packages/frontend/src/lib/signOut.ts:29` | #2046（風險低） |
| [V7.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L1 | 守住 | 移除成員會刪掉他所有登入並留下移除紀錄，舊 cookie 會得到 401，重新登入也讀不到東西；他開的臨時登入和發出的金鑰也一起失效。 | `packages/backend/src/services/memberRemovals.ts:37`<br>`packages/backend/src/services/agentTokens.ts:97` | `packages/backend/src/test/memberRemoval.integration.test.ts::only the owner can remove; removal records the identity and ends the member's sessions`<br>`packages/backend/src/test/memberRemoval.integration.test.ts::signing in again does not re-create the actor or read anything`<br>`packages/backend/src/test/participantSessions.integration.test.ts::ending the person's sessions at once (a person who is removed) ends each and drops its membership` |
| [V7.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 管理員重設會結束所有登入（有測試），但因為沒有改密碼的畫面，使用者自己改密碼後沒有機會選擇登出其他裝置。 | `packages/backend/src/services/adminAccounts.ts:94` | #2046（風險中） |
| [V7.4.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 守住 | 登出在頂列頭像後面的帳號選單裡；那是每個已登入頁面都有的外框，手機和桌面都一樣。 | `packages/frontend/src/components/AccountPanel.tsx:46`<br>`packages/frontend/src/settings/AccountSetting.tsx:85` | `packages/frontend/src/test/ShellAccountActions.test.tsx::shows the current account and does not offer admin actions to an editor`<br>`packages/frontend/src/test/ShellAccountActions.test.tsx::phone: the sheet lists identity, sync, Settings, then the account actions` |
| [V7.4.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 守住 | 管理指令可以結束某個使用者的所有登入；要結束所有人的登入只能換掉登入用的密鑰（有文件，沒測試）。 | `packages/backend/src/services/adminAccounts.ts:105`<br>`docs/self-host/recovery.md:53` | `packages/backend/src/test/adminAccounts.integration.test.ts::sessions revoke ends every session and leaves the password alone` |
| [V7.5.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 改 email 被登入函式庫預設關掉、改密碼要目前密碼，但兩者都沒測試；建立 AI 金鑰（長期憑證）不用再次驗證。 | `packages/backend/src/services/freshProof.ts:50`<br>`packages/backend/src/services/actors.ts:434` | #2046（風險中） |
| [V7.5.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 使用者在 App 裡看不到也結束不了自己的登入；只有登入函式庫原生的列出／撤銷端點。 | `packages/frontend/src/settings/AccountSetting.tsx:85` | #2046（風險中） |
| [V7.6.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | OAuth 登入會建立一般的 Onden 登入（會自動延長），和提供者那邊的登入無關；沒有文件說明這點。 | `packages/backend/src/auth.ts:93` | #2054（風險低） |
| [V7.6.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x16-V7-Session-Management.md) | L2 | 缺口 | 只有使用者送出登入表單或按提供者按鈕才會建立登入，但沒有測試確認不經使用者操作就建不出登入。 | `packages/backend/src/app.ts:217`<br>`packages/frontend/src/components/LoginForm.tsx:102` | #2046（風險低） |

## V8 授權

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V8.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x17-V8-Authorization.md) | L1 | 缺口 | 功能層級與資料層級的權限規則有寫下來，但 spaces.md 標題仍是「設計草案」，裡面混著已被取代的角色名稱；要整理成一份現行的規則頁，並和 spine/spaceAccess.ts、spine/authority.ts 對齊。 | `docs/architecture/spaces.md:15`<br>`docs/architecture/spaces.md:233`<br>`docs/architecture/spaces.md:270`<br>`docs/decisions/identity-owner-member.md:11` | #2054（風險低） |
| [V8.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x17-V8-Authorization.md) | L2 | 缺口 | 沒有一份文件列出每個角色對各欄位的讀寫規則，只有零星提到（成員清單裡的工作階段只給擁有者看、底線開頭的保留鍵、AI 只能提案改發布狀態）。 | `docs/architecture/spaces.md:350`<br>`docs/architecture/spaces.md:333` | #2054（風險低） |
| [V8.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x17-V8-Authorization.md) | L1 | 守住 | 除了明列的公開路徑，每個路由都要先認出操作者；AI 金鑰只能用在 /api/mcp；擁有者專屬的操作有把關。測試從路由表自動列出每個 GET 與寫入路由來掃。 | `packages/backend/src/app.ts:233`<br>`packages/backend/src/app.ts:260`<br>`packages/backend/src/app.ts:277`<br>`packages/backend/src/spine/authority.ts:258` | `packages/backend/src/test/permissionMatrix.test.ts::(a) anonymous → 401 everywhere except the explicitly public surface`<br>`packages/backend/src/test/writePermissionMatrix.integration.test.ts::(a) anonymous → 401 on every write route`<br>`packages/backend/src/test/writePermissionMatrix.integration.test.ts::(d) bearer token with an agent in no space → 403 token_scope outside /api/mcp/*`<br>`packages/backend/src/test/httpRoutes.test.ts::denies a non-admin actor with owner_only 403 (route gate fires)`<br>`packages/backend/src/test/permissionMatrix.test.ts::(c) bearer token with empty space scope: confined to /api/mcp/*, restricted content ABSENT everywhere` |
| [V8.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x17-V8-Authorization.md) | L1 | 缺口 | 物件存取由空間成員資格決定，掃描測試拿別的空間的 id 打每個路由都拒絕；但掃描自己記著一個已知漏洞（KNOWN_GAPS）：只能看的成員存 RSS 文章時，會改到所有人共用的那一列，標成「已存成某篇筆記」。 | `packages/backend/src/services/readPolicy.ts:39`<br>`packages/backend/src/spine/spaceAccess.ts:63`<br>`packages/backend/src/test/writePermissionMatrix.integration.test.ts:424-436` | #2053（風險中） |
| [V8.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x17-V8-Authorization.md) | L2 | 缺口 | 有幾條欄位層級的規則各自有測試，但沒有系統性檢查每個角色在回應裡看得到哪些欄位、在請求裡能改哪些欄位。 | `packages/backend/src/test/boundarySweep.integration.test.ts:284`<br>`packages/backend/src/test/participantSessions.integration.test.ts:540` | #2053（風險低） |
| [V8.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x17-V8-Authorization.md) | L1 | 守住 | 權限判斷在後端做；唯一能被用戶端操控的捷徑（看 Origin 給管理者的開發用後門）在正式環境強制關閉。測試直接打 API，不經過前端。 注意：寫入掃描豁免了一條已知漏洞（只能看的成員存 RSS 文章會改到共用的那一列），記在 V8.2.2。 | `packages/backend/src/app.ts:255`<br>`packages/backend/src/nativeBypass.ts:16`<br>`packages/backend/src/spine/authority.ts:258` | `packages/backend/src/test/writePermissionMatrix.integration.test.ts::(b) view-only member aimed at V: never 2xx, V unchanged`<br>`packages/backend/src/test/nativeBypass.test.ts::is force-disabled in production EVEN with ALLOW_NATIVE_BYPASS=1 (the footgun)`<br>`packages/backend/src/test/httpRoutes.test.ts::a matching cookie resolves its actual actor, without accepting an actor chosen by the header` |
| [V8.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x17-V8-Authorization.md) | L2 | 守住 | 工作區與空間就是租戶；測試讓別的工作區的擁有者把每個請求對準另一個工作區的 id，確認拿不到、也改不了。 | `packages/backend/src/test/crossWorkspaceReadSweep.integration.test.ts:13`<br>`packages/backend/src/test/crossWorkspaceWriteSweep.integration.test.ts:1` | `packages/backend/src/test/crossWorkspaceReadSweep.integration.test.ts::B's owner: no 5xx on any GET, and nothing of A in any body (A's open and restricted objects both aimed at)`<br>`packages/backend/src/test/crossWorkspaceReadSweep.integration.test.ts::/api/bootstrap and /api/sync answer B with B's own data, whatever workspace the request tries to name`<br>`packages/backend/src/test/crossWorkspaceWriteSweep.integration.test.ts::cross: C's owner, every id A's → refused, nothing of A changes or leaks`<br>`packages/backend/src/test/crossWorkspaceWriteSweep.integration.test.ts::mixed: C's own path, body pointing at A's objects → refused, nothing of A changes or leaks` |

## V9 自帶內容的權杖

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V9.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x18-V9-Self-contained-Tokens.md) | L1 | 缺口 | 唯一會收的自帶內容 token 是 Google ID token（有設定 Google 登入時），由登入函式庫驗簽，但 Onden 沒有測試；登入 cookie、AI 金鑰、臨時登入、邀請都是查雜湊的隨機值。 | `packages/backend/src/auth.ts:192` | #2046（風險低） |
| [V9.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x18-V9-Self-contained-Tokens.md) | L1 | 缺口 | Google ID token 的演算法由登入函式庫限制在固定清單，但 Onden 沒有測試釘住。 | `packages/backend/src/auth.ts:192` | #2046（風險低） |
| [V9.1.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x18-V9-Self-contained-Tokens.md) | L1 | 缺口 | Google ID token 的驗證金鑰固定從 Google 取得、不看 token 標頭，但 Onden 沒有測試。 | `packages/backend/src/auth.ts:192` | #2046（風險低） |
| [V9.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x18-V9-Self-contained-Tokens.md) | L1 | 缺口 | Google ID token 的到期時間由函式庫檢查，Onden 沒有測試。 | `packages/backend/src/auth.ts:192` | #2046（風險低） |
| [V9.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x18-V9-Self-contained-Tokens.md) | L2 | 缺口 | Google ID token 只用來登入，但沒有測試確認那個入口會拒絕別種 token。 | `packages/backend/src/auth.ts:192` | #2046（風險低） |
| [V9.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x18-V9-Self-contained-Tokens.md) | L2 | 缺口 | 函式庫驗 Google ID token 時會比對對象是不是自己的用戶端，Onden 沒有測試。 | `packages/backend/src/auth.ts:103` | #2046（風險低） |
| [V9.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x18-V9-Self-contained-Tokens.md) | L2 | 缺口 | Onden 自己發的自帶內容 token 只有 Web Push 的 VAPID 簽章，同一把金鑰給多個推播服務；函式庫會把對象設成各推播服務，但沒有測試。 | `packages/backend/src/services/webPush.ts:10`<br>`packages/backend/src/services/webPush.ts:33` | #2046（風險低） |

## V10 OAuth 與 OIDC

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V10.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 缺口 | GitHub／Google 的存取與更新權杖以明文存在資料庫，而 /api/auth/* 也開放了函式庫取得這些權杖的端點，前端腳本拿得到；沒有測試。 | `packages/backend/src/app.ts:217`<br>`packages/backend/src/auth.ts:192` | #2046（風險低） |
| [V10.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 缺口 | 函式庫每次社群登入都產生隨機 state 與 PKCE 並綁在同一個瀏覽器，但 Onden 完全沒有社群登入流程的測試。 | `packages/backend/src/auth.ts:192` | #2045（風險低） |
| [V10.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 缺口 | OAuth 回呼的 CSRF 由函式庫的 state 檢查加 PKCE 擋住，但沒有測試送偽造的 state。 | `packages/backend/src/auth.ts:103` | #2045（風險低） |
| [V10.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 缺口 | 同時設定 GitHub 與 Google 就有兩個授權伺服器；函式庫每個服務商用不同的回呼路徑，但沒有測試混淆攻擊。 | `packages/backend/src/auth.ts:103` | #2045（風險低） |
| [V10.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | Onden 不收 OAuth 存取權杖；AI 用的金鑰是 Onden 自己發的不透明 token，用雜湊查表。它們的範圍在 V8 底下檢查。 | `packages/backend/src/services/agentTokens.ts:14`<br>`packages/backend/src/app.ts:277` |  |
| [V10.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 不是 OAuth 資源伺服器，不收 OAuth 存取權杖或其中的宣告。 | `packages/backend/src/services/agentTokens.ts:45` |  |
| [V10.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 不收帶 iss/sub 宣告的存取權杖；AI 金鑰用雜湊對應到它自己的操作者。 | `packages/backend/src/services/agentTokens.ts:118` |  |
| [V10.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 不收 OAuth 存取權杖，所以沒有驗證強度的宣告要檢查。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L1 | 不適用 | Onden 不是 OAuth 授權伺服器：登入函式庫沒有任何授權伺服器外掛。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L1 | 不適用 | 沒有授權伺服器，不發授權碼。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L1 | 不適用 | 沒有授權伺服器，不發授權碼。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L1 | 不適用 | 沒有授權伺服器，不提供任何授權方式。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L1 | 不適用 | 沒有授權伺服器，不發更新權杖。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.6](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器，不提供授權碼流程。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.7](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器，也沒有動態註冊用戶端。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.8](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器，不發更新權杖。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.9](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器；Onden 自己的 AI 金鑰擁有者可以撤銷，但它們不是 OAuth 權杖。 | `packages/backend/src/services/agentTokens.ts:82` |  |
| [V10.4.10](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器，沒有後端通道的權杖端點。 | `packages/backend/src/auth.ts:179` |  |
| [V10.4.11](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器，不指派 OAuth 用戶端或範圍。 | `packages/backend/src/auth.ts:179` |  |
| [V10.5.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 缺口 | Google 登入靠 PKCE 與 state，不送 nonce；Onden 沒有測試 ID token 重放。 | `packages/backend/src/auth.ts:103` | #2045（風險低） |
| [V10.5.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 缺口 | 函式庫以「服務商＋對方的使用者 id」辨識帳號，但預設也會用已驗證的 email 合併帳號；沒有測試確認是以 id、不是以 email 認人。 | `packages/backend/src/auth.ts:103`<br>`packages/backend/src/test/betterAuth17Upgrade.integration.test.ts:127` | #2045（風險低） |
| [V10.5.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 不抓授權伺服器的中繼資料：GitHub 與 Google 的端點寫死在函式庫裡，沒有可被冒充的探索文件。 | `packages/backend/src/auth.ts:103` |  |
| [V10.5.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 缺口 | 函式庫在直接用 ID token 登入時會比對對象，但授權碼流程只把 ID token 解碼；沒有測試。 | `packages/backend/src/auth.ts:103` | #2045（風險低） |
| [V10.5.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有 OIDC 後端通道登出端點。 | `packages/backend/src/auth.ts:179` |  |
| [V10.6.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | Onden 不是 OpenID 提供者。 | `packages/backend/src/auth.ts:179` |  |
| [V10.6.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | Onden 不是 OpenID 提供者，沒有依賴方發起的登出。 | `packages/backend/src/auth.ts:179` |  |
| [V10.7.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器、沒有同意畫面；AI 金鑰由擁有者直接發。 | `packages/backend/src/auth.ts:179` |  |
| [V10.7.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器，也沒有同意畫面。 | `packages/backend/src/auth.ts:179` |  |
| [V10.7.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x19-V10-OAuth-and-OIDC.md) | L2 | 不適用 | 沒有授權伺服器，就沒有 OAuth 授權同意。 | `packages/backend/src/services/agentTokens.ts:82` |  |

## V11 密碼學

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V11.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 沒有金鑰管理政策與生命週期。自動產生的 content/.auth-secret 會被備份不加密地打包，旁邊就是含有效登入 token 的資料庫備份，拿到一份備份的人就能做出有效的登入 cookie。 | `docs/agents/deploy.md:225`<br>`packages/backend/src/auth.ts:33`<br>`scripts/backup.sh:119`<br>`docs/self-host/recovery.md:63` | #2050（風險中） |
| [V11.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 沒有一份完整的密碼學清單；只有「傳到我的手機」寫了它用的演算法，其他金鑰（登入密鑰、AI 金鑰加密、推播金鑰、token 雜湊、密碼雜湊、TLS 憑證）沒有一起列出。 | `docs/architecture/send-to-phone-crypto.md:9`<br>`docs/agents/deploy.md:225`<br>`packages/backend/src/services/webPush.ts:25` | #2054（風險低） |
| [V11.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 程式用的是 node:crypto、WebCrypto 與 @noble 系列，但沒有守門測試限制只能用這些來源的密碼學。 | `packages/backend/src/services/serverSecret.ts:15`<br>`packages/pairing/src/pairing.ts:1`<br>`docs/architecture/send-to-phone-crypto.md:18` | #2050（風險低） |
| [V11.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 加密的秘密有版本位元組，但沒有輪替金鑰與重新加密的工具；密碼雜湊的格式不含參數，沒辦法就地調高強度。 | `packages/backend/src/services/serverSecret.ts:10`<br>`packages/backend/src/services/serverSecret.ts:25`<br>`docs/agents/deploy.md:233` | #2050（風險低） |
| [V11.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 用到的演算法都至少有 128 位元安全性，程式也會拒絕長度不對的金鑰，但沒有測試檢查這個拒絕。 | `packages/backend/src/services/serverSecret.ts:28`<br>`packages/pairing/src/pairing.ts:133` | #2050（風險低） |
| [V11.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L1 | 守住 | 只有兩條加密路徑（AES-256-GCM 與 ChaCha20-Poly1305），沒有不安全的模式；守門把加密呼叫限制在一個檔案，竄改與標準測試向量證明用的是有驗證的加密。 | `packages/backend/src/services/serverSecret.ts:49`<br>`packages/pairing/src/stream.ts:35` | `packages/backend/src/test/guards/serverSecret.guard.test.ts::only services/serverSecret.ts encrypts, decrypts or reads the key`<br>`packages/backend/src/test/serverSecret.test.ts::any changed byte (version, iv, tag, ciphertext) or a cut value does not open, in either version`<br>`packages/pairing/src/vectors.test.ts::matches the AEAD example` |
| [V11.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L1 | 守住 | 只用兩種核准的有驗證加密，測試用行為釘住。 | `packages/backend/src/services/serverSecret.ts:49`<br>`packages/pairing/src/stream.ts:35` | `packages/backend/src/test/serverSecret.test.ts::any changed byte (version, iv, tag, ciphertext) or a cut value does not open, in either version`<br>`packages/pairing/src/vectors.test.ts::matches the AEAD example`<br>`packages/backend/src/test/guards/serverSecret.guard.test.ts::only services/serverSecret.ts encrypts, decrypts or reads the key` |
| [V11.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 守住 | 兩條加密路徑都有驗證並綁住用途；測試改位元組、換列、換用途、換工作階段，都會被拒。 | `packages/backend/src/services/serverSecret.ts:52`<br>`packages/pairing/src/stream.ts:41` | `packages/backend/src/test/serverSecret.test.ts::any changed byte (version, iv, tag, ciphertext) or a cut value does not open, in either version`<br>`packages/backend/src/test/serverSecret.test.ts::opens a version 2 value for its own purpose and row, and not for the other purpose or another row`<br>`packages/pairing/src/stream.test.ts::altered ciphertext, altered tag, wrong final flag and wrong index`<br>`packages/pairing/src/stream.test.ts::refuses a list from another session, a tampered list, and a second final list` |
| [V11.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L1 | 缺口 | 安全用途都用 SHA-256 與 HMAC-SHA256；SHA-1／MD5 只用在非安全用途，但沒有守門測試防止它們被拿去做安全用途。 | `packages/backend/src/utils.ts:13`<br>`packages/backend/src/modules/website/publishing/githubPages.ts:46` | #2050（風險低） |
| [V11.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 密碼由登入函式庫用 scrypt 雜湊，參數略低於 OWASP 建議，Onden 也沒有測試釘住這些參數。 | `packages/backend/src/auth.ts:186`<br>`packages/backend/src/test/betterAuth17Upgrade.integration.test.ts:62` | #2045（風險低） |
| [V11.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | token 雜湊與完整性用 SHA-256，但後端這邊沒有測試；發布到 GitHub Pages 時依 git 規定用 SHA-1 比對。 | `packages/backend/src/utils.ts:13`<br>`packages/relay/src/crypto.ts:4` | #2050（風險低） |
| [V11.4.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 不適用 | 沒有任何金鑰是從密碼導出的；密碼雜湊本身屬於 V11.4.2。 | `packages/backend/src/services/serverSecret.ts:28`<br>`packages/pairing/src/pairing.ts:137` |  |
| [V11.5.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 秘密都用密碼學等級亂數產生，但只有媒體檔名有熵的測試，臨時登入憑證、邀請與再次驗證票沒有。 | `packages/backend/src/services/agentTokens.ts:14`<br>`packages/backend/src/services/participantSessions.ts:79`<br>`packages/backend/src/services/actorInvites.ts:38`<br>`packages/backend/src/services/freshProof.ts:145` | #2050（風險低） |
| [V11.6.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x20-V11-Cryptography.md) | L2 | 缺口 | 配對用的金鑰交換有測試向量，但推播簽章的金鑰由管理者另外產生，這條路沒有測試。 | `packages/pairing/src/pairing.ts:46`<br>`packages/backend/src/services/webPush.ts:33` | #2050（風險低） |

## V12 安全連線

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V12.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L1 | 缺口 | 沒有任何地方設定 TLS 版本，只靠選用 Caddy 的預設值，也沒有檢查。 | `docker/caddy/Caddyfile:6-18` | #2055（風險低） |
| [V12.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L2 | 缺口 | 加密套件完全交給 Caddy 預設，沒有明確設定或檢查。 | `docker/caddy/Caddyfile:6-18` | #2055（風險低） |
| [V12.1.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L2 | 不適用 | 沒有使用 mTLS 用戶端憑證。 | `docker/caddy/Caddyfile:10-17` |  |
| [V12.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L1 | 缺口 | 預設部署整個 App（含登入與登入 cookie）都走 80 埠的明文 http，https 要自己開；伺服器在不是本機的 http 網址下也不拒絕、不警告。 | `compose.yaml:154-155`<br>`compose.yaml:51`<br>`docker/nginx/nginx.conf:49`<br>`docs/self-host/https.md:7` | #2055（風險高） |
| [V12.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L1 | 缺口 | 有開 https 時文件的做法會拿到公開信任的憑證，但沒有檢查，預設部署根本沒有憑證。 | `docker/caddy/Caddyfile:6-8`<br>`docs/self-host/https.md:21-31` | #2055（風險低） |
| [V12.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L2 | 缺口 | 後端連資料庫沒有 TLS，對外抓取（RSS、書籤、行事曆、AI 服務）也接受明文 http。 | `compose.yaml:37`<br>`packages/backend/src/db.ts:31-34`<br>`packages/backend/src/services/safeFetch.ts:147-148`<br>`packages/backend/src/services/agentRuntime/api/protocols/http.ts:34` | #2055（風險中） |
| [V12.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L2 | 缺口 | 對外 TLS 靠 Node 預設驗證憑證，目前沒有任何關掉驗證的設定，但也沒有守門測試防止之後加上。 | `packages/backend/src/services/safeFetch.ts:166`<br>`packages/backend/src/services/agentRuntime/api/protocols/http.ts:34` | #2055（風險低） |
| [V12.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L2 | 缺口 | 內部的 HTTP 連線（Caddy→nginx→後端／前端、前端→後端）都是 compose 網路裡的明文 http。 | `docker/nginx/nginx.conf:69`<br>`compose.yaml:81`<br>`compose.yaml:120`<br>`docker/caddy/Caddyfile:13` | #2055（風險低） |
| [V12.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x21-V12-Secure-Communication.md) | L2 | 缺口 | 內部服務完全沒用 TLS，也就沒有信任的內部憑證。 | `compose.yaml:37`<br>`compose.yaml:120` | #2055（風險低） |

## V13 設定

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V13.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | docs/ 裡沒有文件列出伺服器會連的所有外部服務，以及使用者可以給網址讓伺服器去抓的地方，只有守門測試裡的註解。 | `packages/backend/src/test/guards/outboundFetch.guard.test.ts:41-50` | #2054（風險低） |
| [V13.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 後端用固定不變的密碼連資料庫，前端與後端互相呼叫時沒有服務身分驗證。 | `compose.yaml:37`<br>`compose.yaml:81`<br>`compose.yaml:120` | #2055（風險低） |
| [V13.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 後端用資料庫的超級使用者連線，後端與前端容器都以 root 執行。 | `compose.yaml:12-13`<br>`compose.yaml:37`<br>`packages/backend/docker/Dockerfile:52-99`<br>`packages/frontend/docker/Dockerfile:37-45` | #2055（風險中） |
| [V13.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | compose 會拒絕空密碼，但 .env.example 內建一個固定的資料庫密碼、文件叫人直接複製，db.ts 在沒設 DATABASE_URL 時連正式環境也會用預設帳密。 | `.env.example:4`<br>`packages/backend/src/db.ts:32-34`<br>`compose.yaml:20` | #2050（風險低） |
| [V13.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 對外請求只用「封鎖私有位址」的黑名單，不是允許目的地的白名單；AI 服務的呼叫用一般 fetch，連到任何設定的網址。 | `packages/backend/src/services/safeFetch.ts:1-13`<br>`packages/backend/src/services/safeFetch.ts:23-29`<br>`packages/backend/src/services/agentRuntime/api/protocols/http.ts:34` | #2047（風險中） |
| [V13.2.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 伺服器與 compose 網路都沒有限制可以連出去的目的地，只有程式內的私有位址黑名單。 | `compose.yaml:30-99`<br>`packages/backend/src/services/safeFetch.ts:128-148` | #2047（風險中） |
| [V13.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 密鑰放在環境變數和一般檔案（content/.auth-secret），沒有密鑰管理系統；原始碼裡有開發用密鑰（正式環境會拒絕，有測試）和預設資料庫密碼。 | `packages/backend/src/auth.ts:28-33`<br>`packages/backend/src/auth.ts:60-90`<br>`packages/backend/src/db.ts:32-34` | #2050（風險中） |
| [V13.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | .auth-secret 權限是 0600，但後端以 root 執行，所有密鑰都在同一組環境變數裡，沒有分權也沒有測試。 | `packages/backend/src/auth.ts:47-56`<br>`packages/backend/docker/Dockerfile:52-99` | #2050（風險低） |
| [V13.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L1 | 缺口 | 映像排除了 .git、部署用 git archive，但沒有測試確認映像與發佈內容沒有版本控制資料。 | `.dockerignore:9`<br>`scripts/deploy-vps.sh:71` | #2055（風險低） |
| [V13.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 原生來源管理員後門與允許連私有位址的開關在正式環境強制關閉且有測試；但測試用的 AI 網址覆寫在正式環境仍有效，nginx 也沒關 server_tokens（會露出版本）。 | `packages/backend/src/nativeBypass.ts:16-19`<br>`packages/backend/src/services/agentRuntime/api/protocols/index.ts:13-15`<br>`docker/nginx/nginx.conf:5-11` | #2055（風險低） |
| [V13.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 目前沒有元件會列出目錄內容，但沒有測試確認。 | `docker/nginx/nginx.conf:147-184`<br>`packages/desktop/src/webServer.mjs:85-97` | #2055（風險低） |
| [V13.4.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 缺口 | 沒有實作 TRACE（nginx 預設拒絕、後端沒有這個路由），但任何入口都沒有測試確認。 | `packages/backend/src/app.ts:128` | #2055（風險低） |
| [V13.4.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x22-V13-Configuration.md) | L2 | 守住 | 測試列舉所有 GET 路由，確認匿名者除公開清單外都拿到 401；沒有 API 文件或監控端點對外開放。 | `packages/backend/src/app.ts:233`<br>`packages/backend/src/app.ts:378-381` | `packages/backend/src/test/permissionMatrix.test.ts::(a) anonymous → 401 everywhere except the explicitly public surface` |

## V14 資料保護

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V14.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L2 | 缺口 | 沒有任何文件把 Onden 的敏感資料（筆記內容、登入密鑰、登入狀態、AI 金鑰、邀請連結、備份）列出來並分級。 | `packages/backend/src/auth.ts:33`<br>`compose.yaml:60` | #2054（風險低） |
| [V14.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L2 | 缺口 | 沒有文件替每一級敏感資料寫下保護要求（加密、完整性、保存期限、可否寫進記錄），只有零散註解。 | `compose.yaml:60` | #2054（風險低） |
| [V14.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L1 | 缺口 | AI 金鑰與臨時登入的憑證只認 Authorization 標頭（有測試），但邀請權杖放在網址裡，nginx 的存取記錄會把它整串寫進檔案。 | `packages/frontend/src/lib/invite.ts:1`<br>`packages/frontend/src/lib/invite.ts:33`<br>`docker/nginx/nginx.conf:39` | #2046（風險低） |
| [V14.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L2 | 缺口 | 多數需登入的 API 回應沒帶 Cache-Control，自架者若在前面加快取或 CDN 可能被存下；沒有測試或文件管這件事。 | `docker/nginx/nginx.conf:76`<br>`packages/backend/src/app.ts:143` | #2055（風險低） |
| [V14.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L2 | 缺口 | 發布網站預設不向第三方要字型（有測試）、統計是站主自選，但敏感資料沒定義，也沒有檢查筆記 App 本身不會把資料送到第三方。 | `packages/backend/src/modules/website/publishing/css.ts:126`<br>`packages/frontend/src/modules/website/siteBasics.ts:17` | #2054（風險低） |
| [V14.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L2 | 缺口 | 沒有分級文件可對照；實際上備份沒加密，內容備份連 content/.auth-secret 一起打包，scripts/backup.sh 也沒設檔案權限；AI 金鑰則有加密且有測試證明不進記錄與備份。 | `docker/backup/run.sh:55`<br>`packages/backend/src/auth.ts:33`<br>`scripts/backup.sh:62` | #2050（風險中） |
| [V14.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L1 | 缺口 | 登出只忘記帳號再重新載入；裝置上的工作區副本只有在被移出空間時才清掉，也沒有任何地方送 Clear-Site-Data。 | `packages/frontend/src/lib/signOut.ts:36`<br>`packages/frontend/src/lib/data/syncEngine.ts:1552` | #2046（風險中） |
| [V14.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L2 | 缺口 | 只有少數回應（bootstrap、同步、單篇筆記、備份、匯出）帶 no-store；筆記列表、搜尋、歷史、設定、金鑰列表等登入後的回應都沒有防快取標頭。 | `packages/backend/src/app.ts:143`<br>`packages/backend/src/routes/backup.ts:76` | #2044（風險中） |
| [V14.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x23-V14-Data-Protection.md) | L2 | 缺口 | 離線優先的設計把筆記內容存在瀏覽器裡，邀請權杖放在 sessionStorage 和腳本設的 cookie；資料沒分級，所以沒有決定或測試說明哪些可以存。 | `packages/frontend/src/lib/data/syncEngine.ts:1558`<br>`packages/frontend/src/lib/invite.ts:24` | #2044（風險低） |

## V15 安全程式與架構

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V15.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L1 | 缺口 | 沒有文件規定有漏洞或過舊的套件要在多久內處理；安全公告守門和自動更新還在未合併的 PR #1919。 | `package.json:10` | #2051（風險低） |
| [V15.1.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | THIRD_PARTY_NOTICES.md 是有守門檢查的元件清單，但沒檢查套件來源是否可信，後端映像另外裝的一個套件也不在 lockfile 與清單裡。 | `scripts/thirdPartyNotices.mjs:2`<br>`THIRD_PARTY_NOTICES.md:3`<br>`packages/backend/docker/Dockerfile:82` | #2051（風險低） |
| [V15.1.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 沒有文件列出耗資源的功能（備份還原、匯出、搜尋、快照、AI、匯入）以及怎麼防止被濫用或回應超時。 | `docs/performance-budgets.md:1`<br>`packages/backend/src/services/agentTools/rateLimit.ts:1` | #2054（風險低） |
| [V15.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L1 | 缺口 | main 的 CI 沒有安全公告檢查，也沒有自動更新設定（PR #1919 未合併），還有一個套件在建映像時沒鎖版本，無法證明元件都有及時更新。 | `.github/workflows/ci.yml:134`<br>`packages/backend/docker/Dockerfile:82` | #2051（風險中） |
| [V15.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 已有部分防護（AI 工具限速、上傳大小上限、筆記長度上限），但登入的人在搜尋、匯出、歷史、匯入等路由上沒有每人限速，也沒有可對照的書面策略。 | `packages/backend/src/services/agentTools/rateLimit.ts:1`<br>`packages/backend/src/routes/media.ts:30` | #2053（風險中） |
| [V15.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 測試不進建置結果、映像不裝開發套件、開發用後門在正式環境確定關閉，但沒有檢查實際建好的映像裡有沒有其他測試或開發用程式。 | `packages/backend/tsconfig.build.json:14`<br>`packages/backend/docker/Dockerfile:67` | #2055（風險低） |
| [V15.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L1 | 缺口 | 好幾條寫入路徑把整列資料回給前端，沒有通用規則或測試限制回應只含必要欄位，只有邀請雜湊這類個案有檢查。 | `packages/backend/src/services/nodeUpdate.ts:337`<br>`packages/backend/src/services/noteCreate.ts:210` | #2053（風險低） |
| [V15.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 使用者給的網址最多跟 3 次轉址、每一跳都檢查（有測試）；AI 服務的呼叫設成不跟轉址但沒測試，其他固定主機的連線預設會跟轉址。 | `packages/backend/src/services/safeFetch.ts:142`<br>`packages/backend/src/services/agentRuntime/api/protocols/http.ts:38`<br>`packages/backend/src/modules/website/publishing/staticSite.ts:163` | #2047（風險低） |
| [V15.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 路由用 schema 讀請求（會丟掉未知欄位），也有測試證明建立筆記時塞的身分欄位被忽略，但沒有全面檢查其他路由。 | `packages/backend/eslint-rules/route-input.js:1`<br>`packages/backend/src/routes/params.ts:26` | #2052（風險低） |
| [V15.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 登入限速用的是 nginx 覆寫過的來源位址（有測試），但後端請求記錄沒記來源位址，nginx 存取記錄在用 Caddy 時記到的是 Caddy 容器。 | `packages/backend/src/authClientIp.ts:8`<br>`docker/nginx/nginx.conf:34`<br>`packages/backend/src/app.ts:162` | #2049（風險低） |
| [V15.3.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | TypeScript strict 和路由入口的驗證有型別保障，但沒有 lint 規則或測試強制嚴格比較。 | `packages/backend/tsconfig.json:6`<br>`packages/backend/src/routes/params.ts:32` | #2052（風險低） |
| [V15.3.6](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 沒有通用的 prototype 鍵防護；已知未修的問題是筆畫 id 為 __proto__ 時畫手寫圖會出錯。 | `packages/markdown/src/test/blocksAndCodecs.fuzz.test.ts:196`<br>`packages/backend/src/services/mediaStore.ts:37` | #2052（風險低） |
| [V15.3.7](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x24-V15-Secure-Coding-and-Architecture.md) | L2 | 缺口 | 查詢參數集中在一處解析，重複的名稱只取第一個值，但沒有測試送重複參數驗證。 | `packages/backend/src/routes/params.ts:32`<br>`packages/backend/src/routes/params.ts:36` | #2052（風險低） |

## V16 記錄與錯誤處理

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V16.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 沒有記錄清單文件：後端、nginx、資料庫、備份各記什麼、格式、存在哪、誰能看、保留多久都沒寫。 | `packages/backend/src/logger.ts:9`<br>`docker/nginx/nginx.conf:39` | #2054（風險低） |
| [V16.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 請求記錄只有方法、路徑、狀態碼和耗時，沒有是誰、沒有來源位址，預設格式也沒有自己的時間戳。 | `packages/backend/src/app.ts:162`<br>`packages/backend/src/logger.ts:120` | #2049（風險中） |
| [V16.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | JSON 格式有 UTC 時間戳（有測試），但預設格式沒有，主機校時也沒寫在文件裡。 | `packages/backend/src/logger.ts:97`<br>`packages/backend/src/logger.ts:120` | #2049（風險低） |
| [V16.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 記錄目前只寫到標準輸出和 nginx 檔案，但沒有記錄清單可以對照。 | `packages/backend/src/logger.ts:81` | #2054（風險低） |
| [V16.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 設 LOG_FORMAT=json 才是一行一個 JSON（有測試），預設的格式不是，所以出貨的設定讓記錄系統不好解析。 | `packages/backend/src/logger.ts:94`<br>`packages/backend/src/logger.ts:107`<br>`packages/backend/src/logger.ts:120` | #2049（風險低） |
| [V16.2.5](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 特定記錄行有測試證明不含金鑰，但未預期錯誤會整個記下錯誤訊息和堆疊，資料庫錯誤可能引用到筆記內容，沒有依資料等級的規則。 | `packages/backend/src/httpError.ts:137`<br>`packages/backend/src/logger.ts:45` | #2049（風險低） |
| [V16.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 登入成功、失敗、註冊、登出都沒有記錄，只剩一般請求記錄看得到狀態碼。 | `packages/backend/src/auth.ts:180`<br>`packages/backend/src/app.ts:162` | #2049（風險中） |
| [V16.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | AI 工具被拒會記一筆（有測試），但一般路由對人的 401/403 完全不記。 | `packages/backend/src/httpError.ts:78`<br>`packages/backend/src/services/agentTools/registry.ts:150` | #2049（風險中） |
| [V16.3.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 沒有文件定義哪些安全事件要記，驗證失敗、限速觸發等嘗試都只回應不記錄。 | `packages/backend/src/httpError.ts:122` | #2054（風險低） |
| [V16.3.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 路由的未預期錯誤會記錄（有測試），但對外連線失敗處理不一致：外部行事曆會記警告，RSS 只把錯誤存進資料表。 | `packages/backend/src/httpError.ts:137`<br>`packages/backend/src/modules/external_calendars/refresh.ts:76`<br>`packages/backend/src/modules/rss/fetch.ts:200` | #2049（風險低） |
| [V16.4.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 預設的記錄格式直接串字串不跳脫，路徑會先被解碼，所以帶換行的路徑能偽造多行記錄；只有選用的 JSON 格式會跳脫。 | `packages/backend/src/app.ts:162`<br>`packages/backend/src/logger.ts:120` | #2049（風險低） |
| [V16.4.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 記錄放在 docker 預設的記錄機制和 nginx 容器裡的檔案，沒有設定或文件說明輪替、存取權限或防竄改。 | `compose.yaml:131`<br>`docker/nginx/nginx.conf:39` | #2049（風險低） |
| [V16.4.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 缺口 | 記錄沒有送到另一台系統，主機被入侵時記錄可以被清掉。 | `packages/backend/src/logger.ts:81` | #2049（風險低） |
| [V16.5.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 守住 | 未預期錯誤在一般 API 只回通用代碼，在 AI 工具只回一句通用訊息；測試塞入含秘密文字的錯誤並確認不會被送回。 | `packages/backend/src/httpError.ts:137`<br>`packages/backend/src/services/agentTools/safeError.ts:22` | `packages/backend/src/test/mcpErrors.test.ts::anything else is the shared boundary's (a module not imported → 409, unknown → 500)`<br>`packages/backend/src/test/mcpSafeError.test.ts::replaces an unexpected error with a generic message` |
| [V16.5.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 守住 | 對外動作失敗會退避重試，AI 服務連不上會回明確錯誤而不拖垮伺服器。 | `packages/backend/src/services/outbox.ts:608`<br>`packages/backend/src/services/safeFetch.ts:142` | `packages/backend/src/test/outbox.integration.test.ts::a failing effect is retried with backoff (stays pending, attempt bumped, next_attempt pushed out)`<br>`packages/backend/src/test/protocols.test.ts::a reply in the wrong shape is api_error; a closed port is api_unreachable; an aborted call is stopped` |
| [V16.5.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x25-V16-Security-Logging-and-Error-Handling.md) | L2 | 守住 | 查身分失敗時回錯誤、不會改用快取權限；不認得的金鑰直接拒絕、不會退回用 cookie。 | `packages/backend/src/httpError.ts:136`<br>`packages/backend/src/app.ts:167` | `packages/backend/src/test/actorSnapshot.integration.test.ts::an actor lookup failure remains a retryable server error and never falls back to cached grants` |

## V17 WebRTC

| 編號 | 等級 | 狀態 | 判斷 | 依據 | 測試或 issue |
| --- | --- | --- | --- | --- | --- |
| [V17.1.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x26-V17-WebRTC.md) | L2 | 不適用 | 沒有 WebRTC，也沒有 TURN 伺服器。 | `packages/backend/src/distributedSync/types.ts:82` |  |
| [V17.2.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x26-V17-WebRTC.md) | L2 | 不適用 | 沒有 WebRTC 媒體，就沒有 DTLS 憑證。 | `packages/backend/src/distributedSync/types.ts:82` |  |
| [V17.2.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x26-V17-WebRTC.md) | L2 | 不適用 | 沒有媒體伺服器。 | `packages/backend/src/distributedSync/types.ts:82` |  |
| [V17.2.3](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x26-V17-WebRTC.md) | L2 | 不適用 | 沒有 SRTP 媒體串流。 | `packages/backend/src/distributedSync/types.ts:82` |  |
| [V17.2.4](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x26-V17-WebRTC.md) | L2 | 不適用 | 沒有 SRTP 媒體串流。 | `packages/backend/src/distributedSync/types.ts:82` |  |
| [V17.3.1](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x26-V17-WebRTC.md) | L2 | 不適用 | 沒有 WebRTC 信令伺服器。 | `packages/backend/src/distributedSync/types.ts:82` |  |
| [V17.3.2](https://github.com/OWASP/ASVS/blob/v5.0.0_release/5.0/en/0x26-V17-WebRTC.md) | L2 | 不適用 | 沒有 WebRTC 信令伺服器。 | `packages/backend/src/distributedSync/types.ts:82` |  |
