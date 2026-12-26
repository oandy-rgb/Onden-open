# 提案：自己的裝置之間怎麼交換（第一階段：整個工作區、只有業主一個人）

> 狀態：提案（最後確認 2026-12-13；業主已決定，可以據以實作）。第 4 節與第 6 節表第 1、3、4a 批已在 2026-12-12 逐項對照 `sync/next`（d5eabb9）的程式與測試（第 4.4 節）；其他各節的狀態仍以各批 PR 為準。**只寫文件，不含產品程式、測試、migration。** 第 8 節的 13 題業主已於 2026-11-22 照建議決定（見第 8 節）；各批照第 6 節的順序與依賴開工。
> 完成後：歸檔
> 各批做完時，現行的規則寫進 [合併核心 README](../../../packages/backend/src/spine/stampedMerge/README.md) 與之後的「裝置同步」現行文件。
> 上層文件：[節點同步](node-sync-channels-2026-11-14.md)、[角色、空間、工作階段](roles-spaces-sessions-2026-11-15.md) §10、[同步哪些空間](scoped-sync-2026-11-16.md)、
> [節點重新取號](node-rebase-2026-11-16.md)、[工作階段後端核心](sessions-core-2026-11-17.md)、[加入裝置的快照](add-device-snapshot-2026-11-15.md)、
> [同步的信任界線](../../decisions/sync-trust-line.md)、[共用空間的主場](../../decisions/shared-space-home.md)、[不做點對點同步](../../decisions/no-p2p-intermittent-server.md)、[介面不放技術細節](../../decisions/ui-no-technical-details.md)。
> 還沒合併、本文讀過 diff 的：PR #1907（`fix/merge-space-follows-parent`，migration 218、`holds`／`upTo`、「接上傳輸前必須完成」多 13 項）、PR #1798（即時通道提案）、PR #1756（用一個檔案帶到另一台裝置）。
> 標記：每一句關於程式的話附 `檔案:行號`（我自己打開的）；**【推論】**＝我由此推出、沒執行；**【沒驗證】**＝動工前要查。行號是 2026-11-21 的 `origin/main`（037892e），#1907 的行號另外標明。
> 第 1、2、3 輪審查（note-91，2026-11-22，PR #1936 留言）的逐點對應在第 10–12 節。第 2 輪審查：第 0、1、2、3 批照寫可以派；第 3 輪：第 4 批拆成 4a、4b、4c。業主 2026-11-22 照建議決定第 8 節全部 13 題（由 note-91 轉述）。

## 0. 結論（先看這裡）

1. **第一階段的節點只有兩種：VPS 伺服器（中心）與桌面版。** 瀏覽器版晚一批、不算進「丟一台不丟資料」（第 8 節第 3 題）。手機／平板維持**伺服器網頁＋本機鏡像**，不是節點（第 1 節）。（2026-12-03 已改：所有用戶端（手機、平板、桌機、網頁）都是節點；App 外殼裡或網頁拿到 `persist()` 的裝置，在「用它的副本讓一台新伺服器加入」的演練跑過後算進「丟一台不丟資料」。見[手機節點提案](phone-pglite-node-2026-11-30.md)第 8 節第 4、6、7 題；本點的舊說法不再照做。2026-12-09 業主：「先走 App 外殼」——手機與平板先在 Android 外殼裡當節點，手機瀏覽器之後，見第 6 節第 11 批與手機節點提案第 8 節第 8 題。）
2. **交換只用現有的三樣東西**：第一次加入用快照，之後用「從 `have` 起的修改包」，起點接不上（`bundle_gap`）就改拿快照（＝重新加入，第 3.5 節）。
   新的只有一層薄的：一張「我的裝置」表、`/api/peer/*` 幾條路由、一個排程。**不新增第二條合併路徑、不新增第二個收件入口**：收一律是 `applyChangeBundle`、讀一律是 `readChangeBundle`（第 2 節）。
3. **永遠由不能被連的那一台打出去**：桌面版與瀏覽器版呼叫伺服器；伺服器從不主動連裝置。全程走業主自己的網路（Tailnet），**不經過碰面點或任何外部服務**（第 2.1 節）。
4. **配對**：新裝置的畫面顯示 QR，業主用手機（已登入伺服器網頁）掃、在手機上重新輸入密碼確認（第 3 節）。裝置憑證**不是一個人**（型別上就不是 `ActorCtx`），只能打 `/api/peer/*`。遺失時在「我的裝置」移除；那台之後送來的一律拒收，要再用只能重新加入（清空、換新的節點編號）。
5. **交換之前，引擎本身還有一段路**（第 1、2 輪審查指出、我確認過）：收進來的修改今天**沒有任何畫面看得到**（不寫領域事件、不更新衍生資料，`/api/sync` 只看領域事件），而且本機的「存檔之後」那串工作把衍生的與會被複製的寫入混在一起，不能整串重跑（第 2.12 節的分割表）；快照帶的表裡有 9 張修改包不帶，而且必須在**第一台加入之前**接上（第 2.11 節）；包沒有上界、在 PGlite 上會讓存檔排隊失敗，分段收的前提是收的一方先把整包存好（第 2.10 節）。這些都排在交換之前（第 6 節第 4–6 批）。
6. **「接上傳輸前必須完成」31 項**（main 18 項＋#1907 的 13 項）逐項分到三類：**16 項必須先修**、**12 項在「整個工作區、只有業主一人」時不會發生**（由機器檢查擋：假設不成立就不交換）、**3 項是成本**（附變成必修的數字）。另外列出這份清單沒有、但第一階段一定碰到的 **12 項**（第 4.3 節）。這是本文最重要的一節。
7. **這個傳輸單獨做完，還達不到業主 2026-11-19 的目標**：今天的快照與修改包**不帶版本歷史、手寫舊版本、圖片與附件**（`domain_events` 是 `node-local`、`blobs`／`ink_chunks`／`ink_manifests` 是 `separate`：`packages/backend/src/spine/syncClasses.json:176-179`、`:256-267`；快照拒絕 `history`／`blobs` 層：`packages/backend/src/services/stampedSnapshot.ts:86`）。
   歷史複製是另一份提案；本文只規定交換要留給它的介面（第 2.9 節）。**在那兩層接上之前，畫面不說「這台有完整副本」**。

## 已定的業主決定（本文不重開，原文引用）

| # | 日期 | 決定 | 本文怎麼用 |
| --- | --- | --- | --- |
| 1 | 2026-11-19 | 第一階段的目標：業主自己的每台裝置都握有**含歷史**的完整副本；丟掉任何一台都不丟資料、不丟歷史；不依賴外部服務。自己裝置之間的同步要能**直接**運作（同一個網路，或業主自己的網路例如他的 tailnet）；碰面點／中繼只是方便，自己裝置之間的同步從不依賴它。（本次任務交付時給的決定；docs 裡還沒有這一條的現行文件，我沒找到） | 第 0 節第 7 點、第 1 節、第 2.1 節 |
| 2 | 2026-11-16 | 「**傳輸用一台為主（星狀），資料模型維持對等。** 其他裝置只和持有完整資料的那一台交換……之後開放任意兩台互傳是放寬限制」（[roles §10](roles-spaces-sessions-2026-11-15.md) 第 198 行） | 中心＝VPS；裝置只和中心交換 |
| 3 | 2026-11-16 | 「**配對只用 QR**：手機掃電腦上的碼，並在手機上確認；不做輸入短碼。」（同上第 201 行） | 第 3 節；沒有相機的情況列成第 8 節第 5 題，不預設 |
| 4 | 2026-11-17 | 「收到的東西一律先檢查」「不被信任的電腦**永遠不會成為節點**」「已被接納的完整節點故意說謊（明確不做）」（[信任界線](../../decisions/sync-trust-line.md) 第 15–17 行） | 不做簽章；格式留位置（第 2.2 節） |
| 5 | 2026-11-17 | 從備份還原的伺服器換新的節點編號（migration 213、214）；節點重新取號：「期限 90 天……被還原時不確定的列給人逐筆決定、不自動重送」（[節點重新取號](node-rebase-2026-11-16.md) 第 199 行） | 第 3.6 節（中心還原後的狀態機） |
| 6 | 2026-11-16 | 內文維持以行為單位合併＋保留衝突；不做文字 CRDT（roles §10 第 200 行） | 不改合併 |
| 7 | — | 範圍＝加入紀錄上的**一組空間**；第一階段在業主自己的節點之間，範圍是整個工作區（本次任務給的決定。注意：[同步哪些空間](scoped-sync-2026-11-16.md) 第 12 行寫的是「範圍不另存」，由成員資格推出；業主這次的決定以加入紀錄為準） | 第 4 節的假設 A1 |
| 8 | — | 必須留下的歷史＝內文版本＋手寫舊版本；歷史複製另一份提案，本文只寫介面 | 第 2.9 節 |

另外兩條已有的規則本文照用：VPS 與 Onden 伺服器只走 Tailscale（roles 提案第 162 行；`docs/agents/deploy.md` 第 13 行：「公網只開 SSH，服務經 Tailscale」）；
晚到的撤權：「撤權在主場生效之後才到的，一律成為建議」（[共用空間的主場](../../decisions/shared-space-home.md) 第 28 行，2026-11-19），以及更早的「**撤權只對之後有效**」（[分散式準備](distributed-ready-2026-11-12.md) 第 57 行）。

與[不做點對點同步](../../decisions/no-p2p-intermittent-server.md)（2026-11-01）的關係：星狀＝每台裝置只和中心交換，不是裝置之間互傳，所以第一階段不違反它；「之後開放任意兩台互傳」（決定 2）會碰到那份決定，到時要重看。

## 1. 哪些機器是節點

| 機器 | 資料庫在哪 | 能不能被連 | 關掉之後 | 第一階段 |
| --- | --- | --- | --- | --- |
| **VPS 伺服器** | Docker 裡的 Postgres（`compose.yaml` 的 `postgres` 服務，資料在 `postgres_data` 卷） | 能：後端在容器網路裡聽所有介面（`packages/backend/src/config.ts:65-67`），對外只經 `tailscale serve` 轉到 `127.0.0.1:5180`（`docs/agents/deploy.md` 第 13 行），所以**只有 tailnet 上的裝置連得到** | 一直開著 | **節點，而且是中心**（星狀的那一台） |
| **桌面版**（Electron，Linux AppImage） | PGlite 存在磁碟：`<userData>/pgdata/`（`packages/desktop/src/dataLayout.mjs:1-11`）；後端是同一份 `server.js`，以子行程跑（`packages/desktop/src/backendProcess.mjs:24-28`）；PGlite 只有一條連線，請求排隊超過 10 秒就失敗（`packages/backend/src/dbPglite.ts:6-10`、`:122-125`；`packages/backend/src/db.ts:93`） | **不能**：所有本機服務只聽 `127.0.0.1`（`packages/desktop/src/ports.mjs:1-5`）；家裡的電腦通常也在 NAT 後面 | 關掉最後一個視窗就結束整個程式（`packages/desktop/src/main.mjs:67`），結束前有關閉掛鉤（`main.mjs:68-72`）；沒有常駐圖示、沒有開機自動啟動（我 grep `Tray`／`openAtLogin` 沒有結果） | **節點**：自己打給伺服器；只在開著的時候交換 |
| **瀏覽器版**（PGlite，在 Web Worker 裡） | PGlite 跑在記憶體（`packages/backend/src/browser/env.ts:13-15`），整份副本寫到 OPFS，不行時寫 IndexedDB（`packages/backend/src/browser/snapshotStore.ts:3-10`） | **不能**：「worker 只回答它自己的頁面」（`env.ts:10-11`） | 分頁關掉就什麼都不跑 | **晚一批**（第 8 節第 3 題）：能做，但副本可能被瀏覽器清掉（Safari 7 天不互動清資料：`docs/research/browser-trial/README.md` 第 228 行） |
| **手機／平板**（伺服器的網頁；也有 Capacitor 的 Android 外殼：`packages/frontend/capacitor.config.ts:3-9`） | 本機鏡像是 sql.js，存在 IndexedDB（`packages/frontend/src/lib/localDb.ts:4-12`）；表只有目前狀態（`packages/frontend/src/lib/localDbSchema.ts`：沒有版本、事件、圖片、手寫舊版的表） | 不能 | 鏡像留著；待送佇列留著 | **不是節點，維持鏡像**（下面說後果）（2026-12-03 已改：手機、平板、桌機、網頁都是節點，見[手機節點提案](phone-pglite-node-2026-11-30.md)第 8 節第 4、6、7 題；這裡的舊說法不再照做。） |

**手機維持鏡像的後果，照實說**：

- 手機的寫入一律經伺服器（`/api/sync`，`packages/backend/src/app.ts:373`）。伺服器不在時手機照常離線可用，寫入排在待送佇列，伺服器回來才送出——**和今天一樣**。
- 鏡像只從伺服器的**領域事件**找變動（`packages/backend/src/services/sync/delta.ts:94-101`）。所以桌面版推上來的修改，要等第 4 批（收包時寫本機的領域事件）之後，手機才看得到（第 2.12 節）。
- **伺服器整台不見時**：手機只有「目前的筆記」（沒有歷史、沒有圖片的原檔），不是完整副本，也沒有路把鏡像送給任何人。能把伺服器的筆記補回來的是**桌面版**（第 3.6 節的路 甲；但那條路會失去伺服器上的版本歷史與附件，所以伺服器有可用的備份時，預設是還原備份、桌面版重新加入）。
  所以「丟掉伺服器」能不能不丟資料，取決於**桌面版上次交換到哪裡**：手機經伺服器寫的、桌面版還沒拉到的那一段，會隨伺服器一起不見【推論】。要縮小這段，桌面版要常開，或讓它在背景跑（第 8 節第 4 題）。
- 為什麼不讓手機當節點：手機的瀏覽器儲存空間**沒有任何量測**——我在 docs 裡找不到手機的配額或被清除的實測數字；`docs/research/browser-trial/README.md` 第 151 行的配額測試（T7）只是計畫、沒有結果；第 230–233 行 Chrome、Firefox、Brave Android 的保存條件都標「未查證」；
  `docs/research/full-feature-audit.md` 第 410 行用 CDP 把配額壓到 4,096 位元組時，IndexedDB 寫入以 `QuotaExceededError` 中止。在量到之前，手機上的副本不能算「丟一台不丟資料」的那一份。（2026-12-03 已改：手機、平板、桌機、網頁都是節點，見[手機節點提案](phone-pglite-node-2026-11-30.md)第 8 節第 4、6、7 題；這裡的舊說法不再照做。）
- 業主要的「每台裝置都有完整副本」，在第一階段**由 VPS＋桌面版兩份**做到（加上既有的備份，第 7 節）；手機要成為節點，前提是先在業主的手機（Android 上的 Brave、平板的 Samsung Internet；#1798 第 4 節記的業主裝置）量儲存空間，另開一批。

## 2. 交換協定（只用已有的東西）

### 2.1 誰打給誰

```
  桌面版（PGlite，只聽本機）──HTTPS over tailnet──▶ VPS（Postgres，中心）◀──HTTPS（網頁）── 手機鏡像（不變）
  瀏覽器版（之後）        ──HTTPS over tailnet──▶
```

- **裝置一律打出去，中心只回答。** 中心從不主動連裝置（裝置聽不到：第 1 節）。
- 走業主自己的 tailnet，網址就是伺服器今天的 Tailnet HTTPS 網址。沒有碰面點、沒有中繼、沒有 STUN；#1798 的碰面點（Cloudflare）**不在這條路上**。
- 裝置打給中心時**不用** `services/safeFetch.ts`：它擋 CGNAT 範圍（檔頭第 6–8 行），而 tailnet 的位址正是 100.64.0.0/10【推論：tailnet 位址範圍是我的背景知識】。
  改用一個只准連「配對時記下的那一個中心網址」的呼叫者（新寫的薄層；不是讓使用者輸入任意網址的通用 fetch）。
- 瀏覽器版的請求是跨來源的（頁面來自公開的瀏覽器版網域，打的是 tailnet 網址）：伺服器的 `CORS_ORIGIN` 要列出瀏覽器版的來源（`packages/backend/src/app.ts:120-131`）；帶 bearer 憑證的寫入不受來源檢查（`app.ts:146`），所以**不必放寬來源檢查**，只要讓瀏覽器讀得到回應【推論】。

### 2.2 一次交換是什麼

一次交換＝**先問、再拉、拉完整再推**，全部由裝置發起。每一步都是既有函式包一層路由：

| 步 | 裝置做 | 中心做（入口） | 既有函式 |
| --- | --- | --- | --- |
| 問 | `GET /api/peer/have`：中心的節點編號、`have`、中心此刻的時鐘 | 讀 | `readHave`（`packages/backend/src/spine/stampedBundle.ts:55`） |
| 拉 | `POST /api/peer/pull`，帶裝置的 `have` | 在一個唯讀快照裡讀「裝置缺的」 | `readChangeBundle`（`packages/backend/src/services/stampedBundle.ts:18`）→ `readBundlePages`（`spine/stampedBundle.ts:90`） |
| 裝置收 | 把回來的頁合成一包、一段一段收下（第 2.10 節） | — | `bundleOf`（`spine/stampedBundle.ts:155`）→ `receiveChangeBundle`（`spine/stampedImport.ts`，第 9 批收尾起；原寫 `applyChangeBundle`） |
| 推 | 拉完整之後，在本機讀一包；`POST /api/peer/push` 送出 | 收下 | 裝置端 `readChangeBundle`；中心端 `bundleOf` → `receiveChangeBundle`（同上） |

**欄位**（沿用現有的格式；第 5 批把 `have` 改成逐標籤，見下）：

```ts
// GET /api/peer/have    回應
{ node: string, have: Have, dataShape: number, wall: number }     // wall：中心此刻的時鐘（毫秒），裝置拿來比自己的（第 2.5 節）

// POST /api/peer/pull   請求
{ have: Have }
// 回應：NDJSON，每行一頁；最後一行是結尾（與快照的串流同一種寫法：services/stampedSnapshotStream.ts 檔頭）
{ "kind": "page", page: ChangeBundlePage }               // layer: "changes", dataShape, workspaceId, scope: "stamped", sender, cut, base, upTo, pages, page, items
{ "kind": "end", pages: number }
// （#1907 合併後，頁頭多 holds；收的一方記到 upTo 為止）

// POST /api/peer/push   請求：同 pull 的回應格式
// 回應（成功）
{ taken: true, advanced: ... }                           // applyChangeBundle 的 BundleReport.advanced（stampedImport.ts:531-535）
// 回應（拒絕）：既有的錯誤格式，帶代碼（stampedImport.ts:605-614 列的那些，加上第 2.5 節的幾個）
{ error: "bundle_gap" | "stamp_clock_ahead" | ..., detail: "..." }   // detail 只進紀錄，不顯示

// Have：今天是 { [origin]: number }，每個來源取所有標籤的最小值（heldOfAll，spine/stampedBundle.ts:60、:70-72）。
// 第 5 批改成 { [label]: { [origin]: number } }（每個標籤自己的進度；sync_origins.have 本來就是逐標籤存的：migration 206），並升 SYNC_DATA_SHAPE_VERSION。
```

- **為什麼要逐標籤**：今天 `have` 是所有標籤的最小值，所以之後補上任何一張表（一個新標籤），每個來源都掉回 0，下一次就是整份重送（第 1 輪審查第 2 點）。逐標籤之後，補一張表不會讓其他表重送；但**補上的那張表本身**要走第 2.11 節的「整份對齊」，逐標籤進度不夠（第 2 輪審查第 3 點）。已存的 `sync_origins.have` 本來就是逐標籤的（migration 206 第 44 行），現有進度不會丟。
- **為什麼每次先問**：包的 `base` 必須是收的那一方說它握有的（`spine/stampedBundle.ts:7-8`）。存著的舊數字只會多送、不會少送，仍每次問一次，因為很便宜；同一個回應也帶中心的節點編號（裝置拿來確認中心沒有被換掉，第 3.6 節）與時鐘。
- **快照與包的格式都留著簽章的位置**：今天不簽（決定 4）；之後要加，是在頁頭加一個欄位並升 `SYNC_DATA_SHAPE_VERSION`（現在是 4：`spine/syncDataShape.ts:17`），收的一方 `bundle_data_shape` 拒收舊格式（`stampedImport.ts:555`）。
- **時鐘上限**：收的一方拒收時鐘超前它自己 10 分鐘以上的包（`spine/stamps.ts:38-42`、`:178`；`stampedImport.ts:624`）。注意這是**收件那台的時鐘**和標記比：時鐘慢的那台什麼都收不下（第 2.5 節）。
- **舊編號**（被還原過的中心以前的節點編號）：快照的第一行帶 `former`（`services/stampedSnapshot.ts:76-80`），加入的一方記成中心帶來的來源（`stampedImport.ts:477-485`）。

### 2.3 每台記下什麼（一張新表 `sync_peers`，`node-local`，不跟著快照與包走）

| 欄 | 在中心那一列（每台裝置一列） | 在裝置那一列（只有一列：中心） |
| --- | --- | --- |
| `peer_node` | 裝置的節點編號 | 中心的節點編號 |
| `own_node_at_pairing` | 配對時中心自己的節點編號；和現在的不同＝這一列是還原前留下的（第 3.6 節） | 配對時裝置自己的節點編號；同上 |
| `name`、`kind` | 業主看得到的名字（「辦公室的筆電」）、種類（桌面版／瀏覽器版／伺服器） | 同左 |
| `hub_url` | —（中心不打出去） | 中心的網址（配對時記下，之後只准連它） |
| `credential` | 只存雜湊（SHA-256，和 `fresh_proofs` 同樣的做法：`services/freshProof.ts` 檔頭第 12–15 行）；第一次使用之前標 `unused` | 明文（裝置要拿它打出去）；桌面版放進 `secrets.json`（權限 0600：`dataLayout.mjs`），瀏覽器版放在這張表裡（副本存到 OPFS）【沒驗證：瀏覽器版有沒有更好的地方】 |
| `turn`、`turn_pending`、`clone_suspected_at` | 分身偵測（第 3.7 節）：`turn` 是目前那個輪替碼的雜湊；`turn_pending` 不用；`clone_suspected_at` 是看到分身的時間 | `turn` 是自己握有的目前那個碼；`turn_pending` 是已經記下、送出但還沒收到回應的下一個碼 |
| `scope` | 第一階段只能是 `all`（決定 7；第 4 節假設 A1） | 同左 |
| `joined_cut`、`joined_from` | 加入時快照的切點，以及誰是快照的來源（這一台或中心） | 同左 |
| （收到一半的包） | 不在這張表：在第 6 批的 `sync_inbox`（第 2.10 節） | 同左 |
| `last_success_at`、`last_attempt_at` | 中心收到這台最後一次成功的推／拉 | 裝置最後一次成功的交換 |
| `last_refusal_code`、`last_refusal_at` | 最後一次拒絕的代碼 | 同左 |
| `last_peer_have` | 只用來顯示「落後多少」，**不拿來決定送什麼** | 同左 |
| `revoked_at` | 移除的時間；有值就一律拒絕 | — |
| `next_try_at`、`failures` | — | 退避用（第 2.5 節） |

**「每個來源握有到第幾號」不另存一份**：收的那一方的 `sync_origins.have` 就是唯一的答案（migration 206 第 40–47 行；`readHave` 讀它）。

### 2.4 什麼時候交換

| 觸發 | 在哪一台 | 說明 |
| --- | --- | --- |
| 開啟時 | 裝置 | 桌面版啟動、後端可用之後馬上一次 |
| 寫入之後 | 裝置 | 本機提交之後 5 秒內沒有新寫入就推一次（去抖動）；一直在打字時至少每 30 秒一次【推論：數字是建議，第 9 批量】 |
| 定時 | 裝置 | 開著時每 2 分鐘拉一次（中心有手機寫的新東西時，裝置只能靠拉才知道） |
| 網路回來 | 裝置 | 瀏覽器版用 `online` 事件；桌面版用失敗後的退避重試 |
| 關掉之前 | 桌面版 | 在既有的 `before-quit` 掛鉤（`packages/desktop/src/main.mjs:68-72`）推一次，最多等 3 秒；沒推完也不丟東西（本機已寫，下次開啟先送） |
| 手動 | 裝置與手機 | 「我的裝置」的「現在同步」；手機上按的是「請這台裝置下次開啟時同步」——手機叫不醒裝置，畫面照實說 |

排程放在裝置自己的後端：`backgroundJobs.ts` 的 `startPeriodicJob`（「唯一排定週期工作的地方」，`packages/backend/src/backgroundJobs.ts:1-16`）。桌面版與瀏覽器版跑的是同一份後端，所以一份排程程式兩邊都用。中心沒有新的排程。

不做的：中心推通知給裝置、長連線。之後要更即時，可以加一條「有新東西再回答」的長輪詢（`GET /api/peer/wait`，30 秒），仍是裝置打出去；不在第一階段。

### 2.5 重試、退避、拒絕

| 情況 | 做法 |
| --- | --- |
| 連不上、逾時、5xx | 退避：30 秒、1、2、4、8 分鐘，上限 30 分鐘；成功一次就歸零。半途斷掉的那一段整段作廢（`bundleOf` 缺頁就拒：`spine/stampedBundle.ts:167`；一段一個交易），下一次從 `partial` 記的地方接著來（第 2.10 節） |
| 時鐘差太多（`stamp_clock_ahead`，任一方向） | 裝置**先**比自己的時鐘和 `GET /api/peer/have` 回的中心時鐘：差超過 5 分鐘就不送也不拉，畫面說「這台電腦和伺服器的時間差了約 N 分鐘」並顯示伺服器的時間（不猜是誰錯；VPS 通常有自動校時【推論】）。**慢的那台**收什麼都被拒（中心一直在寫），等是等不到的，只能校正；**快的那台**寫出的標記被中心拒，校正後還要等到真實時間追上它存下的時鐘（存下的時鐘只取大：合併核心 README「收不進去」一節，`stampedBundle.integration`「a clock that was 30 minutes ahead and is set right again」）。超過 1 天的才是節點重新取號的事（還沒做） |
| `merge_not_open`、`bundle_sender_joining`、`peer_busy` | 另一邊正在加入，或正在收一包分段的推：1 分鐘後再試 |
| `bundle_gap` | 起點接不上，要改拿快照＝重新加入（第 3.5 節：清空、換新的節點編號、再加入）。不自動做，畫面請業主決定；這台沒送出的寫入先匯出 |
| `bundle_unknown_sender`、401、`peer_revoked` | 這台被移除了：停止排程，畫面說「這台已從你的裝置移除」 |
| `peer_hub_changed`、`peer_hub_restored` | 中心換了節點編號或被還原：停止，走第 3.6 節的狀態機 |
| `peer_clone_suspected` | 有兩份同一台的副本（第 3.7 節）：兩份都停，畫面請業主選 |
| `bundle_stamp_clash`、`bundle_sender_restored`、`bundle_own_origin_ahead` | 有一台被還原或被複製：停止排程，不自動重試；出口是節點重新取號（[node-rebase](node-rebase-2026-11-16.md)，還沒做），第一階段畫面只說「需要處理」並保留雙方資料 |
| `bundle_data_shape` | 版本不同：停止，畫面說哪一台要更新 |
| `bundle_malformed`、`bundle_scope`、`bundle_unique_clash`、其他 | 停止，畫面說「收不下對方送來的內容」；記錄代碼給除錯，不顯示 |
| 第 4 節的假設不成立（`peer_assumption_*`） | 停止，畫面說原因；**假設恢復成立時自動接著交換**（例如第二個人被移除之後），從當時的 `have` 接著來，停下期間雙方寫的照常合併 |

所有拒絕在畫面上只有一句白話（第 5 節的表）；代碼只進 `sync_peers.last_refusal_code` 與紀錄，文字走 `lib/serverErrors.ts`（不認得的代碼顯示通用訊息），不顯示 `detail`（AGENTS.md「使用者介面文字」）。

### 2.6 兩邊在分開時都寫了

不需要新規則：這是合併核心（`mergeUnit` 與 `rules/`）的工作。兩台改同一處、互不知情時兩個值都留著（`sync_stamp_heads`），顯示標記較大的那個。**人今天看不到輸的那個**（README 第 194 行）——第 4 節第 4 項必修。

