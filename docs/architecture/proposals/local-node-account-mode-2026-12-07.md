# 提案：前端的「本機節點＋帳號」模式（手機變節點第 5 步）

> 狀態：提案（2026-12-07，issue #2505；業主 2026-12-07「看能不能一次多派一些」的分散式破例）。只寫文件，不含產品程式、測試、migration。
> 完成後：歸檔
> 上層文件：[手機與平板改成 PGlite 節點](phone-pglite-node-2026-11-30.md)（以下稱「節點提案」）第 6 節第 5 步；[自己的裝置之間怎麼交換](own-node-transport-2026-11-22.md)（以下稱「傳輸提案」）；
> [前端統一狀態模型](frontend-state-model-2026-11-30.md)（以下稱「狀態模型」）；[瀏覽器版](../browser-app.md)；[錯誤與保存契約](../../agents/errors-and-saves.md)。
> 讀程式的基準：origin/main 的 `c83826cc`（2026-12-07）。傳輸第 10 批的 PR #2496、#2502 **還沒合併**，引用它們時寫「分支 `feat/peer-transport-batch10` 上的」，不算 main 的事實。

寫法：每一句關於程式的話後面附 `檔案:行號`，都是我在上面那個 main 版本打開讀過的；推論標【推論】；沒查證的標【沒驗證】。

## 0. 結論（先看這裡）

1. **今天沒有「本機節點＋帳號」這種前端。** 環境開關只有一個是非題：這頁是不是本機版（`packages/frontend/src/lib/hostCapabilities.ts:23-30`，三種能力都回 `!isLocalOnlyHost()`）。本機版是一個人、沒帳號、沒成員（`hostCapabilities.ts:1-6`）。
   桌面版其實已經是「本機後端＋帳號」：頁面接的是同一台電腦上的後端（`packages/desktop/src/main.mjs:3-4`），帳號走一般的建立帳號／登入畫面（`main.mjs:5`）；但前端把它當成一般伺服器，照樣開 sql.js 鏡像與待送佇列【推論：`hostCan` 對桌面版回 true，`hostCapabilities.ts:29`；鏡像不分裝置開，`packages/frontend/src/lib/data/syncEngine.ts:1292`】。
2. **建議的接縫（第 3 節，設計甲）**：`lib/data` 的領域 writer 與 `reads` **不換**；換的是它們底下兩件事——(a)「寫入怎麼算數」：本機後端交易提交就回「已存在這台」，不先寫佇列列；(b)「讀取從哪來」：bootstrap／增量照樣從 `/api` 來，只是 `/api` 就在這台，不再寫進 sql.js 鏡像。比較過的另一種（設計乙：節點模式另起一套資料層）會讓 32 個 `*Writer.ts`（`packages/frontend/src/lib/data/` 底下，不含測試；連 `domainWriters.ts`、`onlineWriters.ts` 共 34 個 writer 相關檔）有兩份，違反「不另寫第二套」，不建議。
3. **「已存好」和「已送到伺服器」分開**：每次寫入只回答「存在這台了」；「送到伺服器了沒」是**整台裝置**的一個狀態（還有幾筆沒送、上次何時送成），來自傳輸第 10 批的交換狀態，不是每筆寫入各自的狀態（第 5 節）。第 10 批目前的狀態形狀**沒有**「還有幾筆沒送」這個數（分支上 `packages/markdown/src/sharedContract.ts:148`），要補。
4. **`lib/data` 100 個非測試檔逐檔列在第 4 節**：節點模式下不載入、拆 sql.js 時刪的 7 個；要改（拿掉寫鏡像那幾行、換事實來源、或換前提）的 37 個；不動的 56 個。
5. **有一個會直接撞到的地方**：「只能連線才能做」的寫入（設定、結構、歷史）今天的前提是「瀏覽器有網路、而且佇列是空的」（`packages/frontend/src/lib/data/onlineWrite.ts:17-18`、`:61`）。節點模式下本機後端隨時都在，這個前提要改成「本機後端在」，否則手機斷網時連改設定都被擋（第 3.4 節）。
6. **帳號分區**沿用 `bindAccountStorage`，但節點的「伺服器」那一半要填**中心的網址**，不是頁面自己的網址（第 6 節）。
7. **成員**和傳輸第一階段的假設衝突：交換要求「工作區裡只有業主一個人」（傳輸提案第 579 行 A2），有其他成員就停同步（分支上 `packages/frontend/src/lib/peerStatus.ts:28`）。所以「節點＋成員」在第一階段只能顯示、不能真的多人同步，列成業主題目第 1 題。
8. **要業主決定的 8 題在第 10 節**，每題附建議。

## 1. 今天前端有幾種環境

| 環境 | 怎麼認出來 | 資料在哪 | `hostCan` 回什麼 |
| --- | --- | --- | --- |
| 雲端網頁（手機、平板、桌機的瀏覽器） | 預設 | 伺服器；頁面另有 sql.js 鏡像與待送佇列（`packages/frontend/src/lib/data/writeQueue.ts:232-264`） | 三項都是 true（`hostCapabilities.ts:29`） |
| Android 外殼（Capacitor） | 建置旗標 `VITE_NATIVE`（`packages/frontend/src/lib/accountStorage.ts:60`、`packages/frontend/src/components/ServerSetup.tsx:15`） | 同雲端網頁 | 同上 |
| 桌面版（Electron） | `window.ondenDesktop` 存在（`packages/frontend/src/lib/desktopBridge.ts:25-28`） | 本機後端（`packages/desktop/src/main.mjs:3-4`）；頁面仍開鏡像【推論，同第 0 節第 1 點】 | 同上 |
| 本機版（瀏覽器版，含「暫時使用」） | 殼在掛上 app 之前呼叫 `declareLocalOnlyHost()`（`packages/frontend/src/browserApp/BrowserAppShell.tsx:92-93`；`packages/frontend/src/lib/localOnlyStatus.ts:20-29`） | Worker 裡的 PGlite（[瀏覽器版](../browser-app.md) 第 8–9 行）；頁面那一端**也有**一份 sql.js 鏡像與佇列（瀏覽器版第 100、451 行） | 三項都是 false |

所以今天瀏覽器版是「兩份保存疊在一起」：一次存檔先進頁面的寫入佇列、再到 worker 的日誌、再進資料庫（瀏覽器版第 451 行）。worker 的日誌本身就保證「寫好才執行、才回答」（`packages/backend/src/browser/journal.ts:5-7`）。節點模式要拿掉的就是頁面那一層。

## 2. 環境開關：`hostCapabilities.ts` 怎麼長

### 2.1 今天

- 能力只有三項：`accounts`、`members`、`membershipCheck`（`hostCapabilities.ts:14-20`）。
- 答案在整個頁面生命期內固定，由殼在掛上 app 前宣告（`hostCapabilities.ts:8-10`；`localOnlyStatus.ts:20-22`「Never undone」）。
- 呼叫者：帳號選單的登出（`packages/frontend/src/components/AccountPanel.tsx:46`）、設定 › 帳號（`packages/frontend/src/settings/AccountSetting.tsx:74`、`packages/frontend/src/settings/registry.tsx:364`）、成員閘門唯一的開關（`packages/frontend/src/lib/appStore.ts:228-232`）、同步引擎留一行紀錄（`syncEngine.ts:1223-1225`）。
- 還沒接上的畫面（成員、邀請、推播設定、伺服器網址、AI 連線碼…）列在瀏覽器版第 541 行。

### 2.2 提議：一個「這頁是哪一種」，能力從它推

把「是不是本機版」這個是非題換成一個列舉，仍然只有殼能宣告一次；`hostCan` 是唯一的讀法。

```ts
// lib/hostCapabilities.ts（草稿）
/** 這一頁接的是哪一種後端；殼在掛上 app 之前宣告一次，整個頁面生命期不變。 */
export type HostKind =
  | "server"        // 頁面接遠端伺服器（sql.js 拆完之後：只能連線使用，見第 7 節）
  | "localTrial"    // 今天的本機版：一個人、沒帳號、不同步
  | "localNode";    // 新：後端在這台、有帳號、和中心交換

type HostCapability =
  | "accounts"        // 登入、登出、換帳號
  | "members"         // 成員、邀請、共用空間的畫面
  | "membershipCheck" // 等「可讀集合」核對的閘門（只為鏡像存在）
  | "deviceSync"      // 新：這台和中心交換；顯示「還沒送到伺服器」與「我的裝置」裡這台的那一列
  | "worksOffline";   // 新：斷網時還能寫（寫入算數的地方在這台）

export function declareHost(kind: HostKind): void;   // 只有殼呼叫；第二次呼叫不同值就丟錯
export function hostCan(capability: HostCapability): boolean;
```

