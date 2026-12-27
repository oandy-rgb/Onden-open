# App 頁面的內容安全政策（CSP）：先只回報，之後再擋

> 狀態：現行
> 驗證：packages/backend/src/test/cspReport.test.ts#takes a report with no session and logs the rule, the blocked origin and the file and line
> 涵蓋：packages/markdown/src/appCsp.ts, packages/backend/src/responseHeaders.ts, packages/backend/src/routes/cspReport.ts, packages/backend/src/services/cspReports.ts, packages/frontend/scripts/check-app-csp.mjs

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-11-28（業主：安全缺口算凍結的例外） |
| 實作狀態 | **已實作**（只回報模式）；擋下模式尚未打開 |

## 決定

App 本身的頁面（不是已發布的網站）帶一條內容安全政策。第一階段只用 `Content-Security-Policy-Report-Only`：
瀏覽器照常執行，只把「如果真的擋，會擋掉什麼」送到後端記一行。看過一段時間的回報、確定 App 自己沒有違規之後，
再把同一條政策改成真的擋（見下面「怎麼改成擋下」）。

為什麼要有：筆記內容如果有辦法把一段程式塞進頁面，沒有 CSP 時那段程式能讀整個帳號，也能把內容送到任何地方。
政策只准執行 App 自己的檔案、只准連回自己的伺服器（`connect-src 'self'`），這條路就斷了。

## 政策在哪裡

**只有一份定義**：`packages/markdown/src/appCsp.ts`（`APP_CSP_DIRECTIVES`、`appCspHeader()`、`appCspApplies()`）。
沒有 import，桌面版與 Node 腳本可以單獨載入這一個檔。各個送出頁面的地方都用它：

| 在哪裡跑 | 誰加標頭 | 怎麼跟定義保持一致 |
| --- | --- | --- |
| 伺服器（自架、正式站） | `docker/nginx/nginx.conf`：`map $uri $app_csp_for_path` ＋ `map $sent_http_content_type $app_csp`，server 層一行 `add_header` | nginx 讀不了 TS，所以設定檔裡是同一段文字；後端 `nginxSecurityHeaders.test.ts` 逐字比對，不一致就失敗並印出該貼上的幾行 |
| 桌面版 | `packages/desktop/src/webServer.mjs` 的 `loadAppHeaders(serverRoot)`：讀打包進來的 `@onden/markdown/dist/appCsp.js` | 直接用定義；`stage.mjs` 確認這個檔存在 |
| 不用 docker 的 e2e 堆疊 | `packages/frontend/e2e/fullstack/cloud-stack.mjs` 的轉發 | 直接 import 原始碼 |
| 離線時的 App 頁面 | Service Worker 存下的是當初回應（含標頭）的副本 | 不用另外設定 |
| Android App、瀏覽器版（本機版） | **還沒有** | 兩者都是沒有伺服器在前面的靜態檔，只能用 `<meta http-equiv>`，而 meta 不支援只回報、也不支援 `report-uri` 與 `frame-ancestors`。要擋下時再從同一份定義產生 meta |
| 開發（`astro dev`） | **沒有** | 開發伺服器不加標頭；違規要在 e2e 或 docker 版才看得到 |

只套在 HTML 頁面上，`/site` 與 `/site/…`（已發布網站，有自己的標頭）、`/api` 與 `/api/…`（例如媒體檔，`routes/media.ts` 有自己的 CSP）除外，
規則是 `appCspApplies()`；nginx 的兩個 map 是同一條規則的寫法。

## 每一條為什麼這樣寫

| 指令 | 值 | 原因 |
| --- | --- | --- |
| `default-src` | `'self'` | 沒列到的種類（manifest 等）只准自己的伺服器 |
| `script-src` | `'self'`、`'wasm-unsafe-eval'`、六個 `sha256-…` | App 的程式都在 `/_astro/`。六個雜湊是建置後頁面裡的內嵌程式：`appShell/statusBarBoot.js` 的狀態列判斷（第一次繪製前）、`index.astro` 開頁前套主題、`appShell/bootFailureBoot.js`（App 的程式沒到時的重開與那一句話）、Astro 的兩段 island 載入程式、`404.astro` 的主題。**沒有** `'unsafe-inline'`、`'unsafe-eval'`。`'wasm-unsafe-eval'` 給 WebAssembly（本機副本的 sql.js、pdf.js 的解碼器在 worker 裡跑；有些瀏覽器的 worker 沿用頁面的政策）|
| `style-src` | `'self'`、`'unsafe-inline'` | 無法用雜湊：使用者自選的配色（`theme.colors`）與字型清單是執行時才放進 `<style>`；KaTeX 的輸出帶 `style=""`；mermaid 的 SVG 內有 `<style>`；CodeMirror 自己插 `<style>`。樣式不能執行程式，風險比腳本小 |
| `img-src` | `'self'`、`data:`、`blob:`、`https:` | 筆記可以引用任何 https 圖片；貼上的圖、匯出簡報時把 SVG 畫成圖用 `data:`／`blob:` |
| `media-src` | `'self'`、`data:`、`blob:`、`https:` | 同上（影片、錄音） |
| `font-src` | `'self'`、`data:` | 字型都在 `/_astro/` 與 `/fonts/`；`data:` 留給 pdf.js 在不支援 FontFace 時放的 PDF 內嵌字型 |
| `connect-src` | `'self'` | API、同步串流（SSE）、PDF、`/api/media` 都同源；AI 由伺服器呼叫，不從瀏覽器連。這一條是「塞進來的程式不能把資料送出去」的關鍵 |
| `worker-src` | `'self'` | 本機副本的 worker（`/_astro/`）、`/pdf.worker.min.mjs`、`/sw.js` |
| `frame-src` | `https:` | 筆記裡的嵌入（YouTube 等）與白板的網頁卡片都是 https；App 沒有嵌自己的頁面 |
| `object-src` | `'none'` | 不用 `<object>`／`<embed>` |
| `base-uri` | `'none'` | 頁面不用 `<base>`；擋掉被塞一個 `<base>` 改掉所有相對網址 |
| `form-action` | `'self'` | 登入等表單都送回自己 |
| `frame-ancestors` | `'none'` | App 不能被別的網站框住（跟 nginx 的 `X-Frame-Options: DENY` 同義） |
| `report-uri` | `/api/csp-report` | 回報送到後端（見下）。沒有用 `report-to`：Chrome 有 `report-to` 時會忽略 `report-uri`，而 Firefox、Safari 只認 `report-uri` |

