# 瀏覽器版：不用伺服器的試用版（第 2、3、4 批）

> 狀態：現行（最後確認 2026-12-24；沒有網路也能打開見 §23；開機順序見 §1.1（含開啟步驟與卡住提示）；存檔只寫改過的部分見 §4；記憶體與 WAL 見 §4.1；盲測修正批見 §16；環境能做什麼見 §19；當業主自己的裝置之一見 §20；損壞檢查見 §22）。第 2 批（能用）、第 3 批（可以給朋友用，§12）與第 4 批（圖片與檔案，§14）已實作並測試（Chromium 桌機與手機視窗實跑；WebKit／iOS 沒有跑，原因見 §15）。
> 地基是[可攜後端](portable-backend.md)（第 1 批，PR #1157）；實驗與數字的來源是 [browser-trial](../research/browser-trial/README.md)。
> iPhone 真機要做的檢查：[browser-app-ios-checklist.md](browser-app-ios-checklist.md)。第 4 批做了圖片與檔案（§14）；沒做的（WebKit 實跑等）在 §15。
> 涵蓋：packages/backend/src/browser/**, packages/backend/browser-shims/**, packages/frontend/src/browserApp/**, packages/frontend/browser-sw/**, packages/frontend/src/lib/keptProgram.ts, scripts/browserProgram.mjs, scripts/build-browser.mjs, scripts/deploy-browser.mjs, scripts/browserReleaseScan.mjs, packages/frontend/src/lib/deviceMode.ts, packages/frontend/src/lib/ownCopyHandoff.ts

打開一個靜態網址，就有一個完整、能寫筆記的 Onden：後端是同一套 `packages/backend` 的 `app`，跑在這個頁面的 Web Worker 裡，
資料庫是 PGlite；資料只存在這個瀏覽器。正式伺服器的行為與正式版的開機 JS 預算都沒有改動。

## 1. 架構

```
頁面（packages/frontend/src/browserApp/）                      Worker（packages/backend/src/browser/worker.ts）
┌──────────────────────────────────────┐   postMessage     ┌───────────────────────────────────────────────┐
│ BrowserAppShell                      │  ───────────────▶ │ 一個串行佇列 queue.ts                          │
│  1. Web Locks：同時只有一個分頁       │  {request id,     │   ├ 每個 /api 請求 ─▶ 本機登入的 cookie ─▶ app.fetch │
│  2. 啟動 worker，同時（§1.1）：       │   method, path,   │   ├ 週期工作（任務排程、工作區時鐘…）           │
│  3. installFetchBridge：/api/*、/health│   headers, body}  │   └ 存檔（saveLoop）                           │
│     與 EventSource 換成走 worker      │ ◀─────────────── │ PGlite（記憶體）← 首次：snapshot.bin            │
│  4. 同一個 AppRoot：開過的先掛，     │  head/chunk/end   │                  ← 之後：OPFS／IndexedDB 的映像＋變更紀錄 │
│     沒開過的等 ready；TrialNotice：   │                   │ snapshotStore：OPFS（優先）／IndexedDB／無       │
│   試用版標示、備份、清範例、重新開始  │                   └───────────────────────────────────────────────┘
└──────────────────────────────────────┘
建置（scripts/build-browser.mjs）：snapshot（Node 先套完遷移）＋ worker.js（esbuild，Node 模組換替身）＋ 頁面（vite）→ packages/frontend/dist-browser
```

| 檔案 | 責任 |
| --- | --- |
| `backend/src/browser/worker.ts` | Worker 入口：開機（開庫、遷移、本機登入、範例筆記）、訊息、回應。所有請求與週期工作都經 `queue` |
| `backend/src/browser/env.ts`、`hostSetup.ts` | 在 import `db.ts` 之前設環境（`setEnvironment`）、裝串行 context provider、遷移來源、週期工作的佇列 |
| `backend/src/browser/queue.ts` | 串行佇列：請求、週期工作、存檔一次只跑一個（可攜後端 §3 的前提） |
| `backend/src/browser/hostQueue.ts` | 佇列加上「請求啟動的工作」（`startAfterRequest`）：收著，請求結束後在同一個佇列工作裡做 |
| `backend/src/browser/saveLoop.ts`、`snapshotStore.ts`、`databaseFiles.ts`、`fileFormats.ts` | 何時存、存到哪、存什麼（只存改過的位元組；§4） |
| `backend/src/browser/localSession.ts` | 單一本機使用者：worker 自己登入，替每個請求補 session cookie |
| `backend/src/browser/sampleNotes.ts` | 範例筆記與「清掉」（筆記永久刪除；標籤放進垃圾桶：App 從不永久刪除標籤定義）。看得到的範例底下有不屬於範例自己的東西（使用者的筆記、任務、標籤，含已刪除的）就整篇留著、之後還能再清；範例自己的＝清單上的幾筆＋建立筆記時同一交易長出的任務 |
| `backend/src/browser/unavailable.ts` | 試用版沒有的功能（§7） |
| `backend/src/browser/prepareSnapshot.ts` | 建置時在 Node 上先套完遷移，輸出 `snapshot.bin` |
| `backend/browser-shims/` | 打包時的 Node 替身（`node:crypto`、`node:fs`、`buffer`…），不屬於 `src/` |
| `markdown/src/browserBridge.ts` | 頁面與 worker 的訊息型別（兩邊共用，型別而已） |
| `frontend/src/browserApp/`、`frontend/src/lib/browserAppWorker.ts`、`lib/browserAppBridge.ts` | 頁面這一端：`browserAppWorker`（訊息→`Response`）、`browserAppBridge`（fetch／EventSource／下載連結；放在 `lib/` 是因為 `window`／`document` 的主人是 `lib/`）、`BrowserAppShell`、`TrialNotice` |
| `frontend/vite.browser.config.ts`、`browser.html` | 獨立的頁面建置（與 Astro 的正式版、Capacitor 的 `vite.capacitor.config.ts` 都分開） |

### 1.1 開機順序：頁面不閒著等 worker（2026-12-07）

手機實測（2026-12-08，POCO F6 Pro，真實資料）重新整理到編輯器 4.4–6.3 秒，其中 worker 開機 2.1–2.5 秒（讀副本、解開、PGlite 啟動）期間頁面只顯示開機畫面；
worker 回 `ready` 之後頁面才開始載 App 的程式、開頁面自己的本機副本（sql.js、IndexedDB）、畫出來。現在的順序（`browserApp/BrowserAppShell.tsx`）：

1. 第一次造訪的選擇畫面（有開才有）→ 搶一個分頁的鎖（`onden-browser-app-owner`）。搶不到就只顯示「已在另一個分頁開啟」，什麼都不掛。
2. 啟動 worker，**同時**：裝好 fetch 橋（`/api` 的請求送進 worker；worker 在 `ready` 之前收到的請求都先等著，開好才依序執行）、宣告本機版（`declareLocalOnlyHost`）、
   接上圖片的 Service Worker，再開始下載 App 的程式。橋要先裝：App 的程式一載入就會問登入狀態，那個請求必須等 worker，不能跑到靜態主機拿 404。
3. **這個瀏覽器開過筆記**（有上次確認過的帳號記號，`lib/accountStorage.ts` 的 `verifiedAccountFor`）：不等 worker，立刻掛上 App。
   `LoginGate` 在本機版（`hostCan("accounts")` 為假）登入檢查還在等時，用那個帳號從頁面本機副本開工作區，與確認後同一個位置（答案回來不會重掛一次）；
   本機版本來就不升起成員核對的閘門，所以畫面直接是上次的副本：清單與上次開著的筆記。
   這段時間**沒有任何東西讀寫筆記資料庫**：所有請求都在 worker 裡等。**而且什麼都不能改**：殼先設 `setLocalHostOpening(true)`（`lib/localOnlyStatus.ts`），
   `lib/capabilities.ts` 在這期間對所有「能不能改／移／管」都回否，所以編輯器、標題、標籤都是唯讀（筆記資訊列照既有規則顯示「唯讀」）。
   理由是資料安全：開好之前打的字，遇到關分頁、worker 還沒載入、或開機失敗（App 被拿掉）都可能不見，或「看起來存了其實沒存」；
   只有 OPFS 被清掉時畫的是已經不見的筆記，在那裡打的字 ready 後也一定寫不進去。唯讀讓這些情況都不會發生，而且「第一個字被收下」的時間幾乎沒變（見下表）。
   點一下筆記內文或不能改的欄位，頁面說「還在開啟，等一下就能改。」（`onEditAttemptWhileOpening`，幾秒最多一次）；
   點過的筆記內文在能改的那一刻拿到焦點、游標在點的位置（`hooks/useFocusOnceEditable.ts`；期間點了或聚焦到別處、換了筆記、或其實沒有編輯權就不補）。等待期間打的字不收。
   `ready` 才設回 `false`（開機失敗則不設，App 已被拿掉）。沒經過 `capabilities` 的寫入（設定開關、任務打勾、捕捉、貼上圖片、拖放、白板與手寫）由 `apiFetch` 這一道關擋住：開好之前 PATCH／PUT／DELETE 與帶 `Idempotency-Key` 的 POST 都不離開頁面，回 503 `still_opening`（寫入佇列視為「可重試」，留著、開好後送出；直接送的寫入顯示「還在開啟」）。讀取照常。
   被擋下的兩種寫入各自安全：
   - **排隊的寫入**（筆記、捕捉、任務、標籤、拖放、貼圖…，`writeQueue.submitWrite`）：送出前先記進這台裝置的待送佇列（`recordWrite`，「送出前先記下」），
   - **只能線上做的寫入**（設定、AI、備份…，`sendWrite`）：呼叫的畫面立刻收到「還在開啟」、保留輸入，不會顯示成已存。
4. **沒有開過**（第一次開、「重新開始」之後、暫時使用、正在從另一台裝置帶筆記過來）：照舊等 `ready` 再掛 App（第一次開要落在歡迎筆記）。
   「重新開始」與「為檔案清空」都經 `eraseBrowserCopy`，它會忘掉帳號記號，所以下一次是第一次開。暫時使用整段不變（`ready` 之後才裝橋、不先載程式）。
5. `ready` 之後：照舊查「筆記是不是不見了」、等圖片的 Service Worker、要求持久儲存、看有沒有新版、離開前存檔，然後掛上試用版提示。
   開機失敗（副本比程式新、升級失敗、副本壞了）時拿掉已經掛上的 App，顯示原本的失敗畫面；worker 重放日誌（有積壓）時，原本的「正在恢復…（n / N）」畫面蓋住 App（App 不卸下）。

**開啟畫面說明做到哪一步**（2026-12-11）：worker 每進入一步送 `boot-phase`（`browserBridge.ts` 的 `BootPhase`：讀取存的資料、啟動資料庫、檢查升級、準備畫面），
開啟畫面照著換字（`browserApp/startingText.ts`）。`STARTING_STALL_MS`（30 秒）內沒有進到下一步，畫面說「可能卡住了，筆記沒有被動到」並給「重試」（重新載入頁面）；
下載停住的不會讓開啟畫面永遠停著（見下一段）。頁面先掛上 App 時，同步列在試用版提示回報之前先顯示「啟動中…」（`lib/localOnlyStatus.ts`），不會被當成「伺服器沒回應」。

**啟動時的下載斷了會再要一次**（2026-12-30）：手機從 Wi-Fi 換到行動網路時，瀏覽器會中斷正在跑的下載。以前每個檔案只要一次：
內建資料庫或引擎的資料檔斷了，畫面說「資料升級沒有成功」；引擎本身（`pglite.wasm`）斷了，PGlite 不再回應，畫面一直停著；`worker.js` 斷了，說「這個瀏覽器沒辦法開啟」。現在：
- worker 自己要的檔案（`worker.js` 旁邊的 `.bin`、`.wasm`、`.data`）都經 `backend/src/browser/programFiles.ts`：整個下載完才交出去；斷了，或 30 秒什麼都沒收到，就再要，最多五次（中間等 0.5、1.5、4、8 秒）。
  它換掉 worker 的 `fetch`，因為 PGlite 的下載寫在套件裡，沒有別的地方可以接。`initdb.wasm` 不向主機要（建置沒有附它，只有從零建資料庫才用得到，瀏覽器版不會），worker 自己回 404。主機說沒有這個檔（404）就不再要。`amcheck.bin` 只給損壞檢查用，拿不到也照樣打開；其他每一個都是資料庫的一部分，少一個就不開。
- `worker.js` 由頁面再開（`lib/browserAppWorker.ts`，最多四次）；worker 說第一句話之前，頁面要送的訊息先留著，不會跟著沒載到的 worker 一起不見。
- 都要不到時，開機以 `not-downloaded` 失敗，畫面說「程式沒有下載完」，並說資料沒有被動到；不再說成升級失敗。`worker.js` 下載得到卻開不起來，才說這個瀏覽器不行。
- 測試：`browserProgramFiles.test.ts`、`browserAppWorkerLoads.test.ts`，真瀏覽器的 `e2e/browser-app/startDownloadDropped.mjs`（把每個檔案在一半切斷）。

**內建英文標籤改成隱藏**（2026-12-11 起；`backend/src/browser/seedTags.ts` 一處決定，和有沒有範例筆記無關）：用不到的內建標籤（`UNUSED_SEED_TAG_NAMES`）在打包資料庫裡就設成隱藏
（`hidePackagedSeedTags`），第一次打開不寫任何東西，所以等著「加入我的裝置」的空副本仍然收得下另一台的筆記；不放進垃圾桶，所以「最近刪除」只會有使用者自己刪的東西。
更早開的副本在開啟時補藏（`hideUnusedSeedTags`）：只藏安裝時就有的那幾列（migration 建的：建立時間等於某筆 `schema_migrations.applied_at`，自己建的同名標籤不算）、而且沒掛在任何筆記上（含垃圾桶）、底下沒東西、建立後沒改過的；等著另一台的筆記時不寫，加入過別台的不動。
以前開過、標籤已在垃圾桶裡的副本，開啟時一次性（`hideRetiredSeedTags`，記號 `seed-tags-hidden`）
把其中確實是內建標籤的（`deletedSeedTagsAmong` 用 SQL 核對，同名的一般筆記和自己建的同名標籤不動）救回並隱藏；有一個失敗就不寫記號，下次開啟再試。

已知的邊界：只有 OPFS 被清掉、localStorage 與頁面副本還在時，先畫出的是已經不見的筆記；`ready` 回報 `firstOpen` 後照舊顯示「筆記不見了」的提示，
同步發現是另一份資料後換成內建筆記；若內建資料庫的帳號與記號不同（不同建置），畫面是既有的「帳號已變更，請重新整理」。

量測（`node e2e/browser-app/measure.mjs --reopen`：雲端容器 4 核、Chromium、Pixel 5 視窗、頁面與所有 worker CPU 降速 4 倍、約 400 則合成筆記、一則開著；同一台機器先後量改前（`origin/main` 的建置）與改後，各五次的中位數，從頁面開始算；改後一能編輯就打字）：

| | 改前 | 改後 |
| --- | --- | --- |
| App 的框架出現 | 2571 ms | 619 ms |
| 上次開著的筆記內文出現 | 4097 ms | 2344 ms |
| 筆記可以編輯 | 4097 ms（一出現就能） | 2624 ms |
| worker `ready` | 1981 ms | 2390 ms |
| 第一個打的字被 worker 收下 | 6442 ms | 5043 ms |

worker 變慢約 0.4 秒是同一台 4 核機器上頁面與 worker 搶 CPU（頁面現在在這段時間有工作做）；手機的核心多，沒在實機量。
冒煙測試（`smoke.mjs` 第 1b 段）把 `worker.js` 延後 6 秒送出：上次的筆記要在 worker `ready` 之前出現、那時打字不會改到筆記而且頁面說「還在開啟，等一下就能改」；
開好之後同樣的打字要寫進筆記並存好（對照）；
反向對照是第一次開（沒有記號）同樣延後時只顯示開機畫面、不掛 App；第二個分頁仍只顯示「已在另一個分頁開啟」。第 2、7、8 段確認恢復畫面與兩種開機失敗在先掛 App 的情況下照樣出現。

## 2. fetch 橋：為什麼放在頁面的 fetch，不用 Service Worker

選頁面的 fetch 層（`window.fetch` 與 `EventSource` 換成走 worker），理由：

1. **Service Worker 會被瀏覽器隨時停掉**（閒置幾十秒就停），而資料庫必須一直活在記憶體裡；SW 頂多是另一跳，真正握著資料庫的仍是 Dedicated Worker。多一跳＝多一種「SW 睡著了」的失敗。
2. 前端所有讀寫本來就走 `lib/api`、better-auth client、`downloadBlob` 這幾個地方，攔 `fetch` 一處就全涵蓋；`/api/events/stream`（SSE）換成 `EventSource` 的替身，讀同一座橋的串流，**不改前端任何呼叫端**。
3. 部署只需要靜態檔，不需要 SW 的註冊範圍與路徑（第 3 批的 PR 預覽網址在子路徑，SW scope 會多一個麻煩）。

代價與缺口：瀏覽器自己發出的請求（`<img src="/api/media/…">`、`<a href download>`）看不到 `window.fetch`。
`<a download>` 已處理（`lib/browserAppBridge.ts` 在 capture 階段攔下，經橋取回後交給瀏覽器下載）；圖片與檔案第 3 批不行，所以當時關閉上傳。
第 4 批才加了 Service Worker，**而且只用來轉 `GET /api/media/*`**（§14）；上面第 1、3 點的理由對「資料庫與 /api」仍成立，所以 /api 照舊走頁面的 fetch。

細節：

- **瀏覽器禁止的標頭**：頁面不能送 `Cookie`；Worker 裡的 `Request` 會丟掉 `cookie`／`origin`。`localSession.ts` 用 `Proxy` 把 `headers` 換成含 session cookie 與 `origin` 的 `Headers`（一般 `Headers` 接受任何名稱）。
- **登入**：試用版只有一個人，沒有登入畫面。快照裡已有本機帳號；worker 開機後自己登入（密碼固定、不是祕密：帳號只在這個瀏覽器的資料庫裡，能讀到密碼的程式碼本來就能讀資料庫）。每次啟動換新的 session 簽章密鑰（`env.ts`）；請求遇到 401（session 過期）會重新登入並重送一次。「登出」被擋下（回成功但什麼都不做），免得把人鎖在自己的筆記外。
- **帶 Bearer 的請求**：worker 照樣補上本機登入的 cookie，但後端只用那個 Bearer 認證（`app.ts`）：撤銷或偽造的權杖回 401，不會退回成本機擁有者，與伺服器版、桌面版相同（以前這一步是 parity 的已知差異，2026-11-20 起沒有了）。
- **SSE**：`/api/events/stream` 的回應是串流；worker 在佇列**外**讀它（它轉發記憶體裡的通知），每個片段轉給頁面，`EventSource` 替身解析 `data:` 行。唯一碰資料庫的是「哪些列變了」（`rows`）框：送出前用 `readPolicy.readableAmong` 查一次讀得到哪些筆記，這個查詢跟其他查詢一樣經 `PglitePool` 的同一把鎖排隊（`dbPglite.ts`）。這些通知來自 worker 自己的 PGlite：`services/rowsChanged.ts` 的 `startRowChangeListener()` 用 `LISTEN onden_rows` 收資料庫在提交時發的通知。
- **回應**：非串流的回應在佇列裡讀完整個 body 才送出，所以匯出 zip 這類「讀 body 時才查資料庫」的回應也在序列之內。

## 3. 一個佇列，一個分頁

- 所有 `/api` 請求、週期工作（`useJobRunner`，`backgroundJobs.ts` 唯一的新增）、存檔都進同一個 `queue`；這是可攜後端 §3 說的「串行堆疊 context provider 夠用的前提」。
- **同時只有一個分頁**：頁面以 Web Locks 搶 `onden-browser-app-owner`，搶不到的分頁顯示「已在另一個分頁開啟」（兩個 worker 寫同一份副本會互相蓋掉），並繼續排隊等鎖（`webLock.ts` 的 `holdTabLock`）：那個分頁關掉後，這一頁自己打開。沒有 Web Locks 的舊瀏覽器（Safari 15.4、Firefox 96 以前）**不打開存的資料**，畫面說「這個瀏覽器太舊」並提供「暫時試用」（`?temp=1`，什麼都不存）：存檔改成映像＋變更紀錄之後，兩個 worker 各自記著自己的世代與序號，混寫會把一邊的紀錄套到另一邊的映像上，資料庫就打不開了，不再是「最後存的贏」（`BrowserAppShell.tsx`、`webLock.ts` 的 `canHoldTabLock`）。另外 IndexedDB 的紀錄用 `add`（同一序號已有紀錄就失敗、改寫映像），但這只是補強，不能代替單一分頁。
- **上一頁／下一頁快取（bfcache）**：頁面進快取時是凍結、不是關掉，鎖和 worker 都還握著，同一分頁再開同一個網址就被擋在外面（#2165，業主的 Chrome 142 平板）。所以一般模式把「進快取」當成關分頁：`lib/pageHide.ts` 的 `onPageCached` 在 `pagehide`（`persisted`）時，本機版的外殼結束後端 worker、放開分頁鎖。頁面自己的那一半是 `lib/data/pageLeave.ts` 的 `endPageInBackForwardCache`（`components/BuilderWorkspace.tsx` 在工作區那一包載入時呼叫；登入頁沒有本機副本和寫入鎖，不掛、也不為此載入資料層），**連伺服器的頁面也一樣**：結束本機副本的 worker（`endLocalCopyWithPage`），並用 `lib/data/sendingHere.ts` 的 `stopAllSendingHere` 放開送出中寫入的鎖（凍結的頁若還握著，新頁的排空會一直等它，Chromium 則會因 `weblocks-contention` 把它趕出快取）。本機副本的 worker 要結束，是因為離開時它正把整份副本寫進 IndexedDB，WebKit 不會放開凍結頁面沒寫完的交易，下一頁就打不開副本，剛打的字留在「待確認」紀錄裡送不出去；從快取回來（`pageshow`，`persisted`）就重新載入，跟重新打開一樣。已經送進 worker 但還沒存進副本的修改在 worker 的日誌裡；同一個 `pagehide` 裡、排在這之後的存檔已經送不到 worker，靠的是頁面端的佇列列與「待確認」紀錄（`writeQueue.ts` 的 `recordWrite`、`submitWrite`），下次開機補送。這和真的關分頁不完全一樣（關分頁時 worker 還來得及收到最後一則），差在由哪一層補回，不差在會不會留下。裝置頁（§21 的 `localNode`）沒有頁面端佇列，對它來說進快取就和關分頁一樣。臨時模式不取鎖、資料只在 worker 記憶體，所以不受影響，快取照樣整頁保留。e2e：`e2e/browser-app/sameTabReopen.mjs`（Playwright 預設關掉 bfcache，腳本用完整 Chromium 把它打開）。
- 啟動的週期工作只有：工作區時鐘、dispatcher catch-up、任務模組的排程（週期任務滾動）、舊段落寫法的轉換（`block-marker-repair`：開機後幾秒一次、之後每 6 小時；升級上來的筆記靠它做完，每篇之間讓出佇列；分批匯入還在等的連結由匯入的最後一輪或再次匯入補上）。**沒有**：outbox（git／GitHub 備份）、RSS 抓取、推播提醒、事件修剪。

## 4. 持久化：記憶體優先，只把改過的位元組存到 OPFS／IndexedDB

實驗（[browser-trial §3.3](../research/browser-trial/README.md)）量到 PGlite 直接用 `opfs-ahp://` 首次建庫 13.5 秒、`idb://` 38 秒，Safari 又不支援 `opfs-ahp`。
所以 PGlite 一律跑在記憶體。2026-11-30 以前每次存檔都把**整個資料庫**（`dumpDataDir`，約 71 MiB）重寫一次：平板上每次約 0.67 秒打包＋0.44 秒寫入，
而且存檔插在請求前面，打字時每停一下，下一個請求就等到 0.6～1.2 秒。現在改成**只存改過的部分**：

- **記錄改了什麼**（`databaseFiles.ts`）：PGlite 跑在它自己的 `MemfsFrontendFS`（PGlite 0.5 內建：一般的記憶體檔案系統，但每次寫入都被記下是哪個檔、哪段位元組）。
  我們給它的 `StorageBackend` 每個查詢後只**記下路徑與範圍**，不碰儲存空間、不複製位元組。
- **一次存檔通常是一筆「變更紀錄」**：在佇列的一個工作裡（請求之間，沒有交易進行中）把記下的範圍從記憶體讀出來（改一則筆記約 30 KB：Postgres 先寫交易日誌 WAL，改過的資料頁留在記憶體到 checkpoint 才寫回），
  佇列立刻放行，紀錄在佇列外寫進儲存空間。量到的存檔工作佔用佇列 2～50 ms（以前約 0.4～1 秒）。
- **偶爾是一份「整份映像」**：沒有映像時（首次開啟、舊格式升級）、有一筆紀錄沒寫成功時、或一次要存的量超過映像的一半（例如還原備份）立刻做；
  紀錄累積到映像的 1/4（至少 16 MiB）時，等**頁面安靜 5 秒**（`COMPACT_IDLE_MS`，期間每次修改重新計時）才做；累積到和映像一樣大（至少 64 MiB）就不再等（`imageDue`）。
  映像前先 `CHECKPOINT`（資料頁寫回檔案、WAL 可回收），然後**直接從記憶體寫進 OPFS**（不另外打包一份 71 MiB 的暫存）。映像會佔住佇列（桌機約 0.3 秒），所以只在安靜時做。
- 存的格式（`fileFormats.ts`）：映像是資料庫目錄的 tar（和 `dumpDataDir` 同一種，所以**舊格式的副本就是一份「沒有紀錄的映像」**）；
  紀錄是 24 位元組的標頭（`ODC1`、映像的世代、序號、長度、CRC-32 ×2）＋JSON（每個檔的大小、改了哪幾段）＋那幾段位元組。全新的檔案（例如新的 16 MiB WAL 段）只存非零的 8 KiB 頁。

| 儲存空間 | 何時用 | 做法 |
| --- | --- | --- |
| OPFS | 有 `navigator.storage.getDirectory()` 且能建立 sync access handle（Chromium、Firefox、Safari 15.2+ 的 Worker） | 映像兩個槽位 `slot-a`／`slot-b` 輪流，各有一個紀錄檔 `changes-a`／`changes-b`；兩個指標檔 `pointer-a`／`pointer-b` 輪流寫，各帶遞增編號與 CRC。新映像：寫進另一個槽位並 flush → 清空那個槽位的紀錄檔 → 寫另一個指標檔。紀錄：附加在目前紀錄檔的結尾並 flush（不動指標）。舊版看的 `current` 放墓碑（見下方「舊版 App 打開新格式」） |
| IndexedDB | 第一次放筆記時 OPFS 不能用（舊 Safari、部分無痕視窗、被拒）；已經有副本的照原處開（§4.2）。測試用 `?store=indexeddb` 當成沒有 OPFS | 同一個 object store：映像在 `image`（gzip，約 6 MiB；IDB 寫大值慢），紀錄在 `change-0000000001`…；新映像、清掉紀錄、在 `database` 放墓碑是同一個交易，每筆紀錄一個交易（`durability: "strict"`、用 `add`）。資料庫版本不變（仍是 1）：舊版 App 要能打開資料庫、讀到墓碑而失敗，而不是打不開資料庫就當成「沒地方存」照樣跑 |
| 無 | 兩者都不行 | 介面直說「這個瀏覽器沒有提供保存的地方，請下載備份」；從不宣稱已保存 |

**哪些地方會走到 IndexedDB**（#2565，讀程式推得，除 Chromium 強制模式外沒有實跑）：只有用瀏覽器版建置的地方，也就是瀏覽器版網站與 Android「本機版」APK（`android-apk.yml` 的 `local`）。桌面 App 跑自己的後端行程、伺服器版與 Android「server」版連伺服器，都不走這裡。選哪個是每次開啟時偵測（`openSnapshotStore`）：能用 OPFS 就走 OPFS；有 Web Locks 但 OPFS 用不了時走 IndexedDB（沒有 OPFS 的較舊版本、部分無痕視窗、被設定關掉，或那一次開啟 OPFS 出錯）。沒有 Web Locks 的瀏覽器與區網 http 兩者都不走，不打開存的資料（§3）。兩次開啟選到不同位置時最後的修改會遺失（PR #3231 的審查已重現，尚未修）。某台裝置實際走哪條，看診斷資訊的「儲存方式」（「檔案空間」＝OPFS、「資料庫空間」＝IndexedDB）。

`?store=indexeddb` 只是測試旗標：頁面會把它從網址收掉，所以測試每次重開都要自己帶上（`smoke.mjs` 的 `base`、`addressOf`），裸的 `reload()` 會打開 OPFS。

**讀回來一定是某一次存檔時的資料庫，不會半新半舊**（`snapshotStore.ts` 檔頭）：

- 紀錄有 CRC、映像世代與序號：讀到第一筆缺了、寫到一半（CRC 不符）、世代不對或序號跳號的就停，之後的都不用；下次附加前先把檔案截到最後一筆完整紀錄的結尾。
- 瀏覽器沒有空間時不一定會報錯：Chromium 148 的 `write` 回答全部寫完、`flush` 沒有錯，檔案卻還是原來的長度（2026-12-24 在真瀏覽器量到）。所以寫 OPFS 只經過 `browser/accessHandle.ts`：flush 之後看檔案有沒有真的長到該有的長度，沒有就當成 `QuotaExceededError`，走原本「存檔失敗」那條路。上傳的檔案（§14）也一樣。
- OPFS 的新映像要等槽位與清空的紀錄檔都 flush 了，才寫指標；指標本身寫到一半（CRC 不符）就用另一個指標檔，它指的舊映像與舊紀錄這時還沒被動過。
- 讀指標時只有「檔案不存在」算沒有；兩個指標檔都在卻都讀不懂、讀取出錯、槽位大小不符、IndexedDB 只有墓碑沒有映像，都丟出錯誤，不會被當成「第一次開」而從預設資料庫開始、再蓋掉舊的映像（只有第一個指標寫到一半、沒有另一個可退時，才退回舊格式或「沒有」）。
- **存的資料讀不出來或套不上**（上面這些錯誤、紀錄套不上、Postgres 在重建出的檔案上開不起來）：開機失敗，種類是 `damaged-copy`（`worker.ts` 的 `boot()`），畫面「存的資料讀不出來」提供「下載舊資料」與「重新開始」（要再按一次「清掉並重新開始」確認）。下載時能套的紀錄先套上，套不上的那筆起不再套，檔名帶 `incomplete`、畫面寫「下載不完整：最近的修改讀不出來，這份是較早存的」（`copyForDownload`）；連映像都讀不出來時說「存的資料讀不出來，沒辦法下載」，不說成「找不到」。冒煙 8b 段在瀏覽器裡走這條路。
- 舊格式（指標檔 `current`，或 IndexedDB 沒有世代的 `database`）讀成「映像＋零筆紀錄」；第一次存檔就是新映像（寫在另一個槽位）。升級中途被殺，下次仍讀到原封不動的舊副本。
- **舊版 App 打開新格式（降版、回滾）必須拒絕，不能當成「沒有存過」**（§12.1「不降版、不蓋掉」）。舊版找不到資料就從預設資料庫開始，第一次存檔寫進 `slot-a` 並寫 `current`，會蓋掉新格式的映像；IndexedDB 的舊版只讀 `database`，會開出沒有紀錄的舊映像再整份蓋回去。所以：
  - OPFS：寫第一份新格式映像之前，先把舊指標另存為 `current-before`，再把 `current` 改成墓碑 `{"slot":"slot-a","bytes":-1,…}`（舊版解析得了，但沒有任何槽位是 -1 bytes，或槽位不存在，讀取就丟錯、開機失敗，不寫任何東西）。墓碑一次寫一個 512 位元組的磁區、不先截短，所以 `current` 不會變空或變短；儲存裝置以磁區為單位寫入，只有磁區內寫到一半這一種情形會讓舊版讀成「沒有」，下次新版寫映像時補好。新指標寫好後刪 `current-before`。
  - IndexedDB：映像放新鍵 `image`，`database` 放墓碑（標成 gzip 但不是 gzip 的位元組；舊版交給 PGlite 的 `loadDataDir` 會失敗，開機失敗）。
  - 測試：`browserSnapshotStore.test.ts` 的「an older app opening what this version saved」用 main 上舊的讀取邏輯（`test/helpers/olderBrowserStore.ts`）讀新格式，必須是失敗、不能是「沒有」；OPFS 另在升級的第一份映像的每一個時間點殺一次，舊版看到的不是原封不動的舊副本就是拒絕。拿掉墓碑時這兩則紅。
- **檔案先變小、再變大**：PGlite 回報的 `truncate` 旗標表示這個檔案的大小被設過（被截短，或被 fallocate 長回來——記憶體補零，但不記範圍）。這時記下的範圍不足以重建，那個檔案整份取（非零的頁，從零重建；`databaseFiles.ts` 的 `apply`）。Postgres 很少設大小（VACUUM 截短、大量 COPY），一般修改只有寫入，量過一般的新增／修改不會走到這條。測試：`browserCrashSafety.test.ts` 的「a file made smaller and then bigger again」逐位元組比對映像＋紀錄與記憶體（拿掉這一行就紅），隨機當機測試也會隨機做 `DELETE`＋`VACUUM`＋`COPY`。
- **兩次存檔之間的 CHECKPOINT**（§4.1 的 `recycleWal`）：`wal_recycle` 關掉時，CHECKPOINT 會刪掉不再需要的 WAL 檔、之後的新段是新檔；刪檔記在紀錄的 `ops`、新檔整份取（非零的頁），和其他寫入一樣。測試：「a CHECKPOINT between two saves」用 worker 同一個開法（`dbPglite.ts` 的 `openPglite`，同一組啟動參數），在一個存檔區間內換段＋CHECKPOINT，逐位元組比對並重開（讓 `applyChange` 不刪 `pg_wal` 的檔就紅）；隨機當機測試也隨機做這一步。
- 測試：`browserCrashSafety.test.ts` 用真的 PGlite 和一個會在任意操作死掉的假 OPFS（沒 flush 的寫入可能到了、沒到或只到一半），隨機種子；第二個測試把同一筆紀錄的每一個時間點、同一份映像結尾的每一個時間點都殺一次，比對讀回來的每個檔案位元組。
  負對照：把「寫指標」移到「寫映像」之前，兩個測試都紅（`saved copy is incomplete`）。瀏覽器裡的版本是 `e2e/browser-app/crashReopen.mjs`（`Worker.terminate()` 在隨機時間點，重開後每個已回「已存」的修改都在）。
  兩支測試各守一半：當機測試直接呼叫儲存空間、一次一個操作，不經過 `saveLoop`；「紀錄在佇列外寫入時，下一筆已經在取」的交錯由 `browserSaveLoop.test.ts`（存檔時機）守住。
  「下載舊資料」在紀錄套不上去時給映像加上套得上的那幾筆，並標成不完整（`copyForDownload`），不把較舊的一份當成全部；測試在 `browserSnapshotStore.test.ts`。
  `takeChange` 假設取的時候 PGlite 沒有還沒交出來的寫入：存檔在佇列工作內、拿著連線池的鎖（`worker.ts` 的 `hold`）時取，所以成立；不經佇列與連線池直接跑查詢的程式會讓這個假設失效。

**何時存**（`saveLoop.ts`）：每個可能寫入的工作之後，以 `txid_snapshot_xmax`（只有寫入交易才會增加）判斷資料庫有沒有真的變動；變動後 **0.5 秒沒有新變動就存**，連續變動最久 **2 秒**內一定存（`MAX_UNSAVED_MS`），沒存的修改累積到 **20 筆**也立刻存（`MAX_UNSAVED_CHANGES`，同時限制重開要重放的日誌長度：最多 20 筆，平板上每筆約 0.1～0.4 秒）。以前整份副本貴，這兩個數字是 10 秒與 100 筆；現在一次存檔只是幾十 KB，就縮短了。時間或筆數到了的那一次存檔**插在還在排隊的請求前面**（`queue.runNext`，只等正在跑的那一個）：2026-11-12 量到，頁面一次丟 300 個請求不等回答時，排在隊尾的存檔等了 80 秒以上、一份都沒存；
紀錄依「取出的順序」寫進儲存空間（在佇列的工作內就串好，晚取的不會先寫，否則會把舊位元組蓋在新的上面；有單元測試）。
重放日誌時開啟畫面顯示「恢復 N 筆中的第幾筆」（worker 的 `replay-progress` 訊息）。純讀的 `POST /api/sync` 不進日誌（以前它永遠不會被裁掉，每次重開都「recovered 1」並多存一份完整副本）。
頁面隱藏或關閉時（`onPageHide`：`pagehide`＋`visibilitychange`）立刻存。「已保存」只在儲存空間真的收下那一筆、而且存的期間沒有新變動時才成立（有單元測試）。

**量測**（`e2e/browser-app/bench/persistBench.mjs`，headless Chromium 桌機視窗，400 則約 2 KB 的筆記，用到的 20 則先各改一次不計；2026-11-30，雲端容器，**不是平板**）：

| | 改之前（整份副本，`main` d5d63aed） | 改之後（變更紀錄） | 對照：完全不存（`?temp=1`） |
| --- | --- | --- | --- |
| 平均每次修改寫入（每 1.5 秒改一次） | 65.7 MiB | 0.03 MiB | — |
| 連續打字（每 0.55 秒一次）的 PATCH | 中位 227 ms、最慢 610 ms；每次存檔 0.44～1.7 秒 | 中位 54 ms、最慢 295 ms；每次存檔 2～40 ms | 中位 83 ms、最慢 220 ms |
| 連續 20 個 PATCH（不停） | 中位 30 ms、最慢 444 ms（碰到一次整份副本） | 中位 85 ms、最慢 563 ms；存檔 40 ms 以下 | 中位 361 ms、最慢 395 ms |
| 儲存空間 | 約 131 MiB（兩個 71 MiB 槽位） | 約 73 MiB（一份映像＋紀錄）；第二次做整份映像之後兩個槽位都在，長期約兩份（約 131 MiB） | — |
| 重開（到能回答） | 1.7 秒（worker 1.2 秒） | 1.6 秒（worker 1.1 秒） | — |

不停的連續 PATCH 在這台機器上本來就會偶爾到 0.3～0.6 秒，**完全不存檔的對照組也一樣**（每次存檔只佔 40 ms 以下），所以那是資料庫本身的時間，不是存檔。手機視窗（Pixel 7 模擬）的數字同方向，見 PR 說明。
重開要重放的日誌最多 `MAX_UNSAVED_CHANGES`＝20 筆（以前 100 筆）；紀錄在開機時於記憶體套用，最多約一份映像的大小（超過就會先做新映像）。

開開關關：開機時把映像與之後的紀錄在記憶體裡套好（`savedTree`），再交給 PGlite；Postgres 照常從 WAL 做當機復原（和以前 `dumpDataDir` 的副本一樣，副本從來不是 checkpoint 過的乾淨狀態）。

**最多可能丟多少**（第 3 批之後；寫入日誌見 §12.2）：

| 情況 | 可能丟 | 為什麼 |
| --- | --- | --- |
| 正常關分頁、重新整理、切到別的 App | **0**（日誌有收到、頁面也回「已存」的修改） | 每個寫入請求在後端執行**之前**先記進 IndexedDB 日誌，記好才回答頁面；下次開機把副本之後的日誌重放（冒煙測試必過項：丟掉頁面的「立刻存檔」訊息、馬上重新整理，修改仍在） |
| 瀏覽器行程被殺（iOS 背景被系統回收、當機、斷電） | 日誌已寫入磁碟的都在；**最多丟瀏覽器還沒把日誌交給磁碟的最後一次修改**（IndexedDB 的 `durability: "strict"` 要求寫入前不回覆；Safari 忽略這個選項，所以 iOS 上這句話是「盡力」，要實機檢查，見 iOS 清單第 3、4 項） | 日誌是 IndexedDB；斷電時是否真的落盤由瀏覽器與作業系統決定 |
| 單一請求內容超過 16 MiB（日誌不收） | 該次修改在下一次存檔之前（**最多約 2 秒**）若行程被殺就會丟；頁面狀態的 `journalSkipped` 會記次數，診斷資訊也列出 | 日誌不存大內容；一般筆記遠小於此 |
| 瀏覽器沒有 IndexedDB 可用（極少數無痕模式） | 修改後立刻關頁可能丟最後 0.5 秒左右；行程被殺最多約 2 秒＋一次存檔的寫入時間 | 沒有日誌（日誌與 IndexedDB 的存放處都要 IndexedDB），只剩 OPFS 的存檔；診斷資訊的「修改紀錄」寫「關」 |
| 重放時某個請求被後端拒絕（例如重放時目標已不存在） | 那一項；伺服器回 4xx 的視為原本就被拒絕（不算遺失），只有 5xx 或例外才算「無法套用」，會在開機時回報（`recoveryFailed`） | 重放是依目前狀態再跑一次，沒有保證每一項都能成功 |
| 還原備份剛結束就關頁 | **0**（盲測修正批起）：還原結束時 worker 在持有佇列的同一個工作內存一份副本（`saveLoop.flushInJob`），頁面的進度查詢排在後面，所以聽到「完成」時結果已在瀏覽器的儲存空間；存不下時（存檔失敗：滿了、被擋；和帶入另一台的檔案同一個判斷 `mayBeSaidDone`：只有臨時工作階段本來就不留副本，照常說完成；沒有可用儲存空間的瀏覽器不算。中途失敗而留下部分改動的還原也一樣），查詢聽到的不是完成而是 `restore_not_kept`，畫面說還沒存下、請讓瀏覽器能存下資料、重新載入後再還原一次（`browser/restoreKept.ts`，issue #2028）。之後仍照常存檔（停掉會丟掉接著打的字），空間回來後的某次存檔可能把還原一起存下，所以畫面不保證重新載入後是哪一邊 | 還原的各步驟不進日誌（上傳只存在記憶體，重放時找不到），所以靠這份「結束時存一次」，不靠 0.5 秒的閒置存檔 |
| 清除網站資料、換瀏覽器／裝置、Safari 7 天沒互動的 ITP 清除 | **全部**（沒有伺服器副本；日誌與副本都在同一個瀏覽器的儲存空間裡） | 所以「下載備份」常駐、會提醒（§12.3）；介面不叫它「已同步」 |

第 2 批的寫法（沒有日誌時）留作對照：修改後立刻重新整理，Chromium 實測會丟那次修改；2 秒後重新整理則保住。

副本讀不出來（損毀）時**不會**默默換成預設資料庫：開機失敗並顯示訊息，由「重新開始」明確清掉。

頁面這一端的本機副本（`lib/localDb` 的 sql.js 鏡像）照正式版的方式運作，但它是**第二份**：worker 若從較舊的副本還原，頁面鏡像的游標會比伺服器新；正式版對「伺服器退回」本來就有處理（`landBootstrap` 的 `rewound`），所以沿用，不另外關掉。「重新開始」會一併刪掉頁面的 IndexedDB。

### 4.1 記憶體與 WAL（2026-12-08）

業主手機（POCO F6 Pro，真實備份還原後：400 則筆記、3551 個版本）量到 PGlite worker 閒置時：記憶體檔案系統裡的資料庫目錄 489 MB，其中 **WAL（`pg_wal`）384 MB**（24 個 16 MB 段）、真正的資料 89 MB；wasm 堆積 189 MB。原因兩個：

1. **PGlite 是單人模式的 Postgres，沒有 checkpointer**：WAL 量再大也不會自己做 checkpoint，`max_wal_size` 不起作用，只有明確的 `CHECKPOINT` 才回收段。所以每一次修改的 WAL 都留在記憶體裡，也進了每一份整份副本。
2. **wasm 堆積只長不縮**，而且 0.5.x 的 `pglite.wasm` 自己宣告最少 128 MB（2048 頁，0.5.14～0.5.17 都一樣；`initialMemory` 給更小會載入失敗）。預設 `shared_buffers` 128 MB 加上其他配置就超過這個底，長到 189 MB；一次重的索引建立（`maintenance_work_mem` 預設 64 MB）再長到 227 MB，直到重新載入。

做法（`dbPglite.ts`；所有 PGlite 節點一樣：瀏覽器、桌面、測試）：

| 做法 | 在哪 | 為什麼 |
| --- | --- | --- |
| 設定放在 Postgres 的啟動參數（`-c 名稱=值`，`PGLITE_SETTINGS`） | `openPglite` 的 `startParams` | 新資料庫與已存的副本一樣生效，不必改副本裡的 `postgresql.conf`（舊副本是伺服器預設值）；也不用 `ALTER SYSTEM`＋reload。不用 PGlite 的 `postgresqlconf` 選項：它整份覆寫 `postgresql.conf` |
| `shared_buffers` 16 MB | 同上 | 資料本來就在記憶體（瀏覽器）或作業系統快取（桌面），大的緩衝池是第二份；16 MB 讓堆積停在 128 MB 的底。32、48 MB 量過：記憶體一樣（都在底下），搜尋也沒有比較快 |
| `min_wal_size`／`max_wal_size` 32 MB（允許的最小值：兩段）、`wal_recycle` 關 | 同上 | checkpoint 後只留正在寫的一段（16 MB），不把舊段改名留著 |
| `maintenance_work_mem` 16 MB、`work_mem` 4 MB、`temp_buffers` 2 MB | 同上 | 一個查詢或一次建索引最多拿多少堆積。量到：在約 100 MB 的表上建 trigram 索引，64 MB 時堆積 128 → 184 MB 且不再縮，16 MB 時停在 128 MB，時間 23.5 → 22.3 秒（沒變慢）。超過 `work_mem` 的排序寫暫存檔，查詢結束就刪，不留在堆積裡 |
| 代替 checkpointer：寫入超過 `max_wal_size` 就 `CHECKPOINT`（`recycleWal`） | `PglitePool`：連線交還後，最多每秒看一次 | 還原、匯入、帶資料進來都是一批一批的交易；批與批之間會插進來，WAL 不會在一次還原裡累積幾百 MB |
| 每份整份映像之前 `CHECKPOINT` | `worker.ts` 的 `beforeImage`（§4） | 映像只帶一段 WAL；小修改之後的 checkpoint 約 2 ms（p95 11 ms），映像本身要 100 ms 以上。重開時要重放的 WAL 也變少。平常的存檔只是變更紀錄，不做 checkpoint；`recycleWal` 的 `CHECKPOINT` 寫回的資料頁和刪掉的 WAL 段，跟其他寫入一樣由 `databaseFiles.ts` 記下、進下一筆紀錄 |

桌面版（Node 的 PGlite，資料在磁碟）用同一組設定：同樣是單人模式，`pg_wal` 在磁碟上一樣只長不收（直到關閉）；長時間開著的行程一樣只長不縮。代價：資料不在 16 MB 緩衝池裡時要從檔案讀，Node 實驗（約 100 MB 的表、全表掃描）128 MB 約 70 ms、16 MB 約 105 ms；桌面沒有實機量。

量測（`e2e/browser-app/bench/memoryBench.mjs`，雲端容器 headless Chromium，合成資料：400 則筆記、還原後 3741 個版本、81 張圖，還原後資料表 57 MB；同一份備份還原進新的瀏覽器資料，改前改後交錯跑兩輪，數字是兩輪；另有後端測試同時在跑，延遲有雜訊）：

| | 改前 | 改後 |
| --- | ---: | ---: |
| 還原時的高峰（檔案＋wasm＋JS） | 967／966 MB | 459／547 MB |
| 還原完、存好之後閒置 | 444 MB（wasm 227） | 264／264 MB（wasm 128） |
| 重新載入後閒置 | 399 MB（檔案 185、wasm 189、JS 24） | 256／256 MB（檔案 105、wasm 128、JS 23） |
| 存下的副本（OPFS 合計） | 336 MB（`pg_wal` 96） | 176／176 MB（`pg_wal` 16） |
| 存筆記 p50／p95 | 49／193、53／179 ms | 50／108、58／181 ms |
| 搜尋 p50／p95 | 344／642、364／923 ms | 389／633、468／752 ms |

- 搜尋 p50 兩輪之間差很多（改後 389／468 ms；同一組設定的 0.5.17 是 387／316 ms），改前 344／364 ms：看不出一致的變慢，也不能說證明一樣快；p95 改後不比改前差。
- 目標「閒置總量約 250 MB 以下」：差一點（256 MB），剩下的大頭是 wasm 的 128 MB 底；目標「wasm 堆積 60～80 MB」在 0.5.x 做不到（模組本身宣告 128 MB）。
- **還原後重開 worker 不划算**：還原完閒置 264 MB，重新載入後 256 MB，只差 8 MB（wasm 已經停在底，不會因還原而長）；所以沒有加「還原後重開 worker」。
- 還原高峰剩下的大頭是整份副本本身：以前 `dumpDataDir` 在記憶體裡做一份 tar，寫進 OPFS 時再複製一次。現在映像直接從記憶體檔案系統寫出（§4，不另外打包），平常的存檔只寫變更紀錄；這張表的數字是改之前量的，還原高峰沒有重量。
- 現在用 PGlite 0.5.17。和 0.5.14 比過：閒置記憶體與副本大小相同，高峰（553／494 MB）、存檔（55／146、45／131 ms）、搜尋（387／659、316／606 ms）都在同一組設定兩輪的雜訊範圍內，沒有變好也沒有變差；瀏覽器版從不跑 initdb（用預先遷移的快照），後端產品程式也不用 PGlite 的 `transaction()`（只有分散式同步的模擬節點用）。磁碟上 0.5.14 建的資料目錄（含 pgvector）0.5.17 打得開、寫入後 0.5.14 也還打得開。

### 4.2 筆記存在哪（`browser/notesHome.ts`）

同一個瀏覽器可能這次開啟有 OPFS、下次沒有（更新、設定、配額）。以前每次開啟重新挑，日誌只有一份，結果是已回「已存」的修改永久不見、或看起來舊筆記全沒了。現在只有 `notesHome.ts` 知道有兩種儲存，worker 其他部分拿到的就是「一份副本、它的檔案、它的日誌」。

- **先看兩邊再挑**。有副本的那一邊就是它，不管另一種儲存這次能不能用；OPFS 的試寫只在兩邊都沒有副本、要放新筆記時才做。
- **記住用的是哪一份**：IndexedDB 資料庫 `onden-browser-app-home` 的一筆 `{place, copy, saved}`。它只需要回答「筆記在 OPFS、這次看不到 OPFS」，這時 IndexedDB 是讀得到的；反過來 IndexedDB 打不開時，裡面有沒有副本本來就看得出「不知道」。
- **看不到記住的那一邊就不開**（`unreachable-copy`）：畫面說「現在打不開存筆記的地方」，只給重新整理，不建新副本、不給重新開始。那一份從沒存成功、也沒有日誌時，才改用別處。
- **舊使用者沒有這筆紀錄**：從看得到的副本補記。兩邊都看不到副本、而頁面的記號（`lib/browserAppDataMark.ts`）說這裡有過自己的筆記時：IndexedDB 打不開，或 OPFS 看不到但 IndexedDB 還留著以前的日誌（所以它沒被清過），同樣不開。兩邊都被清掉的照舊開新的、告訴人筆記不見了。
- **兩邊都有副本**（修正前就分開過的瀏覽器）：都不刪。第一次開「較晚存的」（副本的 `savedAt`；舊副本沒有，兩邊都沒有時開 OPFS，和以前看到的一樣），之後照紀錄。本機版的面板說還有另一份，按「打開另一份」切過去（可下載備份），再按一次切回來。另一份已知讀不出來時先說明，再按一次才切。打開的這份啟動失敗時，失敗畫面也給「打開另一份」（worker 在啟動失敗後仍接受切換）。切換的紀錄寫不進去時什麼都不變，頁面照常存檔並說沒切成。「重新開始」只清打開中的那一份。
- **日誌屬於副本**：每份副本有固定的名字（`CopyMeta.copy`），日誌的每筆帶著它，只重放到那一份，只有那一份存好之後才清那些筆。沒有名字的舊日誌歸誰只由 `notesHome.ts` 的 `judgeUnnamed` 決定。只有**舊版做出的副本**收它，看名字的種類（`keepsOldLog`）：存下時沒有名字，或名字是 `unnamed-opfs`／`unnamed-indexeddb`（新版存過仍是這個名字，所以重放到一半就存檔也不會丟掉後面的）；兩處都沒有副本、也沒有紀錄、日誌裡有舊項目的第一次啟動也用這個名字。新版做出的副本（例如「重新開始」之後）名字是隨機的，一律不收。舊版打開一份副本時會重放它 `journalSeq` 之後的每一筆，存好就把日誌清到 `journalSeq`；在兩處之間換過的瀏覽器，可能把一份的修改重放到另一份、又在那上面改了才被關掉，所以編號說不出一筆是哪一份的。規則因此是：比一份副本 `journalSeq` 大的每一筆，都可能是那一份的，打開它時就重放（和舊版一樣；不留到之後，因為打開後就會寫上新的修改，舊的晚放會蓋掉新的）；不大於的不重放，也不算沒套用。一筆要等另一處也有了（存檔超過它）、或確定沒有副本、或這個瀏覽器根本沒有那一處，才從日誌清掉；同一份再開不會再放一次，因為它的 `journalSeq` 已經超過。還沒存過的這種空副本只在另一處沒有這種副本、或看不到時收下全部。下面說的「一份副本」都指會收舊日誌的那種。啟動時告訴頁面兩個數字，面板與提示說出來：另一份還沒拿到的筆數（`forOtherCopy`，打開它時會套用），以及另一處看不到、編號又接不上這一份時套用在這裡、但可能是另一處的筆數（`unsureOfCopy`）。
- 頁面清自己的本機副本時（`deletePageDatabases`）跳過 `onden-browser-` 開頭的資料庫；那些只有 worker 會清。

還沒做：**把 IndexedDB 的副本搬到 OPFS**。需要的是：在同一次開啟裡把映像與紀錄寫進 OPFS（`writeImage`）、檔案逐一複製到 OPFS 的媒體目錄、讀回比對成功、才把紀錄改成 `opfs`，之後才可以刪 IndexedDB 的副本與檔案；副本名字不變，所以日誌不用動；任何一步被殺，紀錄仍指向 IndexedDB。另外要決定舊版 App（回滾）怎麼拒絕已經搬走的 IndexedDB（沿用墓碑）。

測試：`browserNotesHome.test.ts`，真瀏覽器的 `e2e/browser-app/storeStays.mjs`（用 Chromium 關掉 OPFS、壓配額、在第一次存檔前各時間點殺頁面；`--old-dir` 指向舊版建置時另外驗舊資料升級）。

## 5. 預先遷移好的快照：首次開啟不跑遷移

`prepareSnapshot.ts` 在建置時用 Node 跑完全部遷移與 better-auth 的表、建立本機帳號、關掉需要網路的模組，輸出 `snapshot.bin`（內容是 gzip tar，約 5.5 MiB；檔名不用 `.gz`，因為 Android 殼的打包器會把 `.gz` 資產解壓並拿掉副檔名，worker 取回後自己標上 gzip 型別，建置最後由 `scripts/browserNoGzFetch.mjs` 檢查）。傾印前先 `awaitAllDispatchers()`（設定過程排入的提交後工作要進快照），結束走 `pool.end()`（先排空再結束；`makeOldCopy.ts` 同）。
首次開啟時 worker 從它還原，**不跑 150 支遷移**（實驗量到記憶體建庫＋遷移約 3.6–4.0 秒）。之後的新版若多了遷移，worker 仍內嵌了遷移 SQL，開機時先在記憶體裡對已存的副本補跑，成功並存好新副本才取代舊的；失敗、或副本比程式新，都不動舊副本（§12.1）。

首次開啟（`e2e/browser-app/measure.mjs`：本機 Chromium headless、無 HTTP 快取、靜態檔不經壓縮傳輸，重複兩次的結果相差 < 5%）：

| 項目 | 首次開啟（用打包好的快照） | 第二次開啟（讀 OPFS 副本） |
| --- | ---: | ---: |
| worker 準備好（載入 wasm、還原資料庫、本機登入、放範例筆記或讀副本、第一次存檔） | 約 **2.0 秒** | 約 1.2–1.4 秒 |
| 第一則筆記出現在畫面上（含頁面 JS 載入、`AppRoot` 啟動、第一次同步） | 約 **4.0 秒** | 約 3.2 秒 |
| 下載（gzip，127 個檔） | 14.4 MiB | 8.9 MiB（其中快照 5.4 MiB 不再下載，其餘在真實瀏覽器會來自 HTTP 快取） |

對照：沒有快照時，實驗（browser-trial §3.2）量到「記憶體建庫＋套 150 支遷移」就要 3.6–4.0 秒，worker 到可回應約 4.0–4.5 秒；
這一批沒有另外量「不用快照」的版本（沒有保留那條路徑），所以這個對照是實驗當時的數字，環境類似（同類雲端容器的 Chromium），不是同一次量測。
數字來自雲端容器的 headless Chromium，**不是手機**；Tab S9／iPhone 的實測仍待做（browser-trial §3.4 的清單）。

## 6. 上傳檔案與圖片：第 2、3 批關閉，第 4 批打開（見 §14）

第 2 批的結論是「關閉」：圖片是用 `<img src="/api/media/…">` 讀的（瀏覽器自己發的請求，fetch 橋看不到）、後端縮圖用 `sharp`（瀏覽器沒有）、檔案要與副本和備份一起設計。
當時 `POST/PUT/PATCH/DELETE /api/media` 在 worker 入口回 501 `browser_app_unavailable`。第 4 批把三件事都補上（Service Worker 只轉 `GET /api/media/*`、檔案放 OPFS／IndexedDB、縮圖改用瀏覽器的 canvas），
入口那條規則已移除；做法、取捨與每個「如果是試用版」的分岔見 §14。

## 7. 各模組在試用版的狀態

| 模組／功能 | 狀態 | 怎麼做的 |
| --- | --- | --- |
| 筆記、標籤、連結、搜尋（可攜搜尋）、歷史與復原、垃圾桶 | **可用** | 同一套後端；搜尋見可攜後端 §4 |
| 任務、日記、複習、白板、簡報、關係圖、收件匣、匯入器 | **可用** | 同一套後端 |
| 稍後閱讀 | 可存網址；**抓網頁標題不可用** | `/api/bookmark` 回 `browser_app_unavailable`（瀏覽器不能跨網域讀別人的頁面） |
| 技能（skills，AI 用）、外部行事曆（external_calendars） | **預設關閉** | 快照裡 `modules_off = [skills, external_calendars]`；後端自己的閘門回 `module_not_imported`（`moduleOffNoTrace`：關著不留痕跡）。擁有者仍可在設定打開，但它們需要網路，會失敗；外部行事曆的抓取迴圈在試用版不啟動 |
| 發布網站 | **沒有**（2026-12-11 起） | 前端以 `hostCan("publishing")`（`lib/hostCapabilities.ts`）在本機版（試用版與 §21 的裝置頁都是）一律關掉：不管工作區的模組清單怎麼寫，畫面、指令、設定與模組庫都不出現（`modules/index.ts` 的 `unavailableHere`）。理由：沒有伺服器替讀者提供網頁。後端打包的替身見下一列 |
| AI（`ai` 模組）、RSS、語意搜尋 | **預設關閉**（需擁有者一次同意的 `confirmOnce` 模組，試用版從不問） | 新工作區本來就關著（遷移 159：只有已用 AI 的工作區才開）；發布另需 `pagefind`／`simple-git`／`@octokit`，打包時換成「被用到才說沒有」的替身；AI 與 MCP 的路由由 AI 模組自己的閘門擋（409 `module_not_imported`）；API 金鑰的 AES 加密（`createCipheriv`）不提供 |
| 推播提醒 | **沒有** | `/api/push` 回 `browser_app_unavailable`；提醒迴圈沒有啟動 |
| 上傳檔案、圖片、音檔、PDF | **可用**（第 4 批） | 貼上、拖放、「上傳檔案」、手機拍照／選圖、白板上的圖；存在瀏覽器的檔案空間（§14） |
| 匯出 | **可用** | 下載完整備份（`/api/backup/full.zip`）、單篇匯出；zip 由後端同一份 `services/zip.ts`（fflate）在 worker 裡做，與伺服器是同一份程式 |
| 還原備份 | **可用**（第 3 批；設定 › 資料與備份） | 後端原本的上傳→預覽→套用流程，上傳暫存換成記憶體檔案系統（§12.3）。含圖片或檔案的備份**一併還原檔案**（第 4 批；第 3 批時會被拒絕） |
| 多人、邀請、帳號設定 | **沒有意義**（一個人） | 登出被擋下；沒有登入畫面 |
| 即時共編（[實驗，預設關閉](realtime-collab.md)） | **只有加入伺服器的那台**，用伺服器的房間 | 瀏覽器版不主持房間；加入伺服器而且伺服器開著時，worker 在佇列外轉送（`browser/peerNode.ts`、`modules/collab/hubForward.ts`，[§8.1](realtime-collab.md)）；試用版 `/api/collab` 回 404、bootstrap 不帶 `features.realtime_collab`，`localTrial` 也沒有 `liveEditing` |

## 8. 建置與大小

```bash
npm run build:browser        # 根目錄；產出 packages/frontend/dist-browser（純靜態，任何靜態主機都能放，相對路徑，子路徑也行）
npm run build:browser -- --tag=<版本標籤> --report-url=<回報位址>   # 兩個參數都可省略（§12.6）；另會寫 build.json（§12.5）
```

- 三步：Node 上先套遷移並輸出 `snapshot.bin`（`prepareSnapshot.ts`）→ esbuild 把 `worker.ts` 打包成 `worker.js`（`node:*` 換成 `browser-shims/`）→ vite 用 `vite.browser.config.ts` 建頁面，再把 PGlite 的 wasm／資料／擴充複製進去。
- **正式版不受影響**：頁面是獨立的 vite 設定與 `browser.html`，不經 Astro，也不進 `packages/frontend/scripts/check-boot-bundle.mjs`；正式版沒有任何新的 import（`browserApp/` 只被 `browser.html` 用，守門 `browserApp.guard.test.ts` 釘住）。`npm run build` 照舊通過。
- 唯一碰到共用程式的地方：`localDbWorker.ts` 找 `sql.js` 的路徑與 `lib/pdf/pdfjs.ts` 找 PDF worker 的位址（瀏覽器版都放在頁面旁邊、可以放在子資料夾；正式版不變）、`db.ts`／`dbPglite.ts`／`backgroundJobs.ts`／`config.ts` 各一個注入點（`useDatabaseSnapshot`、`useJobRunner`、`setEnvironment`）。

首次開啟要下載的東西（gzip，靜態主機的壓縮傳輸；`measure.mjs` 實測請求 127 個檔）：

| 檔案 | gzip |
| --- | ---: |
| `snapshot.bin`（預先遷移好的資料庫） | 5.4 MiB |
| `pglite.wasm`（Postgres） | 3.1 MiB |
| `pglite.data`（Postgres 的檔案系統映像） | 2.0 MiB |
| `pgcrypto.bin` | 1.1 MiB |
| `worker.js`（後端＋150 支遷移 SQL） | 1.1 MiB |
| 頁面 JS／CSS／字型（開機會用到的） | 約 1.2 MiB |
| `media-sw.js`（Service Worker，第 4 批） | 1.4 KiB |
| sql.js（頁面的離線鏡像，兩個 wasm 檔共約 0.6 MiB，實際只下載一個） 與其他小檔 | 約 0.6 MiB |
| **首次開啟合計**（127 個檔） | **14.4 MiB**（第 3 批後 `worker.js` 多約 5 KiB gzip：日誌、升級檢查、記憶體檔案系統與 zip 讀取；其餘沒變） |
| 整個資料夾（第 4 批後、已合併當時的 `origin/main`：493 個檔，gzip 合計 19,057,031 B ＝ 18,610 KiB，比第 3 批多 9 KiB，其中新增一個檔案 `media-sw.js` 1.4 KiB；`worker.js` gzip 1,248,051 B） | 18.17 MiB |
| 整個資料夾（含按需才載入的圖表、PDF、簡報等） | 18.16 MiB（第 3 批後 493 個檔，gzip 合計 18,601 KiB，比第 2 批的 18,594 KiB 多約 7 KiB；未壓縮約 38.7 MiB） |

`pgcrypto` 只有 3 支遷移的 trigger 用到 `digest()`，Postgres 內建 `sha256()` 可取代，能省 1.1 MiB；那要改遷移，需另外設計，這批沒做。

## 9. 驗證

### 第 4 批（2026-11-01，雲端容器，圖片與檔案）

測試一律用瀏覽器版的資料庫（`ONDEN_DB_DRIVER=pglite`）跑。

| 項目 | 結果 |
| --- | --- |
| `backend`、`frontend`：`tsc --noEmit`、`lint` | 通過 |
| `backend` 整套：`ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test npx vitest run --maxWorkers=3` | **562 個檔通過、7 個檔整檔跳過（資料庫以外的條件）；5221 個測試通過、0 失敗、88 個跳過、7 個預期失敗**（全在 PGlite 上跑，約 30 分鐘） |
| `frontend` 整套 `npx vitest run --maxWorkers=2` | **799 個檔、7584 個測試通過**、0 失敗（2 個預期失敗、4 個跳過） |
| `markdown` 整套 | **95 個檔通過；1309 個測試通過**、1 個預期失敗 |
| `npm run build`（正式版；`check-app-css`、`check-worker-bundle`、開機預算） | 通過；開機 JS **持平**（合併當時的 `origin/main` 之後整體是 432.5 KiB gzip／預算 432.6 KiB，增加的部分來自 main）：與 PR 合併 main 之前的基底（第 3 批分支）逐 chunk 比較（建置輸出的精度是 0.1 KiB），只有 `BuilderWorkspace` 這一個 chunk 的數字不同（原始 +242 B，`gzip -9` **−16 B**；原始增加的是「這次更新」那一則說明與句子改短之差）；預算 432.6 KiB（443,000 B）不動 |
| 根目錄：`dup:check`、`dup:names`、`dup:near:check`、`ratchet:check`、`changes:check`、`check-md-links` | 通過 |
| 新的單元測試 | `mediaFiles.test.ts`（儲存接口的約定，同一組測試跑「磁碟」與「IndexedDB」兩個實作：寫入全有或全無、串流來源中途失敗不留檔、位元組範圍、列表／用量／清除）、`browserMediaStorage.test.ts`（OPFS 的配額錯誤→`MediaStorageFull`且不留半個檔、估計剩餘空間不足就先拒絕、沒有儲存空間）、`browserImageCodec.test.ts`（檔頭判斷格式、要求解碼器套用 EXIF 旋轉、縮小不放大、不能寫 WebP 時改 JPEG／PNG 且副檔名跟著）、`mediaStorageFull.integration.test.ts`（空間不夠→507、沒有檔案、沒有上傳者紀錄）、`browserAppMedia.test.ts`（前端：子路徑位址還原、Range 轉發、304／HEAD 無 body、worker 失敗→502、只回應自己的訊息）、`browserSaveLoop`（`stop()`）、`browserJournal`／`browserUnavailable`（上傳不進日誌、不再被擋） |
| **冒煙 e2e**（`smoke.mjs`）Chromium 桌機（OPFS） | **62/62** |
| 冒煙：Chromium 手機視窗（Pixel 5 模擬） | **63/63** |
| 冒煙：Chromium 強制 IndexedDB（`--store indexeddb`） | **62/62** |
| 冒煙：WebKit（Desktop Safari）、mobile-safari | **沒有跑**：SKIPPED，瀏覽器下載不了（§15） |
| 圖片項目（每個引擎都跑） | 全新設定檔的**第一次開啟**，Service Worker 已接管；貼圖（桌機）或上傳（手機）→ 筆記裡的 `<img>` 真的載入（`naturalWidth > 0`）→ 筆記與圖片都已存檔 → 重新整理後圖片仍載入 → 相機旋轉的 JPEG 存成轉正的 200×300 WebP → 不認識的副檔名被拒絕 → Range 請求回 206 → 不存在的檔案 404 → 瀏覽器自己的 `Image` 請求經 Service Worker 載入 → 其他請求（`favicon.svg`）不受影響 → 備份的 zip 有 `attachments/` → 重新開始後檔案數是 0 → 還原後檔案回到儲存空間、筆記裡的圖片載入 → 子路徑（`/onden-trial/`）下上傳並載入圖片 |
| 同時發現並修好的 | (1) 重新開始與存檔搶時間：重新開始時若剛好有一份副本在寫，寫完的指標會指向已被刪掉的檔案，下次開不起來（「試用版打不開」）。現在重新開始先 `saveLoop.stop()`（等進行中的寫入完成、不再存）再清除。(2) 第 3 批的冒煙在手機視窗找不到帳號選單、且「資料只存在這個瀏覽器」那一行已改位置（8eda1258），測試已跟著改。(3) 「這次更新」小卡片會蓋住對話框，測試會先關掉它。 |

### 第 3 批（2026-11-01，雲端容器，已合併 `origin/main`、`npm ci` 之後）

| 項目 | 結果 |
| --- | --- |
| `backend`：`tsc`、`lint` | 通過 |
| `backend`：新測試 `browserJournal`（日誌、`judgeSchema`、哪些請求進日誌）、`browserRestoreGate`、更新後的 `browserSaveLoop`／`browserUnavailable`；守門 `dup-b2-responses`（R10：開機失敗不用新的 `extends Error`）、`importCycles`（只有 `app`、`server`、worker 與快照工具能 import `modules/`） | 通過 |
| `backend` 整套，`ONDEN_DB_DRIVER=pglite` 且**未**設 `DATABASE_URL`（有 DB 的測試檔因此自行跳過）：5290 個測試 | 2539 通過、0 失敗、2750 跳過（343 個檔整檔跳過） |
| `backend` 整套，`ONDEN_DB_DRIVER=pglite DATABASE_URL=…`（第 1 批的方式，需約 50 分鐘） | （寫文件時還在跑，結果見 PR 說明） |
| `frontend`：`tsc`（只剩 `origin/main` 本來就有的 `backupFile.ts` 的 `yauzl` 型別錯誤）、`lint`（`--max-warnings 0`）、完整 vitest（795 個檔）、`npm run build`（`check-app-css`、`check-worker-bundle`、開機預算 **430.4 KiB gzip／預算 432.6 KiB**） | 7532 通過、0 失敗；lint、build 通過 |
| `frontend` 新測試：`browserAppBackup`（提醒條件、診斷文字不含 id／網址、最近問題）、守門 `browserRelease.guard`（掃描與發布腳本，10 個）、`entrypointsCatalog`、`wording`（「保存」改「儲存」）、`allowlist`（`<a>` 改 `Link`）、`browserApp`（環境變數名稱不與正式版的旗標混）、`tasks-time`（不手算天數） | 通過 |
| `markdown`：完整 vitest | 1309 通過、1 預期失敗 |
| 根目錄：`dup:check`、`dup:names`、`dup:near:check`、`ratchet:check`、`changes:check`、`check-md-links` | 通過 |
| 發布前掃描（`npm run scan:browser`）對真實的建置結果 | 416 個文字檔，沒有發現私密（排除項與理由見 §13） |
| `deploy:browser --dry-run` 與實際複製到 `/tmp` 的資料夾 | 493 個檔案、`.nojekyll` 寫在根目錄；沒有 push |
| **冒煙 e2e 42 項**（`smoke.mjs`）：Chromium 桌機（OPFS） | 42/42 |
| 冒煙：Chromium 手機視窗（Pixel 5 模擬） | 42/42 |
| 冒煙：Chromium 強制 IndexedDB（`--store indexeddb`，Safari 沒有可用 OPFS 時走的路） | 42/42（第一次跑有 1 項失敗，原因是測試腳本：應用程式自己的重新載入會把測試旗標從網址拿掉，使「重新開始」之後走了預設的 OPFS；已改成重新帶旗標開啟，不是產品問題） |
| 冒煙：WebKit（Desktop Safari）、mobile-safari | **沒有跑**：SKIPPED，瀏覽器下載不了（§14） |
| 冒煙另外列出、**沒有涵蓋**的 | 貼圖後重新整理圖還在（沒有做圖片，§14）；日誌在 Safari 上的落盤（要實機，iOS 清單） |

冒煙 42 項涵蓋：開啟、寫筆記、重新整理後還在、**丟掉頁面的存檔訊息後立即重新整理仍在（必過）**、連續兩次寫入不重複、2 秒後重新整理、說明頁與診斷資訊不含筆記內容、清範例、匯出、**備份→重新開始→還原→筆記回來並已儲存**、**舊 schema 副本升級（筆記都在、新副本取代舊的、再開不再升級）**、**比程式新的副本被拒絕且不動**、**升級失敗時保留舊副本並可下載**、**子路徑**、**新建置的重新載入提示（與同版不提示）**、無腳本錯誤。

### 第 2 批（留作對照）

| 項目 | 結果（2026-11-01，雲端容器） |
| --- | --- |
| `backend`：`tsc`、`lint`；新單元測試 `browserQueue`、`browserSaveLoop`、`browserUnavailable`、守門 `portableBackend`（含「不把模組自己的 `../index.js` 當成舊 `index.ts`」的修正）、`importCycles` | 通過 |
| `backend` 整套（`ONDEN_DB_DRIVER=pglite`，第 1 批的方式）：5278 個測試 | 5159 通過、88 跳過（第 1 批的 `needs*` 標記）、24 失敗：全在 AI／MCP 相關的 8 個檔與上面兩個守門——原因是 PGlite 測試範本沒有像共用 Postgres 那樣讓預設工作區同意 `ai` 模組（main 新增的模組，已在 `globalSetup.ts` 補上），以及 main 新增的 `ai.test.ts` 讓舊守門誤判；修正後這 10 個檔重跑全過（沒有整套重跑第二次） |
| `frontend`：`tsc`、`lint`、完整 vitest、`npm run build`（含 `check-app-css`、`check-worker-bundle`、開機預算：429.8 KiB gzip／預算 432.6 KiB） | lint、vitest、build 通過；`tsc` 在 `origin/main` 本身就有 `backend/src/services/backupFile.ts` 的 `yauzl` 型別錯誤（前端的 `moduleDefinitionsAlign.test.ts` 把後端模組帶進型別檢查），這批沒有新增；其餘無錯 |
| `markdown`：完整 vitest | 1309 通過 |
| 根目錄：`dup:check`、`dup:names`、`dup:near:check`、`ratchet:check`、`changes:check`、`check-md-links` | 全部通過 |
| Chromium 冒煙（`smoke.mjs chromium`）：開啟→建立筆記→（等存檔）重新整理後還在→2 秒後重新整理還在→清範例（筆記永久刪除、標籤進垃圾桶，自己的筆記不動）→匯出 zip→無腳本錯誤 | 12/12；「修改後立即重新整理」只回報、不要求（§4）。強制 IndexedDB（`--store indexeddb`）通過 5 次、間歇失敗 2 次（失敗的是「新筆記進資料庫」，同一支腳本再跑即過；原因沒查明，疑似負載高時的時序） |
| Chromium 手機視窗（`smoke.mjs mobile-chrome`，Pixel 5 模擬） | 12/12（手機走底部「捕捉」建立筆記） |
| WebKit／mobile-safari | **沒有跑**（§10） |

## 10. 第 2 批時沒做到、沒跑的（第 3 批的狀況見 §15）

- **WebKit／mobile-safari 沒有跑**：這個雲端環境的網路規則擋住 Playwright 的下載主機（`cdn.playwright.dev`、`playwright.download.prss.microsoft.com` 都回 403 `request blocked`），`npx playwright install webkit` 失敗，所以沒有 WebKit 瀏覽器可用。冒煙腳本已支援（`node e2e/browser-app/smoke.mjs webkit`、`mobile-safari`；瀏覽器啟不起來時回報 SKIP，不假裝通過），第 3 批在可下載的環境（或 CI）跑。**所有 iOS 相關結論（IndexedDB 退路、`createSyncAccessHandle` 在 Safari、7 天 ITP、背景被殺）都是設計推論，沒有實測。**
- 手機實機（Tab S9、iPhone）沒測；手機畫面只用 Chromium 的 Pixel 5 模擬檢查過版面。
- 修改後立刻關頁／重新整理可能丟那次修改（§4）；沒有寫入日誌。
- 附件、圖片上傳（§6）、還原備份、外部行事曆、AI、推播、發布網站。
- 多分頁同時使用（只允許一個；離線佇列的 `navigator.locks` 與這把鎖互不相干）。
- PGlite `opfs-ahp://` 持久化、SharedWorker、`pgcrypto` 瘦身。
- 模組庫介面仍列出被關掉的模組（可在設定打開）；沒有為試用版另做「隱藏」旗標。

## 11. 第 3 批用到的接口（已用上）

- **PR 預覽網址**：`npm run build:browser` 的輸出是相對路徑的純靜態資料夾，可直接放在 `/<pr>/`；`worker.js` 與 PGlite 資產以 `document.baseURI` 為準，`sql.js` 以頁面資產為準。尚未驗證的是「子路徑下的所有 `/api/` 以外的絕對路徑」（字型已確認是相對路徑；其他 `public/` 檔案沒有帶進來）。
- **WebKit e2e**：`e2e/browser-app/smoke.mjs <engine>`，退出碼 0＝通過、1＝失敗、2＝瀏覽器啟不起來；`--dir` 可指向別處的建置。`serve.mjs` 是最小靜態伺服器（`.wasm` 要 `application/wasm`）。
- **畫面錯誤印全文**：頁面丟出的錯誤（pageerror）與 console 錯誤一發生就整段（訊息加堆疊）印成 `ERROR` 開頭的幾行，不截短；pageerror 仍讓「no script errors」失敗，console 錯誤只印不判敗。正式版的 React 錯誤是縮短代碼（例如 #185），看不出哪個元件：要名稱就 `npm run build:browser -- --react-dev`（輸出到 `dist-browser-react-dev/`，React 開發版、不壓縮，約多 12 MB、建置時間差不多，不會被發布），再 `smoke.mjs chromium --dir dist-browser-react-dev`。
- **iOS 檢查清單**（要在真機或 WebKit 驗的）：OPFS sync access handle 是否可用（否則走 IndexedDB 並看 6 MiB 的副本寫入時間）、Web Locks、`pagehide`／`visibilitychange` 時的存檔能否完成、背景 5 分鐘再回來資料還在、7 天沒互動後資料還在、加到主畫面後的儲存配額、下載備份在 iOS 的檔案流程、Worker 內 `fetch` 載入 wasm 的 MIME。
- **狀態查詢**：`GET /api/browser-app/state`（worker 自己回答）給 e2e 判斷「已保存」：`{ store, lastSavedAt, lastCopyMs, lastCopyBytes, unsaved, failed, sampleNotes }`。

## 12. 第 3 批：可以給朋友用

業主要把試用版給朋友實際使用（不是正式公開，但那是別人真的會寫進去的筆記）。這一批只處理「資料不能壞、不能無聲地丟」，與「朋友遇到問題能回報」。
每項都是試用版殼或 worker 內的小模組，正式伺服器與正式版開機 JS 預算不受影響（`npm run build` 的開機預算照舊通過）。

### 12.1 更新不弄壞資料（`schemaCheck.ts`、`worker.ts` 的 `boot()`）

- 每份映像與每筆變更紀錄都記 `meta`：`journalSeq`（它已包含到日誌第幾筆）與 `schema`（做這份時最新的遷移名）；讀回來時用最後一筆完整紀錄的（沒有紀錄就用映像的）。OPFS 的映像記在指標檔，IndexedDB 與映像同一筆資料，紀錄記在紀錄自己裡（`snapshotStore.ts` 的 `CopyMeta`）。沒有 meta 的第 2 批副本視為 `journalSeq: 0`。
- 開機時**先看副本裡實際套用了哪些遷移**（`schema_migrations`），再與這個建置內嵌的遷移比（`judgeSchema`，純函式、有單元測試）：
  - 相同：照常開。
  - 副本缺遷移（舊副本）：在**記憶體裡**補跑（遷移 SQL 隨 worker 打包；沿用第 1 批的 `useMigrationSource`／`portableMigrationSql`）。成功後立刻存一份新映像，頁面並顯示「你的筆記已經升級…」；舊副本在新映像寫完、指標更新之前一直是目前的那一份（OPFS 兩個槽位輪流、指標最後才改；IndexedDB 映像與清掉紀錄同一個交易）。
  - 補跑失敗：丟出 `upgrade-failed`，**不存任何東西**；頁面顯示「資料升級沒有成功，舊資料原封不動」，按鈕有「下載舊資料」（資料庫映像，有變更紀錄時先在記憶體套好再做成一個 tar，給開發者復原，不是筆記檔；要能直接讀的備份只能用舊版開啟後下載）與「重新整理」。
  - 副本比程式新（有這個建置不認得的遷移，例如開到舊的快取版本）：丟出 `newer-copy`，**拒絕開啟**，說明「這份資料比這個版本新」，同樣可「下載舊資料」。不降版、不蓋掉。
  - 存的資料讀不出來或套不上：丟出 `damaged-copy`，畫面「存的資料讀不出來」，有「下載舊資料」與「重新開始」（§4）。
- 「下載舊資料」與「重新開始」在開機失敗後仍可用（worker 把儲存空間的開啟與開機分開）。
- 測試：`browserJournal.test.ts`（`judgeSchema` 的四種情況）；冒煙 e2e（6～8 段；8b 段是「存的資料讀不出來」）用 `makeOldCopy.ts` 做出三種副本——只套到第 158 支遷移並含兩則筆記（升級後筆記都在、`schema` 變成最新、第二次開啟不再升級）、含不認得的遷移（被拒絕且儲存的副本位元組不變）、讓第 160 支遷移失敗（顯示說明、「下載舊資料」的位元組與原副本完全相同、儲存的副本不變）。`makeOldCopy.ts` 在套滿所有遷移的資料庫上用現行程式寫筆記，再依 catalog 把 schema 退回「只剩保留的遷移（第 192 支以前）所留下的樣子」（`schemaCatalog.ts`，不寫死任何遷移編號；表、欄位與序列都比對，被之後的遷移刪掉的序列先建回、再建用到它的表，最後設回擁有者；退不回去就報錯並指出差異），所以之後新增、請求路徑會讀的遷移不會弄壞它；`src/test/makeOldCopy.test.ts` 在後端套件跑三種模式並比對 catalog 與升級結果。已知限制（業主 2026-11-17 接受）：保留的遷移種下的列（預設空間、個人空間、內建標籤）會先經過被留下的遷移的資料步驟一次，不完全是舊版留下的樣子；稍後讀、複習、收件匣那幾筆是退回之後才寫入的，仍是舊版的樣子。

### 12.2 不丟最後一次修改：寫入日誌（`journal.ts`）

- 每個會改資料的請求（非 GET／HEAD，排除 worker 自己的端點、登入、還原備份的各步驟）在佇列裡、**後端執行之前**先寫進 IndexedDB `onden-browser-journal`（`durability: "strict"`），寫好才執行、才回答頁面。內容超過 16 MiB 的不記（記次數，§4 的表）。
- 每份副本在**與製作副本同一個佇列工作內**記下「已執行完的最後一筆日誌編號」；副本寫入成功後才把日誌裁到那個編號。所以日誌裡「副本之後」的紀錄界線是精確的，重放不會把已在副本裡的修改再做一次。
- 開機時（副本載入、遷移之後）依序重放編號大於副本 `journalSeq` 的紀錄；重放的請求帶著原本的標頭（包含既有的冪等鍵），所以即使界線有誤，後端自己的冪等機制也是第二道保護。重放用的是目前的狀態再跑一遍：伺服器 4xx 視為原本就被拒絕，只有 5xx／例外算「無法套用」並回報。編號在副本的 `journalSeq` 之上繼續累加（日誌被裁空後也不會與舊編號衝突）。
- 重放完（或升級完）立刻存一份副本，再讓頁面開始；頁面顯示「找回了頁面關閉前最後的 N 項修改」。
- **重放用同一個 ID**：重放是把請求再跑一次，後端當場產生的東西（新列的 ID）也會再產生一次，但頁面已經拿到第一次回答的 ID 在用（打開 `?node=<id>`、接著存檔）。所以「呼叫者可以指定新列 ID、不指定就亂數產生」的建立請求（`POST /api/nodes`、`/api/nodes/:id/duplicate`、`/api/edges`、`/api/canvases`、`/api/tasks`、`/api/nodes/:id/tasks`、`/api/tasks/focus`、`/api/nodes/:id/views`、`/api/tags/:tagId/views`、`/api/spaces`、`/api/nodes/:id/block-to-child`〔子筆記的 `child_id`〕），沒帶 `id` 時 worker 在記進日誌、執行**之前**先補一個（`journal.ts` 的 `withCallerId`），第一次執行與重放做出同一列。App 建筆記、任務這幾種時本來就帶 ID；檢視、空間、段落獨立成子筆記這三種 App 不帶，靠 worker 補。直接呼叫 API 的也可能缺（2026-12-13 手機節點的端對端測試這樣建筆記、馬上重新載入，打開原本的 ID 是 404，`browserJournalReplayIds.integration.test.ts`）。標籤不補：沒帶 ID 時每次都得到同一個 ID（`tagWrites.ts`），補亂數反而會變。
- **請求指定不了的 ID 由日誌帶的種子推出**（`services/madeIds.ts`）：段落錨點與 `{task}` 行做出的任務（一次存檔可能做很多個），以及拆分筆記做出的子筆記。worker 給每筆紀錄一個隨機 `seed`，第一次執行與重放都在 `withIdSeed(seed, …)` 裡跑，做出同一批 ID；一次只跑一個請求（`browser/queue.ts`）所以一個模組變數就夠。請求之後才跑的背景工作不在裡面。
- **限制**：重放不保證每一項都能套用（§4 的表）。隨著別的建立一起做出來的列沒有客戶端指定的 ID，重放時是新的：建筆記時一起帶的分頁（`POST /api/nodes` 的 `views`）與複製筆記時抄過去的分頁。在「已回答、還沒存成副本」的那一段重新載入，頁面手上若還留著那些分頁 ID 會找不到。
- 冒煙必過項（`smoke.mjs` §2）：頁面的「立刻存檔」訊息被丟掉（模擬行程被殺前沒機會存檔）、寫入收到回覆後**立刻**重新整理，筆記仍在；連續兩次寫入也都各剩一則（不重複）。

### 12.3 持久儲存、備份與還原

- **持久儲存**：開機呼叫 `navigator.storage.persist()`（`lib/storagePersist.ts`，現在回傳結果），試用版提示裡顯示結果（已答應／還沒答應／這個瀏覽器沒有說明），沒答應時有「請瀏覽器長期保留我的筆記」按鈕可再問一次（Safari 與 Chromium 常不會答應；主畫面 App 較可能）。診斷資訊也列出用量與上限。
- **誰能被請求保留**（2026-12-01）：同一份頁面也是 Android 本機版 App。由 `localPlatform()` 讀取殼在載入網頁前注入的 Capacitor 平台（`lib/storagePersist.ts` 的 `StorageKeeper`）：網頁是 `"browser"`，照上一條問；App 是 `"android-webview"`——系統 WebView 沒有實作這個請求（一律拒絕），空間不夠時它的配額管理仍可能清掉筆記，所以不去問、不顯示「請瀏覽器長期保留」按鈕，試用版說明與帶入筆記的畫面改說「這台裝置空間不夠時，系統可能清掉這個 App 裡的筆記」，診斷資訊同義。原始碼出處與把筆記搬到 App 自己檔案的計畫：[本機版 App 的筆記改存到不會被清掉的地方](proposals/local-app-durable-storage-2026-12-02.md)。
- **備份提醒**（`lib/browserAppBackup.ts`，純函式 `backupDue` 有單元測試）：距離上次備份（沒備份過則從第一次開啟起算）滿 **3 天**且之後存過檔，或之後存了 50 次檔，就在試用版按鈕上換成注意色、並在這次開啟時彈出一則提示。（原本是 7 天；2026-11-16 改短：Safari 的清除發生在「七天沒打開」之後，而提醒只在打開時出現，七天的提醒會剛好出現在資料可能已經不在的那一次。）次數與時間記在這個瀏覽器的裝置偏好（localStorage；清掉網站資料時一起消失，沒有影響，因為那時筆記也消失了）。
- **加到主畫面的提醒**（`lib/browserAppInstall.ts`，純函式 `shouldUrgeHomeScreen` 有單元測試）：在 iPad 或 iPhone 上、而且不是從主畫面開啟時，每次開啟提示一次「七天沒打開，Safari 可能清掉這些筆記；加到主畫面可以保住」，試用版按鈕維持注意色，對話框裡寫出步驟（分享 → 加入主畫面 → 從主畫面打開）。從主畫面開啟後不再提示。沒有在實機上驗過 Safari 何時真的清除；規則只依裝置與開啟方式判斷。
- **自動備份到資料夾**：有 File System Access（Chromium 桌機與 Android）時，「備份到資料夾…」讓使用者選一次資料夾（把資料夾控制代碼存在 IndexedDB，與離線副本的資料夾分開存），之後「立刻備份到「資料夾名」」會寫入 `onden-backup-日期時間.zip`，只留最近 5 份（只刪自己命名規則的檔）。瀏覽器重開後需要使用者再按一次授權，所以不假裝是背景自動執行：按鈕改成「允許並備份到…」。沒有這個 API 的瀏覽器（Safari）不顯示這個按鈕。
- **備份**沿用既有的完整匯出 `GET /api/backup/full.zip`，不另做格式。
- **從備份還原**（第 2 批時不可用，現在打開）：設定 › 資料與備份的原有流程（上傳 → 預覽 → 套用）完全沿用後端路由與服務，**後端服務碼沒有改**。瀏覽器版只替換底層：`browser-shims/vfs.mjs`（記憶體檔案系統，`node:fs`／`fs/promises` 的替身，上傳的 zip 暫存在這裡，`open()` 只供讀），再補上 `stream` 替身需要的 `Readable.fromWeb`、`Transform`、`pipeline`。讀 zip 的是後端同一份 `services/zip.ts`（fflate），拒絕規則只有一份。
  - 套用是背景工作，後端自己在請求之外繼續跑；瀏覽器版是單一佇列＋單一共用 context，所以 worker 在套用後**持有佇列直到工作結束**（直接讀 `backup_restore_jobs` 那一列，不經 app，以免在交易中途疊上別的請求 context）。代價：還原進行中，頁面的其他請求（含進度查詢）排在後面，結束後才一起回；朋友規模的備份是數秒。
  - 含圖片或檔案的備份：第 3 批會被拒絕（`restoreGate.ts`）；第 4 批已移除那道關卡，檔案經儲存接口寫回瀏覽器的檔案空間（§14）。
  - 還原的各步驟不進日誌（§4 的表）。
  - 測試：冒煙 e2e「備份 → 重新開始（清空）→ 還原 → 筆記回來、已保存、重新整理後還在」（第 4 批另有含圖片的版本）。**沒有**專門的壓力測試（大備份、數千則筆記）；本機實測只有幾十則筆記。

### 12.4 圖片與檔案：第 3 批沒有做，第 4 批做了

見 §14。

### 12.5 有新版時提示重新載入（`browserApp/watchNewBuild.ts`）

- 建置時每個建置有一個 id（`ONDEN_BUILD_ID`，預設時間戳），頁面內嵌它，同時寫進發布資料夾的 `build.json`。頁面開啟時與之後每 5 分鐘（頁面在前景時）以 `no-store` 取回 `build.json`，與自己的 id 不同就走正式版既有的做法：`noteServerBuild`（`lib/buildVersion.ts` 從原本的 `watchServerBuild` 抽出的同一段）→ 「有新版，重新載入」提示（`components/DeviceNotices`）→ `reloadForNewBuild`，**重新載入前先存好正在編輯的文字**（既有的 `lazyWithReload` 流程）；worker 在頁面離開時也會存副本。
- 取不到 `build.json`（離線、本機建置沒有發布資料夾）：什麼都不說。測試：冒煙 e2e 用 `serve.mjs` 讓 `build.json` 回不同的 id → 出現提示；回相同的 id → 不出現。
- 提示的依據仍是 `build.json`。2026-12-24 起程式整套存在裝置上（§23），提示要等新版**整套下載好**才出現；沒有存好的裝置照舊一發現就提示。GitHub Pages 的靜態檔最多有約 10 分鐘的快取，所以「有新版」可能比發布晚一點出現。

### 12.6 說明頁與診斷資訊（`browserApp/TrialHelp.tsx`、`lib/browserAppDiagnostics.ts`）

- 試用版提示 › 「說明與回報問題」：這是什麼、資料存在哪裡、怎麼備份與還原、試用版沒有的功能、怎麼回報問題。字句走一般的字典（`i18n.zh-TW.late.ts`），畫面沒有 JSON、id、錯誤碼。
- 「複製診斷資訊」：版本（建置日期或發布時的標籤）、瀏覽器與系統（只有名稱與主版本，不是完整的識別字串）、保存方式、是否答應長期保留、用量、日誌是否開啟、上次存檔時間、有沒有未存的修改、上次存檔是否失敗、上次備份時間、回報時間、最近幾個問題（只有「存檔失敗」「備份失敗」這類標籤與時間）。**不含任何筆記內容、標題、標籤、名稱或 id**（冒煙 e2e 檢查複製出來的文字不含筆記文字與 uuid）。
- 回報的位址用建置參數：`npm run build:browser -- --report-url=<網址>`（說明頁才會多一個「回報的地方」連結；預設不顯示）。`--tag=<標籤>` 會成為診斷資訊裡的版本名稱。

## 13. 發布（`scripts/deploy-browser.mjs`、`scripts/browserReleaseScan.mjs`）

預計上線在 GitHub Pages 的子路徑（另一個只放建置結果的公開 repo，**尚未建立**，這一批沒有推到任何地方）。

```bash
npm run build:browser -- --tag=2026-11-01-a --report-url=https://example.invalid/report --start-choice   # 三個參數都可省略（第三個見 §17）
npm run deploy:browser -- --to ../onden-trial --path onden [--tag v3] [--build] [--dry-run]
npm run scan:browser        # 只掃描建置結果，不複製
```

- `deploy:browser` 把建置結果放進 `<--to>/<--path>/<--tag>/`（`--path`、`--tag` 都可省略；有 `--tag` 就是並存的版本資料夾，不覆蓋別的版本），在 `--to` 根目錄寫 `.nojekyll`。**只複製檔案**：沒有 commit、沒有 push、沒有任何遠端；之後怎麼發布由人決定。
- 順序：（`--build` 時先建置）→ **發布前掃描** → 清掉目的地那一層舊的建置 → 複製（略過 `*.meta.json` 這類建置副產品）。掃描有發現就停，一個檔案都不複製；目的地那層若有不是瀏覽器版建置的檔案（沒有 `index.html` 與 `worker.js`），也不動它。`--path`／`--tag` 只准英數字與 `._-`（子路徑可用 `/` 分層），不准 `..`，寫入只會發生在 `--to` 底下。
- **發布前掃描**：文字檔（js、css、html、json、svg、webmanifest、map…）裡找：金鑰樣式（私鑰標頭、`sk-…`、`ghp_…`、`AKIA…`、JWT、Bearer、寫死的 password／secret／token 字串）、內部網址（私人網段、`.internal／.local／.lan／.corp`）、IP 位址、email、機器路徑（`/home/<人>/`、`/Users/…`、`C:\Users\…`、`/root/`）。
  對真實建置的第一次掃描找到的東西，及處理：
  | 發現 | 是什麼 | 處理 |
  | --- | --- | --- |
  | `http://localhost`、`localhost:11434` 等 | 假來源（頁面與 worker 之間，不會有請求送出）、開發預設埠（Ollama） | `localhost`／`127.x` 是「看頁面的人自己的電腦」，不算內部網址 |
  | `me@this-browser.onden` 與其固定密碼 | 試用版唯一的本機帳號，只存在使用者自己的瀏覽器（`localSession.ts` 說明過） | 逐字列為預期內，不放寬樣式 |
  | `/home/runner/…`、`/home/postgres/.pgpass`、`user@example.com`、`10.0.0.0` 等網段表 | 第三方套件自己發布的偵錯字串、示範網域、保留網段表 | 逐項排除（`/home/runner/`、`/home/postgres/`、`@example.com／org／net`、`0.x` 與 `.0` 結尾的網段起點、版本號形狀） |
  | `worker.meta.json` 裡的 `/home/user/Onden/…` | esbuild 的建置副產品，**真的**含這台機器的路徑 | 不發布（`notPublished`）；掃描也不看它 |
  新增的排除要改 `browserReleaseScan.mjs` 並附理由；沒有「全部放行」的開關。守門測試 `browserRelease.guard.test.ts`（10 個）涵蓋掃描與發布腳本的各個拒絕與成功情況。
- **子路徑修正（這一批找到的真問題）**：PGlite 的 contrib 擴充（`pgcrypto`、`pg_trgm`）在打包後的 `worker.js` 裡以 `new URL("../pgcrypto.tar.gz", import.meta.url)` 取檔（2026-11-30 起建置時連檔名一起改成 `pgcrypto.bin`、`pg_trgm.bin`、`vector.bin`，並在建置最後檢查沒有會被 fetch 的 `.gz`：`scripts/browserNoGzFetch.mjs`），`../` 在 `/onden/worker.js` 會跳出子路徑，第 2 批只在根目錄測過所以沒發現。建置時把這三處（`pgcrypto`、`pg_trgm`、`vector`）改成 `./`（`build-browser.mjs`，只准剛好三處，數量變了就讓建置失敗而不是讓頁面壞掉）。冒煙 e2e 現在固定在 `/onden-trial/` 子路徑跑一遍。
- 發布位置要 HTTPS（OPFS、Web Locks 需要安全來源；`localhost` 也算）。從區網位址用 http 開沒有 Web Locks，不打開存的資料，只能「暫時試用」（§3）；那裡的 worker 沒有 `crypto.randomUUID`，所以 worker 的第一個 import（`browser/env.ts`）先裝上 `@onden/markdown` 的 `installUuidPolyfill`，和頁面（`bootApp.ts`）一樣，否則每一筆寫入都會丟錯。純靜態：不需要伺服器程式，只有 `.wasm` 要 `application/wasm`（GitHub Pages 預設就是）。
- 快取規則（2026-12-11）：建置最後寫出 `_headers`（`scripts/browserCacheHeaders.mjs`；Cloudflare Pages 讀它，其他靜態主機忽略）：`assets/` 底下檔名帶內容雜湊的檔案快取一年；頁面、`worker.js`、`snapshot.bin`、wasm 等檔名不變的檔案逐一列出、每次都要問。快取規則逐檔列而不用萬用規則，因為主機會把所有符合的規則合起來。唯一的萬用規則 `/*` 只帶安全標頭（`appCsp.ts` 的 `SECURITY_HEADERS`，沒有別的規則用到這些名稱）。`scripts/deploy-clients.sh` 上傳公開版時用自己寫的 `_headers` 蓋掉這一份（同樣帶安全標頭，沒有快取規則）。守門：`browserCacheHeaders.guard.test.ts`。

## 14. 圖片與檔案（第 4 批）

目標：貼上、拖放、「上傳檔案」、手機拍照／選圖、音檔、PDF 筆記、白板上的圖，在試用版跟正式版一樣能用，重新整理後還在，備份帶得走。
差異只在兩個可換的接口與試用版的殼（下面「如果是試用版」清單列全部）；沒有任何呼叫端問「是不是試用版」。

### 14.1 顯示：Service Worker 只攔 `GET /api/media/<id>`

```
<img src="/api/media/ab…webp">  ──▶ Service Worker（browser-sw/media-sw.js，不存任何東西）
                                      │ clients.get(clientId).postMessage + MessageChannel
                                      ▼
                               頁面（lib/browserAppMedia.ts answerMediaRequests）
                                      │ client.request(…)  與每個 /api 請求同一條路
                                      ▼
                               worker：app.fetch → routes/media.ts → mediaFiles().open(name, range)
```

- **只攔什麼**：方法是 GET／HEAD，且路徑結尾是 `/api/media/<一段>`。其他任何請求，fetch 處理函式不呼叫 `respondWith`，請求照原路走（冒煙測試檢查 `favicon.svg` 不受影響）。`/api` 的呼叫（頁面程式碼發的）照舊走頁面的 fetch 橋，Service Worker 看不到也不需要。縮圖／變體：**正式版沒有縮圖路徑**（`routes/media.ts` 只有 `GET /:filename`，縮小發生在上傳時，見 14.4），所以沒有別的路徑要攔；查詢字串會原樣轉給 worker。
- **為什麼經頁面轉發，不直接找 worker**：Service Worker 拿不到 Dedicated Worker 的控制代碼，能做的只有 `postMessage` 給頁面。用 `MessageChannel` 一問一答（比廣播安全：回答只回到問的人），逾時 30 秒回 504。代價：頁面要開著才看得到圖——後端本來就活在頁面裡，沒有多一種失敗。
- **範圍與子路徑**：註冊在頁面旁邊（`media-sw.js`，scope 是頁面所在資料夾，例如 `/onden-trial/`）。被接管的頁面，**所有子請求**都會經過它的 Service Worker，不管 scope 在哪，所以頁面寫的絕對路徑 `/api/media/x` 與 `/onden-trial/api/media/x` 都會被攔到；頁面端把路徑還原成 `/api/media/<id>`（`workerPathOf`）再交給 worker。冒煙測試在子路徑（`/onden-trial/`）上傳一張圖並用瀏覽器自己的 `Image` 載入它（頁面寫的是根路徑的 `/api/media/…`）。
- **第一次開啟（Service Worker 還沒接管）**：選「**先等它接管再掛 App**」，沒有選「前端圖片元件改用 blob: 網址」。理由：(1) 只有一條路——圖片、音檔（含拖曳進度用的 Range）、CSS `url()`、PDF 檢視器、白板上用程式碼載入的圖全部走同一條，不必在每個元件換網址；(2) 啟動本來就要等 worker 約 2 秒，Service Worker 的安裝與啟動（`skipWaiting` + `clients.claim`）與它平行，通常不增加等待。流程：頁面一開始就 `register`，worker 就緒後 `await navigator.serviceWorker.ready`，若 `controller` 還是空的就等 `controllerchange`（最多 4 秒）。強制重新整理（Shift+重新整理）會讓頁面不被接管：這時**只重新載入一次**（sessionStorage 旗標防止迴圈）。接管不成（沒有 Service Worker 的瀏覽器、某些私密視窗、非 HTTPS）：App 照常啟動，上傳的檔案顯示不出來，試用版面板與診斷資訊直接說「沒有啟用」。冒煙測試：全新設定檔的第一次開啟，貼圖後 `naturalWidth > 0`。
- Service Worker 不快取。圖片回應的 `Cache-Control: private, no-cache` + ETag 是 `routes/media.ts` 原本的，原樣帶回（`If-None-Match` 得到 304）。

### 14.2 存放：`MediaFiles` 儲存接口（`services/mediaFiles.ts`）

先比較兩種做法：(A) 在瀏覽器版把 `node:fs` 替身（`vfs.mjs`）改成能存檔，後端十幾處 `join(MEDIA_DIR, …)` 一行不改；(B) 後端的媒體讀寫改走一個可換的接口。選 **B**：A 要讓一個假的 `fs` 同時冒充 OPFS 與 IndexedDB 的非同步行為（rename、sync、readdir），而「回已存之前一定落盤」「空間不夠」「清掉」都是接口該說清楚的保證，不是檔案系統該猜的。

```ts
interface MediaFiles {
  write(name, bytes | AsyncIterable): Promise<void>; // 全有或全無，resolve 時已落盤；空間不夠丟 MediaStorageFull
  writeIfAbsent(name, bytes | AsyncIterable): Promise<boolean>; // 沒有同名檔才寫（一步完成），有就回 false、原檔不動
  read(name): Promise<Buffer | null>;  info(name): Promise<{ size, modifiedMs } | null>;
  open(name, range?): ReadableStream;  remove(name);  names();  usage();
  assertRoom(bytes); sweepIncomplete(); clear();
}
```

- 伺服器：`diskMediaFiles()`（預設，行為與原本一樣：`.store-*.tmp` 寫完 sync 再 rename；`writeIfAbsent` 改用 `link`，名字已被占就失敗，所以共用同一個資料夾的兩個程序也只有一個寫得進去；`link` 因「名字已被占」以外的任何原因失敗（例如不支援硬連結的掛載）就退回「先看再 rename」，真的寫不進去由 rename 報錯，那種掛載上兩個程序同時寫仍可能互蓋）。瀏覽器版：`worker.ts` 開機時 `useMediaFiles(...)`（和 `useDatabaseSnapshot`、`useJobRunner` 同一種注入方式）。
- 已遷移到接口的呼叫者：上傳（`storeMedia`）、備份還原（`restoreMediaFile`）、匯入器圖片（同走 `storeMedia`）、`GET /api/media`、完整備份與 Markdown 匯出的 `attachments/`（`archiveStream.addMedia`）、永久刪除（`removeMediaFiles`）、開機清掃、網站發布的媒體檢查與打包、AI 工具的附件讀取。守門：`be-media-files` 登記在 `entrypoints.catalog.json`。
- **瀏覽器的實作**（`browser/mediaStorage.ts`）：與資料庫副本同一種家——副本在 OPFS 就用 OPFS 目錄 `onden-browser-app/media/`（一個媒體 id 一個檔案，sync access handle 寫入並 `flush()` 後才 resolve），副本在 IndexedDB（或 `?store=indexeddb`）就用 IndexedDB（一個檔案一筆，`durability: "strict"` 的交易 commit 後才 resolve）；`writeIfAbsent` 在 IndexedDB 用 `add`，在 OPFS 是同名依序先看再寫（檔案只由持有資料庫的那一個 worker 寫）；OPFS 開不起來退 IndexedDB；都沒有則 `noMediaFiles()`（寫入回「空間不夠」，讀取找不到）。
- **名字**：沿用後端的媒體 id（`<32 位亂數>.<副檔名>`），**不是內容雜湊**。原因：筆記裡存的就是這個 id，且正式版刻意用不可猜的亂數當 key（`mediaStore.opaqueMediaName`，公開讀取不靠登入）；改成內容雜湊會讓兩邊 id 文法不同，備份在兩個版本之間搬不動。代價：同一張圖貼兩次存兩份；朋友規模不處理。
- **與寫入日誌一致**：上傳在回答頁面之前，檔案已經 `write()` 完成（落盤）；所以「回了網址」＝檔案已在儲存空間。`POST /api/media` **不進日誌**（`journal.ts isJournaled`）：重放會把同一個檔案用新 id 再存一次，而日誌也不該背 16 MiB 的圖。引用這張圖的筆記修改照常進日誌；目錄列（`media_files` 一列：名字、雜湊、上傳者，migration 344）是檔案的附屬資料、不是領域狀態，萬一在副本之前被關頁，那張圖變成「沒有人擁有」的檔案，仍然可讀（`canReadMedia`：未知 id 可讀）；開機後的背景工作（`services/mediaHashBackfill.ts`）只替已有目錄列的檔補雜湊，不會替它補一列。
- **Hono 的 `bodyLimit`**：worker 替每個請求補 cookie 時把 `Request` 包在 Proxy 裡（`localSession.ts`），而 `bodyLimit` 在沒有 `Content-Length` 時會用 `new Request(c.req.raw, …)` 重建，瀏覽器的 `Request` 不接受 Proxy（`Request with GET/HEAD method cannot have body`）。`Content-Length` 對腳本是禁用標頭，所以 worker 在補 cookie 時一併補上 body 的長度（`fetchAsLocalUser(request, contentLength)`）。這是第 4 批才遇到的第一個大於 `bodyLimit` 的上傳路由。

### 14.3 上傳入口

沒有改任何前端上傳程式：貼上、拖放、「上傳檔案」、手機拍照／選圖、音檔、PDF 筆記、白板的圖，本來就都走 `lib/data/media.ts` 的 `uploadMedia` → `POST /api/media`。第 2、3 批把它擋在 worker 入口（`unavailable.ts` 的 `uploads` 規則）；第 4 批刪掉那條規則，其餘不動。`browser_app_unavailable` 仍用在稍後閱讀的網頁標題與推播。

### 14.4 縮圖與轉檔（`browser/imageCodec.ts`）

後端的 `sharp` 在 `services/imageCodec.ts` 後面：伺服器用 sharp（預設，行為不變），瀏覽器版 `useImageCodec(canvasImageCodec)`。

- **做的事跟正式版一樣**：上傳的 `.jpg/.jpeg/.png/.webp/.avif` 縮到最寬 2400 px（不放大）、重新編碼成 WebP（品質 0.85）、中繼資料（GPS、相機）不保留；GIF、SVG（先過 `sanitizeSvg`）、音檔、PDF 照原樣存。
- **用的是**：`createImageBitmap(blob, { imageOrientation: "from-image" })` 解碼（**EXIF 旋轉由解碼器套用**，輸出是轉正的），`OffscreenCanvas` 縮放，`convertToBlob({ type: "image/webp" })` 輸出。Safari 的 canvas 不會寫 WebP（會回 PNG）：照片改寫 JPEG、其他寫 PNG，**副檔名跟著實際寫出的格式**（回傳的 `ext`），不會出現「.webp 的 PNG」。
- **驗證圖片是不是真的圖片**：`inspect` 用檔頭判斷格式（所以改了副檔名的 PNG 仍是 PNG），再要求瀏覽器真的解得開（截斷的檔案會被拒絕，與 sharp 一樣）；SVG 是文字，Worker 解不了 SVG，只認檔頭。HEIC（相機原檔）一樣被拒絕（伺服器也是：沒有 HEVC 解碼器），而且 `.heic` 本來就不在允許的副檔名裡。
- 對大圖的效能：一張 12 MP 的手機照片，解碼成 bitmap 約 48 MB 記憶體，縮放與編碼在 Worker 內，不卡頁面；上傳在 `queue` 內串行，編碼期間其他請求排在後面。**沒有量過手機上的實際秒數**（沒有實機）。
- 與伺服器的差異：伺服器的 `sharp(...).resize(...)` 沒有 `.rotate()`，所以 EXIF 旋轉的照片在伺服器上是橫的、在試用版是正的。沒有為了一致而改伺服器（不碰正式行為）；這是已知的不一致。

### 14.5 備份、還原、重新開始

- **備份**：`archiveStream.addMedia` 把檔案用串流加進 zip 的 `attachments/`（伺服器與瀏覽器版是同一份 `services/zip.ts`：一個檔一個檔串流，讀者跟不上就等）。
- **還原**：`restoreMediaFile` 經 `mediaFiles().write()` 串流寫入，過程中檢查大小上限與檔頭簽章，被拒絕或空間不夠時不留半個檔；整個還原失敗會把這次寫的檔案刪掉。**第 3 批的 `restoreGate.ts`（含圖片的備份被拒絕）已刪除。**
- **重新開始**：worker 的 `reset` 訊息除了刪副本與日誌，也呼叫 `mediaFiles().clear()`。

### 14.6 配額與診斷

- 上傳前 `assertRoom`：`navigator.storage.estimate()` 的剩餘空間小於「檔案 + 32 MiB（留給下一份資料庫副本）」就拒絕；瀏覽器仍然拒絕寫入（`QuotaExceededError`）時同樣是 `MediaStorageFull`，並刪掉半個檔。路由回 **507 `insufficient_storage`**，頁面顯示「空間不夠存放這些檔案，沒有儲存任何東西。」（`lib/serverErrors.ts`；原本只給備份用的同一個代碼，句子改成不講伺服器磁碟）。筆記的存檔不受影響：失敗的是 `POST /api/media` 這一個請求，筆記是另一個請求；單元測試涵蓋「配額錯誤 → 507、沒有檔案、沒有上傳者紀錄」。
- 備份還原時空間不夠：在寫第一個檔案之前檢查（`assertRoom`），或寫到一半時，都回原本的 `insufficient_storage`（507），刪掉這次寫的檔案，什麼都不還原。
- 診斷資訊多一行：上傳的檔案 N 個、佔多少、存在哪（檔案空間或資料庫空間）、「顯示功能」是否正常（Service Worker 是否接管）；不含檔名、id。`/api/browser-app/state` 多一個 `media: { files, bytes, store }`。

### 14.7 所有「如果是試用版」的分岔

| 地方 | 正式版 | 試用版 | 為什麼 |
| --- | --- | --- | --- |
| 媒體位元組放哪 | `diskMediaFiles()`（磁碟） | `useMediaFiles(OPFS／IndexedDB)`，`worker.ts` 開機時裝 | 沒有磁碟 |
| 圖片轉檔與驗證 | sharp | `useImageCodec(canvasImageCodec)`，同上 | sharp 是原生模組 |
| 誰攔 `<img src="/api/media/…">` | 瀏覽器直接問伺服器 | `browser-sw/media-sw.js`，頁面啟動時註冊 | 沒有伺服器 |
| 日誌 | —（沒有日誌） | `POST /api/media` 不進日誌（`journal.ts`） | 重放會重複存檔；檔案已落盤 |
| 補 `Content-Length` | 真的 Request 本來就有 | worker 的 `fetchAsLocalUser` 補長度 | Proxy 的 Request 無此標頭，`bodyLimit` 需要 |
| zip 的寫入與讀取 | `services/zip.ts`（fflate） | 同一份 `services/zip.ts`；`stream.cjs` 的 `push()` 在排了 16 塊後要寫入端等 `read()` | 讀上傳的 zip 時，檔案在 `vfs.mjs`（記憶體）裡 |
| 重新開始 | —（沒有這個動作） | 一併 `clear()` 檔案 | 資料全在瀏覽器 |
| 試用版面板 | —（沒有） | Service Worker 沒接管時說明；診斷資訊列出檔案數與用量 | 圖片可能顯示不出來要看得出原因 |

以上都在「注入點或殼」：後端 `services/`、`routes/` 裡沒有 `if (browser)`（守門：`browserApp.guard.test.ts` 與 `harnessBoundary.test.ts` 照舊通過）。

## 15. 沒做到的、沒跑的

- **WebKit／mobile-safari 沒有跑**：這個雲端環境無法下載 Playwright 的 WebKit（`playwright install webkit` 下載失敗，`/opt/pw-browsers` 只有 Chromium；第 2 批已記錄同樣的原因）。`smoke.mjs` 與 `run-all.mjs` 已支援四個專案（`chromium`、`mobile-chrome`、`webkit`＝Desktop Safari、`mobile-safari`＝iPhone 13），啟動不了時結果是 **SKIPPED**，不是通過。業主的筆電有 WebKit：`cd packages/frontend && node e2e/browser-app/run-all.mjs`（先 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`；裝置同步預設開時第一次打開沒有範例筆記，腳本會紅）。WebKit 不是 iPhone：真機要照 [browser-app-ios-checklist.md](browser-app-ios-checklist.md) 做。
- **圖片與檔案（第 4 批）沒做、沒驗的**：
  - **Safari／iOS 一項都沒跑**：Service Worker 接管、OPFS 的 sync access handle 寫媒體、canvas 不能寫 WebP 時的 JPEG／PNG 退路（只有單元測試用替身驗證）、HEIC、拍照上傳、加到主畫面後圖片還在。iOS 檢查清單第 8 項要在真機做。
  - 大檔案：IndexedDB 路徑與瀏覽器版的 zip 都是整個檔案進記憶體（上限是各類型原本的 cap，最大 500 MB 的影片會吃力）；OPFS 路徑的讀取是串流，寫入是一次一個請求。沒有量過大影片或數百張圖的備份／還原時間。
  - 同一張圖貼兩次存兩份；沒有「沒人引用的檔案」的清理（正式版也沒有，永久刪除筆記時才連檔案一起刪）。
  - 當機在寫檔中途會留下一個沒人引用的半個檔（§14.2）；開機不掃。
  - 配額：真實瀏覽器的配額耗盡沒有在 e2e 裡製造（單元測試用替身驗證了錯誤路徑與提示）。`navigator.storage.estimate()` 的數字在各瀏覽器粗細不同，只當預檢。
  - 子路徑下由程式碼建立、離開文件的 `Image`（例如白板匯出）沒有另外測；Service Worker 對被接管頁面的所有子請求都會攔，理論上也涵蓋。
  - 沒有 Service Worker 的瀏覽器（或沒接管）：圖片顯示不出來，只在試用版面板與診斷資訊說明，沒有另做 blob: 備援（§14.1 的取捨）。
  - 與伺服器的 EXIF 旋轉不一致（§14.4）。
- 日誌的 `durability: "strict"` 在 Safari 被忽略：iOS 上「行程被殺也不丟」是盡力而為，沒有實機證據。
- 手機實機（Tab S9、iPhone）沒測；手機只用 Chromium 的 Pixel 5 視窗模擬檢查過版面與冒煙。
- （已在盲測修正批處理，§16）設定頁的「儲存」與帳號對話框在試用版顯示試用版自己的存檔狀態，不再寫「已同步」「已連線」。
- 「登出」按鈕在試用版仍看得到（worker 回成功但什麼都不做，第 2 批的設計）。
- 多分頁同時使用仍只允許一個；PGlite `opfs-ahp://`、SharedWorker、`pgcrypto` 瘦身（省 1.1 MiB）都沒做。
- 還原備份沒有大備份的壓力測試；還原期間佇列被持有（§12.3）。
- 重放日誌時，隨建筆記、複製筆記一起做出來的分頁會換 ID（§12.2）；沒有逐一驗證每一種寫入。
- 發布 repo 沒有建、沒有推（照指示）；`--report-url` 沒有預設值。

## 16. 盲測修正第 2 批：離開前一定落地、完成就是真的存好、試用版說實話（2026-11-02）

兩份盲測（懷疑論者 PR #1228、重度使用者 PR #1227；報告在分支 `eval/blind-2026-11-02-trust`／`-power` 的 `docs/research/blind-eval-2026-11-02/`）是在第 2 批的 main 上測的。這一批先在第 3、4 批的分支上用 Playwright 逐項重現，只修還重現的。

### 16.1 重現表（`origin/feat/browser-app-images` 的建置，Chromium 桌機與 Pixel 5 視窗）

| 項目 | 結果 | 備註 |
| --- | --- | --- |
| S1 新筆記填完立刻重新整理 | **仍重現** → 已修 | 筆記已建立（日誌收了），但打的字只存在頁面的「待確認」紀錄（localStorage），下次開啟沒有人把它送出去，只顯示在恢復面板 |
| S2 既有筆記尾端打字 0 秒重新整理 | **仍重現** → 已修 | 同上 |
| S3 手機打字後立刻重新整理 | 打在筆記裡：**仍重現**（文字進恢復面板，沒有自動補回）→ 已修；快速擷取：文字在擷取框的草稿裡（`quickCaptureDraft`，重新整理後仍在），不是遺失 | 手機模擬（Pixel 5）有出現恢復面板；盲測說「沒有面板」沒有重現，但文字確實沒有回到筆記 |
| S4 連打 40 個詞後關分頁、開新分頁 | **仍重現** → 已修 | 同 S1 |
| S5 恢復面板「重試」沒救回、多建空白筆記 | **仍重現（沒救回）** → 已修；多建空白筆記**沒有重現** | 「重試」只把寫入放進離線佇列並移除面板項目，沒有送出，要等下一輪同步（實測超過 14 秒都沒送）。現在放進佇列後立刻送出 |
| 問題 3 資料夾匯入說完成後立刻關閉，資料全沒 | **已不重現** | 300 篇匯入答覆後立刻關掉瀏覽器、同一個設定檔重開，筆記都在（寫入日誌，第 3 批）。同類的**還原**仍有 0.5 秒空窗 → 已修（§4） |
| P1 還原備份顯示「Could not reach the server」 | **已不重現** | 第 3 批已能還原；冒煙的備份→重新開始→還原一直通過 |
| P5 網站資料被清掉後無聲重置 | **仍重現** → 已修 | §16.3 |
| P6 設定「筆記存在哪」寫在伺服器上 | **仍重現** → 已修 | 設定頁的位置說明沿用 `localOnlyStatus`（試用版有就說「在這台裝置上」） |
| P7 帳號對話框「Connected」、設定首頁「Synced」 | **已不重現** | 第 3 批把試用版提示移進存檔狀態列時已改成「只存在這個瀏覽器 · 已存好」 |
| P9 下載備份後沒有回饋 | **仍重現** → 已修 | 橋接下載與試用版提示的下載都說「已下載「檔名」」 |
| P12 自動建立的空白日記進備份／匯出 | **仍重現** → 已修 | §16.4 |
| P14 備份夾帶 11 個空的系統標籤頁 | **仍重現** → 已修 | §16.4 |

### 16.2 離開前的空窗在哪一層，怎麼補

一次寫入從打字到落地經過這幾層：編輯器的草稿（記憶體）→ 防抖後的寫入（`createSaveDebounce`，頁面離開時 `onPageHide` 立刻送出）→ 頁面的寫入佇列（`writeQueue.submitWrite`，要先等 IndexedDB 與 Web Lock）→ 頁面到 worker 的訊息 → worker 的日誌（IndexedDB，`strict`）→ 資料庫 → 副本。

- **worker 與日誌這一層沒有空窗**：日誌在後端執行之前就記好、記好才回答（§12.2）。
- **空窗在頁面這一層**：頁面離開（重新整理、關分頁、換 App）時，`pagehide` 只能同步做一件事：把還沒得到答覆的寫入寫進 localStorage 的「待確認」紀錄（`rememberUnconfirmedWrite`，本來就有）。真正的送出要等頁面的佇列，頁面已經不在了。下次開啟，這些紀錄只被當成恢復面板的項目，**沒有任何程式把它們送出去**（要使用者按「重試」，而「重試」又只入佇列、沒送）。
- **做法**（`lib/data/writeQueue.ts` 的 `adoptUnconfirmedWrites`，編輯器與離線佇列共用，正式版同樣適用）：下一次開啟時，在第一次送出或第一次排空佇列之前，把**更早的頁面載入**留下的、沒有被拒絕過的待確認紀錄，沿用原本的冪等鍵，依原順序放進持久的離線佇列，再從恢復面板移除。冪等鍵讓「回應遺失」與「根本沒送到」走同一條路，重複到達無害；被伺服器拒絕時，文字回到恢復面板（標示被拒絕），不會自動再送。每筆紀錄記下是哪一次頁面載入做的（`life`），**不用時鐘判斷**：新頁面的時間起點比舊頁面的 `pagehide` 更早，用時間會把舊紀錄當成新的。這一次頁面載入自己做的紀錄不動（它們還在路上）。
- 「重試」（`FailedWriteRecovery`）放進佇列後立刻排空，不等下一輪同步。

**從何時起一定不掉**（試用版與正式版相同）：

| 時間點 | 保證 |
| --- | --- |
| 按鍵的當下 | 在編輯器的記憶體；約 50 毫秒後（大筆記最長約 5 秒）寫進佇列的一列（2026-12-22，[打的字先留在這台裝置](note-writes.md#打的字先留在這台裝置2026-12-22)），之後行程被殺也由下次開啟送出。`--local-node` 的裝置頁沒有佇列，仍靠存檔（停 1.5 秒／最晚 5 秒） |
| 頁面收到 `pagehide`／`visibilitychange: hidden` 的那一刻 | 同步寫進 localStorage 的待確認紀錄；下次開啟自動補回（本機儲存本身失敗或超過容量時沒有保證，面板會說） |
| 頁面的請求到達 worker、日誌寫好 | 日誌（IndexedDB）；下次開機重放 |
| 回應「完成」 | 試用版：日誌或副本有它；還原：副本已寫好（§4） |

**自動補回需要多久**：下次開啟後第一輪同步時（約 3～4 秒，同開機）；這之前文字不在筆記裡。

### 16.3 資料被清掉的偵測（`lib/browserAppDataMark.ts`）

試用版在 localStorage 與一個很小的 IndexedDB 資料庫（`onden-trial-mark`，不是筆記的儲存空間）各放一個「這個瀏覽器存過副本」的記號，副本第一次存好時寫。worker 開機時若是從內建資料庫起算（`firstOpen`）卻看到任一個記號，就顯示一次白話提示（「這個瀏覽器裡的筆記不見了」＋「從備份還原」按鈕開設定、「先不用」）。「重新開始」是使用者自己的選擇，會清掉記號。

**偵測不到的情況**：清掉**全部**網站資料（記號與筆記一起消失）、換瀏覽器或裝置、Safari 的 7 天清除（同樣全部）、無痕視窗；只有範例筆記時被清掉也會提示（記號只說「存過副本」，不分有沒有自己的內容）。

### 16.4 備份與匯出的內容

- **空的標籤頁**：標籤定義（沒有自己的文字）不再在 Markdown 部分有檔案（`tag-….md`）；資料仍在 `.onden/notes/<id>.json`，還原照舊（`backupRestore` 的標籤往返測試通過）。有文字的標籤頁仍照原本當筆記。
- **空白日記**：自動建立、至今沒有文字、標籤、屬性、連結、子筆記的日記（標題是日期）不進備份也不進 Markdown 匯出（SQL 在 `exportZip.ts` 的 `EMPTY_DAY_NOTE_SQL`，與 `@onden/markdown` 的 `dayNoteDate` 同一條規則）；有任何東西的日記照舊。

### 16.5 驗證（2026-11-02）

見 PR 說明的測試結果。新的冒煙項目在 `smoke.mjs`「5d」：新筆記／尾端打字／連打 40 詞後關分頁，皆 0 秒離開；待確認紀錄補回自己的筆記且不多建筆記；匯入、還原後立即離開；清掉 OPFS（或強制 IndexedDB 時清掉 IndexedDB）後的提示與「重新開始」不提示；設定的文字、下載回饋；備份不含 `tag-….md` 與空白日記。

## 17. 暫時使用（`?temp=1`，2026-11-12；設計：[傳到我的手機提案](proposals/send-to-phone-2026-11-12.md) 第 5 節 1、2 項）

借用別人的電腦時用：什麼都不留在那台電腦，寫完下載一包只含這次內容的備份，之後合併進自己的工作區。**已實作並測試（Chromium 桌機；WebKit／手機沒有跑）。** 沒有做的：配對、加密、碰面點、網路傳輸（另一個任務）。

**進入**：網址 `?temp=1`，或發布資料夾的 `temp/`（建置時寫一個轉址頁）。建置加 `--start-choice` 時，第一次來（這個瀏覽器沒有我們的記號）的人先看到「開始使用／在這台電腦上暫時使用」兩個選項（`browserApp/StartChoice.tsx`、`startChoice.ts`）；沒加時頁面照舊直接進 App（e2e 的各腳本都這樣開）。**沒有一般瀏覽器版的「首頁」**：發布資料夾的 `index.html` 就是 App，所以入口是這個選擇畫面與網址（`?temp=1`、`temp/`），不是獨立的首頁；之後要不要做真正的首頁由業主決定。

| 層 | 做法 | 檔案 |
| --- | --- | --- |
| worker | 儲存種類強制 `"none"`（`openSnapshotStore("none")` 完全不碰 OPFS／IndexedDB，連「清除」都不做）、不開日誌、附件放記憶體（`memoryMediaFiles`，上限 200 MB `TEMP_SESSION_MEDIA_LIMIT_BYTES`，超過整個檔案拒絕，錯誤碼 `temporary_session_full`，白話在 `serverErrors`）、不放範例筆記，建一則標題是占位標題（「未命名」或 Untitled，看瀏覽器語言）的空白筆記 | `backend/src/browser/worker.ts`、`snapshotStore.ts`、`mediaStorage.ts`、`temporarySession.ts` |
| 頁面 | 在任何模組載入前（`browserApp/temporaryEntry.ts` 是 `main.tsx` 的第一個 import）把 `localStorage`／`sessionStorage` 換成記憶體、`indexedDB`／`caches`／`navigator.storage.getDirectory` 設為不存在；頁面本機副本（sql.js）的 worker 收到每個請求都帶 `temporary`，副本只留在它的記憶體、不讀寫 IndexedDB、不寫日誌 | `lib/temporaryStorage.ts`（旗標在 `lib/temporarySession.ts`，小到可以進開機包）、`lib/localDb.ts`、`lib/localDbWorker.ts`、`lib/sessionPrefs.ts`、`lib/storagePersist.ts` |
| 一般模式 | 不讀、不寫、不刪：臨時模式不取一個分頁一把的鎖（`BROWSER_APP_LOCK`）、不用 `?store`、不跑「有新版就重新載入」（會丟掉寫的東西）。e2e 在同一個瀏覽器先開一般模式並存檔，再開臨時模式寫入，比對 OPFS 檔案、IndexedDB 資料庫與日誌、localStorage、Cache 完全沒變 | `e2e/browser-app/smoke.mjs` 第 11 段 |
| 畫面 | 帳號選單的存檔那一行常駐說「不會留在這台電腦」，有沒下載的內容時變成「關掉分頁前請先下載」；按下去開說明＋「下載我寫的內容」；關分頁前若有沒下載的內容，用瀏覽器自己的離開提醒（`warnBeforeLeaving`） | `browserApp/TemporaryNotice.tsx`、`lib/pageHide.ts` |

**沒被清掉、也不算內容的**：Service Worker 的註冊與它快取的程式檔（`media-sw.js`，顯示上傳圖片用）。e2e 列舉的是 OPFS、IndexedDB、localStorage、sessionStorage、Cache、cookie。

**限制**：臨時模式不承諾「手機」：這一批只有下載，說明文字也只說下載；傳到手機是下一個任務。附件上限只在 e2e 之外以單元測試驗證（200 MB 的真實上傳沒有跑）。頁面關閉時沒有任何東西可救（這是設計）。

### 17.1 只含這次內容的備份，與合併進既有工作區

- **產生**：`GET /api/backup/full.zip` 加查詢參數時產生部分備份，格式不變（`onden-backup` v2）：`written=1`＝別人寫的筆記（有自己的標題、文字或手寫；空白筆記與占位標題 `PLACEHOLDER_TITLES` 不算）、`since=<ISO 時間>`＝這個時間（含）之後有存過的、`note=<id>`（可重複）＝只要這些。每一則都帶著它的上層筆記（保留父子關係）、套用的標籤（含上層標籤）與附件。頁面端：`lib/browserAppBackup.ts` 的 `makeSessionBackupBlob({ since?, noteIds? }) → { blob, cursor }`，`cursor` 是送出請求**之前**的時間，下一次當 `since`：請求進行中被存的筆記會在下一包再出現一次，重複無害、漏掉才會丟資料。**邊寫邊傳以「一則筆記＋它的附件」為單位做得到**（`note=<id>`，附件隨筆記）；一個時間點之後所有變動用 `since`。限制：`since` 用資料庫的 `updated_at`，在瀏覽器版與頁面同一台機器同一個時鐘；對別台機器的伺服器，時鐘差要自己留餘裕。
- **合併進去**：`POST /api/backup/restore/:id/apply` 與 `GET …/preview` 多兩個選項（只能合併模式，其他模式回 400 `bad_request`）：`parent_title`＝全部落在一則新建的父筆記底下（保留這包內部的父子關係；上層不在這包裡的筆記與另存的副本直接放在父筆記底下；工作任務仍跟著它的筆記）；`parent_id`＝同一個工作階段再匯入時用同一個編號，找得到就沿用，找不到就用這個編號建。預覽多 `new_parent: { title, exists }` 與 `counts.notes_updated`；報告多 `parent_note_id` 與 `superseded`。沒給選項時行為完全不變。走原本的 `BACKUP_RESTORED` 事件與 `manage` 權限檢查，整批復原時父筆記一起回去。
- **重複匯入與新版本**（`services/backupRestore.ts` 檔頭「parent note」）：同編號同內容＝跳過（原本就有）；同編號不同內容，原規則是另存一份「（備份 日期）」的副本，**不適合**「同一則筆記後來又多寫了幾行」（每次都多一份）。有給 `parent_id` 時多一條規則：這則筆記在該父筆記底下、且自從匯入後沒有人存過或畫過（只有還原自己的事件），就**就地更新標題與內文**（一般的更新，History 留得住舊的）；有人改過就維持原規則另存副本，**絕不蓋掉手機上的修改**。限制：就地更新只更新標題與內文，不重做標籤與手寫（第一次匯入時才帶）。
- **測試**：`backend/src/test/backupPartial.integration.test.ts`（來源與目標是兩個工作區；PGlite 上跑過，沒有真 Postgres 專屬項目）、`e2e/browser-app/smoke.mjs` 第 11 段（瀏覽器版臨時模式的包合併進一般模式的工作區）。

## 18. 帶到另一台裝置：一個檔案（2026-11-16；提案 `proposals/add-device-snapshot-2026-11-15.md` 的 1a）

已在用的裝置把整個工作區存成**一個檔案**，帶到另一台**全新、空的**瀏覽器版打開，新裝置就有一樣的筆記、每一列的來源標記原樣保留。
沒有配對、沒有網路、沒有任何東西上傳；畫面不叫它「同步」，並明講兩台之後不會互相更新。後端是 `routes/stampedSnapshot.ts`（`GET`／`POST /api/snapshot`），線上型別在 `@onden/contract` 的 `deviceFile.ts`。

| 端 | 在哪 | 做什麼 |
| --- | --- | --- |
| 有筆記的裝置（瀏覽器版、桌面版、自架伺服器的網頁） | `settings/DeviceFileSetting.tsx`、`lib/deviceFile.ts` | 設定 › 資料與備份 › 帶到另一台裝置，只有擁有者看得到。確認由**伺服器把關**：共用元件 `components/ReconfirmDialog.tsx`（說明句＋成功時拿到憑證）用 `POST /api/fresh-proof` 換一張 2 分鐘、一次性的憑證（自架伺服器＝重新輸入密碼；瀏覽器版＝一個「我確認」），`GET /api/snapshot` 帶 `X-Onden-Fresh-Proof` 才給檔案；失敗只顯示伺服器的代碼對應的白話。串流寫成檔案（有 File System Access 時直接寫到使用者選的位置，否則瀏覽器下載，每 8 MiB 封成一個 Blob 交給瀏覽器）；最後一行不是檔案的結尾就不交出檔案 |
| 新裝置（瀏覽器版） | `browserApp/BringNotes.tsx`、`BringEntry.tsx`、`bringNotes.ts`；worker 的 `join-file` | 第一次開啟的選擇畫面與設定 › 資料與備份都能進；**檔案收進空的副本**（不留範例筆記）：這台有自己的內容時，先選檔、在只存在記憶體的第二個後端完整試收一次（`browserApp/tryFile.ts`，`?temp=1&empty=1`），整個檔收得下（舊版本也要全部讀完）且使用者確認後，把檔案暫存（`lib/broughtFile.ts`）、清空、重新載入、正式收；被拒絕時這台一點都不動。畫面取代 App，所以接收期間沒有任何寫入（後端同時用 `workspace_joining` 拒絕一般寫入）。檔案以串流交給 worker（`File` 直接傳，不複製進記憶體），進度是「檔案已讀多少」（後端 POST 到結束才回答，沒有逐頁進度）；保持螢幕亮著（有 Wake Lock 時）、離開前瀏覽器會問 |

- **新裝置必須是空的**：`services/stampedJoin.ts` 的標頭說「瀏覽器副本有任何自己的筆記（垃圾桶也算）就拒絕」。範例筆記會留下「某人寫的」事件與標記，**永久刪除不夠**，所以走和「重新開始」同一個清除（`lib/browserAppBridge.ts` 的 `eraseBrowserCopy`），再用 `?empty=1` 開出沒有範例筆記的新副本（`BROWSER_APP_EMPTY_PARAM`，worker 在第一次開啟時不做範例並立刻存下這份空副本）。這和桌面版「加入我的裝置」是同一個規則（2026-12-05）：`?empty=1` 的 worker 登記「這裡提供加入」（`services/joinOffers.ts` `offerJoinHere`），等著加入的資料庫什麼都不自動產生——範例筆記、App 落地時的今天日記、「這次更新」的記號都不做（`GET /api/snapshot/readiness` 回 `waiting: true`，見 `services/stampedJoin.ts` 檔頭）。「這台收不收、會清掉什麼」只有一個來源：後端的 `GET /api/snapshot/readiness`（和開始帶入時是同一個判斷，回依種類的數量），頁面據此照實寫確認文字；有東西就先問一次（`confirmEraseEverything`，在試收通過之後問），再整份清除。
- **中斷**：頁面被關掉或殺掉，後端保證留下可用的空副本（`cancelJoin`／`migrate()` 的補救）；頁面在 localStorage 記著 `pending`／`joining`（`bringNotes.ts`），下次開啟看到 `joining` 就說「上次沒有帶完，什麼都沒有留下」。成功後才存進瀏覽器的儲存空間；存不進去（滿了、被擋）就當失敗（`join_not_kept`），不說「帶過來了」。
- **檔案裡有什麼（今天）**：筆記、標籤、屬性、連結、任務、檢視、手寫、白板位置、各表的來源標記（後端的 `rows` 層，`spine/snapshotTables.json`），接著是筆記的舊版本（2026-11-23 起，歷史同步第 3 批：`spine/historyLayer.ts` 的歷史部分，內容依雜湊、再是版本）。新裝置在筆記到齊時就能用，舊版本接著收；手寫的舊版本超過 50 MB 時瀏覽器版只收文字的舊版本，畫面說明。舊版本沒全部到時（檔案在那一段中斷，或那一段被拒），畫面說「筆記都在，舊版本還沒全部到」，提供「再選一次同一個檔案」（接著收，已經在的不重寫）與「不再等這些舊版本」；從設定進來也回到同一個問題，不會提議清空。每一個檔案之後 worker 都先存檔，再在回答裡說「記憶體裡的就是存著的」（`kept`，`browser/saveLoop.ts` 的 `memoryIsStored`）；畫面只在 `kept` 時才再問資料庫（`bringNotes.ts` 的 `joinedDevicePhase`），筆記到了就不說「沒有帶過來」；沒有存下（瀏覽器拒絕寫入、不替這個網站存東西，或 worker 沒有回答）時不問，畫面說下次載入會有的：空的、或給這個檔案之前的筆記，用不指原因的句子；從只留文字舊版本的裝置做的檔，收的那台也只記文字的舊版本並照說。檢查空間時用檔案最後一行的各部分大小，算實際會留下的量（這台已有筆記就不算筆記那一份，但要加上現有副本的大小：每次存檔都把整份副本寫進另一個槽）。**還沒有**：加在筆記裡的圖片與檔案、操作紀錄。
- **驗證**：`src/test/deviceFile.test.ts`、`DeviceFileSetting.test.tsx`、`BringNotes.test.tsx`（元件）、`backend/src/test/browserBringNotes.integration.test.ts`（PGlite）、`e2e/browser-app/addDeviceFile.mjs`（Chromium 與 390×844 手機視窗：A 存、B 開、重新整理、節點身分不同；2,000 則筆記的檔案；頁面在帶入中途被關掉）。沒有真手機、沒有數 GB 的工作區。
- **說明要照實（2026-11-18 審查）**：製作端對話框說檔案**沒有加密**，並在有其他人的伺服器上說明檔案也含擁有者讀得到的共用空間內容（含別人放的筆記）與成員名字（瀏覽器版是單人，不說這句）。接收端的 worker 若在回答前結束（被系統收掉），`joinFile` 以 `WorkerLost` 結束等待、頁面重新載入，走同一條「上次沒有帶完」路徑；偵測不到的「worker 靜默凍結」沒有處理。製作端選檔視窗在換憑證**之後**才開（網路慢時瀏覽器可能拒絕，退回把整份檔案以 Blob 片段交給下載；大檔的記憶體用量沒量過，只試過 3.5 MB），大工作區建議在電腦上做。

## 19. 這個環境能做什麼：沒有帳號、成員、成員確認（2026-11-23）

擁有者回報：在瀏覽器版按「登出」之後，每次重新整理都在幾秒內被擋回「正在確認工作區資料⋯」，「重新檢查」永遠無效。
瀏覽器版沿用正式版的整個前端，卻沒有「這個環境能做什麼」的判斷，所以正式版的登出與成員確認閘門也跟著出現。

- **一個入口**：`lib/hostCapabilities.ts` 的 `hostCan("accounts" | "members" | "membershipCheck")`。依據是殼在掛上 app **之前**
  宣告的環境種類（2026-12-13 起是 `declareHost("localTrial")`，同一個檔；`BrowserAppShell.tsx` 在接上 fetch 橋之後呼叫，一般與臨時使用都算；見 §21）。
  不用 `localOnlyStatus` 的狀態列本身：它要等 `TrialNotice` 延後載入後才設，同步引擎開機第一次檢查時還不知道。
- **成員確認閘門：本機版不啟動**（不是「保證放得下來」）。理由：這裡只有一個人，沒有人的權限會變，閘門擋不住任何人；
  而「保證放得下來」得證明每一條讓檢查失敗的路徑都會收斂，正是這次沒做到的事。做法是在閘門唯一的開關
  `appStore.ts` 的 `setMembershipGated` 裡問 `hostCan("membershipCheck")`：同步引擎任何一條路徑要求升起閘門，本機版都不升；
  檢查本身照跑，失敗仍回報（`sync()` 回 `ok: false`），只是不鎖畫面。正式版（有伺服器）行為不變，`serverRolledBack.test.tsx` 照舊全綠。
- **登出**：帳號選單（`AccountPanel.tsx`）與設定 › 帳號（`SignOutSetting`）在本機版不出現。
- **已經卡住的副本**：卡住的是畫面上的閘門，筆記一直在這個瀏覽器的資料庫裡；新版開機時閘門不再升起，直接進得去，不需要「重新開始」。
- **為什麼會永遠做不完，沒有查明**：在 Chromium 用乾淨副本試了「忘掉驗證過的帳號後重新整理」、真的按登出、登出前先寫筆記、
  把 worker 存的副本退回較舊的一份，閘門都會放下來。回歸測試因此直接做出「成員確認的請求一律被拒」的狀態
  （`e2e/browser-app/localEditionNoGate.mjs`，Chromium 與 Pixel 5 視窗；修前紅、修後綠）。
- **還沒接上的**（下一步）：設定裡的「空間與成員」頁內的成員、邀請、轉移擁有權（空間本身本機版仍要用，入口保留）；邀請連結的領取畫面；
  側欄與空間晶片的「成員」按鈕；存取被移除的通知；推播提醒的設定列；伺服器網址設定；AI 的連線碼與 MCP。

## 20. 當業主自己的裝置之一（傳輸第 11 批，2026-12-12）

[傳輸提案](proposals/own-node-transport-2026-11-22.md)第 3.3 節、第 6 節第 11 列；[手機節點提案](proposals/phone-pglite-node-2026-11-30.md)第 6 節第 4 步。
瀏覽器版和桌面版跑同一份配對、加入、交換、排程與退避（`services/peerJoin.ts`、`peerExchange.ts`、`peerSchedule.ts`），只有「主機」不同，不同的地方全在 `browser/peerNode.ts`：

- **開關預設開**（業主 2026-12-19：「全都開 然後默認打開」，推翻原本的「預設關」）：沿用 `ONDEN_PEER_TRANSPORT`，在**建置時**決定（`scripts/build-browser.mjs` 把它寫進 worker，`browser/env.ts` 讀）。
  一個值一種意思，定義在 `services/peerTransportSwitch.ts`：一般建置沒設就是開，**只有明說 `0` 或 `off` 才關**（`ONDEN_PEER_TRANSPORT=0 npm run build:browser`）。
  **代價（要讓使用者知道、目前沒有畫面說明）**：開著時，第一次打開（非臨時使用）不放範例筆記、不開今天的日記、不放歡迎筆記，直到使用者寫下第一筆東西（下一條）。
  啟動檢查：開著時一樣受永久刪除重做第 1–6 批的啟動檢查（`transportStartProblem`）：伺服器遇到會停止啟動，瀏覽器版改成**把開關關掉並記一行錯誤**（頁面打不開對誰都沒幫助）。
  這個判斷在開機**第一步**做（`settlePeerSwitch`），在決定放不放範例筆記之前：開關一開，加入畫面就「提供加入」，第一次打開不放範例；不准啟動的建置因此仍然有範例（關掉時寫的是關閉值 `0`，不再是空字串）。
  `--peer-test` 另建一份 `dist-browser-peer-test`，帶測試專用的變數，只給 `e2e/browser-app/peerNode.mjs` 用，**不是要發布的那一份**。臨時使用（`?temp=1`）一律不是裝置。
- **一個佇列**：worker 所有工作都經同一個佇列（§3）。交換在每一步之間要等伺服器回答（最久到該次呼叫的時限），不能佔著佇列等：
  排程的工作用 `ownSteps`（`backgroundJobs.ts`），每個資料庫步驟各自經佇列（`runOnHost`）、打給伺服器的呼叫在步驟之間、佇列外；
  頁面的「現在同步」由 `peerNode.ts` 在佇列外回答（`peerJoin.ts` `exchangeFromOwnPage`，步驟同樣各自經佇列）。加入畫面的其他路由照一般請求在佇列裡：
  配對是短呼叫；收快照本來就要擋住其他寫入（和「從另一台裝置帶過來」一樣）。
- **記憶體優先**：資料庫在存檔迴圈寫出之前只在記憶體（§4）。三個地方先寫出再往下走（`peerJoin.ts` `useDurableWrites`）：要送出的輪替碼（分頁被殺後回來的副本少了它，
  伺服器會當成第二份副本：`services/peerTurn.ts`）、領到的憑證、收完快照之後告訴伺服器切點之前（先說了、副本卻沒留下，這台回來是空的，伺服器不會再給快照）。
  加入在這裡記下之後也先寫出（畫面不會在重新整理後退回「已加入、還沒收筆記」）。存不下來（無痕視窗、空間滿）就拒絕（`peer_copy_not_kept`），什麼都不送；排程把它當成連不上那樣退避重試（空間可能自己空出來），畫面說「這個瀏覽器沒辦法存下你的筆記（無痕視窗或空間不夠）……能存下之後會自動繼續」。
  再按一次「收下筆記」時（切點已在記憶體、不再拿快照），也是先寫出才告訴伺服器。
- **加入畫面的請求不進寫入日誌**（`journal.ts` `isJournaled`）：它們是和伺服器的對話，不是編輯；留在日誌裡，下次打開會在業主不知道時重新配對或加入
  （e2e 抓到的：收完快照後分頁被殺，下次打開時日誌重放了「加入」）。要撐過關分頁的，靠上一點的「先寫出」。
- **背景工作的寫入也存檔**：worker 的工作執行器在每個工作之後問一次存檔迴圈（`afterJob`）。之前背景工作（派送、週期任務）寫的東西要等下一個請求才算「沒存」，
  分頁在那之前關掉，關閉前的存檔會以為沒東西要存。
- **分頁中途關掉**：下次打開時接著做——送出的輪替碼已經留下，再送一次；加入已在這裡做完的，只再告訴伺服器一次切點；正在收的包經收件匣分段收
  （`peerExchange.ts` `thisDevice` 用 `receiveChangeBundle`，傳輸第 9 批收尾），存下的副本裡是上一次存檔時的收件匣，所以瀏覽器版是裝置時也跑「接著收」的週期工作
  （`services/stampedJoin.ts` `startResumingReceivedChangeBundles`，和 `server.ts` 同一個；`browser/peerNode.ts` `startPeerNode` 在排程之前啟動）：打開時一次，之後每 5 分鐘。
  頁沒收齊的包放棄、伺服器下次再送；收齊的接著收完。沒有它，收到一半的包會讓之後每一次交換都被拒（`peer_busy`）。這一條讓瀏覽器版成為加入服務的呼叫者
  （`stampedImport.guard.test.ts` 的只減清單；業主 2026-12-13 決定，PR #2631）。守門 `browserPeerInbox.guard.test.ts` 看 `startPeerNode` 的程式（不看註解）有沒有啟動它。
  一輪接著收在 worker 的佇列裡跑完（和交換裡收包那一步一樣，收的期間頁面的請求等它），跑完存檔。
  關分頁時**不**推最後一次（桌面版關掉前那一次在瀏覽器沒有對應：頁面關閉時不能等網路），下次打開的第一次交換送出。
- **不在瀏覽器版的**：整份留下後重新加入、列出不同的筆記（`peerRejoin.ts` 動磁碟上的資料夾）、把有外部效果的工作移到這台（`dutyNode.ts`；那些工作要伺服器）——
  `routes/peer.ts` 只在桌面版掛。設定頁的「我的裝置」列在瀏覽器版只顯示同步狀態與「現在同步」。
- **改回連著伺服器**（瀏覽器版加入後，設定「資料與備份」的「這台裝置」；`settings/StopKeepingCopy.tsx`、`services/peerLetGo.ts`）：同步一次，確認資料列、這台的舊版本、附件都在伺服器上，
  頁面上也沒有沒存好或被拒絕的字，才用伺服器密碼把這台移出清單，之後清掉副本（和「重新開始」同一個清除），打開伺服器的網頁。任一步沒過就什麼都不清。
  每次請伺服器移除之前都先問伺服器是哪一台（`/api/peer/node`），和配對時不同（從備份還原過）就不移除、不清。請求移除前記在 `hub` 列的 `letting_go_at`（migration 365），
  回答丟了時再按一次靠它認出「已經移出」；交換成功或伺服器還原過就取消它。清除失敗後頁面的存檔已停，對話框只留「重試」與「重新打開」。
  清除時快照、日誌、附件有任一個刪不掉就算失敗（OPFS 刪完會再看檔案還在不在，`browser/opfsRemove.ts`）；快照先刪內容，指標與墓碑最後。
  對話框由外殼顯示（`lib/stopKeepingRequest.ts`），在設定畫面外面，視窗換版面不會消失。
  只有伺服器明說「這台是被移除的」（401 `peer_revoked`，憑 migration 366 留下的舊憑證雜湊認出）才把丟掉的回答當成已移除；只說不認得憑證（`unauthorized`）就不清。
  整條流程的真測試是 `e2e/browser-app/stopKeepingForReal.mjs`（每日那一格）。
- **伺服器那一端**：瀏覽器版的請求是跨來源的，伺服器的 `CORS_ORIGIN` 要列出瀏覽器版的來源（傳輸提案第 2.1 節），否則瀏覽器讀不到回答；
  帶裝置憑證的請求不受來源檢查，配對的兩條公開路由（`pair/request`、`pair/collect`）沒有憑證，也靠同一個設定放行。

驗證（2026-12-12，雲端容器，Chromium 桌機視窗）：`node scripts/build-browser.mjs --peer-test` 之後 `node e2e/browser-app/peerNode.mjs`：一個中心行程（`server.ts`，記憶體 PGlite）、
Chromium 跑的瀏覽器版、中間一個可注入故障的代理；跑配對、加入（中途切斷、收完快照後分頁被殺）、交換（佇列外、交換中分頁被殺）、批 9 的故障（拉的回答切斷、推送兩次、頁順序反過來、
伺服器時鐘快或慢 11 分鐘）、排程自己送、被移除後被拒。`src/test/peerScheduleHostQueue.test.ts`：排程等伺服器時頁面請求照常回答（改前卡住）。
**沒有做的**：手機與平板實機；WebKit；中心用真 Postgres（桌面版的兩行程測試有）；中心被還原後瀏覽器版的路甲、路乙；`online` 事件觸發交換。

## 21. 本機節點＋帳號（2026-12-13，開關預設關）

[本機節點＋帳號模式](proposals/local-node-account-mode-2026-12-07.md)第 11 節的第一張；[手機節點提案](proposals/phone-pglite-node-2026-11-30.md)第 6 節第 5 步。§20 的瀏覽器版加入業主的伺服器之後，
頁面仍是「試用版」：沒有帳號與成員的畫面，頁面那一端還開著一份 sql.js 鏡像與待送佇列（§1 的表）。這一節讓它變成第三種頁面。

- **後端在這個瀏覽器裡**（2026-12-24，`backendHere`，試用版與本機節點都是）：斷網與否都能讀寫（§23）；下面「斷網照寫」說的不跟 online／offline 事件，看的是它。
- **三種頁面**：`lib/hostCapabilities.ts` 的 `HostKind`（`server`、`localTrial`、`localNode`），只有殼在掛上 app 之前 `declareHost` 一次；能力表多了 `deviceSync`、`worksOffline`。
  `localNode`：有帳號、有成員、沒有成員確認閘門（沒有頁面副本可核對）、和中心交換。
- **怎麼變成 `localNode`**：只有用 `--local-node` 建置的那一份（`scripts/build-browser.mjs`；`--peer-test --local-node` 另放 `dist-browser-node-test`，給 e2e）。殼在 worker 起來之後問
  `/api/peer/hub`，答 `joined` 才是 `localNode`，其餘（還沒配對、配對了還沒收筆記、交換開關關著）照試用版（`browserApp/hostKind.ts`）。這種建置不先畫頁面副本（§1.1）：
  掛上之前要先知道是哪一種。**還沒做**：拿不到 `persist()` 時不當節點（設計第 7 節，5e）。
- **不開 sql.js**：`lib/localCopyState.ts` 多一個狀態 `keptByNode`，頁面種類決定、整頁不變；`lib/localDb.ts` 不啟動它的 worker（sql.js 只在那個 worker 裡）。
  寫入走既有「沒有副本」的路：不排佇列，直接送給這台的後端，它答應就算存好（worker 的日誌寫好才回答，§16）。「讓副本跟上」的呼叫直接算做完、只有副本才有的清單是空的，
  所以存檔後不會跳「本機副本無法更新」；讀筆記的呼叫拒絕，呼叫者改問 `/api`（就是這台）。守門：`src/test/guards/localNodeNoSqlJs.guard.test.ts`
  （用 sql.js 的檔只被那個 worker 載入、worker 只在一處啟動、節點頁的呼叫一個 worker 都不起、只有殼宣告種類）。
- **斷網照寫**：`lib/data/connectivity.ts` 在後端在本機的頁面（`backendHere`）不跟瀏覽器的 online／offline 事件（它們說的是網路，不是這台的後端），寫入不會因為斷網被當成「離線、排隊」。
- **狀態列**：`browserApp/NodeNotice.tsx`（取代試用版的 `TrialNotice`）。worker 的存檔狀態說「存在這台了沒」，`/api/peer/hub` 的交換狀態說「送到伺服器了沒」；頁面看到的最後一次修改比上次交換晚，
  就說「已存在這台，還沒送到伺服器與其他裝置。」，交換過了說「已存在這台，也送到伺服器了。」，連不上或被拒時另加 §20 的那句原因。送出靠排程「寫完停 5 秒就交換」（`services/peerSchedule.ts`），不用按「現在同步」。
  **還沒做**：筆數（後端的 `PeerHubSync.unsent`，設計 5c）。
- **還沒做（後續幾張，順序在設計第 11 節）**：帳號畫面顯示的是這個瀏覽器的本機帳號（「我」），成員清單才是中心的人；登出後重新載入，worker 會再登入同一人（5d：帳號分區用中心網址、登出的意思）；
  `WriteResult` 改名與「本機後端提交算保存確認」的硬規則（5b，要業主答設計第 10 節第 9 題）；`onlineWrite` 與搜尋的離線判斷；被拒的輸入改存別處（今天存在 SQLite，節點頁只留在記憶體與 localStorage）；
  桌面版與 Android 外殼的宣告。

驗證（2026-12-13，雲端容器）：`node scripts/build-browser.mjs --peer-test --local-node` 之後 `node e2e/browser-app/localNodeAccount.mjs`，Chromium 模擬 Pixel 5 的視窗與觸控（**不是實機**）：
加入前是試用版且開著 sql.js（對照）；加入並重開後沒有 sql.js 的 worker 與檔案、沒有成員確認請求；帳號選單有「登出」、成員頁列出中心的人；在筆記裡打字存進這台的後端，狀態列先說還沒送，
不按同步也在 45 秒內到中心、狀態列改說送到了，過程沒有存檔錯誤提示（修前有兩則）；斷網時打字照存、狀態列說還沒送，網路回來後到中心。

## 22. 背景檢查資料庫有沒有損壞（2026-12-01）

副本只在使用者的瀏覽器裡，我們看不到它壞了沒有；擁有者只用 Onden 寫筆記，所以壞了要先由 app 自己發現。

- **怎麼檢查**（`browser/integrityCheck.ts`）：用 Postgres 自己的檢查工具 `amcheck`（PGlite 內建）。每個 btree 索引跑
  `bt_index_check(…, heapallindexed => true)`（索引本身的順序與結構，加上每一列都有對應的索引項），每張表（含 TOAST）跑 `verify_heapam`，
  系統目錄也在內。回報問題、或 Postgres 以「資料損壞／索引損壞／內部錯誤／I/O」（SQLSTATE `XX`、`58` 類）失敗，才算損壞；其他失敗（例如擴充載不進來）
  算「沒檢查完」，下次再試，**從不**當成損壞也不當成完好。擴充在每一段的交易裡載入、結束時回滾，存下的副本不會多出它的函式。
  擴充檔約 22 KB（gzip），隨引擎在開機時解開（PGlite 只在建立資料庫時接受擴充）；開機量不出差別（見下表）。
- **何時**（`browser/integrityWatch.ts`）：一天最多一次；開機後至少一分鐘、且頁面 5 秒沒有任何請求才開始。該檢查了但頁面正忙時，等它可能安靜下來（約 5 秒）就再看一次，不是再等一分鐘：頁面自己每分鐘會查一次通知，兩個一分鐘的計時器對齊時，每次看都剛好在查詢之後，檢查永遠不會跑（Pixel 5 視窗實際遇到；有單元測試）。上次檢查的時間記在 IndexedDB
  `onden-browser-integrity`（「重新開始」一併清掉；暫時使用不檢查）。沒選「每 N 次存檔一次」：存檔次數跟著寫作量走，寫得多的日子會檢查很多次，
  而損壞與寫多少無關。
- **不擋住請求**：PGlite 一次只做一件事，所以檢查切成很多段，每段是佇列裡的一個工作、拿著連線池的鎖（和存副本一樣），做滿 50 ms 就停。
  段與段之間**一定先讓事件迴圈轉一圈**：記憶體裡的 PGlite 回答不經過事件迴圈，不讓的話整個檢查會變成一條不中斷的 promise 鏈，
  頁面的請求連佇列都進不去，要等整個檢查做完（Chromium 實測：第一個請求等了整個檢查約 0.5 秒；回歸測試「修前失敗、修後通過」）。
- **發現損壞時**，依序：(1) 這一頁不再寫進瀏覽器的儲存空間（`saveLoop.stop("damaged")`），現在存著的那一份不會被壞掉的資料蓋掉；寫入日誌不再被裁掉，
  所以它留著存檔之後的每個修改、以及之後的修改。存檔狀態從此照實說「存不進去」（`failed`，之後的修改都是「未存」），所以等存檔確認的流程不會假成功；
  「從備份還原」與「帶入另一台的檔案」在這一頁直接拒絕。存著的那一份檢查過也壞了，才回 `browser_copy_damaged`，請使用者先下載備份、按「重新開始」再做；
  它檢查過是好的、或還沒檢查完，回 `browser_copy_damaged_reload`，請使用者重新載入回到那一份再做（「重新開始」會清掉那一份，不能叫人在這時按）。理由都是：
  在記憶體裡做完卻存不進去，重新載入後就不見了。(2) 記下「可疑」：下次開機時重放日誌的寫入先不讓存檔看到，重放完先整個檢查一次，**沒發現損壞才存**
  （檢查沒做完也照常存，「可疑」留著，下次再查）；還是壞的就照 (1)。(3) 把儲存空間裡那一份（映像加它之後的變動記錄）照下次開機的方式另外開成一個資料庫（`db.ts` 的 `openPgliteCopy`，不碰正在用的那個）用同樣方法檢查，
  頁面依結果說：「上一份檢查過是完好的，重新載入就回到那一份並補上修改」，或「存著的那一份也有問題，請先下載備份；下載不了就按『重新開始』，再用之前下載的備份還原」。介面只有這兩種白話說法，
  不顯示表名、錯誤碼或任何技術細節（[介面不放技術細節](../decisions/ui-no-technical-details.md)）。
- **回到上一份完好的副本＝重新載入**：開機本來就是「讀存著的副本＋重放它之後的日誌」，而發現損壞後副本與日誌都沒被動過，所以不需要另一條回復流程。
  限制：超過 16 MiB 的單一請求本來就不進日誌（§4），重放也不保證每一項都成功（§4 的表）。
- **保證不了的**：損壞可能比上一次檢查更早，在那之前存下的副本可能已經帶著它，所以第 (3) 步是真的去檢查，不假設它是好的。OPFS 另一個槽位裡
  更早的一份這次不去找（下面的提案）。

| 量測（`e2e/browser-app/integrityCheck.mjs`，Chromium，約 400 則筆記、每則約 2 KB） | 數字 |
| --- | --- |
| 整個檢查 | 745 步（索引與表段），11～14 段，0.5～0.7 秒（桌機與 Pixel 5 視窗各跑兩次） |
| 一段最長拿住資料庫 | 52～59 ms |
| 檢查進行中每 20 ms 送一個請求，等待時間 | 中位數 3 ms，最長 83～105 ms（沒有檢查時同一請求 2～12 ms）；讓出事件迴圈之前最長 474～553 ms |
| 開機（`measure.mjs`，各三次，worker 就緒） | 首次開啟：前 2407／2518／2793 ms，後 2569／2570／2636 ms；有副本重開（不含要重放日誌的那次）：前 1289／1412 ms，後 1395／1397 ms；差別在雜訊內。首次開啟多下載約 0.02 MiB |
| worker.js（gzip -9） | 前 1,594,280 bytes，後 1,596,371 bytes（+2 KB）；另加 `amcheck.tar.gz` 21,767 bytes。頁面的開機 JS 沒有動 |

測試：`backend/src/test/browserIntegrityCheck.test.ts`（真的 PGlite、約 400 則筆記；完好的不誤報、存檔往返後也不誤報；把副本 tar 裡索引檔或表檔的
16 個位元組翻掉，一定抓到；損壞時好的副本沒被覆蓋，並以同一套設定在沒損壞時確實會存作對照；請求能插在兩段之間）。哪幾個位元組是隨機的，
開頭印出種子，`INTEGRITY_SEED=<n>` 重現。瀏覽器實跑：`e2e/browser-app/integrityCheck.mjs [chromium|mobile-chrome]`，在沒有頁面開著時把 OPFS
裡映像裡的一個系統目錄索引改壞，重開後頁面要說出來、而且再修改與切到背景後副本沒有再被寫入。改的是系統目錄索引而不是筆記的索引，因為副本帶著寫入日誌，
開啟時會把上次 checkpoint 之後改過的頁面整頁重放回去，正好修好 app 一直在寫的那些頁面。這支腳本依賴 OPFS 現在的寫法（§4：兩個指標檔、兩個映像槽位、變動記錄），改存法時要跟著改。

**提案（這次沒做）**：存著的那一份也壞了時，去找 OPFS 另一個槽位裡更早的映像，檢查完好就提供「回到這一份（會少掉之後、日誌裡已經沒有的修改）」；
要先確定那一份與日誌的對應（`journalSeq`），也要和「只寫變動的部分」的新存法一起設計，所以先不做。

## 23. 沒有網路也能打開（2026-12-24）

業主的目標：沒有伺服器的版本是主要產品，開過一次之後，斷網要照樣打開、照樣能用。以前唯一的 Service Worker 只轉圖片（§14），斷網重新整理是 `ERR_INTERNET_DISCONNECTED`。

**一個模組、一個 worker。** 頁面端的唯一入口是 `lib/keptProgram.ts`（`keepProgram`、`useKeptProgram`、`switchToDownloadedProgram`、`fetchNewerProgram`、`downloadProgramNow`、`makeRoomForNotes`、`takeNewerWithoutKeeping`）。用到才下載的檔只在「已經存著程式」的裝置上留下。
檔案與版本規則在 Service Worker：`browser-sw/kept-program.js`（安裝、啟用、程式檔）接 `browser-sw/media-sw.js`（圖片，§14），由 `scripts/browserProgram.mjs` 合成建置裡的 `media-sw.js`
（檔名沿用：舊版頁面也註冊這個名字），前面放這次建置的清單：每個檔的大小與 SHA-256。

**不混版的規則：一個 worker 就是一個建置。** 它只送自己那一份，而且只在那一份齊全之後（每個檔的 SHA-256 都對，最後寫一個記號）；沒有齊全的份就照常走網路。

| 情況 | 結果 |
| --- | --- |
| 第一次打開 | worker 立刻啟用（圖片要用），程式等工作區載入完、再過 5 秒且頁面閒著才分批下載（太早抓會讓慢裝置的首次打開多約 1.5 秒：2026-12-24 量過，CPU 降速 4 倍的手機視窗）（每批 10 秒，4 個並行），不影響看到筆記 |
| 下載中斷、主機正在換版、檔案對不上 | 不算齊全；已到的留著，之後（30 秒、2 分、10 分，或網路回來、下次打開）只抓缺的 |
| 出新版 | 瀏覽器安裝新 worker 時整套下載（沒變的檔從舊的那份搬）；任何一個檔失敗就安裝失敗，舊的照用 |
| 舊分頁開著 | 仍由舊 worker 送舊檔；新版下載好了才出現「有新版，重新載入」 |
| 重新載入 | 頁面一開始（什麼都還沒打字）請等著的 worker 接手再載入一次；另有 Onden 分頁開著就不接手，畫面請他關掉 |
| 新版壞掉 | 修好的版本一樣會下載；全部分頁關掉就換上 |
| 空間不夠 | 下載前要求剩餘空間比程式多 200 MiB；寫到一半滿了就丟掉這一份；**存筆記因空間滿了失敗時（瀏覽器回 `QuotaExceededError`，`BridgeSaveState.full`）刪掉程式那一份**，再存一次（筆記優先）；損壞或其他寫入失敗不刪，因為那一份是斷網時打得開筆記的辦法 |
| 新版存不下來（下載一直失敗或沒空間） | 說明視窗說明，並提供「現在改用新版」：worker 先向主機抓新版的入口頁和它載入的程式、樣式，以及本機後端開始時要的檔（`worker.js`、`pglite.wasm`、`pglite.data`、`snapshot.bin` 與擴充；清單是 `scripts/browserProgram.mjs` 的 `STARTUP`，名字每版都一樣），都抓得到才放掉舊的那份、向主機載入新版（之後要有網路才能打開）；抓不到就留著舊的，說「現在連不到新版」 |
| 省流量模式 | 不下載（第一次與新版都是），說明視窗有「現在下載」；新版下載好只出現「有新版，重新載入」，不自己重新載入 |
| 兩個分頁時換版 | 不換：排隊等過另一個分頁的頁面不請新 worker 接手，用自己載入的那一版開（舊頁面配舊 worker）；分頁都關掉、或只剩一個分頁重新整理時換上。請了接手卻等了 90 秒沒換，就照舊版開、不重新載入（Chromium 裡看過：在它換到一半時導覽，分頁就再也載不完） |
| 瀏覽器的快取出錯 | 那個請求照常走網路，不因為存著的那份而失敗 |

只動自己的快取（`onden-program:<路徑>:<建置>`、`onden-on-demand:<路徑>`），從不碰筆記的 OPFS 與 IndexedDB。子路徑分開：快取名帶路徑。

**大小**（2026-12-24 的建置）：1037 個檔、約 47 MiB（未壓縮；下載量靠主機的壓縮）。
**用到才下載**：掃描頁的文字辨識（`ocr/<版本>/`，整個資料夾約 19 MiB，實際用一套引擎加兩個語言檔）；第一次用要有網路，之後留著。說明視窗與辨識失敗的訊息都這樣說。PDF 解掃描圖的程式與中日韓字型對照表（`pdfjs/<版本>/`，約 2 MiB，一個檔案只用到其中幾個）也一樣：開過需要它的 PDF 之後，沒有網路也打得開。
不留的：`build.json`（一定要問主機）。

**畫面的說法**：試用版說明視窗多一行（`browserApp/KeptProgramLine.tsx`），只有整套齊了才說「沒有網路也能打開」。暫時使用（`?temp=1`）與本機版 Android App 不下載（前者什麼都不留，後者檔案本來就在裝置上）。本機節點（§21）同樣下載，但它沒有這一行。

**斷網時 app 不再當自己離線**：後端在這個瀏覽器裡（`hostCan("backendHere")`），所以試用版不跟著瀏覽器的 online／offline 事件（和 §21 一樣），寫入照常直接交給 worker，不顯示「需要連線」。抓 app 自己的檔案仍看網路（`connectionForRead()` 不帶來源）。

**比過的另一個做法**：worker 只照「目前版本」指標送快取，由頁面下載、切換指標。那樣要自己記每個分頁是哪一版（檔名沒帶雜湊的 `worker.js`、wasm、`sql.js` 在兩版同一個網址），重開 worker 後還得記得。
用瀏覽器自己的安裝／等待生命週期，這件事是平台保證的，所以選它。伺服器版的 `public/sw.js` 沒改：它的程式檔帶雜湊、頁面走網路優先，和這裡的需要不同。

**驗證**：`e2e/browser-app/offlineOpen.mjs`（整個瀏覽器關掉再開、隨機切斷下載、換到第二個建置再斷網；`run-all.mjs` 跑桌面與手機視窗）、`src/test/keptProgramWorker.test.ts`（worker 的規則，隨機斷線）。
**沒驗**：WebKit／Safari 與 Firefox 沒跑；實機沒跑；慢網路下安裝超過瀏覽器給 Service Worker 的時間上限（約 5 分鐘）時，會靠下一次打開接著抓，沒有實測。主機若改寫檔案內容（例如自動注入腳本），雜湊永遠對不上，就永遠不說「可以離線打開」。

## 24. 和伺服器網頁同一個網址

伺服器的前端映像多建一份這個瀏覽器版（`--local-node`，和網頁同一個 `ONDEN_BUILD_ID`），放在 `/own/`（`packages/frontend/docker/Dockerfile`）；nginx 把少斜線的 `/own` 轉到 `/own/`。沒有人選它時不會下載。

**哪一種只有一處知道**：`lib/deviceMode.ts`。「這台自己存一份」＝ Cache Storage 裡有名為 `onden-own-copy` 的快取（伺服器網頁的 Service Worker 讀得到，斷網也行）。

| 情況 | 結果 |
| --- | --- |
| 有選擇，開 `/` | `public/sw.js` 轉到 `/own/`（查詢字串照帶），刪掉自己留的伺服器網頁檔案 |
| 沒有選擇，開 `/own/` | 轉回 `/`。`sw.js` 有在管這個網址時由它轉；沒在管時（沒開過 `/` 的瀏覽器、`/own/` 的 worker 已經裝上）本機版自己在掛載任何東西之前轉走（`enterOwnCopy`），不登記 worker、不開資料庫、不寫帳號記號 |
| 兩支 Service Worker | `sw.js` 管 `/`，`media-sw.js` 管 `/own/`；本機版第一次載入時仍被 `sw.js` 控制，`programController()` 不把它當自己的 |
| 改回只連伺服器（`goToServerPage`） | 先拿掉選擇、本機版留的程式與它的 worker，再去 `/` |

**同一個網址＝同一份瀏覽器儲存**：`/own/` 清掉自己那份筆記時（`deletePageDatabases`）不刪任何不是瀏覽器版的資料庫，那可能是伺服器網頁的副本與還沒送出的修改。裝置打給伺服器的呼叫不帶 Cookie（`services/hubCall.ts`），身分只有裝置憑證。「這台驗過的帳號」（`lib/accountStorage.ts`）也是共用的一格：`/own/` 裡還沒加入伺服器的本機版是自己的試用身分，不讀也不寫它。

**建置記憶體**：映像裡的兩個建置（網頁、`/own/`）尖峰各約 2.7 GB（2026-12 在 4 核 16 GB 容器量的整組行程常駐記憶體），所以 Dockerfile 讓第二個等第一個做完；正式主機沒有 swap。

**驗證**：`e2e/browser-app/ownCopySameAddress.mjs`、`e2e/browser-app/chooseOwnCopy.mjs`（真的伺服器、Astro 網頁和 `/own/`，無頭 Chromium；`persist()` 由腳本答應；後者含關掉的、開著的、收不到通知的第二個伺服器分頁）、`src/test/deviceMode.test.ts`、`src/test/ownCopyHandoff.test.ts`、`src/test/letGoHeld.test.ts`、`src/test/serviceWorkerCache.test.ts`。

**入口**：伺服器網頁的設定 › 資料與備份 › 我的裝置，這台裝置那一列的「這台怎麼存…」（`settings/DeviceStoreDialog.tsx`）。換好之後，自己那一份只有「這台裝置」那一區的「改回連著伺服器…」，那一列不再放第二個做同一件事的按鈕。

| 方向 | 順序 |
| --- | --- |
| 改成自己存一份 | 伺服器網頁先擋：不是擁有者、還有別人（`GET /api/me/devices` 的 `ownCopy`）、手機（`lib/mediaQuery.ts` `isPhoneScreen`）、還有沒送出的（`letGo.heldHere`）、瀏覽器不答應保留資料。通過後到 `/own/?keep=1`：本機版開一份空的，打一次伺服器密碼（`lib/deviceMode.ts` `admitThisBrowser` 用伺服器網頁的登入確認）、抄筆記、等整個程式下載完，回到 `/`（`finishOnServerPage`，只在這個分頁的 sessionStorage 記一筆，網址叫不出這一步）。**最後一步由伺服器網頁做**（`lib/ownCopyServerPage.ts` → `chooseOwnCopy`）：蓋住畫面，先問其他開著伺服器網頁的分頁（`lib/ownCopyHandoff.ts`，同網址的 BroadcastChannel），它們同樣蓋住、存好、送出、回報還剩幾項（61.5 秒沒回報算有剩）；再看自己這一頁（`letGo.heldHere`，含關掉的分頁留下的離開房間紀錄與離頁暫存，邊送邊等最多 20 秒）。都是 0 才寫下選擇、各分頁轉到 `/own/`；不是就不寫，說明還剩幾項，送出後從設定再換一次（不用再打密碼）。沒收到通知的分頁（被凍結、在上一頁快取裡）回到前景時自己看選擇是否已寫下，是的話同樣蓋住、存、送，沒有剩才轉過去。之前的任何一步失敗或取消，打開的仍是伺服器網頁 |
| 改回連著伺服器 | 「這台裝置」那一區的「改回連著伺服器…」開 §23 的 `StopKeepingCopy`，清完回 `/` |

為什麼最後一步在伺服器網頁、還要問其他分頁：選擇寫下後 `sw.js` 把 `/` 一律送到 `/own/`，伺服器網頁分頁斷網打的字（開著、關掉或被凍結）留在伺服器網頁的儲存裡，自己存的那一份不認得它的格式，也沒有人會再打開 `/` 送出；「還留著什麼」只由伺服器網頁回答。沒有 BroadcastChannel 的瀏覽器問不到別的分頁，只看自己這一頁。

`?keep=1` 是唯一不必先有選擇就能進 `/own/` 的網址（`sw.js` 的 `KEEP_PARAM` 同值）。`sw.js` 每次存檔後再看一次選擇，有選就丟掉伺服器網頁的快取，所以離開中的那一頁晚到的檔不會留下來。

**前後端版本**：`/own/` 隨前端映像走，只部署前端時會比伺服器的後端新。做法是讓舊伺服器遇到新程式時說得出來：資料形狀不同時加入（`join_data_shape`）與交換（`bundle_data_shape`）都拒絕並說兩邊版本不同；形狀沒變的差異不影響交換。

**還沒做**：
- `/own/` 裡指向「伺服器的網頁」的連結（成員管理，`settings/spacesAndMembers/SpacesAndMembers.tsx`）在同一個網址會被轉回 `/own/`；別處給的、要在伺服器網頁開的 `/?…` 連結（邀請、配對、授權 AI 程式）也一樣。
- 伺服器網頁的內容安全政策（目前只回報）也套到 `/own/`，改成擋之前要實測。
- 手機瀏覽器（提案第 2 節第 0 步）等實機量過。
- 抄到一半放棄、而伺服器已確認這台時，伺服器的裝置清單會留一列，要在伺服器網頁移除。