### 2.7 要新加的薄層、不能加的東西

**要新加**：

1. `sync_peers` 表（migration；`syncClasses.json` 登記為 `node-local`）＋配對請求表 `sync_peer_requests`（10 分鐘到期）。
2. `services/peerExchange.ts`（裝置端：問、拉、收、推、記錄、退避）與 `services/peerAdmission.ts`（中心端：配對、發憑證、移除、假設檢查、分身偵測）。
3. `routes/peer.ts`（第 3.8 節的表），薄路由，每條一個服務呼叫。
4. 憑證解析：在 `app.ts` 的 bearer 解析（`app.ts:221-223`：先 agent token、再臨時工作階段）旁邊解析第三種，但結果**不是 `ActorCtx`**：是一個只有 `peerNode` 與工作區的 `PeerCtx`，放在另一個 context 欄位。`c.get("actor")` 對這種請求是 null，所以任何一般路由一律 401——限制由型別擋，不是只靠路徑前綴（`app.ts:258` 那種）。
   `/api/peer/*` 的服務在**讀包的那個唯讀快照裡**讀出工作區擁有者的 `ActorCtx`（`spine/currentActor.ts` 的同一個規則），用它呼叫 `readChangeBundle`；所以 `requirePerson`（`spine/authority.ts:215`）看到的是業主本人，憑證本身永遠不是人。
5. 快照的「門」換成可以二選一：今天 `exportSnapshotStream` 一定要花一張新鮮確認的票（`services/stampedSnapshotStream.ts:67-76`）；裝置加入時改用「這台裝置的加入額度」（配對確認時發、用一次就沒）。**同一個串流函式**，只換門，不另寫第二條匯出。
6. 新鮮確認多一個用途 `admit_node`（`FRESH_PROOF_PURPOSES`，`services/freshProof.ts:50`；檔頭第 9–10 行就是這樣說的）。
7. `pair/request`、`pair/collect` 加進 `PUBLIC_PATHS`（`app.ts:210`），其餘 `/api/peer/*` 要 `PeerCtx`。

**不能加**：第二條合併路徑；繞過 `applyChangeBundle`／`receiveChangeBundle`（第 6 批的分段收包，同一套檢查與合併）的收件入口（例如逐筆 `mergeUnitsIntoWorkspace`：那是單筆用的，`stampedImport.ts:517-522`）；把 `have` 另存一份當真；伺服器主動連裝置；任何外部服務；讓裝置憑證成為任何路由的 `actor`。

### 2.8 （原版的「中心還原後在手機重新確認」已撤回，見第 3.6 節）

### 2.9 留給歷史複製的介面（不設計歷史本身）

- 交換的每一步都帶 `layer`：今天的快照頁已有 `layer: "rows" | "history" | "blobs"`（`services/stampedSnapshot.ts:50`），修改包是 `layer: "changes"`（`spine/stampedBundle.ts:113`）。`/api/peer/pull`、`/push` 接受 `layer` 參數，第一階段只接受修改包那一層，其他回 `422 peer_layer_not_done`。
- 歷史那一層用**同一把憑證、同一列 `sync_peers`、同一個排程、同一套退避、同一種分段**；它自己的「握有到哪裡」由那份提案定，放在逐標籤的 `have` 裡它自己的鍵。
- 一次交換的順序：先修改包、再歷史、再附件；後面的層失敗不讓前面的層算失敗，畫面分開說（「筆記已同步，版本歷史還沒」）。

### 2.10 包要有上界（分段）

**為什麼**：今天一包沒有上界（`readBundlePages` 讀完所有變動，`spine/stampedBundle.ts:90`），收是一個交易（`stampedImport.ts:620`）。PGlite 只有一條連線（`dbPglite.ts:6-10`），排隊 10 秒就失敗（`db.ts:93`）：大量匯入之後的第一次交換，桌面版的每一次存檔都會在收包期間失敗；在中心，事件鎖（`withEventTransaction`）擋住手機的存檔。

**要成立的性質**（第 2 輪審查第 2 點）：**收的一方在套用第 1 段之前，已經把整包持久地握在手上，能自己做完**——不再需要寄的那一台、也不需要再拉一次。原版「已收的段記在 `sync_peers.partial`、中斷後從那裡接著收」不成立：中心已提交第 1..k 段之後裝置死了，中心握有高於 `have[裝置]` 的裝置標記，而 `upTo` 來自 `have`（`spine/stampedBundle.ts:104`），之後任何整列送到那些標記的包都在 `stampedImport.ts:587` 被拒，包括那台裝置自己的下一次拉；重拉的切點與分組不同，段號沒有意義；`peer_busy` 會永遠擋住別台。

**做法（提議）**：讀還是一個唯讀快照、一個切點（切點的正確性靠它：`spine/stampedBundle.ts:12-17`），讀完就放開。**收**分三步：

1. **收件匣**（新的 `node-local` 表 `sync_inbox`，第 6 批建）：頁一頁一頁寫進去，每頁一個短交易；最後一行到了、`bundleOf` 檢查過（`spine/stampedBundle.ts:155-169`）、形狀檢查過（`checkBundleShape`，`stampedImport.ts:553`），才在一個交易裡把這包標成「完整」並寫下**計畫**：分段（下面）、每則筆記最後的 slug（第 2 輪第 7 點：在整包上算一次，見下）。對寄件者的回答是「收下了」（`taken: queued`），不等套用。
2. **套用**：照計畫一段一個交易，每段在同一個交易裡記「做完第幾段」；行程重開時由後端自己接著做（啟動時看收件匣），**不靠寄件者**。
3. **收尾**（最後一段之後、同一個交易）：每包一次的步驟——`expand`（`dbRows.ts:281`）、`ANALYZE`（`:439`）、`orphansOf`（`:500`）、第 2.12 節的事件與衍生資料——在**整包碰到的列**上做一次，然後才推進 `have`（`advanced`）、清掉收件匣。

分段：第一段 `workspaces`、`spaces`、`space_members`、`actors`（別的列都指向它們，它們不指向筆記）；第二段標籤筆記；其餘依「互相指向」分組（在包裡用外鍵或「跟著筆記走」連著的列：父層、筆記的錨點與段落列、屬性、位置；包裡的搬動造成的環在同一組；**同一個 slug 的交接也算連著**：一則改名離開某個 slug、另一則改名拿到它，兩則同一組），組照順序裝進每段（例如 2,000 列或 4 MB）。一個組比上限大就自己一段。

**收件匣不是空的時候**：這一台**不讀包給任何人**（它握有超過 `have` 的標記，讀出的包會被 `:587` 拒），對拉與自己的推都回 `peer_busy`；因為套用只靠本機，這段時間有上界（＝本機套用的時間），不會因為寄件者不見而永遠卡住。

**我替它找的反例與對策**：

- 子筆記在第 1 段、父層在第 3 段 → 子筆記建不起來（外鍵 `missing-ref`，`spine/stampedMerge/dbRows.ts:520-527`），之後也不會重試。對策：同一組。
- 所有筆記都指向空間 → 一個巨大的組。對策：空間先寫；指向「已在前一段寫好的列」的外鍵不算連著。
- **slug 跨段**（第 2 輪第 7 點）：`assignSlugs`（`dbRows.ts:586-603`）對資料庫裡現有的列解衝突。A 在第 1 段改名成 foo，id 較小的 B 還握著 foo、它的改名在第 3 段 → A 永遠是 `foo-<id8>`，寄件那台是 `foo`。對策：slug 在計畫時對「本機現有的列＋整包的最後狀態」算一次，各段照計畫寫；交接的兩則同一組。
- 延後檢查（#1907 的 `content_nodes_check_space`）每段 COMMIT 時跑：組內一致就過；跨組的父子關係不會在同一包裡同時改變，否則它們就是同一組。
- 4.10 的環與 #1907 的「切環之後的子女」讀資料庫裡不在包裡的列：那些列已在本機，不受分段影響；收尾在整包上再做一次推導。
- **收尾那一個交易仍和包的大小有關**（推導、事件、衍生資料在整包碰到的列上）：它是成本。第 6 批量：桌面版上收尾超過 2 秒，就要把收尾也分段，並重新證明「分段的收尾＝一次的收尾」。
- **讀那一端仍是一個快照、沒有上界**：在 PGlite 上讀一大包的期間，桌面版的存檔照樣要等。成本：桌面版讀業主最大的一次匯入超過 5 秒就要再分（每組各讀一次，切點的論證要重寫）。

證明（第 6 批）：在 PGlite 上，收一包 5 萬列期間，每 200 毫秒一次的本機存檔沒有一次失敗；**在任一段之後殺掉收的那一台、寄的那一台再也不回來**，重開後自己做完，結果與一次收完逐位元相同（標記、頭、slug、推導的空間、事件、衍生資料）；每一種分組反例各一則測試；收件匣不空時對拉回 `peer_busy`，空了就照常。

**已做**（第 6 批，PR 見第 6 節表）：`spine/stampedImport.ts` 的 `receiveChangeBundle`（開機時 `resumeChangeBundles`，`server.ts`）、收件匣與計畫在 `spine/stampedInbox.ts`、migration 228 `sync_inbox`（`node-local`）。和上面寫的不同的地方：

- **slug 不在計畫時另算一次**：交接 slug 的筆記（一則在這台離開它的 slug——改名、搬走、丟進垃圾桶、永久刪除；搬走時連同它底下的筆記——另一則想要它）放進同一組；只是想要同一個 slug 的新筆記不綁（4a 的 `settleSlugs` 讓「名字」輸的一方拿 `-<id8>`，哪個順序都一樣），所以每一個 slug 的決定都在同一段裡、由和一次收完同一條規則（4a 起是 `spine/noteSlugs.ts` `settleSlugs`）做。理由：不寫第二套 slug 規則；證明是「slug 跨段」那則測試（把分組拿掉它就變紅）。
- **指向別列不再一律「連著」**：只有同一列的項目、跟著筆記走的列（錨點、段落列）與它的筆記、交接 slug 的筆記、互相指向的組（搬動造成的環）是同一組；其他指向（子筆記指父層、屬性與標籤指筆記、筆記指空間與標籤）只是**順序**：被指的那組放在同一段或更前面的段。所以一棵新建的子樹、一個空間的幾千則、一個標籤底下的幾千則都不是一個交易。空間與標籤不必另排「第一段、第二段」，順序自己就把它們放在前面。
- **收尾不在整包上再做一次**：`expand`、`ANALYZE`、`orphansOf`、推導空間與 slug 都在每一段（對那一段的整組）裡做，和一次收完的結果逐位元相同（測試比對）；收尾那個交易只推進 `have`、讓時鐘跟上、清空收件匣，語句數和包的大小無關（量到 14 個）。所以「收尾超過 2 秒就要分段」不會發生。
- **4a 的衍生在每一段裡做，不在收尾**（4a 合併後補）：連結、段落列的顯示、垃圾桶與永久刪除的清理、型別、網站、成員 epoch（`services/receivedDerivation.ts` 的 `before`／`after`）和那一段的列在同一個交易裡、經同一個接縫（`stampedImport.ts` `mergeBundleItems`，一次收完也走它）。所以每一段只衍生一次、跟著那一段一起提交或一起回滾；任何已提交的狀態裡，收進來的列都已有它的衍生資料，使用者或別的請求在段與段之間讀到的不會是「列換了、連結或網站還是舊的」（網站下架也不會被拖到收尾）；行程在段之間死了，也沒有「還沒衍生」的東西要記。跨段的連結：第 1 段的筆記指向第 3 段才建的筆記時，第 1 段先衍生成指向不存在的名字，第 3 段建出目標時 `relinkTarget`（本機寫入用的同一個）把指向它的連結接上，結果和一次收完相同（`stampedInbox.integration.test.ts`「a link to a note of a later segment」，同一則也查每一段的衍生沒有寫任何單位，即 4a 的 P1）。代價：成員 epoch 可能多跳幾次（客戶端多核對幾次，不影響結果）。slug 照 4a 的 `settleSlugs`：讓出的筆記拿第一個沒人用的 `-2`、`-3`，所以 `foo-2` 這類 slug 在有筆記叫 `foo` 時和 `foo` 同一組。
- **兩份修改先到，合併用的底稿後到**（2026-12-19）。裝置已收齊兩個版本時，重送不會改動版本，也不會產生收件事件。整包與分段都在 `takeBundleHistory` 把收到的底稿連回筆記後，呼叫 `receivedDerivation.afterBases`。只重算仍待判斷的筆記，合併結果確定後沿用 `deriveShownText` 更新連結、段落顯示、錨點索引與同一行的重複任務。這些都是這台裝置的檢視，不另存一版，不觸發備份。顯示文字確實改變時才通知原本接收同步的內容處理流程，更新附件認領、語意索引和網站空文下架。沒有再收到需要的底稿時，仍保留原本的待判斷狀態。整包與分段各重送兩次的驗證在 `noteConflictsShown.integration.test.ts`。
- **收件匣卡住時**（第 1 輪審查第 2 點）：一段沒有代碼地失敗（連線斷了、鎖等太久、資料庫自己的錯）算一次，標頭記下次數；開機時與伺服器跑著時每五分鐘（`server.ts` 的週期工作）各再試一次；第五次之後放棄：收件匣清空，留一列 `outcome`，裡面有一句白話（給之後「我的裝置」畫面讀），這台馬上又能收包、讀包給別台。有代碼的拒絕（含 4a 的衍生失敗、`derivation.before` 現在也包在 `deriving` 裡）立刻放棄，一樣留那一句。
- **連結指向的筆記先收**（第 1 輪審查第 3 點）：內文帶 `[[…]]` 的筆記排在包裡被它的連結指到的筆記（依標題或 slug，和 `wikilinkEdges.ts` 比對的規則相同）之後，所以它的連結是在那些筆記改名、丟進垃圾桶、還原、新建之後才算，和一次收完相同（隨機內文帶連結、標籤、任務行的測試；拿掉這條順序它就紅）。屬性比它的標籤成員資格晚到另一段時，屬性的型別也照算（`receivedDerivation.ts` 對收進來的屬性的筆記也跑 `retypeGoverned`，一次收完的結果不變）。
- **兩段之間的本機存檔**（第 6 點）：計畫寫完時這台的時鐘就跟上包裡最高的讀數（不再等收尾），所以兩段之間存的東西蓋的標記在包裡每一筆之後，和「收完之後才存」一樣贏；測試在兩段之間改名，這台的改名贏、兩台交換後相同。
- **計畫到一半被殺**（第 4 點）：計畫的第一個交易在標頭寫一個記號，之後計畫的每一筆寫入都在標頭的鎖下比對記號（第二個執行者會讓第一個停下）；重新計畫時先刪掉舊計畫的所有段。
- **收件匣存了什麼、備份與還原**（第 8 點）：頁在任何檢查之前原樣存下，所以每頁至多 8 MB、一包至多 512 MB（`bundle_too_large`；單獨一個單位就超過一頁時切成幾頁，接回去才看：`spine/bundlePieces.ts`），之後的路由（第 9 批）要先做接納與請求大小上限（第 9 批收尾已做：`push` 先查裝置、本體至多 `PEER_PUSH_MAX_BYTES`，見第 6 節第 9 列）；計畫寫完之前頁與段會同時在（之後頁就刪掉）。整個資料庫的備份帶著它；標頭記著計畫時的節點編號，還原成新編號的資料庫開機時放棄那個收件匣（`inbox_node_changed`），不接著收。
- **拒收：做了選項 A；信任界線 2026-11-24 放寬**（第 1 輪獨立審查第 1 點）：形狀、寄件者、缺口、時鐘，以及每一段的列的合併檢查（`checkMergedRows`，即 `checkReceived`）在計畫時就查完。只有寫的時候才會出現的拒絕（`storeMergedRows` 裡沒宣告的唯一鍵 23505、CHECK、`deriveNoteSpaces`、`expandTouched` 的 OD215、`checkDeferredNow` 的延後檢查、4a 的 `bundle_derivation_failed`），在第一段寫入之前由**試跑**找：每一段單獨收一次再回滾，每次試跑握事件鎖的時間和那一段一樣（同一個上界），總時間約多一倍（數字在 PR #1987）。不倚靠前面一段的段在試跑被拒，整包就被拒、什麼都不留；倚靠前面一段的段，試跑不算數、不誤拒。試跑也看不到、仍會留下前面幾段的四種情形，以及留下的狀態滿足的四個性質，列在 [stampedMerge README](../../../packages/backend/src/spine/stampedMerge/README.md)「接上傳輸前必須完成」。[信任界線](../../decisions/sync-trust-line.md)允許分段收時留下「各自通過全部檢查的段」，條件是那四個性質（擁有者 2026-11-24 同意）。
- **頁沒收齊時行程死了**：開機時整包放棄（還沒收任何東西），寄件那台下次重送。收件匣有東西時另一包的頁一樣回 `peer_busy`。
- **一段的大小**：100 列或 1 MB（原寫「例如 2,000 列或 4 MB」）。量到 PGlite 上一則筆記連同 4a 的衍生約 17 毫秒，2,000 列一段會擋住存檔半分鐘以上，超過 PGlite 排隊的 10 秒。
- **還沒做**：「收 5 萬列期間每 200 毫秒存檔一次都不失敗」這則同時寫入的測試沒寫（兩個資料庫的測試工具一次只跑一台，同一台上無法一邊收一邊存）；改以「最大的交易有多少語句」證明上界。瀏覽器版開機不會接著做（瀏覽器版當節點是第 11 批）。
- **量到的數字**（PGlite，含 4a 的衍生；收件那台是業主的大小：1,000 則筆記各帶一個屬性與一個標籤、3,500 個版本；`stampedInboxScale.integration.test.ts` 印出）：

  | 包 | 一次收完：那一個交易 | 分段：段數；最大的交易；最久的交易 | 收尾 |
  | --- | --- | --- | --- |
  | 1,000 則新筆記（3,000 列，第 5 項） | 14.9 秒、24,146 個語句 | 30 段；1,656 個語句；1.5 秒 | 14 個語句、6 毫秒 |
  | 5,000 則新筆記（15,000 列） | 83.9 秒、120,380 個語句 | 150 段；1,656 個語句；1.6 秒 | 14 個語句、6 毫秒 |
  | 一個資料夾底下 1,000 則新筆記（3,001 列） | 18.7–20.6 秒、26,160 個語句 | 31 段；1,858 個語句；2.0–2.1 秒 | 14 個語句 |
  | 那個資料夾搬到別的空間（1 列，第 21 項） | 5.8–6.0 秒、10,201 個語句 | 1 段；10,193 個語句；5.5–5.8 秒 | 14 個語句 |
  | 永久刪除 1,000 則（3,000 列，第 6 項） | 12.5 秒、17,060 個語句 | 30 段；741 個語句；1.3 秒 | 14 個語句 |
  | 永久刪除 5,000 則（15,000 列） | 56.5 秒、85,060 個語句 | 150 段；741 個語句；1.1 秒 | 14 個語句 |

  上表是加試跑之前量的。2026-12-01 併入 main 之後再量一次（PGlite，同一個測試）：新筆記最大的一段 1,560 個語句、永久刪除 850 個，1,000 與 5,000 則時相同；那個資料夾搬到別的空間是一組，3,122 個語句（每則約 3.1 個：跟著上層換空間的筆記不再算成新建，收進來的事件只拿一次鎖），測試的上限是每則 4 個。2026-12-13（第 21 項）搬動後的連結改成整批之後：1,129 個語句，上限改為每則 2 個。

  分段的總時間和一次收完差不多（−10% 到 +31%：計畫每頁讀一次、每段檢查一次、寫一次）。第 21 項：搬動的那一列是一組、不能分；4a 之後這一列的交易是 1 萬個語句（每則的 slug 與搬動後的連結），PGlite 上 5.5–6 秒，改成整批仍是必修（這批沒做，見第 4 節第 21 項）。

### 2.11 快照帶、包不帶的 9 張表

`CARRIED_LABELS` 是 `UNIT_SOURCES` 加 JSON 鍵（`spine/stampedMerge/dbUnits.ts:233`）。`spine/snapshotTables.json` 帶的表裡，**不在** `UNIT_SOURCES` 的有 9 張：

每張表要宣告它的單位、合併規則、自然鍵、收件檢查（第 2 輪審查第 8 點）。下表是提議，第 5 批定案：

| 表 | 今天的分類（`spine/syncClasses.json`） | 不帶的話，人看到什麼 | 提議：單位／合併／自然鍵／收件檢查 |
| --- | --- | --- | --- |
| `actors` | `separate`，「identity: only changed on the main server」（`:276-281`），快照帶 `identity` | 加入之後在中心建的 AI 操作者，它的 `space_members` 列（`actor_id` NOT NULL：`db/migrations/093_spaces.sql:47`）到裝置永遠建不出來（`missing-ref`，`dbRows.ts:520-527`） | **只由中心寫**（照它的分類）：裝置上建、改操作者一律拒絕；中心的寫入照一般單位（每欄一個）走包；鍵＝id；收件檢查：`type` 只能是人或 AI，永遠不是臨時工作階段（`neverLeaves`，同檔 `:280`），快照帶的那幾欄以外不收 |
| `review_states` | `stamped`，「per (card, person)」，`genesis`（`:79-82`） | 在手機複習，桌面版的進度永遠停在加入那一刻 | **整列一個單位**：一次複習是一次寫入；逐欄合併會把同一張卡的兩次複習混成沒有人做過的狀態【推論】；兩台各複習一次＝兩個頭、人看得到；鍵＝(卡, 人)；檢查：數值範圍 |
| `actor_prefs` | `stamped`，「per key」（`:84-87`） | 在一台改的設定另一台看不到 | 每個鍵一個單位；鍵＝(人, 鍵)；檢查：值的大小上限 |
| `focus_sessions` | `stamped`，「whole row」（`:74-77`） | 兩台的專注紀錄不同 | 整列一個單位；鍵＝id；兩個進行中的專注由既有的 `rules/focus.ts`（4.4）處理 |
| `rss_seen` | `stamped`（`:88` 起） | 一台讀過、另一台還是未讀 | **已做**（migration 253）：鍵改成（訂閱, 人, guid），一列一個單位 `seen`，兩台矛盾時較晚的贏、不留衝突；存法的比較見 [rss-seen-sync-2026-12-03.md](rss-seen-sync-2026-12-03.md)。共用已讀（`shared_seen`）還不同步 |
| `rss_staging` | `derived`，「articles can be fetched again」（`:164-167`） | — | **不帶**：它是衍生的，每台自己抓（只讀的 GET）；讀過的記號靠 `rss_seen` 共用。把文章收成筆記的那一步是會被複製的寫入，只在值班節點做（第 2.13 節）【沒驗證：訂閱模組還有哪些步驟寫會被複製的列】 |
| `block_link_bindings` | `stamped`，「per (note, link text)」，`genesis`（`:69-72`） | 一台改了對應，另一台的連結還指著舊的 | 要先回答錨點提案 5.3 第 4 題（README 第 289 行）；回答之前**不打開**交換（第 8 節第 10 題） |
| `ai_edit_suggestions` | `stamped`，「each decision」（`:130-133`） | 在一台的建議另一台看不到，也不能在那裡接受 | 每個決定一個單位（狀態、誰決定）；鍵＝id |
| `ai_edit_suggestion_items` | `snapshot: rows`（`:134-135`） | 同上 | 建立後不變：只有 `*`；鍵＝id |

**必須在第一台加入之前接上**（第 2 輪審查第 3 點）。這幾張表今天沒有觸發器，快照帶的是起始標記（`syncClasses.json` 的 `snapshot: "genesis"`；`syncClasses.ts:20`）；接上時每台各自跑一次起始標記（migration 215 第 576–577 行的 `sync_genesis_pass`），而起始標記從不跟著包走（`spine/stampedBundle.ts:125` 的 `s.origin <> 'genesis'`）。所以「加入之後、接上之前」在任何一台寫的列，接上之後兩台**無聲地不同，或永遠到不了**——就是第 4 節第 15 項，每張表一次。逐標籤進度救不了這件事（原版第 2.2 節說「補一張表只重送那一張表」：撤回）。
**機器檢查 A6**：中心對加入（`GET /api/peer/snapshot`）與交換都先問「快照帶的每一張表，要嘛在 `CARRIED_LABELS` 裡，要嘛在一份寫明理由的『衍生、不帶』清單裡」；不是就拒絕 `peer_assumption_tables`。守門測試比對同一件事。

**之後再加的標籤：那個標籤的整份對齊**（另一條路，只在必須時用）：

1. 每台各自接上觸發器、各跑一次起始標記（和今天一樣）；在 `sync_labels`（`node-local`）記「這個標籤哪一天在這台接上」。
2. 中心對那個標籤做一次**包含起始標記**的交換（只這一個標籤、只這一次，例外於 `:125`）；兩台同一列的起始標記內容相同＝不是衝突，不同＝兩個都留成衝突（合併核心 README 第 2 條規則），人看得到、自己選。
3. 做完之後那個標籤照一般的逐標籤進度走；A3 對那個標籤從「對齊完成」那一刻算起。
已知的後果：一列在一台被刪掉、在另一台還在（刪的那台沒有觸發器、沒有墓碑），對齊後**又出現**。資料不會無聲消失，但刪掉的東西可能回來；畫面在對齊後列出「這張表在另一台多出來的列」。所以預設是走上面那條（第一台加入之前就接好），這一節只給第 8 節第 10 題答「否」或之後新功能的表用。

**整份對齊做了什麼**（PR「feat/transport-n3-label-realign」，migration 302，資料形狀 37；和上面三步不同的地方）：

- **誰要對齊、對齊哪個標籤由中心決定，不用 `sync_labels` 記接上的日期**：中心對每台裝置記著它加入時的快照帶了哪些標籤（`sync_peers.served_labels`，migration 299）。這一版帶、那份清單沒有的標籤，就是那台裝置要對齊的。所以「哪一天接上」用不到；`sync_labels`（`node-local`）改記「收過哪個標籤的整份、跟哪一台、什麼時候」與「對方有、這台原本沒有的列」，也就是畫面要列的那份清單。
- **一次交換裡兩個方向各一包**：中心給這台裝置的拉，把要對齊的標籤整份讀出來（含只有起始標記的列：`spine/stampedBundle.ts` `readBundlePages` 的 `realign`），包頭寫 `realign`。裝置收下之後，推的那一包也把同一個標籤整份送回去。中心收下推的那一包，才把標籤加進那台的 `served_labels`。之後那個標籤就是一般的逐標籤進度，A3 也從這時起問它（裝置的進度在對齊那次拉的時候已經到中心的切點，不低於加入的切點）。推的包帶了中心沒要求的標籤會被拒（`peer_realign_unasked`）。中途失敗什麼都不記，下一次交換再對齊一次；收兩次不多存任何東西。
- **新標籤不會被拒，也不是整份重送**：A3 只問 `served_labels` 裡的標籤，新標籤不在裡面；拉的那一包只有要對齊的標籤是整份，其他標籤照舊只送對方沒有的。
- **合併核心的修正**（`stampedMerge/rows.ts` `valuesOf`）：兩台各自給一列起始標記時，`*` 的起始標記在兩台相同，欄位的值跟著各自的 `*`。原本資料庫那一端只拿送來的那一邊的值，**不同的起始值會被靜靜蓋掉**（測試在修之前失敗：留下的頭是 0 個，不是 1 個）。現在兩邊的起始值各算一個頭：相同是同一個頭，不同兩個都留成衝突（README「一個單位怎麼合」的規則）。從起始建立的列只有一個起始值時，和寄件那台一樣不另存欄位標記（`heldOnlyByCreation`）。
- **畫面還沒有**：每台列出的「多出來的列」記在自己的 `sync_labels`，但還沒有讀它的路由或畫面（「我的裝置」頁沒有顯示）。第一階段沒有任何標籤會在裝置加入之後才接上，所以這份清單現在一定是空的；之後真的新加表的那一批要把它接到畫面上。
- **證明**：測試專用的假標籤（`spine/lateTestLabel.ts`，只有變數 `ONDEN_TEST_LATE_LABEL=two-node-realign-test` 時才加進 `UNIT_SOURCES`）。同一個行程的兩個資料庫（`test/labelRealign.integration.test.ts`）：都沒動、接上之後一邊改、接上之前兩邊就不同、接上之後兩邊改得不同、兩邊各多一列，一次交換後兩台逐位元相同；下一次交換不送整份、不存任何東西；反向對照（不對齊時多的列到不了、不同的值各自留著）；推了沒被要求的標籤被拒、中心不變；包頭沒寫 `realign` 或寫了不帶的標籤在門口被拒。兩個真行程（`test/labelRealignTwoProcess.integration.test.ts`，中心真 Postgres 與 PGlite 各跑一次，裝置是桌面版的 PGlite）：先用沒有那個標籤的版本配對、加入、交換，再兩邊停掉、用帶那個標籤的版本重開（開機時各自接上、給起始標記），一次「現在同步」之後兩台的列、標記、頭相同，各自列出對方多的那一列，中心的 `served_labels` 有了它。
- **中心從這台裝置重建的配對（第 3.6 節路甲）**：那台裝置沒有拿快照，加入切點是 0；原本 `served_labels` 寫成空（null），讀的一方把空讀成「中心現在帶的每一個標籤」，之後新加的標籤就永遠不會對齊。現在加入時寫成中心那一刻帶的標籤（`services/peerAdmission.ts` `confirmPairing`），之後新加的標籤照樣對齊（測試「a device the centre was rebuilt from」，修前失敗：讀到的是 null）。302 之前用這條路加入的那一列仍是空的：那種裝置在之後新加標籤時不會對齊，要重新配對。
- **299 之前加入、`served_labels` 是空、切點大於 0 的裝置**：之後新加標籤時 A3 會要求它重新加入（`peer_assumption_full_resend`），這是 299 寫好的「寧可拒絕」，不是這一批造成的。
- **「多出來的列」清單只給人看，還不精確**：收包之前算、收完之後只留這台真的有的列；收包已提交、清單還沒寫進去時行程停掉，下一次就不會再列出那些列。接畫面的那一批要把它放進收包最後一個交易。
- **資料形狀的號碼**：這一批用 37；#1988 用 38。哪一張先合都不用改號；若 #1988 先合，這一張合進去時要改成 39（每次改形狀拿下一個號）。
- **「一邊動」分兩種**：接上**之後**一邊改，是一筆真的寫入，看過自己那份起始值；另一台的起始值相同就被它蓋過，不是衝突。接上**之前**就改了的，起始標記分不出誰改過，和「兩邊不同」一樣留成衝突，人自己選。