| 能力 | `server`（雲端網頁、Android 外殼、桌面版；**今天**） | `localTrial`（本機版） | `localNode`（**新**） | `server`（**sql.js 拆完之後**） |
| --- | --- | --- | --- | --- |
| `accounts` | 是 | 否 | 是 | 是 |
| `members` | 是 | 否 | 是，但第一階段只能看（第 10 節第 1 題） | 是 |
| `membershipCheck` | 是 | 否 | **否**：鏡像不在了，讀取由本機後端的讀取政策決定【推論】 | 否：沒有鏡像就沒有要核對的副本【推論】 |
| `deviceSync` | 否 | 否 | 是 | 否 |
| `worksOffline` | 是（靠鏡像與佇列） | 是 | 是 | **否**（節點提案第 8 節第 6 題的後果） |

規則：

- **只有一個開關來源**。`declareHost` 的呼叫者只有殼：瀏覽器版殼（今天在 `BrowserAppShell.tsx:93` 呼叫 `declareLocalOnlyHost`）、桌面版開機、Android 外殼開機；其他檔案不准讀 `isLocalOnlyHost`、`inDesktopShell`、`VITE_NATIVE` 來決定「有沒有某個畫面」。建議加一則守門測試，名單外的檔案讀這三個就失敗【推論：今天 `inDesktopShell` 在分支上的 `packages/frontend/src/lib/data/peerPairing.ts:18` 有用，要先看它是不是「決定有沒有畫面」的用法】。
- `localOnlyStatus.ts` 的狀態列（`localOnlyStatus.ts:8-18`）不動：它是「狀態列說什麼」，不是能力。
- `membershipCheck` 在 `localNode` 為否，`appStore.ts:231-232` 的閘門照現在的寫法就不會升起，同步引擎不用改那一行。

### 2.3 誰宣告哪一種

| 殼 | 什麼時候宣告 | 宣告什麼 |
| --- | --- | --- |
| 瀏覽器版殼 | 接上 fetch 橋之後、掛 app 之前（今天的位置 `BrowserAppShell.tsx:91-93`） | 「拿到保存承諾、而且已加入中心」→ `localNode`；試用版 → `localTrial`；拿不到保存承諾 → 不啟動 worker，改走 `server`（第 7 節） |
| 桌面版 | 頁面開機時 | 已加入中心 → `localNode`；還沒加入 → `server`（接的是本機後端，行為和今天一樣）【推論：「已加入」要從 `/api/peer/hub` 讀，分支上 `peerPairing.ts:23-27` 的 `HubState`】 |
| Android 外殼 | 開機時 | 第 6 步替換之後是 `localNode`；之前是 `server` |

## 3. `lib/data` 的接縫：兩種設計

### 3.1 要解決的事

- 寫入：今天每次保存先寫一列佇列（`writeQueue.ts:232-264` `recordWrite`），之後才更新本機副本、才送出（[錯誤與保存契約](../../agents/errors-and-saves.md) 第 19–20 行）。`submitWrite` 只在「伺服器接受或佇列已持久化」時回來（`writeQueue.ts:274-294`），回 `synced` 或 `queued`（`writeQueue.ts:24`）。
- 節點模式：寫入打同一台的後端，worker 的日誌寫好才執行、才回答（`journal.ts:5-7`），回答就是本機交易已提交。所以「先寫佇列列」是第二份保存，不需要。
- 讀取：今天 `reads` 有三處退回鏡像（`packages/frontend/src/lib/data/reads.ts:66-69` 內文、`:127-143` 屬性），搜尋離線時問鏡像（`packages/frontend/src/lib/data/noteSearch.ts:8-10`、`:73-74`、`:131`）。節點模式下 `/api` 就在這台，退路用不到。

### 3.2 設計甲：同一套 writer，換「寫入怎麼算數」與「讀取從哪來」（建議）

契約：

```ts
// lib/data/writeQueue.ts 對外的部分（草稿；檔名在 sql.js 拆完後再改）
export type WriteResult<T> =
  /** 被接受了。`where` 說接受的是誰：這台的後端（節點模式），或遠端伺服器（只能連線的頁面）。
   *  「已送到伺服器」不是這裡回答的：節點模式要看整台的送出狀態（第 5 節）。 */
  | { status: "accepted"; value: T; where: "thisDevice" | "server" }
  /** 過渡期：寫在 sql.js 佇列、還沒送出。sql.js 拆完後這一種刪掉。 */
  | { status: "queued" };

/** 唯一的寫入入口（domain writer 經 writeLifecycle 呼叫）。節點模式：直接打本機後端，帶冪等鍵；
 *  後端拒絕就照今天的拒絕處理（輸入保留、不自動重送）。不會回 queued。 */
export function submitWrite<T>(request: WriteRequest): Promise<WriteResult<T>>;
```

呼叫範例（畫面不知道是哪種環境）：

```ts
const result = await taskWriter.complete(task.id);
if (result.status === "accepted") addToast(t("Task completed."), "success");
else addToast(writeErrors.queuedMessage(), "info");   // 只有過渡期的 server 頁會走到

// 頁首（一處，狀態模型第 8 節第 3 題）
const send = useDeviceSendState();          // 節點模式：{ unsent: 12, lastSentAt, sentence }
```

做法：

- `submitWrite` 只依 `hostCan("deviceSync")`（＝`localNode`，第 2.2 節的表裡只有它為是）選路：這是「寫入算在這台」的唯一判斷，不和 `worksOffline` 並列，免得之後只改其中一個就走錯路；節點模式不呼叫 `recordWrite`、不載入 `localDb`；直接 `api()`，帶原本的冪等鍵【推論：冪等鍵在本機後端一樣有效，因為是同一套 `packages/backend`；瀏覽器版第 8–9 行】。
- writer 裡「寫鏡像」的那幾行（例如 `packages/frontend/src/lib/data/noteWriter.ts:2` 匯入的 `upsertNode`、`removeNode`…）在節點模式不跑。做法是把這些呼叫收進 `writeLifecycle` 的一個「本機副本」步驟，節點模式給空的實作【推論：要動工前逐一看 37 個「留·改」檔的呼叫點】。
- 同步引擎照樣從 `/api` 拉 bootstrap 與增量放進畫面的 store；不再開鏡像（`syncEngine.ts:1292` `openLocalCopy`）、不再排空佇列（`syncEngine.ts:30` 匯入的 `flushPendingWrites`）。
- 只為「遠端寫入送到半路」存在的檔，節點模式不 import（第 4 節「不載入」那 7 個）；開機包檢查（`packages/frontend/scripts/check-boot-bundle.mjs`）加一條：節點模式的入口不含 sql.js（節點提案第 6 節第 6 步的守門）。

好處：畫面、domain writer、`reads` 的介面都不變；34 個 writer 相關檔不用寫第二份。拆 sql.js 時只刪檔，不搬畫面。
代價：過渡期 `writeQueue.ts` 裡有兩條路，靠 `hostCan` 分開；`WriteResult` 改名會牽動所有比對 `status` 的呼叫者（例如 `packages/frontend/src/components/stickers/SaveStickerDialog.tsx:28`、`packages/frontend/src/modules/rss/RssDefaultsWidget.tsx:42`），要一起遷移。

### 3.3 設計乙：節點模式另起一套資料層

契約：

```ts
// lib/dataLayer.ts（草稿）
interface DataLayer { reads: Reads; writers: DomainWriters; sendState(): SendState }
/** 開機時依環境載入一套：server → lib/data（今天的）；localNode → lib/nodeData（新）。 */
export async function loadDataLayer(kind: HostKind): Promise<DataLayer>;

// 呼叫範例
const data = await loadDataLayer(hostKind());
await data.writers.task.complete(task.id);
```

`lib/nodeData` 每個畫面直接問本機後端（不經 bootstrap store），用狀態模型第 2 步的具名訂閱通知。

好處：節點模式的檔一開始就沒有佇列與鏡像的影子；sql.js 拆完時整個 `lib/data` 的舊路一次刪。
代價：拆完之前，同一件事（完成任務、改標題、移動筆記）有兩份 writer；`AGENTS.md`「不另寫第二套」與 `npm run dup:names`／`dup:near` 只准減少，這會一次加很多；畫面也要改成讀新的 hook，不只換底層。

