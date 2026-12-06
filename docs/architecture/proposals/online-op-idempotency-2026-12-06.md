# 提案：線上操作的冪等鍵跟著「意圖」走，並且撐過重新載入

> 狀態：提案（只有文件，沒有改程式、沒有 migration、沒有測試；2026-12-05 寫，對應 issue #2412；擁有者 2026-12-06「按你的建議」：第 5 節三題都照建議——伺服器保留 90 天、重新載入後主動告知已完成、另一張表；同日擁有者要求加入寫入總圖，見第 6 節）
> 完成後：docs/architecture/note-writes.md
> 範圍：同步核心。以下事實都是讀 2026-12-05 的 `origin/main` 得到的；表中「第二次」的結果是讀程式推出的，**還沒有用測試跑過**。

## 目錄

- [0. 一頁結論](#0-一頁結論)
- [1. 每個呼叫端「重做一次」的後果](#1-每個呼叫端重做一次的後果)
- [2. 「同一個意圖」的新定義](#2-同一個意圖的新定義)
- [3. 撐過重新載入](#3-撐過重新載入)
- [4. 故障注入測試計畫](#4-故障注入測試計畫)
- [5. 分批與要擁有者決定的事](#5-分批與要擁有者決定的事)
- [6. 一次寫入的總圖（跨前後端）](#6-一次寫入的總圖跨前後端)（2026-12-06 擁有者要求加入）

## 0. 一頁結論

- 今天「必須伺服器先接受」的線上操作（`makeOnlineOperation`，`packages/frontend/src/lib/data/onlineWrite.ts`）把冪等鍵放在模組記憶體的 `attempts` Map。
  兩種情況會換新鍵：**頁面重新載入**（Map 消失）、**這台裝置中間有任何別的寫入**（`getWriteEpoch()` 變了）。換了鍵，伺服器就把重試當新決定。
- 盤點指定的 7 個呼叫端檔案，加上其他共用 `onlineOperation`／`writersFor().online` 的地方（標籤包、發布、AI 面板），共約 30 個操作（第 1 節）：**大多數做第二次也沒事**（伺服器回「已經是這樣」或 409），
  **9 類會真的多做一次**（多一筆歷史、多一篇筆記、多一個 AI 工作階段），另有十來個在「中間有人改過」時會蓋掉那個修改。最嚴重的是：
  「還原到這時」與版本還原在中間有人改過時會再蓋一次；從講義抽卡片在回應遺失後再按一次會建出重複的卡片筆記。
- 建議：
  1. **「同一個意圖」＝ 帳號＋工作區＋資源＋每一步的請求內容＋做決定當下這台看到的資源樣子（基準）**。取代「任何別的寫入就換鍵」。
     只要一把鍵只跟一個意圖綁在一起，伺服器回「已做過」就一定是那個意圖做過（第 2 節的論證）。
  2. **送出前先記下**：把意圖（含鍵與每一步的內容）寫進本機資料庫，與一般筆記的待送佇列**同一個本機資料庫、同一個帳號分區、同一條「先記下再送」規則**；
     但**不放進同一個自動排空的佇列**：線上操作是要人當下確認的決定，重新載入後不自動送，只在人再做同一件事時沿用同一把鍵，或開機時問伺服器「這把鍵做完了沒」來清掉（第 3 節）。
  3. 伺服器鍵的保存期限從 30 天改成至少涵蓋本機紀錄的期限加上離線佇列可能等待的時間（第 3.4 節，需擁有者決定）。
  4. 順手要修的伺服器缺口（同一批不改，列在分批）：有幾條路徑**從不記下鍵**，所以連同一把鍵重送都會再做一次（段落重新指定、清空 AI 對話、幾個「沒變」的分支）。
  5. 第 6 節是擁有者要求的**一次寫入的跨前後端總圖**，並列出在兩個以上地方各自管理的狀態；冪等鍵（前端五處）與「還沒確認」（六份帳）是重複最多的。線上操作是唯一「伺服器記得做過、前端只記在記憶體」的一段（6.5 第 1 項）。

## 1. 每個呼叫端「重做一次」的後果

「重做一次」＝第一次伺服器已經套用、回應遺失，使用者再按一次而前端換了新鍵。
分兩類：**自然冪等**（第二次是空操作或被拒絕，畫面最多跳一次「已經是這樣」的錯誤）；**會重複**（伺服器真的再寫一次）。
另一欄「中間有人改過」：兩次之間別人（或這台的別的分頁）改了同一個東西，第二次會不會把它蓋掉。這一欄跟鍵有沒有沿用無關，但決定了「基準」要不要納入（第 2 節）。

### 1a. 自然冪等

| 操作（前端位置） | 伺服器（後端位置） | 第二次 | 中間有人改過 |
| --- | --- | --- | --- |
| 版本還原 `noteHistoryWriter.ts` `restoreVersion` | `routes/nodes.ts` 版本還原 → `services/nodeUpdate.ts` `restoreNodeVersion` | 內容已等於那個版本，回「沒變」，不寫 | **會蓋掉**：沒有基準，整篇換回那個版本 |
| AI 執行的復原／重做 `undoAgentRun`／`redoAgentRun` | `routes/history.ts` → `services/history/agentRunUndo.ts` `revertRun` | 已在那個狀態的筆記列為「已復原」 | 安全（第一次就是三方合併） |
| 「還原到這時」的復原 `undoRewind` | `services/history/rewind.ts` `undoRewind` | 已復原的列為「已復原」 | 安全 |
| 「還原到這時」 `rewindWorkspace` | `services/history/rewind.ts` `rewindWorkspace` | 已還原的筆記變「過時」，不再寫 | **會蓋掉**：中間被改過的筆記會再開一次新的還原，整篇換回去 |
| 新增視角 `viewWriter.ts` `create` | `services/noteViews.ts`／`services/tagViews.ts` | 409 名稱重複 | 第一個視角被改名或刪掉時會**多出一個**視角 |
| 刪除視角 `viewWriter.ts` `remove` | 同上 | 404 | — |
| 刪除標籤功能 `tagConfigWriter.ts` `removeFunction` | `services/functionRefs.ts` | 404 | **會蓋掉**：中間有人加回去，又被刪掉 |
| 加標籤功能 `tagConfigWriter.ts` `addFunction` | `services/functionRefs.ts` | 已有，不寫（**也不記下鍵**） | **會蓋掉**：中間有人移除，又被加回來 |
| 段落獨立成子筆記 `blockChildWriter.ts` `moveToChild`／`moveSelectionToChild` | `services/blockChildNote.ts` | 409（選取已變／段落已不在） | — |
| 子筆記展開回來 `blockChildWriter.ts` `expand` | 同上 | 409（子筆記已不是子筆記） | — |
| 復原整個操作 `blockChildWriter.ts` `undo` | `services/eventRestore/restore.ts` `restoreEvent` | 409「已經是這樣」 | — |
| 衝突改回（一般屬性）`propertyWriter.ts` `revertConflict` | `services/attributeWrites.ts` `revertAttributeConflict` | 409 屬性已變 | — |
| 任務放進筆記／拿出來 `taskWriter.ts` `placeTask`／`unplaceTask` | `modules/tasks/placement.ts` | 409 已放進／不在筆記裡 | **會蓋掉**：中間有人拿出來，又放回舊位置 |
| 安裝標籤包 `lib/moduleLibrary.ts` `installTagPack` | `services/tagPacks.ts` | 409 標籤同名 | 中間標籤被改名或刪掉，而且包裡沒帶 id 時會**多裝一份** |
| 模組開關、時間設定 `workspaceWriter.ts` | `services/workspaceModules.ts`、`services/workspaceTime.ts` | 沒變，不寫（**也不記下鍵**） | **會蓋掉** |
| 從講義抽卡片的刪除補救、`deleteNotes` | `routes/nodes.ts` 刪除 → `services/nodeTrash.ts` | 404 | — |
| AI：問 AI（`useNoteChat.ts`，`request_id` 在一次對話輸入內固定）、提及 AI 送出（`useAgentMentions.ts`） | `services/aiSessionStart.ts`、`services/agentSessions.ts` | 回原本那一回合（伺服器用 `request_id`／提及去重） | — |
| AI：取消、接受／拒絕建議（`useNoteChat.ts`、`useAiSuggestions.ts`、`useHandToAi.ts`、`useAgentMentions.ts`） | `services/agentSessions.ts` `cancel`、`services/aiSuggestions.ts` | 已決定的項目不再動 | — |
| AI：把回覆插進筆記 `useAgentMentions.ts` | `services/agentSessions.ts` `insertReplyAsSuggestion` | 相同建議已在 → 回那一個 | 筆記改過或建議被拒過時**多一則建議** |

### 1b. 會重複

| 操作（前端位置） | 伺服器（後端位置） | 使用者看到什麼 |
| --- | --- | --- |
| 從講義抽卡片 `modules/review/extractCards.ts` → `lib/data/noteStructure.ts` `createChildNotes` | `routes/nodes.ts` 建立筆記 | **同樣的卡片筆記出現兩份**。每次執行都重新產生子筆記 id，所以連同一頁裡重按都是新鍵（不只重新載入）；只有同步把第一批帶回來之後再按，標題比對才會跳過。 |
| 手寫還原到某個版本 `noteHistoryWriter.ts` `restoreInkVersion` | `services/history/inkChanges.ts` → 屬性寫入（「一律記錄」） | 歷史多一筆「還原手寫」；中間有人畫過會被**整頁換掉**。 |
| 衝突改回（手寫、頁面層）`propertyWriter.ts` `revertConflict` | `services/attributeWrites.ts` | 歷史多一筆同樣的修改（中間的修改會被三方合併，不會丟）。 |
| 段落重新指定 `blockChildWriter.ts` `reassign` | `services/blockAnchors/blockNodeLink.ts` | 歷史多一筆「確認段落位置」。**伺服器從不記下這把鍵**，所以今天連同一把鍵重送也會再做一次。 |
| 一起發布 `modules/website/websiteWriter.ts` `includeNotes` | `modules/website/routes.ts` | 每篇筆記歷史各多一筆「發布」；中間有人設成不發布的又被發布。 |
| 一起不發布 `websiteWriter.ts` `keepSubtreeOff` | `services/siteDefault.ts` | 最上層那篇多一筆；中間重新發布的又被收回。 |
| 訂閱存放位置 `workspaceWriter.ts` | `modules/rss/sourceSpace.ts` → `services/workspaceSettings.ts` | 歷史多一筆設定修改；中間新加的訂閱也被搬走。 |
| 交給 AI `hooks/useHandToAi.ts` | `services/aiSessionStart.ts` | **每按一次產生新的 `request_id`**，所以重按就是第二個 AI 工作階段（兩份回覆、兩倍用量）。 |
| 清空 AI 對話 `components/infoAi/useNoteChat.ts` | `services/panelChat.ts` | 中間新問的也一起被清掉。**伺服器從不記下這把鍵**。 |

### 1c. 從表中看出的三件事

1. **換鍵只是一半的原因**。抽卡片與交給 AI 是在呼叫端每次重新產生 id，跟 Map 無關；這兩處要讓 id 屬於意圖本身（第 2.3 節）。
2. **有幾條伺服器路徑不記下鍵**（段落重新指定、清空對話、幾個「沒變」就提早回的分支）。只修前端，這幾條還是會做兩次；
   而「沒變」分支不記鍵，會讓之後同一把鍵重送時在新狀態上再做一次（`spendIdempotencyKey` 的註解寫的正是這個情形）。
3. 「中間有人改過會蓋掉」的那一欄是**沒有基準**造成的，不是鍵造成的；沿用鍵不會讓它變壞，但新的意圖定義必須避免把「看到新狀態之後的新決定」當成重試。

## 2. 「同一個意圖」的新定義

### 2.1 兩個草圖

- **草圖 A（建議）：意圖＝資源＋請求內容＋基準，鍵在意圖第一次發出時產生，之後只跟著這個意圖走。**
  - 資源：今天 `makeOnlineOperation` 的第一個參數（`node:<id>`、`views:<owner>`…），不變。
  - 請求內容：每一步的方法、路徑、內容（今天的 `fingerprint`），不變。
  - 基準：做決定那一刻這台看到的資源樣子，由呼叫端給（見 2.2 的表），存進本機紀錄；重試時拿現在的樣子比，不同就是新意圖、新鍵。
  - 「中間有別的寫入」不再換鍵：寫別篇筆記不改變這個資源的基準；寫同一個資源會改變基準（本機副本收到確認後就變了），自然換鍵。
- **草圖 B：意圖＝資源＋請求內容＋這台已知的伺服器位置（`X-Onden-Event-Position` 的水位）。**
  - 好處：不用每個呼叫端定義基準，水位已經在本機（`lib/data/writePositions.ts`）。
  - 壞處：任何裝置在工作區寫任何東西，水位都會往前，等於把今天「別的寫入就換鍵」從這台擴大到全部裝置，**比現在更常換鍵**。不採用。

呼叫範例（草圖 A，只是形狀，名稱在實作批再定）：

```ts
// 版本還原：基準是這篇筆記在本機副本裡的內文與標題
onlineOperation(`node:${nodeId}`, t("Version restore needs a connection."), async (submit) => { … },
  { base: noteBase(nodeId) });
// 抽卡片：子筆記 id 屬於意圖，重試拿回同一組
noteStructure.run(async (submit, intent) => createChildNotes(submit, node.id, cards, { newId: intent.newId }));
```

### 2.2 每類操作的基準

| 資源 | 基準（這台看到的） | 為什麼夠 |
| --- | --- | --- |
| `node:<id>`（版本還原、手寫還原、衝突改回、標籤功能） | 本機副本裡這篇筆記的內文、標題、相關屬性的摘要 | 這些操作要防的就是「看到新內容後又做一次」 |
| `views:<owner>` | 這個擁有者的視角清單（id 與名稱） | 防「刪掉第一個視角後又建一次」被當成重試 |
| `task:<id>` | 任務目前放在哪篇筆記、哪一行 | 放進／拿出互為反向 |
| `history:rewind`、`agent-run:*`、`rewind:*` | 選中的筆記各自的基準 | 還原到這時一次動多篇 |
| 工作區設定、發布 | 目前的設定值、各篇的發布旗標 | 同上 |
| AI 送出類 | 不需要：伺服器已用 `request_id` 去重，只要 `request_id` 屬於意圖（2.3） | — |

基準用的是本機副本（跨重新載入仍在），不是記憶體；計算基準的函式放在各領域 writer 旁，`makeOnlineOperation` 只比較字串，不懂各領域。

### 2.3 意圖裡要固定的 id

呼叫端在 `work` 裡產生的 id（`createChildNotes` 的子筆記 id、`useHandToAi` 的 `request_id`）必須第一次產生後就存進意圖，重試拿回同一組。
做法：`work` 收到一個 `intent.newId(i)`，第一次產生並記下，重試回傳記下的那個。這樣「回應遺失後重試」會打到伺服器的「id 已存在」（建立筆記 409 `note_exists`）或 `request_id` 去重，不會多建。

### 2.4 為什麼不會對伺服器沒套用的新決定回「已做過」

今天註解擔心的是：同一把鍵被拿去送一個「伺服器沒套用過的新決定」，伺服器卻因為鍵已記下而回 `{deduped:true}`，人以為做了其實沒做。論證新規則不會發生：

1. 伺服器只在「帶著這把鍵的那個請求已經提交」時回 `{deduped:true}`（`app.ts` 的中介層查 `committedIdempotencyKey`；交易內的 claim 與寫入同生同死，`spine/idempotency.ts`）。
2. 前端一把鍵只在第一次發出某個意圖時產生，只跟那個意圖（資源、每一步的內容、基準）一起送；內容或基準有任何不同就產生新鍵。所以「已提交的那個請求」就是**同一個資源、同樣內容、從同一個基準做的決定**。
3. 因此 `{deduped:true}` 的意思永遠是「你這個決定已經做過了」，沒有「別的決定佔了這把鍵」的情形。
4. 唯一分不出來的情形：第一次已套用、這台還沒看到結果、人又在**同一個基準**上做了一模一樣的決定。這就是重試本身，回「已做過」是對的。
   人如果看到了結果（本機副本更新，基準就變了）再做一次，那是新決定，會拿新鍵。
5. 伺服器端加保險（分批第 3 批）：鍵記下時一併記「方法＋路徑」，同一把鍵換了方法或路徑就回 422，而不是 `{deduped:true}`。
   不比內容：一般筆記的寫入在補丁失敗後會用同一把鍵改送整份內容（`writeQueue.ts` 的 `sendWithDeadline`），內容不同是合法的。

條件：伺服器端「沒變就提早回」的分支要記下鍵（`spendIdempotencyKey`），否則第 4 點裡「第一次已套用」可能沒有留下鍵，重試會在新狀態上再做一次（1c 第 2 點）。

## 3. 撐過重新載入

### 3.1 放在哪裡：一個機制，但不放進自動排空的佇列

| | 草圖 A：放進 `pending_writes`，加一欄「線上操作」 | 草圖 B（建議）：同一個本機資料庫加一張「未完成的線上操作」表 |
| --- | --- | --- |
| 共用的部分 | 全部 | 本機資料庫 worker、寫入日誌（`localDbJournal.ts`）、帳號分區（`accountStorage.ts`）、「先記下再送」規則、各分頁之間的 Web Lock（`sendingHere.ts`） |
| 要改的讀取者 | 排空（`drain`）、「還有幾筆待同步」、「先同步再繼續」的前提檢查、恢復面板、開機收養（`adoptUnconfirmedWrites`）、離開前保護、同步狀態……**每一處都要學會跳過線上操作**，正是規則說的「每個入口再補一個分支」 | 只有線上操作自己讀這張表 |
| 語意 | 混在一起：待送的寫入會自動送，線上操作不能自動送 | 分開：待送的寫入「一定會送」；線上操作「等人再做或伺服器說已完成」 |

建議 B。理由是兩者的承諾不同：一般筆記寫入在記下那一刻就算「保存（待同步）」，之後一定送；線上操作在伺服器接受之前畫面上不算數，重新載入後**不能自己在背景做**（例如「還原到這時」不該在人已經去做別的事之後突然生效）。
共用的是持久化與鍵的生命週期，不共用「排空」。`makeOnlineOperation` 仍是唯一入口，呼叫端不變（除了給基準）。

### 3.2 生命週期

1. 第一次發出：寫入本機紀錄 `{ 帳號, 工作區, 資源, 基準, 每一步 {內容, 鍵, 是否已確認}, 建立時間, 頁面載入 }`，**寫好才送**。本機儲存失敗：照今天的做法只放記憶體並照送（不擋人；重新載入就失去保護，與今天相同）。
2. 每一步收到確認：標記「已確認」。全部完成：刪除紀錄。
3. 伺服器拒絕（4xx 永久拒絕）：刪除紀錄（今天的行為）。
4. 可重試失敗（斷線、逾時、5xx）：紀錄留著。人再做同一件事（資源、內容、基準都一樣）時沿用每一步的鍵；已確認的步驟不再送（今天的行為，只是現在撐過重新載入）。
5. 重新載入後的開機：對每筆**不是這次頁面載入做的**紀錄，問伺服器「這把鍵做完了沒」。
   - 已完成：刪除紀錄，顯示一句白話「上次的『還原版本』已經完成」，並讓相關畫面重新讀一次。
   - 沒有紀錄：**不刪**（請求可能還在路上，晚一點才提交），也不自動送；等人再做同一件事，或到期。
6. 到期：建立超過本機期限（建議 14 天）就刪除，不提示。
7. 基準不同：人在新狀態上做的是新決定，舊紀錄刪掉、新鍵（舊的若其實已套用，人看到的也是套用後的狀態，所以這是有意的新決定）。

「問伺服器這把鍵做完了沒」是新的讀取端點（只回「已完成／沒有」與事件位置，不回內容）。伺服器端已有 `committedIdempotencyKey` 可用；端點只查自己工作區的鍵，與中介層同一個範圍。
不加這個端點的替代：開機不問，只靠人再做時沿用鍵。缺點是人看不到「上次其實做完了」，可能以為失敗而去做別的補救；所以建議加（第 5 節第 2 題）。

### 3.3 三種主機

| 主機 | 前端紀錄存在哪 | 伺服器的鍵存在哪 | 要注意 |
| --- | --- | --- | --- |
| 自架／雲端伺服器 | 頁面的本機資料庫（IndexedDB 上的 sql.js），帳號分區 | Postgres `idempotency_keys`，每天清 30 天以前的 | 期限見 3.4 |
| 桌面版（Electron＋本機 Node 後端＋PGlite） | 同上（同一份前端） | PGlite 裡同一張表；`server.ts` 的清理一樣會跑 | 同上 |
| 瀏覽器版（後端在頁面的 worker） | 同上 | worker 裡 PGlite 的同一張表；**worker 不跑清理**，鍵一直留著 | 後端的寫入日誌（`packages/backend/src/browser/journal.ts`）重放時帶原本的標頭，所以「已套用但回應沒回到頁面就重新載入」時，鍵在重放後也在資料庫裡，前端沿用同一把鍵就會拿到「已做過」。三種主機用同一份前端程式，**不需要分岔**。 |

### 3.4 伺服器保存期限

- 今天 30 天（`server.ts` 的 `prune-idempotency-keys`）。migration 064 的註解假設「佇列不會跨週重試」，但離線佇列本身沒有期限：一台筆電離線五週後回來，排空時鍵已被清掉，重送可能做兩次。這是**既有缺口**，不只線上操作。
- 建議：伺服器保留 **90 天**；本機線上操作紀錄 14 天；離線佇列裡超過 80 天的寫入在送出前提醒人（另開 issue，不在本提案範圍）。表很小（一筆一個 UUID），90 天的量不是問題。數字需擁有者決定（第 5 節第 1 題）。

## 4. 故障注入測試計畫

全部是整合測試：前端寫入路徑接真的後端（隔離測試資料庫），在中間攔截回應。每一項先在今天的程式上跑，**預期失敗**（附輸出），修完後通過。

| # | 情境 | 怎麼做 | 通過條件 |
| --- | --- | --- | --- |
| T1 | 已套用、回應遺失 → 重新載入 → 重試 | 版本還原：伺服器提交後丟掉回應；清掉頁面記憶體（模擬重新載入，本機資料庫保留）；同一個基準再做一次 | 伺服器 `domain_events` 只有一筆還原；前端回「已完成」 |
| T2 | 同 T1，但重新載入後開機就問 | 不重按，只開機 | 紀錄被清掉、顯示一次「上次的…已經完成」，沒有送出任何寫入 |
| T3 | 中間有別篇筆記寫入 | T1 的回應遺失後、重試前，存一篇別的筆記並等它確認 | 仍只有一筆還原（今天這裡會兩筆） |
| T4 | 抽卡片回應遺失 | 第二張卡的建立回應遺失；同一頁重按、以及重新載入後重按 | 每張卡只有一篇筆記 |
| T5 | 同一個資源中間被別人改過（**不能回「已做過」**） | 第一次**沒有**到伺服器（請求在送出前就失敗）；另一個帳號改了那篇筆記；這台同步後重做 | 用新鍵、真的套用；回應不是 `{deduped:true}` |
| T6 | 同上，但第一次其實已套用、這台還沒同步 | 第一次提交後丟回應；另一個帳號接著改；這台**沒同步**就重試 | 回「已做過」，另一個帳號的修改還在（沒被蓋掉） |
| T7 | 負向對照：真正的新決定 | 還原成功並同步後，人改了內容，再還原同一個版本 | 新鍵、真的套用（今天也是這樣，確認沒退步） |
| T8 | 負向對照：伺服器拒絕 | 還原被拒（權限） | 紀錄刪掉；再做一次是新鍵；伺服器沒有任何寫入 |
| T9 | 帳號隔離 | A 帳號留下未完成紀錄，登出換 B | B 看不到、不會沿用 A 的鍵 |
| T10 | 多分頁 | 兩個分頁同時對同一個意圖重試 | 只有一個分頁送出（Web Lock），伺服器一筆 |
| T11 | 三種主機 | T1 在桌面版的本機後端與瀏覽器版 worker 各跑一次（瀏覽器版：worker 寫完日誌、回應前重新載入） | 都只有一筆 |
| T12 | 伺服器不記鍵的路徑 | 段落重新指定、清空 AI 對話：同一把鍵送兩次 | 第二次 `{deduped:true}`，沒有第二筆事件（今天會失敗） |

## 5. 分批與要擁有者決定的事

### 分批（每批一張 PR，都在同步核心）

1. **伺服器先補洞**：段落重新指定、清空 AI 對話、各「沒變就提早回」的分支都記下鍵（`spendIdempotencyKey` 或走 `mutate`）；加守門測試：每個帶鍵的寫入路由，同一把鍵送兩次只寫一次（T12）。這批不動前端，單獨就有價值。
2. **意圖的定義（只在記憶體）**：`makeOnlineOperation` 改成「資源＋內容＋基準」，拿掉 `getWriteEpoch()` 判斷；呼叫端給基準；`intent.newId`（抽卡片、交給 AI）。T3–T8。
3. **跨重新載入**：本機資料庫加表、先記下再送、開機詢問端點、到期；伺服器鍵記下方法與路徑、保存期限改為擁有者決定的數字（migration）。T1、T2、T9–T11。
4. （另開 issue，不在本提案）「中間有人改過會蓋掉」的那一欄：版本還原、還原到這時、任務放進筆記等加伺服器端基準檢查。這是另一個問題（沒有基準的寫入），本提案只保證不因換鍵而多做。

### 要擁有者決定的事

> 已決定（擁有者 2026-12-06「按你的建議」）：1. 90 天；2. 要主動告知；3. 另一張表。

1. **伺服器記住「做過了」要多久？** 今天 30 天。離線超過一個月的筆電回來時，佇列裡的寫入可能被做兩次。建議改成 90 天（資料很小）。
2. **重新載入後，要不要主動告訴你「上次那個操作其實已經完成」？** 要的話伺服器多一個小的查詢入口；不要的話，只在你再按一次時安靜地回「已完成」。建議要。
3. **未完成的線上操作，要跟一般筆記的待送佇列放在同一張表，還是同一個本機資料庫裡的另一張表？** 建議另一張表：一般筆記一定會自動送出，線上操作（例如「還原到這時」）重新載入後不該自己在背景生效；放同一張表要在七、八個地方加「跳過」。

## 6. 一次寫入的總圖（跨前後端）

> 擁有者 2026-12-06 要求併進本提案（PR 留言轉述）：把一次寫入從按鍵到伺服器確認、到別台裝置收到，經過哪些狀態與機制畫成一張總圖，並標出哪些狀態目前在兩個以上的地方各自管理。
> 現有的分圖：[筆記寫入](../note-writes.md)、[只送差異](../patch-writes.md)、[領域寫入](../domain-writes.md)、[復原](../restore-writes.md)、[網站寫入（歷史紀錄）](../website-writes.md)、[同步協定](../sync-protocol.md)、[stampedMerge](../../../packages/backend/src/spine/stampedMerge/README.md)。
> 這一節是讀 2026-12-06 的 `origin/main`（合併進本分支的 `a044672fd`）與上述文件整理的，**沒有跑程式量測**；行號是那個版本的行號。只讀程式推出、沒有跑過的標【推論】，連程式都沒讀到的標【沒驗證】；「會不會不一致」欄裡的「刻意」是依程式註解判斷，請審查者核對。
> 這一節只串起來、不重抄細節：每條路的細節回到上面的分圖。
> 注意：[同步協定](../sync-protocol.md) 第 0–6 節寫的是「用戶端也產生領域事件」的方向；現況仍是用戶端送 HTTP 意圖、伺服器產生事件（該文件第 0 節自己也這樣寫）。下圖畫的是現況。

### 6.1 總圖（機制）

```mermaid
flowchart TD
  K["按鍵／編輯器防抖（草稿只在記憶體）"] --> W{"哪一種寫入"}

  W -->|"一般寫入：noteWriter／領域 writer → writeLifecycle → submitWrite"| R["recordWrite：寫一列 pending_writes（含冪等鍵），本機資料庫 journal strict 寫進磁碟"]
  R --> P["更新本機副本與畫面；optimisticFields 記下待確認欄位"]
  P --> L1["writeLifecycle 資源車道（inWriteOrder）→ writeQueue 單一車道（serialized＋分頁鎖）；這一列由 sendingHere 的 Web Lock 標為「這一頁自己送」"]
  L1 -->|"線上、前面沒有待送"| H["HTTP 請求＋Idempotency-Key（可能是補丁，失敗改送整份，同一把鍵）"]
  L1 -->|"離線／可重試失敗"| Q[("pending_writes 等排空（drain，退避重試）")]
  Q --> H

  W -->|"線上操作：makeOnlineOperation"| O["inWriteOrder 資源車道；前提：線上、沒有待送；鍵在記憶體 attempts Map"]
  O --> H
  W -->|"sendWrite（呼叫端自己給鍵）"| H

  H --> M["app.ts 中介層：鍵已提交 → 200 {deduped:true}，附原本的事件位置"]
  M --> D["路由 → 領域操作 → spine/mutate：事件鎖、重讀目前 actor、權限、冪等 claim"]
  D --> T["同一個交易：狀態列＋欄位標記（觸發器）＋domain_events＋idempotency_keys＋outbox／dispatcher_pending 意圖"]
  T -->|"提交"| C["afterCommit：事件位置標頭、SSE「changed」、資料表 NOTIFY"]
  T -->|"回滾"| X["什麼都沒留下（鍵也沒有）；回錯誤"]

  C --> A["回應＋X-Onden-Event-Position"]
  A --> F["前端：刪掉那一列、提高水位、答案併回本機副本（不蓋掉還在等回應的欄位）"]
  X --> FR["前端：拒絕 → 文字進復原面板；可重試 → 留在佇列"]

  C --> S["其他裝置的頁面：收到 tick → POST /api/sync 增量 → applySync → 本機副本"]
  T --> B["其他節點（桌面／手機的 PGlite）：修改包或快照帶著欄位標記 → stampedImport → stampedMerge 合併，寫進自己的 domain_events（received）"]
  T --> E["outbox 工作者（至少一次）：git 備份等外部副作用；dispatcher：連鎖的內部派生"]
```

瀏覽器版（後端在頁面的 worker）多一層：請求在 worker 裡**先寫進後端自己的寫入日誌**（`packages/backend/src/browser/journal.ts`）才執行；重新開機時重放副本之後的紀錄（帶原本的冪等鍵）。桌面版是同一份後端跑在本機 Node＋PGlite，路徑和伺服器相同。

### 6.2 生命週期（狀態圖）

```mermaid
stateDiagram-v2
    [*] --> 編輯中: 按鍵／按下按鈕
    編輯中 --> 已記下: 一般寫入 recordWrite（先寫佇列列，strict）
    編輯中 --> 線上嘗試: 線上操作 makeOnlineOperation（不進佇列）
    已記下 --> 本機已顯示: 更新本機副本（mirror）
    本機已顯示 --> 送出中: submitWrite → sendRecorded（帶冪等鍵；必要時改送差異）
    本機已顯示 --> 待同步: 離線／前面還有待送
    待同步 --> 送出中: 排空 drain（同一把鍵）
    送出中 --> 待同步: 可重試失敗（斷線、逾時、5xx、401）
    送出中 --> 已拒絕: 永久拒絕（4xx）
    線上嘗試 --> 送出中線上: submit（attempts Map 裡的鍵）
    送出中線上 --> 線上嘗試: 可重試失敗（鍵只留在記憶體）
    送出中線上 --> 已放棄: 永久拒絕（刪掉 attempt）
    送出中 --> 伺服器處理: HTTP 到達
    送出中線上 --> 伺服器處理: HTTP 到達
    伺服器處理 --> 已確認: 中介層查到已提交的鍵，回「已做過」
    伺服器處理 --> 交易中: 事件鎖、重讀操作者、查權限、claim 鍵
    交易中 --> 已拒絕: 領域拒絕（整筆回滾，鍵也回滾）
    交易中 --> 已提交: 狀態、domain_events、idempotency_keys、戳記、outbox 意圖同一交易提交
    已提交 --> 已確認: 回應帶事件位置；前端抬高水位、刪佇列列
    已提交 --> 外部副作用: outbox 排空（GitHub 備份、網站部署…，至少一次）
    已提交 --> 別台收到: SSE「changed」→ /api/sync 增量 → 本機副本
    已提交 --> 別個節點收到: 自有節點交換（修改包，stampedMerge 合併，旗標 ONDEN_PEER_TRANSPORT）
    別個節點收到 --> 別台收到: 收方節點寫自己的 domain_events，它的頁面照樣 /api/sync
    已拒絕 --> [*]: 文字進復原面板（一般寫入）／回報錯誤（線上操作）
    已確認 --> [*]
    已放棄 --> [*]
```

### 6.3 狀態表

| 狀態 | 誰持有 | 存在哪裡 | 怎麼進下一步 | 失敗或重新載入時 |
| --- | --- | --- | --- | --- |
| 編輯中 | 編輯器草稿、表單 | 記憶體（`draftActions.ts` 約 1.5 秒防抖） | 防抖到期、手動保存、離頁、按下按鈕 | 防抖期間被殺掉：這段字沒有任何紀錄（[note-writes](../note-writes.md#送出前先記下2026-11-18)「還剩的空窗」）；離頁時 `rememberUnconfirmedWrite` 同步留 localStorage 副本（`writeRecovery.ts:307`） |
| 已記下 | `writeQueue.recordWrite`（`writeQueue.ts:243`），經 `writeLifecycle.commit`（`writeLifecycle.ts:40`） | 本機資料庫 `pending_writes` 一列（`localDbSchema.ts:144`，journal `strict`）；鍵在這一刻產生（`writeLifecycle.ts:35`／`writeQueue.ts:279`） | 寫好之後才更新本機副本、才送 | 寫不進去（磁碟滿）：照送，沒有這一列（回 false）；重新載入：列還在，下一頁的排空照原鍵送 |
| 本機已顯示 | 領域 writer 的 `mirror`、`optimisticFields`（`optimisticFields.ts:5`） | 本機副本（sql.js）＋記憶體的欄位帳 | `submitWrite`（`writeLifecycle.ts:51`） | 重新載入：本機副本＋待同步投影（`pendingNoteProjection`）重建畫面；記憶體欄位帳消失 |
| 未確認的離頁副本 | `writeRecovery.rememberUnconfirmedWrite`（`writeRecovery.ts:307`）；舊版 sessionStorage 格子（升級時讀一次） | localStorage 復原區（帳號分區） | 下一頁開機 `takeInLeftWrites`／`adoptUnconfirmedWrites`（`writeQueue.ts:195,149`）照原鍵排進佇列 | 是它存在的目的：`pagehide` 不能等 worker，先同步留一份 |
| 送出中（一般） | `sendRecorded`（`writeQueue.ts:311`）；這一頁持有以鍵命名的 Web Lock（`sendingHere.ts:17`） | 記憶體＋那一列；請求用 `sendWithDeadline`（`writeQueue.ts:49`），能送差異就送差異（`patchedBody.ts:55`），25 秒放棄 | 回 2xx → 已確認；`patch_base_unknown` → 同一把鍵改送整份（`writeQueue.ts:56-61`） | 可重試失敗：那一列留著，`scheduleRetry`；頁面死掉：瀏覽器放鎖，別的分頁或下一頁照原鍵送 |
| 待同步 | 佇列 | `pending_writes`（依 `made_at` 排） | `flushPendingWrites` → `drain`（`writeQueue.ts:473`；跨分頁鎖 `onden-pending-drain`，`writeQueue.ts:131`） | 一直留著（沒有期限）；伺服器的鍵 30 天後被清（`server.ts:84`），見 6.5 第 2 項 |
| 線上嘗試 | `makeOnlineOperation`（`onlineWrite.ts:44`），每個 writer 各一個實例 | **只有記憶體**：`attempts` Map（`onlineWrite.ts:46`），鍵在 `onlineWrite.ts:68` 產生 | 前提：在線、`waitingWrites()` 為空（`onlineWrite.ts:61-62`） | 重新載入或這台有別的寫入（`getWriteEpoch()` 變了，`onlineWrite.ts:57`）：鍵消失，下一次是新鍵——本提案第 1 節的問題 |
| 送出中（線上） | 同上，在資源的 `inWriteOrder` 隊伍裡（`writeLifecycle.ts:25`） | 記憶體 | 2xx：`step.acknowledged`（`onlineWrite.ts:77`），之後重試不再送這一步（`onlineWrite.ts:72`） | 永久拒絕：刪 attempt（`onlineWrite.ts:80`）；可重試：attempt 留在記憶體；**沒有任何本機資料庫紀錄** |
| （第三條：單次線上寫入） | `sendWrite`（`onlineWrite.ts:105`），複習、行事曆、空間、RSS、推播等 writer 在用 | 記憶體；鍵每次呼叫預設新產生（`onlineWrite.ts:109`） | 呼叫端自己決定要不要拿同一把鍵重試 | 沒有 attempt、沒有佇列；重送語意由各呼叫端自己管【推論：沒有逐一讀十個呼叫端】 |
| 伺服器處理（中介層） | `app.ts:350-366` | 讀 `idempotency_keys` | 鍵已提交 → 直接回 `200 {deduped:true}`＋當初的事件位置（`app.ts:359-363`）；否則把鍵放進請求情境（`withIdempotencyKey`） | — |
| 交易中 | `spine/mutate.ts` `mutate`（`mutate.ts:209`）；筆記保存走 `nodeUpdate.ts` `saveNodeChange`（`nodeUpdate.ts:370`，一般 PATCH 與版本還原共用）；事件復原走 `runRestore`（`mutate.ts:113`） | Postgres 交易：事件鎖（`mutate.ts:270`）、重讀操作者（`mutate.ts:271`）、寫入戳記（`mutate.ts:280`，`spine/stamps.ts`）、claim（`idempotency.ts:60-64`，`mutate.ts:294`） | 內文三方合併：`resolvePatched` 還原差異（`nodeUpdate.ts:130`），比的是「顯示的內文」（`shownBodiesOf`，`nodeUpdate.ts:391`），`mergeBody`（`nodeUpdate.ts:464`） | 任何拒絕或例外：整筆回滾，鍵也回滾，重試可以再 claim（`txHooks.afterRollback`，`idempotency.ts:72`） |
| 已提交 | 資料庫 | `domain_events`（唯一入口 `db.ts:903` 起）；`idempotency_keys.event_position`（`idempotency.ts:89-95`）；戳記表；`outbox`（`outbox.ts:232` `enqueueEffect`，在同一交易） | 提交後：SSE「changed」tick（`db.ts:940`）、回應的事件位置（`db.ts:942`、`eventPosition.ts`） | 回應遺失：重試命中中介層的 `{deduped:true}` |
| 已確認 | 前端 | 頁面水位（`writePositions.ts:32`，回應標頭一到就抬，`writePositions.ts:174-179`）＋本機副本水位（`localDbWorker.ts:774-778`）；刪佇列列（`writeQueue.ts:342`） | 之後讀到低於水位的同步回答不套用、再問一次 | 刪列失敗：列留著，只會再送同一把鍵，伺服器再回已做過（`writeQueue.ts:341` 的註解） |
| 外部副作用 | `outbox` 排空（`outbox.ts`，至少一次、每種效果必須冪等，`outbox.ts:29-41`） | `outbox` 表；自己的去重 `dedupKey` | 背景重試 | **不是送到別台裝置**：outbox 只做資料庫外的效果（git、GitHub 備份、網站部署 `pages_push`、embed、RSS 抓取）。別台收到靠下一列 |
| 別台收到 | 另一台的頁面 | SSE tick 只帶 `latest`（`services/realtime.ts` 檔頭；`liveEvents.ts:88`）→ 讀 `/api/sync`（`syncEngine.ts:1118`）→ `takeAnswer`＋`applySync`（`syncEngine.ts:795-798`；畫面那一側是 `storeOps.applySyncDelta`，`storeOps.ts:261`）→ 本機副本游標 `last_event_id`（`localDbWorker.ts:577`） | 「changed」主題觸發讀增量（例：`hooks/useLiveEventLog.ts:173`）；同步引擎被 tick 叫醒的完整鏈【沒驗證】 | 斷線：重連後依游標補；伺服器退回（位置變小）：重建（`serverTruth.ts`） |
| 別個節點收到（自有節點交換） | 桌面版的本機後端 ↔ 中心（`services/peerExchange.ts`；只在 `ONDEN_PEER_TRANSPORT=1` 時跑） | 修改包：`readChangeBundle`（`spine/stampedBundle.ts`）→ `applyChangeBundle`（`stampedImport.ts:748`）→ `stampedMerge` 寫回單位；收方寫**自己的** `domain_events`（`spine/receivedEvents.ts` 檔頭：「nothing sends them anywhere」） | 「現在同步」或排程；每個 (origin, seq) 只收一次，收第二次不存任何東西 | 交換中斷：下一次依 `have` 重送；收方的頁面再從它自己的 `/api/sync` 拿 |
| 已拒絕 | `writeRecovery` | 本機資料庫 `pending_writes.rejection`（直接送出被拒 `preserveDirectRejection`，`writeQueue.ts:351`／`writeRecovery.ts:263`；排空時被拒 `preserveRejectedWrite`，`writeRecovery.ts:253`）；落盤前 localStorage；刪列失敗記「欠一次刪除」（`storageSteps.refusedWriteStep`，`writeQueue.ts:355`） | 人在復原面板複製或移除 | 重新載入後仍在；被拒文字不當下一次的合併基準（`withoutRefusedBase`，`writeQueue.ts:336`） |

### 6.4 五條路在哪裡分岔、在哪裡會合

| 路 | 前端分岔點 | 伺服器入口 | 會合點 | 細節 |
| --- | --- | --- | --- | --- |
| 一般筆記儲存 | `draftActions` → `noteWriter`（`noteWriter.ts:57` 用 `makeWriteLifecycle`） | `PATCH /api/nodes/:id` → `updateNode` → `saveNodeChange` | 佇列與冪等鍵（前端）；`saveNodeChange` 的 claim＋事件鎖（後端） | [note-writes](../note-writes.md) |
| patch（只送差異） | **不是另一條路**：送出當下 `sendWithDeadline` 把整份＋原稿換成差異；佇列裡存的仍是整份 | `resolvePatched`（`services/patchedValue.ts:56`）還原成「新值＋原稿」 | 還原後交給原本的合併；失敗回 409，前端同一把鍵改送整份 | [patch-writes](../patch-writes.md) |
| 領域寫入（任務、屬性、標籤、關聯、白板） | 各 writer 經 `domainWriters` 共用 `writeLifecycle.commit` | 各自的路由，最後都進 `mutate` | 與筆記儲存共用同一條 `inWriteOrder` 隊伍、同一個佇列、同一套鍵 | [domain-writes](../domain-writes.md) |
| 還原 | **線上操作**：`noteHistoryWriter`（`noteHistoryWriter.ts:15` 自己 `makeOnlineOperation`）；不進佇列、不 `recordWrite` | 版本還原 → `restoreNodeVersion` → 同一個 `saveNodeChange`；事件復原 → `restoreEvent` → `runRestore`（`restore.ts:239`） | 伺服器端與一般保存共用 claim 與事件鎖；**前端不共用**任何持久紀錄 | [restore-writes](../restore-writes.md) |
| 網站寫入 | 設定與版型：`workspaceWriter`／`autosave` 走一般生命週期；發布、一起發布、一起不發布：`writers.online`（`makeOnlineWrite`，`websiteWriter.ts:51,57,65`） | `/api/publish*`；部署是 outbox 效果 `pages_push`／`site_bundle`（`modules/website/effects.ts`） | 設定與筆記儲存會合在佇列；發布與還原會合在線上操作；部署在 outbox 才離開資料庫 | [website-writes](../website-writes.md)（歷史紀錄，現況以程式為準） |

所以實際上只有**兩種前端承諾**（一定會送的佇列寫入、要人當下確認的線上操作）加一個零散的 `sendWrite`，在伺服器的
`idempotency_keys`＋事件鎖＋同一交易會合；之後分成三個出口：回應（這台）、SSE＋`/api/sync`（別台）、outbox（資料庫外）。
自有節點交換是第四個出口，但它在伺服器之間，收方再走第二個出口給自己的頁面。

### 6.5 在兩個以上的地方各自管理的狀態

| # | 同一件事 | 在哪幾處（路徑:行號） | 會不會不一致 | 不一致時使用者看到什麼 | 誰收掉 |
| --- | --- | --- | --- | --- | --- |
| 1 | 線上操作的某一步「做過了沒」 | 前端 `onlineWrite.ts:45-46,72-77`（`step.acknowledged`，記憶體）；伺服器 `spine/idempotency.ts:60-64`、`app.ts:359-363`（`idempotency_keys`）。前端產生或保存鍵的地方共五處：`pending_writes.idem_key`、`attempts` Map、`sendWrite` 的參數（`onlineWrite.ts:109`）、復原區紀錄、舊版 sessionStorage 格子 | **會**：前端那份在重新載入或 `getWriteEpoch()` 變了就消失（`onlineWrite.ts:57`），伺服器那份還在 30 天 | 第 1b 節：多一筆歷史、多一份卡片筆記、多一個 AI 工作階段 | 第 2 批（意圖改成資源＋內容＋基準）＋第 3 批（另一張表、開機詢問） |
| 2 | 一般寫入「做過了沒」 | 前端 `pending_writes`（`localDbSchema.ts:144`，成功後刪 `writeQueue.ts:342`）；伺服器 `idempotency_keys`；保存期限 `server.ts:84`（30 天）而佇列列沒有期限 | **會**（已知缺口，第 3.4 節）：離線超過 30 天後排空，伺服器已忘記鍵 | 回應遺失後的重送被當成新寫入：屬性或歷史多一筆，或蓋掉別人後來的修改【推論】 | 第 3 批把伺服器期限改成 90 天；佇列超過 80 天提醒另開 issue（不在本提案） |
| 3 | 同一筆未確認寫入的**持久紀錄** | `pending_writes` 那一列；localStorage 的 `rememberUnconfirmedWrite`（`writeRecovery.ts:307`，離頁與佇列寫不進去時）；舊版 sessionStorage 格子；瀏覽器版後端自己的寫入日誌（`packages/backend/src/browser/journal.ts`，帶原本的標頭與鍵）；本提案第 3 批再加線上操作表 | 設計上以冪等鍵對齊（同鍵只留一列），開機收養（`writeQueue.ts:149`）把 localStorage 那份排回佇列；瀏覽器版日誌是刻意的另一層（後端在頁面裡）；不一致只在兩種本機儲存都失敗時 | 復原面板多一份同樣的文字（[note-writes](../note-writes.md#沒有被收下的文字不算數2026-11-19) 列的 seed 609062751，仍開著） | 不在本提案；歸筆記寫入（`writeRecovery.ts` 的主人）。第 3 批的新表與 `pending_writes` 同一個資料庫、同一套帳號分區與 journal，不另起一套持久化 |
| 4 | 「還沒被確認」的清單與數字 | `pending_writes`；`syncStatus.ts:40-41`（`unconfirmed`，記憶體）；`syncStatus.ts:82,117`（`pendingCount`，記憶體計數）；`sendingHere.ts:17`（這一頁在送的）；`optimisticFields.ts:5`（每個欄位的待確認編輯） | 計數會漂：程式自己寫「看佇列本身，不看非同步更新的計數」（`writeQueue.ts:316`），排空後重算。**線上操作不在任何一份裡**：`makeOnlineOperation` 不呼叫 `noteUnconfirmed`（`onlineWrite.ts` 只呼叫 `noteWriteStarted`，第 73 行） | 「等待同步 N 筆」短暫不準；線上操作在路上時同步狀態顯示「已同步」【推論：沒在畫面上看過】 | 計數不在本提案（建議歸同步狀態 `syncStatus.ts`）；線上操作的「未完成」在第 3 批有自己的表，是否要讓同步狀態讀它，在第 3 批的 PR 寫明 |
| 5 | 「是不是同一個意圖」 | 全域寫入計數 `writeQueue.ts:225-230`（`submitWrite` 第 280 行、`sendWrite` 第 113 行、線上操作第 73 行都會加）；每個 `makeOnlineOperation` 實例各自一個 `attempts` Map——共 9 個實例（`workspaceWriter.ts:11`、`viewWriter.ts:43`、`tagConfigWriter.ts:15`、`blockChildWriter.ts:32`、`noteHistoryWriter.ts:15`、`onlineWrite.ts:96`、`domainWriters.ts:67`、`propertyWriter.ts:19`、`taskWriter.ts:89`） | 註解說「一個資源最多一個未完成的嘗試」（`onlineWrite.ts:19`），實際是**每個實例**各一個：版本還原與手寫還原同樣是 `node:<id>`，嘗試分別記在兩張 Map。今天不會出錯，因為全域計數一變兩邊都換鍵【推論】 | 今天沒有；但第 2 批拿掉全域計數後，兩個實例對同一資源各留一份嘗試就會各自沿用舊鍵 | 第 2 批：意圖紀錄只有一處（模組層級，或第 3 批的那張表），不跟著 writer 實例 |
| 6 | 伺服器端「做過了沒」的多套去重 | `idempotency_keys`（HTTP 鍵）；`agent_sessions.request_id`（`services/aiSessionStart.ts:62,98`）；建議的 `proposal_hash`（`services/aiSuggestions.ts`）；復原事件的 `tx_meta.restored_from`（`services/eventRestore/restore.ts` 檔頭）；outbox 的 `dedupKey`（`outbox.ts:232`）；呼叫端自訂的筆記 id → 409 `note_exists`（`routes/nodes.ts:112`，前端 `writeErrors.ts:72` 當成已存在）；自有節點的 (origin, seq)（`spine/stampedBundle.ts` 檔頭） | 刻意（領域去重不依賴標頭）；各自回答不同的問題，彼此不矛盾；但前端每次重新產生 `request_id` 或筆記 id 時，兩套都看不出是重試 | 交給 AI 按兩次 → 兩個工作階段；抽卡片 → 兩份卡片筆記（第 1b 節） | 第 2 批 `intent.newId`（讓這些 id 屬於意圖）；其餘各套本身不在範圍，維持現狀 |
| 7 | 位置與水位 | 頁面水位 `writePositions.ts:32`（記憶體）；本機副本水位 `localDbWorker.ts:774-778`（`sync_state.answer_watermark`）；同步游標 `localDbWorker.ts:577`（`last_event_id`）；伺服器 `idempotency_keys.event_position`（`idempotency.ts:89-95`）；SSE tick 的 `latest` | 刻意分三步比（`writePositions.ts` 檔頭：頁面、副本、再頁面）；頁面已拒、副本已收時把游標退回（`localDbWorker.ts:631-635`） | 最多是「再問一次」或寫入短暫等一下；剛存的字不會被舊回答蓋回 | 不在本提案；主人是 `writePositions.ts`／`lib/answerPositions.ts`，規則見 [decisions-core-sync](../../agents/decisions-core-sync.md) |
| 8 | 合併與合併基準 | 前端請求裡的 `base_markdown`（存在佇列列裡），送出當下 `withoutRefusedBase` 再換（`writeQueue.ts:336`）；伺服器 `domain_events.base_hash` 與戳記的 `onden.body_base_<筆記>` 在**同一句 SQL** 裡算（`db.ts:899-919`）。合併本身有四處：伺服器存檔的三方合併 `mergeBody`（`nodeUpdate.ts:464`）、節點之間的 `stampedMerge`（`stampedImport.ts:748`）、前端把回答併回本機副本 `reconcileFields`（`writeLifecycle.ts:78`）、補丁失敗後的 `rebasedOnStored`（`rebasedPatch.ts:15`） | 合併分工明確（同一台伺服器的並行存檔對節點之間；前端的併回只動本機副本，不寫伺服器）。基準：伺服器兩份同源，不會分歧；前端基準與伺服器顯示的內文不同時走 409 `patch_base_unknown` → 整份 | 一般不會看到；整份備援超過上限時丟掉原稿、不合併（[patch-writes](../patch-writes.md)） | 不在範圍。**提醒第 2 批**：本提案的「基準」（做決定時看到的資源樣子）是第三個叫「基準」的東西，名稱要和合併基準分開（例如 `decisionBase`），否則違反「同一概念同一名稱」 |
| 9 | 寫入順序 | `inWriteOrder` 的 `pending` Map（`writeLifecycle.ts:20,25`，每個分頁的記憶體）；佇列的 `made_at`；排空的跨分頁鎖（`writeQueue.ts:131`）；伺服器事件鎖（`mutate.ts:270`） | 已知：活著的分頁之間不同資源的順序只靠呼叫先後（[note-writes](../note-writes.md#送出前先記下2026-11-18)「這條規則不保證的」） | 少數情況較舊的標題贏；排在卡住的線上操作後面的存檔不送，直到那個操作結束或重新整理（兩條隊伍互相影響） | 不在本提案；歸筆記寫入。間接：第 3 批之後線上操作的「卡住」不會跨重新載入 |
| 10 | 被拒絕的保存 | 直接送出被拒 `preserveDirectRejection`（`writeRecovery.ts:263`，從 `writeQueue.ts:351` 呼叫）；排空時被拒 `preserveRejectedWrite`（`writeRecovery.ts:253`） | 兩條路進同一張表（`pending_writes.rejection`）與同一個復原面板；部分刻意（直接送出時頁面還在，領域可以就地回復） | 沒有差別，都在復原面板 | 不在本提案；之後可評估合併成一條 |
| 11 | 「別的地方改了，要重讀」 | SSE 的 `changed`／`effects`／`membership` tick（`liveInvalidation.ts:94-98`）；資料表 NOTIFY 的 `rows` tick（任務清單，`taskChanges.ts` 檔頭）；分頁回到前景；輪詢 | 刻意：`liveInvalidation.ts` 是唯一入口；`rows` 是較新的另一條（[前端狀態模型提案](frontend-state-model-2026-11-30.md)） | 最多是晚一點才看到別台的修改 | 不在本提案 |
| 12 | 「發生了什麼」的紀錄 | `domain_events`（給頁面同步、歷史、復原；`db.ts:903`）；欄位戳記與 `structure_log`（給節點之間；`stampedImport.ts:10`）；每次存檔一個版本（`note_versions`） | 刻意分工；但[同步協定](../sync-protocol.md)說「事件記錄是唯一的同步機制」已不完全成立（節點之間走戳記） | 看不到；是文件與現況不符 | 不在本提案；建議另開 issue 更新同步協定文件 |
| 13 | 交易後的工作 | `outbox`（外部副作用，`outbox.ts` 檔頭）；`dispatcherQueue`（內部連鎖派生，`dispatcherQueue.ts` 檔頭）：兩者都在同一交易寫意圖、之後重試 | 刻意（一個外部、一個內部） | — | 不在本提案 |

### 6.6 從總圖看出的事

1. **冪等鍵的生命週期是重複最多的狀態**：五個地方產生或保存鍵，規則各自寫在註解裡（「同鍵重送」「換鍵」「沿用」）。本提案做完後，前端只剩一條規則：**鍵在第一次記下時產生，跟著那一筆紀錄（佇列列或線上操作列），紀錄刪掉時結束**。建議實作第 3 批時，在 `docs/architecture/note-writes.md` 寫下這一條，並加守門：`randomUUID()` 產生 `Idempotency-Key` 只准出現在記下紀錄的入口。
2. **「還沒確認」有六份帳**，其中 `writeEpoch` 只為線上操作存在，第 2 批拿掉。其他幾份是否能合併，要另做一份盤點（不在本提案範圍）。
3. **伺服器端的鍵不知道請求內容**，所以「同一筆」的判斷完全在前端；第 3 批讓伺服器記下方法與路徑（第 2.4 節第 5 點），伺服器才有最低限度的保險。
4. 同步協定文件的第 0–6 節與現況不符（見本節開頭），建議另開 issue 改成「方向」或標明哪些已不採用。
5. 6.5 的第 1、5、6 項就是本提案的範圍：線上操作是唯一「伺服器記得、前端只記在記憶體」的路。第 3 批之後前端那份記在本機資料庫的另一張表，兩份都撐過重新載入，「做過了沒」以伺服器為準（開機詢問）。第 2 項是同一個缺口在一般寫入那一側的樣子：第 3 批只改伺服器期限，佇列那一側另開 issue。
6. 第 4、7、8、9 項不在本提案，列出來是為了第 2、3 批不要再加一份：新表只給線上操作讀（第 3.1 節草圖 B），同步狀態要不要讀它在第 3 批決定並寫進 PR。另外，本提案的「基準」（做決定時看到的資源樣子）是第三個叫「基準」的東西（第 8 項），實作時名稱要和合併基準分開。
7. 修正一個常見說法：**outbox 不是把寫入送到別台裝置**。別台裝置收到靠 SSE tick 加 `/api/sync` 拉增量；outbox 只負責資料庫以外的副作用。