### 2.12 收進來的修改要看得到（2b-2b）

**今天**：`applyChangeBundle` 不寫領域事件、不更新衍生資料（`spine/stampedImport.ts:616`）；`stampedBundle.integration.test.ts:597-603` 用 `it.fails` 釘住：`[[連結]]` 的索引、段落引用、領域事件都不在收件那台出現。而 `/api/sync` 只從 `domain_events` 找變動（`services/sync/delta.ts:94-101`），所以桌面版推上來的修改，手機鏡像永遠看不到；桌面版拉下來的，自己的畫面、搜尋、連結也是舊的。

**要交出的性質**：收一包之後，每一個讀者——`/api/sync` 的用戶端、這台自己的畫面、搜尋、`[[連結]]` 與段落引用、樹與清單——看到的，和「同樣的寫入在這台本機做」一樣；而且**收包不產生任何帶標記的寫入**。

**不能整串重跑本機的那條路**（第 2 輪審查第 1 點）：一次內文寫入之後的 `applyBodyChange`（`services/bodySideEffects.ts:60-93`）把衍生的工作和**會被複製的寫入**交錯在一起。情境：桌面版離線加一行 `- [ ] milk` 推上去；中心若重跑整串，`syncBlockNodes` → `syncBlockTasks` 會用 `randomUUID` 再鑄一個任務（`modules/tasks/blockTasks.ts:71-75`），錨點與段落列也會以中心的來源再蓋一次標記 → 兩個任務、`block_nodes` 的任務唯一鍵重複，然後兩邊來回。

第 3 輪審查把這一節拆成三批：**4a 衍生**、**4b 事件**、**4c 跨單位的關係**（第 2.14 節，另一頁設計）。下面是 4a 與 4b 要成立的性質。行號是 `origin/main` 3c64672（已含 #1907）。

#### 2.12.1 從內文寫出的屬性：規則（4a 之前要定）

原版分割表說「dispatcher 屬性：複製，不重做」：**錯**（第 3 輪第 1 點）。存檔之後那一串（`bodySideEffects.ts:85-92` → `services/nodes.ts:174`、`:203`）寫的屬性，來源是 `markdown`／`frontmatter`，不是 `dispatcher`；觸發器只替 `ui`、`explicit`、`dispatcher` 蓋標記（`services/attributeChange.ts:108` 的 `STAMPED_SOURCES`），包也只帶這三種（`spine/stampedMerge/dbUnits.ts:172` 的 `where`）。所以桌面版存了 `due:: 2026-12-01` 或 frontmatter 的 `aliases: [X]`，中心拿到內文、沒有屬性：依 `due` 篩的檢視兩台不同，`[[X]]` 的反向連結永遠解不出來（`services/wikilinkEdges.ts:42-56` 讀 `aliases`）。
收包時重新衍生救不了：衍生是**只加不減**的（`nodes.ts:125-135` 的檔頭：「Markdown represents additions…」），結果取決於內文的歷史（A 先存有 `due::` 的 v1、再存沒有的 v2，A 留著 `due`；只收到 v2 的 B 沒有）。

| | (a) 這些屬性是「目前內文的純函數」 | (b) 這兩種來源也蓋標記、跟著包走（採用，建議） |
| --- | --- | --- |
| 單機行為 | **改變**：把 `due::` 從內文拿掉，屬性就消失（今天會留著）。這是產品決定（第 8 節第 12 題） | 不變 |
| 多一種東西 | 每台各自重算，沒有新單位 | `STAMPED_SOURCES` 與 `dbUnits.ts` 的 `where` 多兩種來源；既有的列在第一台加入之前蓋起始標記（A6 同一關） |
| 反例：審查的 v1／v2 | 成立（兩台都從 v2 算：都沒有 `due`） | 成立：v1 寫 `due` 的那一筆寫入跟著包走，兩台都有 `due` |
| 反例：兩台並行，一台用畫面設 `due`（`explicit`），另一台沒看過它就在內文寫 `due::` | 內文那台的值是衍生的，不和 `explicit` 爭；但兩台算出的結果要等內文合併完才一樣 | 兩筆寫入互不知情 → 兩個頭都留，人看得到（核心的一般規則）；**看過** `explicit` 的那台本機照優先序不寫（`nodes.ts` 檔頭的 precedence rule），所以不會悄悄蓋掉 |
| 反例：兩邊的內文被逐行合成一份沒人寫過的文字（`mergeBody`） | 從合成的文字算出，可能出現兩邊都沒寫過的屬性組合 | 每一邊的屬性寫入各自跟著走，收包不從合成的文字再算；合成文字裡有 `due::` 那一行時，那一行的作者那一筆屬性寫入也在 |
| `aliases` 與連結 | 收包時先算屬性、再算連結 | 收包的**收尾**（第 2.10 節第 3 步）先寫完所有列（含合併好的 `aliases`），再跑連結的重算，所以連結讀到的是合併後的屬性 |

採用 (b)：單機行為不變，而且結果只取決於寫入的集合，不取決於內文的歷史。`derived` 來源（`_block_autotag`，`services/blockNodes.ts:266`；以及 `_import_path` 等，見 4b）另外處理，見下表。

#### 2.12.2 分割表（第 3 輪第 3 點補齊）

| 本機一次寫入做的事 | 分類 | 收包時 |
| --- | --- | --- |
| `assertNoteSize`（`bodySideEffects.ts:64`） | 檢查 | 收件檢查已做（第 4 節第 3 項） |
| `syncWikilinkEdges`（:65）：自動的連結邊與 `note_link_index` | **衍生**（`node_edges` 只有手做的邊會被複製：`syncClasses.json:20-24`；`note_link_index` 是 `derived`） | 重算（在收尾、所有列寫完之後） |
| `relinkTarget`（:66） | 衍生（只寫邊） | 重算，觸發條件見 2.12.3 |
| `moveAnchorsForBodyChange`、`adoptAnchorsInto`、`anchorExcerpts`（:69-76） | **複製**（錨點列與錨點單位：migration 215） | **絕不重做**（README 第 289 行：用那個版本自己的錨點） |
| `syncBlockNodes`（:77）裡的：`takeBackStrandedAnchors`（`blockNodes.ts:64`）、`insertAnchor`（:91，鑄 id）、列的 INSERT（:137）、`setTags` 進 `block_node_tags`（:141、:165）、清 `detached`（:155）、`dropUnusedAutoTags` → `trashNode`（:185）、`review.markCards`／`unmarkCardsWord`（:191-192，`function_refs`）、建標籤（:262） | **複製** | 絕不重做 |
| `syncBlockNodes` 裡 `:162` 的 UPDATE（`label`、`text_cache`、`kind`、父層、`hidden_at`） | **衍生**（README：「是內文與錨點的純函式，不是單位」） | 重算——從 `syncBlockNodes` 抽出這一段共用；**在 `expandAnchorUnits` 之後跑** |
| `_block_autotag`（`blockNodes.ts:266`，來源 `derived`） | 衍生（`block_node_tags` 的純函數） | 重算；所以各台「清孤兒標籤」看到的相同（第 3 輪第 8 點） |
| → `syncBlockTasks`（`blockTasks.ts:68-87`） | **複製** | 絕不重做；行與任務的一致性見第 2.14 節 |
| `linkBlockNodeAnchors`（:78）寫 `block_nodes.anchor_id` | **複製**（就是單位 `anchor`：`dbUnits.ts:187`；原版標的【沒驗證】由第 3 輪確認） | 絕不重做 |
| `syncNoteBlockRefs`（:79） | 衍生（`note_block_refs` 是 `derived`） | 重算 |
| `enqueueBackup`、`nodeContentCommitted`（:80-81） | 這台自己的 | 照做 |
| 存檔之後的屬性（:85-92，`markdown`／`frontmatter`） | 依 2.12.1 (b)：**複製** | 絕不重做 |

**性質（4a）**：收包＋`deriveFromBody` 之後，任何 `UNIT_SOURCES` 表寫入 **0 列**（守門測試：收包前後比對每張帶標記的表）。

#### 2.12.3 內文以外的寫入，收包要重現的衍生（4a，第 3 輪第 4 點）

| 本機在哪裡做 | 什麼時候 | 收包時 |
| --- | --- | --- |
| 連結（`relinkTarget`） | 改名，**也**在新建、丟垃圾桶／還原（`services/nodeTrash.ts:489-490`）、跟著樹換空間（`services/spaces.ts:345-357`，含刪跨空間的邊）、`aliases` 變了（`services/nodeCommits.ts:27`）、`assignSlugs` 重派了 slug | 收尾時對「包裡這些單位有變的筆記」各跑一次，一個函式 |
| 型別（`retypeGoverned`） | 套／移標籤、標籤 schema 變更、標籤搬家、標籤丟垃圾桶／還原 | 帶標記的列：型別是單位，不重做；`derived` 的列：本機重算（`markdown`／`frontmatter` 在 (b) 之下已是帶標記的）——同一個函式、兩類 |
| **網站**（`modules/website/index.ts:58-70` 的模組掛鉤） | `_published`、隱藏、垃圾桶、空間對象變動時要求重建 | **必修，外洩方向**：桌面版把一頁標成不發布或丟掉，中心收包之後要照樣要求重建；否則中心繼續公開那一頁。收尾時對這些單位有變的筆記呼叫同一個掛鉤 |
| 永久刪除（`purgeRows`，`nodeTrash.ts:428-439`） | 清事件、blob、媒體、快照，寫 `NODES_PURGED`；空間與 id 在刪之前讀（`delta.ts:216-221` 要它們） | 收到 `*` 墓碑時做同一件事，用同一個函式（空間與 id 在寫回之前讀） |
| 成員 epoch（`mutate({ affectsMembership })`：`spaces.ts:279` 起、`nodeTrash.ts:415`） | 成員、空間、筆記換空間 | 收包碰到這些單位時推進（#1907 的推導已推進一部分），否則鏡像用戶端不重新對帳 |

#### 2.12.4 不是單位的筆記欄位（第 3 輪第 5 點；第 5 批，A6 之前）

`tag_color`、`node_type`、`source_type`、`presentation` 不在 `content_nodes` 的單位裡（`dbUnits.ts:169` 的 `fields`），但 `nodeUpdate.ts:279`、`tagIdentity.ts:100` 會寫：建立之後改標籤顏色、改簡報呈現、把筆記升成標籤，**永遠到不了另一台**。這和第 2.11 節的「晚接上」是同一種問題，所以 A6 擴大成：「每一張帶標記的表，**每一個有寫入者的欄位**，要嘛是單位，要嘛在寫明理由的衍生清單裡」（守門：從程式碼找寫入點，和 `carriedActorColumns.integration.test.ts` 同一種做法）。列為第 4.3 節 N11。

**已做（4b 收尾 PR，migration 254，資料形狀 13；業主 2026-12-03 選乙，issue #2301）**：`tag_color`、`node_type`、`presentation` 成為 `content_nodes` 的單位 `color`、`type`、`presentation`，建立之後的寫入跟著包走；兩台各寫同一個值不算衝突，不同的值留兩個頭（`test/noteFieldsTravel.integration.test.ts`）。屬性的 `source` 放進衍生清單，理由「來源只用來決定同一台上誰能蓋過誰，不是內容」，兩台各自被內文蓋過時結果可能不同（`spine/stampedMerge/README.md` 的已知限制）。守門併進 `test/carriedColumns.integration.test.ts`：從產品的 TypeScript（SQL 文字與查詢產生器）與資料庫裡的函式找出每一個「列建立之後的寫入」，每個欄位要嘛是單位、要嘛在寫明理由的衍生清單裡，負向對照是新加一個沒歸類的欄位就紅。和原文不同：
- **`source_type` 不成為單位，改成只在建立時寫**：產品裡沒有建立之後改它的地方（前端的存檔不送它，RSS 文章「留下」也不改它；只有 REST 的 PATCH 接受這個鍵、事件復原會寫回它），所以存檔改它回 422、重送同一個值不算改變，改過它的舊事件不能復原（`unsupported`）。
- 守門另外找到三個有寫入者、卻不是單位也不是衍生的欄位：`workspaces.home_node_id`、`workspaces.owner_actor_id`、`content_nodes.reserved_key`。這批沒改它們，寫進 README「接上傳輸前必須完成」；之後由 migration 293 收了兩個（首頁成為單位，擁有者宣告為每台自己的，盤點 A57）；認領由 migration 292 做成單位，顯示的角色由認領推導。

#### 2.12.5 收包時寫的事件（4b，第 2 輪第 6 點、第 3 輪第 6、7 點）

- **欄位 → 事件的守門**：每一個 `UNIT_SOURCES` 的欄位，對得到 `services/sync/delta.ts:181-200` 處理的一種事件，**或宣告「不經 `/api/sync`」**（`rss_*`、`external_calendars`、`actor_module_settings` 今天就沒有事件）。
- 刪手做的邊發 `EDGE_DELETED`，帶**刪之前讀的**邊 id（`delta.ts:196`）。
- 收到的內文事件帶 `body_hash` 與它的 blob（`db.ts:733-742`）；`tx_meta` 標 `received: true`，讓歷史那份提案決定版本清單要不要列它（`bodyEventSql` 今天會列）。
- 收到的手寫 `ATTRIBUTE_SET` 會被列成一個畫的版本（`services/nodeReads.ts:16-30`），需要 `value_ref` 的內容：手寫的 blob 不跟著走（`separate`），所以同樣標 `received: true`，由歷史提案處理。
- **反向（更正原版）**：原版說「復原用目前狀態、不用 `inverse_patch`」，和 `services/eventRestore/restore.ts:679-682` 相反——沒有 `inverse_patch` 的 `NODE_UPDATED` 會被當成空的反向。收包的事件帶 `NO_INVERSE_PATCH`（`services/eventLog/bodyPatch.ts:53` 的記號；`restore.ts:680` 遇到它就拒絕），所以「復原這一筆」被明確拒絕，人改用版本復原（一筆普通的新本機寫入）。
- 輸掉的寫入、沒有值的副本不發事件。
- `base_hash`：收包時明確傳；寫的那台的基底要放進內文寫入的 `meta` 才知道，不知道就記「不知道」，不退回本機上一個（`db.ts:730-742` 的預設）。
- 事件的 `actor_id` ＝ 標記的作者（`services/harness/noteSkills.ts:80-89` 用它判斷「內文是不是作者寫的」）；臨時工作階段的作者照 `carriedActorId` 記 null。
- 時間：收到的修改在日記頁與歷史清單顯示成**寫的時間**（標記的牆上時鐘），不是收到的時間；事件的 `tx_meta` 帶 `written_at`，讀者優先用它（`dayLens.ts` 與歷史清單今天用 `created_at`）。

**拿 `domain_events` 做判斷的地方，每一個改讀什麼**（4b；清單照第 3 輪第 6 點，我逐一讀過；新增的要登記在守門裡）：

| 地方 | 今天讀什麼 | 改成 |
| --- | --- | --- |
| `services/tasksStore.ts:403-409` `taskMintedNextOccurrence` | `NODE_CREATED … rolled_from` | 讀複製的狀態：下一筆的 id 是算出來的（`:411-414`），這台握有它的建立標記或墓碑＝建過 |
| `services/nodeTrash.ts:100-106` `restorePlan` 的子樹 | `deleted_by_event_id` 串起同一次刪除的事件 | 讀 `deleted` 單位：同一次刪除寫的那幾列共用寫入的標記【沒驗證：一個交易裡的寫入是否共用同一個 (來源, 序號)】；這一點和歷史提案第 5 批重疊，**由本提案 4b 做**，歷史提案沿用。**更新（2026-11-23）**：業主改派給歷史提案第 5 批做（`deletedTogether`，migration 230；一個交易的寫入確實共用一個標記，有測試）；4b 不必再做這一列 |
| `modules/importers/shared/identity.ts:28-45` | 本機的 `NODE_CREATED` 的 `tx_meta`（`import.obsidian`）與來源 `derived` 的 `_import_path` | 匯入的身分（`_import_path`、`_import_baseline`、`_import_folder_path`）改成帶標記的來源、跟著包走；不再要求本機的建立事件——否則在另一台重新匯入會整批重複 |
| `services/harness/noteSkills.ts:80-89` | 事件的 `actor_id` | 不改讀法；收包事件的 `actor_id` 是標記的作者（上面） |
| `services/patchedValue.ts:32-40` `keptText` | 這則筆記歷史裡提到的 blob | 不改讀法；收包事件帶 `body_hash` 與 blob（上面） |
| `services/backupRestore.ts:336-343` `sessionNoteUntouched` | 還原之後有沒有編輯事件 | 不改讀法；收包事件屬於編輯事件，所以「另一台改過」也算改過（要的行為） |
| `services/tagPacks.ts:122-128` | `TAG_IMPORTED` 的 `via_approval` | 改成標籤上的一個帶標記的屬性【推論：需要它的地方只在重新安裝時】 |
| `services/maintenance/prune.ts:29-42` `collectOrphanBlobs` | 沒有任何事件提到的 blob，過了寬限期就刪 | 不改讀法，但**收包事件一定要提到它帶來的 blob**（`body_hash`、`value_ref`）：否則收進來的內文的 blob 會被當成孤兒刪掉，版本歷史就斷了 |
| `dayLens.ts` 與歷史清單 | `created_at` | `tx_meta.written_at`（上面） |

**4b 做了什麼（和上文不同的地方）**：
- 收尾的最後一步替每個勝出、帶著值的單位寫一筆本機寫入會寫的那種事件；逐標籤的對照在 `services/receivedEvents.ts` 的 `RECEIVED_EVENTS`（守門 `receivedEvents.test.ts`：包帶的每一個標籤都有一列，沒有多的）。怎麼標記只在 `spine/receivedEvents.ts` 一處：`tx_meta` 的 `received`、`written_at`、`origin`，內文事件的 `NO_INVERSE_PATCH` 與 `base_unknown`。丟進垃圾桶的事件寫在最後（之後的事件會讓 `/api/sync` 取消刪除）。內文讓段落隱藏或回來時（只有衍生的 `hidden_at` 變），照本機寫 `BLOCK_NODE_REMOVED`／`RESTORED`，標籤目錄的計數跟著重送。`note_anchor_places` 不寫自己的事件（和內文同一筆寫入），寫明在對照裡。
- **「欄位 → 事件」守門是逐標籤，不是逐欄位**：一個標籤的處理看那一列所有變了的欄位，所以以標籤為單位登記；行為由鏡像比對證（同一串隨機寫入在寫的那台與收的那台，鏡像用戶端從 `/api/sync` 拿到的相同，標籤目錄含計數）。
- **復原**：收進來的事件一律拒絕（`made_elsewhere`，不只內文；收進來的建立、丟垃圾桶、搬動也是）。其他讀 `domain_events` 的地方哪些已答、哪些還沒，列在 `spine/stampedMerge/README.md`「接上傳輸前必須完成」。
- **`base_hash`：已做（4b 收尾，migration 250，資料形狀 13）**。內文寫入的 `body` 標記的 `meta.base` 帶寫的那台的基底：那筆寫入的事件記的 `base_hash`（`db.ts` 寫事件時交給觸發器；第一版是 `null`），事件寫在列之後的寫入退回「它取代的文字」的雜湊（migration 162 對沒指定基底的寫入的定義）；同一個交易寫兩次只留第一次的。收的那台只在它存的文字就是那一筆寫的文字時照記（兩邊合成的文字不是任何一個基底做出來的），否則仍記「不知道」：`base_hash` 為空、`tx_meta.base_unknown = true`，不退回本機上一筆。之前寫的、沒有基底的標記也記「不知道」。和原文不同：原文只說「放進 `meta`」，沒說合成的文字怎麼辦。
- **作者**：標記的作者是這台握有的人或 AI 時照記；臨時工作階段與找不到的，記成系統的 `another-device`（`domain_events.actor_id` 不能是空的）。
- **時間**：讀事件的版本清單（歷史第 8 批之後只剩系統筆記）改讀 `written_at`（`history/bodyEvents.ts` `EVENT_WRITTEN_AT_SQL`）。**日記頁沒改**：那個運算式用不到索引（20 萬筆：7.8 ms → 38 ms），要先有新的索引，進 README 清單。筆記、白板、標籤的版本清單讀版本表，收包不鑄版本，所以收進來的修改**不在**那些清單裡，由歷史提案第 4 批帶版本；「證明 4b」的「歷史清單（時間是寫的時間）」因此釘成 `it.fails`，進 README 清單。
- 表裡的各列：
  - `taskMintedNextOccurrence`：**不改，維持 main**（業主 2026-11-23 決定：永久刪除下一筆不等於終止整個週期）。測試：單機永久刪除下一筆之後再完成一次會再長出一筆（同 main），收件那台照樣；同一筆完成在兩台各自發生時，下一筆只有一筆、同一個 id（衍生 id）。
  - `restorePlan` 的子樹：**由歷史第 5 批（#1989 `deletedTogether`）完成**，這批不動。
  - 匯入身分：**已做（4b 收尾，migration 251）**。匯入寫的每一個 `_import_*` 的來源改成新的 `import`（帶標記、跟著快照與包走）；找舊筆記只讀這些值（路徑、來源 id，以及新加的來源名稱 `_import_source_name`，給匯入清單用），不再讀本機的建立事件。既有的列：建立事件是匯入的筆記與資料夾，它們的 `_import_*` 改成 `import`，並從建立事件補上來源 id（沒有就是 `legacy`）與名稱；建立事件不是匯入的（例如還原的副本）照舊是 `derived`，今天不是身分、之後也不是。收件檢查：來源 `import` 只准 `_import_` 開頭的鍵。和原文不同：原文只列三個鍵；來源 id、名稱、`_import_kept_off` 也一起改，因為找舊筆記與匯入清單要用它們。
  - `tagPacks` 的 `via_approval`：**已做（4b 收尾，migration 252）**。核准安裝的標籤包在同一個交易替標籤寫 `_pack_via_approval = true`（來源 `dispatcher`，帶標記、跟著標籤走）；重試時讀它，不再讀本機的 `TAG_IMPORTED`。既有的：有 `via_approval` 事件的標籤補上這個值（起始標記，和 223、251 同一種做法）。和原文不同：沒有用新的來源，用既有的 `dispatcher`（核准的自動化寫的）；`_pack_` 列為模組自己的鍵（客戶端不能寫、屬性復原拒絕）。
  - `noteSkills`、`keptText`、`sessionNoteUntouched`、`collectOrphanBlobs`：不改讀法；收進來的內文事件帶 `body_hash` 與 blob（測試：孤兒清理不刪它）。
- 4a 的兩個遺留：收包後段落標籤的變動（含內文讓帶標籤的段落隱藏或回來）讓 `/api/sync` 重送標籤目錄與計數；收回的段落沒有其他改變時仍推進 `block_nodes.updated_at`，並有測試釘住「收回時顯示出來」。
- 鏡像比對找到的另一件事（不屬 4b）：快照加入的那台沒有它拿到的筆記的 `[[連結]]` 邊，記在 README「接上傳輸前必須完成」並釘成 `it.fails`。

#### 2.12.6 slug 的兩種後綴（第 3 輪第 8 點）

本機撞名用 `-2`（`services/nodes.ts:66`），收包撞名用 `-<id 前八碼>`（`dbRows.ts:651`）：寫的那台是 `x-2`，收的那台撞名時是 `x-<id8>`，`[[x-2]]` 只在一台解得出來。4a 要讓**連結解析不依賴撞名的後綴**（以標題與 `aliases` 解，slug 只當網址），或讓本機也用同一種確定的後綴；兩者擇一在 4a 定，並加一則兩台的測試。

**現況（2026-12-15，issue #2562）**：不再有兩台不同的答案。migration 235 讓「寫入選的 slug」成為單位（`written_slug`）：寫的那台本機撞名拿的 `x-2` 是那筆寫入的名字，跟著包走，每台都是 `x-2`。`-<id 前八碼>` 只用在**兩個寫下的名字相遇**（兩台各自寫了 `x`）：同一個空間要同一個名字的活筆記中宣稱最早的保有它，其他的是 `x-<id8>`，每台由合併後的列算出同一個答案。migration 311 補上最後一個看這台狀態的地方：`x-<id8>` 被另一則寫下成名字、或同一組兩則 id 前八碼相同時改用整個 id，以前看的是這台當時握有的 slug 與處理順序，現在只看合併後的列（`stampedTagSameNameApart`：三個同名標籤、id 前八碼相同，六種接力順序三台 slug 相同）。原則寫在 `spine/stampedMerge/README.md`「跨列的唯一不由合併擋」。

**證明**：
- 4a：同一串寫入兩種做法（本機做／在另一台做再收），比對連結索引、段落引用、段落列的顯示欄位、型別、網站重建的要求、`_block_autotag`；`stampedBundle.integration.test.ts:597-603` 裡連結與段落引用的 `it.fails` 翻轉；收包後每張帶標記的表 0 列寫入；`- [ ] milk` 只有一個任務；中心收到「不發布」之後要求重建。
- 4b：同一串寫入兩種做法，比對 `/api/sync` 給一個鏡像用戶端的結果、搜尋、歷史清單（時間是寫的時間）；事件的 `it.fails` 翻轉；週期任務那個情境不會重建 T′；在另一台重新匯入同一個資料夾不重複；復原一筆收進來的事件被明確拒絕。

### 2.13 有外部效果的背景工作只在中心跑

桌面版跑的是同一份 `server.js`，所以每個背景工作也在桌面版跑：訂閱抓取（`modules/rss/fetch.ts:338`）、外部行事曆（`modules/external_calendars/refresh.ts:110`）、推播提醒（`modules/tasks/pushReminders.ts:151`）、任務排程（重複任務建下一次，`modules/tasks/scheduler.ts:205`）。
它們的「只有一個在跑」是同一個資料庫裡的鎖（`backgroundJobs.ts` 檔頭的 `exclusive`；`scheduler.ts:197` 的 leader lock），兩台各有自己的資料庫，所以**兩台各跑一次**：提醒推兩次、外部行事曆的列各寫一次。
（更正原版：原版說「重複任務在兩台各建一次下一次、兩個 id」——不對。下一筆的 id 是算出來的（`services/tasksStore.ts:411-414`），兩台建的是同一列；問題在第 2.12 節的「建過沒有」讀了本機事件。）