### 3.4 兩種都要處理的：「只能連線」的寫入

`onlineWrite.ts` 是「伺服器要先接受才顯示」的那一類寫入（設定、結構、歷史）的唯一路（`onlineWrite.ts:15-16`）。前提有兩個：連得上、佇列裡沒有等著的寫入（`onlineWrite.ts:17-18`），連線的判斷是 `online ?? ctx.online`（`onlineWrite.ts:61`）。`ctx.online` 是瀏覽器的網路狀態【推論：`packages/frontend/src/lib/data/types.ts:1-4` 說 `data/online` 是 appStore 的即時值】。

節點模式下這兩個前提都要換：「連得上」改成「本機後端在」，「佇列是空的」消失（沒有佇列）。不換的話，手機斷網時改設定、移動筆記這些本機就能做的事會被擋，等於節點白做。同一類的還有 `packages/frontend/src/lib/data/noteStructure.ts:1-4`（「要在佇列空的時候跑」）。

但有幾種請求**必須打中心**，不是本機後端【推論，要逐一核對】：配對確認、裝置清單與移除（分支上 `peerPairing.ts:36-72` 的 `/api/peer/pair/*`、`/api/peer/devices`）；這個瀏覽器的推播訂閱（`packages/frontend/src/lib/data/pushWriter.ts:1-3`；推播只在中心送，傳輸提案第 397–400 行）。設計甲要多一個小的「打中心」出口給這幾個 writer 用，第 10 節第 2 題。

### 3.5 建議

**設計甲**。理由：它消除的是「同一筆寫入有兩份保存」（佇列列＋worker 日誌）這個重複責任，而且在第 5 步就實際用上；設計乙新增的是第二套 writer，消除的東西要等 sql.js 拆完才兌現。今天的瀏覽器版就是設計甲「還沒拿掉頁面那層」的樣子（瀏覽器版第 451 行的一路疊加），改動是往下拿，不是另起。

## 4. `lib/data` 逐檔：節點模式下留什麼

檔數：`packages/frontend/src/lib/data/` 底下非測試的 `.ts` 共 100 個（main，`ls | grep -v .test.`）。分類：

- **留**：節點模式照用，不用改（「只能連線」那類照第 3.4 節換前提，不另算）。
- **留·改**：照用，但要拿掉寫 sql.js 鏡像的那幾行、或換事實來源。
- **不載入**：節點模式不 import；sql.js 整個拆的時候刪（業主 2026-12-03 已定整個拆，節點提案第 3 行）。
- 「行」欄是我讀到那個責任的地方。