內嵌程式的雜湊由 `packages/frontend/scripts/check-app-csp.mjs` 在 `npm run build` 時檢查：頁面裡有沒列出的內嵌程式、
或列出的雜湊已經沒有頁面用到，建置就失敗，訊息寫出要加或要刪的那一個。改了 `index.astro`／`404.astro` 的內嵌程式、
`settings/themeColor.ts` 的顏色，或升級 Astro，都可能要更新它；更新後照後端測試印出的幾行改 `nginx.conf`。

## 每個回應都帶的三個標頭（已經在擋）

和上面那條只回報的政策分開：`appCsp.ts` 的 `SECURITY_HEADERS`（`nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、
`Content-Security-Policy: frame-ancestors 'none'`）每個回應都帶，包括 API、檔案與錯誤。框住的限制 App 本來就用
`X-Frame-Options: DENY` 擋著，所以直接強制。回應自己已有政策時保留它（`/site` 頁面的 `frame-ancestors 'self'`、SVG 的 `sandbox`）。

| 誰送 | 怎麼跟定義保持一致 |
| --- | --- |
| 後端 `responseHeaders.ts`（同時替沒有自己快取規則的回應加 `Cache-Control: no-store`）、桌面版 `webServer.mjs`、中繼服務 `handler.ts` | 直接用常數 |
| `nginx.conf` | 同樣的值寫在設定檔；`nginxSecurityHeaders.test.ts` 比對，經過 nginx 的行為由 `packages/frontend/e2e/fullstack/responseHeaders.spec.ts` 檢查 |
| 瀏覽器版的 `_headers`（`scripts/browserCacheHeaders.mjs`；上傳公開版時 `scripts/deploy-clients.sh` 另寫一份） | 同樣的值寫在腳本；`browserCacheHeaders.guard.test.ts` 比對 |

不在內：瀏覽器版放到 GitHub Pages 這類不讀 `_headers` 的主機、匯出的靜態網站（主機不由 Onden 控制），
以及測試中心的 `docker/peertest/browser.nginx.conf`。

## 回報怎麼記

`POST /api/csp-report`（`routes/cspReport.ts`）掛在登入檢查之前：登入頁也會回報，瀏覽器送回報時不帶工作階段。
`services/cspReports.ts` 只記一行 `[csp] page policy violation`：哪一條指令、被擋的東西來自哪個來源（只留 origin，
或瀏覽器的用詞 `inline`、`eval`、`data:`）、哪個檔案（去掉查詢字串）第幾行第幾欄、`disposition`。
**不記**頁面網址（含筆記 id）、referrer、被擋程式碼的片段（`script-sample`）、政策全文。
整台伺服器每分鐘最多記 30 筆，超過回 429、不記；回報本體超過 16 KB 回 413。

## 怎麼改成擋下

1. `packages/markdown/src/appCsp.ts` 把 `APP_CSP_MODE` 改成 `"enforce"`（唯一的開關）。
2. 跑 `packages/backend/src/test/nginxSecurityHeaders.test.ts`，它會失敗並印出 `nginx.conf` 該換的那一行（標頭名稱變成 `Content-Security-Policy`），貼上。
3. 部署伺服器（nginx 設定有變，照 [deploy.md](../agents/deploy.md) 重建 nginx）與桌面版。
4. 要不要同時給 Android App 與瀏覽器版加 meta，另外決定。

## 擋下之前要看什麼

- 伺服器日誌裡的 `[csp]` 行：至少一週的日常使用（手機、平板、桌面版都用過），沒有來自 App 自己（`source` 是自己的網域、`/_astro/`）的違規。
- 特別留意：`script-src`（有新的內嵌程式或某個套件用 `eval`）、`connect-src`（有功能從瀏覽器連別的網站）、
  `frame-src`／`img-src` 的 `http:`（桌面版是 `http://127.0.0.1`，筆記裡 http 開頭的嵌入或圖片會出現在這裡）、
  `style-src` 以外的 `inline`。
- 有違規就先決定：改程式不要那樣做，或在 `appCsp.ts` 放寬並在上表寫原因。
- 來自瀏覽器擴充功能（`chrome-extension:` 等）的回報可以忽略：擴充功能不受頁面政策限制，只是也會被回報。
- e2e `appCsp.spec.ts`（`@critical`）打開含數學、PDF 與手寫的筆記，斷言頁面沒有任何違規；它每張 PR 都跑。

## 與程式不符或尚未實作

- Android App、瀏覽器版沒有政策（理由見上表）。
- Worker 檔案本身（`/_astro/` 的 worker、`/sw.js`、pdf.js 的 worker）不帶政策：只套在 HTML 頁面上。