**要成立的性質**（第 2 輪審查第 11 點）：「只做一次」的工作屬於**一台指名的節點**（值班節點，shared-space-home 第 20 行），預設是中心；其他節點不啟動它們。
值班節點記在**複製的狀態**裡（工作區的一個單位，例如 `workspaces.duty_node`），所以每台對「誰值班」有同一個答案；改它是一筆普通的寫入。（第 10 批第二張改了做法：不是複製的單位，而是每台自己的 `sync_peers.duty_taken_at`，裝置在交換的 `have` 步告訴中心；見第 6.1 節末「第 10 批第二張」。）
**中心永遠不見時**：裝置畫面說「週期任務、提醒、行事曆更新在伺服器上跑；已經 N 天連不到伺服器，它們暫停中。［改在這台跑］」。業主按下去＝在這台寫 `duty_node = 這台`。
中心之後又回來：它收到那筆寫入（較晚的標記贏）就停下；在它收到之前的那一段，兩台可能都跑——提醒可能多推一次，算出來的 id 讓任務不會多一份。畫面不必說這一點；文件記著。
證明（第 9 批）：兩個行程跑一天的模擬時間，提醒只推一次；把值班移到裝置、中心回來後只剩一台在跑。**已做**（第 6.1 節末「值班的缺口」：outbox 裡往外送的效果也只在值班的那台送，`dutyTwoProcess.integration.test.ts` 跑一天半的模擬時間）；提醒在值班移交後 12 小時內會由接手的那台再推一次（每台的推播紀錄與訂閱是自己的），等業主決定，見同一段。

### 2.14 段落裡的任務：內文的核取方塊與任務的狀態（第 4c 批的設計，草稿）

第 2 版說「以兩個單位裡標記較大的那一筆為準」：**撤回**（第 3 輪第 2 點）。內文單位是**整則筆記**：手機把任務設回待辦；桌面版之後改了**另一段**（沒看過手機那一筆）。內文的標記較大 → 過時的 `[x]` 贏，任務翻回完成。標題與時間同樣。

**今天誰讀哪一邊**（第 3 輪列出的，加上我讀到的）：

| 讀者 | 讀 |
| --- | --- |
| 編輯器、匯出、網站 | 內文的 `[x]`／`[ ]` 與那一行的文字 |
| 任務頁、行事曆、`/api/sync` 的任務列 | 任務筆記的狀態（`_task_status`）、標題、時間 |
| `blockTasks.ts:82-87`（宿主筆記下一次本機存檔） | 兩邊都讀、兩邊都寫：用行改任務 |
| `modules/tasks/index.ts:53-57`（重新打開時） | 搬 `block_nodes.task_id`（單位） |

**一則筆記的內文只有一個單位，所以「某一行最後是誰改的」今天沒有任何複製的狀態說得出來。** 三個做法：

| | 甲：任務是真相（建議） | 乙：內文是真相 | 丙：逐行的標記 |
| --- | --- | --- | --- |
| 狀態、標題、時間的答案 | 任務筆記的單位 | 宿主內文裡那一行 | 每一行各自一個「最後改它的寫入」 |
| 內文那一行怎麼顯示 | 編輯器、匯出、網站在**讀出時**把連著任務的那一行換成任務的狀態與標題（不寫回內文） | 照內文 | 照該行的贏家 |
| 什麼時候對齊 | 人下一次在宿主筆記存檔時，`blockTasks` 照**任務**改寫那一行（今天是照行改任務：方向要反過來） | 人在任務頁改狀態時同時改宿主內文（今天是否如此：【沒驗證】） | 合併時逐行比 |
| 反例 | 人在編輯器打勾、離線，另一台在任務頁改了標題：打勾那一筆改的是內文，要等存檔時轉成任務的寫入——在那之前，畫面上這一行是「讀出時換掉的」，人以為打勾沒生效【推論：要讓編輯器的打勾直接寫任務】 | 任務頁的改動要改宿主內文＝一次內文寫入，又碰上「內文是整則一個單位」：在別台改另一段的人會把它蓋回去。**和今天的問題一樣** | 內文要多帶逐行的標記（錨點單位已經逐段，但不是逐行狀態）；成本與格式都大 |
| 單機行為改變 | 打勾改成直接寫任務；內文裡的 `[x]` 變成顯示用 | 不變 | 不變 |

**已決定：甲**（第 8 節第 13 題）（業主 2026-11-22 回答「都按建議 不行之後改」，由審查者 note-91 在 PR #1936 轉述）。下面三題照建議記：1 是、2 匯出與網站顯示任務的狀態（讀出時換）、3 打勾直接寫任務；第 2、3 題是以「都按建議」概括同意，**未逐題確認**。原本要業主決定的：

1. 段落裡的任務，狀態、標題、時間以**任務**為準？（甲）
2. 匯出與網站顯示的是任務的狀態（讀出時換），還是內文裡寫的那個字？
3. 在編輯器打勾，直接寫任務（立即生效），內文那一行留到下一次存檔再對齊？

**4c 已做**（第 6 節表格 4c 列寫了和這一節不同的地方）。4c 照甲實作，排在 4b 之後。證明：上面的反例（手機改狀態、桌面版改另一段）在兩台都顯示手機的狀態；編輯器打勾後任務頁立即是完成；匯出照第 2 題的答案。

## 3. 接納與憑證

### 3.1 配對：共同的步驟

1. 新裝置：「加入我的裝置」→ 輸入伺服器網址（使用者自己輸入的網址，可以顯示：AGENTS.md 的例外）。
2. 新裝置產生一個 32 位元組的祕密 `S`，打 `POST /api/peer/pair/request`（不需登入）：帶它的節點編號、種類、名字、`S` 的雜湊。中心記一筆請求（10 分鐘到期、同時最多 3 筆、每個來源位址 10 分鐘最多 5 筆；同一台裝置從同一位址再要求一次，取代自己前一筆，舊的當成到期），回 `requestId`。來源位址是 nginx 寫進 `X-Real-IP` 的那個（`authClientIp.ts` `clientAddress`）；前面再隔一層 `tailscale serve` 時，nginx 看到的可能一律是 tailscale 代理的位址，那時「每個來源 5 筆」就是大家共用的 5 筆。
3. 新裝置顯示 **QR**（內容：中心網址＋`requestId`；**不含 `S`**）與一組六位數（由 `requestId` 與 `S` 的雜湊導出，兩邊算得一樣）。
4. 業主用**手機**（已登入伺服器的網頁）掃 QR → 手機打開伺服器的確認頁：「要把『辦公室的筆電（桌面版）』加入你的裝置嗎？」。手機**拿不到**六位數：業主**輸入**裝置螢幕上的六位數、輸入密碼（新鮮確認，用途 `admit_node`）、按「加入」；中心比對。打錯一次記在那筆請求上，第三次打錯那筆請求作廢（業主 2026-11-28，見第 6.1 節）。
5. 中心先擋已經認得的節點編號（`peer_node_known`：`sync_origins` 已有這個編號，表示它是中心自己還原前的舊編號（`self-restore`）、別台帶來的來源，或已經是寄件者；加入的一定是空的資料庫、編號是剛產生的。唯一放行的是同一台、上一次確認後憑證從沒用過的裝置，原地重配。請求與確認時各查一次），再 `admitSyncNode(工作區, 新裝置的節點編號)`（`stampedImport.ts:544`，唯一讓一台裝置成為寄件者的路），寫 `sync_peers` 一列，產生裝置憑證（只存雜湊，標 `unused`）。比對、計次、作廢與接納都在同一個交易裡、鎖住那筆請求（同時送來的幾次打錯，一次一次比，最多比錯 3 次）。
6. 新裝置每 2 秒問一次 `POST /api/peer/pair/collect`（帶 `requestId` 與 `S`），被確認後拿到憑證。**回應丟了可以再領**：只要憑證還是 `unused`，同一個 `S` 再領一次，中心換一把新的（舊的雜湊作廢）；第一次用過之後 `collect` 一律拒絕。
7. 新裝置用憑證拉快照、加入（下一節；裝置報加入之前快照可以重拿），完成後 `POST /api/peer/joined`（帶切點），中心記 `joined_cut`，之後快照一律拒絕。同一個切點再報一次回成功、什麼都不改（裝置沒聽到第一次的回答）。之後照第 2 節交換。

為什麼 QR 不放 `S`：拍到 QR 的人只拿到一個請求編號，沒有 `S` 就領不到憑證；而領憑證的那一台就是產生請求、顯示 QR 的那一台。六位數讓業主確認「手機上看到的請求就是螢幕上這台的」。
已知限制（第 8 批）：「同時最多 3 筆」是整個中心共用的額度。tailnet 上任何一台機器每 10 分鐘送 3 筆請求，就能讓業主一直配對不了；業主沒有辦法清掉別人的請求。沒有改成「照位址算」：前面隔一層 `tailscale serve` 時每個請求的位址都一樣（上面第 2 步），照位址算等於沒改，「每個位址 5 筆」本身也一樣是大家共用的。也沒有在確認頁加「作廢等待中的請求」：對方可以馬上再送，作廢擋不住一直送的人，還要多一條業主的寫入路由（以及它在七個安全掃描裡的登記）。能連到中心的只有業主 tailnet 上的機器，所以這是「自己網路裡有一台機器在搗亂」的情況，不是外人進得來的洞，最壞的結果是暫時配對不了，資料不受影響。真的修要一個代理不能偽造、每台機器不同的來源身分（例如 `tailscale serve` 帶的 `Tailscale-User-Login`／節點名稱），連同裝置清單（第 10 批）一起做。

配對重放：請求、確認各只能成功一次，領取在憑證第一次使用前可以重領（每次換新，舊的作廢），到期或打錯三次作廢；被移除的裝置由 `stampedImport.ts:628` 與 `revoked_at` 完全擋住（第 1 輪審查第 10 點也沒找到重放）。

### 3.2 桌面版 ↔ 伺服器

- 桌面版第一次開、或設定 › 我的裝置 › 「加入我的裝置」。
- **桌面版必須是空的**才能加入（`decideJoin`：有自己的筆記就 `join_not_empty`，`stampedImport.ts:137-155`）。業主的桌面版**已經有自己的筆記時怎麼辦**是第 8 節第 6 題。
- **等著加入的時候，什麼都不自動產生**（2026-12-05，交換試驗壞掉第 1 項）：新的桌面版一打開就自己建今天的日記、記下「這次更新」看到哪裡，之後一律 `join_not_empty`，丟垃圾桶、永久刪除都沒用（永久刪除留下的墓碑也有作者）。修法不放寬 `decideJoin`：提供「加入我的裝置」的那一層登記自己（`services/joinOffers.ts` `offerJoinHere`；桌面版在 `routes/peer.ts` 掛加入畫面時，開關打開才算），資料庫還是空的時 `GET /api/snapshot/readiness` 回 `waiting: true`，前端這時不自動建今天的日記（`hooks/useLandingNote.ts`）、不自動記「這次更新」（`hooks/useUnseenChanges.ts`）；首頁出現歡迎卡，「打開今天的日記」按一下就有。人寫了第一筆（打開日記、改一個設定）就不再等，之後照舊自動建。瀏覽器殼的範例筆記走同一個判斷（`browser/worker.ts`：為了收檔而開的頁才登記）。
- 快照從中心串流進桌面版自己的後端：中心 `GET /api/peer/snapshot`（裝置憑證＋加入額度）→ 桌面版呼叫本機的 `importSnapshotStream`（`services/stampedSnapshotStream.ts:125`；服務呼叫，不經網路）。中途斷掉：加入沒完成，`cancelJoin` 留下可用的空資料庫（`services/stampedJoin.ts` 檔頭第 7 行），重新按一次。
- 加入之後，桌面版的 `sync_origins` 有中心（`vouched_by = 'snapshot'`），中心有桌面版（`'admitted'`）：兩邊都收對方的包（`stampedImport.ts:628`）。

### 3.3 瀏覽器版 ↔ 伺服器

同 3.2，差別：清空走「重新開始」同一條清除（#1756 的 `eraseBrowserCopy`，那個 PR 還沒合併）；請求是跨來源（第 2.1 節）；確認發生在伺服器上（手機），所以要密碼。晚一批（第 8 節第 3 題）。

**第 11 批已做（PR「feat/peer-browser-node」，不需要 migration）**：配對、加入、交換、排程與退避、分頁中途關掉後接著做，和桌面版同一份程式；瀏覽器版那一層的差別（開關在建置時決定、交換不佔 worker 的佇列、輪替碼與憑證與加入切點先寫出再往下走、背景工作的寫入也存檔）寫在[瀏覽器版](../browser-app.md)第 20 節。和上文不同：清空與重新加入（第 3.5 節、第 3.6 節路乙）與值班移動**沒有做**，那幾條路由只在桌面版掛；瀏覽器版需要重新加入時，業主用「重新開始」清掉再配對。

### 3.4 伺服器 → 全新的伺服器

全新的伺服器有網頁：業主在任何一台電腦的瀏覽器打開它的第一次設定頁，那一頁顯示 QR，手機（登入舊伺服器）掃、確認——**和桌面版同一條路**，新伺服器就是「新裝置」。
**前提**：舊伺服器收過任何一台裝置的包之後就**不能再被快照**（`snapshot_foreign_origin`，`services/stampedSnapshot.ts:55-72`）——第 4 節第 7 項必修（第 2 批）。第 2 批還要讓加入的一方知道快照裡**別台裝置的來源**：今天 `markJoinDone` 只記來源與它的舊編號（`stampedImport.ts:477-485`），`checkPage` 拒絕沒被擔保的來源（`:289`）。
做法：快照第一行多帶「來源握有的其他來源與號碼」（和 `former` 同一種形狀與上限：信任界線第 44 行，最多 32 個），每頁相同、標記不得超過它報的號碼，加入的一方各記一列 `sync_origins`（`vouched_by` ＝ 來源；是帶來的來源，不是寄件者）。
把「中心」的角色移到新伺服器是另一件事（第 6 節第 12 批，預設關閉）。

### 3.5 移除、重新加入

- **移除**：手機或任何登入的頁面，「我的裝置」→ 那一台 → 「移除這台」。中心：`sync_peers.revoked_at` 寫上、憑證作廢；`sync_origins` 那一列的 `vouched_by` 從 `'admitted'` 改成 `'revoked'`（`applyChangeBundle` 只收 `'snapshot'`／`'admitted'` 的寄件者：`stampedImport.ts:628`，不改收件入口就生效）。**不刪** `sync_origins` 那一列：它記著中心握有那台到第幾號。
- **被移除的那台之後送來的**：一律拒絕（401，或 `bundle_unknown_sender`），什麼都不寫。這比「晚到的撤權一律成為建議」（shared-space-home 第 28 行）更嚴：自己的裝置被移除＝當成遺失。要不要讓它們可以變成建議是第 8 節第 7 題。**已經在那台上的內容收不回來**（distributed-ready 第 57 行）。
- 移除不需要新鮮確認（是收緊的方向）。
- **重新加入是唯一的回頭路**，`bundle_gap`、找回被移除的裝置、第 3.6 節的路 乙 都走它：
  1. **清空之前先整份留下**：舊的整個資料庫原封不動移到 `backups/`（桌面版；瀏覽器版先存一份整份的檔案），不是只匯出「還沒送出的」。
     原因（第 2 輪審查第 9 點）：「還沒送出的」不能從 `have` 算——分身之後中心已經從另一份「有」了序號 ≤ N；第 3 批的還原之後，沒送出的標記帶著舊的節點編號；`last_peer_have` 只是顯示用。
  2. **清空這台**：桌面版把 `<userData>/pgdata` 換成一個新的空資料庫，瀏覽器版走 `eraseBrowserCopy`。空資料庫第一次寫入時取**新的節點編號**（`sync_take_node_id()`，migration 213），所以不會撞到被移除的那個編號；
  3. 照 3.1 重新配對、加入。
  4. **人看得到哪些筆記不同**：加入之後，這台把留下的舊副本和現在的內容逐則比（內文雜湊），列出「清空前這台的版本和現在不同」的筆記；每一則可以打開看兩份、按「放回這一份」。放回＝人看過兩份之後的一筆普通寫入，所以**絕不蓋掉沒看過的較新的值**。
     不用備份的「合併進去」匯入做這件事：【推論，沒驗證】它替每則筆記重新蓋標記，會蓋掉中心較新的值。
  今天沒有這條路：`decideJoin` 拒絕任何已有 `sync_join` 列的資料庫（`stampedImport.ts:141`），`packages/desktop/src` 沒有清空的動作；`admitSyncNode` 是 `ON CONFLICT DO NOTHING`（`stampedImport.ts:548`），同一個編號被移除後永遠停在 `'revoked'`——所以**一定換編號**，不做「把 `'revoked'` 改回來」。
  證明（第 10 批）：被移除的裝置重新加入，新編號照常交換、舊編號送來的一律被拒；`bundle_gap` 之後重新加入，清空前與中心不同的筆記都列出來；在中心較新的筆記上按「放回」之前，中心的值不變。

### 3.6 中心被還原之後（每台裝置的狀態機）

原版說「在手機重新確認、不必重拿快照」：**撤回**。第 1 輪審查第 3 點對：還原後 `sync_peers`（`node-local`，跟著備份回到舊的樣子）的 `joined_cut` 倒退或不見，中心換了編號，裝置的 `have[中心]` 是 0，A3 永遠拒絕；而推用的是中心倒退的 `have`，等於一次大的重送。
另外【推論，沒驗證】還原一份比某個「蓋起始標記」的 migration 還舊的備份（例如 215 之前），開機時那個 migration 在舊的列上重新蓋起始標記；裝置握有的起始標記是在較新的列上蓋的 → 兩邊都是起始標記、值不同，每一列都成為衝突（合併核心 README：「創世對創世而值不同……兩個都留成衝突」）。所以**被還原的中心不能和握有較新狀態的裝置直接交換**。

**偵測**（兩邊各一個，都是自動的）：

- 裝置：`GET /api/peer/have` 回的中心編號 ≠ 配對時記下的 → `peer_hub_changed`，什麼都不送也不拉。
- 中心：`sync_peers.own_node_at_pairing` ≠ 現在的節點編號（這一列是還原前留下的）→ 對那台一律 `peer_hub_restored`。

**狀態機**（裝置那一邊）：

```
  同步中 ──(偵測到中心換了)──▶ 停下：「你的伺服器從備份還原了」，並列出兩邊各有、對方沒有的筆記數
                                │
          ┌─────────────────────┴──────────────────────┐
  路 乙（預設）：備份才是對的                       路 甲：這台比較新（要確認警告）
  這台重新加入（第 3.5 節）：                       用這台重建伺服器：
   1. 這台整份留下                                  1. 警告：伺服器上的版本歷史與附件會沒有
   2. 清空、換新編號、從伺服器加入                    2. 這台存成一個快照檔（今天的路）
   3. 列出和伺服器不同的筆記，逐則決定               3. 新的空伺服器開那個檔（今天的路）
   4. 同步中                                        4. 這台與伺服器「已加入」配對（新的路由）
                                                    5. 同步中
```

- **預設是路 乙**（第 2 輪審查第 4 點）：版本歷史與附件今天只在伺服器上（`domain_events` 是 `node-local`、`blobs` 是 `separate`：第 0 節第 7 點），路 甲會清掉唯一握有它們的那一台。在歷史複製做完之前，路 甲不是預設，畫面一定先說：「用這台重建，伺服器上的版本歷史、手寫的舊版本、圖片與附件都會沒有；這台沒有這些。」要業主打勾確認。
- **路 甲走得通的路由**：桌面版聽不到外面（`127.0.0.1`），所以不做「伺服器來拉」也不做新的上傳路由——用今天就有的「帶到另一台裝置」：桌面版在自己的畫面存成快照檔（`GET /api/snapshot`，桌面版自己的登入與新鮮確認：`routes/stampedSnapshot.ts:29-32`），在空的新伺服器上開它（`POST /api/snapshot`，`:34-36`，伺服器上的業主登入）。前提是第 2 批（握有別台標記的節點也能被快照）。
  之後桌面版與伺服器要「已加入」的配對：同 3.1 的流程，但確認時中心檢查**自己的 `sync_join.source_node` 就是這台裝置**，不發加入額度、直接記 `joined_from = 這台`。這是第 3.8 節表裡多的一種確認，第 10 批做。
- 第二台以上的裝置（第一階段大多沒有）：路 甲之後，它們走路 乙。
- 因此分類不變：第 4 節的 A3、A4 在還原之後仍然成立（還原過的中心不和任何握有較新狀態的裝置交換），第 15 項仍是 (2)；擋住它的是假設 **A5** 與 **A6**（第 4 節）。

### 3.7 複製資料夾＝分身

複製 `<userData>`（第 7 節原版就叫人這樣備份）＝同一個節點編號、同一份 `secrets.json`。桌面版沒有任何地方換號（還原在 `packages/desktop/src/safeUpdate.mjs:364-370`、`main.mjs:207-218`；第 3 批已派的分支 `fix/restore-always-renews-node-id` 只管還原）。
情境：落後中心 `have` N 的那一份往後寫，序號 ≤ N 的寫入永遠不送（中心以為已經有了），也沒有任何拒絕。

**偵測：輪替碼**（第 9 批第 1 輪審查後的做法；原本「中心重發同一個待確認碼」的做法，兩份副本可以在一個窗口裡都做完交換，見下面「為什麼改」）。

- **每一個請求**（問、拉、送）都帶兩個碼：裝置目前的碼，和它自己產生的**下一個碼**。下一個碼在送出之前先寫進磁碟（裝置的 `turn_pending`）。
- 中心只存目前那個碼的雜湊（`turn`）。帶來的目前的碼對得上：收下，下一個碼成為目前的碼。帶來的下一個碼**已經是**目前的碼：同一個請求（或帶同一個下一個碼的另一個請求）之前已經收下、回應丟了，照收、不變。其他都是分身或被倒回：`peer_clone_suspected`，兩份都停。
- 裝置收到回應才把下一個碼變成目前的碼；沒收到回應（斷線、被拒）就在下一次請求再帶同一個下一個碼。
- 送上去的包**在記下下一個碼之前就讀好**。
- 為什麼兩份副本不會都把寫入送進來：分開之後，每一份產生的碼只出現在它自己的請求裡；一份的請求被收下之後，另一份握有的碼就不再是目前的碼，它下一個請求被拒（或者它先到，那麼先前那一份的下一個請求被拒）。唯一的窗口：副本剛好在「裝置記下下一個碼」與「送出」之間複製，兩份握有同一個下一個碼，各有一個請求被收下；因為送的包在記下碼之前就讀好，那一包只帶兩份都有的寫入，之後兩份中只有一份能接著走，另一份下一個請求就被拒。分開之後寫的東西，最多只有一份會進到中心。
- 為什麼改：原本的做法在「發出待確認碼的那一次問」到「第一次用它拉」之間，同一個碼可以被兩份副本各拉、各送，次數不限；這段時間只要問之後任何一步沒做完（時鐘差、資料形狀不同、拉的請求沒到）就一直開著。結果是同一個（來源、序號）有兩筆不同的寫入，而且不會被發現。
- **每台裝置同時只有一個交換在跑**（本機一個鎖；排程的拉、去抖的推、手動、關掉前那一次都經過它）。原版的誤報：排程的拉與去抖的推同時帶 c1，中心把待確認的 c2 換成 c3，裝置最後存下 c2 → 下一次被當成分身。上面兩條各自就擋住它。
- 兩份副本：第一份交換後碼輪替；第二份帶的是兩輪前的碼 → `peer_clone_suspected`，**兩份都停**（中心把那一列標成可疑），畫面請業主選「哪一台是真的」，另一台走重新加入。
- 分身一次都沒交換之前抓不到（它也還沒造成什麼）。說謊的裝置（把碼留著不換）屬於信任界線的第三層，不防（[同步的信任界線](../../decisions/sync-trust-line.md)）。
- **只有一份也可能被報成兩份**：作業系統或備份軟體把 `<userData>` 倒回較早的時候。畫面說：「可能有兩份『辦公室的筆電』，或這台的資料被倒回到較早的時候。」兩種的出口相同（選一份、另一份重新加入）。
- 備份的說法改成：**用桌面版自己的備份與還原**（第 3 批之後還原會換號）；手動複製資料夾只在 Onden 關著時做，而且同時只開一份。

證明（第 9 批）：複製資料夾、兩份都開、各寫各的：第二份第一次交換就被拒，資料庫不變；兩份交錯著問、拉、送：分身的寫入不進中心；在窗口裡複製：裝置那一包只帶兩份都有的寫入，之後只有一份能接著走；回應丟掉的那一次不誤報；排程的拉與去抖的推同時觸發一百次，不誤報；另有一個模型測試把兩份副本的每一種步驟順序、丟回應與複製的時刻隨機跑三千次（每次新的種子）。

### 3.8 新路由與安全邊界

| 路由 | 誰能呼叫 | 能讀什麼 | 能寫什麼 |
| --- | --- | --- | --- |
| `POST /api/peer/pair/request` | 任何連得到中心的人（tailnet 上；開關開著時才公開：`app.ts` `PEER_PUBLIC_PATHS`）；權杖與臨時工作階段不行 | 什麼都不能讀 | 一筆 10 分鐘到期的請求；每個來源位址限流（第 3.1 節第 2 步）；同時最多 3 筆 |
| `GET /api/peer/pair/:requestId` | 業主的登入 | 那筆請求的名字、種類、剩下的時間（**不含**六位數） | — |
| `POST /api/peer/pair/:requestId/confirm` | 業主的登入＋業主輸入的六位數＋新鮮確認（`admit_node`） | — | `sync_peers` 一列、`sync_origins` 一列（`admitSyncNode`）、憑證雜湊；打錯時只有那筆請求的 `wrong_codes` |
| 同上，「已加入」的確認（第 3.6 節路 甲；第 8 批沒做） | 同上，而且中心自己的 `sync_join.source_node` 必須就是那台裝置 | — | 同上，但 `joined_from` ＝ 那台 |
| `POST /api/peer/pair/collect` | 持有 `requestId` 與 `S` 的那一台（同上，開關開著時才公開；權杖與臨時工作階段不行） | 憑證明文；在憑證第一次使用前可重領（每次換新） | 換掉憑證雜湊 |
| `GET /api/peer/snapshot` | `PeerCtx`，裝置還沒報加入（可重拿），A6、A2 與 A1 成立 | 整個工作區的快照（和 `GET /api/snapshot` 同一個串流） | 第一次拿時把憑證標成用過；拿到結尾時記下切點 `served_cut` |
| `POST /api/peer/joined` | `PeerCtx`，切點必須等於 `served_cut` | — | `joined_cut`、`joined_from`（同一切點再報一次：什麼都不改） |
| `GET /api/peer/have` | `PeerCtx` | 中心的編號、`have`、時鐘 | 輪替碼 |
| `POST /api/peer/pull` | `PeerCtx`，通過第 4 節的假設檢查與輪替碼 | 整個工作區在 `have` 之上的修改（`readChangeBundle`，業主本人的範圍） | `sync_peers` 的狀態欄 |
| `POST /api/peer/push` | `PeerCtx`，通過假設檢查與輪替碼，且**包的 `sender` 必須等於憑證那台的節點編號** | — | `applyChangeBundle` 能寫的一切 |
| `GET /api/me/devices`、`PATCH …/:id`（改名）、`DELETE …/:id`（移除） | 業主的登入（不是裝置憑證） | 裝置清單與狀態 | 名字、`revoked_at` |

要點：

- **裝置憑證＝讀寫整個工作區**（它能拉到業主看得到的一切）。所以它只發給業主確認過的、業主自己的機器（決定 4），而且它不是任何路由的 `actor`（第 2.7 節第 4 點）：不能開 AI、不能管成員、不能發布、不能打 `/api/snapshot`。
- `push` 的 `sender` 檢查是新的、必要的：`applyChangeBundle` 只問「寄件者是不是被接納的」（`stampedImport.ts:628`），不知道請求是誰送的；沒有這條，A 的憑證可以送一包自稱 B 的。
- 臨時工作階段、MCP 權杖、一般的登入都**不能**打 `pull`／`push`／`peer/snapshot`。
- 依[信任界線](../../decisions/sync-trust-line.md)第 40 行，這幾批（配對、憑證、決定什麼能離開這一台的程式）用較強的模型寫，並做獨立審查。