| 檔 | 今天做什麼（行） | 節點模式 | 說明 |
| --- | --- | --- | --- |
| `accountPrefWriter.ts` | 帳號偏好，經 `sendWrite`（:1-3） | 留 | |
| `aiRoleWriter.ts` | AI 助手設定，經 `sendWrite`（:2-4） | 留 | AI 呼叫在哪一台跑沒查【沒驗證】 |
| `autosave.ts` | 存檔狀態 `synced`／`queued`（:3） | 留·改 | `queued` 在節點模式不會出現；隨 `WriteResult` 改名 |
| `backgroundWrite.ts` | 不等結果的寫入（:1-2） | 留 | |
| `backupLimits.ts` | 伺服器能還原多大的備份（:1-3） | 留 | |
| `backupRestore.ts` | 從備份還原，只能連線（:1-3） | 留·改 | 在節點上還原會和交換打架【推論】，第 10 節第 7 題 |
| `blockChildWriter.ts` | 變成子筆記，連線寫入（:1-2） | 留 | |
| `blockLinkWriter.ts` | 段落連結（:1-3） | 留 | |
| `bootPaint.ts` | 冷開機先畫鏡像裡的內容（:1-3、:8） | **不載入** | 本機後端讀一則 6–20 ms（節點提案第 57 行），不需要先畫鏡像 |
| `bootRest.ts` | 開機分兩段合併（:1-3） | 留 | bootstrap 從本機後端來，分段規則不變【推論】 |
| `bootstrapWire.ts` | 精簡 bootstrap 的解碼（:1-3） | 留 | 本機後端是同一套後端【推論】 |
| `calendarWriter.ts` | 外部行事曆（:1-3） | 留 | 抓取只在中心跑（傳輸提案第 397–399 行） |
| `canvasImport.ts` | 匯入白板檔 | 留 | |
| `canvasWriter.ts` | 白板寫入，含寫鏡像（:3） | 留·改 | 拿掉 `upsertCanvas`…`getPendingWrites` |
| `captureWriter.ts` | 收集箱（:1-3） | 留 | |
| `connectivity.ts` | 連線生命週期、離開前 flush（:1-3、:32-33） | 留·改 | 「斷網」不再等於「不能寫」；離開前的 flush 換成 worker 的（`BrowserAppShell.tsx:104` 已有） |
| `dayNoteParentStore.ts` | 日記放哪（:1-3） | 留 | |
| `dayNotes.ts` | 今天的日記（:1-3） | 留 | |
| `deviceStatus.ts` | 本機副本狀態、新版本（:1-3、:8、:14-18） | 留·改 | 「鏡像存不下」換成「這台的資料庫存不下」（worker 的存檔狀態） |
| `domainWriters.ts` | 組 writer（:1-3） | 留 | |
| `draftActions.ts` | 編輯器草稿與存檔（:19、:23） | 留·改 | 拿掉 `flushLocalDbSync`、`getReplayRejectionRevision` 與 `queued` 分支 |
| `drafts.ts` | 草稿對外的名字（:1-3） | 留 | |
| `focusWriter.ts` | 專注紀錄（:1-3、:11） | 留 | |
| `freshProof.ts` | 「是我本人」票（:1-4） | 留 | 打中心還是本機看路由【沒驗證】 |
| `graphPositionWriter.ts` | 圖的位置，寫鏡像（:3） | 留·改 | |
| `groups.ts` | 對外分組（:1-4） | 留 | |
| `inboxWriter.ts` | 收件匣決定（:1-3） | 留 | |
| `incomingStatus.ts` | 「伺服器的新內容沒進來」（:1-4） | 留·改 | 換來源：交換狀態裡的「伺服器有較新的內容」（傳輸提案第 650 行） |
| `index.ts` | 唯一入口；匯出 `sendOrQueue`、`flushPendingWrites`、`localCopy`（:79-81） | 留·改 | 拆 sql.js 時拿掉那幾個匯出 |
| `inkMergeLoss.ts` | 手寫合併丟東西的判斷（:1-3） | 留 | |
| `inkWriter.ts` | 手寫，寫鏡像（:2） | 留·改 | |
| `loadedOnFirstUse.ts` | 用到才載的 writer（:1-3） | 留 | |
| `media.ts` | 上傳檔案，只能連線（:1-3） | 留·改 | 本機後端收得下（瀏覽器版第 14 節）；「只能連線」改成第 3.4 節的前提 |
| `membershipDigest.ts` | 可讀集合的摘要（:1-4） | **不載入** | 只為核對鏡像 |
| `membershipReconcile.ts` | 可讀集合核對（:1） | **不載入** | 同上；`membershipCheck` 在節點模式為否 |
| `moduleReads.ts` | 模組的讀取（:1-3） | 留 | |
| `nodeActions.ts` | 刪除、複製、改名、移動（:1-3） | 留 | |
| `nodeMutations.ts` | 筆記動作的轉接（:1-3） | 留 | |
| `noteActionList.ts` | 一則筆記有哪些動作（:1-3） | 留 | |
| `noteBodyEdits.ts` | 從外面改內文（:1-3） | 留 | |
| `noteBodyEditsLazy.ts` | 上面那個用到才載（:1-3） | 留 | 註解說「離線第一次編輯仍會進佇列」，節點模式不適用，要改註解 |
| `noteConflicts.ts` | 兩台各改過的筆記（:1-3） | 留 | |
| `noteHistoryWriter.ts` | 版本還原，寫鏡像（:2） | 留·改 | |
| `noteMarkActions.ts` | 釘選與顏色（:1-3） | 留 | |
| `notePagesWriter.ts` | 筆記頁面層（:1-2） | 留 | |
| `notePurge.ts` | 永久刪除，只能連線（:1-3） | 留·改 | 前提換成本機後端（第 3.4 節） |
| `noteSearch.ts` | 搜尋：伺服器→鏡像→錯字容忍（:5-15、:56-59、:131） | 留·改 | 見第 8 節 |
| `noteStructure.ts` | 多則筆記的結構操作，要佇列空（:1-4） | 留·改 | 「佇列空」前提消失 |
| `noteWriter.ts` | 筆記寫入，寫鏡像（:2、:7） | 留·改 | |
| `onlineWrite.ts` | 只能連線的寫入（:15-18、:61） | 留·改 | 第 3.4 節 |
| `onlineWriters.ts` | 用到才載的連線 writer（:1-3） | 留 | |
| `optimisticFields.ts` | 失敗時回到上一個被接受的值（:1-8） | 留 | 本機寫入仍可能被拒（權限、衝突）【推論】 |
| `pageImagesWriter.ts` | 頁面圖片層（:1-3） | 留 | |
| `pageLayerTake.ts` | 刪頁時拿掉層（:1-3） | 留 | |
| `pageLayerWriter.ts` | 頁面層，寫鏡像（:2） | 留·改 | |
| `pageTextWriter.ts` | 頁面文字層（:1-3） | 留 | |
| `patchedBody.ts` | 內文修改包、大小上限（:1-3） | 留 | |
| `peerPairing.ts` | 配對與加入，只能連線（:1-2） | 留·改 | 節點模式要多「這台的送出狀態」（第 5 節）；部分請求要打中心（第 3.4 節） |
| `placement.ts` | 能放在哪裡（:1-3） | 留 | |
| `pointerWriter.ts` | 側欄指標（:1-3） | 留 | |
| `propertyWriter.ts` | 屬性，寫鏡像（:3） | 留·改 | |
| `pushWriter.ts` | 這個瀏覽器的推播訂閱（:1-3） | 留·改 | 要打中心【推論】 |
| `queryCache.ts` | GET 的去重與短快取（:1-3） | 留 | |
| `readStatus.ts` | 讀取狀態的唯一推導（:6-12、:26-42） | 留 | 只換事實來源；檔內已預告（:34-36） |
| `reads.ts` | 伺服器讀取與離線退路（:18、:21、:66-69、:127-143） | 留·改 | 拿掉 `localCopy` 退路 |
| `rebasedPatch.ts` | 太大的請求重算修改包（:1-3） | 留 | |
| `relationWriter.ts` | 關聯，寫鏡像（:2） | 留·改 | |
| `reviewCardWriter.ts` | 複習卡（:1-2） | 留 | |
| `rssWriter.ts` | RSS，部分走 `sendOrQueue`（:2） | 留·改 | 換成新的 `submitWrite` |
| `sendingHere.ts` | 哪些佇列列由這頁自己送（:1-4） | **不載入** | 沒有佇列 |
| `serverTruth.ts` | 樂觀變更被拒後拿伺服器的答案回來，含寫鏡像（:1-3、:15） | 留·改 | 鏡像那半（:15 匯入的 `persistRemoteNode` 等）不要；store 那半是否還要，動工前讀完【沒驗證】 |
| `serverTruthLoad.ts` | 上面那個的載入（:1-3） | 留 | 跟著 `serverTruth.ts` |
| `spaceList.ts` | 空間清單，含鏡像裡存的一份（:1-4、:23、:39） | 留·改 | 開機直接問本機後端 |
| `spaceWriter.ts` | 空間（:1-2） | 留 | |
| `stickerWriter.ts` | 貼圖（:1-3） | 留 | |
| `storageSteps.ts` | 不能吞掉的儲存步驟（:1-3） | 留 | 步驟變少（寫鏡像、清佇列、倒回游標都不在了），規則照用 |
| `storeOps.ts` | store 的純轉換（:1-3、:6） | 留·改 | `SyncDelta` 型別今天從 `localDb` 匯入（:6），要搬家 |
| `sync.ts` | `dataSync`／`localCopy`／`recovery` 三組（:1-5、:72-90） | 留·改 | `localCopy` 那組刪 |
| `syncEngine.ts` | 開機、同步、鏡像（:1-11、:18、:30、:49、:1292） | 留·改（大） | 保留「從 `/api` 拉進 store」；拿掉開鏡像、排空佇列、使用者資料夾匯出（:54-72） |
| `syncStatus.ts` | 待送計數與卡住（:1-4、:13-26） | 留·改 | 換來源：「還沒送到伺服器」的筆數（第 5 節） |
| `tagConfigWriter.ts` | 標籤設定（:1-3） | 留 | |
| `tagMerge.ts` | 合併標籤（:1-2） | 留 | |
| `tagPaths.ts` | 標籤路徑（:1-4） | 留 | |
| `tagSchemaWriter.ts` | 標籤欄位（:1-4） | 留 | |
| `tagWriter.ts` | 標籤，寫鏡像（:2） | 留·改 | |
| `taskAgenda.ts` | 型別（:1-4） | 留 | |
| `taskChanges.ts` | 任務變動通知 → `syncForChange`（:3、:6-13、:72） | 留 | worker 會轉發自己資料庫的 rows 通知（:8）；`syncForChange` 拉的是本機 |
| `taskWriter.ts` | 任務，寫鏡像（:3） | 留·改 | |
| `tasksRead.ts` | 任務讀取＋狀態（:55-70） | 留 | 事實來源換（第 9 節） |
| `types.ts` | writer 共用的 ctx（:1-4） | 留·改 | `ctx.online` 的意思改（第 3.4 節） |
| `viewOwner.ts` | 型別（:1-3） | 留 | |
| `viewWriter.ts` | 檢視（:1-5） | 留 | |
| `wireShape.ts` | 伺服器回答與鏡像之間的形狀檢查（:1-3、:15） | **不載入** | 擋的是「寫進鏡像前」；本機後端與頁面同一個建置【推論】 |
| `workspaceAccessWriter.ts` | 誰在工作區、擁有者（:1-3） | 留 | 有其他成員會讓交換停下，第 10 節第 1 題 |
| `workspaceWriter.ts` | 工作區，寫鏡像（:2） | 留·改 | |
| `writeErrors.ts` | 錯誤分類與句子；「已存在這台，連上後同步」（:103-108） | 留·改 | 節點模式不再對單筆寫入說這句；改成整台一句（第 5 節） |
| `writeLifecycle.ts` | `recordWrite`／`submitWrite` 的生命週期（:3、:33） | 留·改 | 設計甲的接縫在這裡 |
| `writePositions.ts` | 回答與已確認位置的比對（:1-3、:28） | **不載入** | 守的是「舊回答蓋過鏡像」；本機後端只有一條串行佇列（瀏覽器版第 65 行）【推論，動工前要證明 store 那半不需要】 |
| `writeQueue.ts` | 佇列、送出、重送（:3、:232-294） | **不載入** | |
| `writeRecovery.ts` | 被拒的輸入保留、離開前保護（:14-17、:187、:253-263、:307） | 留·改 | 「拒絕輸入保留、不自動重送」仍要（`AGENTS.md`「離線與帳號」）；但被拒的紀錄今天存在 SQLite（:187），要換地方 |

合計 100 個：**不載入 7 個**（`bootPaint`、`membershipDigest`、`membershipReconcile`、`sendingHere`、`wireShape`、`writePositions`、`writeQueue`）、**留·改 37 個**（含 `syncEngine.ts` 的大改）、**留 56 個**。
`lib/data` 以外、同一批不載入的還有 `lib/localDb*.ts`、`lib/pendingNoteProjection.ts`、`lib/localCopyState.ts` 等鏡像本身（節點提案第 26 行的表）。`syncStatus.ts`、`deviceStatus.ts`、`serverTruth.ts`、`reads.ts` 各有一半只為鏡像存在，但檔案留著，算在「留·改」。

## 5. 「已存好」和「已送到伺服器」：同步狀態的畫面

### 5.1 契約怎麼對

[錯誤與保存契約](../../agents/errors-and-saves.md) 第 21–22 行：保存確認只能來自伺服器接受或離線佇列已持久化，兩者在畫面上要能區分；待同步不能顯示已同步（`AGENTS.md` 第 84 行同義）。節點模式多了第三種確認：**本機後端提交**。對照：

