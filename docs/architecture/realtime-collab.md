# 即時共編實驗：兩個人同時編同一則筆記

> 涵蓋：packages/backend/src/modules/collab/**, packages/backend/src/services/bodyCommitted.ts, packages/backend/src/services/collabFlag.ts, packages/contract/src/collab.ts, packages/frontend/src/modules/collab/**, packages/frontend/src/lib/data/collabChannel.ts, packages/frontend/src/lib/data/draftRoomHold.ts, packages/frontend/src/lib/data/roomLeave.ts
> 狀態：現行（最後確認 2026-12-24）。**實驗，預設關閉**（`ONDEN_REALTIME_COLLAB=1` 才開）。只做內文（Markdown）；白板、表格、手寫、評論、訪客連結都不在內。
> 業主決定（2026-11-02，2026-11-11 說「派出去」）：用 `@codemirror/collab`（一個主持者排順序，落後的修改 rebase）；誰發起共編誰是主持者，現在只有一台伺服器，所以主持者＝伺服器上替發起人開的「房間」；
> Markdown 仍是唯一來源，**不存第二份文件**；結果當成普通的內文修改經 `applyBodyChange` 寫入；離線很久才回來的人退回現有的合併規則；合併引擎要可以換（引擎 B＝Eg-walker 原型之後另一個 PR 接）。
> 業主 2026-12-13：`@codemirror/collab` 是即時共編的**過渡**（這句沒有連到業主的原話；它和[共編第二期](../decisions/coediting-phase-2.md) §2「這個方向被取代」的關係，等業主在 PR 上確認，見那份 §2 的「現況」）；長期照 [內文歷史合併提案](proposals/body-history-merge-2026-11-14.md) 的路線丙換成 Eg-walker（§15 寫房間怎麼接到第 1 步「存修改」）。第一版只在伺服器提供的網頁上。
> 前提文件：[分散式同步](distributed-sync.md)（§1、§7：只為了知道分層，這個實驗不動它）、[Eg-walker 量測](../research/eg-walker-bench/report.md)。

## 1. 一句話與開關

兩個（或更多）人打開同一則筆記，各自打字，彼此看得到對方的字、游標與選取，像 Google 文件。
**預設關閉**：伺服器用 `ONDEN_REALTIME_COLLAB=1` 啟動才有（`config.is`，只認 `"1"`）。關著的時候：

| 面向 | 關著時 |
| --- | --- |
| 後端路由 | `/api/collab/*` 不註冊（模組的 `registerRoutes` 直接 return）；`modules/collab/module.test.ts` 守這件事 |
| 內文寫入通知 | 沒有監聽者，`announceBodyCommitted` 立刻 return，`applyBodyChange` 的行為與以前完全一樣 |
| bootstrap | `features` 沒有 `realtime_collab`；前端 `appStore` 的 `liveEditingOffered` 維持 false |
| 前端程式 | 編輯器旁的「伴隨元件」（`modules/collab/CollabBridge`）從不渲染，所以**從不下載**；開機 JS 不變（`npm run build` 的開機預算檢查） |
| 瀏覽器版（沒有伺服器的試用版） | 這個功能就是沒有：`browser/unavailable.ts` 登記 `/api/collab`，守門 `browserUnavailable.test.ts`；[browser-app.md §7](browser-app.md) 有一列 |
| 不是伺服器網頁的頁面 | 開著也不提供：`lib/hostCapabilities.ts` 的 `liveEditing` 只有 `server` 頁為真，`localTrial`（試用版）與 `localNode`（瀏覽器裡的節點，跟這台裝置自己的後端說話）為假；`syncEngine` 收 bootstrap 時先問它再設 `appStore` 的 `liveEditingOffered`，bootstrap 說有也不載入（`hostCapabilities.test.tsx`） |

它**不是**工作區的功能模組（沒有模組庫卡片、沒有 `library`、沒有標籤、沒有資料表、沒有 migration）：一台伺服器要嘛提供，要嘛不提供。

## 2. 分層：即時在一個節點，結果走一般寫入

```
 瀏覽器 A ──┐                                         ┌── 事件、歷史、段落錨點、同步、備份、AI 的待審…（照舊）
            │  POST /api/collab/notes/:id/updates      │
 瀏覽器 B ──┼─────────────► 房間（記憶體，一則筆記一間）──► updateNode → applyBodyChange ──► 資料庫
            │◄───────────── SSE /api/collab/…/stream    │          （按作者分段、每段一個一般儲存）
 另一條寫入路徑 ─────────────────────────────────────────┘◄── announceBodyCommitted（AI、勾任務、沒開共編的裝置…）
```

- **房間只在記憶體，沒有 migration。** 房間持有的字，筆記過一會兒也有（§5）；房間掉了（重啟、當機）只是大家回到一般儲存與合併，沒有東西只存在房間裡超過幾秒。
- **同步、歷史、復原、備份都不知道有房間**：它們只看到一般的 `NODE_UPDATED`。分散式同步（[distributed-sync.md](distributed-sync.md)）也只看到這些事件；兩者互不依賴。
- **為什麼不沿用 `/api/events/stream`**：那條 SSE 的契約是「盲 tick」（`routes/events.ts` 的 PINNED CONTRACT：不帶 id、標題、內容，客戶端收到後去打有讀取政策的端點）。
  共編的下行必須帶修改本身，所以另開一條專用串流（沿用同一個 `holdOpenStream` 與 SSE 技術），不擴充那條盲通道。

## 3. 訊息格式

型別在 `packages/contract/src/collab.ts`（純型別）。`changes` 是 CodeMirror `ChangeSet.toJSON()`。

| 方向 | 端點 | 內容 |
| --- | --- | --- |
| 上 | `POST /api/collab/notes/:id/join` | → `{ client_id, version, doc, can_edit, participants[] }`；`client_id` 由伺服器發，對應到登入的人 |
| 下 | `GET /api/collab/notes/:id/stream?client_id=&since=` | SSE。`Last-Event-ID`（瀏覽器重連自動帶）優先於 `since`；`updates` 的 SSE `id` ＝套用後的房間版本 |
| 上 | `POST /api/collab/notes/:id/updates` | `{ client_id, version, updates:[{changes}] }`，帶 `Idempotency-Key`（一批一個鑰）→ `{ version }` |
| 上 | `POST /api/collab/notes/:id/cursor` | `{ client_id, version, anchor, head }`，位置是 `version` 那一版的字；超出範圍 → `{ placed:false }` |
| 上 | `POST /api/collab/notes/:id/leave` | `{ client_id }`，冪等；頁面關閉時也用 keepalive 送 |
| 上 | `POST /api/collab/notes/:id/handback` | `{ client_id, version, updates:[{changes}] }`：離開房間的頁面交回房間沒確認過的修改（§9.1）→ `{ stored }`；`false` ＝這裡沒有房間知道。冪等：房間丟掉已收過的 |

串流的訊框（`CollabFrame`）：`updates`（`from` 版本＋一串 `{client_id, changes}`，**客戶端一個一個套**）、`cursors`、`participants`、`saved`（版本 N 以前已存進筆記）、`closed`（原因碼，客戶端用白話講）、`heartbeat`（每 25 秒）。

路徑參數叫 `:nodeId`（和其他筆記路由同名，權限矩陣與掃描才填得到）。

錯誤：`409 room_closed`／`room_full`（一間房最多 20 個編輯器、同一個人在一間房最多 5 個、全伺服器最多 30 個；一台伺服器最多 200 間）／`collab_behind`（房間沒了、沒有這個 client_id、版本太舊或在房間之後：客戶端退回一般儲存）、`403`（不能編輯）、`422 collab_bad_changes`／`collab_too_large`、`404`（讀不到這則筆記）。
介面不顯示這些碼：前端用自己的白話句子（`modules/collab/i18n.zh-TW.ts`）。

**重送去重**：同一批用同一個 `Idempotency-Key`，房間記住最近 200 批的答案，重送得到同一個答案、不加第二次；再退一步，引擎的 rebase 也會濾掉房間已經有的修改（第二道）。

## 4. 房間的一生

1. 第一個打開筆記的人（且伺服器有開）`join` → 房間讀這個人看得到的筆記內文（`services/nodeReads.ts` 的 `getLiveNodeRow`：只讀 live、照讀取權限，內文是筆記顯示的那一份）與「已包含的最新事件 id」（`services/sync` 的 `workspaceHead`，**先讀事件頭、再讀列**，列至少包含到那一筆為止的寫入）建立。
2. 之後的人 `join` 同一間。一間空房（沒人、沒有待存的字）會先和資料庫核對，不一樣就換新房，避免用到過期的字。
3. 加入後 20 秒內沒有開串流的人（分頁關了、斷網）也會被移除。串流各有自己的識別：重連後舊連線晚到的關閉**只能卸掉它自己**，不會把新串流靜音。
   **一個編輯器同時只有一條串流**：同一個 client_id 再開一條，前一條立刻結束（`Room.attach`），開著不關的連線不會在同一個 client_id 後面越堆越多。每人每秒最多 40 個修改請求、15 個游標請求（超過的修改回 `collab_behind`，游標直接忽略）。
3. 最後一個人離開（或串流斷了超過 20 秒）→ 房間先把還沒存的字存完，再等 15 秒（讓重新整理接得上）才關。
4. 房間因存檔被拒、被取代而結束時，通知所有人 `closed`，各編輯器退回一般儲存。
   **筆記被丟進垃圾桶**（這台的刪除、白板或標籤合併、或收到別台的修改包）：模組的 `lifecycleCommitted` 節點 hook 在交易提交後關房間，`closed(gone)`，提示「這則筆記被移到垃圾桶，一起編輯結束了」；
   還沒存的字**不寫進**垃圾桶裡的筆記，留在各編輯器（之後的一般儲存會被拒，走既有的拒絕輸入保留）。永久刪除只收已在垃圾桶的筆記，所以碰不到開著的房間；房間也不會在垃圾桶裡的筆記上開（`loadSource` 只讀 live 列）。
5. 計時：`modules/collab/rooms.ts` 的 `collabTiming`（`closeGraceMs 15 s`、`reconnectGraceMs 20 s`、`recheckMs 2 s`），存檔計時 `ROOM_TIMING`（沒有新修改 **1.5 秒**存一次，持續打字最久 **5 秒**）。
6. 身分：串流不用通用的身分守望（`holdOpenStream` 的 `ownsIdentity`），成員身分由房間每 5 秒自己複查，被移除的人收到 `closed`（`removed`）訊框。

## 5. 存進筆記：按作者分段，走 `updateNode`

房間把確認過的修改依序記成「段」：同一個人連續的修改合成一段，換人換段。存的時候一段一個 `updateNode(… { markdown, baseMarkdown, bodyChange })`：

- **作者歸屬正確**：每一段用**那個人現在的身分**（`resolveCurrentActor`）存，事件的 `actor` 是他；兩個人的字不會全記在一個人身上。
  代價：兩人交錯打字時，一次存檔會寫出多個事件（每次換人一個），歷史裡看到的是「甲、乙、甲」的交替。
- `bodyChange` 帶那一段的 ChangeSet，段落錨點（`blockAnchors`）照現有路徑跟著移動。
- 存檔前作者可能已經被移出筆記：這一段**不會**用別人的名義存（那等於提權），房間以 `save_refused` 結束；所有編輯器都還有自己的字，退回一般儲存（它們用自己的身分存）。
- 存檔**不持有房間的鎖**：寫的時候別人還能繼續打；寫的那一段先「封」起來，之後的字開新的一段。
- **版本歷史**：每一段都是一次一般的 `updateNode`，所以剛好鑄一個 `note_versions`（`updated`），沒打新字的存檔不寫也不鑄；`sync_clock.version_misses` 不增（`collabRooms.integration.test.ts`）。
- **這是誰的寫入**（[distributed-ready](proposals/distributed-ready-2026-11-12.md) 之下）：房間的存檔是**主持房間的這台伺服器節點**自己的根寫入（來源標記＝這台節點、序號照它自己的），
  事件的作者＝那一段的人（他現在的身分），`bodyChange.device` 記 `collab-room`（不是任何一台使用者的裝置：那台裝置沒有寫）。別台節點透過一般的修改包收到它，和收到其他寫入一樣。
- 任務行同步（雙胞胎任務、`syncBlockNodes`）可能在同一次存檔裡再改一次內文：房間收到的通知用**最後存下的內文**，這時不附編輯器的 ChangeSet（它對不上），房間自己比對。

## 6. 別的路徑改了同一則筆記

**這台伺服器自己的寫入**（AI、勾任務、另一個沒開共編的分頁）都經 `applyBodyChange`。它在交易提交**之後**呼叫 `services/bodyCommitted.ts` 的 `announceBodyCommitted`（沒有監聽者就不做事），房間的監聽者收到：

1. 用事件 id 排序（領域事件 id 依提交順序遞增）：id 不大於房間已經讀過的就忽略（自己存的、或已經在一次存檔的合併結果裡）。
2. 算出「已存的字 → 新的字」的 ChangeSet（優先用寫入者附的 ChangeSet，驗證過才信；否則 `deriveChangeSet`：行差異再字差異），
   一段一段地和房間裡還沒存的修改互相 rebase（`seg.map(外部,false)`、`外部.map(seg,true)`），最後的外部修改變成房間的一筆 `external` 更新推給所有人。
3. 還沒存的修改被 rebase 到新的基底上，所以**房間下一次存檔從這次外部寫入的結果出發，不會蓋掉它**。
4. 存檔時才發現資料庫有房間不知道的改動（通知還沒到）：`updateNode` 的三方合併處理；同一行兩邊都改＝衝突，內文留寫入者的版本、另一邊進收件匣問擁有者（現有規則，不默默混合）；合併後的結果再當成一筆外部更新進房間。

`external` 等待進行中的存檔結束（迴圈直到沒有存檔在跑）才處理，否則存檔結果會把剛 rebase 的基底蓋回去（隨機測試抓到過）。

**從別台節點收到的內文**（修改包，`services/receivedDerivation.ts`）不經 `applyBodyChange`，上面的通知不會發。它走另一條：共編模組的 `contentCommitted` hook
（模組登記了 `nodeHooksOnReceive`）在收包的交易提交後叫房間**重讀這則筆記**（`rereadRoomOfNote` → `Room.reread`：先讀事件頭、再讀筆記顯示的內文），
讀到的字當成一筆外部修改進房間，和上面第 2、3 點一樣。只有收包的變更會帶 `received`，本機寫入已經通知過、hook 略過。
重讀用的是房間裡現在讀得到這則筆記的人的身分（收包的身分是工作區擁有者，他不一定在筆記的空間裡）；房間裡沒有人讀得到時不讀，改成重驗成員。
測試只模擬了「改列＋跑 hook」那一段（`collabRooms.integration.test.ts`），沒有用真的收包流程跑。

## 7. 合併引擎的介面

兩邊各一個小介面，**只實作引擎 A**（`@codemirror/collab`）。引擎 B（Eg-walker 原型）之後另一個 PR 接，只要回答同樣的問題。

伺服器（`modules/collab/engine.ts`，`RoomEngine`）：

```ts
interface RoomEngine {
  readonly version: number;                    // 已接受的修改數（0 ＝ 房間開時的字）
  readonly doc: Text;
  receive(baseVersion, clientID, changes: ChangeSet[]): ReceiveResult;  // 收一批本機修改 → 已 rebase、已接受的修改與新版本
  external(changes: ChangeSet): RoomUpdate;    // 沒有人在房間裡打的修改（另一條寫入路徑）
  since(version): RoomUpdate[] | null;         // 給落後的客戶端；太舊回 null（要重新 join）
}
```

瀏覽器（`modules/collab/engine.ts`，`CollabClientEngine`）：

```ts
interface CollabClientEngine {
  extension({ version, clientID }): Extension;        // 編輯器狀態要追蹤什麼
  confirmedVersion(state): number;                    // 已確認的版本
  unconfirmed(state): ChangeSet[] | null;             // 本機修改：房間還沒有的
  receive(state, update: RoomUpdate<ChangeSet>): Transaction;  // 收一筆遠端修改 → 要 dispatch 的交易（已搬過本機修改）
}
```

**協定的一條規則**：房間的修改**一個一個**套（`receive` 的參數是單筆），伺服器的 rebase（`rebase()`）也是一個一個。
`@codemirror/collab` 自帶的 `rebaseUpdates` 是把「房間已接受的修改」先合成一個再 rebase，客戶端若分批收，遇到「同一點兩邊都插入、其中一邊有刪除」時字的順序會不同
（隨機測試抓到：3 人同時在 v0 打字、依序收框時最後一人的畫面和房間差一個字）。所以伺服器不用 `rebaseUpdates`，改成逐筆（`engine.ts` 的 `rebase`），
並規定客戶端逐筆 `receive`。引擎 B 若要換，介面不變；它只需保證「房間給客戶端的順序＝客戶端套用的順序」。

## 8. 權限

- **加入**：要讀得到這則筆記（`canReadNode`，不行 → 404，不洩漏存在）。
- **能不能改**：`assertAuthority({ kind: "node", op: "write_node" })`，**每一個請求都重新算**（`accessTo`，內部先 `resolveCurrentActor`：撤權、被移出工作區當下就 401／拒絕）：
  只能檢視的人可以加入看但送出就 403（不被移出房間）；原本能編輯、後來被降成檢視或移出的人，下一筆被拒並被移出房間。
  「建議」層級的成員（`space_members.permission = 'suggest'`）的寫入權限本來就是否，所以這次**當成只能看**（測試涵蓋）；代理人 token 進不了 `/api/collab`（token 只能走 `/api/mcp`），房間裡就算有也只是檢視。
- **client_id 屬於發給的那個人**：別人拿它送修改 → 403。交回（`/handback`）同樣先算當下的寫入權限。
- **串流推送前的重驗**：每次要把字推給房間裡的人之前（三條路：有人打字、別條路徑存了這則筆記 `external`、收到別的節點的字後重讀 `reread`），房間先讀工作區的 `membership_epoch`（一句查詢）；和上次重驗時不同就**先重算每個成員的存取再推**，
  所以改權限的寫入一提交，緊接著的下一批字就不會推給被它移出的人（任何改「誰讀得到、誰能改」的寫入都在同一筆交易推進 `membership_epoch`）。
  epoch 沒變時每個人最多每 2 秒重算一次，另外每 5 秒一次；被移出的人收到 `closed(removed)` 並斷線。
  提交後的 `membership_changed`（`services/realtime.ts`）仍讓所有房間重驗一次，為的是沒有人在打字的房間。
  重算同一時間只跑一輪，重算中進來的請求都等它跑完才推（兩個人同時打字時，第二個人不會趁第一個人的重算還沒結束就推出去）。
  **剩下的窗口**：讀 epoch 與推送之間沒有共用交易，改權限的寫入剛好在這幾行之間提交時，那一批仍會推出去（毫秒級）。
  重算時讀資料庫失敗（斷線之類）不算「這個人失去權限」：沒有人被移出，那一輪不算驗過，下一次推送再驗；打字的那個請求回錯誤，別條路徑的字進不了房間時房間關閉、大家重新加入（重新加入會再驗一次）。
  只有「查無此人／沒有權限」才移出。
- **開串流（含斷線重連）先重算權限**（`admitStreamOrRefuse`）：重連會補送斷線期間的修改，所以先問「現在還讀得到嗎」；讀不到 → 移出房間、404，什麼都不補送；原本能改、現在只能看 → 移出、403（重新加入當檢視者）。
- 不接受客戶端指定權限、作者或身分：作者永遠是登入者。
- **先答權限，再看房間**：讀不到筆記的人在每一條路由（加入、串流、打字、游標、離開）都先得到 404，不會因為「沒有房間」「client_id 不是你的」而知道房間存在或誰在裡面（`memberRoomOrRefuse`；打字是每批都先算權限）。
  成員自己的游標請求不另查權限（每秒最多 15 個），靠每幾秒一次的重驗；只有被拒的路徑才多問一次。
- **頁面版本**：上行的 POST 走 `api()`，帶裝置 id 與協定版本；協定不同回 426（`clientGate.ts`），沒帶協定標頭的頁面寫入也回 426（`/api/collab` 在筆記寫入前綴裡），頁面上的協定閘門關著時根本不送。串流是讀，只帶修改。
- **守門**：寫入權限矩陣（`writePermissionMatrix`：檢視者可以加入看與離開、其他一律 403／404）、跨工作區讀寫掃描（`crossWorkspaceReadSweep`、`crossWorkspaceWriteSweep`：自己的筆記能加入、打字、游標、離開，別人工作區的一律被拒且不洩漏）、`peerPairing`（裝置憑證打共編路由一律 401）都在開關打開時掃到共編路由。

## 9. 退回規則與斷線（瀏覽器端 `session.ts`）

| 情況 | 行為 |
| --- | --- |
| 加入時人還在打字（房間的字不是他手上的字的延續） | `raced`：先把草稿存好再重來（最多 3 次），之後維持一般編輯。同一則筆記上一次的離開還在交回時，先等它交完，再回 `raced` |
| 串流斷了 ≤ 8 秒 | 瀏覽器自動重連，帶 `Last-Event-ID`，房間補送漏掉的修改；沒有提示 |
| 斷線／送不出去超過 8 秒 | 結束共編；手上有房間沒確認存好的字就走 §9.1（連上前不寫進筆記），沒有就回到一般儲存；白話提示一次：「和共同編輯的連線中斷了；你打的字留在這台裝置，連上後會存進筆記。」 |
| 房間回 409／版本差太多／房間關了／存檔被拒 | 同上，用各自的白話句；字留在編輯器，走 §9.1 |
| 被移出或降成檢視 | 結束，提示「你已經不能編輯這則筆記」；一般儲存會被伺服器拒絕，走既有的拒絕輸入保留流程 |
| 離開（換筆記、切預覽、關編輯器） | 把最後的字送給房間，等房間把**畫面上所有人的字**都存好（最久 8 秒）再離開，**不重複存**；等不到走 §9.1 |
| 登出、重新整理 | `prepareEditorForExit`／`prepareEditorForReload` 會等房間存完**自己打的字**（`RoomHold.onSettle`），不存完就擋，等待期間自己又打字也擋；別人還在打的字不用等 |
| 頁面進背景 | 立刻送出手上的字（keepalive），**不離開房間** |

重連時，房間補完文字後也補送最新的非零 `saved` 版本，即使沒有漏接文字。編輯器保留「第一筆房間還沒存的修改」（不分是誰打的）之前的文字與之後的修改，依保存進度往前移。
別條路徑的修改讓房間沒有待存的字時，房間也送一次 `saved`。

### 9.1 離開房間後能寫什麼（`lib/data/roomLeave.ts`，只在這裡決定）

頁面把自己的字用一般儲存寫回去並不安全：房間可能已經收下、甚至存過其中一部分，三方合併會把同一段字放兩次（改過的字尤其明顯：`oen` 與 `one` 都在）。

**一條規則**（寫在 `roomLeave.ts` 的檔頭）：房間給每個加入的頁面一個 `clientId`，那頁的修改是它名下的一串清單。

- **只有拿到這個 `clientId` 的頁面會往那串清單加東西。**
- **任何頁面都可以把一串清單原樣交給房間**，什麼時候、幾次都行：房間照位置認每一筆，而且要是**同一筆修改**才算收過（`collab/engine.ts`）；
  同一位置是別的修改就整批不收（交回回 `stored: false`，打字回 `collab_behind`）。
- 不在清單裡的字（在別頁的紀錄上接著打的）只由打它的那頁寫；別的頁面撿到時放進復原面板。沒有任何頁面用一般儲存寫別頁的字。

所以不必判斷「原本那頁還在不在」：原頁被背景凍結、醒來、同時兩頁接手，都是同一串清單送幾次而已。

房間沒了之後，原頁（`giveBack`）：

1. 把打的字收進清單，**整串交回房間**（`/handback`）。房間丟掉收過的、放入缺的、存檔。房間閒置關閉後仍保留最近 20 間供交回（`rooms.ts` 的 `retired`）；
   這樣的房間存檔失敗就算房間出錯（回 `stored: false`），不再重試同一筆。房間回「存好了」而這段時間又打了字：同樣收進清單再交一次，不走一般儲存。
   清單超過伺服器讀的上限（`sharedContract` 的 `HANDBACK_MAX_UPDATES`）就不問房間，直接讀筆記。
2. 房間不知道（伺服器重啟、房間因錯誤結束、超過保留數、落後太多），或伺服器明確拒絕（400 等；500、429 再問幾次）就**讀筆記**：
   - 筆記正是清單的結尾，或清單裡沒有自己的字 → 結束。
   - 筆記是這個頁面經過的某個版本，而且那之後**只有自己的修改** → 一般儲存，以它為基準。
   - 其他情況 → **不寫**。自己的版本進復原面板（和被拒的儲存同一處，可複製），筆記維持伺服器的字，白話告知一次。
3. 問不到伺服器就等。這段時間筆記仍由本機握持（狀態「未儲存」、不送一般儲存），打的字照收。

編輯器離開後、房間還在收尾的那幾秒打的字不進清單，房間存好後由這頁照一般儲存寫（以房間存的字為基準）。

### 9.2 別頁接手紀錄

紀錄寫在這個帳號的本機儲存（`roomLeft`，**一份紀錄一格**，寫一份不會重寫另一份），重新整理、關分頁後下次開機或開筆記接著做
（`writeQueue.takeInLeftWrites`／`resumeLeftRooms`，不靠共編元件有沒有掛載）。一次把同一則筆記的**所有**紀錄都交完。

接手的頁（`handOver`）把清單原樣交給房間。房間收了、或筆記正是清單結尾、或裡面沒有那頁自己的字 → 刪掉紀錄；否則那頁的版本進復原面板。
紀錄上清單以外的字，也進復原面板。紀錄只在交完、而且內容沒再變時才刪（原頁可能又寫了更長的一份）。

交完以前，畫面顯示最後寫的那份紀錄的字，可以接著打；那些是這頁自己的字，交完後照一般儲存寫「和顯示時的差別」，不會帶上紀錄裡的字。
打了字才另存一份這頁自己的紀錄。接手前，這則筆記在編輯器裡已經打、還沒送的一般修改先以它自己的基準送出，**等它有回應**才讀筆記：
讀早了，畫面會比基準舊，下一次儲存會把剛送的字刪掉。等待期間登出會被擋；重新整理不擋。

即時共編中也持續寫自己的紀錄（最多每 300 毫秒一次，離開頁面時補寫），每次把字送進房間之前一定先寫（`RoomHold.keepNow`），這台的副本不會落後於只在伺服器記憶體裡的房間。
紀錄裡是整則筆記的字，所以**准許登出後**（伺服器已結束工作階段，`draftRoomHold.ts` 的 `signedOut`），裡面沒有自己沒存好的字的紀錄一律刪掉（讀過之後又被改寫的不刪），之後也不再寫。
同一瀏覽器裡正在看登入狀態的其他分頁收到登出通知（`lib/sessionStore.ts` 的 `onSignOutElsewhere`）也照做，直到它重新登入、再進房間。
收不到通知的分頁（被系統凍結、瀏覽器沒有 `BroadcastChannel`、登出的回應遺失）照舊寫。登出被取消、重新整理、關分頁照舊。
寫不進儲存時舊紀錄留著（它的清單是新清單的前段，無害），多的字只在這一頁。分頁被系統殺掉（沒有 pagehide）或凍結後被丟掉時，最後不到 300 毫秒打的字可能不在紀錄裡。

還沒收進清單的字累積成**一個** ChangeSet（`typedSince`），不是「前後兩份字的單一差異段」：後者在兩處打字時會把中間沒動的行刪掉再插入，別人插的字夾進來就變兩份。

比較過的兩個做法：

| | A：頁面只比文字自己決定 | B：交回房間，問不到才比文字（採用） |
| --- | --- | --- |
| 對方同時在打字時 | 筆記裡有沒看過的字，只能另存版本 | 房間排得進去，正常合併 |
| 要加的東西 | 沒有新端點 | 一個端點、房間記得發過的 id、保留關閉的房間 |
| 伺服器重啟 | 一樣 | 退回 A |

守門：`room.test.ts`（存過／沒存過／房間已關）、`src/test/collabLeave.test.ts`（固定案例；兩人隨機打字、斷線、重新整理、重啟：`COLLAB_SEEDS`、`COLLAB_RUNS`）、
`src/test/collabTabs.test.ts`（同一人兩三個分頁加上凍結、接手、關閉、殺掉，每次跑取本輪新種子：`COLLAB_TAB_SEED`、`COLLAB_TAB_RUNS`）、
`e2e/fullstack/realtimeCollab.spec.ts`（真瀏覽器，用測試自己的代理把整條網路切掉；`setOffline` 不會切掉已開的串流）。

「已存」只有房間的 `saved` 訊框能說（`RoomHold.status`）：本機有未送出的字＝「未儲存」；房間有、筆記沒有＝「儲存中」；筆記有＝「已儲存」。

**一頁能把什麼當成已保存**（規則與原因寫在 `session.ts` 的 `noteHolds`）：只有房間說筆記已經有的字。編輯器顯示的是房間的字，裡面有還沒寫進筆記的字（自己的和別人的），
加入時拿到的全文也沒有說哪些已經存了。把它當成已保存，下一次一般儲存就拿它當基準；和還沒有那些字的筆記合併時，它們被當成這個人寫的，房間之後再存一次，於是出現兩次。
所以加入不代表任何版本已存，`saved` 要講到手上這一版才算「已儲存」、離開才交出文字。房間這一邊（`Room.tellStored`）在筆記拿到全部的字時一定講一次，包括別處的儲存併進來之後。

## 10. 前端怎麼接進去（只動了這些接縫）

- **草稿握持**（`lib/data/draftRoomHold.ts` 的 `holdNoteForRoom`，跟著共編才載入、不進開機 JS；草稿這一邊——不自動存、略過同步的列、登出與重新載入時等房間——留在 `draftActions.ts`，經 `roomSeam`）：房間握持筆記期間，草稿只「顯示」房間的字——不自動儲存內文、不採用同步帶來的舊列（`applyRemoteNode` 略過）、標題單獨儲存，不送正文，回覆也不確認正文。
  歷史還原與整篇改寫須等目標筆記的房間確認儲存。改寫結果由房間依序送達，避免舊回覆蓋掉後續輸入。從其他功能插入文字也經過同一個編輯器送到房間。
  離開時固定當時的正文。等待期間重開同篇會接回草稿，後續輸入在房間確認後從離開時的正文做一般儲存，逾時則從第一筆尚未存入的本機修改之前做三方合併；編輯器已經換筆記就用 `saveNoteBody` 存那則筆記，不會寫到別則。
- **編輯器**（`MarkdownEditor` 的 `roomView`）：編輯器只知道「現在有沒有房間握著文字」；房間的擴充裝在 `CollabBridge` 自己的 `Compartment`（第一次用 `StateEffect.appendConfig` 加進編輯器，開機 JS 不帶它）；有房間的時候不把 `value` 推回編輯器（會夾在兩筆遠端修改之間而蓋掉其中一筆）；遠端交易（`Transaction.remote`）不開補全選單、不關浮動工具列。
- **伴隨元件**（`packages/frontend/src/modules/types.ts` 的 `noteEditorCompanion`；`components/OverviewEditor.tsx` 走過 `BUILT_IN_MODULES`，用檔內的 `EditorCompanion` 畫）：殼層不指名模組；`useActive` 為真才渲染，所以關著時不下載。
- **游標**（`modules/collab/cursors.ts`）：顏色用 `--ac-accent`、`--ac-info`、`--ac-success`、`--ac-warning`、`--ac-danger`、`--ac-link` 六格（同一個人的第二個分頁同色）；名字畫在游標上方（用 CSS `content: attr(data-name)`，**不是編輯器裡的文字**：選取、複製、頁內搜尋、讀出都碰不到），3 秒後淡出；
  **名字不蓋住正在打的字**：每次更新後用實際版面量（`requestMeasure`）：名字的方框若和「我自己游標所在那一行、游標左邊 240px 到右邊 40px」重疊就隱藏（`labelCovers`）。
  先前只比邏輯行號，段落折行時（手機窄欄常見）會誤判，所以改成量實際位置。手機同一套，沒有新版面。
- **對方的修改不移動我的游標、不打斷我選的字**：引擎把遠端修改搬過我的未確認修改，游標與選取照字走；遠端交易不捲動畫面。
  接回網路時的成員資格檢查會暫時拿走焦點；還回來一律走 `lib/documentAccess` 的 `focusKeepingCaret`，由編輯器照自己記得的游標（期間的遠端修改都已算進去）拿回焦點。
  直接 `focus()` 會讓瀏覽器把游標放到筆記開頭，打到一半的句子就落在那裡（開不開共編都一樣）。
- **「正在一起編輯：某某」**：編輯器上方一條細列（最多 3 個名字，其餘「還有 N 人」）。
- 字串在 `modules/collab/i18n.zh-TW.ts`（模組自己的字典，`registerDictionary`，不進開機字典）。

## 11. 輸入法（IME）

組字中（`view.composing` 或 `composingField`）：房間的所有訊框（修改、游標、參與者）排隊，不套進編輯器；組字結束的下一個 microtask 依序套用。
也不送游標，**也不送自己的修改**：組到一半的注音不會出現在對方畫面再被換掉、也不會被 5 秒寫入存進歷史；組字結束才送（離開時例外，照現狀送出）。
這是保守作法：別人的字最多慢到組字結束（通常幾秒），換來「絕不打斷組字」；沒有試圖只擋「同一段」。
離開房間後也一樣：交還筆記（`draftRoomHold.ts` 的交回、接手紀錄、顯示紀錄的字）等組字結束才把外面的字放進草稿（`roomSeam.composing`），組字期間也不送交回。否則編輯器還留著舊字，下一個按鍵會把剛進來的字當成被刪掉。
測試：單元（`modules/collab/session.test.ts` 的 IME 組，拿掉保留邏輯會失敗，已驗證）、真瀏覽器（`e2e/fullstack/imeEditor.spec.ts` 的共編案例、`realtimeCollab.spec.ts` 的注音案例；既有的「另一個分頁來的修改不打斷組字」案例在開著共編的伺服器上也走房間）。

## 12. 依賴

新增 `@codemirror/collab` 6.1.1：**MIT**，解壓縮 24 KB（單一 `dist/index.js`，只依賴 `@codemirror/state`）。前端是一般依賴、後端只在測試用到（devDependency，伺服器不 import 它：rebase 自己寫，見 §7）。
前後端的 `@codemirror/state` 現在都是 6.7.6（同一份實例，`instanceof` 與 `StateField` 才對得上），不需要根 `package.json` 的 overrides。

## 13. 已知限制（誠實清單）

1. **只有一台伺服器、一個行程**：房間在行程記憶體裡，不支援多行程（要有的話得把同一則筆記的請求黏在同一個行程）。沒有「沒有伺服器的主持者交接」。
2. **存檔前失去權限的人的字**：存不進（不能用別人名義），房間結束，各頁面走 §9.1：別人頁面上那段沒存到的字不由他們寫，只在他們也打過字時跟著他們的版本留在復原面板。
   「另存版本」在伺服器重啟或當掉時、兩人都在打字時會發生（筆記是對的，但被斷線那一方的字要自己複製回去）。
   同一台的另一個分頁會把留下的紀錄交給房間，不管寫它的分頁是否還活著（§9.2）。兩件事因此會發生：伺服器重啟過時，別頁交不出去、
   放進復原面板的版本，原頁可能稍後自己存進筆記（多一張不需要的卡）；重新整理兩次以上、第二次之後接著打的字不在任何清單裡，也只進復原面板。
   離線很久、清單超過 `HANDBACK_MAX_UPDATES`（離開房間後大約每 300 毫秒打字加一筆）時不問房間，有別人同時改過就只能進復原面板。
   伺服器關掉共編或那則紀錄所屬帳號沒再開過時，紀錄留在本機儲存。
3. **組字時別人的字會等**：最多等到組字結束。
4. **斷線超過 8 秒就整個退回**，不會自動重新加入（要重新打開那則筆記）。
5. **名字只用顯示名**；兩個同名的人無法區分。
6. **離線很久才回來的人**：走現有的 diff3 合併（同一行兩邊都改＝衝突、問擁有者），不是 CRDT 的自動混合；這是業主決定。
7. 房間記住最近 2000 個修改給落後的客戶端，而且這些修改合計最多 200 萬「字」的份量（`ROOM_LIMITS.keptChars`）：插入的字照算，每個修改的每一段另算 8 字
   （修改是照段數存的，不插入任何字的修改也佔記憶體）；更舊的要重新加入（`collab_behind`）。
   **一個請求能叫伺服器做多少事**（單一執行緒，所以每一項都有上界；數字在 `modules/collab/limits.ts`）：
   - 上行請求最大 1.5 MB（超過約 140 萬個英文字或 50 萬個中文字的貼上會被拒，編輯器退回一般儲存）。
   - 一批修改合計最多 5,000 段，送來時算一次、搬到最新版本之後再算一次。套用的成本另外算：每個改動處所在的那幾行的長度＋插入的字數，
     一批合計不超過 2,000 萬字（改一行裡的字要重寫那一行，所以很長的一行一次只收少數幾個改動；貼上是一處）。超過回 `collab_too_large`。
     這個成本是照改動處去查那幾行，不讀全文：筆記有幾行都一樣（測試：190 萬行的筆記連續 50 個小改動不到 100 毫秒）。
   - 一批修改 × 它落後的版本數超過 2 萬就當成落後太多（`collab_behind`）；搬動的工作量另外照段數邊做邊算，超過 100 萬段就放棄那一批、一筆都不收。
   - 還沒存檔的字：同一個人連續打的一段超過 1 萬段就立刻存檔、下一批另起一段；全部還沒存的超過 10 萬段時，新的修改先不收（`collab_behind`），等存檔追上。
   - 同一個人在所有分頁、房間共用每秒 200 毫秒的同步運算預算。計入加入時取出全文、解析與放置修改、游標換算、補送、把通知編成 SSE 位元組，以及逐條串流排入寫入佇列的時間。
     修改在進門時、等完權限檢查後、實際放置前分別檢查。已開始的一批可以越過門檻，後續請求才會被擋。每個編輯器每秒另有 40 批修改的上限。
   - 同一個人每 10 秒最多加入 20 次、開啟串流 20 次，分開計數。開串流仍要重查權限。等完查詢到補送前再檢查預算與成員資格，補送失敗不移除原本的連線，也不取消離線倒數。
   - 每次廣播只把內容與事件編號編成一份 UTF-8 封包，各條連線依序寫入同一份位元組。單條連線尚未寫完的封包超過 256 份或 16 MiB 即中止該連線，交給瀏覽器重新連線。補送從最後收到的事件編號之後開始。
   - 權限與保存分開處理。保存結果若帶入房間沒看過的文字，先重驗成員再推送。查詢失敗就關房，已提交的版本仍然有效。
   - 預算不含框架解析請求本體（上限 1.5 MB）、加入回應的 JSON 編碼、非同步網路傳輸與等候時間。舊量測的 0.6 毫秒只涵蓋字串化，無法代表 19 條連線的寫入成本。
   20 個有編輯權的人同時各用滿自己的份，仍可以把一台伺服器佔滿，這一點沒有擋。
   **沒有上界的**：別條路徑存了一則很大的筆記、又沒有附可信的 ChangeSet 時，房間要自己算差異（`deriveChangeSet`，共編之前就有的程式，一般存檔也走它）；
   複審量到最壞形狀要 85–163 秒。這條路要有那則筆記的寫入權才走得到，這次沒有改。
   **其他已知的窗口**：別條路徑的字進房間前先重驗成員，但重驗之後到推送之間還要算差異（有等待），不只是毫秒；重驗時讀資料庫失敗，房間直接關閉、
   不先存檔（還沒存的字留在各人的編輯器，退回一般存檔）。
8. **標題、屬性、標籤不在房間裡**：只有內文。標題照一般儲存，兩個人同時改標題是後寫贏（現有規則）。
9. 沒有做：引擎 B、分散式、P2P、白板／表格／手寫的共編、評論、訪客連結、瀏覽器版、瀏覽器裡的節點頁（`localNode`）、Android／桌面 app 以外的殼另外驗證。
10. 存檔錯誤（資料庫暫時失敗）也會結束房間，不重試——實驗取簡單。原因會寫進伺服器紀錄：權限被拒是 warn，其他是 error。
11. 伺服器重啟或房間遺失時，最多 5 秒內還沒存的字只剩各編輯器手上那份：走 §9.1（筆記沒有別的改動就直接存，否則另存版本）。
12. 伺服器收到 SIGTERM 時先把各房間未存的字存完再結束，最多等 5 秒（只在開關開著時掛這個處理；這條路沒有測試）；其他關機方式（kill -9、當機）不會。
13. 部署：`docker/nginx/nginx.conf` 為串流加了一個精確位置（不緩衝、讀取逾時 1 小時，與盲 tick 串流同一套）；後端另外送 `X-Accel-Buffering: no`，沒有這個位置也能運作。

14. **筆記被丟進垃圾桶時還沒存的字**（最多 5 秒）不寫進筆記，只留在編輯器；從垃圾桶救回之後，要靠編輯器的一般儲存（被拒的輸入保留）再存一次。
15. **房間以外的儲存緊鄰著還沒存的打字**（沒看到那些字的另一頁、AI）：合併後，打字的人下一個字可能落在新內容的另一側，字沒有少但順序變了。

## 14. 驗證記錄

（見 PR 說明。）

## 15. 接到 Eg-walker 第 1 步「存修改」的介面

路線丙第 1 步（[提案 §6](proposals/body-history-merge-2026-11-14.md)）：編輯器送來的修改不再用完就丟，照定好的格式存下來；合併照舊。第 1 步的格式與存法在另一份第 1 步提案（2026-12-13，另一個工作階段在寫）；這裡只寫房間這一邊交出什麼。

**房間確認過的 ChangeSet 是什麼**：房間把每一筆被接受的修改排進一條線（版本 1、2、3…），每一筆都知道是誰打的、套在房間哪一版上。存檔時同一個人連續的幾筆合成一段，一段一次 `updateNode`。
所以房間手上的東西天生是「一條直線、沒有分岔」：第 k 筆的前一筆就是第 k−1 筆；分岔只發生在房間外（別的寫入路徑，§6），而那由 `updateNode` 的三方合併處理。

比較過兩種接法：

| | A：沿用 `bodyChange`（每次存檔一個合成的 ChangeSet） | B：每次存檔交出整串房間修改 |
| --- | --- | --- |
| 交出什麼 | `updateNode(…, { bodyChange: { changes, device: "collab-room" } })`，`changes` ＝這一段合成後的 ChangeSet（已存的字 → 這次存的字） | `bodyChanges: [{ roomVersion, changes }]`，一筆一個，順序＝房間順序 |
| 第 1 步要做的 | 什麼都不用另接：和編輯器一般儲存送來的 `bodyChange` 同一個入口；只在 `verifiedEditorChanges` 驗過（把舊內文剛好變成新內文）才存，對不上（三方合併過、任務行又改過）就「先比對再換算」 | `updateNode`／`applyBodyChange` 多一個參數；第 1 步要學會一次存很多筆、每筆的前一筆是誰 |
| 歷史的細度 | 一次存檔一筆（約 1.5–5 秒一筆） | 每個房間版本一筆（約 120 毫秒的合批一筆） |
| 風險 | 沒有新介面 | 每次存檔多寫很多列；格式在第 1 步定之前先長出一個呼叫者 |

**選 A**：第 1 步不需要知道房間存在，房間的存檔對它來說就是一個附了 ChangeSet 的一般儲存。契約只有兩條：

1. 房間每次存檔附的 `bodyChange.changes` 把 `baseMarkdown`（房間最後已存的字）**剛好**變成這次的 `markdown`；資料庫在這之間被別人改過時，`updateNode` 三方合併，這個 ChangeSet 就對不上存下的內文，第 1 步照「不是編輯器來的寫入」處理（先比對再換算）。
2. 作者是那一段的人；`device` 是 `collab-room`。第 1 步若要記「哪台裝置」，房間的修改記成伺服器節點的（見 §5「這是誰的寫入」）。
3. **根據的版本**（第 1 步提案 §2.10 第三點）：`baseMarkdown` 是房間上一次自己存下的字，房間也記得那次存檔的事件（`room.ts` 的 `savedEventId`）。今天只送 `baseMarkdown`，第 1 步用文字雜湊找根據的版本（`parent_by = 'hash'`）就對得上；
   第 1 步若要房間直接給版本（`parent_by = 'editor'`），由 `storeFor` 多帶 `savedEventId` 對應的版本，`RoomStore.write` 的參數加一欄，房間其他部分不動。

守門：`room.test.ts`「every store hands over the ChangeSet that takes its base exactly to its text」——每次存檔交出的 ChangeSet 都通過 `verifiedEditorChanges`（第 1 步記成 `typed` 的同一個檢查）。

```ts
// 房間（modules/collab/rooms.ts storeFor）：今天就是這樣呼叫，第 1 步不改它
await updateNode(workspaceId, noteId, { markdown: text }, {
  actor, baseMarkdown: base, bodyChange: { changes: changes.toJSON(), device: "collab-room" },
});
// 第 1 步（存修改）在 applyBodyChange 那一處讀 change.bodyChange：和編輯器的一般儲存同一個入口
```

**之後換成 Eg-walker（第 3 步）時**：那時房間本身改用 Eg-walker 當引擎 B（§7 的 `RoomEngine`／`CollabClientEngine` 介面不變），房間收到的每一筆就是一筆帶「接在哪幾筆之後」的事件，
這時才值得用 B 的細度，而且不需要「合成一段」這一步。A 不會擋住這條路：A 只用到已經存在的 `bodyChange`。