## 4. 「接上傳輸前必須完成」逐項分類（最重要）

來源：main 的 [合併核心 README](../../../packages/backend/src/spine/stampedMerge/README.md) 第 188–209 行（18 項）；PR #1907 分支上同一份檔案第 191–207 行（新加 13 項，標 **#1907**）。
行號是寫這份分類時的版本（main 037892e；#1907 分支），之後 #1907、#1939 合併，README 的清單與行號已變；以項目標題對照。
三類：**(1) 必修**：整個工作區、只有業主一人時就會發生，會掉資料、讓兩台不同、讓交換停住、或讓本機存檔失敗；**(2) 不會發生**：在下面的假設下發生不了，延後，並寫出擋住它的機器檢查；**(3) 成本**：量，寫出「多少就變必修」。

### 4.1 第一階段的假設與機器檢查

全部由中心的一個函式 `assertOwnNodeTransport(工作區, 裝置)` 檢查，**在讀包或收包的那個交易裡面**（讀：`withActorReadSnapshot` 的唯讀快照，`services/stampedBundle.ts:20`；收：`applyChangeBundle` 的交易），不是請求開頭——否則檢查與讀之間可以插進一個新成員。不成立就拒絕 `peer_assumption_*`，什麼都不送也不收；裝置畫面說原因；能恢復的假設，**恢復成立時自動接著交換**。

| 假設 | 內容 | 機器檢查 | 恢復 |
| --- | --- | --- | --- |
| A1 | 範圍是整個工作區 | `sync_peers.scope = 'all'`；並且**沒有寫入被扣下**：用讀包的同一個範圍定義（`snapshotScope(業主, …, ownerSeesSystem = true)`，`services/readPolicy.ts:93-106`；系統空間是特例讀取、不是成員，`:108-110`，所以不用「業主是每個空間的成員」這種字面條件），計算「在表裡、整個工作區的讀者會拿到、這個讀者卻不會」的寫入數（#1907 的 I5 扣下計數），必須是 0 | 範圍內的列又全部讀得到時 |
| A2 | 工作區裡只有業主一個人 | `actors` 裡 `type = 'human'` 的只有業主一列，沒有未領的邀請（`peer_assumption_members`）。臨時工作階段不算（它的列不離開這一台：信任界線第 46 行）；AI 操作者不算人，但它的列要跟著包走（第 2.11 節） | 第二個人被移除、邀請過期或撤回之後 |
| A3 | 不做「整份重送」 | 中心拒絕「中心自己的編號在 `have` 裡低於那台 `joined_cut`」的拉（`peer_assumption_full_resend`）；整份重來只能走重新加入（第 3.5 節）；補新的表靠逐標籤的進度（第 2.2 節），不靠整份重送 | 不恢復：只能重新加入 |
| A4 | 交換的兩台是「一台從另一台用快照加入」 | 沒有 `joined_cut` 的裝置，中心不收它的推、不給它拉（`peer_assumption_not_joined`）；`joined_from` 是中心或這台（第 3.6 節路 甲） | 加入完成時 |
| A5 | 中心與裝置都沒有在配對之後被還原 | 中心：`own_node_at_pairing` ＝ 現在的編號；裝置：`have` 回的中心編號 ＝ 配對時的（第 3.6 節） | 不恢復：走第 3.6 節 |
| A6 | 快照帶的每一張表，在包裡也走得到（第一台加入之前就接好） | 每一張快照帶的表要嘛在 `CARRIED_LABELS`，要嘛在寫明理由的「衍生、不帶」清單（`peer_assumption_tables`）；加入與每次交換都查（第 2.11 節） | 接好之後；之後新加的標籤走「整份對齊」 |

**2026-12-12 對照：A1–A6 都已做**（第 9 批，PR #2039）。A1、A2、A6 在 `services/peerExchange.ts` `assertOwnNodeTransport`（第 310–317 行，讀包的唯讀快照與收包的交易裡；A2 比 A1 先查）；A3、A4 與範圍在 `assertRecordAllows`（第 258–268 行，A3 用的標籤清單是中心現在的 `CARRIED_LABELS`，`sync_peers` 記加入時的標籤由另一個工作階段「feat/peer-exchange-batch9-finish」做）；A5 在 `assertStanding`（第 240 行，`peer_hub_restored`）。測試：`peerExchange.integration.test.ts` 第 557、577 行（A1）、588（A2）、609（A3）、621（A4）、635（A5）、659（A6）；A6 的表清單另有 `peerAssumptionTables.integration.test.ts`。

### 4.2 31 項

| # | 項目（README 原標題） | 類 | 一行理由 | 證據 |
| --- | --- | --- | --- | --- |
| 1 | 範圍同步的包不能沿用「筆記不在就是刪了」（main 第 190 行） | (2) | 整個工作區時「沒有那則筆記」只可能是刪了 | A1；`rowsThatGo`（`dbRows.ts`），README 第 260、269 行 |
| 2 | 送的一方的統計要是新的（第 191–192 行） | (1)，**已做**（#1940：讀包前照 autovacuum 的線判斷、過時才 `ANALYZE`，`spine/senderStatistics.ts`；和這一列寫的「每 N 次交換」不同，N 改成資料庫自己記的改動數與頁數）。#1991：「統計是新的就什麼都不分析」那則在真 Postgres 間歇紅，原因是測試在每條連線的改動數送齊之前就 `ANALYZE`，產品不改，測試改成先等齊（`test/helpers/statisticsOfEveryConnection.ts`） | 桌面版也是 PGlite，沒有 autovacuum；桌面版、瀏覽器版都沒有送件端的 `ANALYZE`（我 grep `packages/desktop/src`、`packages/backend/src/browser`、`packages/frontend/src` 沒有結果；後端只有收件端 `dbRows.ts` 在一包建了 100 列以上時做），完全沒有統計時「4 倍的標記讀 14.4 倍的列」 | `stampedBundleScale.integration.test.ts:127`；修法：讀包前若這張表沒有統計就 `ANALYZE`，之後每 N 次交換一次 |
| 3 | 只有錨點、段落列、段落標籤有收件檢查（第 193 行） | (1)，**已做**（第 1 批：`RowSource.check` 型別上必填，`spine/stampedMerge/dbUnits.ts:69`，每張帶走的表都宣告；共同一層 `dbRows.ts` `columnProblems`／`carriedValuesDiffer`，每張表每段一個語句；`bundleReceivedChecks.integration.test.ts:135`「bundle_malformed, nothing written」；第 2.11 節新帶的表由 `snapshotTablesTravel.integration` 各測收件檢查） | 信任界線第一層「收到的一律檢查（要做足）」是業主已定的；其他表今天只靠資料表自己的 CHECK；第 2.11 節新帶的 9 張表也要有 | `docs/decisions/sync-trust-line.md` 第 15 行；`RowSource.check`（`dbUnits.ts`）、`bundleReceivedChecks.integration.test.ts` |
| 4 | 錨點單位有兩個頭時，那則筆記「不是人」的寫入被拒；衝突沒有畫面（第 194 行） | (1)，**已做**（第 7 批：設定 › 資料與備份「有兩個版本的筆記」，保留這台顯示的版本；「round 3, 7」改成選了之後寫入通過；這一項已從 README 的清單拿掉） | 業主一人就會發生：桌面版離線改一則、手機經伺服器改同一則；之後 AI 與背景工作在那則筆記上 409，人看不到衝突 | `anchorsReplicatedMoves.integration.test.ts:145`「round 3, 7」；最小修法：「我的裝置」列出有衝突的筆記、讓人選一個（人的寫入會結束衝突） |
| 5 | 收件檢查對每一列新建的列各跑一個查詢（第 195 行） | (1)，**已做**（第 6 批） | 原版放 (3)；第 1 輪審查第 9 點對：一包不可分、在 PGlite 上收大包期間本機存檔排隊失敗。修法是分段（第 2.10 節），合成一個語句仍做，量的數字變成分段的上限。量到：5,000 則新筆記一次收完 83.9 秒，分段後最久的交易 1.6 秒（第 2.10 節的表） | `dbPglite.ts:6-10`、`db.ts:93`；`stampedImport.ts:620` |
| 6 | 大量刪除仍比 main 慢；`purgeSpaceDeleted` 是一個語句（第 196 行） | (1)，**已做**：收的一端在第 6 批分段；本機刪的一端 2026-12-13 分批（`services/spaces.ts` `deleteSpace`、`services/nodeTrash.ts` `purgeSpaceDeletedBatch`，migration 303） | 收到一包刪除一整個空間時，收件那台分段做（第 6 批）。本機「一起永久刪除」原本在一個事件交易裡一次刪完，大空間碰 15 秒 `statement_timeout`（`packages/backend/src/db.ts:53`）。現在一批一個交易（100 則，一組比這大就自己一批），同一棵子樹底下的刪除、垃圾桶跟著某則一起收的筆記是一組，不拆；最後一批和 `SPACE_DELETED` 同一個交易；批與批之間存檔照常。行程在任一批後被殺：已刪的就是永久刪除了、其餘仍在垃圾桶，同一個刪除再送一次接著做完（確認時看過的 id 只擋「沒看過的」），結果和沒被殺逐位元相同（只差 `SPACE_DELETED` 的計數是後來那次刪的）。量到（5,000 則、每則 20 個錨點與段落列）：真 Postgres 一次刪 15.6 秒被 `statement_timeout` 取消（57014，什麼都沒刪），分批 50 批、最久的交易 1.07 秒、共 27 秒；PGlite 一次 22.3 秒，分批最久 1.2 秒。量的時候找到每刪一則筆記就把整個工作區的標記掃一遍（JSON 欄位鍵的那一句用了欄位上的函式，主鍵用不上）：migration 303 改成照標籤找，分批最久從 4.75 秒降到 1.07 秒 | `spacePurgeBatches.integration.test.ts`（`anchorBulkCost.integration.test.ts` 的做法） |
| 7 | 快照的來源不能有別台的標記（第 197 行） | (1)，**已做**（#1939：這一項已從 README 的清單拿掉） | 第一台裝置推過之後，中心就不能再被快照：第二台裝置、換主機、第 3.6 節路 甲都卡住 | `services/stampedSnapshot.ts:64-72`；`anchorsReplicatedMoves.integration.test.ts`「round 3, 11: a node in the 8b state is the source of a snapshot」；第 3.4 節的來源清單 |
| 8 | 一則筆記的錨點數沒有上限（第 198 行） | (3) | 單位有 16,000,000 位元組的上限；沒上限的是個數，影響包的大小與存檔成本 | 必修門檻：業主資料裡最大的錨點單位超過 1 MB（200 個錨點約 62 KB：README 第 206 行） |
| 9 | 兩台同時替同一個新段落各鑄錨點（第 199 行） | (1)，**已做**（#2583，migration 298：讀的時候推導，兩列、兩個任務都留，顯示一列，留下的任務讀成兩者合起來、逐欄取較新；資料形狀不變；`anchorsReplicatedMoves.integration.test.ts:231`「9: the same new task line written on two nodes」及其後 9 則） | 業主一人就會發生（兩台離線改同一段）；下一次存檔把其中一個任務丟進垃圾桶，人不知道 | `anchorsReplicated.integration.test.ts`「9」；README 提議的規則：同一段的兩個有效錨點合成一個；業主 2026-11-22 照 PR #1940 的建議定為 (a)：留下的任務吸收另一個的欄位、逐單位取較新的（由 note-91 轉述） |
| 10 | 任務筆記在收的一方已永久刪除，之後才收到指著它的段落列（第 200 行） | (1)，**已做**（`it.fails` 已翻成一般測試：`anchorsReplicatedMoves.integration.test.ts:474`「10: a task note deleted for good on the receiver, then the line's row arrives」） | 清空垃圾桶是業主會做的事；兩台永遠不同 | `anchorsReplicated`「10」（`it.fails`） |
| 11 | 外鍵清空的欄位，被指的那一列之後以同一個 id 再建（第 201 行） | (1)，**已做**（migration 297：父層一欄名指一代，顯示的父層每台推導；`anchorsReplicatedPurge.integration.test.ts:129`、`:141`、`:146`「round 10, 4」三則都是一般的 `it`） | 日記的 id 由日期算出：離線在日記底下建子筆記、另一台永久刪除再打開同一天，就是這個情況；兩台永遠不同 | `anchorsReplicatedPurge.integration.test.ts:129`「round 10, 4」（`it.fails`） |
| 12 | 起始標記的列，任務跟著建立走，筆記與任務都永久刪除（第 202 行） | (2)，**已做**（第 5 批，migration 265；`anchorsReplicatedPurge.integration.test.ts:204`「round 10, 5」連整份重送也相同） | 只在整份重送時兩台才不同；整份重送不會發生：A3 擋、補表靠逐標籤進度（第 2.2 節；第 1 輪審查第 2 點提出的「補標籤就變整份重送」由它關掉） | A3；`anchorsReplicatedPurge.integration.test.ts:204`「round 10, 5」 |
| 13 | 別的表：收件那台的連鎖清掉欄位標記（第 203 行） | (2)，**已做**（分支 fix/sync-valueless-heads-follow-row：這台沒有的列只留 `*`，和連鎖刪掉那一列的節點相同；這一項已從 README 的清單拿掉） | 同第 12 項 | `anchorsReplicated.integration.test.ts`「round 10, 7」（現在是一般的 `it`）、`stampedCardTwiceOnPurgedNote.integration.test.ts` |
| 14 | `saw` 由清空的欄位算出（第 204 行） | (1)，**已做**（`test/stampedSawThreeNodes.integration.test.ts:145`：三台隨機寫入、隨機兩兩交換，比對每台的標記與 `saw`，再一輪與整份重送都不存任何東西；每次跑新種子） | 審查的疑慮、沒找到反例；「傳輸那一批再看一次」＝在第 1 批的證明裡加三台隨機操作、含外鍵清空，比對 `saw` | README 第 204 行；沒有釘住的測試 |
| 15 | 215 之前各台各自衍生的錨點與段落列（第 205 行） | (2) | 每台都從另一台用快照加入，列來自同一份；被還原的中心不和握有較新狀態的裝置交換（第 3.6 節；第 1 輪審查第 3 點指出的情況由 A5 擋）；第 2 輪審查第 3 點指出的「每張起始標記的表各發生一次」由 A6 擋（第一台加入之前全部接好），之後新加的標籤走「整份對齊」（第 2.11 節） | A4、A5、A6 |
| 16 | 包的大小（第 206 行） | (3) | 一次存檔帶整個錨點單位；不壓縮 | 必修門檻：tailnet 上一次存檔之後的推超過 2 秒，或中位數的包超過 256 KB；`anchorBundleSize.integration.test.ts` |
| 17 | 觸發器不知道誰在寫（第 207 行） | (1)，**已確認並刪項**（README 的清單已沒有這一項；現行規則在 README「系統寫入不解決衝突」一節，`syncSystemWriteConflict.integration.test.ts:47`） | 同一份 README 的「系統寫入不解決衝突」一節說資料庫已拒絕系統寫入（`sync_unit_in_conflict`，`syncSystemWriteConflict.integration.test.ts`），這一項看起來已過時；必修的是**確認並刪掉這一項**，不是重做 | README 第 158–160 行對照第 207 行 |
| 18 | `upgrade.sh rollback` 先切版本再還原；213 之前的備份還原後節點編號不變（第 208–209 行） | (1)，**已做**（第 3 批：`scripts/restore.sh` 先載入新資料庫、最後換號再換上；`upgrade.sh rollback` 先拉映像、載入與換上時 `.env` 才是舊版；桌面版 `packages/desktop/src/nodeRenewal.mjs`。`restoreRenewsNodeId.guard.test.ts:227`「a backup older than migration 213」、`:427`「the pull runs with .env still on the newer version」，原本的 `it.fails` 已不在；`packages/desktop/test/nodeRenewal.test.mjs`） | 業主手上的舊備份就是 213 之前的；有了傳輸，撞號就是真的 | `restoreRenewsNodeId.guard.test.ts:141`；第 3 批（已派） |
| 19 | **#1907** 擴大範圍時，範圍外的舊列不會補送（#1907 第 195 行） | (2) | 範圍不會變：一直是整個工作區 | A1 |
| 20 | **#1907** `upTo` 被扣下時，每一包都再送同一段（第 196 行） | (2) | A1 的檢查就是「扣下的寫入數是 0」 | A1 |
| 21 | **#1907** 大子樹換空間的成本在 slug（第 197 行） | (1)，**已做**（分支 feat/transport-item21-settle-slugs-batch，2026-12-13）：`spine/noteSlugs.ts` `settleSlugs` 整批：照 id 順序在記憶體裡走同一條規則，一次讀筆記、一次讀它們要的名字（有讓位時加讀那個名字開頭的名字），讓位的宣稱一個遞迴查詢（`claimOf`），寫入兩個語句（先放開要換的、再一起寫）；搬動後的連結（`wikilinkEdges.ts` `syncWikilinkEdges` 的多則寫法）索引、刪邊、加邊各一個語句，只有寫了連結的筆記各查一次目標（存檔用的同一個語句；寫成一個語句時真 Postgres 計畫成整張連結表讀一次）；送進 jsonb 的文字先把孤立的代理字元換成 U+FFFD（`utils.ts` `wellFormed`，和用文字參數時一樣）。與逐則版逐位元相同：`settleSlugsBatch.integration.test.ts`（隨機子樹，逐則版留在 `test/helpers/settleSlugsOneByOne.ts`，比對列、標記、頭與結構紀錄；故意打亂順序時失敗）。**例外**：受影響的名字組裡有讓位給收到的名字的筆記（收過修改包的節點才有）時，逐則版每寫一則都會讓觸發器在迴圈中途重新整理那一組，整批版不在記憶體裡模擬這一步，而是先用一個語句檢查，有就照舊逐則跑，所以結果仍相同（比對測試的半數種子帶這種筆記；審查留言的種子 16）。單機上不會有這種筆記，永遠走整批。1,000 則（7 層、50 則撞名、三分之一寫了連結）搬到別的空間，寫的那台（`moveToSpaceScale.integration.test.ts`）：PGlite 10,624 → 4,802 個語句、8.4–9.0 → 5.1–5.2 秒；PostgreSQL 16（無 pgroonga）10,623 → 4,802 個語句、6.4–7.1 → 3.5–4.3 秒；收的那台（`stampedInboxScale`，PGlite）3,129 → 1,129 個語句，時間 6.5–8.3 → 5.9–6.8 秒（上限改為每則 2 個）。一般存檔不變：語句數相同（PostgreSQL 57、PGlite 58），60 次的中位數 PostgreSQL 41.8／48.5 → 44.1／45.4 毫秒、PGlite 48.7／46.4 → 46.5／47.6 毫秒。**剩下的**：寫的那台每則被搬的筆記仍各記一個 `NODE_SPACE_CHANGED` 事件（約 4.4 個語句一則，佔剩下的大半）；收的那台每則約 1.1 個語句是收進來的事件，時間主要不在語句數 | 原版放 (3)；第 1 輪審查第 9 點：一棵子樹是同一組、同一段（第 2.10 節），1,000 則在 Postgres 上 1.5 秒；PGlite 上量到 5.5–6.0 秒、10,201 個語句（第 6 批，含 4a 的衍生，第 2.10 節的表）。2026-12-12 對照時 `settleSlugs` 仍逐則；README 記 2026-12-01 在 PGlite 上 1,000 則 3.9 秒、3,122 個語句 | #1907 README 同一項 |
| 22 | **#1907** 跟著樹換空間的筆記沒有通知（第 198 行） | (2) | 通知的是「能讀到它的人跟著變」：只有業主一人 | A2 |
| 23 | **#1907** 寫下的空間這台沒有（第 199 行） | (2) | 空間的列和筆記在同一包、空間在第一段；空間從不刪 | A1；#1907 README 同一項 |
| 24 | **#1907** 4.9 在丟進垃圾桶的父層底下（第 200 行） | (1)，**已做**（PR「feat/peer-batch7-item24」，migration 300：每台自己衍生的 `content_nodes.trashed_with`，讀取由 `liveNodeSql` 一處認得；這一項已從 README 的清單拿掉） | 業主一人就會發生：桌面版離線在 P 底下建子筆記、手機把 P 丟進垃圾桶；那則筆記活著卻看不到它的父層 | `rules/trash.ts` `trashOrphanedChildren` 只在模擬器（`mergeCrossFieldSim.test.ts` R4）；接到 `dbRows.ts` `showTrashView`（合併，和 `orphansOf` 同一棵樹）與 `showTrashViewUnder`（本機還原）；`stampedTrashView.integration.test.ts` |
| 25 | **#1907** 被扣下的不只別人的個人空間（第 201 行） | (2) | 沒有別人；扣下的寫入數由 A1 檢查 | A1、A2 |
| 26 | **#1907** 被留下的空間的檢視不是每次都重算（第 202 行） | (1)，**已做**（第 7 批，migration 247：新增、改空間、永久刪除都重算，改變時同一交易推進 epoch；這一項已從 README 的清單拿掉） | 業主一人就會發生；沒推進成員 epoch，手機鏡像停在舊畫面 | AGENTS.md「政策改變……沿用 `membership_epoch`」；#1907 README 同一項 |
| 27 | **#1907** 合併把丟進垃圾桶的筆記帶進「寫下已刪除」的空間（第 203 行） | (1)，**已做**（第 7 批，migration 247：垃圾桶裡的筆記也讓空間顯示，打開、還原、永久刪除沿用既有入口；這一項已從 README 的清單拿掉） | 那則筆記打不開、也沒有清除或搬走的入口：業主的資料卡住 | #1907 README 同一項 |
| 28 | **#1907** 永久刪除底下有筆記的標籤（第 204 行） | (2) | 產品沒有路徑把筆記放在標籤底下 | `services/parentKind.ts`；收件時同樣的狀態由第 3 項的收件檢查擋 |
| 29 | **#1907** 「很多筆記曾從它搬出去」的那一則，每包都多讀（第 205 行） | (3) | 1,000 則搬出去時 49 毫秒 | 必修門檻：PGlite 上一段因此超過 1 秒 |
| 30 | **#1907** 推導只寫受影響的筆記，不寫祖先（第 206 行） | (2) | #1907 自己說「到不了」 | A1、A2 |
| 31 | **#1907** 4.9 的 `seen` 只能決定通知誰（第 207 行） | (2) | 只影響「通知別的作者」；只有業主一人 | A2 |

合計：**(1) 16 項**（2、3、4、5、6、7、9、10、11、14、17、18、21、24、26、27）、**(2) 12 項**（1、12、13、15、19、20、22、23、25、28、30、31）、**(3) 3 項**（8、16、29）。
2026-12-12 對照後：(1) 已做 13 項（2、3、4、5、7、9、10、11、14、17、18、26、27），沒做 3 項（6 的本機一端、21、24）；(2) 已做 2 項（12、13），其餘 10 項仍由 A1、A2、A3、A5、A6 擋住；(3) 3 項沒有新的量測（第 4.4 節）。
和原版不同的：5、6、21 從 (3) 改成 (1)（第 1 輪審查第 9 點）；12、13、15 仍是 (2)，但擋住它們的機制換了（逐標籤進度；A5），第 1 輪審查第 2、3 點各自的反例因此不成立——請第 2 輪再找。

### 4.3 這份清單沒有、但第一階段一定碰到的（全部必修）

| # | 項目 | 為什麼 | 哪一批 |
| --- | --- | --- | --- |
| N1 | 收進來的修改看得到（2b-2b） | 第 2.12 節 | 第 4 批，**已做**（4a #1941、4b #1997 與收尾、4c） |
| N2 | 快照帶、包不帶的 9 張表 | 第 2.11 節 | 第 5 批（七張已做；`rss_seen` 在 migration 253 做完） |
| N3 | 每個標籤自己的進度 | 第 2.2 節 | 第 2 批已做（`have` 逐標籤）；之後加標籤的「整份對齊」**已做**（PR「feat/transport-n3-label-realign」，migration 302，資料形狀 37；做法與和第 2.11 節不同處見該節末「整份對齊做了什麼」；證明 `test/labelRealign.integration.test.ts`、兩個行程 `test/labelRealignTwoProcess.integration.test.ts`） |
| N4 | 時鐘差太多的出口（兩個方向） | 第 2.5 節 | 第 9 批，**已做**（`peerExchange.integration.test.ts:299`） |
| N5 | 分身偵測 | 第 3.7 節 | 第 9 批，**已做**（`services/peerTurn.ts`；`peerExchange.integration.test.ts:938`） |
| N6 | `actors` 跟著包走（臨時工作階段除外） | 第 2.11 節第一列 | 第 5 批，**已做**（migration 237） |
| N7 | 包要有上界（先存好整包，再分段收） | 第 2.10 節 | 第 6 批，**已做**（讀的一端仍是一個快照、沒有分：第 2.10 節） |
| N8 | 「只做一次」的工作屬於指名的值班節點，連不到中心時可以移 | 第 2.13 節 | 第 10 批，**已做**（`services/dutyNode.ts`、值班移動在第 10 批第二張）；缺口由另一個工作階段「fix/peer-duty-gaps」在補 |
| N9 | 重新加入（整份留下、清空、換新編號、列出不同的筆記） | 第 3.5 節 | 第 10 批，**已做**（第二張，migration 263；`peerRejoinPutBack.integration.test.ts`） |
| N10 | 本機寫入之後的工作分成衍生／複製／這台自己的；內文以外的衍生（含網站重建，外洩方向）；讀本機事件做判斷的地方改掉 | 第 2.12 節 | 第 4a、4b 批，**已做**（`spine/receivedDerivation.ts`；`receivedDerivation.integration.test.ts:165`、`:451`；讀本機事件的清單 `receivedEventReaders.integration.test.ts`） |
| N11 | **已做**（migration 254）：有寫入者、卻不是單位的欄位（`tag_color`、`node_type`、`presentation` 成為單位；`source_type` 只在建立時寫；屬性的 `source` 是衍生的），以及 `markdown`／`frontmatter` 來源的屬性（4a） | 第 2.12.1、2.12.4 節 | 第 4a、5 批 |
| N12 | 段落裡的任務：內文的核取方塊與任務的狀態 | 第 2.14 節 | 第 4c 批，**已做** |

另外：#1907 要先合併（migration 218）；「收不進去」三個原因的出口（節點重新取號）第一階段不做，遇到就停（第 2.5 節）。

### 4.4 2026-12-12 逐項對照（`sync/next` d5eabb9）

對照方法：每一項打開程式與測試，看測試是不是一般的 `it`（`it.fails` 不算做完）；沒跑全套，只跑了下面「小的、獨立的」那一項的測試。結論已寫進 4.1–4.3 的表與第 6 節的表。

- **還沒做、要在打開業主的真實資料之前做的（大，不在這次動）**：~~第 6 項本機一端（分批刪）~~ 2026-12-13 已做（見上表第 6 項）、第 21 項（`settleSlugs` 整批、祖先一個遞迴查詢）、第 24 項（4.9 的讀取，另一個工作階段在做）、N3 的「整份對齊」（新加標籤之前；2026-12-13 已做，見第 2.11 節末）。
- **(3) 成本的三項（8、16、29）**：沒有新的量測，門檻也沒有在業主大小的資料上量過；第 7 節打開真實資料之前要量。
- **README「接上傳輸前必須完成」裡、這份分類沒有的一項，這次修掉**：還原一則已永久刪除的筆記的刪除事件回 403（權限錯誤）（`properties/deletedTogether.property.integration.test.ts` 的 `it.fails`）：PR #2628（「fix/restore-purged-note-target-gone」），和預覽一樣回「找不到事件」（404）：「歷史」不給任何人看已永久刪除筆記的事件，回別的答案會讓看不到的人分出它曾存在。
- **README 清單裡其餘還開著的**（例如最上層捷徑不會傳出、`bundle_derivation_failed` 把程式錯誤變成永久拒收、不在根寫入裡的寫入碰到衝突回原始錯誤、兩個人各建同名標籤）不在這份 31 項的分類裡，各自要決定或要大改，這次不分類、不動；以 README 為準。