| 確認來自 | 今天怎麼說 | 節點模式 |
| --- | --- | --- |
| 伺服器接受 | 安靜，不說（`packages/frontend/src/lib/useSaveNotice.ts:13-17`） | 只有「只能連線」的頁面有 |
| 佇列已持久化 | 「已存在這台裝置，連上伺服器後會同步。」（`writeErrors.ts:103-108`；編輯器的 `queued`，`useSaveNotice.ts:8`、`:27`） | 不會發生 |
| 本機後端提交（新） | — | 每筆寫入：安靜（和今天伺服器接受一樣）；整台：頁首一處說「還有 N 筆修改沒送到伺服器」 |

為什麼每筆寫入不再說「已存在這台」：節點模式下那是常態，每筆都說等於一直跳通知；而「送到伺服器」是交換一次送一批，不是一筆一筆，所以只能在整台的層次說【推論】。狀態模型第 162 行業主已定「只在面板或頁首標一次、列不標」，和這個一致。

**這一列改了硬規則，業主 2026-12-13 已同意（第 10 節第 9 題）**：本機後端提交是第三種保存確認，只在 `localNode` 而且拿到保存承諾時成立；`AGENTS.md` 與 [錯誤與保存契約](../../agents/errors-and-saves.md) 已在 5b 改寫。

### 5.2 數字從哪來

- 傳輸提案第 650 行的「落後」：由 `last_peer_have` 與本機的編號算，句子是「還有 12 筆修改沒送到伺服器」。
- 分支 `feat/peer-transport-batch10` 上：`HubState` 已加入時帶 `sync`（`peerPairing.ts:23-27`），但 `PeerHubSync` 只有 `standing`、`lastSyncAt`、`refusal`、`nextTryAt`（`sharedContract.ts:148`），**沒有筆數**。後端有讀本機寫入計數的函式（`packages/backend/src/services/peerSchedule.ts:238-242` `writeCounterOf`）。
- 提議：`PeerHubSync` 加 `unsent: number | null`（中心上次說它握有到哪裡以後，這台多寫了幾筆；`null` 是還沒交換過）。在 #2496／#2502 合併後的下一張做，不改那兩張【推論：「幾筆」用寫入計數相減只是近似，同一筆筆記改十次算十筆；要「幾則筆記」得另查，第 10 節第 3 題】。

### 5.3 畫面怎麼接

- 頁首的同步狀態今天讀待送計數（`packages/frontend/src/components/SyncStatus.tsx:22-36`），本機版另有一支（`SyncStatus.tsx:31-32`、`:108-113`）。節點模式加第三支：`hostCan("deviceSync")` 時讀 `useDeviceSendState()`，句子用分支上的 `hubSyncSentence`（`peerStatus.ts:36-46`），前面加「還有 N 筆修改沒送到伺服器」。
- 安靜規則照 `useSaveNotice` 的精神：筆數是 0、或剛寫完幾秒內就會送（第 10 批「寫完停 5 秒」，#2496 說明），頁首不跳；連不上、被拒、或超過一段時間沒送成才顯示【推論：門檻要業主定，第 10 節第 6 題】。
- 「我的裝置」：分支上的桌面版畫面是「這台的同步狀態＋現在同步」（#2496 說明「桌面版加入之後，同一列改成顯示同步狀態」），手機與平板節點用同一個畫面，不另做。裝置清單與移除今天只在中心（傳輸提案第 731 行「要移除裝置，請在手機或伺服器的網頁上操作」）；所有用戶端都變節點後就沒有「伺服器的網頁」可用，第 10 節第 2 題。
- 節點提案第 7 節第 2 點：替換時畫面要顯示「還沒送到伺服器」的筆數。上面這一支就是它。

## 6. 帳號與成員：本機資料庫怎麼分區

### 6.1 今天

- 頁面的帳號在登入後綁一次：`bindAccountStorage(userId, getApiBase())`（`packages/frontend/src/components/AccountSessionBoundary.tsx:12`），分區鍵是「伺服器網址＋使用者」（`accountStorage.ts:15`）；換一組就要重新載入頁面（`accountStorage.ts:11-12`；畫面 `AccountSessionBoundary.tsx:13-27`）。
- 用這個分區的：sql.js 鏡像（`packages/frontend/src/lib/localDb.ts:139`）、偏好（`packages/frontend/src/lib/prefs.ts:258`）、使用者資料夾（`packages/frontend/src/lib/fileSystemStorage.ts:38`、`:54`）、屬性衝突（`packages/frontend/src/hooks/useAttributeConflicts.ts:41`）、佇列的交接鍵（`writeQueue.ts:171`）。
- 每個請求帶 `X-Onden-Expected-User`（`packages/frontend/src/lib/api.ts:166-167`）。
- 離線冷開機：記得「伺服器上次驗證過的帳號」，沒網路時開那個帳號的副本（`accountStorage.ts:88-113`）。

### 6.2 節點模式

1. **分區鍵的「伺服器」填中心的網址**：節點模式下 `/api` 是這台自己（瀏覽器版經 fetch 橋，[瀏覽器版](../browser-app.md) 第 43–48 行），`getApiBase()` 對同一個瀏覽器裡的每個帳號都一樣，分不開【推論】。所以殼呼叫 `bindAccountStorage(userId, hubUrl)`。同一個人在同一個中心＝同一份節點資料庫；換帳號或換中心＝另一份。
2. **節點的資料庫本身也照這個分區**：worker 的副本（OPFS／IndexedDB，瀏覽器版第 74–78 行）用 `accountStorageKey("node")` 當名字；「一個分頁」的鎖（`BrowserAppShell.tsx:66`）也照分區各一把【推論】。不另寫一套分區。
3. **綁定要提早到殼**：節點的 worker 在 app 掛上之前啟動（`BrowserAppShell.tsx:76-80`），那時要先知道是哪個帳號。順序：
   - 有 `verifiedAccountFor(hubUrl)`（`accountStorage.ts:107-113`）→ 殼先綁、開那一份。
   - 沒有（第一次用）→ 連線到中心登入、照傳輸提案第 3.3 節加入，成功後綁。
   - 之後 `AccountSessionBoundary` 照舊呼叫 `bindAccountStorage`，同一組值回 true（`accountStorage.ts:16-20`），不用改。
4. **換帳號**：照今天，重新載入頁面（`AccountSessionBoundary.tsx:14-27`）。兩個帳號各有自己的節點資料庫與自己的裝置憑證【推論】。
5. **登出**：不刪這台的資料庫（它是副本之一，不是快取；節點提案第 72 行）。登出前若還有沒送到伺服器的修改，先說筆數、提議「先同步」（沿用今天 `protectPendingWriteOnExit` 的精神，`writeRecovery.ts:14-17`）。要真的從這台拿掉，是另一個動作，第 10 節第 5 題。
6. **成員資料從節點同步來**：成員是工作區的資料，跟著交換走【推論】。但第一階段的交換要求「只有業主一人」（傳輸提案第 579 行），有其他成員交換就停（`peerStatus.ts:28`）。所以第 5 步的成員畫面只能「看」：顯示同步來的成員，邀請、移除成員導到中心做，第 10 節第 1 題。

## 7. 拿不到 `navigator.storage.persist()` 的瀏覽器

- 已定（節點提案第 8 節第 3、6 題，第 129、132–133 行）：sql.js 整個拆，所以沒有鏡像可以退；網頁拿不到保存承諾就**只能連線使用**。
- 判斷：殼在啟動 worker **之前**問 `requestPersistentStorage()`（`packages/frontend/src/lib/storagePersist.ts:10-27`）；它回 true／false／null（`:9`）。今天瀏覽器版是 worker 起來之後才問，而且答案只拿去顯示（`BrowserAppShell.tsx:98-100`）。節點模式要把這一問移到前面，答案決定 `HostKind`。
- 對應：

| 答案 | 宣告 | 畫面 |
| --- | --- | --- |
| true | `localNode` | 照常 |
| false | `server`（不開 worker；`/api` 打中心） | 頁首一句：「這個瀏覽器沒有答應保留 Onden 的資料，所以這裡只能連線使用，斷網時不能編輯。」＋「怎麼改」（安裝成 App、或在瀏覽器設定允許保留資料） |
| null（瀏覽器說不出來） | 同 false | 同上【建議，第 10 節第 4 題】 |
| Android 外殼 | `localNode`（App 私有儲存，節點提案第 61 行） | 照常 |

