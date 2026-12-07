# stampedMerge：帶標記的資料怎麼合成同一個結果

> 狀態：現行（最後確認 2026-12-04）。核心與證明。**純函式**：沒有資料庫、沒有通道、沒有畫面、不碰既有寫入路徑。
> 涵蓋：packages/backend/src/spine/stampedMerge/**
規則來源：[分散式準備 §4](../../../../../docs/architecture/proposals/distributed-ready-2026-11-12.md)、
[來源標記](../../../../../docs/architecture/proposals/causal-stamps-2026-11-12.md)、
[節點同步 §4–5](../../../../../docs/architecture/proposals/node-sync-channels-2026-11-14.md)、
[內文合併](../../../../../docs/architecture/proposals/body-history-merge-2026-11-14.md)。
`spine/` 不得 import `services/`：內文合併由呼叫者傳進來（`body.ts`）。

| 檔案 | 責任 |
| --- | --- |
| `index.ts` | 對外的入口：誰可以用什麼；哪些名稱目前沒有產品呼叫者也寫在檔頭 |
| `dbUnits.ts` | 資料庫那一端（只到單位層）：把資料庫裡某個單位讀成核心的輸入，把合併結果寫回 |
| `unit.ts` | 一個單位（欄位、JSON 鍵、整列、墓碑）兩邊怎麼合：`mergeUnit`、`writeUnit`、閘門 `rejectReason` |
| `store.ts` | 一組單位（`(表, 列, 欄位)`）的合併；整列 `*` 與欄位標記的關係；JSON 逐鍵；永久刪除的分代、救回清單（`rescue`、`dismiss`、`recover`）（下面「刪除之後再建立」） |
| `life.ts` | 一列的代數（`lifeOfRow`）與「這筆寫入被結束了嗎」（`isEnded`）：刪的人逐欄位握有什麼、人在救回清單按掉什麼 |
| `remadeOverDelete.ts` | **只給資料庫那一端**：同一個 id 再建立時帶著刪除的 `seen`、丟掉它涵蓋的欄位寫入（`seenByDelete`、`droppedBySeen`）；永久刪除重做第 3 批連同這個檔一起拿掉 |
| `body.ts` | 內文兩邊都改過：呼叫既有的 `mergeBody`（注入），找不到基底就兩份都留；`shownBodyOf` 是「這則筆記現在顯示什麼」的純函式（檢視，不寫回；下面「內文的頭合起來是檢視」） |
| `anchorMerge.ts` | 幾個頭合成的文字上的錨點：`mergeAnchors`（只由 `body.ts` `resolveBodyAnchors` 呼叫） |
| `anchorUnit.ts` | 一則筆記的錨點單位怎麼讀、怎麼檢查：`parseAnchorUnit`（存下來的文字）、`usableFact`（呼叫者給的值），外來的值只經過這一處 |
| `rules/names.ts` | 同層同名標籤（4.2）、同名檢視（4.8）、網址代稱（4.3） |
| `rules/focus.ts` | 兩個進行中的專注（4.4） |
| `rules/trash.ts` | 刪除對修改（4.9 前半）、在已刪除父層底下建立、永久刪除對晚到的修改 |
| `rules/moveCycle.ts` | 搬動造成迴圈（4.10） |
| `rules/permission.ts` | 撤權只對之後有效（4.1）、只能在主伺服器做（4.13）、離線太久（4.14） |
| `rules/functionRefs.ts` | 兩台各建同一個功能引用（以較早的那一列為準，另一列的 config 逐鍵併進視圖） |
| `rules/place.ts` | 筆記的位置＝（父層、排序鍵）一個寫入：顯示的排序鍵一定是設定父層那筆寫入的，或看過它的寫入的 |
| `rules/space.ts` | 筆記在哪個空間＝頂層祖先寫下的空間（套上 4.10 的切環之後）；不是單位，合併最後推導（下面「筆記的空間跟著它的樹」） |

## 一個單位怎麼合（`mergeUnit`）

單位的狀態是它的**頭**（heads）：沒有人在「看過它之後」寫新值的那些寫入。通常一個；兩台互不知情改同一處時兩個以上。
值＝標記最大的頭（`hlc.ts` `compareOps`），其餘內容不同的頭＝一筆衝突，留著（帶它的值）直到有人看過它們再寫。
這是多值暫存器（multi-value register）：狀態只取決於「寫入的集合」，所以交換、結合、冪等，衝突紀錄在每個節點也相同。

規則（逐條對應提案）：

- 較大的標記贏；創世（origin `genesis`、seq 0）輸給任何真實寫入，不算衝突；墓碑是一種值。
- **內容相同不算衝突也不算修改，不管標記是否相同**：兩個頭都留，值與顯示的標記取較大的那個（兩邊一致）。
- 創世對創世而值不同（兩台資料不同源）：不靜靜選一邊，兩個都留成衝突（add-device-snapshot §5 的「未知」）。真實寫入贏過創世值（值照提案），但沒看過的創世值仍留成衝突。
- 同一個 `(origin, seq)` 內容不同、格式不合：**拒絕**，不是衝突，不改變任何東西。標記的時鐘超過本機時鐘 10 分鐘（`DEFAULT_MAX_SKEW_MS`，參數）：**延後**，見下。
- **矛盾時較晚的贏**（`RowSource.conflicts: "later-wins"`，migration 253、259；只有清單上的表能用的例外，見下一節）。

### 矛盾時較晚的贏：`conflicts: "later-wins"`

一張表可以在 `dbUnits.ts` 的 `RowSource` 宣告 `conflicts: "later-wins"`：它的每個單位**只留勝出的頭**，輸的那筆不留成衝突，也不存進 `sync_stamp_heads`。不宣告就是上面的規則（每個頭都留）。
勝出照現在的順序（`byWinner`：標記大的贏），所以這就是一般的「後寫者勝」暫存器：一組寫入的勝者，等於各部分勝者裡的勝者，因為看過某筆的寫入標記一定比它大（混合時鐘收到後才往前走），
所以每一台、每一種到達順序都留下同一筆。`saw` 照常記；被丟掉的那筆之後又被一筆只看過它的寫入接上時，那筆新寫入和留下的勝者再比一次，各台仍然相同。
因為只有一個頭，`conflictsOf` 對它回空，系統寫入不會因為它 409（`sync_unit_in_conflict`）。

- **同一個判斷，一處**：`unit.ts` `settleHeads(unit, rule)`。純函式那一端（`mergeUnit` 的第四個參數、`store.ts` `mergeStore`／`effectiveUnit`／`rowOf`／`writeField` 的 `rules`、`rows.ts` `mergeRow` 的第四個參數）
  與資料庫那一端（`dbUnits.ts` `storeUnit`、`readUnit`、`storeMergedUnits`，`dbRows.ts` 的每個 `mergeRow`）都經過它；兩端的規則都從同一個 `RowSource.conflicts` 讀（資料庫那一端經 `conflictRuleOf(label)`，測試照同一個設定做成 `rules` 交給純函式）。
- **只給 `rss_seen`**（一個人對一篇文章的已讀／未讀）：擁有者 2026-12-03 決定「同一人兩台矛盾時較晚的贏，不顯示衝突」（[rss-seen-sync 提案](../../../../../docs/architecture/proposals/rss-seen-sync-2026-12-03.md) 第 6 節第 2 題），
  因為這個狀態沒有需要人判斷的內容。
- **和 `stickers`**（一個人的貼紙的名稱、所屬貼紙集、收藏、在不在最近刪除；migration 259）：擁有者 2026-12-06 第 6 題「較晚改的名字（或集）直接贏，不跳衝突」
  （貼紙提案 stickers-2026-12-06 第 8.3 節）；貼紙的內容建立時寫一次、跟著 `*` 走，所以輸掉的只會是一個名字或一個集名。
  證明：`test/stickersTravel.integration.test.ts`（兩邊改名較晚的贏、改名＋收藏兩邊都留、快照帶列、收件檢查每種拒收各一則）。
  允許的表是只准減少的清單（`test/guards/conflictRule.guard.test.ts`，加表要附擁有者同意的連結，照 `ratchet-override` 的格式）。
- **代價**：輸的那筆不留，誰也看不到；之後的「衝突畫面」也不會列它。所以不能給有人要判斷的內容（筆記、標題、位置、權限）。
- **限制**（載入時檢查）：這種表不能 `goesWithNote`、`expand`、`bearsOn`：那些機制依賴勝者旁邊的其他頭（重送的副本排在所有頭之後）。
- 證明：`test/stampedLaterWins.test.ts`（兩種到達順序、反向對照、三台隨機歷史含「被丟掉的頭又被接上」）、`test/stampedRows.test.ts`（資料庫的合併與純函式相同）、`test/rssSeenTravels.integration.test.ts`（兩個真資料庫，`sync_stamp_heads` 沒有這張表的列；拿掉設定就出現衝突頭）。

### 介面設計比較

| | 甲：只比兩個標記 | 乙（採用）：寫入帶 `saw` |
| --- | --- | --- |
| 輸入 | 本機 `(值, 標記)`、收到 `(值, 標記)` | 同左，每個寫入多一個 `saw`（寫的人當時看過該單位各來源的最大序號） |
| 值與標記收斂 | 是 | 是 |
| 衝突紀錄收斂 | **否**（見下） | 是 |
| 知道「是後續修改」還是「互不知情」 | 不知道 | 知道 |
| 代價 | 無 | 標記多一欄；單位狀態是頭的集合（通常一個） |

甲的反例（`stampedMerge.test.ts`「pinned」那一項，標成預期失敗）：X、Y（看過 X）、Z（看過 Y）。節點 1 依序收到 X、Y、Z 沒有衝突；
節點 2 只有 X、收到 Z：只比標記時分不出 Z 其實接在 X 後面，記一筆衝突，且之後 Y 到達也撤不回。兩個節點的衝突紀錄因到達順序而不同。
`saw` 是**每個單位自己的**：把整列各欄位的 `saw` 合起來宣稱「看過」，會讓別人的修改被誤判成已被取代而丟掉（所以 `*` 只在建立與永久刪除時寫，見下）。
`meta` 放寫入的人才知道的事（搬動前的父層、刪除當時看過的內容），隨寫入走，不參與「內容是否相同」。

呼叫範例：

```ts
const r = mergeUnit(local, incoming, { nowWall: Date.now(), maxSkewMs: DEFAULT_MAX_SKEW_MS });
// r.outcome: "same" | "took" | "kept" | "conflict" | "rejected" | "deferred"（時鐘超前：稍後再送）
// r.write: 這一列顯示的值或標記要改；r.losers: 這次新留下的衝突（輸的值）；r.unit: 合併後的整個單位（要存）
```

## 整列 `*` 與欄位

- `*` 存「這一列怎麼建立的」（欄位名→值）或「永久刪除」（墓碑）。
- 欄位沒有自己的標記時**跟著 `*`**：值與標記就是 `*` 的。欄位自己被寫過就有自己的單位。欄位現在的樣子＝兩者合併（`effectiveUnit`）。
  所以兩邊一個改標題、一個改內文，兩個都留；建立之後寫的欄位贏過它看過的建立值，不贏它沒看過的寫入。
- 本機修改**不重寫 `*`**（只建立與永久刪除）：整列寫入說不出「每個欄位各看過什麼」，說錯就會讓別人的修改被當成已被取代。
- 儲存形式正規化：與「跟著 `*`」相同的欄位單位不存，所以握有相同寫入的兩個節點，存的內容逐位元相同。
- JSON 欄位＝一組叫 `key:<名字>` 的欄位；移除一個鍵＝該欄位的墓碑。

## 這個設計成立的前提（模擬與審查找到的）

- `saw` 只談**自己這個單位**：「來源 o 的序號 ≤ s 的、對這個單位的寫入，我都看過」。所以不同單位的寫入之間不能用 `saw` 比先後
  （兩列的 `config` 同一個鍵是兩個單位：`rules/functionRefs.ts` 把它們都當成互相同時；模擬抓過我自己寫錯的版本）。
- 跟著 `*` 的欄位，標記是 `*` 的、`saw` 是**空的**：建立值只說「我沒看過任何東西」，因為 `*` 自己的 `saw` 談的是 `*` 那個單位。
  這樣一列不必整列一起送，欄位先到、建立後到都成立（審查指出的「重建者看過較晚的 `*`，卻涵蓋掉別人較早的欄位寫入」因此不會發生）。
- 同一個來源對同一個單位的寫入，後一筆一定看過前一筆；所以「每個來源的最大序號」才能代表「看過到這裡為止」。
  這也是為什麼**系統寫入不寫到有衝突的單位**（`writeUnit(..., "system")` 原樣回傳）：只看過勝出的那個頭，`saw` 說不出來，
  之後任何看過這筆系統寫入的寫入都會被當成也看過同來源較早的頭。只有人的寫入（看過所有頭）能結束衝突。
  頂層筆記換空間時伴隨的 `parent`／`sort` 標記也只看過勝出的那一筆，但它寫在一個人的寫入裡，而且照 `saw` 說得出來的範圍把被蓋住的頭（勝出那一筆的來源較早的）在寫的那台也丟掉，所以每台相同（下面「筆記的空間跟著它的樹」）。
- 重新建立一列（永久刪除後在別台重建、算出來的 id 在第二台又建一次）：純函式的 `store.ts` 是新的一代（下面「刪除之後再建立」）；
  資料庫那一端到永久刪除重做第 3 批之前照舊：新的 `*` 涵蓋舊的 `*`，每個本機已有值的欄位另外帶同一個標記寫一筆，涵蓋該欄位的頭；沒看過的寫入留成衝突。
- 創世值也有「看過」：真實寫入的 `saw` 記它看過的創世值（以內容命名）。在 x 上寫 x2 取代 x，不取代另一台的創世值 y；y 留成衝突。
- 標記的時鐘超前超過上限是**延後**（`deferred`），不是拒絕：收件端的時鐘會追上，被延後的寫入要再送一次，而且不可把「我已有某來源到第幾號」記過它。
  一個單位裡只有超前的那一筆延後，其他的照收。拒絕只留給格式錯與同編號不同內容。
- S5 補的創世標記沒有 `saw`：到目前為止沒有任何交換，每個單位只有一個頭，而且是本節點寫的，補成 `saw = {}`（只涵蓋創世）是安全的，不需要重建。

## 跨列規則是「視圖」，不是寫入

`rules/` 的函式輸入是合併後的列，輸出是「要顯示成什麼」與「要通知誰」。不改資料，所以每個節點算出同一個答案、
之後使用者自己改名只是一般寫入。若呼叫者想把結果存成寫入，必須用由輸入算出的固定標記（內文提案 §5 第 5 項），否則兩台各存一筆，合併本身又成了下一個衝突。

## 接上資料庫（只到單位層；第 2a 批，migration 205）

`sync_stamps` 每個單位一列，現在多兩欄：`saw`（寫的人當時在這個單位上看過各來源的最大序號；寫在創世值之上的寫入，用 `genesis:<內容 sha-256>` 指名那個值，
內容文字的算法與 `unit.ts` `genesisContent` 相同：字串＝`s:`＋原文，其他＝`j:`＋canonical JSON）與 `meta`（目前只有筆記的搬動：`{"from": 原父層}`）。
舊的標記（含創世）`saw = {}`，不回填：至今沒有任何交換，每個單位只有一個頭，而且是本節點寫的。

### 兩種儲存設計與取捨

| | 甲（採用）：`sync_stamps` 加欄位，多出來的頭放 `sync_stamp_heads` | 乙：`sync_stamps` 的主鍵加 `(origin, seq)`，一個單位可有多列 |
| --- | --- | --- |
| 既有的讀取（快照、摘要、觸發器的 `ON CONFLICT`、202 的補標記、各測試） | 不變：一個單位仍是一列；「目前值」仍是這一列＋資料表的欄位 | 全部要改成「取較大標記那一列」，每個 `ON CONFLICT` 與 `DO NOTHING` 的意思跟著變 |
| 輸的值放哪裡 | `sync_stamp_heads.value`（欄位本身只放贏的） | 同表，但欄位值與標記的對應要靠另外的規則 |
| 讀「目前值」的成本 | 與以前相同（沒有多的 join） | 每次讀都要挑一列 |
| 代價 | 兩個地方有標記；觸發器寫入時要順手清掉 heads | 主鍵變大，既有的 upsert 全部重寫 |

畫面讀的「目前值」＝資料表的欄位＝標記最大的那個頭的值（`mergeUnit` 的 `unit[0]`）。其他內容不同的頭＝衝突，留在 `sync_stamp_heads`，直到有人的寫入看過它們。
觸發器（本機寫入）在蓋標記時從該單位目前的頭算出 `saw`，並清掉其他的頭（本機寫入看過這個節點握有的一切）。

### 單位的讀與寫

- `readUnit(workspace, address)`：資料庫裡某個單位 → 核心的輸入（`Unit`）。值一律是文字（欄位的文字形式）或 null；`*` 是 `{}` 或墓碑（建立值不存，所以兩個節點對「建立標記說了什麼」不會不同意）；沒有自己標記的欄位帶著所屬列的建立標記、`saw` 為空。
- `mergeUnitsIntoWorkspace(workspace, units, gate?)`（`spine/stampedImport.ts`，唯一讓觸發器讓開的入口，和快照匯入用同一個開關，`reason: "merge"`，計入 `sync_clock.merge_batches`）→ `storeMergedUnits`：逐單位 `mergeUnit`，有變的寫回（贏的值寫進欄位、標記與 `saw` 寫進 `sync_stamps`、其他頭寫進 `sync_stamp_heads`）；回報 `events`、`rejected`、`deferred`。**時鐘超前（`deferred`）不寫、不推進任何進度**，呼叫端晚點再送。
- 沒做：新增或移除整列、JSON 單位（`key:…`）、搬動以外的 `meta`、領域副作用（搜尋索引、連結、區塊錨點）、誰可以寫（來源的檢查在呼叫端）。
- 系統與背景工作的寫入：核心遇到有衝突的單位不寫（`writeUnit(..., "system")`）。資料庫那一端也一樣（下面「系統寫入不解決衝突」）：系統工作與 AI 的寫入由 `stampTransaction` 在標記上註明 `system`；**不在任何根寫入裡的寫入**（沒有 `mutate`、沒有 `stampTransaction`：它的標記由 `sync_allocate_stamp` 給，沒有作者）自 migration 221 起也註明 `system`，所以也不解決衝突；同一個交易之後的根寫入（`stampTransaction` 補上作者）照它自己說的算（`syncSystemWriteConflict.integration.test.ts`）。

## 修改包：別的節點的修改怎麼進來（第 2b-1 批，migration 206）

唯一入口：`applyChangeBundle`（`spine/stampedImport.ts`），讀的一端是 `services/stampedBundle.ts` 的 `readChangeBundle`（格式與切點的說明在 `spine/stampedBundle.ts` 檔頭）。
一包一個交易，和快照用同一個「觸發器讓開」開關（`reason: "merge"`），不另開旁路。第 2b-1 批的範圍只有 `content_nodes`；其他表、JSON 鍵、（父層、排序鍵）見下一節（第 2b-2a 批）。分空間的修改包不在這兩批。

| 檔案 | 責任 |
| --- | --- |
| `rows.ts` | 一列（`*` 與它的欄位）和對方那份合併：純函式，結果與 `store.ts` 的 `mergeStore` 逐欄一致（`stampedRows.test.ts` 對照）；哪些欄位什麼都不存、從建立讀的唯一規則 `heldOnlyByCreation`（`dbUnits.ts` `storeUnit` 照它存） |
| `dbRows.ts` | 資料庫那一端到列層：建列、永久刪除的列移除、欄位與標記寫回、本機 `structure_log` 的紀錄、slug |
| `dbUnits.ts` `storeUnit` | 單位層寫回（兩條路共用）：輸的創建值也以頭的形式留下（它的值只存在那裡） |

### 一個包說什麼

- 每個數字都是**每個標籤、每個來源**一個（`spine/stampedBundle.ts` 的 `Have`：`{ 標籤: { 來源: 號碼 } }`，資料形狀 6 起；之前是每個來源一個、取所有標籤的最小值）。`base`：收的一方說它握有的（每個標籤、每個來源：連續握有到第幾號）；`holds`：送的一方在切點握有的（包裡的標記都不超過它）；`upTo`：收的一方收下這包之後握有的，等於 `holds`，除非有寫入被扣下（下面「讀者範圍外的寫入」：停在那個來源第一筆被扣下的寫入之前）。包裡有每個來源在 `(base, holds]` 之間、這個範圍的每一個寫入（被覆蓋的舊寫入不在：覆蓋它的寫入看過它），被扣下的除外。
- 一列只要有一個標記超過 `base` 就整列送（它所有的標記與 saw、meta、其他的頭，以及每個單位的值的文字），收的一方不必再問。刪掉的列是墓碑。
- **切點為什麼不會漏**：序號在工作區的事件鎖與 `sync_clock` 那一列之下取，鎖到交易結束才放，所以同一工作區的序號依序取、依序提交，較大的序號不會比較小的先提交。
  讀包時切點（`next_seq - 1`）與標記在**同一個唯讀快照**讀（`withActorReadSnapshot`）；不加鎖，讀不讓寫的人等。`stampedBundleCut.integration.test.ts` 在真的 Postgres 用兩條連線證明，並且在讀的中途提交一筆寫入，確認它不在這個包裡也不超過切點。
- 收的一方拒收整包（沒有任何東西留下）：資料形狀版本不同（`bundle_data_shape`）、送的人不是它收過的來源（`bundle_unknown_sender`；快照的來源，或 `admitSyncNode` 收進來的節點，或由已收的送的人帶來的來源）、起點超過它握有的（`bundle_gap`：改拿快照）、同一個（來源、序號）內容不同（`bundle_stamp_clash`：還原備份或複製設定檔）、送的人說它握有這個節點自己從沒寫過的序號（`bundle_own_origin_ahead`：這個節點被還原了）、時鐘超前（`stamp_clock_ahead`：稍後再送）、工作區正在加入（`merge_not_open`）。
  同樣的包再套一次什麼都不改。
- **加密空間的位置，今天一律拒收**（資料形狀 14，migration 256；設計在[加密個人空間預留提案](../../../../../docs/architecture/proposals/encrypted-personal-space-reserve-2026-12-03.md)批 A；程式只在 `spine/spaceSealing.ts`）：
  包頭一定有 `sealing`（包裡有哪些加密空間、各用哪種方式；今天只能是 `{}`），沒有這個鍵是 `bundle_malformed`、不是 `{}` 是 `bundle_sealed_space`；
  值、其他的頭、留著的值寫成信封形狀（有 `sealed` 物件的物件）是 `bundle_sealed_value`；空間的單位 `sealing` 不是 `none`，或那筆 `sealing` 寫入不是那一列的 `*` 建立本身（同一個來源與序號），是 `space_sealed_unsupported`。
  三條都只看那一包、那一筆寫入，不看這台已經收過什麼、誰先到（「合併只能是 join」的決定，PR #2330），所以兩種到達順序結果相同（`spaceSealing.integration.test.ts`）。
  快照照同樣的位置拒收（`join_bad_page`、`join_sealed_space`、`join_sealed_value`）；只有 `spine/spaceSealing.ts` 讀 `spaces.sealing`（`spaceSealing.guard.test.ts`）。
- **每個標記帶 `parts`：它那一筆寫入一共留下幾個標記**（資料形狀 15，migration 260；[永久刪除重新設計](../../../../../docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md)第 2.8 節「一個號碼收齊才算握有」、擁有者第 9 題 (a)）。
  本機的寫入在 COMMIT 時數：同一個（來源, 序號）在 `sync_stamps` 與 `sync_stamp_heads` 共留下幾個標記，跨列、跨表都算（延後的觸發器 `sync_stamp_parts_fill`）；別台的寫入照它說的存；創世標記沒有。
  合併為一個欄位留下建立的標記副本時（`storeUnit`），副本照那筆寫入其他標記的數字。只有之後的 `acked`（第 7 批）讀它：判斷一台是否收齊一筆寫入。
  門口（快照與修改包同一個檢查，`stampParts.ts` `partsProblem`）：不是創世的寫入一定要有、是至少 1 的整數，創世不准有（`bundle_data_shape`／`join_stamp_shape`）；同一個（來源, 序號）的每個標記與頭數字相同（不同是 `bundle_stamp_clash`／`join_stamp_conflict`）；
  一包裡同一筆寫入的不同單位不多於它說的數字（`bundle_data_shape`）。只複製建立的欄位標記（沒有 `saw`、沒有 `meta`、同一列有同一筆的 `*`）不算，所以只會少算、不會拒收誠實的包；和這台已存的同一個標記比，由合併的「同一筆寫入、內容不同」擋。
  不在表裡的列以 `kind: "life"` 送（舊名 `tombstone`），帶 `shredded_key: null`（加密空間預留：永久刪除銷毀的金鑰代號；沒有這個鍵是 `bundle_malformed`，不是 null 是 `bundle_sealed_space`，`spaceSealing.ts` `shreddedKeyProblem`）。
- **`bundle_stamp_clash` 抓得到與抓不到**：抓得到——接收方的單位還握著那個標記：A 寫了標題（A, s），B 收下；A 被還原後又寫出（A, s）但內容不同，並多寫一筆讓這一列被送出 → 同一個（來源, 序號）內容不同，整包拒收（`stampedBundle.integration`「the same (origin, seq) with other content」）。
  抓不到——接收方的單位已經被後續寫入蓋掉：A 寫了（A, s）又寫了（A, s+1），B 只握有後者；還原後的 A 再寫出（A, s）不同內容 → 後者的 `saw` 已涵蓋（A, s），沒有東西可比，整包照收（已釘成測試：預期不拒收，`what bundle_stamp_clash cannot see`）。
  解法是還原後換新的節點編號：伺服器（`scripts/restore.sh`，任何年代的備份；換不了就拒絕）與桌面版（`packages/desktop/src/nodeRenewal.mjs`）都做了，見 [deploy.md「還原」](../../../../../docs/agents/deploy.md)。

### 收不進去：三個原因、一個出口

一個節點的本機歷史「照原樣收不進去」有三種：**時鐘超前**（`stamp_clock_ahead`，回報對方的讀數、本機時間與差距；存下來的 `hlc_wall` 只會取大，把時鐘調回來也解不開，`stampedBundle.integration`「a clock that was 30 minutes ahead and is set right again」釘住）、
**被還原**（`bundle_sender_restored`：收的一方握有送的人沒寫過的序號）、**離線太久**（`bundle_gap`：起點超過收的一方握有的，改拿快照；`stampedBundle.integration`「a node that was offline for too long」釘住：送的一方沒有收的一方缺的那一段，整包被拒、什麼都不寫）。三個的出口是同一個：該裝置換一個新的節點編號，把還沒被任何人收下的寫入用現在的時間重新蓋章再送——**這一批不做**，不另外發明「等時間到」或「放寬上限」的路。
`readUnsendable`（`spine/stampedBundle.ts`）是同一個結構的讀取函式：每個原因一筆 `{reason, writes, aheadMs?}`；今天只有 `clock_ahead` 能從本機資料算出來，另兩個要等有人拒收時才知道，還沒有東西把那個答案存下來。

### 刪除之後再建立

**純函式的 `store.ts` 已經分代**（[永久刪除重新設計](../../../../../docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md)第 1 批）：`*` 留每一筆建立與永久刪除（代數＝最大的那一筆，只會變大，`life.ts`），
每筆寫入帶它那一代（`unit.ts` `gen`），`saw` 只談同一代；永久刪除逐欄位記刪的人握有什麼，同一代裡它握有的寫入被結束，沒握有的進救回清單（`rescue`），由人「存成新筆記」（`recover`）或「不要了」（`dismiss`）。
合併只做聯集再去掉被結束、被同一代取代的，不寫任何新的標記。窮舉、負向對照與固定情境：`stampedExhaustive`、`stampedExhaustivePlanted`、`stampedLife`、`stampedLifeAlgebra`。
**下面到「筆記以同一個 id 重建時」一節是資料庫那一端今天的規則**（第 3 批改寫這一段，`rows.ts`、`dbRows.ts` 讀 `remadeOverDelete.ts`）：

永久刪除寫一個墓碑，它的 `meta.seen` 是刪的人當時看過的（每個來源最大的序號）。**一則筆記的**永久刪除（migration 240，資料形狀 9）另外算進刪的人當時的**進度**：它自己在這筆交易之前的每一筆寫入，和每個別的來源在每個帶走的標籤都連續握有到的號碼裡最小的那個（`sync_progress_seen`；標籤清單 `sync_carried_labels()` ＝ `CARRIED_LABELS`，`stampedBundleSources` 對照）。收過的寫入就是看過的，不管它寫的是哪一個單位：掛在筆記上、在自己的交易裡寫的列（補找錨點、個人的模組設定）也在裡面（PR #2024 第 1 輪審查第 3 點）。同一個 id 再建立時，新的 `*` 把這個 `seen` 帶在自己的 `meta`（migration 206 的觸發器），
所以**刪的人看過**的欄位寫入不再是新值旁邊的頭（`droppedBySeen`，`remadeOverDelete.ts`）；刪的人**沒看過**的寫入留下，成為衝突（它的作者看得到）。收到永久刪除時，沒看過刪除的寫入不再有列可存：那則筆記的救回清單由核心的 `rescue` 算（`dbRescue.ts`），回報在 `rescued`；把它們的值留下來是永久刪除重做第 4 批（提案第 2.1 節）。

### 筆記以同一個 id 重建時，握有掛在它上面的列的節點把它們再送出（issue #2019，#1974 第 3 項，業主 2026-11-23 選甲）

業主的原則：**值的收斂優先於標記的收斂**——任何一台握有、之後沒人刪掉的值，交換後每台都有。一則筆記在一台被永久刪除、在另一台以同一個 id 重建（某天的日記又打開）時，
一直握著那則筆記、沒看過刪除的那一台（握有者）可能握有別台丟掉的值：那些寫入到別台時別台沒有那則筆記（掛著的列只存 `*`，「沒有那一列的欄位跟著 `*`」；筆記自己的欄位寫入也不存），
之後又都在每一台的 `have` 以下，交換不再送。只有握有者有那些值，所以由它再送。規則（`dbRows.ts` `resendRowsOnRemadeNotes`，`applyChangeBundle` 在收下一包、時鐘前進之後呼叫）：

- **什麼時候**：收下的一包把這台一直握著、活著的一則筆記，帶來一個它沒握過、蓋過永久刪除的建立（`*` 的頭是建立、帶 `meta.seen`、不是再送）。判斷不看這台自己有沒有看過那個刪除：每一台握著活的筆記的節點，每收到一個這樣的建立就再送一次。所以兩台都收了永久刪除、又各自重開同一天的日記時，兩台收到對方的建立也各再送一次（它們沒有丟掉任何東西，再送只多一批內容相同的頭，值不會錯；`dbRows.ts` `remadeOverUnseenDelete`，PR #2024 第 2 輪審查）。
- **送什麼**：那則筆記本身，與**每一列掛在它上面的列**——從資料庫目錄讀（對 `content_nodes` 或對掛在它上面的表、單欄、`ON DELETE CASCADE` 的外鍵，一層一層找下去：段落列的段落標籤、段落上的複習卡），
  不是手寫的表名清單；筆記自己的子筆記不在其中（父層是清空，不是刪除）。
- **怎麼送（不改傳輸形狀）**：每一列寫一個這台的新標記在它的 `*`，**放在原本的頭旁邊**：`saw` 是空的（什麼都不蓋），`meta.resent = true`（`unit.ts` `isResent`）。它的序號在每台握有這台的進度之上，
  所以下一次交換整列送（每個單位、每個頭、每個值），丟掉值的那台建出那一列、或補上它丟掉的欄位的頭。它的時鐘讀數取它回應的那個建立的讀數（`stamps.ts` `allocateMergeStamp`，不取這台的時鐘）：
  合併衍生的寫入要用由輸入算出的標記（上面「跨列規則是視圖」），所以兩台用兩種順序收下同樣的包，存下的標記相同。傳輸的型別不變，但 `meta` 的意思變了，所以資料形狀升到 9（`spine/syncDataShape.ts`，和第 7 版同一種理由：形狀 8 的節點會把再送當成建立、照時鐘排）；
  門口檢查 `meta.resent` 只能是 `true`（`stampedImport.ts` `isMeta`），而且只在誠實的節點會寫的地方：一列的 `*`、不是贏家、不是墓碑、什麼都不蓋（`resentInItsPlace`，快照與包共用；PR #2024 第 1 輪審查第 4 點）；`rejectReason` 也拒收蓋了東西、是墓碑或創世的再送。
- **再送不說任何自己的事**：它排在每一個不是再送的頭後面（`byWinner`），所以永遠不是被顯示的那一個、不是那一列的建立；沒有自己單位的欄位跟著建立，不跟著它（`rows.ts` `fieldsOf`、`dbUnits.ts` `readUnit`；資料庫那一端同一條規則：人寫這樣的欄位時，`sync_stamp_put_over` 與 `sync_stamp_put_beside` 放進 `saw` 的建立的頭也不含再送，migration 240 第 3 點、PR #2024 第 3 輪審查第 1 點，`stampSaw.integration` 對照兩邊的 `saw`）。
  所以它不改任何一台顯示的東西，也不讓之後的欄位寫入跟建立變成同時（「蓋過原本的 `*`」，也就是業主的甲照字面做，有兩個做不到的情形，等業主決定：「接上傳輸前必須完成」的第一項）。
- **不會讓刪除失效**：握有者沒看過的刪除（另一台在重建之前刪了那一列、或在收到另一個握有者的再送之後刪了它），和再送是同時的兩個頭；再送排在後面，刪除照樣是顯示的那一個，
  即使再送的標記較晚（`stampedRowsOnRemadeNote`「a delete the holder had not seen, written before the note was made again」：只照時鐘排，那張卡片會回來；「a delete written after one holder's re-send」）。
- **不會來回**：只有「不是再送的建立」會觸發，再送不會讓別台再送；兩個握有者各送一次就停。單機的行為不變：這些都只在 `applyChangeBundle` 裡。
- **刪的人看過的刪除，永遠不會被再送救回來**（一條規則，每一張掛在筆記上的表；`dbRows.ts` `goneWithTheDelete`，PR #2024 第 1 輪審查第 2、3 點）：掛在重建的筆記上的列（連鎖的列以它最上面那則筆記算），**每一筆寫入**都被重建的 `meta.seen` 涵蓋（刪的人都看過；上面「刪除之後再建立」：自 migration 240 起是刪的人的進度）的，在握有者也跟著刪除走，和刪的那台的連鎖一樣：
  錨點、段落列、錨點單位（`goesWithNote`）連標記一起清掉（`rowsThatGo`，和刪的那台的 `sync_rows_go_with_note` 相同）；其他表的列移除、標記照它們在那裡的樣子留著（`cascaded`：刪的那台的連鎖也沒碰它們；包帶著那一列時照「這台沒有的列」合併）；掛在走掉的列上的列跟著資料庫的連鎖走。
  握有者只再送之後還在的列，所以再送永遠不會把它們帶回來。跟著筆記走的列留下來時（有一筆刪的人沒看過的寫入），刪除看過的欄位寫入一樣丟掉（和 `droppedBySeen` 丟掉筆記自己的欄位寫入同一條規則；刪的那台清掉了它的每一個標記，所以沒有一台留著它們）。
  為什麼需要：不是每張表的連鎖都寫墓碑。標記觸發器找不到工作區時直接返回（migration 205），個人的模組設定只從它的標籤找工作區（migration 198 的 `via:tag_id`），筆記的標籤在筆記與標籤一起被刪時兩邊都找不到（migration 194）：刪的那台那一列的 `*` 仍是活的建立，以前握有者照樣再送，每台都建回來。
  連鎖會寫墓碑的表（卡片、屬性、指標…），墓碑隨重建一起到，照一般的規則移除那一列（包已經移除的，這條規則不碰）；那裡有一筆刪的人沒看過的欄位寫入時，是永久刪除對晚到的修改（`rules/trash.ts`，告訴寫的人），不是這條規則。
  決定性情境：`stampedRowsOnRemadeNote`「a delete the deleter had seen is never sent back to life」（模組設定、筆記與標籤一起刪的筆記標籤、在自己的交易裡補找的錨點與錨點單位；拿掉這條規則或 240 的進度，各自變紅）。
- 決定性情境：`stampedRowsOnRemadeNote.integration.test.ts`（每一張掛在筆記上的表與連鎖、三台的六種到達順序、握有者在重建時離線之後才回來、之後的刪除不被再送救回）、
  `stampedCardTwiceOnPurgedNote`「a day's note made again under its id」、`stampedPointerOnRemadeNote`、`stampedRecreatedOverDroppedWrite`（筆記自己的欄位寫入，種子 977753 那一類）；純函式：`stampedResend.test.ts`。
- **代價**（見「接上傳輸前必須完成」）：再送是 `*` 的一個頭，每次重建每個握有者多一個頭，不會自己消失（下一次有人刪除或重建那一列才走）。它不擋系統工作與 AI：migration 240 起資料庫和核心一樣，只把內容不同的頭當衝突，再送的頭不算，和之後的刪除並排時也不算（下面「系統寫入不解決衝突」；之前任何頭都算，重建過的日記上 AI 移除一個標籤會被拒，`stampedRowsOnRemadeNote`「a system write on a note made again」；PR #2024 第 2 輪審查之前，再送和之後的刪除並排時，系統寫入那一列也會被拒到一個人寫它為止，現在照寫：「a system write (not a person's) to the row whose `*` holds a re-send beside a later delete」）；
  `store.ts`（純函式的模型）沒有再送：只有資料庫那一端寫它，其餘規則兩邊相同（`stampedRows.test.ts`）。
  再送是收一包時寫的，所以要再一趟才回到寄件的那台：只交換固定幾趟就比較的測試，在最後一趟寫了再送時（包的回報 `resent`）多走一趟（`stampedBundlePlanted` 的 control、`stampedBundleTwoProcess`）。
  刪除帶走的、跟著筆記走的列，在握有者照樣經過 `storeTable` 移除（`goneWithTheDelete` 把它們當成這一包的列交給它，`rowsThatGo` 多認一種 `went`），合併的移除只在那一處。

### 4.9 在已刪除父層底下的筆記：定案是「檢視」，不是寫入

`storeMergedRows` 的回報有 `orphaned`（哪些活著的筆記的父層已被**永久刪除**：它們跟著父層的刪除走；把它放到那裡的寫入——建立或搬進來——刪的人沒看過時通知寫的人）與 `notices`（要通知誰，含刪除時沒看過的修改），由 `rules/trash.ts` 從每個節點都有的戳記算出，所以每個節點答案相同；**不寫入**。
資料庫這條路（`dbRows.ts` `orphansOf`）**只回報**，而且只看**永久刪除**的父層；**沒有人讀這兩個回報**。父層只是丟進垃圾桶（`deleted_at`，可以還原）時，晚到的子筆記「跟著最近的已刪除祖先進垃圾桶」這條檢視（`rules/trash.ts` `trashOrphanedChildren` 的 `placed`）只在模擬器（`mergeCrossFieldSim.test.ts` R4）裡算，資料庫沒有接上：那則筆記在這台是活的、在它已刪除的父層底下（見「接上傳輸前必須完成」）。
為什麼不是寫入：衍生的修正必須是已複製狀態的純函式；若每個節點各蓋一筆「放進垃圾桶」的寫入，各自的戳記不同，兩邊就不再相同，也無從決定誰的那筆勝出。
還沒做的是**讀取**：清單、樹、搜尋今天還不知道這個檢視，會把孤兒筆記當成普通的頂層筆記；`stampedBundle.integration`「rule 4.9, the READ」用 `it.fails` 釘住，擋在 2b-2／畫面那批。

### 系統寫入不解決衝突

系統／背景工作（`systemJobOf`，`stampTransaction` 把 `system: true` 放進標記設定）寫到有**內容不同**的其他頭的單位，資料庫拒絕（`sync_unit_in_conflict`，409，可重試）；內容不同＝一個是墓碑一個不是，或欄位的值不同（寫入不知道欄位原本的值時，每個有值的頭都算），沒有值的副本不算，握有者的再送（`meta.resent`，`isResent`）也不算：它是一個建立的副本，不說任何自己的事，和之後的刪除並排時也不是另一個值。欄位單位和核心的 `conflictsOf` 相同（migration 240；之前任何頭都算：`syncSystemWriteConflict` 那一則的最後一段，內容相同的頭旁邊照寫）；人的寫入看過所有頭，照舊取代。再送只出現在列的 `*`：永久刪除重做第 2 批起，核心的 `conflictsOf` 只算同一代的頭、不再特別略過再送，「有兩個版本的筆記」也不讀 `*`（`*` 放的是列的生命事件，不是讓人選的值）；資料庫的拒絕照舊略過再送，到第 3 批拿掉再送時一起收。
**衝突的畫面**（自己的裝置之間的交換第 7 批）：設定 › 資料與備份在有衝突時才出現一列「有兩個版本的筆記」，列出筆記本身（`content_nodes` 的欄位與 JSON 鍵、錨點單位 `note_anchor_places`）有衝突、而且讀得到的活筆記；判斷就是 `conflictsOf`（`spine/noteConflicts.ts`），所以清單上的就是會擋系統與 AI 寫入的。人按「保留這個版本」＝一筆人的寫入（`NODE_VERSION_CHOSEN`），用這台顯示的值把每個有衝突的單位重寫一次，新標記看過所有頭，這台與收到的每一台的其他頭都消失，筆記顯示的內容不變（`anchorsReplicated`「round 3, 7」、`noteConflicts.integration.test.ts`）。只做「保留這台顯示的」；改用另一個版本，人自己編輯筆記即可。筆記以外的表（屬性、位置、標籤關聯）上的衝突不在清單裡。這一批不另設重試上限：從 outbox 跑的工作是一般的可重試失敗，沿用 outbox 的額度（`RETRY_DAY_ATTEMPTS`，約一天，之後進入看得到的死亡列）；不是 outbox 的工作直接以 409 失敗（`syncSystemWriteConflict.integration` 釘住）。

## 每一張帶標記的表都跟著修改包走（第 2b-2a 批，migration 209）

範圍從 `content_nodes` 擴大到 `dbUnits.ts` 的 `UNIT_SOURCES`（一份資料：每張表的列鍵、工作區、欄位，守門 `stampedBundleSources.integration.test.ts` 對照資料庫裡標記觸發器的參數）與 `JSON_SOURCES`（JSON 欄位的鍵，一鍵一個單位）。
同一個核心（`rows.ts` `mergeRow`）、同一個列層寫回（`dbRows.ts`，依 `UNIT_SOURCES` 的順序：父表先），沒有第二套合併。`sync_origins.have` 每個標籤一個數字；包的 `base`／`upTo`／`holds` 也是每個標籤一個（資料形狀 6，下面「握有別台修改的節點也能被快照」），被扣下的寫入只讓它那個標籤停住；
只收過 `content_nodes` 的舊節點，其他標籤從 0 起算（筆記會整份再送一次，收兩次不改任何東西）。`NOT_CARRIED_YET` 列出接了觸發器但還沒跟著走的，各附原因：

- 看板的區段（`node_attributes._canvas_sections`）**跟著走**，一個單位：屬性的 `value`（照一般單位合併：較晚的寫入勝，另一邊留成頭，每台相同；不逐個區段合併）。一份資料只有一種單位：migration 209 之後觸發器與起始標記都不再逐區段蓋章；
  之前留下的逐區段標記不刪、不改寫，摘要、快照與修改包都不讀它（`snapshotTables.ts` 的 `RETIRED_STAMP_LABELS`，守門 `stampedBundleSources.integration.test.ts`）。沒有任何讀者用過逐區段的標記。`content_nodes.collection_views` 是凍結欄位（沒有寫入者），不需要。
- 集合（`workspaces.modules_off`／`modules_confirmed`）**跟著走**：一個元素一個單位（在／不在），和 JSON 鍵同一個機制；寫回時排序存放，本機寫入也由 migration 209 的觸發器排序存放，所以相同的單位就是相同的位元組。
- `block_node_tags`：2b-2a 時掛在還不跟著走的段落（`block_nodes`）上；migration 215 起段落列跟著走，它也跟著走（下面「錨點與段落列跟著內文那筆寫入走」），`NOT_CARRIED_YET` 現在是空的。
- **快照帶、包不帶的表**（自己的裝置之間的交換第 5 批，migration 236、237；提案 §2.11）：以前只有起始標記，加入之後寫的列永遠到不了另一台。現在每張都是 `UNIT_SOURCES` 的一列，一個單位就是產品的一筆寫入（拆開合會合出沒有人寫過的狀態）：
  AI 建議只有 `*`（建立後不變），每個項目一個 `decision`（狀態＋誰＋何時）；個人偏好每個鍵一個 `value`（值＋往前的順序＋編輯時間＋存的時間）；複習進度每張卡每個人一列，鍵是由（卡、人）算出的 id（`review_state_id`），一個 `progress`（狀態＋上一步＋時間）；專注紀錄一個 `session`（任務＋開始＋結束＋那句話＋時間），兩筆同時進行都留（4.4），本機寫入照舊只准一筆（觸發器 `focus_sessions_one_running` 代替唯一索引）；段落連結的對應每個（筆記、連結文字）一個 `anchor`（人按確認的結果，複製的：錨點提案 5.3 第 4 題，照傳輸提案第 8 節第 10 題的決定）；成員與 AI 助手 `name`、`write`，只在中心寫（在加入過的裝置上 `actors_written_on_the_centre` 拒絕，臨時工作階段與本機登入連結除外；臨時工作階段的列從不蓋章也從不送）。測試：`snapshotTablesTravel.integration`（每張表的單位、合併、自然鍵、收件檢查）。`rss_seen`（migration 253）：鍵是（訂閱, 人, guid），不再掛在每台自己抓的文章列上，所以記號先到、文章後到都對得上；一個單位 `seen`（已讀＋時間），兩台矛盾時較晚的贏（上面「矛盾時較晚的贏」）；這台沒有那篇文章的記號（孤兒記號）**照留、不清**：畫面上不顯示（讀取時對不到文章），這一批不做任何會同步出去的清理；回收交給永久刪除新設計第 2.8／2.12 節的本機清理（因果穩定之後、不同步刪除；PR #2314，擁有者 2026-12-03 決定，取代原本的「90 天後清掉」）；空間的「共用已讀」寫在文章列上，**還不同步**。快照帶的每張表都跟著包走了，A6（`spine/carriedTables.ts`）成立，中心不因它拒絕加入。

列層的新規則：

- **掛在被永久刪除的筆記上的列**（屬性、標籤、指標、卡片位置、功能引用；錨點、段落列、錨點單位另有自己的規則，見下面「跟著筆記走的列」）：資料庫拒絕（外鍵），不建列；它的標記照存，**而且照樣跟著包走**（沒有列的標記也送），所以每台握有相同的寫入。規則 4.9 的檢視 `hanging`（`rules/trash.ts` `rowsOnDeletedNotes`）列出它們並通知建立的人（刪的人沒看過的才算）。不寫入、不在各台各蓋一筆刪除。
- **同一個衍生 id 在兩台各建**（指標、Onden 自己建的功能引用）：一列，輸的建立值留成頭。**人加的功能引用** id 不是衍生的，兩台各加同一個功能會撞唯一索引：留建立較早的那一列（`mergeDuplicateRefs`，每台相同），另一列不在表裡、標記照存，config 逐鍵併入是檢視（`duplicateRefs`），不寫入。
- **沒有列的標記也送**（列不在表裡就送它的標記；在表裡但不在讀者範圍內的不送，而且**扣下**：包的 `upTo` 停在那個來源第一筆被扣下的寫入之前，見下面「讀者範圍外的寫入」）。這只對握有整個工作區的讀者成立；**分空間的包（#1769）不能照這條送**：不在讀者範圍內、而且已刪的列的標記會洩漏它存在過，那一批要自己決定。
- **沒有那一列的欄位跟著 `*`**（`stampedSawThreeNodes` 種子 924487 與第十輪第 7 點；`dbRows.ts` `dropFieldUnits`）：上一條那種列（這台沒有、表也不留值），這台只存它本表的 `*`，不存任何欄位單位；收到的欄位寫入（建立帶的、或別台自己寫的）都不存，之前存下的也在下一次碰到這一列時清掉。包裡較早的表寫回時經外鍵帶走的列（同一包永久刪除了它掛的筆記，例如複習進度、它的卡片筆記）也算這一種：每張表的合併都在寫任何東西之前算好，所以寫到這張表時再看一次列還在不在（`withRowsGoneSincePlanned`），不在就照「這台沒有」寫，不用寫回之前讀到的欄位（`snapshotTablesTravel.integration`「a card B graded and deleted for good while A graded it twice」；公開 CI 真 Postgres 的隨機寫入找到這一類）。
  這和握有那一列的節點失去它時做的一樣（刪除觸發器與合併的移除都清掉 `field <> '*'`，只留 `*`），所以「列在時收到、列走了」與「從沒握有、只收到標記」最後是同一種存法。
  為什麼是「都不存」而不是「都存成沒有值的副本」：沒有值的那台分不出哪些建立值和勝出的相同（`storeUnit` 的正規化要比較值），握有值的那台在列走時已經清掉；兩邊都算得出來的形狀只有「沒有」。
  丟掉的東西不會再被用到：那些副本本來就沒有值（不顯示、不算衝突、不寫進欄位）；列要回來只能由握有它的一台帶著整列（它的每個單位與值）送來（`stampedCardTwiceOnPurgedNote`「sent whole again later」斷言回來之後三台的單位相同），或在這台以同一個鍵重新建立（新的 `*` 蓋過舊的，欄位跟著新的建立）；
  4.9 的 `hanging` 與通知只讀建立的標記（`*`）。前提和「跟著筆記走的列」相同：收件那台沒有一列，只可能是它被永久刪除了（握有整個工作區的節點）。這個前提在**筆記以同一個 id 重建**時不成立（握有那一列的一台可能一直留著它）：
  那時由握有的一台再送（上面「筆記以同一個 id 重建時」，issue #2019）。範圍同步那一批也要重看，在「接上傳輸前必須完成」。
  已經存成舊形狀（每個欄位一個沒有值的標記與頭）的節點，一般交換不會碰到那一列（標記都在 `have` 以下）；在測試裡由任何一台整份重送給它一次（`resendAll`）就清掉。但產品的傳輸不會整份重送（[傳輸提案](../../../../../docs/architecture/proposals/own-node-transport-2026-11-22.md) A3：中心拒絕那種拉，整份重來只能重新加入），所以真實的節點**沒有**這條路。
  不需要 migration 的依據：舊形狀只會由交換產生（沒有那一列的節點收到別台的欄位寫入），而傳輸還沒接上，正式伺服器與桌面版從沒交換過（今天正式伺服器上每一列都是起始標記，上面「接上傳輸前必須完成」）；快照加入的一台拿到的是來源的狀態，來源自己沒有交換過就沒有舊形狀。形狀版本 6 的快照檔與桌面節點要用新版重做才收得進來（`join_data_shape`）。
  若之後真的有節點握有舊形狀（例如傳輸先上線、這條規則後到），要的是一個 migration：對每一張不留值的帶標記的表，刪掉「表裡沒有那一列」的 `sync_stamps`／`sync_stamp_heads` 裡本表的非 `*` 單位（JSON 鍵的 label 不動），也就是這條規則在每台各做一次；不能靠交換補。決定性情境：`stampedCardTwiceOnPurgedNote.integration.test.ts`（含三個對照與舊形狀）、`anchorsReplicated`「round 10, 7」。
- **`updated_at` 是標記的函式**（筆記自 migration 206／209；屬性、卡片位置、段落列、功能引用、個人的模組設定自 migration 232）：值＝那一列算數的標記（其他的頭也算、JSON 欄位的鍵也算；`*`、`sort`、起始標記、`meta.quiet` 不算）裡最新的牆上時間，沒有時是那一列原本的值。寫的那台與收的那台用同一個資料庫函式（`sync_touch_row_updated_at`，裡面讀 `sync_updated_at_wall`：**之後要調整哪些標記不算，只改 `sync_updated_at_wall` 這一處**，筆記也一樣）；收的那台只在寫回的單位帶來它沒握有、不是 quiet 的寫入時才算（收到已有的值不改它）。要算的表與 JSON 欄位是 `dbUnits.ts` 的 `UPDATED_AT_OF_STAMPS`。
  「不算」由寫的人說：筆記用 `withQuietStamps`；其他五張表看語句本身，**以一筆交易裡的每個單位為準**：一個單位只要這筆交易裡有任何一句以移動 `updated_at` 的方式（改了它，或設成 `now()`，也就是交易開始的時間）寫過它，就算數，與句子的先後、同一筆交易裡的其他寫入無關；只被沒動這一欄的語句寫過的單位是 quiet。
  一個移動這一欄、卻**沒改任何單位**的語句（衍生的屬性、段落列重算文字、卡片放回原處、屬性存回原值）照它寫的存，和 main 相同：本機每一次移動這一欄的寫入照舊移動它（`attributeWrites.ts` 靠它判斷衍生值有沒有被別人改過；`boardWrites.ts` 的 5 秒視窗；migration 231 的版本基準都讀它）。這種寫入沒有標記，不跟著包走，所以**握有同一列的兩台在這一欄會不同**。
- **衍生的欄位**（業主決定甲，2026-11-24，issue #2020）：每台用自己的時鐘寫、沒有標記的欄位宣告為每台自己的衍生值，清單只有一份：`spine/snapshotTables.ts` `DERIVED_PER_NODE_COLUMNS`，每張表在 `spine/snapshotTables.json` 的 `derived` 宣告（和 `exclude`、`deferred` 放在一起）。每一欄寫明怎麼比（`DerivedHow`）：
  - 「left out」（完全不比）：上面那五張表的 `updated_at`；錨點的 `moved_how`／`moved_at`（migration 215：寫的那台自己存檔時怎麼移動它的紀錄，收的那台展開時不寫；PR #2022 第 1 輪審查時一起找到）。
  - 「set or not」（只比有沒有值）：段落列的 `hidden_at`（PR #2022 第 1 輪審查第 1 點）。內文不再有那一段時，寫的那台存檔、收的那台收包（`receivedDerivation.ts` → `bodyDerivation.ts` → `blockNodes.ts` `deriveBlockRows`）各用自己的 `now()` 寫它：值是各台自己的時間，**有沒有值**由複製的狀態推導、兩台必須相同。整欄不比會讓「一台顯示、一台藏起來」悄悄通過。沒有選「改用那次內文寫入的標記時間」：收的那台一次收到幾筆存檔時只推導一次（會拿到最後一筆的時間，寫的那台是第一次藏起來那筆的），合併的內文也沒有單一的那一筆，所以那個值仍不會兩台相同；而讀它的地方全都只看 `IS NULL`。
  快照照樣帶（它是一份完全相同的副本，快照的摘要照樣算這些欄）；修改包照樣帶（傳輸形狀不變）。「left out」的欄：收的那台只在**自己建出那一列**時用帶來的值當起始值，不寫到它握有的列上（`snapshotSql.ts` `overwriteCarriedColumns`），收到一筆算數的寫入時照同一條規則移動它。「set or not」的欄跟著勝出的建立的其他顯示欄位一起寫（有沒有值和那台相同，就算這台沒有再推導一次）。
  不拿掉這些欄的理由：拿掉是形狀的改變，而且新建的列要另訂起始值的規則；照現在的做法，收的那台照清單比對、不覆寫，效果相同。
  每一個「兩台相同」的檢查照清單比這些欄（`computeSnapshotDigest` 的 `derived`，經 `snapshotTables.ts` `comparedSql` 這一個讀法；測試的 `expectSame`／`replicatedDigestAs` 讀同一份清單，測試自己的投影用 `helpers/stampedWorld.ts` `asCompared`）；清單上不得有單位的欄位、列的鍵、工作區或跟著走的 JSON 欄位（`dbUnits.ts` `derivedColumnProblems` 在後端載入時檢查，清單錯了後端與每個測試都起不來：`derivedColumnsRefused.test.ts`；判斷哪些欄是複製的用 `replicatedColumnsOf`，合併時不從另一份建立拿的欄位也是它）。
  每張跟著走的表，每一個帶著走的時間欄位必須是：複製的（單位的欄位、列的鍵，或 `UPDATED_AT_OF_STAMPS` 不在清單上的 `updated_at`：今天只有筆記）、建立時的值（`created_at`）、每台照同一條規則從複製的狀態算出來的（`spaces.deleted_at`，migration 218），或在清單上（`derivedPerNodeColumns.integration.test.ts` 讀資料庫目錄）。不是時間的每台自己的欄位（例如 `moved_how`）這個守門抓不到，靠兩台的比對（`expectSame`）抓。
  沒有使用者看得到的讀取者（排序、最近修改、匯出、備份、網站、畫面上的欄位都讀筆記自己的時間）；讀這一欄的只有單機的內部判斷（`attributeWrites.ts` 的衝突判斷、`boardWrites.ts` 的 5 秒視窗、migration 220／231 一次性的版本基準）。筆記自己的同類缺口見「接上傳輸前必須完成」。
  單機看得到的變化只有一個：改了單位、移動這一欄的寫入存的是標記的時鐘（毫秒），不是資料庫的 `now()`（微秒）。
- **JSON 的鍵**：一鍵一個單位，第一次寫入的 `saw` 是空的（不是「跟著建立」）。列不在時鍵的標記照存（刪除觸發器在刪的那台留下鍵的墓碑）。標籤 schema 的鍵也算筆記的 `updated_at`（migration 209 重新定義 `sync_touch_updated_at`）。

### 成本：每一筆都照現在的表規劃

一包在一個交易裡讓表從小長大，查詢規劃器的統計卻還是交易開始前的（交易中不會有 autovacuum，PGlite 根本沒有）：快取的計畫（外鍵檢查、觸發器的查找）一直是整表讀，按鍵找一列的寫入走工作區的索引——每多一列就多讀整張表。
所以合併的交易內 `plan_cache_mode = force_custom_plan`（`db.ts` 的 `planThisTransactionForTablesAsTheyAre`，大量寫入共用的那一個設定，issue #2001），一包在一張表建了 100 列以上就在交易內 `ANALYZE` 那張表（`dbRows.ts`）；讀包時每張表的變動鍵只找一次、每塊 10,000 列。
`stampedBundleScale.integration.test.ts` 斷言資料庫讀的列數（`pg_stat_user_tables`），不斷言時間。讀包的一端（寄件那台）也需要新的統計：`readBundlePages` 在讀之前，對包會讀的每一張表（`sync_stamps`、`sync_stamp_heads` 與每一張帶走的表）照 autovacuum 的預設門檻判斷統計是否過時（從沒分析過、分析後改了超過 50＋10 % 的列，或表在磁碟上的頁數和上次分析看到的差了 8＋10 % 以上：改動數在累計統計裡，PGlite 每次重開都丟掉，PostgreSQL 不乾淨的關機也丟），過時就在讀的那個唯讀快照裡 `ANALYZE`（`spine/senderStatistics.ts`）。伺服器的 autovacuum 讓每張表都在門檻內，所以什麼都不做；桌面版與瀏覽器版（PGlite，沒有 autovacuum）在要讀的時候得到伺服器會有的統計（`stampedBundleScale`「a sender with no statistics at all」，之前同一個設定 5 次有 3 次讀 14.4 倍的列）。

改動數是每條連線自己先記著、再送進共用統計的（PostgreSQL 的累計統計：一秒最多送一次，閒下來的連線約十秒後才送）。一筆寫入剛提交、計數還沒送到時做的 `ANALYZE`，看得到那些列，但晚到的計數仍會算成「分析之後改的」：下一次讀包多做一次 `ANALYZE`（伺服器的 autovacuum 看的是同一個數，也一樣），讀出來的結果不變。反方向才是要注意的：一大批寫入的計數還沒送到時讀包，表會被看成「是新的」而不分析——多條連線的伺服器上，寫完之後最多約十秒內（閒下來的連線送出前）會這樣；頁數那條規則讀的是磁碟上實際的大小，所以長大超過 8＋10 % 頁的表仍會被分析，沒長那麼多的就照舊的統計規劃這一次讀（成本，不是結果），下一次讀包就分析。所以測試要在每條連線的計數都送齊之後才 `ANALYZE`、才讀計數（`test/helpers/statisticsOfEveryConnection.ts`；#1991：沒等齊時「統計是新的」那則在真 Postgres 上間歇看到 `sync_stamps` 過時）。「過時的表每張剛好分析一次、其他不分析」由 `stampedBundleScale`「a sender whose statistics are stale」以資料庫自己記的分析次數驗證。

套用端的 `ANALYZE` 不需要比套用更多的權限，也不會讓套用失敗（本機 Postgres 16.15 實測）：表的擁有者以外的角色執行時只有一個 WARNING（`permission denied to analyze "…", skipping it`），交易照常提交——那時只是統計沒更新、成本回到修之前；
`ANALYZE` 可以在交易區塊內執行（`VACUUM` 才不行），在唯讀交易裡也可以，之後同一條連線的語句照常。PGlite 以超級使用者執行，沒有權限的問題。

### 接上傳輸前必須完成

（issue #1976 的三項在最前面，其次是 PR「fix/merge-space-follows-parent」加的十三項；之前的照舊。）
- **兩台各建同名的標籤，一次收完也永遠被拒**（PR #1987 第 3 輪第 1 點；業主決定）：一個人在兩台、任何交換之前，在同一個上層各建了「期中考」。寄件那台每一包都帶著它的那一列，收件那台每一包都以 `bundle_unique_clash` 拒收（一次收完與分段收相同），直到有人改掉其中一個的名字；畫面上沒有任何提示。合併的命名規則已經寫了這種情形（`rules/names.ts` 4.2 `resolveTagNames`：兩個都留，先建的保有 `#期中考`，另一個**顯示**成「期中考 (2)」並通知能處理的人，資料裡不改名），但只在模擬器裡算：資料庫的唯一鍵擋住第二列，讀取也不知道這個檢視。要照 4.2 做，得拿掉（或放寬）這個唯一鍵、把標籤的讀取與 `#名字` 的解析接到那個檢視，並決定經 API 再建同名標籤時要不要照舊 409（`tag_name_conflict`）；或改成別的規則（合併成一個、改一個的名字）。業主決定。`stampedInbox.integration.test.ts`「made on both nodes before they exchange」以 `it.fails` 釘住。
- **分段收時，連結的來源比被丟進垃圾桶的目標早一段，會多一條邊**（PR #1987 第 3 輪審查，改派 4a 的衍生）：S 的內文（含 `[[Foo]]`）在第 1 段、X「Foo」在第 3 段被丟進垃圾桶。一次收完時 `deriveFromBody(S)` 在丟進垃圾桶之後，沒有 S→X 的邊；分段收時邊在第 1 段寫下，之後保留（`services/receivedDerivation.ts` 只為新建、還原、改名的目標重新接上連結，不為丟進垃圾桶的拆掉）。同類（推論，未測）：一則筆記稍後才變成標籤、屬性比它的成員資格晚到時的 `retypeGoverned`。要的性質是衍生資料與一次收完逐位元相同；修法在 4a 的衍生（目標被丟進垃圾桶或永久刪除時拆掉指向它的邊，和本機寫入同一個函式），不在分段。

- **加入的 A6 成立**（傳輸第 8 批；`rss_seen` 在 migration 253 接上之後）：中心對加入與快照照常呼叫 `assertTablesCarried`（`spine/carriedTables.ts`，`services/peerAdmission.ts` `assertJoinable`），測試用的豁免開關 `ONDEN_TEST_PEER_TABLES_WAIVED` 已刪；`peerAssumptionTables.integration` 的 `NOT_CARRIED_YET` 是空的，拒絕路徑改由「拿掉一個印章觸發器」驅動（`peerPairing.integration`）。

- **每一個交換包或快照的測試的結尾（issue #1976）抓到的、已釘住的**：測試對收件端的每一次呼叫（收包 `applyChangeBundle`、加入完成 `markJoinDone`、手寫單位的合併 `mergeUnitsIntoWorkspace`），不論經過輔助函式、直接呼叫還是服務，都由每個測試檔共用的設定檔（`test/stampedEndingSetup.ts`）記下；測試結束前（或它在本體裡關掉一組節點的最後一個時）把交換過的節點分組，每組：測試沒送過的方向先配對；測試自己最後一次交換已經什麼都沒存、之後也沒人寫，那下一輪就必須什麼都不存；否則交換到不再存東西；再交換一輪、整份重送一次，斷言沒存、沒拒收、每台自己的整個工作區（所有表、標記與頭）前後一樣（不信引擎回報的數）、標記與頭與每個單位的值每台相同（`test/helpers/stampedEnding.ts`；負向對照 `stampedEndingControl` 對每一種檢查各一則）。前後比對只略過時鐘自己的欄位（`sync_clock` 的 `hlc_wall`、`hlc_counter` 與合併次數 `merge_batches`），持有到哪（`sync_origins`）、寫入序號與其他計數都比；持有到哪逐字比，持有到 0 的標籤不當成沒持有（快照的 `broughtOf` 只看標籤在不在，`{}` 與 `{"spaces": 0}` 帶出去的來源不同；對照檔有一則：整份重送只寫下一個 0，紅）。每一步都跑完、每一台都比，遇到差異不中途停下：結尾找到的是一份差異清單（某一步存了哪個單位、某一台哪一列變了、哪一台多了哪個標記／頭／值）。引擎的報告只在合併對一個單位有話要說時才點名它；存了卻沒點名的，由那一步、那一台變了的單位標記與頭來點名（比沒點名的數多就一個都不點名，照樣紅）。一台在這兩步存了的單位，前後比對只扣掉那個單位自己的列和它的標記、頭；同一張表的其他列、`sync_origins` 與其他每一張表照樣比。交換到不再存東西的輪數有上限：一組節點裡最遠的兩台之間隔幾對、再加一輪（兩台＝2），超過就紅，除非列在 `ENDING_LONG_SETTLE`（只准減少，寫理由）。設定檔的包裝自己也被看住：`stampedEndingAlive` 不 mock 引擎，交換之後斷言結尾真的跑了；守門 `stampedEndingReach` 要 `stampedImport` 的每個函式匯出不是被包住，就是列為「不寫入收到的資料」並寫理由，自己 mock 它的測試檔只准是 `ENDING_OWN_MOCKS` 列的（只准減少）。收了東西卻沒有結尾的測試（寄件者不是這個測試的任何節點、在另一個行程交換）直接紅。例外是兩份各自只准減少的清單（`test/helpers/stampedEndingExceptions.ts`）：`ENDING_FAILS` 是缺陷（每則描述差異本身：哪張表、哪個欄位、哪一種，結尾只扣掉符合的那幾筆，其餘每一筆照樣紅；一筆都找不到、或結尾一次都沒跑到，都要拿掉），`ENDING_SKIPPED` 是刻意讓兩台不同、或沒有第二個節點可以結尾的測試（略過的測試結尾照跑，必須真的找到差異、被拒收、沒有寄件節點或在另一個行程交換，否則紅：拿掉那一行）（偽造或只在一台加約束的包、只留在本台的暫時工作階段、時鐘超前 30 分鐘、從備份還原的節點、故意植入的錯、手寫的單位）。已知、結尾也撞到的三項：「筆記以同一個 id 重建時，掛在它上面的列…」（`stampedCardTwiceOnPurgedNote`「a day's note made again」，整份重送存 6）、「外鍵清空的欄位，被指的那一列之後以同一個 id 再建」（`anchorsReplicated`「round 10, 4 (stamps)」兩則 `it.fails` 的結尾；`stampedBundle`「after both wrote without exchanging」也撞到，標記相同、只有在結尾才補上的那一台位置不同；migration 243 起標記在每台都相同，只剩筆記 `parent` 的值）、「永久刪除後以同一個 id 再建，對上另一台已被結掉的 `deleted` 頭」（`stampedBundlePlanted`「the finding, named」，整份重送存 1）。「筆記以外的帶標記的表，`updated_at` 不是標記的函式」不會讓結尾紅：跨節點比的是單位的值，`updated_at`、錨點的 `moved_how`／`moved_at`、段落列的 `label`／`text_cache` 不是單位（各自的測試自己比；同一台前後比整列，這些也算）。
- **段落列與它的任務在同一個交易裡建立時，寫的那台多一個 `task` 欄位標記，收的那台沒有**——**已做**（migration 243 `sync_stamps_copy_of_creation_folded`，和 issue #2157 同一條規則：建立標記的複本哪一台都不留；上面「外鍵會清空的欄位」）。原本的描述：A 寫一行任務（`- [ ] …`），段落列（`block_nodes`）在同一個交易裡建立並連上任務筆記，A 握有 `*` 與一個 `task` 標記，兩者是同一個（來源、序號）、同一個時鐘與作者；B 收包時把那個欄位併進建立（欄位跟著 `*`），只握有 `*`。值相同、標記集合不同，整份重送存 0，再交換也不變。和下面「重建的列在收件那台多一個欄位標記，寫的那台沒有」是同一類（欄位標記是建立標記的複本，留不留取決於哪一台），方向相反。決定性情境：`stampedFieldCopyOfCreation`（現在斷言兩台都只有 `*`）；當時結尾撞到的每一則都逐則釘在 `ENDING_FAILS`（已全部拿掉）（`anchorsReplicated` 5 則、`receivedDerivation` 3 則（第 3 則是隨機寫入的鏡像客戶端那則，種子 297061027 找到：它從 main 合進來之後才有結尾；它另寫一則隨機寫入碰不到的任務行，因為永久刪除那則筆記會把段落列連同這個差別一起帶走）；`anchorIdsTwoNodes` 與 `stampedBundle` 的「衍生」那一組用整組的鍵，因為它們用模組層級的 `memo` 在第一個跑的那則測試建世界——這是測試之間共用狀態，不是順序隨機）。修法方向：寫的一方在同一個交易裡建立的列不另寫欄位標記，或收的一方照樣存下，兩邊同一條規則。
- **一個「准許了、卻什麼都沒收過」的來源（`have` 是 `{}`），只要有一個包列出它，就被寫成每個標籤 0；之後從這台做的快照會把那些來源帶出去**（issue #1976 的結尾找到，新的；第 3 輪審查指出前一版把它當成「意思相同」遮掉是錯的）。規則：`admitSyncNode` 准許一個節點時寫的列沒有 `have`（`spine/stampedImport.ts:619`，欄位預設 `{}`）；讀包時 `haveOfRows`（`spine/stampedBundle.ts:90-92`）把寄件者知道的每個來源在每個標籤都寫進 `upTo`，沒持有的寫 0；收包時一個標籤這台沒記過（`mine === undefined`）就寫下（`applyChangeBundle`，`spine/stampedImport.ts:742-755`），所以 `{}` 變成每個標籤 0、其間什麼都沒存。兩種寫法持有的一樣，但快照讀持有時（`services/stampedSnapshot.ts:121-127` 的 `broughtOf`）只看標籤在不在、不看是不是 0：`{}` 不帶，每個標籤 0 會帶，所以之後從這台做的快照，第一行與每一頁的 `brought` 多帶這些來源，從它加入的節點會替它們各記一列，也會更早撞到 `snapshot_too_many_origins`。一般的一輪與整份重送都會寫，看哪個包先列出那個來源。在 `nodeRenewal` 裡：A 准許了 B、B 什麼都沒寫，所以 A 的 B 列是 `{}`，備份、還原、換 id 後的伺服器也一樣；從它加入的節點拿不到 B（`broughtOf` 不帶 `{}`）；結尾的第一輪先讀好每個方向的包才收，伺服器的包讓加入的節點記下 B（每個標籤 0，在結尾的「之前」之前），加入節點送回伺服器的包是在那之前讀的；所以是「再一輪」把 B 寫回伺服器，`{}` 變成每個標籤 0（2026-11-27 量的，五則都在「再一輪」）。釘住：`nodeRenewal`「what a snapshot names as the former ids of its source」的 5 則（`ENDING_FAILS`，只接受「`sync_origins` 一列只多了持有到 0 的標籤」）。修法方向：`broughtOf` 不帶持有到 0 的標籤，或收包時不寫 0。**之前以為它時有時無，原因在結尾本身，不在產品**：這 5 則各有兩組節點，還原前的那一對（A 的備份與 B，握著測試的第一個呼叫，先結尾，永遠乾淨）與還原後的伺服器和加入它的節點（發現在這裡）；結尾以前一組一組判「釘住的沒找到」，第一組乾淨就記下「passes now」，這個錯誤又讓第二組根本不結尾，所以 5 則每次都紅成「passes now」（2026-11-27 在 PGlite 跑三次都是 0/5；讓每一組都結尾則每次 5/5 在第二組找到）。前一次記下的「至少 2 則找到」在這份程式碼（13d301fc7 的結尾）上沒有重現，那次跑的是哪一版結尾沒有記錄。現在（`helpers/stampedEnding.ts` `endGroups`）一則釘住的測試等它每一組都結尾了才判：沒有任何一組找到才算「passes now」。
- **錨點單位有兩個頭時，什麼都沒存的一輪或整份重送讓這台的錨點列換成另一個頭**（issue #1976 的結尾找到，新的；只有「前後整份比對」看得到，引擎回報的是存 0）：一則筆記的錨點單位有兩個頭（兩台各自改了同一段），交換到穩定之後再交換一輪、整份重送，B 的錨點列從「valid、B 改過的那句」變成「lost、另一個頭的那句」，A 反過來；沒有存任何標記或頭，列卻跟著最後到的那一包換。也就是列顯示哪一個頭不是存下來的狀態的函式，而是看最後收到什麼。`anchorsReplicated`「round 3, 1: a body-only bundle…」與「find again meets a note whose anchors unit has two heads…」（`ENDING_FAILS`）。修法方向：兩個頭時列由存下的頭決定（同一條選頭規則，與到達順序無關），收包什麼都沒存就不寫列。

- **再送是放在原本的頭旁邊、還是「以同一個鍵重新建立」：等業主決定**（PR #2024 第 1 輪審查第 5 點與協調者的第 3 點）。業主選的甲寫的是「以同一個鍵重新建立」（蓋過原本的頭）；這一批照舊放在旁邊，因為蓋過有兩個具體的情形做不到（PR 留言有完整步驟）：
  (1) 握有者 B 離線時改了筆記的內文，C 重建時帶著自己的內文：B 的重新建立蓋過 C 的建立之後，C 建立時的內文在每一台都不再是任何一個頭的值（沒有人看過那個衝突就沒了）；
  (2) C 重開日記之後改了標題（B 沒改過、跟著建立的欄位），B 的重新建立還沒到：那個欄位改跟著 B 的建立，C 的修改沒看過它，每台多一筆標題的衝突。
  放在旁邊時兩種都不會發生；它原本的問題（系統工作與 AI 對那一列的建立與移除被拒）由 migration 240 解了（只算內容不同的頭，`syncSystemWriteConflict`、`stampedRowsOnRemadeNote`「a system write on a note made again」）。留下的代價：每次重建、每個握有者多一個內容相同的頭，不會自己消失。
- **重建的筆記，標題在別台被改過時，兩台的 slug 可能不同**（issue #2019 的新測試以三台的一種到達順序找到）：**已關**（第 5 批，migration 235）。slug 不是單位時，一個建立在這台贏了 `*`、蓋過一則在的筆記，寫進它帶來的 slug，而這台自己較晚的標題仍是 `title` 的贏家；slug 成為單位之後，每台由單位算出同一個 slug（`ownColumns` 讓建立不覆寫筆記的 slug）。`stampedRowsOnRemadeNote`「the slug of a note made again, under a title another node changed: the same slug and title on both」（原本的 `it.fails` 翻成 `it`，斷言今天差別的那一則拿掉）。

- **內文合併在「一台把一行拆成兩行、兩台都在那一行的同一處加字」時，合出一行誰都沒寫過的**（issue #1974 完整測試的新種子 520056918 找到、已縮小；`bodyMergeProvenance`「1, pinned」，`it.fails`）：基底「Read the paper. 1」，A 在中間加字，B 在同一處加字並把那一行拆成兩行，合併結果有一行是 B 拆出的前半段裡夾著 A 加的字。這是內文合併（`mergeBody`）自己的規則，不是單位的合併；還沒修。
- **收進來的事件，每一個讀 `domain_events` 的地方都要有明確的答案**（4b 批，PR #1997 審查第 1 輪第 3 點）。已答：復原一律拒絕（`restoreContract.ts` 的 `made_elsewhere`，白話：「這個修改是在你的另一台裝置上做的…」）；AI 待審清單不再列（`inboxQueue.ts`：在 AI 工作的那台審）；舊的分散式同步擷取不送（`distributedSync/bridge/capture.ts`）；`/api/sync`、事件版本清單照本機的處理（鏡像比對）。**還沒逐一答、也沒有測試的**：AI 工作階段的復原（`history/agentRunUndo.ts`、`agentRuns.ts`）、回到過去（`history/rewind.ts`）、某時間點的狀態（`history/pointInTime.ts`）、工作區動態（`history/activity.ts`）、最近版本（`history/recentVersions.ts`）、系統整理（`history/systemTidies.ts`）、事件清單（`eventQuery.ts`）、事件鏈（`eventChain.ts`）、審查（`eventReview.ts`）、備份（`backupHistory.ts`、`backupRestore.ts`、`backupExtras.ts`）、`nodeRowProjection.ts` 的「最後誰改」、`agentTools` 的讀取。接上傳輸前每一個要列成「處理／忽略／拒絕」並各有測試。
- **收進來的修改不在有版本的歷史清單裡**（4b 批；歷史第 8 批之後連標籤說明也是）：收包不鑄版本（版本是寫的那台鑄的，跟著歷史提案第 4 批走），所以收件那台的筆記、白板、標籤的版本清單看不到另一台的修改。只有系統筆記讀事件的清單排在寫的時間。釘成 `it.fails`（`receivedDerivation.integration`「History on the node that took it lists a received save」）。
- **日記頁用寫的時間**：收進來的修改在日記頁仍以收到的那天算（`history/bodyEvents.ts` `saveOnDaySql` 讀 `created_at`）。改成 `EVENT_WRITTEN_AT_SQL` 會讓查詢用不到索引（20 萬筆事件：7.8 ms → 38 ms），要先有一個「收進來的事件依寫的時間」的索引（新 migration）。事件版本清單已經用寫的時間。
- **快照加入的那台沒有它拿到的筆記的 `[[連結]]` 邊**（4b 批的鏡像測試找到）：快照只帶手做的邊（`snapshotTables.json` `node_edges` 的 `origin = 'manual'`），加入時不重算連結，所以每一則要等它下一次在這台存檔才有連結邊；`/api/sync` 送給那台用戶端的邊也就少了。加入的收尾要對拿到的每一則跑一次 `deriveFromBody`（收包已經這樣做）。釘成 `it.fails`（`receivedDerivation.integration`「a node that joined by snapshot holds the [[link]] edges」）。
- **「一起刪除的」分組（`trash_groups`，migration 230）不跟著走**（歷史第 5 批，PR #1989 第 1 輪審查第 5 點）：`syncClasses.json` 分類 `separate`，要由歷史第 3、4 批帶。在那之前，用快照或修改包拿到同樣的列與標記的那台只照標記判斷，有三種情形和寫的那台不同（各一則釘住的兩台測試，`trashGroupsTwoNodes.integration.test.ts` 的「today／desired」）：
  - **這次改版以前就在垃圾桶裡的刪除**：那次刪除沒有標記，分組只在遷移的那台；收到的那台還原時什麼都不帶。
  - **同一筆交易先刪子、再刪上層**（History 的「回到這一刻」、備份還原的批次）：兩次刪除同一個標記，收到的那台把子那一組併進上層。
  - **一則筆記單獨回來之後**：上層因為別的子筆記被還原而單獨回來，留在垃圾桶、被同一次刪除帶走的子筆記，在收到的那台看起來像一次刪除的起點，還原它會連它的子孫一起帶回（寫的那台不會）。這一種不罕見。
- **還原一則已永久刪除的筆記的刪除事件，回的是權限錯誤（403），不是「已不存在」（410 `target_gone`）**（歷史第 5 批的隨機對照用新種子 1571509623 找到；不是那一批的程式：`services/eventRestore/restore.ts` 先查留存筆記的權限，才看它還在不在）。連同後續一起還原（`cascade`）時，後續裡有一筆是關於已永久刪除的筆記，也一樣（種子 589374866）。`properties/deletedTogether.property.integration.test.ts` 用 `it.fails` 釘住。

- **筆記以同一個 id 重建時，掛在它上面的列在沒握有它的節點永遠回不來**（PR #1965 第 1 輪審查第 1 點；issue #1974 第 3 項）— **已做**（issue #2019，業主選甲）：一直握著那則筆記、沒看過刪除的那一台在收到重建時把筆記與掛在它上面的每一列再送一次（上面「筆記以同一個 id 重建時，握有掛在它上面的列的節點把它們再送出」）。
  之前的樣子：A 永久刪除日記 D；C 收到刪除後重開同一天；B 一直離線，放了 D 的卡片又移動它；A、C 有 D 沒卡片，B 有卡片，永遠如此。決定性情境：`stampedCardTwiceOnPurgedNote`「a day's note made again under its id」、`stampedPointerOnRemadeNote`（#2012，種子 330640 那一類）與 `stampedRowsOnRemadeNote`（每一張掛在筆記上的表），原本的 `it.fails` 都翻成 `it`。
  和提案文字不同的地方：再送是放在原本的頭**旁邊**、排在後面的頭，不是「重新建立」（蓋過原本的 `*`）：重新建立會讓沒有自己單位的欄位跟著新的建立，之後別台沒看過它的欄位寫入就成了衝突，而且會讓重建的那台建立時帶的值消失（上面「再送是放在原本的頭旁邊、還是…」，等業主決定）。
  卡片本身也再出現一次：`stampedSawThreeNodes` 種子 38484（`ONDEN_SAW_SEED=38483` 重放，真 Postgres，「A to B, everything again」整份重送建了 1 列）：建出的是 `node_positions` 一張卡片，掛在 B 以同一個 id 重建的筆記上；卡片經過 B 時 B 沒有那則筆記，只留標記，A 的整份重送才在 B 建出來。與上面卡片的決定性情境同一張表，不另加測試。
- **自己的裝置之間的交換已經過 HTTP，但只有一種情境**（傳輸第 9 批）：中心的 `/api/peer/have`／`pull`／`push`（`routes/peer.ts`，只認配對過的裝置憑證，開關關時 404）呼叫 `services/peerExchange.ts`，裝置紀錄就是中心的 `sync_peers` 列（`peerCentre`）；裝置的「現在同步」是桌面版的 `POST /api/peer/hub/exchange`（`services/peerJoin.ts` `exchangeNow`）。兩個真行程經網路只證明了「加入之後兩邊各寫一則、交換一次、再交換一次」（`peerJoinTwoProcess.integration.test.ts`）；故障注入（斷線、同一頁兩次、亂序、時鐘差、複製的資料夾、還原其中一邊）仍只在同一個行程的兩個資料庫上、經傳輸介面證明（`peerExchange.integration.test.ts`）。`sync_peers` 沒有記「加入時帶了哪些標籤」，A3 用中心現在帶的標籤：中心升級後新加的標籤會讓裝置被要求重新加入（偏向拒絕，不會放過）。值班節點（N8）業主 2026-11-28 決定延到第 10 批；分身記在 `sync_peers` 的 `clone_suspected_at`（業主 2026-11-28 決定）。**這一項與本節其他項目清空之前，第 10 批不提供打開開關的入口**：開關一開，兩端每一次交換都經 `applyChangeBundle`，本節每一項都會落到真資料上。
- **誰可以成為寄件者還沒有撤銷，也有兩個邊角**（第 2 批審查第 1 輪 C；配對那一批，第 8 批，定了兩個邊角，撤銷留給第 10 批）：`admitSyncNode` 把 `vouched_by` 是某個節點編號的列升成寄件者——
  快照來源的**舊編號**（加入時以 `vouched_by` ＝ 來源記下）也是這種列，admit 它就會讓一個已經不用的編號變成寄件者；admit 一個 `self-restore` 的編號什麼都不做、不報錯，
  呼叫者之後才在收包時看到 `bundle_unknown_sender`。**兩個邊角怎麼定**：今天唯一的呼叫者是配對（`services/peerAdmission.ts` `confirmPairing`），加入的一定是空的資料庫、編號是剛產生的，所以中心在請求（`requestPairing`）與確認時（`confirmPairing`，鎖住那筆請求的同一個交易裡、在花掉確認票與 `admitSyncNode` 之前）各查一次：`sync_origins` 已經有這個編號就回 409 `peer_node_known`、什麼都不寫（`assertNodeNew`）。唯一放行的是同一台、上一次確認後憑證從沒用過的裝置（`'admitted'` 加上 `credential_used_at` 是 null 的 `sync_peers` 列），它原地重配。所以經由配對，舊編號不會被升成寄件者，`self-restore` 也不會變成「配對成功、之後永遠交換不了」。`admitSyncNode` 本身的規則沒改（快照加入時 `markJoinDone` 仍以 `'snapshot'` 升來源的列）。測試：`peerPairing.integration`「a node id this centre knows already…」（請求）與「a node id this centre came to know after the request was made…」（確認），兩則各跑 `vouched_by` 是節點編號與 `self-restore` 兩種列；「paired again in place」是放行的那一種。
  **還沒做**：程式裡沒有撤銷，撤掉一台時「由那一台擔保的列」（它帶來的來源）怎麼辦也還沒定，留給第 10 批（裝置清單與移除）。
- **重建的列在收件那台多一個欄位標記，寫的那台沒有**（自己的裝置之間的交換第 2 批用新種子找到，還沒修，屬於合併核心 `dbRows.ts`）：A 握有一則筆記的 `deleted` 欄位標記，
  它的（來源、序號）和那一列重建時的 `*` 相同（B 的同一筆寫入）、`saw` 是空的；寫的那台 B 沒有這個欄位標記（欄位跟著 `*`）。兩台的值相同、標記集合不同；
  這個標記在 B 的 `have` 以下，所以之後只有在另一筆寫入讓那一列整列送時才到得了 B，從 B 加入的 C 永遠收不到（A 給 C 的包不送它），整份重送存 1。
  重現：`SNAPSHOT_BROUGHT_SEED=31054` 在真 Postgres 上跑 `snapshotBrought.integration.test.ts`，`--sequence.seed=1795315587520`（「P3」紅：A 與 C 的 `content_nodes` 標記差 1）。
  產生器的全域狀態（`stampedBundleWorld.ts` 的 `ROW_TURNS`）讓單跑 P3 時寫入不同，所以要整個檔、同一個順序（那個檔現在每個測試先 `resetRowTurns`，種子每次新的，這個順序已經不存在）。
  手寫的幾種「永久刪除再以同一 id 重建」順序裡，收件那台確實會寫出這個欄位標記（A 把 N 丟進垃圾桶、B 沒看到就永久刪除再以同一 id 重建；收到時 A 的 `deleted` 換成 `(B, 重建的序號)`、`saw` 空），
  但之後那一列都被整列送過去，兩台、三台都相同；永遠送不到的那一步還沒找到，所以沒有 `it.fails` 釘住。
- **永久刪除的 `seen` 是整列每台裝置一個號碼，結束的不只是刪的人看過的**（issue #2212；純函式的 `store.ts` 已由分代修正，資料庫那一端等第 3 批）：`droppedBySeen` 以重建帶的 `seen`（每台裝置一個最大序號）結束欄位寫入，
  刪的人收到某台較晚的一筆、沒收到同一台較早的一筆時，較早那筆也被結束（輸入遺失，不留衝突、不還給作者）；被結束的寫入改掉的建立值，若那個建立仍是 `*` 的頭（刪的人沒握過它），又成為衝突（作者自己改掉的值回來）。
  要讓 `seen` 說出看過哪些單位，改的是資料形狀 9（migration 240）墓碑 `meta.seen` 的意思。`stampedMergeFindings.test.ts` 的 finding 1、4 在分代的 `store.ts` 上已是一般測試。
  模擬器的不變式 1、3 以紀錄分代判斷（`test/helpers/stampedSim/runner.ts` `endedByDelete`：一筆寫入被結束＝它那一代已死而且刪掉那一代的人握有它，或人按掉了它）。


- **擴大範圍時，讀者握有的進度以下、範圍外的舊列不會補送**：I5 只管「包扣下的寫入」（下面「讀者範圍外的寫入」）。一個節點用快照加入時沒拿到的空間（快照就不帶），之後讀者成了那個空間的成員，那個空間裡在它 `have` 以下的列（空間本身、舊筆記）永遠不會送；只有之後的寫入會到，掛在不在的空間上的筆記建不起來。範圍變大時要整份重送那些列（或分空間的 `have`）。
- **`upTo` 被扣下時，每一包都再送同一段**：被扣下的寫入之後那個來源寫的，每一包都會再送一次（收下不改任何東西），直到讀者讀得到。一個讀者永遠讀不到的空間（別人的個人空間）會讓這段一直長。解法是「已知缺口」清單（`have` 帶著扣下的序號），傳輸那一批決定。
- **不在任何根寫入裡的寫入，碰到有衝突的單位會 409**（migration 221 之後；PR #1940 第 1 輪第 8 點）：`sync_clock.writes_without_mutate` 數到的那些產品路徑，若一個人的動作經過其中一條、又碰到有衝突的單位，拿到的是 ON001；在 `withEventTransaction` 之外的寫入不會被翻成 `sync_unit_in_conflict`（409），是原始錯誤。交換打開之前要清點這些路徑（每一條改成走根寫入，或接到第 7 批「衝突的最小畫面」）。
- **大子樹換空間的成本在 slug，不在推導**（PR #1907 第 1 輪第 13 點，量過，PostgreSQL 16）：1,000 則（深約 7 層）搬到別的空間，收到的那台 1.5 秒、3,052 個語句，其中推導 14 個（每層一個向下、一個載入），3,003 個是給 slug 的那一步每則三個（查、查撞名、寫；4a 批起是 `spine/noteSlugs.ts` `settleSlugs`，撞名時還多讀「佔」的標記）；同一棵樹改最深那則的內文 20 毫秒、35 個語句。300 層的一條鏈：每層兩個語句（向下一層、向上一層），收到 0.5 秒。要變快：`settleSlugs` 改成整批（照 id 順序在記憶體裡模擬撞名），祖先改成一個遞迴查詢。PGlite 上（傳輸提案第 6 批量，含 4a 的衍生）：1,000 則的資料夾搬到別的空間，收到的那台當時 5.5–6.0 秒、10,201 個語句；2026-12-01 再量是 3.9 秒、3,122 個語句（每則約 3.1 個：跟著上層換空間的筆記不再算成新建，收進來的事件只拿一次鎖），`stampedInboxScale` 的上限是每則 4 個。搬動的那一列是一組，分段也分不開，仍是一個交易。
- **跟著樹換空間的筆記沒有通知**：回報在 `followedSpaces`（誰的筆記因為上層搬走而換了空間、能讀到它的人跟著變），沒有人讀；給 2b-2b／畫面。被留下的空間刪除（`keptSpaces`）一樣。
- **寫下的空間這台沒有**：推導用預設空間（每台相同）；沒有產品路徑做得出來（空間的列從不刪），所以沒有測試。
- **4.9 在丟進垃圾桶的父層底下**：資料庫只回報永久刪除的父層（上面 4.9）；父層在垃圾桶裡、晚到的子筆記仍是活的，打開父層的人看不到它，讀取（清單、樹、搜尋）把它當普通筆記。模擬器裡的檢視（跟著最近的已刪除祖先）要接到 `orphansOf` 與讀取。
- **被扣下的不只別人的個人空間**（I5，下面「讀者範圍外的寫入」）：別人的個人列（`node_positions`、`actor_module_settings`、RSS、外部行事曆的列）與擁有者不是成員的已刪除空間，讀者永遠讀不到，`upTo` 會一直停在它們之前。裝置自己寫的列，之後離開了擁有者的範圍（搬進擁有者不是成員的空間），永遠送不到中心，現在還會讓中心給它的 `have` 停住。要「已知缺口」或分範圍的 `have`。
- **永久刪除底下有筆記的標籤**：標籤那一列已經不在，`content_nodes_at_top(OLD.parent_id)` 讀不到它是標籤，觸發器 4 把那些筆記當成「從不是頂層變成頂層」，多蓋一筆 `space`（值不變），走 `sync_stamp_put_over`，清掉 `space` 的其他頭。產品沒有路徑把筆記放在標籤底下（`services/parentKind.ts`），沒有修（PR #1907 第 2 輪第 5 點）。
- **碰到「很多筆記曾從它搬出去」的那一則，每包都多讀那些筆記**：`effectiveSubtree` 的候選查詢讀出獲勝的 `parent` 寫入 `meta.from` 指向邊界上任一則的每一則（加上它們的祖先），多半不是被切環放回來的，載入後丟掉。量過（PostgreSQL 16）：一則收件匣曾有 1,000 則筆記搬出去，改它的標題的一包在收到的那台 49 毫秒、32 個語句、讀回約 2,000 列。要省：候選只取在環上的（要先知道哪些在環上），或把「被切環放回」記成自己的索引（第 2 輪第 6 點）。
- **推導只寫受影響的筆記，不寫它們的祖先**：一則頂層筆記存下的 `space_id` 只有在「寫下的空間這台沒有、之後才有」時會舊掉（推導用了預設空間，空間那一列後來才到，沒有東西讓它重推），之後它底下的筆記的一包會在延遲檢查失敗。到不了：讀者能讀一則筆記，就是它是那則筆記所在空間的成員，空間那一列在同一個範圍、同一包裡先寫（`UNIT_SOURCES` 父表先）；快照也一樣；空間的列從不刪。本機寫入讓頂層筆記的 `space_id` 一直等於寫下的（觸發器 2）。所以沒有釘測試（第 2 輪第 7 點）。
- **4.9 的 `seen` 只能決定通知誰**：刪除帶的 `seen` 是刪的人握有「被刪那一列」的進度，網路不按順序到時會說得比實際多；通知可能因此少發，沒有修。

- **範圍同步的包不能沿用「筆記不在就是刪了」**（`rowsThatGo`、migration 215 第 2c 節）：收件那台沒有那則筆記可能只是不在範圍內；那一批要決定跟著筆記走的列怎麼辦（上面「跟著筆記走的列」），也要重看「沒有那一列的欄位跟著 `*`」：不在範圍內的列被丟掉的欄位寫入，等那一列進入範圍時要由握有它的一台整列帶來。
- **一包在一個交易裡收**（第 5 項的後半）：收件檢查是每張表、每一段一個語句（`checkReceived` 的 `columnProblems` 與 `carriedValuesDiffer`；一段至多 4 MB 的 UTF-8 JSON，所以語句數隨包的位元組長，每個語句的大小不隨包長）。`applyChangeBundle` 仍是一包一個交易；傳輸提案第 6 批加了另一條路 `receiveChangeBundle`（`spine/stampedInbox.ts`、`sync_inbox`）：頁先存進收件匣，計畫時把每一段的列用同一套檢查查過（`checkMergedRows`），再一段一個交易收（每段至多 100 列或 1 MB，或一個不能分的組），沒被拒的包，結果和一次收完逐位元相同（`stampedInbox.integration.test.ts`；筆記以同一個 id 重建時的重送也是：分段收把每一段重建的筆記記在收件匣，收尾時才重送一次，和一次收完同一個時候）。量到的時間與語句數在 `stampedInboxScale.integration.test.ts` 印出；2026-12-01 在 PGlite 上，5,000 則新筆記一次收 71 秒、125,288 個語句，分段後最大的一段 1,560 個語句、最久約 1.1 秒；加試跑之前的 PGlite 表在傳輸提案第 2.10 節，業主在真 Postgres 上量的在 PR 說明。剩下的：讀的一端仍是一個快照、沒有分；一組比上限大（一棵要換空間的子樹、交接 slug 的筆記）仍是一個交易。
- **分段收時，試跑也看不到的拒絕會留下前面的段**（傳輸提案第 6 批，PR #1987 第 1 輪審查第 1 點；做了選項 A；信任界線 2026-11-24 放寬，見下）：第一段寫入之前，每一段先單獨試跑一次再回滾（`rehearseSegments`：合併、寫的時候的每一項檢查、4a 的衍生都跑，試跑之後資料庫與 outbox 逐列相同）；不倚靠前面一段的段在試跑被拒，整包就在那裡被拒，什麼都不留，和一次收完相同（唯一鍵、衍生失敗各一則）。倚靠前面一段（指到前面一段才建出、刪掉或搬動的列，`planWithLeans`）的段，試跑的拒絕不算數（它指到的還不在），整包照收，不誤拒（有一則）。試跑之後仍會「前面幾段留下」的，只有這四種，各一則測試釘住現況（`stampedInbox.integration.test.ts`）：
  1. **跨段才出現的拒絕**：兩段單獨都過，前面一段寫進的列讓後面一段被拒，例如兩則新筆記分在兩段，撞同一個沒宣告的唯一鍵。誠實、同版本的來源做不出這種包（它自己的資料庫就會拒第二列）；版本不同或資料庫被改過的來源才會。
  2. **倚靠前面一段、自己也真的會被拒的段**：試跑沒有結論，真收時被拒；前面一段（例如它的新父層）留下。誠實的來源同上。
  3. **試跑之後、那一段之前，這台變了**（試跑和真收之間的窗很長：5,000 則新筆記約 85 秒）：
     - 能讓一段被拒的，是這台和包裡的一列撞到同一個唯一鍵、或同一個標記。帶走的表上的唯一鍵，每一個都要有主人（守門 `bundleUniqueKeysOwned.integration.test.ts`：列的鍵、宣告的自然鍵 `naturalKeys`，或寫了理由的清單）：宣告的自然鍵（先建的留下）、由內容算出 id 的列（指標 `note_pointers` 的 id 由父層與目標算出，兩台做出同一列，是同一個單位的兩個頭）、slug（`settleSlugs`）都不會讓一段被拒：測試「the same pointer and a note of the same title saved here through the API while the bundle is taken」在窗裡經 API 存同一個指標與同標題的筆記，整包照收、兩台交換後相同。`spaces` 的「一個預設空間」「一人一個個人空間」兩個唯一鍵沒有宣告，但 API 不會在窗裡建出第二個。
     - **誠實、同版本的節點會遇到的：同名的標籤**（PR #1987 第 3 輪第 1 點）。活著的標籤在同一個上層底下不能同名（`content_nodes_class_tag_workspace_parent_title_uq`），標籤的 id 是隨機的，合併沒有規則處理兩個同名的標籤，所以這個唯一鍵沒有主人（守門的清單寫明）。條件：這台的人在試跑之後、帶著寄件那台同名標籤的那一段之前，經 API 在同一個上層建了同名的標籤（5,000 則的包，窗約 85 秒；一個人在兩台各建同名標籤，在任何交換之前就會撞，見下一條「接上傳輸前必須完成」）。結果：那一段被拒（`bundle_unique_clash`），前面的段留下，(i)–(iv) 照樣成立（測試「made here through the API while the bundle is taken」）；寄件那台把它的標籤改名之後，下一包照收。
     - 其他會被拒的：還原過的副本留下同一個編號、不同內容的標記（`bundle_stamp_clash`；測試「rolls that segment back…」用 SQL 種下這樣的標記），以及之後新加卻沒宣告的唯一鍵（`bundle_unique_clash`；測試用 SQL 建一個這樣的索引；守門擋住新加的）。誠實、同版本、沒有被還原的節點不會遇到；遇到時 (i)–(iv) 照樣成立。
  4. **沒有代碼的失敗用完次數**（連線、鎖、資料庫錯誤）：計時器每五分鐘重試一次，第五次之後放棄（`inbox_attempts_spent`），前面的段留下。這段時間（最多約 20–25 分鐘）收件匣不空，別台送包或要包都得到 `peer_busy`；使用者看到的是提案第 5.1 節的「收到一半」（「正在收……（第 3 段，共 8 段）。可以照常使用。」），這台自己的存檔照常。放棄之後，下一包照常收（測試「after five failures…」）。
  四種留下的狀態都測過 (i)–(iv)（`expectLeftAsASmallerBundle`；第 3 種是同名標籤那一則，第 4 種是「after five failures…」）：(i) 等於只含已收的那幾段的一個合法較小的包一次收完（比複製的狀態，也比這台自己的列 `nodeLocalOf`，連握有寄件那台到哪裡 `have` 也比：較小的包的 `upTo` 停在包的 `base`；只除了時鐘，這台計畫時已跟上整包最高的讀數，時鐘只往前；同名標籤那一則另除去這台自己建的那一列與它的標記）；(ii) `have` 不推進，同一包再送一次一樣被拒、不多收；(iii) 這台記下結果（代碼與「收了一部分」），呼叫的一方收到 `bundle_refused_in_part`，不是「都沒有收下」；畫面的用字走前端的 `serverSentences`（中英兩種，提案第 5.1 節「收了一部分」）；(iv) 這台自己的寫入、它送給別台的包、以及寄件那台改掉被拒的內容之後的下一包都照常。試跑不碰記憶體裡的快取：合併與衍生快取的只有資料庫的結構（欄位、外鍵、CHECK、表在不在），標記的設定是交易內的，回滾就沒了。一次收完是什麼都不留；分段收時[信任界線](../../../../../docs/decisions/sync-trust-line.md)允許留下「各自通過全部檢查的段」，條件就是上面的 (i)–(iv)（擁有者 2026-11-24 同意）。
- **大量刪除仍比 main 慢**（後續，第五輪第 6 點與第六輪第 6 點）：跟著筆記消失的錨點、段落列、單位不寫墓碑，連同它們的標記一起清掉（下面「跟著筆記走的列」），每一列不再各呼叫一次觸發器（語句層級）。刪一個 2,000 則筆記、每則 20 個錨點與 20 個段落列的空間（`anchorBulkCost`），寫的列＝main 的＋那些列原本的標記（82,500，刪掉）＋每則筆記的單位一列（斷言），時間見 PR 說明「測試結果」（和 main 比的倍數在那裡，只有一個數）。產品的寫入有 15 s 的 `statement_timeout`（`PG_STATEMENT_TIMEOUT_MS`），`purgeSpaceDeleted` 是一個語句：大到碰得到的空間要分批刪，這是後續（沒做）。
- **一則筆記的錨點數沒有上限**：找不到的錨點永遠不刪，寫入端也沒有上限，所以收件端無從定一個（審查第 6 點；沒做）。
- **兩台同時替同一個新段落各鑄錨點**：兩個錨點、兩列、兩個任務；下一次存檔依錨點的建立時間（鑄造那台的牆上時鐘）留一個、藏另一列、把它的任務丟進垃圾桶（`anchorsReplicated`「9」釘住）。規則（提議）：兩個有效錨點落在同一段時合成一個，任務與卡跟著留下的那個。 **第 1 批沒做**：那條規則要先決定被合掉的那一個任務自己的修改（到期日、完成、複習卡的進度）怎麼辦，每一種選擇都是產品的行為，不是合併的機制；今天的結果每台相同（下一次存檔的寫入內容相同、標記不同，不算衝突），所以照舊釘住，等業主選。 **已決定 (a)，2026-11-22**（業主）：留下的那個任務吸收另一個的欄位，逐單位取較新的，複習卡的進度同一條規則；另一批做（需要 4c 的「任務為準」），在那之前照舊釘住。
- **外鍵清空的欄位，被指的那一列之後以同一個 id 再建**（第十輪第 4 點）——**標記的一半已做，筆記 `parent` 的值還沒做（需要業主決定）**：migration 243 起留著的 id 存在 `*` 上、不另建複本，兩台的標記相同（issue #2157）；`task`、`detached`、專注紀錄的任務、訂閱的 `auto_tag`／`default_parent`、空間的 `owner` 照 #1974 第 2 項（甲）補回（合併、快照、本機建立都經 `sync_restore_kept_ids`）。`parent` 沒有補回：本機重建一則筆記（例如重開同一天的日記）時把留著它 id 的子筆記放回它底下，等於把子筆記連同子樹搬進那則筆記的空間；搬過去若撞到同名的筆記，子筆記的網址（slug）會因為別人的一次建立而改變，和「已發布的網址只因自己那則筆記的寫入而改變」（2026-11-23）衝突；只做合併那條路又是半條規則（見下面）。所以 `anchorsReplicated`「round 10, 4」照舊釘住，K 在兩台的位置不同；「round 10, 4 (stamps)」兩則（兩台、三台）自己的斷言（標記相同）現在成立，仍是 `it.fails`，因為它們的結尾找到同一個值的差別（B 的欄位在 P 回來後仍是空的，整份重送時合併才把 K 放回 P 底下）；「what differs today」那一則與它的 `ENDING_FAILS` 拿掉。原本的描述：B 離線在筆記 P 下建 K；A 永久刪除 P，送到 B（K 的父層清空，標記留著 P 的 id）；A 以同一個 id 再建 P（日記的 id 由日期算出）；K 這時才到 A，A 把 K 建在 P 下。K 在 A 在 P 下、在 B 在最上層，永遠如此（`anchorsReplicated`「round 10, 4」，`it.fails`）。標記也不同（之前這裡寫「兩台標記相同」，不對；三台隨機測試的種子 989453 找到）：B 的 K 在 P 不在時被連鎖清空，留著 `parent` 的一列標記（帶著 P 的 id，`sync_keep_emptied_id`）；A 在 P 回來後才建 K，欄位放得下 P，跟著建立的欄位不留標記列。那一列存不存，取決於存下 K 的單位時 P 在不在：到達的順序（`anchorsReplicated`「round 10, 4 (stamps)」，一則斷言今天的差別、一則 `it.fails`）。三台的版本也釘住（`anchorsReplicated`「round 10, 4 (stamps, three nodes)」，`it.fails`；issue #2084，PR #2043 分支上的種子 304781）：兩台永久刪除 P、第三台重建，先收到 K 的兩台都留著標記列，之後由合併收到新的 P 也不丟；三台隨機測試碰到這一類就紅，等業主決定。同一個方向修。方向：欄位跟著這台握有的頭與列走，之後建出的列把標記留著 id 的欄位補上。`task`／`detached` 是同一類（方向相反）；`spaces.owner` 指的 `actors` 不跟著包走，「不在」可能只是「還沒到」，也是這一類。 **第 1 批沒做，照舊釘住**：會收斂的規則是「欄位＝勝出的值，那一列在這台時；不在時是 NULL」，所以那一列以同一個 id 出現的每一條路都要把留著它 id 的欄位補上：合併建列做得到（之後推導空間）；但這台**自己**再建（收過永久刪除的那台又打開同一天的日記）時，補 `parent` 等於在一次普通的存檔裡把那則子筆記連同整棵子樹搬進新父層的空間，只做合併那條路就是半條規則（再建的那台不補、收的那台補：又不同）。反方向「清空了就一直空」也不收斂：第四台握有舊的 P 底下的 K、從沒收到刪除，它把 K 送出時帶的是 P，收到的那台有新的 P 就建在 P 下，留著空的那台不動。 業主會碰到的樣子（PR #1940 第 1 輪 C）：一個人、伺服器加桌面版時很少見——離線的桌面版在日記底下建了筆記、伺服器上那天的日記被永久刪除、桌面版同步之前又重開同一天——結果是那則筆記在兩台的位置不同（一台在日記底下、一台在最上層），不丟資料，手動搬一次就一致。
  **issue #1974 第 2 項：需要業主決定，沒做。** 試做了合併那一條路（合併建出一則筆記時，這台留著那個 id 的欄位單位再存一次：欄位拿回 id、不再需要的標記列刪掉，空間跟著樹重推）：「round 10, 4」與「round 10, 4 (stamps)」兩則釘住的測試都變綠；但另一個順序——K 先到 A（A 已經永久刪除 P，K 在最上層、標記留著 P），B 收到刪除後**自己**以同一個 id 重開 P——在只做合併那條路時，A 收到 B 的 P 會把 K 補回 P 底下、B 不補：從「兩台都在最上層」變成「兩台不同」。所以要先決定本機重建那條路：(甲) 本機建立一則筆記時也補（不蓋標記、子樹跟著搬進那則筆記的空間；重開某天的日記會把別台在它底下建的筆記帶回來），(乙) 本機重建時把補回當成一筆系統寫入（蓋標記、跟著交換走；有衝突的單位會被拒，見「系統寫入不解決衝突」），(丙) 維持現狀（兩條路都不補，這一項照舊釘住）。詳細見 PR 說明。
- **欄位有自己的標記列時，和勝出值相同的建立值被丟掉，讀回來就少一個頭**（issue #2040，三台隨機測試種子 287650）— **已做**：`storeUnit` 把「和勝出值說的一樣的建立值」當成會從建立讀回來而不存，但 `readUnit`、`dbRows.ts` `fieldUnitsOf` 與算本機寫入 `saw` 的標記觸發器，只在欄位**沒有**標記列時才讀建立。所以那個建立值在一台是頭、在另一台消失，那一台下一筆寫入的 `saw` 不說看過它（連自己的建立都沒有），握有它的那台就永遠留成衝突。規則：`readUnit` 讀回 `storeUnit(u)` 存的就是 `u`；建立值只在整個欄位都從建立讀（沒有標記列）時不存，旁邊有標記列就存成頭。決定性測試：`stampedRecreatedOverDroppedWrite`「restored on A and on C without the delete for good, made again on B, trashed on B」。單機不受影響：只有合併會存別台的頭。
- **重建的列的建立值勝出、旁邊有別台沒看過刪除的寫入時，資料庫的合併和純記憶體的不同**（issue #2129，`stampedRows` 新種子 1162341960、897591849、1769478350）— **已做，錯的是測試的模型**：資料庫一直把這種欄位整個存下（勝出的建立值一列標記、別台的寫入一個頭；兩台 PGlite 的情境 `stampedRecreatedOverDroppedWrite`「a row made again over a field write the deleter had not seen」在修之前就綠），`stampedRows.test.ts` 另寫的「資料庫存了什麼」只存輸掉的建立值，把勝出的丟了。規則：哪些欄位什麼都不存、從建立讀只有一份，`rows.ts` `heldOnlyByCreation`（每個頭都是建立值、而且和勝出的值相同），`storeUnit` 與測試都照它；測試也比每一邊**單獨**讀回來的結果，不再只比合併後的（另一邊的合併會把少掉的補回來：固定種子 1..60 的第 27 個就是這樣被蓋過）。
- **永久刪除後以同一個 id 再建，對上另一台已被結掉的 `deleted` 頭，兩台的頭不同**（PR #1940 第 1 輪 CI 補充，#1937 的 CI 以種子 416864270 找到）— **已做**（issue #2019）：A、B 各自把 X 取消丟進垃圾桶；A 再丟進垃圾桶、永久刪除、以同一個 id 建回；B 一直握著活的 X、沒看過刪除，收到 A 的新 X 時把 X 再送一次，B 的那個頭跟著整列到 A。`stampedBundlePlanted`「a note purged and made again under its id on A, after A and B each undid its trash」的 `it.fails` 翻成 `it`。
- **收過別台時鐘超前的標記之後，白板的 5 秒連續視窗可能被拉長到那段超前量**（PR #1994 最後確認，記著、不修）：改了單位的寫入，`updated_at` 存的是標記的時鐘（混合邏輯時鐘，最多超前 10 分鐘）；收過一筆超前的標記後，本機的標記時鐘跟著超前，`boardWrites.ts` 拿它和資料庫的 now() 比，連續的卡片搬動在那段超前內會併成一筆歷史。傳輸還沒接上，今天碰不到。
- **一個移動 `updated_at`、卻沒改任何單位的寫入，筆記以外的五張表：已做（甲，issue #2020）**：屬性、卡片位置、段落列、功能引用、個人的模組設定的 `updated_at` 是**每台自己的衍生值**（`spine/snapshotTables.ts` `DERIVED_PER_NODE_COLUMNS`，唯一的清單），規則在上面「衍生的欄位」。決定性情境：`updatedAtFollowsStamps`「T2」（收的那台留著自己的值、其他都相同；負向對照：清單空著就紅、把複製的欄位放上清單被拒）；段落列的 `hidden_at` 與錨點的 `moved_*`：「T2, hidden_at」（A 刪掉第二段、交換後相同；負向對照：清單空著就紅、一台藏一台顯示就紅、`hidden_at` 整欄不比時那個差別會被放過）。
- **同一類的缺口在筆記上，還沒做（需要業主決定）**（issue #2020 推導清單時找到）：白板 PATCH 不帶標題（`services/canvasNodes.ts` `updateCanvas`）、搬卡片時碰白板筆記（`services/boardWrites.ts`）、改功能引用時碰標籤（`services/functionRefs.ts` `touchTag`）只把筆記的 `updated_at` 移到 now()，沒有標記，收的那台留著舊值。筆記的時間有人看（白板清單的順序、「最近修改」、匯出、網站），沒有別的時間可以改讀，所以不能照甲宣告為衍生。要選：(乙) 這三種寫入蓋一筆會傳的標記（例如筆記的一個不算內容的單位）；(丙) 它們不再移動筆記的 `updated_at`（單機的行為改變：白板清單不再因為搬卡片而排到前面）。決定性情境：`updatedAtFollowsStamps`「a note touched without a unit」（一則斷言今天的差別、一則 `it.fails`）。
- **筆記以外的帶標記的表，`updated_at` 不是標記的函式**（PR #1940 CI 補充，種子 142069）— **已做**（migration 232，issue #1974 第 1 項）。規則（和筆記同一條，寫在上面「列層的新規則」的「`updated_at` 是標記的函式」）：有 `updated_at` 的帶標記的表（筆記、屬性、卡片位置、段落列、功能引用、個人的模組設定），值＝那一列**算數的**標記（其他的頭也算、它的 JSON 欄位的鍵也算；`*`、`sort`、起始標記、`meta.quiet` 不算）裡最新的牆上時間；沒有算數的標記時是那一列原本的值（建立時的值，快照與包當作欄位帶著）。寫的那台由觸發器、收的那台在寫回一個帶來新的算數寫入的單位之後，呼叫同一個資料庫函式（`sync_touch_row_updated_at`）。
  和提案文字不同的地方：筆記的寫入者用 `withQuietStamps` 說「這次不算」；這五張表不必改任何寫入者——**一個語句改了單位、卻沒有動 `updated_at`，它寫的那些標記就是 quiet**（觸發器在標記上註明，跟著寫入走），所以本機每一次寫入照舊保留或移動 `updated_at`（只是改了單位、移動這一欄時存的是標記的時鐘、毫秒，不是資料庫的 now()、微秒；一個移動這一欄卻沒改任何單位的語句照它寫的存，和 main 相同），收的那台照同一個記號做。沒改單位卻移動這一欄的寫入不跟著走，是這一項留下的缺口（上一條）。已有的列不改寫：下一次算數的寫入才換成新的值；傳輸還沒接上，沒有兩台握有不同的舊值，所以不需要重送，形狀不變（`meta.quiet` 本來就跟著標記走）。決定性情境：`snapshotBrought`「updated_at of an attribute」（建立、寫回、不動 `updated_at` 的寫入、整份重送都相同）；P2、P3 不再把這一欄當已知的差異。
- **起始（genesis）標記的列，任務跟著建立走，筆記與任務都永久刪除**（第十輪第 5 點）：資料庫先清空任務再刪列的那一台，`sync_keep_emptied_id` 加一列任務的標記（起始建立的複本，留著任務 id）；先刪列的那一台沒有。起始標記不會在任何 `have` 之上，交換不送；整份重送才送，收的一方存下來，兩台不同（`anchorsReplicated`「round 10, 5」，`it.fails`）。今天正式伺服器上每一列都是起始標記；傳輸那一批要定：起始的列不加這一列，或整份重送不帶起始標記。
- **215 之前各台各自衍生的錨點與段落列**：起始標記假設每台握有相同的列；今天只有快照加入（兩台的列來自同一份），沒有影響。已經各自衍生過的兩台要對齊，傳輸那一批要先定做法。
- **包的大小**：一次內文寫入帶一則筆記的一個錨點單位：50 個錨點 16.0 KB（gzip 2.7 KB）、200 個 61.9 KB（gzip 9.1 KB），未壓縮時一個錨點約 0.3 KB；快照與包都不壓縮。壓縮或不重複帶文字，傳輸那一批決定。
- **第 5 批（migration 235–237）留下的**（自己的裝置之間的交換第 5 批；三則以上同時被搬或還原進一個空間的 slug 這一項已關掉，見下面「slug」）：
  - **加入時由中心呼叫 A6**（`spine/carriedTables.ts` `assertTablesCarried`）：快照帶的每張表要嘛修改包帶、要嘛宣告為衍生，而且這台資料庫每個帶走的標籤都有建立時的標記觸發器，不成立回 409 `peer_assumption_tables`（帶 `tables`、`labels`）。中心在業主確認加入之前與給裝置快照之前呼叫它（`services/peerAdmission.ts` `assertJoinable`）；第 9 批的交換也要在每一次交換之前呼叫。兩個反向對照與「還沒跟著走」的清單（`NOT_CARRIED_YET`，只准減少，今天是空的）在 `test/peerAssumptionTables.integration.test.ts`；`rss_seen` 跟著走之後（migration 253）它成立，不因它拒收。
  - ~~`rss_seen` 還不跟著走~~：**已做**（migration 253，鍵改成（訂閱, 人, guid），見上面第 2b-2a 批那一段）。還沒做：空間的「共用已讀」（`shared_seen`，寫在文章列的 `seen_at`，不跟著走），另開一批。
  - **有寫入者、卻不是單位也不是衍生的欄位**（N11 的守門找到的，`test/carriedColumns.integration.test.ts` 的 `NOT_A_UNIT_YET`，只准減少）：工作區的首頁 `workspaces.home_node_id`（在一台改了首頁，另一台不變）；擁有者 `workspaces.owner_actor_id`（第一階段只有擁有者自己的裝置交換，轉移需要另一個成員，所以交換期間不會變；有其他成員之前要成為單位）；保留標籤的認領 `content_nodes.reserved_key`（每台讀網站設定時用同一條規則自己認領，但認領本身不跟著走）。各自要成為單位或寫明為衍生，傳輸接上之前定。
  - **之後再加的標籤的「整份對齊」**（提案 §2.11 後半）：沒做。這一批的七張表與 `rss_seen`（migration 253）都在第一台加入之前接上（預設那條路），所以用不到；之後的表若在有裝置加入之後才接上，要先做它。
  - **個人偏好的「只往前」在兩台之間不成立**：`services/actorPrefs.ts` 的 forward 鍵（同一天的「收工」）在一台裡不會往回走；兩台各寫時合併只看標記（較晚的寫入勝），較晚寫入的值可能比較舊。要的是跨欄規則（`order_key` 較大的勝），像 `rules/` 的其他檢視；沒做。
  - **同一個人兩筆專注同時進行時（兩台各開一筆），讀取與結束都還沒照 4.4**（PR #1992 第 2 輪第 5 點）：兩筆都留（`rules/focus.ts` 的規則：較早的一筆算在下一筆開始時結束），但 `modules/tasks/focus.ts` 沒有照它做，後果是：(1) 讀取（`focusOfDay`）把較晚的一筆當成「進行中」，較早的一筆在當天清單裡顯示沒有結束；(2) 在那之前 `startFocus` 一律回 409 `focus_running`，人開不了新的一筆；(3) 人結束較晚那筆之後，`focusOfDay` 把較早那筆當成「進行中」重新顯示出來；(4) 人再結束那筆時，`endFocus` 用「現在」或 24 小時上限當結束時間，寫下一筆錯的長度（4.4 說它在下一筆開始時結束），帶 `to_diary` 時還會把這個錯的長度寫進日記。傳輸接上前要在讀取與 `endFocus` 照 4.4 結束較早那筆（並加測試）。
  - **裝置加入之後中心新增了人**（PR #1992 第 2 輪第 6 點）：包到不了 `actors_sync_spaces`：裝置對包裡中心新增的人整包拒收（`bundle_actor_not_allowed`，`spine/actorsInBundles.ts`：經由包只建得出 AI 助手），而那一列在裝置握有它之前每一包都帶著，所以之後每一次交換與整份重送都一樣被拒，裝置從此收不到中心的任何修改（`snapshotTablesTravel.integration`「a device refuses a person」用改過的包測拒收）。所以之後的 A2（`peer_assumption_members`，#1975／第 8 批）必須在交換之前就擋下「加入之後中心新增過人」這一種情形；A2 一放寬而沒有先做這件事，交換就會永久卡住。真的要讓第二個人經由包到另一台時，`actors_sync_spaces`（新增人的觸發器）在收包時也會替他建個人空間與成員列，之後包帶來的同一列（同一個衍生 id）撞主鍵，也要讓它在收包時讓開。
  - **AI 建議的決定**（PR #1992 第 1 輪第 6 點；業主 2026-11-23 決定：已接受是終點）：**已關**。決定是兩個單位——寫入給的決定（`written_status` 等）與接受（`accepted`，只由接受的那筆寫入寫一次）；大家讀的狀態在有接受時就是「已接受」，否則是寫入給的決定（migration 236 `ai_edit_suggestion_items_settle`，收包時由 `expand` 對包碰到的項目算）。一台接受、另一台之後拒絕，或反過來，兩台都是「已接受」，接受的人與時間是接受那筆的，文字只在筆記裡一次（`snapshotTablesTravel.integration` 的兩則）。
  - **複習進度後寫贏**：兩台各評一次分，排程是較晚那次的，另一次只留成頭（`snapshotTablesTravel.integration`「a card graded on both nodes」斷言今天的結果）；人看不到那個頭。
  - **臨時工作階段的列**（偏好、複習進度、專注紀錄；PR #1992 第 2 輪第 7 點）：**已關**。這三張表上，人是臨時工作階段的列從不蓋標記（標記觸發器的 WHEN，`sync_actor_is_session`，migration 236；起始標記讀同一個 WHEN），所以修改包裡找不到工作階段的 id（信任界線第二層），刪掉也沒有墓碑（`snapshotTablesTravel.integration`「a temporary session's own rows」）。快照照舊只帶讀的那個人自己的列（`{person:…}`）。
  - **把握有名字的筆記換上層**（PR #1992 第 1 輪第 4 點；業主 2026-11-23 決定）：**已關**。宣稱不算位置，同一個空間裡換上層不放掉名字；只有離開空間、刪除或改名才放掉（`receivedDerivation.integration`「the note that holds a name is moved under another note」，兩台）。
  - **收包時人與 AI 助手只收中心寫的**（`spine/actorsInBundles.ts`）：中心只收自己寫的（整份重送），不收別台寫的；「自己」含它從備份還原、換號之前的每一個舊編號（`sync_origins` 的 `self-restore`；PR #1992 第 2 輪第 1 點，`snapshotTablesTravel.integration`「renewed after a restore」）；裝置收它信任的寄件者帶來的（那些都經過中心，中心擋掉別台寫的）；經由包只建得出沒有登入連結的 AI 助手，人不行；已有的列種類與登入連結不會被改。成員列（`space_members`）的權限沒有另外的收件檢查（2b-2a 起就是如此，不是這一批新增的）。
  - **人與 AI 助手的收件檢查在每一條收包的路上**（PR #1992 第 3 輪必須改；#1987 做了）：`assertActorsFromTheCentre`（`spine/actorsInBundles.ts`）在 `stampedImport.ts` `checkBundleAgainstNode` 裡呼叫，寫任何東西之前、對整包：一次收完（`applyChangeBundle`）與分段收（`receiveChangeBundle` 計畫時、第一段之前）走同一處；分段收在每一段的交易裡再對那一段的列查一次（計畫與那一段之間這台的 `actors` 可能變了；沒有 `actors` 列的段不花成本）。分段收的拒收測試：`stampedInbox.integration.test.ts`「the main server refuses, before any segment, a person with a sign-in link a device wrote」。`actors` 在列鍵以外的三個唯一鍵都不是包要處理的自然鍵，理由寫在 `dbUnits.ts` 的 `actors` 一列，唯一鍵的守門（`bundleUniqueKeysOwned.integration.test.ts`）也逐一寫了：`actors_workspace_id_external_id_key`（登入連結只由這台設，包不帶也不改：`ownColumns`、收件檢查）、`actors_pending_invite_email_uq` 與 `actors_invite_token_hash_uq`（邀請是這台自己的，`exclude`，從不帶）。
  - **中心刪掉一個人**（PR #1992 第 3 輪應該改第 6 點；產品路徑 `DELETE /api/actors/:id` → `removeActor`）：那個人在裝置的擁有者讀不到的空間（他的個人空間、只有他在的空間）裡的成員列，墓碑照「不在表裡的列，標記照送」（`spine/stampedBundle.ts`）送到裝置；裝置於是握有指到它沒有的空間的標記（空間 id 與「這個人曾是成員」），中心以擁有者範圍看的狀態沒有它們，兩台不同。釘成 `it.fails`（`snapshotTablesTravel.integration`「actors, NOT SETTLED (membership tombstones of spaces the reader cannot read reach it)」）。和範圍同步的「讀者範圍外、已不在的列的標記不送」是同一條規則，那一批要定。
  - **兩種送達順序下 `review_states` 的 `*` 只在一台**（公開 CI 真 Postgres 看到兩次；issue #2075）：**已解釋，不是合併的缺口**。隨機寫入在別人才能讀的空間的筆記上替業主評了一張卡；給業主的包照規則扣下那一列與它的標記（`upTo` 停在它前面），而比對「業主範圍內相同的標記」只排除鍵裡帶著範圍外 id 的標記，複習卡的 id 由卡與人算出，鍵裡沒有筆記 id，所以被當成差別。比對改成也排除每一列範圍外的列的標記（`helpers/stampedWorld.ts` `outOfScopeIds`，照 `snapshotTables.json` 每張表的範圍）；決定性測試 `snapshotTablesTravel.integration`「a card on a note of a space the owner cannot read is withheld…」。只在檔案的某一種測試順序出現，是因為隨機寫入的種類輪到哪一種跟著檔案裡先跑的測試走（`ROW_TURNS`）。
  - **收到這一批的表時這台寫的事件**（4b 的 `services/receivedEvents.ts` `RECEIVED_EVENTS`）：收到的 AI 建議寫 `AI_SUGGESTION_CREATED`（「歷史」照本機建議一樣列出它；收件匣照 4b 的規則不再列別台的 AI 修改，那則建議在筆記的建議列看得到），段落連結的對應寫 `BLOCK_ANCHOR_LINKED`（筆記跟著重送）——兩者各有一則測試（`receivedDerivation.integration` batch 4b 一節）；偏好、複習進度、專注紀錄、人與 AI 助手、建議的決定不經 `/api/sync`，不寫事件，所以這台的「歷史」不列別台做的這幾種動作（寫的那台自己的 `FOCUS_*`、`ACTOR_*`、`AI_SUGGESTION_ACCEPTED`／`REJECTED` 留在那台）。
  - **給讓位的筆記的名字撞上另一則的 slug**（`content_nodes_settle_slugs`）：`名字-<id 前八碼>` 已被同一個空間另一則筆記用掉時（只有把標題取成那串字才會），改用整個 id；整個 id 也被用掉時是 `bundle_unique_clash`。
- **內文寫出的值撞上另一台的 `derived` 預設列：`bundle_unique_clash`**（PR #1941 最後審查）：一台握有某個（筆記、鍵）的 `derived` 列（欄位預設、`_block_autotag`：不是單位；匯入的 `_import_*` 從 migration 251 起是單位，來源 `import`），另一台的內文把同一個鍵寫成 `markdown`（migration 223 起是單位）；帶過來的列撞 `(node_id, key)` 唯一鍵，整包被拒。`ui` 的值在 main 上已有同一類；223 把它擴大到內文寫出的值。要定的是「單位的列進來時，同一鍵不是單位的列怎麼辦」（讓位、合併或保留）。
- **`bundle_derivation_failed` 把程式錯誤也變成永久拒收**（4a 批，PR #1941）：收尾的每一步把「每次重送都一樣」的失敗包成有代碼的拒絕（`spine/receivedDerivation.ts` `deriving`），一個衍生的程式錯誤因此讓同一包每次都被拒、兩台的交換卡住。打開交換之前要有「這包卡在哪一步、哪幾則筆記」看得到的出口，修好程式之後能重試（拒收碼與訊息已經指名步驟與筆記）。
- **還原時保留了舊編號的節點不能交換**：`scripts/restore.sh --keep-node-id`（或桌面版「直接開啟現有資料」）把換不了號的備份照樣放回去時，資料庫的 `sync_restore_kept_node_id`（migration 224）有一列。
  規則：**這張表有列 ⇔ 這台現在的編號是還原時保留下來的、還沒重新加入**；之後一次成功的換號會清空它（`scripts/lib/renewNodeId.sql`），重新加入（交換那一批做）也要清。
  那台可能編出別台已經握有、內容不同的號碼；交換要在這張表有列時拒絕（見 [deploy.md「還原」](../../../../../docs/agents/deploy.md)）。今天沒有交換，所以沒有東西要擋。

### 筆記的空間跟著它的樹（migration 218）

`content_nodes.parent` 與 `space` 是兩個單位，資料庫卻要它們一起成立（延遲觸發器 `content_nodes_check_space`：筆記在父層、子層的空間）。逐欄合併做得出沒有人寫過的組合，整包在 COMMIT 失敗（原始的 23514），之後每一包帶同樣的標記：兩台永遠卡住（`mergeSpaceParent.integration.test.ts` 的 (a)(b)(c)）。合成一個單位救不了 (b)(c)：兩邊寫的是不同列。

| 欄 | 是什麼 | 誰寫 |
| --- | --- | --- |
| `written_space_id` | 人寫下的空間＝`space` 單位的值（只對頂層筆記有意義；在父層底下照樣存、照樣送，不拿來決定空間） | 本機寫入（觸發器 `content_nodes_derive_space`：頂層筆記的空間改變、筆記變成頂層時跟著 `space_id`）；合併寫回 |
| `space_id` | 筆記所在的空間＝頂層祖先的 `written_space_id`（套上 4.10 的切環；寫下的空間這台沒有就是預設空間）。**不是單位、不蓋章，合併從不把它當成標記的值讀**（#1853 的 `same-stamp-different-content` 就是把推導的欄當成標記的值） | 本機寫入（產品照舊把整棵子樹一起搬）；合併最後推導（`dbRows.ts` `deriveNoteSpaces`） |

- **只有寫下的改變才蓋 `space`**：搬整棵子樹只蓋根，子孫沒有標記（`updated_at` 也不動：它是自己寫入的函式）。
- **變成頂層的寫入蓋 `space`**（拖到最上層、父層被永久刪除：觸發器 `sync_stamp_space_with_root`），值是當下所在的空間；否則別台用的是建立時留下的舊頭。
- **頂層筆記換空間也蓋 `parent` 與 `sort`**（值不變，觸發器 `sync_stamp_parent_with_space`；「頂層」＝沒有父層或父層是標籤，`content_nodes_at_top`）：頂層筆記的空間與父層是同一個位置，別台沒看過這次搬動就把它拖到別處，兩筆寫入在 `parent` 競爭，輸的是衝突頭。只蓋 `space` 時，這次搬動會沒留下任何頭就失效（PR 說明的反例）。
  這兩筆標記放在既有的頭**旁邊**（`sync_stamp_put_beside`）：`saw` 是勝出那一筆的（加上它看過的；跟著建立的欄位則加上建立的每一個頭（握有者的再送除外，migration 240），和 `sync_stamp_put_over` 一樣）。`saw` 按來源計數（上面「同一個來源對同一個單位的寫入」），所以它也蓋住**勝出那一筆的來源較早的頭**；收到的每一台會把這些頭丟掉（`unit.ts` `covers`），寫的那台也在寫的時候丟掉同樣的那些，所以寫的與收的握有同一組頭，再收一次或整份重送都不改任何東西（PR #1907 第 2 輪第 2 點；第 1 輪的版本只留著它們，第二次搬空間後寫的那台與收的那台就不同了）。**代價**：勝出那一筆的來源自己較早輸掉的位置，在這次搬空間時算被看過——勝出的是這台自己較早的搬動時，就是這台自己輸掉的拖動。勝出那一筆沒有算到的來源的頭留著；勝出那一筆是別台的寫入、而它的 `saw` 已經算到這台時，這台較早的頭也一起走（第 3 輪第 6 點的測試：A 搬過、B 再搬，A 較早的拖動兩台都丟）。
- **合併的最後**：對包裡的筆記、因包而失去父層列的筆記、它們之間任何環上的筆記、以及它們底下的每一則（不在包裡的也算）推導空間。「底下」是**切環之後**的子女（`dbRows.ts` `effectiveSubtree`：存下的子女，加上獲勝的 `parent` 寫入的 `meta.from` 指向它、被切環放回它底下的筆記）；搬到別的空間（`services/spaces.ts` `moveToSpace` 與預覽）用同一個定義（`notesMovedWith`），所以搬的那台與收到的每一台是同一組筆記。先載入所有祖先；有環時讀每一則載入的筆記的父層寫入（`meta.from`）交給 `resolveMoveCycles`，切出來的舊父層不在就載入它與它的祖先再切一次，直到沒有缺的（`rules/space.ts` `cutParents` 的 `missing`）：答案只取決於複製的列，不取決於先載入了哪些。
  搬到別的空間時，「底下」是**搬動之後**的樹（`notesMovedWith` 的 `parentAfter`：根被拿出來，它所在的環也就打開了；第 2 輪第 1 點）。一則筆記被永久刪除時，它的墓碑（`*` 的刪除標記）的 `meta.space` 記下它當時顯示的空間（migration 218 第 8 節）。因此失去父層的筆記——父層欄被外鍵清空（留著的那個 id：它自己的 `parent` 標記上，或 `parent` 跟著建立時在它的 `*` 上，migration 243），或切環把它放回那一則底下——在最上層，**而且在那個空間**（`dbRows.ts` `orphanedInto`），不是當初替它寫下的空間：一則一直在父層底下的筆記，寫下的空間是舊的（祖先搬空間時不改它），用它會讓刪掉另一則筆記的副作用變成「這幾則換到它們沒待過的空間、誰讀得到變了」（第 3 輪第 1 點；第 2 輪的版本就是那樣）。收到的那台把被切環放回被刪那一則底下的筆記也當種子（`cutBackUnder`）；刪的那台什麼都不用重推：那些筆記本來就在被刪那一則的空間。別台離線時在被刪那一則底下建的筆記（晚到的子筆記）走同一條規則。墓碑沒有 `meta.space`（標籤、這台沒握有過的筆記）時，用筆記自己寫下的空間。換了空間的筆記先用暫時的 slug，再和包裡的筆記一起給 slug。推導造成的改變在本機記結構紀錄（標記是決定它的那筆寫入：頂層筆記的 `space`，或它的建立）、推進成員 epoch；都不複製。
- **切環只是檢視**：`parent_id` 照合併的結果存（環也照存）；環上的每一則都經由被切的那一則走到同一個頂層，所以延遲檢查（讀 `parent_id`）成立。合併從不把切環寫回去（寫回去就是沒有人做的寫入，各台會互相蓋）。讀取（樹、清單）還沒有接上切環。
- **一個定義**：本機寫入讓頂層筆記 `space_id = written_space_id`、子筆記跟父層同一個空間（`content_nodes_check_space` 在 COMMIT 檢查）；合併算出同時滿足兩者的那一個。模擬器（`mergeCrossFieldSim.test.ts`）用同一個函式（`cutParents`、`spacesOfTree`）。

### 空間的刪除：寫下的與顯示的（migration 218 第 6 節）

同一種拆法：`spaces.written_deleted_at` 是人寫下的刪除（`deleted` 單位），`deleted_at`（每個讀取用的）由檢視推導：寫下了刪除、而且裡面**沒有任何筆記**（活的或在垃圾桶裡的都算，標籤不算）才顯示為已刪除（migration 247）。
空間裡有筆記，一定是刪的人沒看過的寫入帶進來的（本機刪不掉有活著筆記的空間；垃圾桶裡有筆記時，刪空間要先選永久刪除或搬到個人空間；看過刪除的寫入也放不進去），所以空間照樣顯示、刪除留著（它的作者看得到），筆記離開之後刪除自己生效。
垃圾桶裡的筆記也算，是因為讀取只到得了活著的空間（`spine/spaceAccess.ts`）：空間顯示為已刪除時，裡面垃圾桶的筆記打不開、還原不了、也清除不了；照這條規則，空間會顯示，那則筆記在垃圾桶裡可以打開、還原、永久刪除，或再刪一次空間時一起處理（`spaceDeletionView.integration.test.ts`「27」）。
一個定義 `spaces_show_deleted`：合併最後對每個寫下了刪除或顯示為刪除的空間呼叫（`dbRows.ts` `showSpaceDeletions`，顯示改變時推進本機的成員 epoch）；本機每一個讓筆記進入或離開這種空間的語句（新增、改空間、永久刪除）由觸發器 `content_nodes_space_view` 呼叫，顯示改變時在同一個交易推進成員 epoch（`spaces_show_deleted_again`），手機鏡像因此重新讀空間（`spaceDeletionView.integration.test.ts`「26」）。
**刪除要傳得過去**：修改包的讀取範圍（`services/readPolicy.ts` `bundleScopeFor`）也帶擁有者是成員的已刪除空間，連同成員與裡面的筆記；以前已刪除的空間不在範圍內（`spine/spaceAccess.ts` 只讀活著的空間），包什麼都不送。快照照舊不帶已刪除的空間。

### 讀者範圍外的寫入：`holds` 與 `upTo`（I5）

包的標頭有兩個數：`holds` 是寄件那台在切點握有的（包裡的標記都不超過它，`bundle_stamp_beyond_cut` 照它檢查），`upTo` 是收件那台收下之後握有的。
一列在表裡、整個工作區的讀者會拿到、這個讀者卻不會（不是成員的空間）：它被**扣下**，它的標記不送，`upTo` 停在那個來源第一筆被扣下的寫入之前。
所以收件那台的 `have` 不會越過它沒拿到的寫入；讀者之後成了成員，下一包就送到（`mergeSpaceParent.integration.test.ts`「I5」）。
不選「送沒有值的標記」：收件那台的 `have` 照樣越過，那筆寫入的內容永遠到不了；也會把讀者讀不到的列的存在告訴它。代價見「接上傳輸前必須完成」。
**刪掉之後也一樣扣下**：一列被刪掉後只剩標記（墓碑），但它的鍵仍指名它掛在哪則筆記、哪個空間、哪個人身上（`snapshotTables.ts` `keyScopeRefs`：表的 `where` 裡以鍵欄寫的 `{node:t.欄}`、`{space:t.欄}`、`{person:t.欄}`）。
寄件那台還握有那個對象、而讀者讀不到它時，墓碑照樣扣下（`stampedBundle.ts` `goneOutOfScope`），和那一列還在時同一條規則。之前只看「列在不在表裡」：在朋友專用空間的筆記上放一張卡片（扣下）、再拿掉（墓碑送出），
收件那台握有一筆它從沒握過的列的刪除，寄件那台的那筆在擁有者的範圍外，兩台永遠不同（`seedReplay` 種子 299448585；固定案例 `stampedBundleGoneOutOfScope.integration.test.ts`，三種指名各一）。
對象已經不在（筆記被永久刪除）就照舊送出：列是跟著它走的，讀者可能握有過。範圍只由鍵以外的欄決定的列（指標的目標、訂閱的空間），刪掉之後無從判斷，照舊送出（只多告訴讀者一個 id）；範圍同步那一批要另定。
**轉送**：被扣下的寫入之後那個來源的寫入照樣送到（收件那台存下，`have` 停在扣下的之前），所以一台可能握有某個來源超過它 `have` 的寫入；它再送給第三台時，`holds` 是它送出的每個標記與頭的最大號碼（不只是 `have`），`upTo` 仍是沒有缺口的那一段。之前 `holds` 只看 `have`，第三台收到超過 `holds` 的標記就 `bundle_stamp_beyond_cut`，永遠拒收（`stampedSawThreeNodes.integration.test.ts` 的隨機三台找到的，種子 902）。

### COMMIT 時才檢查的錯誤

收一包的最後先把延後的檢查提前跑（`SET CONSTRAINTS ALL IMMEDIATE`，`dbRows.ts` `checkDeferredNow`）：不合就整包拒收，唯一鍵是 `bundle_unique_clash`，其他是 `bundle_malformed`（422），原因寫出是哪個檢查，什麼都不寫。用的是畫面已有一句話的代碼。

### （父層、排序鍵）是一個位置

| | 甲：觸發器把兩欄合成一個單位 `place` | 乙（採用）：兩個標記，核心當成一個合 |
| --- | --- | --- |
| 既有標記 | 要讀成一對，`parent`／`sort` 兩個名字在快照、結構紀錄、`updated_at`（搬動算、排序不算）、搬動成環規則（`meta.from`）、4.9 檢視、十幾個測試裡都要改 | 不變 |
| 「搬動算修改、排序不算」 | 一個單位分不出來，要另加記號 | 照舊（`NOT_AN_EDIT_FIELDS`） |
| 資料形狀 | 單位名稱改變 | 不變（另一項改變才升版，見下） |
| 要的條件 | 無 | 每一次改父層的寫入也蓋排序鍵（migration 209 的觸發器：鍵沒變也用同一個標記蓋一次） |

規則（`rules/place.ts` `placedSort`）：顯示的排序鍵＝`sort` 的頭裡，**就是**勝出的父層那筆寫入、或**看過**它的那一個（取較大者）；沒看過它的排序（在舊父層底下的重排）留成頭（衝突，作者看得到），不會顯示在新父層底下。
它是兩個單位的頭的函式，所以每台相同；`order_stamp` 跟著顯示的那個頭（`storeUnit`，以及 209 的 `order_stamp_follow_parent`）。209 之前「搬動但鍵沒變」的寫入沒有蓋 `sort`：找不到相連的頭時顯示 `sort` 最大的頭，跟以前一樣（那時沒有交換過）。
`note_pointers` 不需要：指標的父層是 id 的一部分（migration 194），換父層就是另一列。

**兩列最後拿到同一個鍵**：每台都以（鍵、設定這個鍵那筆寫入的標記 `order_stamp`、id）排序，相同；之後要插在它們中間，由下一個重排這一組的人在他那一台用 `planSiblingOrder` 把其中一列換新鍵（一筆有標記的寫入，只在動手的那一台寫一次）。
`respaceSiblings` 只在寫入了過長的鍵之後、作為那筆寫入的連帶，在寫的那一台做；合併從不重新編號（守門：`stampedBundle.guard.test.ts`「the merge never renumbers siblings」）。各台各自重新編號會是沒人寫過的寫入。

### 沒做到的（在測試裡釘住，見 `stampedBundle.integration.test.ts`）

- 衍生資料：由內文衍生的（連結、段落列的顯示欄位、`note_block_refs`）與內文以外的寫入衍生的（連進來的連結、跨空間的邊、型別、`_block_autotag`、網站重建、永久刪除的清理、成員 epoch），自 4a 批起在收包的收尾、同一個交易裡由 `spine/receivedDerivation.ts` 插槽重算，用本機寫入用的同一組函式（`services/receivedDerivation.ts`、`services/bodyDerivation.ts` `deriveFromBody`），不寫任何單位。領域事件自 4b 批起也寫：收尾的最後一步，每個勝出、帶著值的單位寫一筆本機寫入會寫的那種事件（`services/receivedEvents.ts` 的 `RECEIVED_EVENTS` 逐標籤列出，或寫明為什麼不經 `/api/sync`），由 `spine/receivedEvents.ts` 一處標上 `received`、`written_at`（標記的牆上時鐘）、`origin`、內文的 `NO_INVERSE_PATCH` 與「基底不知道」；作者是這台握有的人或 AI，否則記成系統的 `another-device`。所以收的一方的用戶端也收到依事件重送的東西（段落標籤移動後的標籤目錄、`reattached`）。事件只在這台，不跟著包走，也不鑄版本（合併時版本觸發器讓開）。搜尋文字就是內文欄，本來就相同。錨點、段落列的 id 與任務行的連結、段落標籤自 migration 215 起是複製的，跟著寫入走（見下面那一節）。2b-1 釘的「永久刪除一列時收的一方的連鎖刪除不留墓碑」在 2b-2a 翻轉了：屬性的墓碑跟著包走。
- slug（第 5 批，migration 235）：**寫入選的 slug 是單位**（`content_nodes.written_slug`，單位 `slug`），筆記現在的 `slug` 不是。寫的那一台兩者永遠相同（BEFORE 觸發器 `content_nodes_written_slug` 把寫入路徑給的 slug 抄過去），所以單機上什麼都不變：本機的搬動、還原、改名照舊（`spine/noteSlugs.ts` `settleSlugs`：被寫的那些讓位、拿 `-2`…，原本就在目標空間的筆記 slug 不變；被搬的筆記中 slug 真的改了的（`-2`）才蓋 `slug`，搬動時暫時拿的 `~<id>` 不算寫入，所以搬一棵子樹仍只蓋根，migration 218）。收包的一台在最後由單位算出 slug（`settleReceivedSlugs` → SQL 函式 `content_nodes_settle_slugs`）：同一個空間、要同一個名字（同一個 `written_slug`）的活筆記中，**宣稱最早的**保有它，其他的是 `名字-<id 前八碼>`。宣稱＝那則筆記**自己**的建立、slug、刪除、寫下的空間這些標記裡最新的一個（`SLUG_CLAIM_FIELDS`；不算位置：業主 2026-11-23 決定同一個空間裡換上層不放掉網址；不算標題：只改標題、slug 沒變（「Foo」改成「FOO」）不是改網址，真的改名時 slug 變了，同一筆寫入就蓋 `slug`，PR #1992 第 2 輪第 2 點；也不算祖先的：祖先的搬動不經過這一列，沒有東西會讓那一組重算）。包裡每則筆記的新舊兩組都重算；本機寫入讓一則活的筆記離開一組、而那一組有讓位的筆記時，那一組也重算（觸發器 `content_nodes_then_settle_slug_group`，單機上那個索引是空的）。所以 slug 只取決於握有的寫入，與送達順序、同時幾則都無關（`receivedDerivation.integration` 的 slug 測試，含原本釘住的「三則同時搬進一個空間」與「只改標題」）。和 4a 不同的地方：讓位的一律是 `-<id 前八碼>`（4a 的「因位置讓位拿第一個空的」看的是那台的狀態，就是釘住的那一項）；跟著樹進來、自己什麼都沒寫的筆記以它自己的建立宣稱（4a 算進祖先的搬動：那會讓宣稱在沒有任何一列改變時改變，兩台留兩個答案），所以它若比另一台同名的新筆記早建立，保有名字的是它。業主在 4a 留下的兩條路（讓位的一律 `-<id 前八碼>`；slug 成為單位）這一批兩條一起走：單位給「這筆寫入要的名字」，讓位的名字是它加 id 前八碼。
- 從內文寫出的屬性（4a 批的 (b)）加上「`source` 不是單位」：A 的 `due` 是 `ui` 寫的，B 的同一個鍵是 `markdown` 寫的，B 存一份帶 `due:: x` 的內文，那筆寫入照一般規則在 B 贏、傳過去、蓋掉 A 的值。不會來回（收包從不重新衍生這些屬性）。兩台的內文被合成一份時，合成文字與它的屬性可能要到有人在本機存檔才一致。這是**接受的限制**，留給 4c（核取方塊↔任務）；PR #1941 審查第 1 輪第 6 點。
  **4c 的那一半已做**：段落裡的任務以任務為準。存檔只把改到的那一行的部分寫進任務（`modules/tasks/blockTasks.ts`），讀者顯示任務的框（`services/taskLineDisplay.ts`），所以合併後內文裡過時的框不會再把任務翻回去（`test/blockTasksTwoNodes.integration.test.ts`）。
- **屬性的 `source` 是衍生的，不是單位**（N11，業主 2026-12-03 選乙）：理由是「來源只用來決定同一台上誰能蓋過誰，不是內容」（`carriedColumns.integration` 的衍生清單）。**已知限制**：同一個值在兩台記著不同的來源（例如 A 由畫面設、B 收到同一個值時它的來源是 B 原本那一列的），之後兩台各自存一份帶這個鍵的內文時，「畫面設的值優先於內文」只在寫的那台比較，所以一台被內文蓋過、另一台沒有，兩台的結果可能不同，要到下一次交換由標記較晚的那筆決定。
- **筆記的標籤顏色、種類、呈現是單位**（N11，migration 254，資料形狀 13）：`color`（`tag_color`）、`type`（`node_type`）、`presentation`，建立之後的寫入跟著包走；兩台各寫同一個值不算衝突（內容相同），不同的值留兩個頭（`noteFieldsTravel.integration`）。**來源種類 `source_type` 只在建立時寫**：產品裡沒有建立之後改它的地方（RSS 文章「留下」也不改），所以存檔改它回 422、重送同一個值不算改變，改過它的舊事件不能復原（`unsupported`）；建立那一筆帶著它。守門：`carriedColumns.integration` 從程式碼與資料庫函式找出每一個「列建立之後的寫入」，每一個欄位要嘛是單位、要嘛在寫明理由的衍生清單裡（或是來源自己的 `ownColumns`、`snapshotTables.json` 的 `derived`），否則失敗。
- 收包的衍生的成本（真 Postgres，一包 N 則新筆記、每則兩個 `[[連結]]`，PR #1941 第 2 輪）：1,000 則整包 11.1 s（衍生 7.6 s），5,000 則 94.9 s（衍生 76.8 s）。整段在包的交易裡、拿著事件鎖，收 5,000 則時本機寫入要等這麼久；衍生每則的成本隨筆記數變大（`deriveFromBody` 每則一次），第 6 批（分段收包）要用這些數字。
- 收到一份改了的內文，收的一方照本機存檔排一筆備份意圖（`enqueueBackup`：`git_commit`，空間允許時 `github_backup`）與內容掛鉤；語意搜尋模組開著時多一列 `embed`（每台自己的嵌入，用本機模型，不送外部）。模組沒匯入時掛鉤不跑（`modules/index.ts` `hooksWhenImported`），什麼都不排。PR #1941 審查第 1 輪第 7 點。
- 同一個 id 在兩個節點各自建立（算出來的 id）：輸的創建值以頭的形式留下，列的建立欄位（slug、建立時間）跟著勝出的建立。

## 握有別台修改的節點也能被快照（自己的裝置之間的交換第 2 批，migration 222）

提案：「自己的裝置之間怎麼交換」（own-node-transport-2026-11-22，還在 PR #1936 的分支上）§2.2、§3.4、第 6 節第 2 批；信任界線：[sync-trust-line.md](../../../../../docs/decisions/sync-trust-line.md)。
以前收過別台修改包的節點（例如中心收過一台裝置的包）就不能再被快照（`snapshot_foreign_origin`）：第二台裝置、換主機都卡住。現在：

- **快照帶「來源握有的其他來源」**（`brought`，快照第一行與每一頁相同）：來源的 `sync_origins` 裡除了舊編號（`self-restore`，照舊走 `former`）以外的每一列，
  每個標籤、每個來源握有到第幾號（就是它的 `sync_origins.have`）。加入的一方在 `markJoinDone` 各記一列（`vouched_by` ＝ 來源：帶來的來源，不是寄件者），
  數字照抄：**加入的那台知道的，正好是來源在切點知道的**，所以之後誰送包來都只送新的。
- **加入的一方怎麼檢查**（`checkPage`、`beginJoin` 的 `checkedBrought`；拒收就整份不寫）：`brought` 是「搬得動的標籤 → 節點編號 → 整數」的物件、最多 32 個來源
  （`MAX_BROUGHT_ORIGINS`，和 `former` 同一個上限）、節點編號只收小寫（資料庫寫的形式；大寫的同一個編號不算另一台）、不含來源自己、舊編號、genesis（`join_bad_brought`；舊的「每個來源一個數字」也是這一碼，不會被讀成標籤）；
  含這台自己的編號是 `join_origin_is_this_node`（這台以前用同一個編號送過包、清空後沒換號又來加入：要換新編號，提案 §3.5）；
  每一頁要和第一行相同（`join_wrong_brought`）；一個帶來的來源的標記不得超過它那個標籤報的號碼（`join_stamp_beyond_brought`；只有快照帶、包不帶的標籤
  `content_nodes.collection_views` 沒有自己的號碼，取它所有標籤的最小值：這種標記只會經快照來，加入時不超過那時的最小值，之後只會變大——`broughtBound`）；
  來源自己的標記不得超過切點（`join_stamp_beyond_cut`）；誰都沒擔保的來源照舊 `join_stamp_origin`。
- **快照帶來源握有的每一個標記**，包括沒有列的活標記（4.9 掛著的列、刪除留下的鍵）：和修改包的 `life` 項（舊名 `tombstone`，資料形狀 15 改名）同一組，摘要也算它們（`readTombstoneChunk`、`computeSnapshotDigest`；
  第 1 輪審查 A1：以前只帶 `deleted` 的，加入的那台少了掛著的標記、`brought` 卻說它握有，之後沒有包會送）。
- **舊編號那一列的號碼**取那一列寫了的標籤的最小值（`heldOfFormer`）：migration 213 只寫了當時的 19 個標籤，之後才搬得動的標籤舊編號沒寫過（第 1 輪審查 A2）。
- **來源那一端先檢查自己**（`services/stampedSnapshot.ts` `snapshotSourceNode`，讀之前，也在花掉新鮮確認之前）：自己正在加入（`snapshot_source_joining`）；
  握有某個來源的標記，卻沒有那個來源的列（`snapshot_foreign_origin`）；握有某個來源某個標籤的標記超過自己記的號碼（`snapshot_source_unsettled`：合併寫了標記卻沒記進度、
  或 206 之前只記了 `content_nodes` 的舊進度列——跟那個來源交換一次就好）；其他來源超過 32 個（`snapshot_too_many_origins`）。
  收件匣裡還有一包（分段收時，收了幾段、`have` 還沒推進是已提交的狀態）：`peer_busy`，最先問，和讀包（`readBundlePages`）同一個檢查（`assertInboxEmpty`）；收完或放棄之後照常。
  一次收完的一包不是一種會被讀到一半的狀態：一包一個交易，快照在一個 REPEATABLE READ 唯讀快照裡讀，要嘛全看到、要嘛全沒看到；讀之前的起始標記補寫（`sync_genesis_pass`，是寫入）碰到同一個標記鍵時會**等**開著的合併交易結束，所以合併中開始的匯出可能等它做完（最多到 statement timeout）（`snapshotBrought`「P4 … while a bundle is being taken」，真 Postgres 兩條連線，`pg_locks` 看過）。
- **`have` 改成每個標籤一個**（`Have`，請求的 `have` 與包頭的 `base`／`upTo`／`holds` 一起），資料形狀升到 6。已存的進度本來就是每個標籤一個（migration 206），照原樣讀，不必改寫；
  舊形狀（每個來源一個數字）以 `bundle_have_per_origin` 拒收，不被當成標籤讀。被扣下的寫入（I5）只讓它自己那個標籤停住。
- **`admitSyncNode` 把「帶來的來源」升成寄件者**，保留握有的號碼：C 從 B 加入、B 從 A 加入之後，C 收進 A 就從 B 知道的地方接著收（A→B、B→C 快照，之後 C↔A 修改包）。
  `self-restore`（這台自己以前的編號）不會變成寄件者。

找過的反例（每一則在 `snapshotBrought.integration.test.ts`、`nodeRenewal.integration.test.ts`、`anchorsReplicated`「round 3, 11」）：

| 情況 | 結果 |
| --- | --- |
| 來源在兩個頭的狀態（衝突，含錨點單位的 8b 狀態）、有留著的值（`kept_value`） | 加入的那台的標記與其他的頭逐欄相同；之後一個人的存檔結束衝突，每台相同 |
| 來源被還原過、換了編號，同時握有別台的修改 | 舊編號走 `former`、別台走 `brought`，兩者不重疊；加入的那台和還原後的來源相同，也能再被快照 |
| 來源的進度落後它握有的標記（206 之前的進度列、被調低的列） | 來源拒絕（`snapshot_source_unsettled`），跟那個來源交換一次之後可以；不猜、不多報 |
| 起始（genesis）標記、帶 `meta.space`／`meta.seen` 的墓碑 | 照原樣帶過去（逐欄相同） |
| A→B 快照、B→C 快照、之後 C↔A 修改包 | C 收進 A 之後兩邊相同，整份重送存 0 |
| 讀者範圍外被扣下的寫入（I5）讓來源某標籤的標記超過它的進度 | 來源拒絕（`snapshot_source_unsettled`）；第一階段只有整個工作區（A1），不會發生 |

## 錨點與段落列跟著內文那筆寫入走（錨點提案第 2、3 步，migration 215）

業主 2026-11-17 選設計甲：錨點的位置與狀態是**複製的**（[錨點提案 §3.1](../../../../../docs/architecture/proposals/anchors-deterministic-2026-11-16.md)）。一次內文寫入鑄的 id 由動手的那台鑄一次、跟著寫入走，收的一方原樣採用、不為收到的文字再鑄自己的。

| 一次內文寫入鑄的 id | 今天在哪裡鑄 | 放在哪裡跟著走 | 為什麼放那裡 |
| --- | --- | --- | --- |
| 錨點 id | `services/blockAnchors/store.ts` `insertAnchor`（`newBlockId`，2026-11-17 起 48 bit；由 `syncBlockNodes`、`anchorExcerpts`、`ensureBlockAnchor`、`adoptAnchorsInto` 呼叫） | 錨點表的列（`*`，鍵＝`anchor_id`） | 業主已定正文不放記號；錨點本來就是列 |
| 段落列 id | `services/blockNodes.ts` `syncBlockNodes`：新的列由（工作區、錨點 id）推導（`derivedIdName.blockNode`），已有的列不改 | `block_nodes` 的列（`*`，鍵＝`id`） | 兩台替同一個錨點建的是同一列；段落標籤、複習卡、複習進度用這個 id 指它 |
| 任務筆記 id 與「這一行是哪個任務」 | `modules/tasks/blockTasks.ts` `syncBlockTasks`（`randomUUID`） | 任務筆記本身＋段落列的 `task` 單位（`task_id`） | 任務筆記是普通筆記；行與任務的連結是段落列的欄位 |
| 複習卡 | `reviewSeam.markCards` → `function_refs` | `function_refs`（2b-2a 起） | 已經是複製的；它指的段落列現在也跟著走 |
| 段落標籤 | `setTags` → `block_node_tags` | `block_node_tags`（`NOT_CARRIED_YET` 現在是空的） | 掛在段落列上 |
| 由 `{名稱}` 新建的標籤 | `tagHierarchy.tagIdForWrittenName` | 標籤筆記本身 | 已經是複製的；旁邊的 `_block_autotag` 屬性 `source = 'derived'`，不跟著走，收的一方由 `blockNodes.markReceivedAutoTags` 補上（標籤與那一列段落標籤的建立標記相同：同一筆寫入，4a 批） |

- **一則筆記所有錨點的位置是一個單位**（`note_anchor_places`，鍵＝筆記 id，審查第二輪第 2 點）：`places` ＝ 量的那份內文的雜湊 `h`，加每個錨點的位置、狀態、備選、quote 與前後文、待補找；
  錨點自己的 `at_body_hash` 不是 `h` 時（215 之前留下、之後沒被讀過的列）帶第十個元素。有錨點的筆記，每一次內文寫入都寫它（至少 `h` 換新），所以這個單位的標記就是那筆內文寫入的標記，兩個單位同贏同輸（PR #1759 note-cf 第 2 題）；一次存檔寫一列、一個標記，與錨點數無關。沒有錨點的筆記沒有單位，它的內文寫入也不寫。
  寫的一台：寫錨點的每個語句結束時（語句層級的觸發器，帶轉換表），替那個語句碰到的每一則筆記寫一次單位（`note_anchor_places_follow`；第四輪第 2 點：延後的列觸發器在幾則筆記的列交錯時每一列都重寫一次）。一次存檔的錨點只有一個語句（`store.ts` `moveAnchorsForBodyChange`），所以只寫一次；一次存檔**新建**的錨點、段落列、段落標籤也各一個語句（`insertAnchors`、`syncBlockNodes`；之前每個一個語句，第一次存下 n 個錨點的筆記把最多 n 個條目的單位重寫 n 次：200 個在 PGlite 上 1.9 秒、讀 110 萬列，現在 0.7 秒、4.5 萬列，`anchorFirstSaveCost.integration.test.ts`）。
  大小：單位的文字（UTF-8 位元組，兩邊都量同一個東西）不超過 16,000,000（`anchor_unit_bytes_max()` ＝ `anchorUnit.ts` `ANCHOR_UNIT_BYTES_MAX`，測試比對兩者）。寫入端不會寫出更大的：每個錨點的前後文最多 400 個 UTF-16 單位（`similarity.ts` `quoteAt` 用 `cutToUnits` 取開頭，比對時也照這樣截），還是超過時依序放棄最舊的 `lost`、`maybe`、`valid` 錨點的字（列也一起改，單位仍等於列）；放棄了字的 `lost` 錨點再也找不回來（段落列一直藏著、任務留在垃圾桶、連結說那段不見了）。
  舊的列：215 之前的程式可能留下量在現在內文上、卻不是寫入端現在會寫的樣子的列（`valid` 帶備選或待補找；非 `valid` 卻有位置；正式站有個位數）。寫單位的那一刻把它們正規化（`note_anchor_places_write`），所以不論是存內文、還是只寫某一個錨點的位置，寫出的單位收的一方都收得下（`anchorUnitIsRows`「an old row …」六則）。
  文字是資料庫自己的 jsonb 寫法（鍵依長度再依位元組、`, ` 與 `: `）；收到的單位文字不是這樣寫的就拒收（`anchorUnit.ts` `parseAnchorUnit`，審查第三輪第 3 點）。
  錨點列（`block_anchors`）留著，由 `services/blockAnchors` 讀寫，只有 `*` 與 `note`（在哪一則筆記）兩個單位；位置欄位是單位的展開。`moved_how`／`moved_at` 是這台自己的紀錄（沒有讀者），不跟著走。
- **單位與列，兩個方向各一條路**：寫的一台，單位跟著列（語句層級的觸發器 `note_anchor_places_follow`，每個語句每則筆記一次，`note_anchor_places_of`）；收的一台，列跟著單位。
  **一包裡內文、錨點單位或錨點列（`note`）有變的每一則筆記都展開**（`RowSource.bearsOn`：筆記的內文、錨點所在的筆記指向那則筆記的單位；第三輪第 1 點），整包一個語句（`dbUnits.ts` `expandAnchorUnits`，`note_anchor_places_expand_all`）。
  選頭（`anchorUnit.ts` `chooseAnchorHead`，只看複製的狀態）：`h` 等於存下來的內文雜湊、而且位置都在那份內文之內的頭（多個時取標記大的）。
  單位有、這台沒有列的錨點（這台已永久刪除）：略過，不建列。有列、選出的頭沒有的錨點（輸的那筆寫入新鑄的）：`lost`，位置 0..0，量在選出的頭的內文上；它的 quote 與前後文取**指名它的頭裡最新的那個**，不是這台那一列的（第三輪第 2 點）；沒有一個頭指名它就沒有字（這台那一列原本的字是歷史：上一次展開寫的、或寄件那一台當時的列，不是複製的狀態；第四輪第 6 點），它就是再也找不回來的錨點。
  沒有一個頭量在存下來的內文上：每一列都 `lost`，雜湊是最新的可用頭的內文（不是存下來的那份，所以下一次存檔會重新找）。測試：`anchorsReplicated`「8a」「8b」「round 3, 1」（只帶內文的包，三台相同；只帶內文的包換了對得上的頭）「round 3, 2」（三台不同到達順序，字相同）。
  展開時資料庫不收的值（或兩個方向的檢查不合）→ 整包 `bundle_malformed`。
- **跟著筆記走的列**（第五、六輪；`dbUnits.ts` `goesWithNote`，守門 `stampedBundleSources`：欄是 NOT NULL、對 `content_nodes` 是連帶刪除的外鍵）：錨點、段落列、錨點單位的標記觸發器把列歸在它的筆記之下（`via:note_id`，和其他掛在筆記上的表同一條規則），所以連鎖途中對它的修改（任務連結設成空）不寫標記。
  **一條規則，兩邊同一條**：筆記不在這台的列跟著那則筆記走了。寫的一台是 migration 215 第 2c 節的語句層級觸發器（`sync_rows_go_with_note`），收的一台是 `dbRows.ts` `rowsThatGo`（包裡的筆記先寫，所以到這一步還不在就是沒有：包帶著收件這台 `have` 以上的每一筆寫入，寄件那台有、這台沒有的筆記一定跟著來；寄件那台也沒有，就是刪了）。
  - 在那則筆記裡**建的**列（它的 `note` 沒有自己的標記）：什麼都不留，標記與頭一起清掉。每一台握有它的都握在那則筆記裡，所以筆記自己的墓碑就說了它走了；錨點單位以筆記為鍵，永遠是這一種，所以永久刪除的筆記的文字不會留在任何一台的頭裡。
  - **搬進**那則筆記的列（`note` 有自己的標記）：標記留著，**每個標記帶著它寫的值**（`sync_stamps.kept_value`，觸發器從要刪的那一列取；頭本來就帶值；第八輪），因為它是「這一列走了」的唯一紀錄：還把它握在原處的那台收到時移除它。值只有 id 與 `detached`（子筆記 id 與標籤名），沒有筆記的文字。全部清掉的話，「搬走、再刪掉目的地、然後才同步」時，另一台會永遠留著那一列（第六輪的回覆有例子）。
  - 收的一台，贏的 `note` 指向這台沒有的筆記：移除本機的那一列，絕不寫 NULL；這台原本握有的那一列的標記與頭先清掉，再照上面兩種分（搬進來的寫回合併後的單位、每個值都留在標記上：`storeUnit` 的 `kept`；不是 `fresh`：第七輪第 1 點，`fresh` 會把這台已有的頭再插一次，那一包與之後的每一包都被拒）。
  - **一筆寫入在每一台說的都一樣**（第八輪 P1–P3）：沒有列可以放贏家的值時，值留在它的標記上（`kept_value`），包裡以標記的 `kept` 送（寄件那台不握有那一列：墓碑項目）；所以這三張表沒有「沒有值的格子」，合併就是平常的合併，只有「贏的 `note` 指向這台沒有的筆記 → 列走了」這一條規則。一筆寫入在列走了之後才同步，它的值照樣跟著走（第七輪那條「它跟著列走了、等於沒發生」不再成立）。跟著建立的欄位（沒有自己的標記）沒有留：建立的值在列裡，不在任何標記上；握有那一列的一台帶著它來，沒握有的兩台之間沒有人顯示它。
  - **留值只在這三張表**（第九輪第 2 點）：別的表的列，因為它的筆記或空間在這台被永久刪除而不在（4.9 那種掛著的列、合併時連鎖刪掉的列、已刪列的 JSON 鍵），只留 `*` 與 JSON 鍵的標記（欄位跟著 `*`，上面「沒有那一列的欄位跟著 `*`」）、**不留值**，別台送來的值也不收（`dbRows.ts` `storeTable` 的 `withoutValues`；送來的 `kept` 對別的表不算數）。永久刪除就是刪掉：屬性值、JSON 鍵的值都不留在刪除的那一台（筆記的標題與內文也一樣，不過產品不會讓一則筆記失去它的空間：`deleteSpace` 只設 `deleted_at`）。資料庫擋：`sync_stamps` 的 CHECK（`sync_stamp_may_keep_value`：這三張表與下面那幾個欄位，守門比對宣告），測試另外搜那些字。
  - **沒有值的副本是副本的記號**（`unit.ts` `valueless`，存著也送著：頭的 `valueless`；標記的 `kept_value` 是 `{"none": true}`，或不握有的列的標記沒有 `kept`）：上一條那種列的 JSON 鍵的標記（它本表的欄位不存：「沒有那一列的欄位跟著 `*`」），以及蓋在握有的列上、沒有值的贏家（第九輪第 4 點：之前下一次載入就把欄位現在的值當成它的值）。它不被當值檢查、不算一個可顯示的衝突、不寫進欄位、不出事件；同一筆寫入一邊有值一邊沒有不算衝突，留有值的那份（`maximalHeads`）。第七輪那個整個一側的旗標只在一次合併的當下成立，存下來就變成 NULL（第八輪第 1、2 點），已拿掉。
  - **外鍵會清空的欄位**（第九輪第 1 點；`dbUnits.ts` `clearedOnDelete`，守門從目錄讀出每一個 `ON DELETE SET NULL` 的單位欄位：筆記的 `parent`、空間的 `owner`、段落列的 `task` 與 `detached`、訂閱的 `auto_tag` 與 `default_parent`）：資料庫在被指的那一列刪掉時把欄位設成 NULL，這不是一次寫入、沒有自己的標記。所以**同一個標記下，一份是 id、一份是 NULL 不是衝突，留 id 的那一份**（`rows.ts` `mergeRow` 的 `cleared`，取代原本只給 `parent` 的特例）；一個說 NULL 的寫入（取消任務）有它自己的標記，照平常的規則。
    **跟著建立的欄位不另存標記列**（migration 243，issue #2157 業主選甲：帶 id）：欄位沒有自己的標記、只跟著 `*` 時，放不下的 id 存在那一列的 `*` 標記的 `kept_value`（`{"refs": {欄位: 單位文字}}`），不再另建一列「建立標記的複本」——那一列存不存取決於存的當下被指的列在不在，所以兩台握有相同的寫入卻有不同的標記（A 開專注在擁有者讀不到的任務上、送到擁有者的節點）。`*` 的 `kept_value` 不送、不比（`readStampsOf` 不帶；兩台比的標記本來就不含它）；讀單位的值的每一處都經 `sync_kept_ref`（欄位是空的、單位沒有自己的標記列時），有兩種讀法：**比與帶**（結尾與摘要比的值、包與快照帶的值與文字：`snapshotTables.ts` `KEPT_REF_UNITS` 產生的 `keptColumns`，`unitTextsSql` 預設）只在被指的列不在這台時讀留著的 id，所以被指的列回來卻沒補回的欄位看得出來；**引擎**（合併讀本機狀態的 `loadLocal`、`readUnit`）不論被指的列在不在都讀留著的 id，也就是那筆寫入說的值，所以合併不會只在一台把欄位補回（筆記的 `parent` 兩條路都不補，見下；之前留在複本列上的 id 也是這樣讀）。帶的值不是 `override`（那是「改寫後才帶」，`carriedActorColumns` 依它判斷哪些欄位原樣帶出）。推導空間的 `orphanedInto` 讀被清空的父層也是同一條：自己的 `parent` 標記列，否則 `*`。清單 `KEPT_REF_UNITS` 與 `clearedOnDelete` 是同一份（`dbUnits.ts` 載入時比對，不同就啟動不了）。快照帶出去的列也一樣：放不下的欄位寫 NULL、id 留在 `*`（`withMissingRefsKept`；之前原樣寫進欄位，加入失敗在外鍵上）。同一個 id 的列之後在這台出現（合併建列、快照、這台自己建；例如權限恢復後收到那則任務），留著它的欄位補回、留的 id 拿掉，不蓋標記，每台自己算出同一個結果（`sync_restore_kept_ids`，被指的表的 AFTER INSERT；#1974 第 2 項甲）——**筆記的 `parent` 除外**，見「接上傳輸前必須完成」。寫的一方也同一條規則：在建立那一列的同一個交易裡寫的欄位，`sync_stamp_put_over` 會存一列和建立同一個標記、`saw` 是空的複本，收的一方本來就把它併進建立，現在寫的一方也不留（`sync_stamps_copy_of_creation_folded`，只看本機寫入、旁邊沒有其他頭、沒有留值或 `meta`）。
    有自己標記列的單位，留下的 id 照舊存在它自己的標記上（`kept_value`，握有那一列也一樣；欄位照舊是 NULL，因為它指的那一列不在了）：寫回時欄位指向不在的列就存（`storeUnit`），資料庫清空欄位而沒有寫標記時由觸發器存（`sync_keep_emptied_id`：合併時觸發器站在一旁；段落列的標記歸在筆記之下，同一個語句先刪了筆記也沒有標記——產品的永久刪除一個語句刪掉筆記與底下的任務，列被刪時是否還指著任務取決於順序）。載入時標記的值優先於欄位；本機下一次寫那個單位時清掉（`sync_stamps_kept_value_cleared`）。從帶來的值建列時，指向不在的列的欄位是 NULL（`clearMissingRefs`，資料庫在那一列刪掉時也是這樣留下的）：之前那一列根本建不起來（4.9 的 `missing-ref`，`it.fails`「10」）。查「那一列在不在」都是被指的鍵上的一次查找，用那個鍵自己的型別（觸發器的參數帶著被指的表與欄，`dbUnits.ts` `namedRowHere` 讀外鍵的型別；第十輪第 1 點，之前是 `::text` 比對，讀整張表）；觸發器在沒有匯入、筆記也還在時一開始就返回。`anchorSaveCost`「keeping an emptied id costs a look-up」量一般存檔與一包有父層的筆記的讀取量。
  - **4.9 的 `hanging` 回報對這三張表不會發生**：一列到了、它的筆記這台已經永久刪除，走的是這條規則（列跟著筆記走了），不是 `makeCarriedRow` 的 `missing-ref`，所以不通知建立的人——筆記自己的墓碑就是訊息。這條規則的前提是「收件那台沒有一則筆記，只可能是它刪了」：握有整個工作區的節點才成立。**範圍同步（#1769，分空間的包）會打破這個前提**（收件那台沒有那則筆記，可能只是它不在範圍內），那一批要有自己的規則（見「接上傳輸前必須完成」）。
  - 筆記還在時刪的列照舊寫墓碑（`sync_stamp_row_deleted`，和 `sync_stamp_trigger` 刪除那一段相同）；同一個鍵再被插入時，舊的欄位標記清掉，欄位跟著新的建立走（`sync_rows_made_afresh`），而且新的建立在 `meta.seen` 說它蓋過了哪些舊的寫入（和刪除後再建立同一個機制，`remadeOverDelete.ts` `droppedBySeen`），所以別台也丟掉同樣那些，不會留成頭（第九輪第 5 點 c）。
  - 跟著筆記走的列、這台不建的列，不出事件（第九輪第 5 點 b）。
  - 列的工作區必須是它筆記的（`sync_rows_in_their_notes_workspace`，每次新增與更新；`content_nodes` 沒有 `(workspace_id, id)` 的唯一鍵可以讓外鍵指，所以由寫入端擋，合併時是 `bundle_malformed`）。
  測試：`anchorsReplicated`「round 5, 1 / round 6, 3」（三種：刪除前已送、刪除前有沒送的錨點寫入、單位有衝突；兩種到達順序；兩台的標記集合相同，那則筆記的列的鍵與它的字都不在）、「round 5, 1: … moves one of its paragraphs into a child note」、「round 6, 2 (a)／(b)／(c)」（產品的搬移：單一段落的「獨立出去」與選取的範圍兩種，後者走 `carryBlockRow`；兩種到達順序）、「round 8, 1 (a)／(b)」與「round 8, 2」（三台的星狀，兩種：兩筆並行的任務寫入；握有者的欄位不同而路上沒有有值的寫入）。每一則交換到穩定之後**再交換一輪**，再用空的 `have` **整份重送一次**（第九輪第 5 點 d：送的是每台存下來的狀態，不是空包），斷言什麼都沒變、沒有拒收，標記與頭（連同留著的值與記號）每台相同。「round 9, 1」（產品的永久刪除，任務與子筆記兩種欄位、兩種鍵的順序、第三台晚到）、「round 9, 2」（屬性值、JSON 鍵：刪除的那台搜不到那些字）、「round 9, 5 c」。
- **單位與列不會悄悄不一致**：兩個方向各查一次（列→單位 `note_anchor_entry`、單位→列 `note_anchor_place`，各只有一處），所以兩個函式任一個錯了，另一個會抓到。寫的一台在提交時查「單位的每個條目都正好做出它的列、每一列都有條目」（`note_anchor_places_is_rows`，對該筆記的列一趟 FULL JOIN）；收的一台展開後查「列換回單位，等於它展開的頭」。不合就 `anchor_unit_not_rows`（OD215）。`anchorUnitIsRows.integration.test.ts`。
- **段落列**：`label`／`text_cache`／`kind`／父層／隱藏是內文與錨點的純函式，**不是**單位。列由快照或修改包建立時帶著寫入者的 `label`／`text_cache`／`kind`，但**父層是空的**（`snapshotTables.json` `deferred: ["parent_block_id"]`）：收的一方到自己下一次存檔才算出父層，那次存檔替每個巢狀段落記一筆 `BLOCK_NODE_UPDATED`（`anchorsReplicated`「nested paragraphs」釘住）。收的一方重算這些欄位：修改包自 4a 批起（`blockNodes.deriveBlockRows`，在 `expandAnchorUnits` 之後），快照加入仍到下一次存檔。
- **雜湊守門**：`block_anchors_hash_is_body`（語句層級）：寫入 `at_body_hash` 的錨點列（新增，或改了雜湊或筆記；改名 `anchor_id` 不算），雜湊必須是那則筆記此刻的內文；每個交易每個版本的內文只算一次雜湊（以列的 ctid 為鍵）。合併與快照匯入不檢查。`anchorHashGuard.integration.test.ts`。
- **一列以外的唯一鍵是宣告出來的規則**（`RowSource.naturalKeys`，審查第 1 點）：兩台用兩個 id 建了同一個自然鍵的兩列，每台都留建立標記較早的那一列（再比鍵），另一列不建、它的標記留著，回報 `duplicateRows`；掛在輸的那列上的（段落標籤、複習卡、任務連結）跟著它走（資料庫自己的串聯），也在回報裡。
  宣告的：`block_nodes` 的 `anchor_uq`、`note_ref_uq`、`task_uq`、`detached_uq`，`function_refs` 的 `holder_unique`、`view_instance_unique`（原本 function_refs 專用的 `keepEarlierReference` 換成這條規則）。沒宣告的唯一鍵撞到 → 整包 `bundle_unique_clash`；已在的列寫入時撞到唯一鍵也是。`bundleNaturalKeys.integration.test.ts`。
- **收件檢查**（`RowSource.check`，審查第 6 點與第三輪第 3、4 點、第七輪第 2 點；傳輸提案第 1 批起**每一張帶走的表都宣告**，型別上必填）：先是每張表共同的一層（`dbRows.ts` `columnProblems`，每張表每一段一個語句）——每個值（贏家與每一個頭）是它的欄位放得下的：欄位的型別、NOT NULL、表自己**只讀那個單位的欄位**的 CHECK（從資料庫目錄讀，所以不會和 schema 走岔）；`deleted` 是 `true`／`false`；組合欄位是它那幾欄的物件；JSON 鍵的值是 JSON、集合的元素是它自己；新建的列帶來的值要等於單位文字（`carriedValuesDiffer`，也是每張表每一段一個語句，之前只有錨點那三張表、每列一個查詢）。再來是各表自己的規則，**只能和誠實的節點握得住的一樣寬**（審查 PR #1940 第 1 輪第 2 點）：資料庫沒擋的寫入端上限（標題 500、內文 2,000,000、時區的寫法、引文的長度）都不查，因為上限擴到每一條寫入路徑之前（2026-10-17）存下的值，誠實的節點也握著，帶著它的每一包會永遠被拒；查 PostgreSQL 的文字本來就放不下的（NUL、落單的代理字元）。**排序鍵要查**（筆記與指標，`dbUnits.ts` `checkOrderKey`，和寫入端同一個 `isValidOrderKey`；PR #1940 第 2 輪第 2 點）：這一欄從 migration 200 才有，回填的都是合法的，每個寫入者都驗，所以誠實的節點握不住別的；收下一個 `keyBetween` 不收的鍵，那個父層底下之後每一次新建、複製、搬入、加指標都會在 `keyBetween` 丟錯，直到有人去搬那一則。要擋那些上限，得先在資料庫加 CHECK、把既有的夾進去（改資料，業主決定；正式站的數字用 migration 221 檔頭的唯讀預覽）。檢查的語句在一個 savepoint 裡、照位元組分段（每段至多 4 MB 的 UTF-8 JSON；`inParts` 邊建邊送，同時只握一段的 JSON，加上包本身），所以轉型失敗不會讓整包的交易變成 25P02，大的誠實的包不會撞到語句逾時或 jsonb 的上限；`MALFORMED_CODES` 也收 22008（格式對、不是日子的日期）與 54000（大到放不進索引的值），全部欄位型別的掃描在 `bundleReceivedChecks`「a value no column of its type can hold」。`bundleReceivedChecks`「a received value of any carried table」。錨點這三張表原有的：**一個欄位的檢查對它每一個可能的值都跑**——贏家，以及每個單位的每一個其他的頭（頭贏了就會寫進欄位），由跑檢查的那一層（`dbRows.ts` `checkReceived`）逐一放進那個單位的位置再跑一次，所以每張表的檢查只讀 `texts`，新的表不會漏掉頭。包的形狀先查（`stampedImport.ts` `checkBundleShape`）：項目只有帶標記清單的列與帶一個標記的墓碑，每個標記以文字指名它的列與單位、`saw` 是整數的物件（和快照同一個檢查 `isSaw`；第八輪第 4 點：不是物件的 `saw` 存下來，下一次本機寫那個單位時 migration 205 的 `sync_saw_merge` 會失敗）、有頭的清單，頭的值是文字或 null、標了沒有值的頭沒有值，留著的值是文字或 null；列項目的值與文字是物件。列的鍵這張表放不下（uuid 的鍵不是 uuid、兩欄的鍵不是兩段）、欄位的寫入是墓碑，也是 `bundle_malformed`（第八輪第 4 點、第九輪第 5 點 a；之前分別以資料庫的 22P02、一般的 Error 冒出來）。快照的標記與頭用同一個判斷（`stampedImport.ts` `isWireStamp`），留著的值也過那張表的檢查（`join_stamp_shape`，第九輪第 3 點）；快照與包都在門口查（`stampedImport.ts` `keptProblem`，第十輪第 2 點）：只有跟著筆記走的表與外鍵清空的六個單位能留值（其他的是編碼的拒收，不是資料庫 CHECK 的 23514），清空的 id 要是 uuid（被指的鍵都是 uuid，`stampedBundleSources` 守門）。
  錨點單位（已在這台的單位列也一樣）要能被 `parseAnchorUnit` 讀（引文的長度不另設上限：引文是這台握得住的內文的一段）：文字是資料庫自己的寫法、頂層只有 `h` 與 `a`、沒有 NUL 或落單的代理字元、
  量在單位內文上的條目狀態與位置一致（`valid` 沒有備選、不待補找；其他狀態位置 0..0；帶自己雜湊的舊列不查這條）、不是空的（寫入端沒有錨點時會刪掉單位）、整個單位不超過 16,000,000 位元組（寫入端同一個上限，見上）、位置不超過最長的筆記（帶自己雜湊的條目也一樣）；quote 不長於一則筆記、位置不超過它指名的內文（這台或這包有那份內文時；沒有時，選頭時再查一次）；段落列的 id、錨點 id、`label`／`text_cache` 長度、`detached`（子筆記的 id 與標籤名：每個 1 到 `TAG_NAME_MAX` 字、最多 `NODE_MARKDOWN_MAX / 3` 個，沒有別的鍵）；新建的列，帶來的欄位值要等於包裡的單位文字。不合 → 整包 `bundle_malformed`，什麼都不寫；資料庫不收的值（CHECK、型別、NOT NULL）也是 `bundle_malformed`，不以原始錯誤冒出來。`bundleReceivedChecks.integration.test.ts`。
- **一個頭的文字整個勝出**：它的錨點原樣採用，收的一方不重算（`resolveBodyAnchors` 的 `single`／`needs-decision`）。留下的另一個版本帶著它自己的錨點（`anchorsOfVersion`：錨點單位的頭裡，`h` 等於那個版本的那一個）。
- **兩個頭合成一份沒有人寫過的文字**：`mergeAnchors`，一個（基底與它的錨點、每個頭與它的錨點、合成的文字）的純函式，在 `anchorMerge.ts`，只由 `resolveBodyAnchors` 呼叫。外來的值一律先經 `parseAnchorUnit`／`usableFact`（一處），不合的不算任何版本的錨點、不拋例外。
  改過文字的頭說了算；它們說的位置相同就是那個位置（文字以合成文字在那裡的為準）；說的不同時成為「可能」，備選是最小的那個位置。證明與固定輸出：`properties/anchorMerge.property.test.ts`。
  產品呼叫者（migration 255 起）：人在合起來的內文上存檔時（`services/shownBody.ts` `anchorsOnShownBody` 經 `resolveBodyAnchors` → `services/nodeUpdate.ts`），先用它把每個頭的錨點放到顯示的文字上，再隨這次編輯移動、寫下。「改過文字」是以頭為單位：兩台各改不同段落時，只有一台改過的段落上的錨點，兩個頭說的位置不同，會成為「可能」等人確認（`bodyShownView.integration`「the anchors of a merged view」釘住）。
- **「重新找」（補找）**：任何節點都可以跑，同一份內文與錨點得到同一列；它是系統工作的寫入（`anchor-recovery`，`spine/systemJobs.ts`），所以不會把別台的頭清掉（有衝突的位置等人寫，`sync_unit_in_conflict`）。`FIND_BUDGET` 不改存下來的結果。
- **錨點 id 撞號**：新鑄的 48 bit；兩台仍鑄到同一個 id 時，兩個錨點對合併是同一列：`*`、`note` 各兩個頭，標記大的顯示，另一個留成衝突；兩則筆記的單位都指名它，沒有那一列的那則略過它（`anchorsReplicated`「two nodes mint the same anchor id」釘住）。
- **成本**：一次存檔多寫兩列（單位與它的標記），與錨點數無關（斷言）；讀的列多 1.3 倍上下（真 Postgres；其中一部分是提交時單位與列的檢查，對該筆記的列一趟，一部分是寫單位時找舊形狀的列）。量的時候先等派送工作做完（`awaitAllDispatchers`），再送出每一條連線的統計（`stats()`）。一個交易寫 500 則筆記的錨點：讀 1.8 倍（`anchorBulkCost`）。
  **每次存檔寫的位元組**：單位帶著每個錨點的整段字（quote 與前後文），一次內文寫入就整個重寫一次單位（加上它在 `sync_stamps` 的那一列），與改了幾個字無關：200 個錨點、單位約 62 KB 的筆記，每存一次多寫約 62 KB；字很長的筆記更多（前後文每個最多 400 個 UTF-16 單位，所以每個錨點最多約 2.4 KB 加上它的 quote）。沒改（第五輪第 5 點）；要減少得讓單位不重複帶沒變的字，和包的大小一起由傳輸那一批決定。時間印出、不斷言（PR 說明有數字）。`anchorSaveCost.integration.test.ts` 量讀寫列數（有 215 與沒有 215 的觸發器兩台比）。包的大小：`anchorBundleSize.integration.test.ts`。
- **語句觸發器走主鍵（migration 226）**：215 的 `sync_rows_made_afresh`／`sync_rows_go_with_note` 原本拿 `table_name`（`text`）比 `TG_TABLE_NAME`（`name`），主鍵用不上，每個語句讀整張 `sync_stamps`，一次有 `{標籤}` 段落的存檔隨標記數變慢（2,100 個標記時多約 2 ms，100 萬個時多約 316 ms）；226 改成 `text` 值、`UPDATE … meta` 每個鍵 `LATERAL`。`stampTriggersUseTheKey.integration.test.ts` 量同一筆寫入在 1 千／1 萬／10 萬個標記時讀的列數在常數倍內。
- **一次大量載入時快取的計畫（不是同步才有的：沒有同步也一樣）**：觸發器在一條連線上快取的計畫是表還小時做的（`note_anchor_places_is_rows` 的 `EXISTS` 整表讀 `block_anchors`）；一條連線上很快寫進很多有 `{標籤}` 段落的筆記（一次大匯入、整個空間重寫），在 autovacuum 的 `ANALYZE` 讓計畫失效之前每筆都整表讀，總成本隨筆數平方成長；單一交易的大匯入在交易結束前都是如此。量過（真 Postgres 16，`anchorBulkCost` 的種資料：2,000 則×20 個錨點，每批 100 則）：沒有批間 `ANALYZE` 時每批平均 1.65 秒、最慢 6.9 秒，有時平均 0.94 秒、最慢 1.7 秒。2026-11-23 起大量寫入（匯入路由與備份還原 `withBulkWrites`、一筆交易鑄到第 100 個版本之後、合併、`migrate()`）照現在的表規劃，並在倍數點（第 32、64、128… 筆交易；第 100、200、400… 個版本）`ANALYZE` 筆記寫入會填的表（`db.ts`，issue #2001）；一般存檔不變。錨點這一項沒有在修正之後重量，也沒有測試釘住。
- **2b-2b 可以沿用的**：收到的內文單位贏了，就以那個版本自己的錨點（`anchorsOfVersion`）重算段落列的顯示欄位與 `note_block_refs`，不必再鑄任何 id；合成的文字**不存成寫入**（下面「內文的頭合起來是檢視」），人在它上面存檔時錨點由 `resolveBodyAnchors`（`mergeAnchors`）放到顯示的文字上（`anchorsOnShownBody`）。連結綁定（`block_link_bindings`）仍是 `genesis`（5.3 第 4 題未定）。

## 內文的頭合起來是檢視（migration 255，決定 sync-merge-is-join 第 4 點）

兩台互不知情改了同一則筆記的內文：內文單位有兩個以上的頭。**同步的狀態不變**：單位仍是頭的集合（join），`content_nodes.markdown` 仍是勝出的頭的值，收包與合併都不寫任何新的寫入。
畫面顯示的文字是頭的純函式（`body.ts` `shownBodyOf`）：

| 頭 | 顯示 | 投影的列（`note_shown_bodies.kind`） |
| --- | --- | --- |
| 一個，或內容都相同 | 那份文字 | 沒有列 |
| 都說同一個基底（每個頭的 `meta.base`：寫入的那份文字的雜湊，由 PR #2317 帶上），這台握有那份文字 | 依標記由舊到新 `mergeBody` 一次算出（`resolveBody`）；乾淨 | `merged`（不是衝突） |
| 同上，但同一段兩邊都改 | 那一段是較新的頭的文字，其他段照合併；較舊的頭列為提供的版本 | `conflict` |
| 沒有共同基底（有頭沒說、說的不同、這台沒有那份文字） | 較新的頭（就是 `markdown`），不合併 | `needs-decision` |

順序只由標記決定（`compareStamps`），不看到達順序。`bodyShownView.test.ts` 對三台、三個頭、六條單向交換的全部 720 種順序窮舉：每台每種順序的單位與顯示都相同，寫入只有那三筆；同一個窮舉換成「收到時把合併結果寫回成自己的寫入」就紅（負向對照）。

**投影**：`note_shown_bodies` 一則一列，只在有第二個頭時有；`spine/syncClasses.json` 是 `derived`。只有 `services/shownBody.ts` `refreshShownBodies` 寫它，只由單位重算；它掛在其中一個頭（`sync_stamp_heads` 的外鍵，ON DELETE CASCADE）：人的寫入結束那些頭時，列跟著消失。修改包與快照不讀它（`guards/shownBodyNeverTravels`：`spine/` 與 `services/stamped{Bundle,Snapshot}*` 不提這張表；`bodyShownView.integration` 把列改掉後讀包與快照，逐位元相同）；整張刪掉再整份重算，逐位元相同。

**什麼時候要重算（契約）**：任何改變內文頭的路徑，在同一個交易裡呼叫 `refreshShownBodies`，或者讓那些頭被刪掉（外鍵帶走列）。今天改變內文頭的路徑只有三種：收修改包（`receivedDerivation.ts` 的收尾，第 0b 步）、快照加入（`stampedJoin.ts finishJoin`，在標成完成**之前**算：算失敗時加入不算完成，再收一次會再算；標成完成失敗時，列已經是頁面給的樣子）、人的寫入（結束所有頭，列跟著消失）。之後新增的路徑（例如 PR #2320 的「保留這台顯示的版本」）也照這條。

**誰讀哪一份**：只有一處回答「這則筆記現在顯示什麼內文」：`services/shownBody.ts`（SQL 用 `shownMarkdownSql`／`SHOWN_MARKDOWN_OF_*`，有 id 的用 `shownBodiesOf`，要找段落的用 `shownBlocksOf`／`shownNoteBlocks`：顯示的文字加上錨點在那份文字上的位置）。
一個人看到、搜尋、連結、匯出或交給 AI 的文字一律讀它：store 的節點列（開機、delta、`GET /api/nodes/:id`，編輯器載入的就是它）、離線副本的內文、伺服器搜尋（比對與摘要）、語意索引、連結與連結索引（`deriveFromBody`、`indexNoteLinks` 只寫顯示文字的索引列、`relinkTarget` 的候選與文字搜尋、移空間、從垃圾桶回來、備份還原後的連結）、段落列的顯示欄位與 `note_block_refs`（錨點用 `shownBlocksOf` 放到顯示的文字上）、任務行（勾完成、改時間、放進筆記、拿出筆記、刪除）、把段落搬成子筆記與收回、網站（建置、摘錄、查詢區塊）、單則匯出與 Markdown 匯出（`^id` 用顯示文字上的錨點）、備份檔（筆記的內文與錨點側檔都是顯示的文字：備份不帶頭也不帶戳記，所以還原後那則筆記只有一個頭、顯示同一份文字，沒有投影要重建；`backupFidelity`）、AI（讀筆記、範圍內容、技能筆記、側欄對話、@ 提及與回覆、選取送出、建議的基底）、複製筆記、段落引用、附件清單、標籤頁的內文、日記附加、永久刪除要清掉的媒體。
會同步或屬於歷史的讀單位（`content_nodes.markdown`）：修改包、快照、錨點單位與新錨點（量在勝出的頭上）、歷史與復原、由內文推導的屬性（那是寫入，不能從檢視推）、任務自己的內文。讀單位的檔案列在守門 `shownBodyNeverTravels` 的 `READS_THE_UNIT`，每個寫了理由；不在清單上的檔案讀這一欄就紅。
這個守門看字串，`SELECT *`／`RETURNING *` 或經過 helper 拿到的內文看不到，所以另有行為面的網：`bodyShownView.integration` 第 9 則在合併過的筆記上依序改標題、移空間再移回、丟垃圾桶再拿回、復原一次改標題、把另一則筆記改名成連結目標，每一步之後連結的邊、可見的段落列、連結索引都要等於「拿顯示的文字整份重算」（`shownBlocksOf` 加 `deriveFromBody`）的結果。

**沒有動內文的寫入**（只改標題、復原一次改標題）：內文單位沒寫，頭還在，合併的檢視照樣成立。這類寫入的推導都經過 `bodySideEffects.ts applyBodyChange`，它在推導前先問 `shownBlocksOf`：顯示的文字不是存的內文，就表示檢視還在，這時不移錨點、不寫段落列、不推屬性（那些是單位的寫入，等於把合併結果寫回），連結、段落列的顯示與錨點索引從顯示的文字推（和收包第 2 步同一個寫法），語意索引與網站的掛鉤也拿顯示的文字；備份檔也是顯示的文字。`PATCH` 的回應也是顯示的文字，和 `GET` 一致。

**人下一次編輯**：編輯器載入的是顯示的文字，存檔是一筆普通的寫入，看過所有的頭，所以頭只剩一個、投影的列消失；送到別台時別台也一樣（`bodyShownView.integration` 2、3）。勾任務、@ 回覆、搬成子筆記這些代人改內文的寫入也一樣以顯示的文字為基底存檔，存完頭就結束（「a task line only the losing head has」）。刪除、取出、搬走任務行也一樣（#2370）：`takeLineOut` 只做一次人的存檔，切斷任務連結與錨點退役（`updateNode` 的 `retireAnchors`）都在這次存檔裡、用它的戳記寫，所以內文與錨點單位的頭一起結束；之前錨點退役是存檔前單獨的一筆寫入，錨點單位有兩個頭時被 409 `sync_unit_in_conflict` 擋下。**存下的文字剛好等於勝出的頭**（拿掉的正是只有另一個頭才有的東西）：存的內文沒變，`UPDATE` 不寫戳記，頭原本會留著、檢視又把那段合回來；存檔改為用自己的戳記把內文單位再寫一次（`spine/noteConflicts.ts endHeadsOverStoredValue`），頭照樣結束（`bodyShownView.integration`「#2370」與「a save whose text is exactly the winning head's ends the heads」）。**存檔時錨點放不到顯示的文字上**（`anchorsOnShownBody` 回 null：例如投影做好之後 base 不見了）：`anchorsForSaveOver` 退回「存的內文的錨點加 `deriveChangeSet`」；只有當某個頭有、存的內文沒有的錨點會因此不見時，拒絕這次存檔（409 `shown_view_unplaceable`），不會把錨點清空（`bodyShownView.integration`「never drops them」）。

**AI 與系統的寫入**：資料庫對「不是人」的寫入（AI agent、系統工作、委派的 token），只要單位有其他頭就丟 `sync_unit_in_conflict`（migration 206，`spine/stamps.ts`）。投影 `kind = 'merged'` 的筆記也一樣：AI 讀得到合併好的文字，寫入照樣被拒，直到人存一次（「an AI agent's write to a merged note is refused」）。這是預期：只有人的寫入結束頭。要讓 AI 在自動合好的筆記上寫入，要另外決定（它的寫入要能說「我看過這些頭」）。

**基底在哪裡**：`meta.base` 的文字從這台握有的找：各頭的文字、`blobs`（這台寫過、收過、收包時被取代掉的文字，以及**每一次算出的顯示文字**：`refreshShownBodies` 寫列時同時 `putBlob`）。所以兩台在合併後的文字 M 上各自再改，下一輪交換時 M 找得到，照樣合併（「a second round of writes made over the merged view merges again」）。不讀投影自己的列當基底：投影只由單位與握有的文字決定，不依賴上一次的投影。孤兒清理保留有內文的頭指名的文字，以及目前有筆記顯示的文字（`maintenance/prune.ts`）。不限定是誰的文字、也不分工作區：合併結果只由兩邊的行組成，只在基底的行是兩邊都刪掉的，所以指名別則筆記的文字當基底，看不到那份文字；送包的一方最多從「這則合併了沒有」探知這台握不握有某份文字，看不到內容。

**搜尋的寫法**：`textSearch.ts shownTextMatchSql`。比對寫成「標題 OR 存的內文 OR id 在『顯示文字符合的投影』裡」AND「id 不在『顯示文字不符合的投影』裡 OR 標題符合」；兩個子查詢都不提外層的列，是只算一次的 InitPlan，外層的 OR 是三個索引都答得了的條件（文字索引的標題與內文、主鍵的 `id = ANY(常數陣列)`），所以是 BitmapOr。原本的寫法在 OR 裡放關聯的 `EXISTS`，排不出 BitmapOr，退成逐列比對。

**和另外兩張 PR 怎麼接**（兩張都已接上）：

- **PR #2320（有兩個版本的筆記的清單）**（已接）：`spine/` 不准讀投影（守門）。所以由 services 層讀投影再交給 spine：`services/noteConflicts.ts` 用 `shownBody.ts shownBodyKinds` 讀出 `kind = 'merged'` 的筆記 id，傳給 `spine/noteConflicts.ts conflictedNotes`／`keepShownVersions`（`mergedBodies`），它們略過那些筆記的內文單位與錨點單位（自動合好的不算衝突，不列出、也沒有東西可保留）；`keepShownVersion` 在顯示的文字不是存的內文時，先用 `shownBodiesOf` 讀這台顯示的文字、`anchorsForSaveOver` 算好錨點，再把那份文字寫成人的寫入（`keepBody`：寫顯示的文字，不是勝出的頭），寫完頭結束、列消失，筆記顯示的文字不變。`kind = 'conflict'`／`'needs-decision'` 照列（`noteConflicts.integration`「a body the note shows merged」）。
- **PR #2316（段落任務以任務為準，`taskLinesShown`）**（已接：`taskLinesShown` 用 `shownBlocksOf` 量在顯示的文字上的錨點換框；讀者先取顯示的文字再換框，守門 `taskLineExits`（也認得 `shownBodiesOf`／`shownBlocksOf`／`shownNoteBlocks`）與 `shownBodyNeverTravels`，行為面 `shownTaskLines.integration`）：兩層的組合順序是 `taskLinesShown(投影)`：先由頭算出顯示的文字（存表），再在讀的時候把任務行的框換成任務的狀態。收成一個入口：後合併的那張在 `shownBody.ts` 提供「顯示的內文」的唯一函式（JS 讀者走它，兩層都套）；SQL 讀者（搜尋、store 的節點列、連結）只讀投影，框的狀態對比對與連結沒有影響，在說明寫明。兩張的讀者清單要一致：`taskLinesShown` 目前套用的 `snapshot.ts`、`exportZip.ts`、`getNode`、`harness/scope.ts`、`servedSite.ts`、`deckTools.ts` 都已經讀投影。

**沒做到的**（釘住）：

- **在頭分岔之後才以快照加入的那台**從沒握有基底（快照帶頭，不帶舊版本；舊版本跟著歷史那一層走，還沒做），顯示較新的頭並列為衝突，其他台顯示合併；有人存一次就一致（`bodyShownView.integration`「after the heads diverged」，`it.fails`）。
- 寫入帶上 `meta.base` 的那一批（PR #2317）合併之前，產品的寫入不帶基底，所以所有第二個頭都是 `needs-decision`：今天不會自動合併；整合測試在寫入後照那一批的做法補上基底。
- 人存回的文字剛好等於勝出的頭（不等於顯示的那份；例如在合併的畫面上刪掉另一台加的段落）時，欄位沒變，觸發器不寫標記，頭不會結束，刪掉的段落又出現（`bodyShownView.integration`「exactly the winning head's」，`it.fails`；issue #2346）。
- 新錨點（段落連結、@ 提及）量在勝出的頭上：只在另一個頭才有的段落，在人存一次之前不能新建段落連結；@ 提及在勝出的頭裡找不到時不建錨點。
- 投影的真 Postgres（pgroonga）搜尋計畫：本機只有 Postgres 16 加 pg_trgm 代替文字索引驗過形狀（BitmapOr）。pgroonga 的計畫由 `properties/searchUnicode.integration.property.test.ts`「a search over notes with merged views still goes through the text index」在公開 CI 的真 Postgres 上斷言（`needsPgroonga`，PGlite 跳過）：三千則的工作區，投影空的與有列各一次、`enable_seqscan` 關與開各一次，`content_nodes` 只經文字索引與主鍵讀、`&@~` 是索引條件。
- 投影表沒有文字索引，pgroonga 對合併過的筆記逐列比對 `&@~`，比法接近子字串搜尋，和走索引的分詞不完全一樣：只影響少數合併過的筆記、只在用一個字的一部分搜尋時（`shownTextMatchSql` 的註解）。

## 看見的限制

見 PR 說明的「需要決定」。要點：晚到的撤權（4.1）在只留頭的狀態下無法讓已套用的寫入「事後作廢」，模擬找到會依到達順序而不同的結果，已用預期失敗的測試固定。