## 5. 業主看到什麼

### 5.1 狀態與用字

| 狀態 | 畫面的一句話 | 什麼時候 |
| --- | --- | --- |
| 已同步 | 「已同步・3 分鐘前」 | 最後一次交換成功，兩邊都沒有對方沒有的 |
| 落後 | 「還有 12 筆修改沒送到伺服器」／「伺服器有較新的內容，這台開著時會拿到」 | 由 `last_peer_have` 與本機的編號算；只是顯示 |
| 收到一半 | 「正在收伺服器的內容（第 3 段，共 8 段）。可以照常使用。」 | 分段收包中 |
| 連不上 | 「連不到你的伺服器（上次成功：昨天 21:40）。會自動再試。」 | 網路失敗、退避中 |
| 時間不對 | 「這台電腦和伺服器的時間差了約 25 分鐘（伺服器現在是 14:02），先暫停同步。請把這台的時間設成自動。」 | 第 2.5 節，任一方向 |
| 已移除 | 「這台已從你的裝置移除，不再同步。這台上的內容還在。」 | 401／`bundle_unknown_sender` |
| 需要重新加入 | 「這台離開太久，要重新加入才能繼續。會先把這台還沒送出的修改存成一份備份，再清空這台。」 | `bundle_gap` |
| 伺服器還原過 | 「你的伺服器從備份還原了，同步先停下。這台有 12 則伺服器沒有的修改。［這台重新加入（建議）］／［用這台重建伺服器…］」；按第二個先出警告：「伺服器上的版本歷史、手寫的舊版本、圖片與附件都會沒有；這台沒有這些。」要打勾才能繼續 | 第 3.6 節 |
| 兩份副本 | 「可能有兩份『辦公室的筆電』，或這台的資料被倒回到較早的時候。同步先停下，請選要留哪一份。」 | 第 3.7 節 |
| 值班暫停 | 「週期任務、提醒、行事曆更新在伺服器上跑；已經 5 天連不到伺服器，它們暫停中。［改在這台跑］」 | 第 2.13 節 |
| 版本不同 | 「伺服器和這台的版本不同，請先更新伺服器（或這台）。」 | `bundle_data_shape` |
| 有其他成員 | 「這個工作區現在有其他成員，裝置同步先停下（這部分還沒做好）。成員離開後會自動接著同步。」 | `peer_assumption_members` |
| 收不下 | 「收不下另一台送來的內容，同步先停下。你的資料沒有變。」 | 其他拒絕 |
| 收了一部分 | 「收不下另一台送來的內容，只收進了其中一部分，同步先停下。已收進的修改都是完整的，可以照常使用。」（`bundle_refused_in_part`；下一步依原因另給：還原過的副本是「伺服器還原過」「兩份副本」那兩列，版本不同是「版本不同」那一列） | 分段收時，第一段之後才被拒（第 2.10 節「拒收」） |
| 沒能收完 | 「另一台送來的內容沒能收完，這台先停下；下次和那台同步時會再收一次。你的資料沒有變。」（已收進一部分時：「……只收進了其中一部分，這台先停下；下次和那台同步時會再收其餘的。已收進的修改都是完整的，可以照常使用。」） | 收件匣放棄，但不是拒絕：頁沒收齊、失敗次數用完、從備份還原 |
| 有兩個版本 | 「有 2 則筆記在兩台各改過，請選要留哪一個。」 | 第 4 節第 4 項 |

不出現的字：節點、編號、`have`、切點、包、代碼、毫秒（「第 3 段，共 8 段」是進度，照用）。「同步」可以用（這次是真的會互相更新，和 #1756 的「帶到另一台」不同）。

### 5.2 手機（伺服器網頁）：設定 › 我的裝置

```
┌──────────────────────────────┐
│ ← 我的裝置                    │
│                              │
│ 這台伺服器                    │
│ 握有你全部的筆記               │
│                              │
│ ┌──────────────────────────┐ │
│ │ 辦公室的筆電   桌面版      │ │
│ │ ● 已同步・3 分鐘前         │ │
│ └──────────────────────────┘ │
│ ┌──────────────────────────┐ │
│ │ 家裡的電腦     桌面版      │ │
│ │ ● 連不上・上次昨天 21:40   │ │
│ └──────────────────────────┘ │
│                              │
│ [ 掃描 QR 加入一台裝置 ]       │
│                              │
│ 這支手機不是一份完整的副本：    │
│ 它跟著伺服器。                 │
│                              │
│ RSS 的已讀會同步；空間開了      │
│「共用已讀」的，共用已讀還不同步。 │
└──────────────────────────────┘
點一台 →  名字（可改）／上次同步／［移除這台］

（「共用已讀還不同步」這一句是 [rss-seen-sync-2026-12-03.md](rss-seen-sync-2026-12-03.md) 第 6 節第 1 題的決定：共用已讀存在每台自己抓的文章上，另開一批。這一頁還沒做，做的時候照這一句寫。）
```

確認加入（掃完 QR）：

```
┌──────────────────────────────┐
│ 加入「辦公室的筆電」？          │
│ 種類：桌面版                   │
│                              │
│ 這台螢幕上的數字：  482 913     │
│ 和上面一樣才按加入。            │
│                              │
│ 加入後，這台會拿到你全部的筆記， │
│ 並且之後會互相更新。            │
│                              │
│ 密碼 [______________]          │
│ [ 取消 ]          [ 加入 ]      │
└──────────────────────────────┘
```

### 5.3 桌面版：設定 › 我的裝置

```
┌───────────────────────────────────────────────────────────┐
│ 我的裝置                                                    │
│                                                           │
│  這台電腦（辦公室的筆電）       ● 已同步・3 分鐘前   [現在同步] │
│  伺服器：https://onden.<你的 tailnet 網址>                   │
│  關掉 Onden 前會先同步一次；關著時不會同步。                   │
│                                                           │
│  ─────────────────────────────────────────────            │
│  其他裝置（伺服器上看到的）                                   │
│   家裡的電腦      桌面版   ● 連不上・上次昨天 21:40             │
│                                                           │
│  要移除裝置，請在手機或伺服器的網頁上操作。                     │
└───────────────────────────────────────────────────────────┘
```

還沒加入時（第一次開或從設定進）：

```
┌───────────────────────────────────────────────────────────┐
│ 加入我的裝置                                                 │
│  1. 伺服器網址 [ https://…………………………… ]   [下一步]            │
│  2.   ██▀▀██ ▄▄    用手機掃這個碼，在手機上確認。              │
│       ██▄▄██ ▀▀    手機上會出現：  482 913                    │
│       ▀▀ ▄▄ ██     （10 分鐘內有效）                          │
│  這台必須是空的：加入後，這台的內容就是伺服器上的全部筆記。       │
└───────────────────────────────────────────────────────────┘
```

伺服器網址屬於使用者自己輸入的內容，可以顯示（AGENTS.md「使用者介面文字」的例外）。

## 6. 實作順序（每批一個 PR）

共同的證明要求（從第 8 批起）：**兩個真的行程**——一個連真的 Postgres 的中心後端、一個 PGlite 的裝置後端（桌面版的同一份 `server.js`）——經 HTTP 交換。故障注入：一段傳到一半斷線、同一段送兩次、頁的順序打亂、時鐘差超過 10 分鐘（兩個方向）、還原其中一邊（中心用 `scripts/restore.sh`；裝置用桌面版的還原與複製的資料夾）。每種拒絕有測試、拒絕後資料庫沒有變（信任界線第 39 行）。
第 1–7 批沒有傳輸，用兩個資料庫直接呼叫 `readChangeBundle`／`applyChangeBundle`（今天整合測試的做法）。

| 批 | 內容 | 主要檔案 | migration | 必須附的證明 | 預設 |
| --- | --- | --- | --- | --- | --- |
| 0 | **已做**（#1907，3c64672）：#1907 合併 | （那個 PR） | 218 | 它自己的 | — |
| 1 | **已做**（2026-12-12 對照，第 4.2 節各列附證據）：第 4 節必修的引擎項：2（統計，#1940）、3（收件檢查補齊）、9（#2583，migration 298）、10、11（migration 297）、14（`stampedSawThreeNodes`）、17（確認並刪項） | `spine/stampedMerge/dbRows.ts`、`dbUnits.ts`、`spine/stampedBundle.ts`、README | 視修法 | `it.fails`「9」「10」「round 10, 4」翻成通過；三台隨機操作比對 `saw` | 沒有傳輸，不影響產品 |
| 2 | **已做**（#1939，89abe46）：第 7 項：被收過包的節點可以被快照；快照帶「來源握有的其他來源」（第 3.4 節）；`have` 改成逐標籤（第 2.2 節） | `services/stampedSnapshot.ts`、`spine/stampedImport.ts`（`checkPage`、`markJoinDone`）、`spine/stampedBundle.ts` | 可能（`sync_join` 記那份清單；`SYNC_DATA_SHAPE_VERSION` 升版） | `anchorsReplicated:1035` 翻轉；中心收過一台的包後，第二台用快照加入、再收一包；清單的每一種拒絕（超過 32 個、頁與頁不同、標記超過報的號碼） | 同上 |
| 3 | **已做**（2026-12-12 對照）：第 18 項＋桌面版還原換號（`fix/restore-always-renews-node-id`；`restoreRenewsNodeId.guard.test.ts` 的 `it.fails` 已翻轉，桌面版 `nodeRenewal.mjs`；保留舊編號的節點不交換：`services/peerAdmission.ts` `assertIdRenewed`，交換的兩端在 `peerExchange.ts` 呼叫） | `scripts/upgrade.sh`、`scripts/restore.sh`、`packages/desktop` 的還原 | 否 | `restoreRenewsNodeId.guard.test.ts:141` 翻轉；桌面版還原後節點編號不同 | 同上 |
| 4a | **已做**（#1941，2026-12-12 對照：`spine/receivedDerivation.ts`、`receivedDerivation.integration.test.ts:165`「no unit is written by the derivation」、slug 與網站重建各有測試）：衍生（第 2.12.1–2.12.4、2.12.6 節）：先定屬性規則（第 8 節第 12 題，建議 (b)）；拆出 `deriveFromBody` 共用（只含分割表的「衍生」）；內文以外的衍生（連結、型別、**網站重建**、永久刪除的清理、成員 epoch）；slug 後綴 | `services/bodySideEffects.ts`、`services/blockNodes.ts`、`services/wikilinkEdges.ts`、`services/nodeTrash.ts`、`modules/website/index.ts`、`services/attributeChange.ts`、`spine/stampedMerge/dbUnits.ts`、`dbRows.ts` | 要（`markdown`／`frontmatter` 來源的標記觸發器） | 第 2.12 節「證明 4a」；收包後每張帶標記的表 0 列寫入 | 同上 |
| 4b | **已做**（#1997，加上「4b 收尾」PR，migration 250–252；和上文不同的地方在第 2.12.5 節末「4b 做了什麼」）。**做了**：事件（第 2.12.5 節）：收包事件與它的守門、`received`／`written_at`／`NO_INVERSE_PATCH`、收進來的事件一律不准單獨復原；表裡讀本機事件的各列已有答案（垃圾桶由歷史第 5 批做、週期任務維持 main）。收尾 PR：內文寫入的 `meta` 帶寫的那台的基底（250）、匯入身分改成帶標記的來源 `import`（251）、`tagPacks` 的 `via_approval` 改成標籤上帶標記的值（252），資料形狀升到 13。和原文不同：匯入身分多帶來源 id、名稱與 `_import_kept_off`；核准的值用既有的來源 `dispatcher`，不是新的來源；合成的內文仍記「不知道」基底 | `spine/stampedImport.ts`、`db.ts` 的事件寫入、`services/tasksStore.ts`、`services/nodeTrash.ts`、`modules/importers/shared/identity.ts`、`services/tagPacks.ts` | 可能（內文寫入 `meta` 的基底；匯入身分的來源） | 第 2.12 節「證明 4b」；`stampedBundle.integration.test.ts:603` 的事件 `it.fails` 翻轉；blob 清理不刪收進來的內文 | 同上 |
| 4c | **已做**（PR「同步傳輸第 4c 批」，不需要 migration）：段落裡的任務（第 2.14 節） | `modules/tasks/blockTasks.ts`、編輯器、預覽與卡片、匯出、網站、AI 讀筆記的讀出 | 否 | 第 2.14 節的證明（`test/blockTasksTwoNodes.integration.test.ts` T1–T4、前端 `test/editorTaskLineBox.test.ts`、`test/previewTaskLineBox.test.tsx`；出口守門 `test/guards/taskLineExits.guard.test.ts`） | 第 13 題已決定（甲）。**和文字不同的地方**（issue #2298 留言，照最保守的讀法）：讀出時**只換勾選框**，不換標題（換標題會改變長度，網站與匯出量在原文上的位置會錯開；第 2 小題本來也只問狀態），共用的換法在 `services/taskLineDisplay.ts`（`@onden/markdown` `withTaskBoxes`）；存檔時**不改寫內文**，改成「一次存檔只把它改到的那一行的部分（框、文字與時間）寫進任務」，比對存檔前那一行（段落列的 `text_cache`），沒改到的部分以任務為準；編輯器、預覽與白板卡片（`MarkdownRenderer`）讀同一份任務列、同一條規則（前端 `lib/taskLineBoxes.ts`：框顯示任務、按下直接寫任務）；AI 讀筆記（`getNode`、`getSlides`、執行範圍）也經 `taskLinesShown`；取消的任務與任務模組關掉時照內文的框 |
| 5 | **大部分已做**（PR「同步第 5 批」，migration 235–237；和下面的文字不同處見本列最後）：8 張表跟著包走、`rss_staging` 宣告為衍生（N2、N6；`block_link_bindings` 第 8 節第 10 題已決定：先回答 5.3 第 4 題）＋逐標籤進度（N3）＋A6 的檢查與守門＋之後加標籤的「整份對齊」 | `dbUnits.ts` `UNIT_SOURCES`、各表的觸發器、`spine/stampedBundle.ts` `readHave`／`normalizeHave`、`spine/syncClasses.json` | 要（觸發器；`sync_labels`；`SYNC_DATA_SHAPE_VERSION` 升版） | 每張表的單位、合併、自然鍵、收件檢查各有測試；守門：快照帶的表＝包帶的表＋衍生清單；中心沒接好的表就拒絕加入（A6）；整份對齊：起始對起始相同不算衝突、不同留成衝突、多出來的列列出來；複習進度在兩台相同；AI 操作者的成員列到得了；裝置上建操作者被拒 | 同上。**和文字不同的地方**：七張表跟著走（AI 建議與項目、個人偏好、複習進度、專注紀錄、段落連結的對應、成員與 AI 助手）；**`rss_seen` 已做**（migration 253，[rss-seen-sync-2026-12-03.md](rss-seen-sync-2026-12-03.md) 的存法乙：記號的鍵改成（訂閱, 人, guid），不再掛在每台自己抓的文章上；兩台矛盾時較晚的贏、不留衝突；共用已讀還不同步），所以 A6 的檢查（傳輸接上之前在 `test/carriedTables.integration.test.ts`，由那一批搬進產品碼）現在通過，只准減少的清單已清空；逐標籤進度第 2 批已做，這一批沒有再改 `have`；**「整份對齊」已做**（另一張 PR「feat/transport-n3-label-realign」，migration 302，資料形狀 37；七張表都在第一台加入之前接上，用不到它；它給之後在有裝置加入之後才接上的表用，做法見第 2.11 節末）；**§2.12.4 的筆記欄位（N11）已做（4b 收尾 PR，migration 254；業主 2026-12-03 選乙，見第 2.12.4 節末）**。另外：slug 成為單位（`written_slug`，§2.12.6），收包的一台讓位的一律是 `-<id 前八碼>`；成員只在中心寫，用「這台是從別台加入的」判斷（`sync_join` 完成）；專注紀錄的唯一索引換成只管本機寫入的觸發器；複習進度加了由（卡、人）算出的 id。 |
| 6 | **已做**（和本文不同處見第 2.10 節末）：分段收包（N7；第 5、6、21 項）：`sync_inbox` 收件匣、計畫（分段與 slug）、啟動時接著做、收尾 | `spine/stampedImport.ts`、`dbRows.ts`、啟動流程 | 要（`sync_inbox`，`node-local`） | 第 2.10 節的證明（任一段後殺掉收件那台、寄件那台不再回來，仍自己做完且逐位元相同；slug 跨段；收件匣不空時回 `peer_busy`）；第 5、6、21 項與收尾的數字在業主大小的資料上量 | 同上 |
| 7 | **第 4、26、27 項已做**（PR「傳輸第 7 批」，migration 247）；**第 24 項已做**（PR「feat/peer-batch7-item24」，migration 300；`rules/trash.ts` 那張是 #2297，已合，規則不用改，只接上讀取）。第 4、24、26、27 項（衝突的最小畫面、4.9 讀取、空間檢視重算、卡住的筆記） | `rules/trash.ts`、讀取、前端一個清單 | 可能 | 兩台情境＋手機鏡像看到正確結果；畫面桌面與手機尺寸 | 畫面只在有衝突時出現。**和文字不同的地方**：「我的裝置」頁還沒有（第 8 批在做），清單放在設定 › 資料與備份，有衝突才出現；選法只有「保留這台顯示的版本」（一筆人的寫入，`NODE_VERSION_CHOSEN`），要用另一個版本就自己編輯筆記；只看筆記本身與錨點單位，屬性、位置、標籤關聯的衝突不在清單。第 27 項的修法是改檢視（垃圾桶裡的筆記也讓空間顯示），不是另開垃圾桶的讀取路：打開、還原、永久刪除、再刪一次空間都沿用既有入口。手機鏡像的證明是伺服器給鏡像的回應（`/api/sync` 的 epoch、`/api/spaces`、垃圾桶清單），不是真的手機。 |
| 8 | **已做**（和上文不同的地方在第 6.1 節末）：`sync_peers`、`PeerCtx`、配對、加入（快照的門二選一）、`joined_cut`；桌面版先 | `routes/peer.ts`、`app.ts`、`services/peerAdmission.ts`、`services/stampedSnapshotStream.ts`、`services/freshProof.ts`、前端確認頁、桌面版加入畫面 | 要（`sync_peers`、`sync_peer_requests`） | 路由矩陣：每種憑證打每條路由，只有該准的准；`PeerCtx` 打一般 API 一律 401；配對、加入、中途斷線重來；QR 被拍到但沒有 `S` 領不到；`collect` 回應丟了可重領、用過後不行；六位數不同不能確認；請求 10 分鐘到期 | 開關 `ONDEN_PEER_TRANSPORT` 關；業主打開才出現「加入我的裝置」 |
| 9 | **已做（PR #2039；收尾見第 6.1 節末「第 9 批收尾」）**：`services/peerExchange.ts` 的兩端（裝置的 `exchangeWithHub`；中心的 `answerHave`／`answerPull`／`takePush`）、`routes/peer.ts` 的 `POST /have`／`/pull`／`/push`（只認配對過的裝置憑證，開關關時 404；三條都寫輪替碼，所以是 POST）、桌面版的「現在同步」`POST /api/peer/hub/exchange`（`services/peerJoin.ts` `exchangeNow`，記錄在裝置的 `hub` 列）、中心的裝置紀錄就是 `sync_peers` 的 `device` 列（`peerCentre`）、A1–A6 的檢查（A6 用第 8 批的 `assertJoinable`）、`sender` 檢查、時鐘出口（N4）、分身偵測（N5，第 3.7 節的新做法，規則在 `services/peerTurn.ts`）、本機一次一個交換；裝置紀錄（撤除、分身、加入切點、範圍）在拉的唯讀快照與送的收包交易裡再讀一次。證明：同一個行程的兩個資料庫經傳輸介面跑全部故障注入（`peerExchange.integration.test.ts`），經組裝好的 app 與真的 `sync_peers` 跑交換與分身；兩個真行程經網路跑「加入後兩邊各寫、交換」（`peerJoinTwoProcess.integration.test.ts`）。和上文不同：A3 對「加入時快照帶的每一個標籤」各自要求不低於切點（收尾起讀 `sync_peers.served_labels`；之前的列沒有那一欄，照舊用中心現在帶的標籤）；A2 比 A1 先查；A1 數的是「列」不是「寫入」（2,000 則筆記的工作區：每次拉或送數 2,025 列，在事件鎖內約 35–50 毫秒，PGlite）。**原本還沒做、收尾已做**（PR「feat/peer-exchange-batch9-finish」，migration 299）：交換的收包換成分段收包 `receiveChangeBundle`、`push` 的請求大小上限、故障注入經兩個真行程、`sync_peers` 記加入時帶的標籤（細節在第 6.1 節末）。**還沒做**：業主選定分身（移除裝置已在第 10 批第一張做了）。**值班節點 N8 與第 2.13 節的證明已做**：值班在第 10 批第二張（`services/dutyNode.ts`，migration 263 的 `sync_peers.duty_taken_at`，不是 `duty_node` 單位）；outbox 裡往外送的效果與兩個行程的證明在第 6.1 節末「值班的缺口」。原文：交換：`have`／`pull`／`push`、`services/peerExchange.ts`、A1–A6、`sender` 檢查、時鐘出口（N4）、分身偵測（N5：重發同一個碼、本機一次只跑一個交換）、值班節點（N8：`duty_node` 單位，非值班的節點不啟動那幾個工作）；只有手動「現在同步」 | `routes/peer.ts`、`services/peerExchange.ts`、`services/peerAdmission.ts`、`server.ts` 的工作啟動 | 要（值班改在第 10 批第二張做：migration 263 的 `sync_peers.duty_taken_at`，不是 `duty_node` 單位） | 全部故障注入；兩邊在分開時都寫；交換兩輪之後再交換一輪什麼都不變；`push` 的 `sender` 不符拒絕；每個假設不成立各一則、恢復後自動接著來；第 3.7 節與第 2.13 節的證明 | 開關關 |
| 10 | **已做，分兩張（見第 6.1 節末「第 10 批第一張」「第 10 批第二張」）**：第一張（PR「feat/peer-transport-batch10」）排程與退避、關掉前推一次、狀態、「我的裝置」的清單／改名／移除；第二張（PR「feat/peer-transport-batch10b」，migration 263）桌面版的整份留下、清空、換號、重新加入、列出不同的筆記，中心還原的狀態機（路乙預設、路甲帶警告與「已加入」的配對確認、被比配對更早的備份還原後的 401 不說成「已移除」），值班移動。原文：排程、退避、`before-quit` 推一次、狀態、「我的裝置」畫面、移除、重新加入（N9：整份留下、清空、換號、加入、列出不同的筆記）、中心還原後的狀態機（第 3.6 節：路 乙預設；路 甲帶警告、經快照檔、「已加入」的配對確認）、中心不見時把值班移到這台 | `backgroundJobs.ts` 的一個工作、`packages/desktop/src/main.mjs`、前端設定頁、`services/peerAdmission.ts` | 否 | 退避的時間表；移除之後那台的推被拒、資料庫不變；被移除的裝置重新加入用新編號；中心還原之後路 甲、路 乙各一則（三個行程）；路 甲的警告不確認就不能繼續；值班移動之後只有一台在跑 | 開關關 |
| 11 | **已做（PR「feat/peer-browser-node」，見第 3.3 節末）**：瀏覽器版當節點（第 8 節第 3 題 2026-12-03 改為與第 10 批並行）。**2026-12-09 業主：「先走 App 外殼」**：先做 Android 外殼（Capacitor，`com.onden.local`）裡的瀏覽器版，App 的私有儲存；手機瀏覽器（`persist()`）之後，在那之前拿不到 `persist()` 的手機瀏覽器只能連線使用。只在外殼裡就能驗的前置（存檔成本 #2195、外殼的儲存與簽章、打包、記憶體、背景）先做；配對、交換在外殼裡的驗證與業主裝置上的真實資料試用等第一階段收斂。順序與關卡見[手機節點提案](phone-pglite-node-2026-11-30.md)第 6 節（A、B 兩段） | `browser/peerNode.ts`、`browser/worker.ts`、`services/peerJoin.ts`、`backgroundJobs.ts`、`scripts/build-browser.mjs`；`CORS_ORIGIN` 的說明在[瀏覽器版](../browser-app.md)第 20 節；外殼：`packages/frontend/capacitor.config.ts`、`android/` | 否 | 同第 9 批，裝置換成瀏覽器版；分頁中途關掉（`e2e/browser-app/peerNode.mjs`）；外殼裡 App 中途被殺。和原文不同：重新加入、值班移動不在瀏覽器版；中心被還原的情況沒有跑 | 開關關（建置時的 `ONDEN_PEER_TRANSPORT`） |
| 12 | 換中心（若需要） | — | 可能 | 舊中心、新中心、一台裝置三個行程 | 關 |

依賴（第 2 輪審查第 12 點、第 3 輪第 9 點）：4a 需要第 0 批（#1907，已合併；第 12 題已決定：(b)）；4b 需要 4a；4c 需要 4b（第 13 題已決定：甲）；第 7 批的鏡像證明需要 4b；第 6 批的進度存在它自己的 `sync_inbox`（原版放在第 8 批才建的 `sync_peers.partial`：改掉）；第 8 批（第一台加入）需要第 5 批（A6）。
**資料形狀升兩次，不合成一次**：第 2 批改快照的第一行（多帶來源清單）並把 `have` 改成逐標籤，升一次；第 5 批多了 8 個標籤，包能帶的東西變了，舊版收不下（`bundle_scope`），再升一次。兩次的原因不同，而且第 2 批照寫可以先派（第 2 輪審查），不必等第 5 批。

### 6.1 第 8 批留給第 9 批的介面（`PeerCtx`、`sync_peers`；第 8 批動工時先寫下，第 9 批照這個接）

`PeerCtx`（`packages/backend/src/types.ts`）是中心解析一把裝置憑證得到的東西，**不是 `ActorCtx`**（沒有 `id`、`type`，任何要人的函式型別上就收不下它）：

```ts
type PeerCtx = {
  readonly kind: "peer";
  readonly peerId: string;      // 中心那一列 sync_peers.id
  readonly peerNode: string;    // 那台裝置的節點編號（sync_peers.peer_node）；push 的 sender 必須等於它
  readonly workspaceId: string; // 交換的工作區
};
// 路由裡：const peer = requirePeer(c.get("peer"), c.get("actor"));   // 什麼都沒帶 401；權杖、臨時工作階段、登入的人 403；c.get("actor") 對裝置的請求永遠是 null
```

`sync_peers`（migration 233，`node-local`，不跟著快照與包走）一張表兩種列，`peer_role` 說「這一列描述的是對方的什麼」：
中心上每台裝置一列（`peer_role = 'device'`），裝置上只有一列（`peer_role = 'hub'`，它的中心；部分唯一索引保證最多一列）。

| 欄 | 型別 | 中心的 `device` 列 | 裝置的 `hub` 列 |
| --- | --- | --- | --- |
| `id` | uuid | `PeerCtx.peerId` | — |
| `workspace_id` | uuid，**沒有外鍵** | 這個工作區 | 中心的工作區（加入前裝置還是空殼，加入後兩邊相同；所以不掛外鍵） |
| `peer_role` | `'device'` / `'hub'` | `device` | `hub` |
| `peer_node`、`own_node_at_pairing` | text | 裝置的編號；配對時中心自己的編號 | 中心的編號；配對時裝置自己的編號 |
| `name`、`kind` | text；`kind` ∈ `desktop`／`browser`／`server` | 業主看得到的名字與種類 | 同左 |
| `hub_url` | text | null | 中心的網址（只准連它：`services/hubCall.ts`） |
| `credential_hash`、`credential_used_at` | text 唯一；timestamptz | 憑證的 SHA-256；第一次用的時間（null＝還沒用，`collect` 才能重領） | null |
| `credential` | text | null | 憑證明文（第 3.1 節寫桌面版放 `secrets.json`：改放這裡，理由見第 8 批的 PR） |
| `served_cut` | bigint | 加入前最後一次給這台的快照切點；`joined` 報的切點必須等於它 | null |
| `joined_cut`、`joined_from` | bigint；text（節點編號） | 加入的切點；快照的來源（中心自己） | 中心記下加入之後一起寫（切點；中心的編號）；兩者都有才算加入。在那之前，這台握有的切點是加入自己的紀錄（`sync_join`，`stampedSnapshotStream.ts` `joinedCut`）：匯入完成後停掉、或中心的回答丟了，重開之後只再報一次切點，不重拿快照 |
| `turn`、`turn_pending` | text | 第 9 批（第 3.7 節）：`turn` 存帶回來的碼的雜湊，`turn_pending` 存碼本身（回應丟了時重發同一個碼；業主 2026-11-28 照第 9 批的做法定） | 第 9 批：手上的碼 |
| `clone_suspected_at` | timestamptz | 第 9 批：看到一個兩者都不是的碼時寫上（兩份副本，或被倒回）；業主選「留這一台」時清空。有值時每一步都拒絕 | — |
| `scope` | text，只能是 `all` | A1 | 同左 |
| `last_success_at`、`last_attempt_at`、`last_refusal_code`、`last_refusal_at`、`last_peer_have`、`next_try_at`、`failures` | 第 2.3 節 | 第 9、10 批寫 | 同左 |
| `revoked_at` | timestamptz | 有值就一律拒絕（解析憑證時就不認） | — |