- 只能連線的頁面沒有佇列（佇列列存在 sql.js，`writeQueue.ts:258`）。斷網中打的字留在編輯器，並照今天的離開前保護寫進 localStorage（`writeRecovery.ts:305-307` `rememberUnconfirmedWrite`）；畫面不說「已存好」。被拒的紀錄今天存在 SQLite（`writeRecovery.ts:187`），這裡也要換地方（同第 4 節 `writeRecovery.ts` 那一列）。
- 【沒驗證】業主手機的 Brave 對 `persist()` 回什麼（節點提案第 75 行）。這決定業主的手機網頁會不會掉進「只能連線」。

## 8. sql.js 拆除：哪些功能要改走本機後端

用 `localCopy` 或直接 import `lib/localDb` 的功能（main 上 grep `localCopy\.` 與 `localDb` 的結果）：

| 功能 | 今天靠鏡像的地方 | 節點模式改成 | 只能連線的頁面 |
| --- | --- | --- | --- |
| 搜尋的離線退路 | `noteSearch.ts:8-10`、`:73-74`、`:131`（`AGENTS.md` 第 121 行「伺服器優先、離線退回本機」） | 永遠問 `/api`（就是本機）；退路那段不跑 | 斷網：只剩錯字容忍（已載入的筆記） |
| 一個字的搜尋 | 伺服器不收兩個字以下（`packages/backend/src/routes/nodes.ts:66`），所以前端改問鏡像（`noteSearch.ts:54-59`） | **要改後端**讓一個字也查，或前端改走錯字容忍【推論】；不然中文單字搜尋在節點模式會變空 | 同左 |
| 讀一則內文、屬性 | `reads.ts:66-69`、`:127-143` | 直接 `/api` | 直接打中心 |
| 開機先畫 | `bootPaint.ts:1-3` | 不需要（本機讀一則 6–20 ms，節點提案第 57 行） | 等中心回答 |
| 空間清單的離線那份 | `spaceList.ts:23`、`:39`；`packages/frontend/src/lib/spaces.ts:7` | 直接 `/api` | 直接打中心 |
| 下載／換掉「這台的副本」 | `packages/frontend/src/settings/deviceCopy.ts:45`、`:62` | 換成節點的整份備份（瀏覽器版已有的備份檔） | 拿掉 |
| 使用者資料夾的副本 | `packages/frontend/src/lib/localBackup.ts:17`、`:30`；`syncEngine.ts:54-72` | 改存節點的備份檔【推論：格式要另定】 | 拿掉 |
| 「這台的副本存不下」通知 | `deviceStatus.ts:8`、`:14-18`；`packages/frontend/src/lib/localCopyState.ts:1-12` | 換成 worker 的存檔狀態 | 拿掉 |
| 把等待中的筆記文字疊在讀取結果上 | `packages/frontend/src/lib/pendingNoteProjection.ts:1-2` | 不需要（狀態模型第 146 行已說隨佇列處理） | 不需要 |
| 暫時使用的頁面那一半 | `packages/frontend/src/lib/temporaryStorage.ts:1-3` | 頁面那半只剩鏡像以外的儲存；worker 那半照舊 | — |
| 離線先抓畫面程式 | `packages/frontend/src/lib/offlineWarmup.ts:1-4` | 留：節點模式離線也要開得了畫面 | 可拿掉【推論】 |

## 9. 和前端狀態模型怎麼配合

- 第 1、2 步已在 main：讀取狀態的唯一推導（`readStatus.ts:37-42`），任務讀取用它（`packages/frontend/src/lib/data/tasksRead.ts:55-70`），任務變動走具名通知（`packages/frontend/src/lib/data/taskChanges.ts:6-13`）。
- **換的只是事實**：`readStatusOf` 吃 `loaded`、`online`、`waiting`、`refused`、`affects`（`readStatus.ts:26-32`）；檔內已寫明節點模式要換成「還沒交換的變更」（`readStatus.ts:34-36`）。今天 `waiting` 來自 `usePendingWriteList`（`tasksRead.ts:59`）。節點模式：
  - `online` 改成「中心連得上」（交換狀態的 `standing` 不是 `retrying`）。
  - `waiting`：兩種做法。粗：有任何沒送的就整頁 `pending`；細：本機後端列出沒送的修改各動到哪些筆記，照 `affects` 算。業主已定狀態只標一處（狀態模型第 162 行），所以先做粗的【建議，第 10 節第 3 題】。
  - `refused`：交換被中心拒絕時用（狀態模型第 151 行）。
- 狀態模型第 154 行的警告照做：拿掉 `writeQueue` 之前先換事實來源，並加一則守門測試「節點模式下有沒送的變更時，狀態不是 `current`」。
- 第 2 步的通知在節點模式不用改：worker 轉發自己資料庫的 rows 通知（`taskChanges.ts:8`；瀏覽器版第 60 行），`syncForChange`（`taskChanges.ts:72`）拉的是本機後端。
- 第 3 步（分清斷網與新部署）照樣需要，而且更重要：節點模式下「斷網」是常態、不影響寫入（狀態模型第 153 行）。

## 10. 要業主決定的題目

1. **成員**：第一階段的交換要求只有業主一人（傳輸提案第 579 行），有其他成員就停（`peerStatus.ts:28`）。節點模式的成員畫面要怎麼辦？
   **建議**：第 5 步只做到「看得到同步來的成員」；邀請、移除、轉移擁有權在節點模式下導到中心（只能連線的頁面）做。真正的多人節點同步等傳輸第二階段。
2. **在哪裡移除一台裝置**：今天說「請在手機或伺服器的網頁上操作」（傳輸提案第 731 行），但所有用戶端都變節點之後就沒有那個網頁了。
   **建議**：節點的「我的裝置」也能移除別台：本機後端代打中心，用業主的身分加「是我本人」票（`freshProof.ts`）。這是第 3.4 節「打中心的出口」的第一個使用者。另一個選項是保留一個「只能連線的中心網頁」專做管理。
3. **「還沒送」的數字與精細度**：數「幾筆修改」（同一則改十次算十）還是「幾則筆記」？讀取狀態先做「整頁一個」還是「每則筆記」？
   **建議**：先數幾則筆記（比較好懂），讀取狀態先整頁一個；之後有人反映看不出哪一則再細。
4. **拿不到保存承諾的網頁**：照已定只能連線；瀏覽器回「說不出來」（null）時算不算拿到？要不要允許「不保證保留的節點」並加警告？
   **建議**：null 算沒拿到；不做「不保證的節點」，因為那份副本可能被瀏覽器清掉，卻又被算成正本之一（節點提案第 72 行）。
5. **登出時這台的資料**：留著並鎖起來，還是清掉？
   **建議**：留著（它是副本之一，可能有還沒送的修改）；另給一個「從這台移除我的資料」：先同步一次，送完才清，沒送完要再確認。
6. **頁首什麼時候說「還沒送到伺服器」**：一有就說，還是超過一段時間才說？
   **建議**：平常不說；連不上、被拒、或超過 10 分鐘還有沒送的才說（第 10 批寫完 5 秒就會送，正常情況下數字很快歸零）。
7. **從備份還原能不能在節點上跑**：今天是連線操作（`backupRestore.ts:1-3`）。
   **建議**：只在中心跑；節點上要回到備份，走傳輸提案第 3.6 節「中心還原之後」的路（節點重新加入）。
8. **先在哪一台開節點模式**：桌面版已經有本機後端與帳號（`main.mjs:3-5`），沒有 `persist()` 的問題。
   **建議**：前端的節點模式先在桌面版打開（加入中心之後），手機與平板照節點提案第 6 節的關卡再換；這樣第 5 步的程式在真的 Node 後端上先跑過，不用等第 1–3 步的手機量測。這會改節點提案第 6 節的順序，所以要業主答。
9. **本機後端提交算不算保存確認**：硬規則（`AGENTS.md`「錯誤與保存」、`errors-and-saves.md` 第 21–22 行）只認「伺服器接受」與「離線佇列已持久化」。節點模式每筆寫入在本機後端交易提交後就安靜當作存好（第 5.1 節）。
   它和「佇列已持久化」的差別：佇列列是一筆待送的請求，伺服器之後還可能拒絕，拒絕時要保留輸入；本機後端提交是這台的正本之一已經照權限與交易寫進去（本機日誌寫好才回答，`packages/backend/src/browser/journal.ts:5-7`），之後只剩「送到中心」。兩者共同的風險是這份副本會不會被瀏覽器清掉——正好接第 7 節與第 4 題：拿不到 `persist()` 就不當節點。
   **建議**：算，作為第三種保存確認，但只在 `localNode` 且拿到保存承諾時成立；畫面照第 5.1 節區分「已存在這台」與「已送到伺服器」。業主同意後，5b 同一張 PR 更新 `AGENTS.md` 與 `errors-and-saves.md` 的那一條。
   **已答（業主 2026-12-13，[#2639 留言](https://github.com/oandy-rgb/Onden/pull/2639#issuecomment-7670193482)）：同意。** 本機後端提交算第三種保存確認，但只在 `localNode` 而且拿到保存承諾（`persist()`）時成立；畫面分開顯示「已存在這台」和「已送到伺服器」。5b 已照做（第 11 節）。

## 11. 分步（每步一張 PR，都在節點提案第 6 節第 5 步之內）

| 步 | 做什麼 | 驗收 |
| --- | --- | --- |
| 5a | `HostKind` 與 `declareHost`；能力表第 2.2 節；守門：只有殼宣告 | 單元測試每種環境的能力；本機版 e2e（`e2e/browser-app/localEditionNoGate.mjs`，瀏覽器版第 540 行）照舊綠 |
| 5b | 設計甲的寫入路：`WriteResult` 改名並遷移呼叫者；節點模式不 import 第 4 節「不載入」的檔；`onlineWrite` 的前提 | 業主已答第 10 節第 9 題；同一張 PR 更新 `AGENTS.md` 與 `errors-and-saves.md` 的保存確認那一條；節點模式的開機包不含 sql.js；斷網時改設定成功；本機拒絕時輸入保留 |
| 5c | `PeerHubSync.unsent`；頁首第三支；`readStatus` 的節點事實（**已做**，見下） | 有沒送的修改時狀態不是 `current`；歸零後是 |
| 5d | 帳號分區用中心網址、殼提早綁定、節點資料庫照分區命名（**已做一部分**，見下：節點資料庫的分區命名沒做） | 同一個瀏覽器兩個帳號各開各的；換帳號要重新載入；登出不刪資料；從 `server` 或 `localTrial` 換成 `localNode` 的那台，舊分區的資料（偏好 `prefs.ts`、屬性衝突 `useAttributeConflicts.ts`、使用者資料夾設定 `fileSystemStorage.ts`）搬過來，或在畫面與文件明說不搬 |
| 5e | 拿不到保存承諾時的只能連線頁（**已做**，見下：做成連到中心網頁的一頁） | 模擬 `persist()` 回 false／null 各一則；畫面那一句；斷網時不顯示「已存好」 |

每步都要手機尺寸的 e2e（節點提案第 113 行的關卡），以及業主手機和平板各看一次（`AGENTS.md`「交付紀律」）。

**2026-12-13 第一張已做（PR「feat/phone-node-b2-local-account」，開回 `sync/next`）**：5a 全部，加上 5b、5c 各一部分，開關（建置的 `--local-node`）預設關。和上文不同的地方：
- `declareHost` 只在瀏覽器版殼呼叫；桌面版與 Android 外殼仍是 `server`（第 2.3 節那兩列沒做）。`localTrial`／`localNode` 由 worker 回答 `/api/peer/hub` 是不是 `joined` 決定；還沒看保存承諾（5e）。
- 節點頁不開 sql.js 的做法不是在每個 writer 拿掉寫鏡像的那幾行（第 3.2 節第 2 點），而是在 `lib/localDb.ts` 這一個邊界：新的副本狀態 `keptByNode`，worker 永不啟動；「讓副本跟上」的呼叫直接算做完、只有副本才有的清單是空的、讀筆記的呼叫拒絕（呼叫者改問 `/api`）。37 個「留·改」檔這一張沒動。
- `WriteResult` 沒改名；節點頁的寫入走既有「沒有副本」的路（直接送、不排佇列），本機後端答應就回 `synced`。第 10 節第 9 題（保存確認的硬規則）業主還沒在文件裡答，`AGENTS.md` 與 `errors-and-saves.md` 沒改。
- 「斷網不等於不能寫」只做了連線生命週期那一處（`connectivity.ts` 在節點頁不跟瀏覽器的 online／offline 事件）；`onlineWrite`、搜尋的離線判斷（第 3.4、8 節）沒改。
- 狀態列沒有筆數（5c 的 `PeerHubSync.unsent` 沒做）：頁面記下自己看到的最後一次修改，比上次交換晚就說「還沒送到伺服器與其他裝置」（`browserApp/NodeNotice.tsx`）。
- 帳號畫面在，但顯示的是這個瀏覽器的本機帳號（「我」），成員清單才是中心的人；登出會在重新載入後由 worker 再登入同一人。這兩件是 5d。

**2026-12-13 5c 已做（PR「feat/phone-node-b2-5c-unsent」，疊在上一張之後，開回 `sync/next`）**：
- 後端：`PeerHubSync.unsent` 是**數字**（不是設計第 5.2 節的 `number | null`）：交換成功時，裝置把「中心現在握有這台自己的寫入到哪裡」（`have` 步中心說的，加上中心收下推送後說前進到哪，`services/peerExchange.ts` `centreHoldsOf`）存進 `hub` 列原本沒人用的 `last_peer_have`；`services/peerSchedule.ts` `unsentOf` 用和修改包「哪些列有對方沒有的寫入」同一條規則，數這台自己的寫入裡中心還沒有的**列**。還沒交換過時從 0 算（加入時資料庫是空的，所以只數加入後在這台寫的）。
- 單位（第 10 節第 3 題業主還沒答）：數「幾項」＝幾列（一則筆記、筆記上的一個標籤、一個空間、一項設定…），同一列改十次算一項；不是設計建議的「幾則筆記」——把每張表的列對回筆記要逐表解析主鍵，這張不做。狀態列說「已存在這台，還有 N 項修改沒送到伺服器與其他裝置」。
- 前端：`lib/data/deviceSendState.ts` 一個 store（問 `/api/peer/hub`，有沒送的每 5 秒、否則每 30 秒；這頁寫完 0.5 秒再問），狀態列（`browserApp/NodeNotice.tsx`）和讀取狀態共用它，不會兩邊說法不同。上一張「頁面自己記最後一次修改時間」的推測拿掉，改用後端的數，只保留「最後一次回答之後又寫了」這一條。
- 讀取狀態：`lib/data/waitingFacts.ts` 是讀取狀態事實的唯一來源；節點頁有未送修改時，整頁預設為 `pending`（第 9 節的「粗」做法），只有交換回報 `retrying` 且原因是 `peer_unreachable` 才判定為 `offline`。伺服器版本較舊、處理變更失敗、瀏覽器存不下本機副本也會自動重試，這三種情況保留 `pending`，裝置的同步提示會說明原因。守門 `src/test/guards/nodeUnsentReadStatus.guard.test.ts`：有沒送的修改時不是 `current`，歸零後是。
- 裝置有未送修改，且中心已停止接受這台裝置的同步（`stopped` 且「我的裝置」判定為已移除）時，單篇和整個工作區的任務讀取都回報 `failed`，保留原有任務。未送筆數無法指出是哪篇筆記，功能面板只說有些修改未被接受。單純暫停、還原伺服器或需要重新加入不代表拒絕這台裝置的修改。沒有未送修改時，已移除本身不讓讀取失敗。
- 審查建議的守門：`localNodeNoSqlJs.guard.test.ts` 加一段，副本 worker 的每個 op 必須在 `KEPT_BY_NODE_ANSWERS`（算做完或空）或測試裡的「刻意拒絕」清單之一，不能兩邊都在或都不在。
- 頁首的安靜規則（第 10 節第 6 題）沒做：狀態列照上一張一樣一直有那一句，只在連不上、被拒時變成要處理的狀態。

**2026-12-13 5b 已做（PR「feat/phone-node-b2-5b-save-confirmation」，開回 `sync/next`；5c 合併後對齊）**，開關仍預設關。和上文不同的地方：
- `WriteResult` 照第 3.2 節改成 `{ status: "accepted"; value; where: "thisDevice" | "server" } | { status: "queued" }`，所有比對 `"synced"` 的呼叫者一起遷移（連同從它推出的型別：`AutosaveStatus`、`BodyEditResult`、`OpenedDayNote`、RSS 草稿、專注紀錄）。
- 節點頁的寫入在 `writeQueue.submitWrite` 開頭依 `hostCan("deviceSync")` 分路（`sendHere`）：不寫佇列列、不呼叫 `sendingHere`／`writePositions`，本機後端回答就是 `accepted`／`thisDevice`；沒回答是 `WriteStorageError`（沒存到這台），請求留在救回清單、原冪等鍵，下次開頁直接再送本機後端（`adoptUnconfirmedWrites` 的節點分支），不會回 `queued`。
- **「不載入」7 檔仍在同一個 JS 包裡**（`writeQueue.ts` 被所有 writer 靜態 import，拆成動態載入等於改寫整個寫入層）：這張做到的是節點頁執行時不呼叫它們、sql.js 不載入（第一張的 `localDb.ts` 邊界與守門），真的拿掉要等 sql.js 整個拆。
- 本機後端拒絕時，輸入存在這個瀏覽器的儲存（`writeRecovery.preserveDirectRejection` 的節點分支；被拒的紀錄不再找 SQLite），不跳「無法存到這台」。
- 「能不能問後端」只有一個判斷：`lib/browserNetwork.ts` 的 `backendReachable()`（節點頁永遠是，其他頁看瀏覽器網路）；搜尋、複習卡、背景抓圖改用它。`onlineWrite` 在節點頁不再等佇列（沒有佇列），`ctx.online` 就是本機後端有沒有回答。搜尋一個字：節點頁沒有本機索引，改在已載入的筆記裡找（標題先、內文後），不是錯字容忍（它不比一個字）。
- 第 10 節第 9 題的「拿到保存承諾」用一個入口：`hostCan("keepsSavesHere")`（`localNode` 且殼以 `declareStorageKept` 宣告 `persist()` 回 true）。殼在宣告頁面種類之前先問 `persist()`。沒拿到的節點頁仍是 `localNode`（5e 還沒做），但狀態列不說「已存在這台」，有沒送的修改就當問題顯示。5e 已接上（見下）：殼用同一個 `persist()` 答案先決定是不是節點，沒拿到就不宣告 `localNode`，所以每個節點頁都拿到了保存承諾；`hostCan("keepsSavesHere")` 仍是畫面問「算不算存好」的唯一入口，它對保存承諾的檢查留著當底線。

**2026-12-13 5d 已做（PR「feat/phone-node-b2-5d-account」，疊在 5c 上）**：
- 帳號分區：`declareHost("localNode", hubUrl)` 記下中心的網址（`hostHubUrl()`）；`lib/accountStorage.ts` 在節點頁把分區鍵的「伺服器」換成中心網址（`bindAccountStorage`、`matchesAccountStorageServer`、離線冷開機的已驗證帳號都走同一處），呼叫者不用改。第一次以節點綁定時，試用時同一人存在頁面網址底下的 localStorage 項目（偏好、屬性衝突…）複製一份到新分區，已有的不覆蓋、舊的留著；使用者資料夾的設定（存在 IndexedDB）**不搬**：節點目前沒有自己的資料夾副本，之後有了再選一次。
- **沒做**：第 6.2 節第 2 點「節點的資料庫本身照分區命名」。瀏覽器版 worker 的資料庫仍是一個瀏覽器一份，所以「同一個瀏覽器兩個帳號各開各的」還不成立（加入中心時資料庫必須是空的，第二個帳號沒辦法在同一個瀏覽器加入）。這要改 worker 的存放處命名與 `BrowserAppShell` 的分頁鎖，另一張做。
- 帳號選單（`components/AccountPanel.tsx`）：節點頁顯示自己在中心上的人（從同步來的成員裡找 `actor_id`）與「你在 <中心主機> 上的帳號」，不再顯示這個瀏覽器自己登入用的「我」與假信箱。
- 登出（第 10 節第 5 題照建議的前半）：不刪這台的資料；還有沒送的修改時先說筆數、問「同步後登出」；登出後頁面停在「你已登出」（`BrowserAppShell` 讀 `deviceSignedOut()`），worker 仍在背景同步，按「回到筆記」才回來。**節點頁的登出不是上鎖**：回到筆記不用密碼（本機後端自己登入），用同一個瀏覽器的任何人都能打開這些筆記，畫面照實這樣說。要真的鎖（例如回來要輸入中心密碼）或「從這台移除我的資料」都還沒做。
- 成員（第 10 節第 1 題照建議）：能力 `managePeople` 在節點頁是 false，成員畫面照樣列出同步來的人，但不邀請、不移除人、不轉移擁有權，改顯示一句話加中心網址的連結；AI 角色仍可在這裡加。
- 我的裝置（第 10 節第 2 題照建議）：節點的「我的裝置」列出中心上的清單（裝置後端用自己的憑證問中心 `POST /api/peer/owner-devices`），移除一台要輸入業主在中心的密碼：裝置後端轉送一次、不留存，中心用「是我本人」票的同一套檢查（新用途 `remove_device`，算次數、錯太多次鎖住）後才移除（`services/peerAdmission.ts` `removeMyDeviceForDevice`）。改名、工作改回伺服器跑仍只在中心的頁面。和建議字面不同的地方：節點不拿業主在中心的身分或票，而是用**自己的裝置憑證**加上業主當下打的密碼，中心在同一個請求裡發票、用掉；兩件事是新的：(a) 只憑裝置憑證就能讀到業主所有裝置的名字和狀態（以前要業主登入）；(b) 拿裝置憑證來猜密碼也會算進業主「是我本人」的錯誤次數（照人計，不分用途），遺失手機的憑證可以讓業主的快照匯出、加入節點等動作被鎖一段時間，業主在中心頁登入後移除那台即可。不存在的裝置在檢查密碼之前就被拒絕，不算次數。移除這台自己時，確認對話框會多說一句這台也會停止同步。

**2026-12-13 5e 已做（PR「feat/phone-node-b2-5e-persist」，原本疊在 5d 上，5d 合併後開回 `sync/next`）**，開關仍預設關：
- `browserApp/hostKind.ts` `pageFor`：已加入中心的瀏覽器，要瀏覽器答應保留資料（`requestPersistentStorage()` 回 true）才當節點；回 false 或說不出來（null）都不當（第 10 節第 4 題照建議：null 算沒拿到，不做「不保證的節點」）。沒加入的試用版不受影響。
- 和第 7 節不同的地方：沒有做成「宣告 `server`、`/api` 打中心」的頁面——那要讓瀏覽器版的頁面跨網域登入中心，這張不做。改成殼停在「這裡只能連線使用」：一句為什麼、「怎麼改」（安裝成 App 或在網站設定允許保留資料）、「到伺服器的網頁繼續」連到中心自己的網頁（中心本來就有完整的線上版）。app 不掛上，所以沒有任何可編輯、也不會說「已存好」的東西；這個瀏覽器裡已有的資料不動。worker 仍會先啟動（要問它有沒有加入），只是不載入 sql.js；它和中心的排程交換也照跑（`browser/peerNode.ts` `startPeerNode` 不知道頁面拿沒拿到承諾，同 5d「你已登出」時 worker 仍在背景同步），所以先前當節點時沒送的修改，分頁開著時仍會送到中心。
- 保存承諾在宣告頁面種類之前就等它回答（5b 為了 `keepsSavesHere` 已經這樣問）；5e 用同一個答案再決定這頁是不是節點，沒拿到就不宣告、不掛 app。

## 12. 不做的事

- 不改合併規則、不加第二條收件入口（節點提案第 144 行）。
- 不在節點模式另寫一套 writer（第 3.3 節）。
- 不在這份決定歷史要不要上手機（節點提案第 87 行）。
- 不改 #2496、#2502 的內容；第 5.2 節的 `unsent` 在它們合併後另開一張。

## 附錄：沒查證的

- 桌面版頁面實際有沒有開 sql.js 鏡像：我是從程式推的（`hostCan` 回 true、開鏡像不分裝置），沒有開桌面版看。
- AI、推播、「是我本人」票在節點模式下該打本機還是中心：只讀到推播只在中心送（傳輸提案第 397–400 行），其他沒逐條核對路由。
- `serverTruth.ts`、`writePositions.ts` 的 store 那半在節點模式還要不要：沒讀完。
- 成員資料是否真的在交換範圍裡（`actors` 表跟不跟包走）：傳輸提案第 579 行只說 AI 操作者的列要跟著包走，人的列沒讀到。
- 業主手機的 Brave 對 `persist()` 的回答。