`sync_peer_requests`（migration 234，`node-local`，只在中心）：一筆配對請求（`id` 就是 QR 上的請求編號；`secret_hash` 是 `S` 的 SHA-256；10 分鐘到期；確認後 `peer_id` 指向它建的那一列 `sync_peers`）。第 9 批不需要讀它。

第 9 批要用的入口：中心 `requirePeer`（`routes/peer.ts` 的路由一律先呼叫）與 `peerTransportOn()`（`services/peerAdmission.ts`；第 9 批的分支另寫了一份，兩批都進 main 時留一份）；
裝置 `readHubLink()`（`services/peerJoin.ts`：這台的 `hub` 列，沒加入過是 null；第 8 批沒有外部呼叫者，所以還沒 export，第 9 批接上時加 `export`）與 `callHub(hubUrl, path, init)`（`services/hubCall.ts`：只打 `hub_url`、帶 `Bearer <credential>`、不跟轉址、`timeoutMs` 限制等回應的時間；沒有回應丟 `peer_unreachable`）。
第 9 批的 `DeviceRecords`（中心的 `device` 列：`read`、同一列的鎖下讀改寫的 `change`、`note`）、`HubRecords`（裝置的 `hub` 列：`read`、提交之後才回傳的 `keepTurn`、`note`）、`HubTransport`（`callHub` 上的 have／pull／push）
與 `routes/peer.ts` 的三條路由，等兩批都在 main 上再寫（每一個都只有十幾行）：第 8 批先寫會是沒有呼叫者的程式（`unused:check` 擋，基準只准減），而那三條路由要呼叫的 `answerHave`／`answerPull`／`takePush` 還不在 main 上。
`turn`／`turn_pending`／`clone_suspected_at` 與退避欄位第 8 批建好但不寫；第 9 批若要多欄，另寫 migration，不改 233。

#### 第 8 批：已做（PR「feat/peer-pairing-8」）

照第 3.1、3.2、3.8 節與上表做；開關 `ONDEN_PEER_TRANSPORT` 預設關（關著時 `/api/peer/*` 一律 404／401，不解析裝置憑證，沒有公開路徑，畫面什麼都不出現）。和本文不同的地方：

- **加入額度不是「用一次就沒」**：快照可以重拿，直到裝置報 `joined`（「中途斷線重來」要它）；每一次拿到結尾的快照記下切點（`served_cut`），`joined` 報的切點必須等於它，同一切點再報一次回成功、什麼都不改。第一次拿快照時憑證標成「用過了」，之後 `collect` 一律拒絕。
- **裝置的切點從加入自己的紀錄讀**：`hub` 列的 `joined_cut` 與 `joined_from` 在中心記下之後才一起寫；在那之前切點從 `sync_join` 讀（`joinedCut`）。所以裝置匯入完成、還沒告訴中心就停掉，重開之後按一次「拿取筆記」只再報切點，不重拿快照（兩個行程的測試在那一刻停掉裝置再重開）。
- **打錯數字在一個交易裡算**：鎖住那筆請求（`FOR UPDATE`，也在工作區的事件鎖下）比對、計次、第三次作廢、或接納，一起提交；打錯的那次先提交計次再回拒絕。同時送來很多個錯的數字，最多比錯 3 次，其餘直接回「已作廢」。
- **請求結束的三種回答**：打錯三次作廢 `peer_request_voided`（409）、10 分鐘到了 `peer_request_expired`（410）、沒有這筆或已確認 `peer_request_unknown`（404）。業主的頁面和握有 `S` 的裝置看得到前兩種；沒有 `S` 的人一律只看到第三種。畫面上兩句不同的話。
- **每個來源位址的限制**：來源位址是 nginx 寫進 `X-Real-IP` 的（`authClientIp.ts` `clientAddress`，和登入限流同一個標頭）；中心前面還有 `tailscale serve` 時它可能一律是同一個位址，那時「每個來源 5 筆」等於大家共用。便宜的檢查（輸入格式、是不是中心自己、名額）在拿事件鎖之前先做一次，鎖下再數一次名額。
- **公開的兩步不給權杖與臨時工作階段**：開關開著時 `pair/request`、`pair/collect` 不用登入；帶了 AI 的權杖照樣只能打 `/api/mcp`（403 `token_scope`），臨時工作階段由「只給人」的規則拒絕（`requirePerson`）。
- **A1 在讀快照的那個交易裡判斷**：拿快照前先查一次（不花憑證的第一次使用），讀快照的唯讀交易裡、讀第一列之前再查一次（`SnapshotGate.check`），判斷的就是交出去的那個狀態。
- **憑證不放 `secrets.json`**：裝置的憑證放在它自己的 `hub` 列。資料庫本來就有全部筆記的明文，另一個檔案多擋不到什麼；交換讀的也是這一列。
- **`S` 只在裝置的記憶體**：配對到一半重開 Onden 就重新開始（中心那筆請求 10 分鐘後自己失效）。
- **六位數要業主親手輸入**（業主 2026-11-28；第 5.2 節的草圖是「比對」，改了）：數字由請求編號與 `S` 的雜湊導出，只有裝置的畫面顯示；手機的確認頁不拿到數字，只有說明與輸入框，中心比對業主輸入的值。打錯一次記在那筆請求上（`wrong_codes`，其他什麼都不變、確認票不花）；第三次打錯那筆請求立刻作廢（`peer_request_voided`），要在裝置上重新開始。
- **A6** 寫成產品程式 `spine/carriedTables.ts` 的一個函式 `assertTablesCarried`（第 5 批的 PR #1992 曾把同一個檢查放在測試裡，第 8 批併入 main 時刪掉那一份，清單與反向對照併進 `peerAssumptionTables.integration`）。`rss_seen` 在 migration 253 跟著包走之後它成立：中心不因表拒絕加入，加入的測試開關 `ONDEN_TEST_PEER_TABLES_WAIVED` 已連同使用處刪掉；拒絕路徑的測試改成拿掉一個印章觸發器來驅動。
- **A1 在加入時也查**（業主 2026-11-28）：工作區裡有業主讀不到的共用空間時，快照拒絕 `peer_assumption_scope`（和交換同一個代碼），回應帶 `spaces`（空間 id，給第 10 批的畫面列名字，不顯示 id）。別人的個人空間不在這裡查：那是 A2，交換時查。
- **新資料庫不留沒用過的「受限」空間**（業主 2026-11-28）：從零遷移的資料庫（桌面版、瀏覽器版、沒有從 `db/schema.sql` 起的伺服器）都有一個 migration 094 做的「受限」空間；那時還沒有業主，所以它沒有成員、沒有內容、誰都讀不到，A1 因此擋住加入（「共用」空間本來就有業主）。migration 233 刪掉它，條件很嚴：094 做的（共用、不是預設、名字「受限」、沒有擁有者、沒有被刪過）、從沒被寫過（每個標記都是起始標記）、什麼都沒有（沒有成員、筆記、任何以欄位指向它的列或事件），而且它的編號不在任何 JSON 或文字值裡（標記的 meta 與 kept_value、筆記的 tag_schema／collection_views／presentation、屬性值、功能設定、AI 建議、發布快照、個人偏好與模組設定、事件的 payload 與 tx_meta）。有任何東西就不碰；檔頭有唯讀預覽查詢，並寫明測試查到哪裡（`space_id`／`*_space_id` 欄位對資料庫逐一比；JSON 與文字那份清單是手寫的，之後新加的這種欄位要自己加進去）。
- **加入畫面只在桌面版**：後端啟動時看 `ONDEN_DESKTOP_DATA_DIR`（桌面版的外殼才設），有才掛 `/api/peer/hub/*`；伺服器是中心，根本沒有這幾條路由（`writePermissionMatrix` 斷言）。它們的權限矩陣在 `peerPairing.integration`（那個行程的後端以桌面版身分啟動），成功的路（配對、取消、領取、加入）在兩個行程的測試。
- 手機上的確認是伺服器網頁的一個對話框：QR 的內容是 `<伺服器網址>/?pair=<請求編號>`，頁面在開機時讀一次、從網址列拿掉，登入之後問。

#### 第 10 批第一張：已做（PR「feat/peer-transport-batch10」，不需要 migration）

照第 2.4、2.5、3.5、5.1–5.3 節做；開關照舊預設關。和本文不同的地方：

- **排程**在 `services/peerSchedule.ts`（`backgroundJobs.ts` 的一個工作 `peer-exchange`，每 5 秒看一次 `hub` 列，只有桌面版的後端啟動它：`server.ts`）。「寫入之後」看的是這個資料庫的寫入計數（`sync_clock.next_seq`）有沒有動，不是逐筆通知；收包時合併不編號，只有合併重送的列（`allocateMergeStamp`）會編號，那些本來就是要送回中心的寫入，所以會多一次交換、之後就停。退避、拒絕的分類（一分鐘後、照時鐘再問、停下等業主）照第 2.5 節，表在檔頭；不認得的代碼一律停下。`next_try_at`、`failures` 記在 `hub` 列（`services/peerJoin.ts` `noteOnHubRow`）。
- **關掉前推一次**不在 `main.mjs` 的 `before-quit`：那個掛鉤本來就停後端，後端關資料庫時先跑 `onBeforePoolEnd` 的工作（`dbClose.ts`），排程在那裡登記「關之前交換一次，最多等 3 秒」（這 3 秒包在 `dbClose.ts` 等所有關閉工作的 5 秒裡面，不是另外加上去；5 秒在 `serverEntry.mjs` 8 秒的強制結束之內）。交換一次只跑一個：關的時候剛好有排程中的交換在跑，關之前那一次排在它後面，可能來不及開始（那時正在跑的那一次就是最後一次推）。不論哪種，關閉都有上限、不丟資料。桌面版外殼沒有改。
- **「我的裝置」的路由**是 `GET /api/peer/devices`、`PATCH`／`DELETE /api/peer/devices/:id`（本文寫 `/api/me/devices`）：和其他裝置路由同一個開關、同一張權限矩陣。服務在 `services/peerAdmission.ts`（`listMyDevices`、`renameMyDevice`、`removeMyDevice`）。移除照第 3.5 節，`sync_origins` 改 `'revoked'` 的是 `spine/stampedImport.ts` 新的 `revokeSyncNode`（只加一個函式，沒有改收包）。移除重複按一次回同樣的答案。
- **清單（2026-12-24）**：「我的裝置」的內容由一個地方回答（`services/myDevices.ts`，`GET /api/me/devices`，一列一個 `MyDeviceRow`），畫面只負責畫：第一列是伺服器（名稱是它的網址，標「伺服器」）；接著是本人現在連著的瀏覽器與 app（開著的事件串流，只記在記憶體、不儲存；同一台的多個分頁算一列，目前這台標「這台裝置」；別人、AI 金鑰、臨時工作階段都看不到也不算）；最後是加入過的電腦。加入的電腦不向中心開事件串流，所以不會同時出現在「連著的」裡；在它自己的畫面上，中心把發問那台標成 `self`，清單只有伺服器與電腦清單，不列中心上連著的瀏覽器。
- **畫面**：設定 › 空間與成員裡擁有者名字下的「我的裝置」，以及設定 › 資料與備份同名的一列（`settings/MyDevicesSetting.tsx`；沒有伺服器的試用版不出現）；桌面版加入之後同一列換成同步狀態與「現在同步」（`settings/JoinDevicesSetting.tsx`）。句子在 `lib/peerStatus.ts`，代碼只用來選句子。兩邊共用的形狀在 `@onden/markdown/contract`（`PeerHubSync`、`PeerDevice`）。
- **沒做的**：桌面版的「其他裝置（伺服器上看到的）」清單；分身時讓業主選「留哪一台」（現在是移除、重新加入）；收包換成分段的 `receiveChangeBundle` 與 `push` 的大小上限（第 9 批留下的；第 9 批收尾已做）；桌面版的整份留下、清空、換號、列出不同的筆記（後端只證明了「被移除的裝置用新編號重新加入可以交換、舊編號一律被拒」）；中心還原的狀態機、值班移動（第二張）。
- **交給第二張**：伺服器從比配對更早的備份還原之後，那一列 `sync_peers` 不在了，裝置的憑證解析不到、收到 401，畫面會說「這台已從你的裝置移除」，其實是伺服器還原過。第二張的中心還原狀態機要分出這種情況（例如 401 之後再問一次中心的節點編號）。

#### 第 10 批第二張：已做（PR「feat/peer-transport-batch10b」，migration 263）

照第 2.13、3.5、3.6、5.1 節做；開關照舊預設關。和本文不同的地方：

- **清空在桌面版後端的入口做，不在外殼**：業主按「這台重新加入」，後端（`services/peerRejoin.ts` `leaveForRejoin`）先把這台每一則筆記的編號、標題與人看到的內文（`services/shownBody.ts`）寫到 `<userData>/rejoin/kept-<時間>.json`，最後寫 `rejoin-asked.json`；畫面請外殼重新開啟 Onden（`preload.cjs` 的 `app.relaunch`，`main.mjs` `registerAppBridge`），視窗真的關掉外殼才改名成 `rejoin-requested.json`（使用者按「留下」就刪掉，`rejoin.mjs` `settleRejoin`）。後端入口 `serverEntry.mjs` 在打開資料庫之前呼叫 `rejoin.mjs` `clearForRejoinIfAsked`：整個 `pgdata` 改名搬進 `backups/before-rejoin-<時間>/`（同一個磁碟上改名，不複製），記成一份 `kind: "rejoin"` 的備份（選單的還原列得出來，自動清理不刪），換一個空的 `pgdata`。步驟的順序讓任一步被關掉都接得下去。空的資料庫第一次寫入時取新的節點編號，所以這台照第一次加入的步驟重新註冊本機帳號、配對、加入。
- **列出不同的筆記**比的是人看到的內文（不是勝出的頭），清單是那份留下的檔案對現在這台；「放回這一份」是一筆普通的寫入：筆記還在就經 `updateNode`，以畫面顯示的「現在」為基底、重疊就拒絕（`onConflict: "refuse"`），不在了就建一則新筆記。「都看完了」把那份清單改名，不刪。標籤與系統列也在比的範圍裡（讀的是 `readPolicy` 的可讀集合，沒有另寫一份「哪些是筆記」）。
- **中心被比配對更早的備份還原**：那份備份沒有這台的 `sync_peers` 列，憑證解析不到，中心回 401。裝置收到 401（或 `peer_unknown`、`peer_revoked`）時再問一次中心的節點編號（新的公開路由 `GET /api/peer/node`，開關開著才公開；`services/peerAdmission.ts` `centreNode`）：和配對時一樣＝真的被移除；不一樣＝中心還原過，結果記成 `peer_hub_changed`。
- **路甲的「已加入」配對**不另開路由：同一條配對，裝置帶 `rebuilt: true`，而且一定要帶 `understood: true`（警告打過勾，否則 422 `peer_rebuild_unconfirmed`），只在這台最後一次交換看到中心還原過時才准（`peer_hub_not_restored`）。中心自己判斷：請求的節點編號就是自己 `sync_join` 的來源時算「已加入」（`pairingKindOf` 回 `"rebuilt"`），不再接納（它本來就是快照的來源 `'snapshot'`）、`sync_peers` 那一列直接寫 `joined_cut = 0`、`joined_from = 那台`，不發快照；手機的確認頁說「這台伺服器是用那台電腦的檔案建的」。裝置領到憑證後把原本那一列 `hub` 原地換成新的中心（不刪列），並經 `admitRebuiltHub` 接納新中心為寄件者。新伺服器開檔案用今天的 `POST /api/snapshot`；**伺服器網頁上還沒有開檔案的畫面**（只有瀏覽器版有），三個行程的測試走那條路由。
- **值班（第 2.13 節）不放在複製的狀態裡，改成 `sync_peers.duty_taken_at`（migration 263，`node-local`）＋交換時說一聲**：複製的單位要動合併核心與資料形狀，和永久刪除第 4–6 批改的地方重疊。規則在 `services/dutyNode.ts`：開關關著時每台照舊都跑；加入過的桌面版只有業主在這台按「改在這台跑」才跑；中心在它沒移除的裝置裡有一台說「我在跑」時不跑。裝置每次 `have` 帶 `duty`，中心記在那台的 `device` 列。四個有外部效果的工作（訂閱、外部行事曆、推播提醒、任務排程）的每一輪都經 `onlyOnDuty` 問一次。業主在伺服器連不上滿 3 天時看到「改在這台跑」；改回伺服器在那台電腦上按。被移除的裝置，它的話跟著那一列失效，中心自己接回來。清空重新加入的電腦換了新編號，舊編號那一列（離開太久、可能有兩份時中心沒有撤銷它）還留著它最後說的「我在跑」，那台再也不會替它改口：伺服器的「我的裝置」因此有「改回這台伺服器跑」（`POST /api/peer/devices/:id/duty-back`，`dutyNode.ts` `takeDutyBack`，清掉畫面上說「在跑」的那一台的值班；請求點名那一台，所以跨工作區的寫入掃描照常拒絕別人的編號）；還在用、仍然說「我在跑」的電腦下次交換會再接回去，畫面寫明。中心只在值有變時才寫那一列。
- **證明**：`peerHubRestoreThreeProcess.integration.test.ts`（中心、桌面版後端入口、還原或重新架好的中心，最多三個同時跑）走過：被移除之後的同步說「已移除」、中心什麼都沒收；清空、整份留在備份、用新編號重新加入（中心認得舊編號，同一個編號會被拒）、列出中心沒有的那一則並放回；中心從比配對更早的備份還原，401 被說成「伺服器還原過」；路乙重新加入並列出還原的中心沒有的筆記；路甲沒打勾被拒、打勾後經快照檔與「已加入」配對、兩邊互相交換；值班移到裝置後只有裝置在跑、移回後只有中心。`peerScheduleHub.integration` 補 401 三種回答與值班規則；桌面版 `test/rejoin.test.mjs` 補清空的每一個中斷點。
- **沒做的**：伺服器網頁上開快照檔的畫面；桌面版的「其他裝置」清單；分身時讓業主選留哪一台；收包換成分段的 `receiveChangeBundle` 與 `push` 的大小上限（第 9 批留下的；第 9 批收尾已做）；「伺服器還原過」那一句沒有寫「這台有 N 則伺服器沒有的修改」（還原過的中心不回答，算不出來）。

#### 第 9 批收尾：已做（PR「feat/peer-exchange-batch9-finish」，migration 299）

照第 2.2、2.5、2.10 節與第 6 節第 9 列「還沒做」的四項做；開關照舊預設關。和本文不同的地方：

- **兩端收包都經 `receiveChangeBundle`**（`services/peerExchange.ts`：中心 `takePush`、裝置 `thisDevice().take`）：一個交易至多一段（100 列或 1 MB，或一個不能分的組），不再整包在事件鎖下一個交易，N7 的疑慮在交換上解除。推的回答仍等每一段收完才回（本文第 2.10 節寫的 `taken: queued` 沒做：裝置照舊拿到 `stored`／`advanced`；大包超過 nginx 的 120 秒時裝置看到沒有回應、照退避重試，中心這時回 `peer_busy`，收完之後那一次推什麼都不存）。
- **中心在哪裡查裝置**：放第一頁之前，在事件鎖下查一次（不成立就什麼都不留，連收件匣的結果列都沒有）；計畫寫完、把這一包標成「已計畫」的那個交易裡再查一次（`spine/stampedImport.ts` `SegmentOptions.admit`，同一把事件鎖）。這個交易提交之後，這一包就是中心自己的，之後被移除也照樣收完（和「移除提交之前收下的推」一樣）；在那之前被移除、分身、或 A1／A2／A6 不成立，整包拒絕、什麼都不收。這次請求在計畫時遇到不是拒絕的失敗（連線斷了、逾時），或中心在計畫完之前重開，收件匣留著頁；計時器與開機時接手的那一方沒有裝置可查，所以收件匣的標頭記著「這一包要查過寄件者才接受」，接手的一方不計畫、整包放棄（`inbox_sender_unchecked`，算「同一包可以再送」），裝置下一次推再送一次（note-ae 審查指出：原本會不查 A1／A2／A6 與分身就收完）。
- **瀏覽器版也接著收**（第 11 批的瀏覽器版比這張先合）：裝置一改成分段收包，分頁在收包途中關掉會在存下的副本留下半包，不接著收的話之後每一次交換都是 `peer_busy`。`server.ts` 的週期工作搬成 `services/stampedJoin.ts` `startResumingReceivedChangeBundles`，伺服器、桌面版與瀏覽器版（是裝置時，`browser/peerNode.ts` `startPeerNode`，排程之前）都啟動它；瀏覽器版因此是加入服務的呼叫者（`stampedImport.guard.test.ts` 的只減清單，業主 2026-12-13 決定）。守門 `browserPeerInbox.guard.test.ts` 看 `startPeerNode` 的程式本身（註解裡的名字不算）。**沒測到**：瀏覽器版收包途中真的關分頁、下次打開接著收完的 e2e（`e2e/browser-app/peerNode.mjs` 沒有跑，見[瀏覽器版](../browser-app.md)第 20 節）。
- **`push` 的上限是一般請求的上限**（`PEER_PUSH_MAX_BYTES`＝`@onden/markdown` 的 `MAX_REQUEST_BYTES`，20 MB；nginx 對 `/api/` 也是 20 MB）：路由在讀本體之前擋（`hono/body-limit`），回 413 `peer_push_too_large`，什麼都沒讀、沒記、輪替碼不動；裝置送之前自己量，超過就停在同一個代碼、不送、不花輪替碼（不然 nginx 回的 413 是一頁 HTML，裝置只能當成沒有回應、一直重試）。**一包超過 20 MB 分成幾個請求送**（`spine/pushRequests.ts`，交換版本 4）：裝置把包的頁分裝成幾個不超過上限的請求，除最後一個外帶 `more`；中心只把那些頁放進收件匣（什麼都沒收、進度不動，這段期間別的交換回 `peer_busy`），最後一個請求到了才把全部當一包收。兩個請求之間斷線不續傳：裝置下次整包重送（內容可能已變），中心在下一次 `have` 丟掉舊的；一直沒回來的，收件匣的計時器照原本的等待時間（10 分鐘）放棄。對較舊的中心照舊只送一個請求，超過就停在 `peer_push_too_large`；單獨一頁放不進一個請求也一樣。
- **被拒的包連合併次數都不留**：分段收包的計畫在一個交易裡開合併、查包、提交，所以一包在試跑或之後被拒時 `sync_clock.merge_batches` 已經多了 1（第 6 批起就這樣；這批把交換換過去之後，「拒絕後資料庫沒變」的測試抓到）。現在那個只讀的交易查完就回滾。
- **`sync_peers.served_labels`**（migration 299，`node-local`）：中心在快照送到結尾、記下 `served_cut` 的同一個交易裡，記下那份快照帶的標籤（中心那時的 `CARRIED_LABELS`）。裝置只能在 `served_cut` 加入，所以加入之後這就是它握有到切點的標籤；A3 只對這份清單逐標籤要求，中心升級後新帶的標籤從 0 開始、不要求重新加入。沒有這一欄的舊列（加入早於 299，或第 3.6 節路甲以切點 0 加入）照舊用中心現在帶的標籤（偏向拒絕）。清單裡中心現在已不帶的標籤（之後某版拿掉或改名）不要求：那個標籤不會出現在任何裝置的 `have` 裡。
- **兩個真行程的故障注入**（`peerExchangeTwoProcess.integration.test.ts`：中心是 `server.ts`，真 Postgres 時接真的資料庫、PGlite 時是磁碟上的資料夾；裝置是桌面版的後端入口、PGlite 在磁碟上；中間一個測試控制的代理）：拉的回答傳到一半斷掉、推的請求傳到一半斷掉、推的回答丟了；同一個推送兩次、推裡同一頁兩次；拉與推的頁順序反過來（每包多於一頁）；裝置的時鐘快 10.5 分鐘與中心的時鐘快 10.5 分鐘（兩邊都先停在 `peer_clock_apart`；校正之後，快的那台寫的東西被另一邊以 `stamp_clock_ahead` 拒收，等真實時間追上之後才過）；把裝置的資料夾放回較早的副本（`peer_clone_suspected`）。每一種拒絕之後另一邊沒有變（真 Postgres 時直接讀中心的資料庫比對每一列、標記、來源、時鐘與事件）。裝置自己的排程會在測試之外自己交換，代理只放行測試按的那一次（其他的回一個排程不認得的代碼，排程因此停下）。中心被還原仍是 `peerHubRestoreThreeProcess.integration.test.ts`。
- **還沒做**：裝置那一端的時鐘模擬只移動應用程式的 `Date.now()` 與 `new Date()`，資料庫自己的 `clock_timestamp()` 不動（測試的寫入都走應用程式的標記）；真機上兩台的時鐘不同沒有量過。

#### 值班的缺口：已做（PR「fix/peer-duty-gaps」，不需要 migration）

照第 2.13 節，沿用第 10 批第二張每台自己記的 `sync_peers.duty_taken_at`（`services/dutyNode.ts`）。逐一查過的背景工作：

| 工作 | 會不會碰到這台以外 | 怎麼做 |
| --- | --- | --- |
| outbox `github_backup` | 會（推到 GitHub） | 只在值班的那台送（`OutboxEffect.onDutyOnly`，`services/outbox.ts` `kindsHeldOffDuty`）。**收包時會排**：收進來的每一則內文都排一筆（`services/receivedDerivation.ts` 第 5 步），所以沒有這條規則時每台都推 |
| outbox `pages_push` | 會（部署到靜態主機） | **每台照舊、不扣下**：只在有人在這台按「發布」時排，部署的是這台自己的發布快照（`publish_snapshots` 每台各自）。扣到值班移過來才送，會把另一台在這期間部署的較新網站換回舊的（審查第 1 輪第 1 點），所以照發布的先後當下送 |
| outbox `git_commit`、`site_bundle`、`embed`、`embed_backfill`、`block_anchor_recover`、`tag_pack` | 不會（這台自己的 git、網站副本、向量、錨點；套件安裝是這台的寫入） | 每台照舊 |
| outbox `site_rebuild` | 不會（只把 `pages_push` 排進去） | 每台照舊；它排的推送照上面的規則 |
| outbox `rss_fetch` | 只讀外面的訂閱 | 排程的那一輪已經只在值班的那台跑（第 10 批第二張）；人在這台加訂閱時的第一次抓照舊 |
| outbox `agent_session_run` | 會（用業主自己的 API 金鑰呼叫模型） | 每台照舊：只在有人在這台要求時排，收包不會排，也不會兩台各排一次 |
| `dispatcher-catchup`（`services/dispatcherQueue.ts`） | 不會（補完這台自己當掉前那一筆寫入的屬性與行為） | 每台照舊 |
| semantic 模組的 `startBackground` | 不會（只排 `embed_backfill`） | 每台照舊 |

- **不在值班時**：`github_backup` 的列留在 outbox，原樣不動（不用掉次數、不退避、不寫錯誤）；值班回到這台後下一輪（5 秒內）送出，每列一次。讀不到值班規則時也留著（寧可晚一輪，不讓可能不在值班的那台送）。`services/dutyNode.ts` 用到時才載（它經 `peerAdmission.ts`、`receivedDerivation.ts` 又會載到 `outbox.ts`）。
- **一輪送到一半值班移走**：一輪最多 20 列、每列最長幾分鐘，所以 `onDutyOnly` 的每一列送出前再問一次值班；移走了就原樣留著（`dutyOutbox` 釘住）。
- **開關關著時也有的改變**：「內容一樣不 commit」不看開關，單機的伺服器也一樣：存檔的內文 GitHub 已經有時，不再多一個 commit（也不再觸發 Actions），每次推送多一次讀檔。大於 1 MB 的檔用 object 格式讀（預設格式對 1–100 MB 回 403 `too_large`）；仍回 `too_large` 時當成「不知道」，照舊 commit，不會變成死信。
- **量與畫面**：常態不值班的桌面版，每則碰過的筆記留一筆帶整份內文的待送列（每則一筆，有上限），每輪 drain 先掃過再排除；不值班的那台按「核准」或「重試死信」後的立即送出什麼都不做，畫面沒說在等值班。都留給之後。
- **值班移過來、還沒交換之前**：桌面版留著的是它當時知道的內文；若那則筆記在伺服器上又改過、已推了較新的，桌面版會先把舊版 commit 上去，下次交換收到新版再 commit 一次（最後對，中間多兩個 commit）。所以「改在這台跑」之前先同步一次；每次推送多一次讀檔（`getContent`），GitHub API 用量約兩倍，大量匯入後補送時可能碰到上限。
- **留著的列在值班移過來時送出，不重送**：每台都為自己有的每一次存檔排一筆，值班移過來時送的多半是對方早已推過的同一份內文。外掛（`octokit-commit-multiple-files`）每次呼叫都做一個 commit，連內容一樣的也做；所以 `services/githubBackup.ts` 先問 GitHub 那個檔現在的 blob id（`getContent`），一樣就不 commit（`gitBlobSha` 搬到 `utils.ts`，網站推送也用它）。這也補上 outbox 檔頭說的「重送一樣的內容不會有變化」原本不成立的地方。
- **證明**：`dutyOutbox.integration.test.ts`（同一個行程的兩個資料庫：收包排了 GitHub 推送；不在值班時做本機 commit 與在這台按的部署，推送原樣留著；值班後送一次；中心在裝置值班時也留著；開關關著時照舊都送）；`dutyTwoProcess.integration.test.ts`（兩個真行程：中心與桌面版自己的後端入口，跑一天半的模擬時間，在 web-push 的最後一步與一個兩邊共用的假 GitHub 儲存庫數：三個提醒各推一次、都由當時值班的那台推；四則筆記各 commit 一次，寫在哪一台、值班在哪一台都一樣）；`githubBackup.test.ts`（內容一樣不 commit；讀不到現況時丟出讓 outbox 再試）。
- **已知缺口，等業主決定**（`dutyTwoProcess` 照現況釘住：接手的那台再推一次；不用 `it.fails`，因為它會把途中任何錯都當成預期失敗）：提醒的「推過了」（`push_reminder_sent`）與訂閱（`push_subscriptions`）都是每台自己的（`spine/syncClasses.json` 標 `undecided`）。值班在一個提醒時刻之後 12 小時內移交，接手的那台會補推那個提醒給它自己的訂閱。另一面：手機只在伺服器上訂閱，所以值班在桌面版時，那段時間的提醒手機收不到（值班回到伺服器時，12 小時內的會補推）。要讓「哪支手機由哪台推」成立，得先決定這兩張表跟不跟著包走；這張 PR 不改。
- **順手看到、沒改的**：內文是空的筆記（例如獨立任務）的 GitHub 備份每次都被外掛拒絕（`No file contents provided`），會重試一天後變成死信——不是這張 PR 造成的。

每一批都在 PR 說明寫「實作提案：docs/architecture/proposals/own-node-transport-2026-11-22.md」，並把這份文件對應的段落改成「已做」。

## 7. 對業主的真實資料打開

**先收的唯讀數字**（在 VPS 上，只讀）：

- 每張帶標記的表的列數、標記數、`sync_stamp_heads` 列數（應該是 0：今天沒有交換）、`readUnsendable` 的結果（應該是空的）。
- 最大的筆記（內文長度、錨點數、錨點單位的位元組）、最大的子樹、最大的空間的筆記數、最大的一次匯入的列數：對照第 4 節的門檻與第 2.10 節的分段上限。
- 在 VPS 上讀一次完整快照的時間與位元組（今天的 `GET /api/snapshot`，要重新輸入密碼）；在桌面版上加入同一份快照的時間。
- 一次普通存檔之後的包的大小（第 4 節第 16 項）。
- `actors` 裡的人數、未領邀請數、A1 的扣下計數（假設會不會一打開就擋住）。

**打開之前的備份**：VPS 用既有的 `scripts/backup-vps.sh`，並用 `scripts/restore-drill.sh` 確認那份備份還原得起來（還原後節點編號會換：這正是要的）；桌面版用**它自己的備份**（第 3 批之後還原會換號；不要手動複製資料夾，那會變成分身：第 3.7 節）。兩份都記在 `docs/deploy-log.md`。

**順序**：第 10 批做完（有移除、有重新加入、有中心還原的兩條路）才在真資料上打開。VPS 開開關 → 一台桌面版加入 → ~~只用手動「現在同步」一週 → 再開排程~~ → 第二台裝置。
**擁有者 2026-12-03 改了這一段**（在 note-3c 的工作階段，回「跳過：一加入就自動同步」）：不經過只用手動同步的一週，**一加入就自動同步**，第一次用真資料時也一樣；【推論】建議產品的預設也是配對加入之後就自動同步（第 10 批的排程預設開著）；擁有者回的是真資料上第一次打開的順序，產品預設沒有另外說過，要改成已決定先問擁有者。打開之前的備份與還原演練（上面）照舊。

**關掉（回復）是什麼意思**：

- 關開關＝停止排程、`/api/peer/*` 回 404；每台留著自己的副本，**之後各寫各的**。再打開時照 `have` 接著交換，關掉期間雙方寫的都會合併（衝突照留）；前提是沒有任何一邊被還原（A5）、沒有超過 90 天（決定 5）。
- 想回到「打開之前」的樣子（例如交換弄壞了東西）：用打開之前的備份還原 VPS——中心換了新編號（A5 不成立），裝置自動停下、走第 3.6 節：選路 乙（裝置重新加入、先匯出）。**這會丟掉打開之後在伺服器上寫的東西**（匯出的那份可以手動找回），所以只在資料真的壞掉時用。
- 不提供「把某台的合併撤銷」：合併不是可以單獨撤的操作；要救的是個別筆記時用版本歷史（但版本歷史今天不跨裝置，第 0 節第 7 點）。

## 8. 業主的決定（已決定，2026-11-22）

業主 2026-11-22 對本節全部題目回答「都按建議 不行之後改」（由審查者 note-91 在 PR #1936 轉述）：每一題照下面的建議。第 2.14 節的另外兩個小題（匯出與網站顯示哪一個、打勾是否直接改任務）沒有逐題念給業主，以「都按建議」概括同意，**未逐題確認**。下面保留每一題原本的兩個選項與後果，供「不行之後改」時重看。

1. **第一階段的節點就是 VPS（中心）＋桌面版，手機維持伺服器網頁的鏡像？**
    **已決定（2026-11-22）：是。**（2026-12-03 已改：手機、平板、桌機、網頁都是節點，見[手機節點提案](phone-pglite-node-2026-11-30.md)第 8 節第 4、6 題。）
   建議：**是**。後果：丟掉 VPS 時，手機上經伺服器寫、桌面版還沒拉到的那一段會一起不見；桌面版開得越常，這段越短。
   否（手機也要當節點）：要先在你的 Brave／Samsung Internet 上量儲存空間與被清除的條件，再做一個手機版的加入與交換，至少多兩批；在那之前「手機也是完整副本」不成立。
2. **在版本歷史、手寫舊版、圖片附件還不跟著走之前，先打開筆記的交換？**
    **已決定（2026-11-22）：是；畫面不說「完整副本」。**
   建議：**是，但畫面不說「完整副本」**，只說「筆記與標籤已同步，版本歷史與附件還沒有」。後果：多一份即時的筆記副本，但丟掉 VPS 仍會丟掉歷史與附件，要靠既有備份。
   否（等歷史那份提案做完一起開）：在那之前完全沒有第二份即時副本。
3. **瀏覽器版當節點放在桌面版之後（第 11 批），而且不算進「丟一台不丟資料」？**
    **已決定（2026-11-22）：是。**（2026-12-03 已改：後半句「不算進」推翻——App 外殼裡或網頁拿到 `persist()` 的裝置，在演練跑過後算進；瀏覽器版當節點也改成和桌面版第 10 批並行。見[手機節點提案](phone-pglite-node-2026-11-30.md)第 8 節第 2、7 題。）
   建議：**是**。後果：瀏覽器版照樣可以加入、同步，但它的副本可能被瀏覽器清掉，不能當那一份保證。
   否（一起做）：第 8、9 批的證明要多一種行程，並先解決跨來源設定與憑證放哪裡。
4. **桌面版要不要在關掉視窗後繼續在背景跑（常駐圖示），好讓它一直同步？**
    **已決定（2026-11-22）：先不要；關掉前推一次。**
   建議：**先不要，第一階段照現在「關掉就結束」**，關掉前推一次（第 2.4 節）。後果：桌面版只在開著時是新的；丟掉 VPS 時的損失＝桌面版上次開著之後手機寫的東西。
   要：桌面版多一批（常駐、開機自動啟動、Linux 各桌面環境的圖示），但損失窗口縮到幾分鐘。
5. **沒有相機可用時怎麼加入？**（決定 3 說「不做輸入短碼」。三種加入情況新裝置都有螢幕顯示 QR、由手機掃，所以平常用不到；這一題只問「手機不在手邊、或手機相機壞了」）
    **已決定（2026-11-22）：不做；第一階段只有 QR。**
   建議：**不做，第一階段只有 QR**。後果：沒有手機時就不能加入新裝置（已加入的照常同步）。
   做：最小的等價物是在新裝置上顯示一組 8 個字元的碼，在伺服器網頁的「我的裝置」輸入一次，同樣 10 分鐘、一次有效、要重新輸入密碼；這是決定 3 的例外，要你明說。
6. **桌面版（或瀏覽器版）已經有自己的筆記時，怎麼加入？**
    **已決定（2026-11-22）：先匯出那台的備份、合併進伺服器，再清空那台、加入。**
   建議：**先把那台的筆記匯出成備份、用既有的「合併進去」匯入伺服器（`POST /api/backup/restore/:id/apply` 的合併模式），再清空那台、加入**。後果：多兩步，但不會出現兩份不同源資料的「創世對創世」衝突；那台筆記的版本歷史不會跟過去。
   否（讓不是空的裝置直接加入）：要另外設計兩份不同源資料的合併（每一列都可能是衝突），不建議在第一階段做。
7. **被移除的裝置之後送來的修改，一律拒收？**
    **已決定（2026-11-22）：一律拒收。**
   建議：**是**（當成遺失或被偷）。後果：那台沒送出的修改不會到伺服器；找回那台時，它走重新加入，沒送出的修改先存成一份備份，你再手動挑回來。
   否（照 2026-11-19 遲到撤權的做法變成待審建議）：要先做「建議」能收修改包的那條路，而且被偷的裝置也能把東西塞進你的待審清單。
8. **工作區有了第二個人（例如邀請同學）時，裝置同步自動停下，而不是擋住邀請？**
    **已決定（2026-11-22）：自動停下；那個人離開後自動接著同步。**
   建議：**是，停下並說明；那個人離開後自動接著同步**。後果：邀請照常可用，但你的桌面版在那段期間不同步，直到範圍同步那一批做完。
   否（有裝置在同步時不准邀請）：邀請被擋，同步不停；你要先移除所有裝置才能邀請人。
9. **「中心」固定是 VPS，換主機那一批（第 12 批）先不排？**
    **已決定（2026-11-22）：是。**
   建議：**是**。後果：VPS 要換主機時，把最近的備份還原到新主機（節點編號會換），桌面版走第 3.6 節的路 乙（重新加入、不同的筆記逐則放回）；備份壞掉時才用路 甲（會失去伺服器上的歷史與附件）。不必等第 12 批。
   否：第 12 批提前，三個行程的測試。
10. **段落連結的對應（`block_link_bindings`）怎麼辦？** 它今天仍是起始標記，錨點提案 5.3 第 4 題還沒回答（README 第 289 行）。
    **已決定（2026-11-22）：先回答 5.3 第 4 題，讓 `block_link_bindings` 跟著包走；之前不打開交換。**
    建議：**先回答 5.3 第 4 題，讓它跟著包走（第 5 批），之前不打開交換**。後果：多等一題的答案；打開之後兩台的連結一致。
    否（先打開、它暫時不跟著走）：在一台改了段落連結的對應，另一台的連結還指著舊的段落；之後補上時要走「整份對齊」（第 2.11 節）：兩台不同的對應會變成要你逐筆選的衝突，在一台刪掉過的對應可能又出現。
11. **伺服器從備份還原之後，預設建議哪一條路？**（第 3.6 節）
    **已決定（2026-11-22）：路 乙（桌面版重新加入）。**
    建議：**路 乙（桌面版重新加入）**，在版本歷史跟著走之前一直是這個。後果：伺服器的版本歷史與附件留著；桌面版整份留在 `backups/`，和伺服器不同的筆記會列出來讓你逐則放回（不自動蓋掉）。
    路 甲（用桌面版重建伺服器）：伺服器上的內容換成桌面版的，**伺服器上的版本歷史、手寫舊版、圖片與附件都會沒有**（桌面版沒有這些）；備份之後只在伺服器上寫、桌面版還沒拉到的也不會回來。只在伺服器的備份壞掉或太舊時用，畫面一定先警告。

12. **寫在內文裡的屬性（`due:: …`、frontmatter），兩台怎麼保持一樣？**（第 2.12.1 節；4a 之前要答）
    **已決定（2026-11-22）：(b) 它們也蓋標記、跟著包走。**
    建議：**(b) 它們也蓋標記、跟著包走；把那一行從內文拿掉，屬性照今天一樣留著。** 後果：單機的行為不變；兩台的結果相同，不取決於內文改過幾次。
    (a) 屬性永遠等於「現在的內文寫了什麼」：從內文拿掉那一行，屬性就消失。後果：今天留著的、內文裡已經沒有的屬性，第一次重算時會不見；之後的行為比較好懂。
13. **段落裡的任務（`- [ ] …` 那一行）以誰為準？**（第 2.14 節；4c 之前要答，另有兩個小題寫在那一節）
    **已決定（2026-11-22）：任務為準（第 2.14 節的甲）。**
    建議：**任務為準**：任務頁、行事曆、編輯器那一行都顯示任務的狀態與標題；在編輯器打勾直接改任務；內文裡的字在下一次存檔時跟著對齊。後果：兩台不會因為有人改了同一則筆記的另一段，就把任務翻回去；但內文裡的 `[x]` 變成「顯示用」，匯出與網站要決定顯示哪一個。
    內文為準：照今天的樣子，但兩台各改同一則筆記時，任務狀態可能被另一段的修改蓋回去（第 2.14 節的反例），這個問題沒有解。

## 9. 我沒有驗證的

- 沒有執行任何程式、沒有量任何數字；第 2.4 節的秒數、第 2.10 節的分段上限、第 4 節的門檻都是建議。
- 第 2.10 節的分組規則是提議：我找了四個反例並寫了對策，但讀那一端仍沒有上界；第 2 輪請再找。
- 第 3.6 節「還原舊備份會重新蓋起始標記」是照 migration 的做法推的，沒有實際還原一次。
- 第 2.12 節 `linkBlockNodeAnchors` 寫的欄位是不是單位、`review_states` 逐欄合併會不會混成沒人做過的狀態、備份「合併進去」會不會蓋掉較新的值：都是照程式結構推的，沒有跑。
- 第 2.11 節訂閱模組裡有沒有其他會被複製的寫入（除了把文章收成筆記），沒有逐一查。
- 瀏覽器版把憑證存在哪裡最安全（OPFS 裡的副本 vs 其他）；瀏覽器版跨來源請求到 tailnet 網址在 Brave／Samsung Internet 上是否被擋。
- tailnet 位址落在 CGNAT 範圍（第 2.1 節）是我的背景知識，沒有在業主的 tailnet 上看。
- 第 4 節第 17 項「已過時」是我對照同一份 README 兩節得到的，沒有重跑 `syncSystemWriteConflict.integration.test.ts`。
- #1907、#1756、#1798 都還沒合併：引用它們的地方以合併時的內容為準。
- 手機的儲存空間沒有任何實測（第 1 節）。（2026-11-30 補：平板的實測數字在提案 #2192 一併討論；業主手機的還沒量。）

## 10. 第 1 輪審查（note-91）逐點怎麼改

| 點 | 審查說的 | 我查了什麼 | 怎麼改 |
| --- | --- | --- | --- |
| 1 | 合併進來的修改沒有畫面看得到（2b-2b 沒排） | `stampedImport.ts:616`、`stampedBundle.integration.test.ts:597-603`（`it.fails` 三則）、`services/sync/delta.ts:94-101`：屬實 | 第 2.12 節寫出性質與證明；第 4 批，在交換之前；第 7 批的鏡像證明依賴它 |
| 2 | 包帶的比快照少；補標籤讓 `have` 掉回 0、A3 永久拒絕 | `dbUnits.ts:233`、`snapshotTables.json`（我數到 9 張，比審查多一張 `rss_staging`）、`spine/stampedBundle.ts:60`、`:70-72`：屬實 | (a) 第 2.11 節逐表；(b) 逐標籤進度（第 2.2 節、第 5 批），12、13 仍是 (2)，機制改寫在第 4.2 節 |
| 3 | 中心還原後重新確認讓假設檢查通過、假設卻不成立 | 同意；另外照 migration 推出起始標記重蓋的問題 | 撤回「重新確認」；第 3.6 節的偵測與狀態機（路 甲／乙）；新假設 A5；15 仍是 (2)，由 A5 擋；第 8 節第 11 題 |
| 4 | 重新加入、移除後重新配對兩個出口不存在 | `stampedImport.ts:141`、`:548`、`:628`：屬實；`packages/desktop/src` 沒有清空 | 第 3.5 節：唯一的回頭路是「清空、換新編號、重新加入」，兩種情況共用；第 10 批與證明（N9） |
| 5 | 裝置時鐘慢時每次拉都被拒、文字方向相反 | `spine/stamps.ts:38-42`、`stampedImport.ts:624`：屬實（拒絕只說「比本機快」，從一次拒絕分不出誰錯） | 第 2.5 節：先比中心時鐘、兩個方向、不猜誰錯；第 5 節文字改；第 9 批（N4） |
| 6 | 複製資料夾＝分身，沒有拒絕 | `safeUpdate.mjs:364-370`、`main.mjs:207-218`：桌面版沒有換號 | 第 3.7 節輪替碼與反例；第 7 節備份說法改；第 9 批（N5） |
| 7 | `actors` 不跟著包走，AI 操作者的成員列建不出來 | `093_spaces.sql:47`、`dbRows.ts:520-527`：屬實 | 第 2.11 節第一列；第 5 批（N6） |
| 8 | A1 照字面每個工作區都不過；A2 要在讀包的快照裡面；沒寫恢復 | `readPolicy.ts:93-110`：系統空間是特例；同意 | 第 4.1 節：A1 改用 `snapshotScope` 的扣下計數；所有檢查在讀／收的交易裡；每個假設寫恢復 |
| 9 | 5、6、21 在 PGlite 上是必修；要有上界的包 | `dbPglite.ts:6-10`、`:122-125`、`db.ts:93`、`stampedImport.ts:620`：屬實 | 5、6、21 改 (1)；第 2.10 節分段收包與我找的反例；讀那一端仍沒上界，列為成本並給門檻；第 6 批 |
| 10 | `collect` 回應丟了；憑證是業主的 `ActorCtx`、只靠路徑前綴；`pair/request` 要進 `PUBLIC_PATHS` | `spine/authority.ts:215`、`app.ts:210`、`:258`：同意 | 第 3.1 節第 6 步可重領；第 2.7 節第 4 點 `PeerCtx` 不是 `ActorCtx`；第 7 點 `PUBLIC_PATHS` |
| 11 | 關掉前推一次 | `main.mjs:68-72`：有掛鉤 | 第 2.4 節「關掉之前」；第 10 批 |
| 12 | 批次順序；第 2 批的來源問題；第 7 節的順序 | `stampedImport.ts:477-485`、`:289`：屬實 | 第 6 節重排（`sender` 檢查與 A3／A4 都在有 `joined_cut` 之後的第 8、9 批）；第 3.4 節快照帶來源清單；第 7 節改成第 10 批之後才打開 |

我另外加的（審查沒提）：第 2.13 節，有外部效果的背景工作在桌面版也會跑（N8）；`rss_staging` 是第 9 張表。

## 11. 第 2 輪審查（note-91）逐點怎麼改

第 2 輪讀的是 `87e4710`，對照 main `4ec5202`；我照它引的行號在 `origin/main` 上重讀過，全部屬實。

| 點 | 審查說的 | 我查了什麼 | 怎麼改 |
| --- | --- | --- | --- |
| 1 | 收包後重算不能就是本機那條路：衍生的與複製的寫入交錯 | `bodySideEffects.ts:60-93`、`blockTasks.ts:68-87`（`randomUUID`）、`attributeWrites.ts:166`；另外查了 `node_edges` 只有手做的邊被複製（`syncClasses.json:20-24`） | 第 2.12 節的分割表：每一步分成衍生／複製／這台自己的；拆出 `deriveFromBody` 共用；`linkBlockNodeAnchors` 標【沒驗證】、第 4 批先判定 |
| 2 | 分段收包打破「握有的 ≤ have」，`peer_busy` 永遠擋住 | `spine/stampedBundle.ts:104`、`stampedImport.ts:587`：屬實 | 第 2.10 節改成先把整包存進收件匣（`sync_inbox`）、寫好計畫，再套用；本機自己做完，不靠寄件者；收件匣不空時不讀包給任何人 |
| 3 | 之後補標籤只重送那張表不成立：起始標記從不送 | `syncClasses.json:69-88`、`:107`、`:130-135`、migration 215 第 576–577 行、`stampedBundle.ts:125`：屬實 | 撤回那句；第 5 批是第一台加入的前置條件，由 A6 檢查；之後加標籤另走「整份對齊」（第 2.11 節），寫出它的代價（刪掉的列可能回來） |
| 4 | 路 甲當預設會毀掉伺服器上的歷史與附件；也沒有路由 | 同意；`routes/stampedSnapshot.ts:29-36` 是今天的快照檔路 | 路 乙預設；路 甲帶要打勾的警告；路 甲用今天的快照檔路（不加上傳路由），再加一種「已加入」的配對確認（第 3.6、3.8 節） |
| 5 | 跨單位的不變條件只在寫入時維持 | `blockTasks.ts:84-85` | 第 2.12 節：核取方塊↔狀態、行文字↔任務標題／時間改成複製狀態上的檢視，收包不寫 |
| 6 | 產品的判斷讀了本機的 `domain_events` | `tasksStore.ts:403-414`、`delta.ts:181-200`、`db.ts:730-742`、`nodeUpdate.ts:486`：屬實 | 第 2.12 節「事件」六條；`taskMintedNextOccurrence` 改讀複製的狀態（建立標記或墓碑）；守門兩條 |
| 7 | slug 的唯一性跨越分組 | `dbRows.ts:586-603`：屬實 | slug 在計畫時對整包算一次；交接的兩則同一組；每包一次的步驟放在收尾，證明等於一次收完 |
| 8 | 八張表各要宣告單位、合併、鍵、檢查；`actors` 只在主伺服器改、`rss_staging` 是衍生 | `syncClasses.json:164-167`、`:276-281`：屬實 | 第 2.11 節表改成逐表宣告；`actors` 只由中心寫；`rss_staging` 不帶；`review_states` 整列一個單位 |
| 9 | 匯出「還沒送出的」算不出來；合併匯入會蓋掉較新的值 | 同意（後一句我也只能推論） | 第 3.5 節：清空前整份留下；加入後列出不同的筆記，逐則「放回這一份」（人看過兩份的普通寫入） |
| 10 | 輪替碼競跑誤報；倒回資料夾會被報成兩份 | 同意 | 第 3.7 節：中心重發同一個待確認碼；本機一次只跑一個交換；畫面文字涵蓋「被倒回」 |
| 11 | 中心永遠不見時值班的工作永遠暫停；任務 id 那句說錯 | `tasksStore.ts:411-414`：下一筆的 id 是算出來的，我錯了 | 第 2.13 節更正那句；值班節點是複製的單位 `duty_node`，連不到中心時可以移到這台，畫面說暫停了 |
| 12 | 批次順序與兩次升版 | 同意 | 第 6 節：`sync_inbox` 屬第 6 批；第 2 批同時改逐標籤 `have`；兩次升版的原因寫明；依賴列出 |

這一輪我自己的錯：第 2.13 節原版「兩個任務 id」一句（第 11 點），已更正。

## 12. 第 3 輪審查（note-91）逐點怎麼改

第 3 輪只審第 2.12 節與第 4 批，讀 `1b7e5ab`、對照 main `3c64672`（已含 #1907）；我照它引的行號重讀過，除了一個路徑全部屬實（`maintenance/prune.ts` 在 `services/maintenance/prune.ts`；`bodyPatch.ts` 在 `services/eventLog/`）。

| 點 | 審查說的 | 我查了什麼 | 怎麼改 |
| --- | --- | --- | --- |
| 1 | 「dispatcher 屬性：複製」錯：來源是 `markdown`／`frontmatter`，不蓋標記、不走包；衍生只加不減 | `nodes.ts:125-135`、`:174`、`:203`；`attributeChange.ts:108`；`dbUnits.ts:172`：屬實 | 第 2.12.1 節：(a)(b) 兩個做法各自的反例；採用 (b)，`aliases` 在收尾先合併、再算連結；列成第 8 節第 12 題 |
| 2 | 「取較大的標記」的檢視給錯答案；要逐行設計 | 同意：內文是整則一個單位 | 撤回那一句；第 2.14 節一頁設計（甲／乙／丙與反例、讀者表、三個小題），列成第 13 題；4c |
| 3 | `syncBlockNodes` 裡沒分類的複製寫入；`anchor_id` 就是單位 | 照行號讀過 | 第 2.12.2 節分割表補齊；只有 `:162` 的 UPDATE 是衍生、在 `expandAnchorUnits` 之後；性質：收包後帶標記的表 0 列寫入 |
| 4 | 內文以外的衍生：連結、型別、網站（外洩）、永久刪除、成員 epoch | 照行號讀過（網站掛鉤 `modules/website/index.ts:58-62`） | 第 2.12.3 節，網站標成必修 |
| 5 | 有寫入者卻不是單位的欄位 | `dbUnits.ts:169` | 第 2.12.4 節；A6 擴大到「每一個有寫入者的欄位」；N11 |
| 6 | 拿 `domain_events` 做判斷的清單不完整 | 逐一讀了；`prune.ts` 的 blob 清理有一個你沒寫的後果：收包事件不提到 blob，blob 會被刪 | 第 2.12.5 節的表，每一列寫明改讀什麼 |
| 7 | 事件的守門、`EDGE_DELETED`、反向、手寫、版本歷史 | `restore.ts:679-680`：我原版寫反了 | 第 2.12.5 節逐條；收包事件帶 `NO_INVERSE_PATCH`、`received`、`written_at` |
| 8 | slug 兩種後綴；`_block_autotag` 不走 | `nodes.ts:64-66`、`dbRows.ts:650-651` | 第 2.12.6 節（4a 擇一）；`_block_autotag` 列為衍生、收包重算 |
| 9 | 拆成 4a → 4b → 4c | 同意 | 第 6 節表與依賴 |

這一輪我自己的錯：分割表的屬性那一列（第 1 點，我把來源看成 `dispatcher`），以及「復原用目前狀態」那一句與程式相反（第 7 點）。記進 `docs/agents/mistakes.md`。

