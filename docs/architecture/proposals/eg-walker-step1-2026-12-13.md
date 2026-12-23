# Eg-walker 第 1 步：開工計畫（稽核、設計、量測、分批）

> 狀態：提案（2026-12-13；第 7 節七題**業主 2026-12-13 全照建議**；第 1 批已實作，見第 4.1 節；第 2 批見第 4 節「第 2 批進度」）
> 完成後：歸檔

> 起因：業主 2026-12-13 問「先看看怎麼開始」。路線是業主 2026-11-15 定的丙（[內文合併提案](body-history-merge-2026-11-14.md)第 9 節）：
> (1) 上線（傳輸開關打開）前留位置並開始存修改，合併照舊；(2) 影子模式；(3) 換成第 7 節的組合（Eg-walker＋Fugue＋Pijul 式衝突）。
> 這份文件只處理第 (1) 步怎麼開始。
> 上層與依據：[內文合併提案](body-history-merge-2026-11-14.md)第 5、6、9–12 節；[同步的合併只能是 join](../../decisions/sync-merge-is-join.md)第 4 點；
> [節點同步提案](node-sync-channels-2026-11-14.md)第 9 節第 8、9、11、12 項；[版本歷史跟著同步走](history-replication-2026-11-22.md)；
> [Eg-walker 量測](../../research/eg-walker-bench/report.md)、[同一點插入的先後](../../research/eg-walker-bench/tiebreak-findings.md)、[認段落身分的量測](../../research/body-merge-measurements-2026-11-15.md)。
> 稽核對象：`origin/sync/next`（2026-12-13，`6831b1e4`）。行號是這一天的；【推論】標的是沒有用程式或測試證實的判斷。

## 0. 結論（先看這裡）

1. **五項裡，真的「開關打開前不定就回不了頭」的只剩一項半，而且都很小。**
   - 同步已經有整包的版本閘門（`SYNC_DATA_SHAPE_VERSION`，兩台不同就整包拒收）、每個標籤各自的進度（`have`）、與「之後才帶的標籤補對一次」（資料形狀 37 的 `realign`）。
     所以「修改包裡的內文有種類」「修改歷史之後才開始帶」都可以晚一點做，舊節點會整包拒收並要求更新，不會亂合。
   - **回不了頭的那一項：合併規則版本沒有接到閘門上。** `CURRENT_BODY_MERGE_RULE` 從 1 改到 4，資料形狀一次都沒有跟著升；顯示的內文是每台自己算的檢視，
     規則不同的兩台會**不報錯、各自顯示不同的合併結果**，人再存一次就把它寫成真的寫入。開關打開之後，只要有一次規則變更沒有跟著升資料形狀，就收不回來。
     要補的是守門測試（第 4 節第 0 批），不是新協定。守門要鎖兩件事：常數改了就要升資料形狀，**以及合併的結果改了就要改常數**（只鎖前者擋不住「修 bug 順手改了結果、常數沒動」）。
   - **半項：來源標記的序號不得在接收端重編。** 已經做到（收到的標記原樣保留）；`adoptForeignStamp` 那條路有測試（`syncStamps.integration.test.ts:324`），
     但修改包收件那條路沒有一條測試專門鎖住它；同一點插入的先後規則依賴它。
2. **建議的格式：修改紀錄掛在版本上，一個版本一列。** 每次存檔今天已經產生一個版本（`note_versions`，帶跨節點共用的編號 `s:<來源>:<序號>:<第幾個>`）。
   第 1 步只加一張表，說明「這個版本是從哪個版本、經過哪些修改得到的」。編號、永久刪除的分代、清理、之後怎麼傳，全部沿用版本的機制，不另立一套。
3. **量到的數字（測試資料，本機 PostgreSQL；沒碰正式伺服器）：**

   | | 今天一次存檔 | 第 1 步多出來的 |
   | --- | --- | --- |
   | 時間（中位數） | 5 KB 37 ms、50 KB 50 ms、200 KB 95–102 ms | 0.75–2.0 ms（驗證編輯器送來的修改＋寫一列） |
   | 寫入的列數 | 17 | 1 |
   | 永久留下的位元組 | 一份整篇內文：5 KB 3.4 KB、50 KB 27.6 KB、200 KB 108.6 KB（壓縮後） | 約 245 位元組（修改本身中位數 27–69 位元組） |

   一則常寫的筆記一個月【推論，用論文公開的真實打字紀錄換算】：約 7,900–15,300 次存檔，修改紀錄共約 2.6–5 MB（第 3.3 節）；
   同一段時間今天的版本歷史已經存了約 150–540 MB（每次存檔一份整篇，壓縮後）。**第 1 步加的量約是今天版本歷史的 1–2%。**
4. **要業主決定的題目在第 7 節**，共七題；最急的是第 1 題（第 0 批的守門要不要在開關打開前做）。

---

## 1. 稽核：提案第 5 節「上線前要定的五項」在 sync/next 上做到哪裡

| # | 項目 | 狀態 | 開關打開前不定，會不會回不了頭 |
| --- | --- | --- | --- |
| 1 | 修改包裡的內文有種類、有版本 | **部分**（換一種做法達成） | 不會（理由見下） |
| 2 | 每一筆修改的編號方式（來源＋序號，接在哪幾筆之後） | **部分**（寫入層級已有；字元層級沒有） | 半項：序號不得重編，已做但沒有專門的守門 |
| 3 | 合併規則跟著同步協定的版本走 | **沒做**（常數有，沒有人讀） | **會** |
| 4 | 同一點兩邊同時插入誰在前 | **只在研究台**（規則查清楚、沒有進產品；產品現在也不需要它） | 不會（第 3 步才用） |
| 5 | 程式產生的修改用算出來的編號 | **部分**（自動建立的列有；自動改內文沒有） | 不會（第 3 步才用） |

### 1.1 第 1 項：內文有種類、有版本

- 內文在同步裡是 `content_nodes` 的一個單位 `body`，值是整篇文字（`packages/backend/src/spine/stampedMerge/dbUnits.ts:375` 的 `fields: { … body: "markdown" …}`）。值本身**沒有**「種類」欄位。
- 但整個修改包、快照頁、快照串流的第一行都帶 `dataShape`，收件端版本不同就**整包拒收**：
  `packages/backend/src/spine/stampedImport.ts:361`（快照頁，`join_data_shape`）、`:733`（修改包，`bundle_data_shape`）、`packages/backend/src/services/stampedSnapshotStream.ts:164-167`、
  `packages/backend/src/services/peerExchange.ts:534`。升版的規則寫在 `packages/backend/src/spine/syncDataShape.ts:1-9`，現在是 37（`:121`）。
- 之後加「一串修改」這種內容，就是一次資料形狀升版：舊節點整包拒收、要求先更新。這正是提案要的「停下並請使用者更新，不亂合」，只是粒度是整包而不是一個值。
- **判斷**：不需要在值上另外加種類；第 1 步不改內文單位的形狀。已做到提案要的效果，所以標「部分（換一種做法達成）」。

### 1.2 第 2 項：每一筆修改的編號

已有的（寫入層級）：
- 每筆根交易一個標記：來源節點、該工作區的下一個序號、邏輯時鐘、作者、裝置（`packages/backend/src/spine/stamps.ts:1-6`、型別 `:29-33`）。
- **收到的標記原樣保留**：`ForeignStamp`「its origin, sequence number and clock are kept exactly as received」（`stamps.ts:34-35`）。這是同一點插入規則的硬要求（[tiebreak-findings](../../research/eg-walker-bench/tiebreak-findings.md)第 4 點）。
- 「接在哪幾筆之後」在單位層級已有兩份：
  - 每筆寫入帶 `saw`（寫的當下看過這個單位各來源的最大序號，`packages/backend/src/spine/stampedMerge/README.md:85,93,116`）；
  - 內文的寫入另外帶 `meta.base`：寫的人當時根據的那份文字的 SHA-256（migration 250，`packages/backend/db/migrations/250_body_write_carries_its_base.sql:1-10`）。
- 版本有跨節點共用的編號：`s:<來源>:<序號>:<第幾個>`（`packages/backend/src/spine/noteVersions.ts:84-92`；表在 `packages/backend/db/migrations/220_note_versions.sql:115-152`）。

沒有的：
- **字元層級的編號**。Eg-walker 每個插入的字元要有自己的身分；研究台的規則是「(來源, 序號) 升冪」，但那裡的序號是每個字一號（[tiebreak-findings](../../research/eg-walker-bench/tiebreak-findings.md)第 49–51 行）。
  Onden 的序號是每筆交易一號，所以要定成 **(來源, 交易序號, 這筆交易裡這則筆記的第幾個版本, 這個版本裡的第幾個字)** 字典序（第 2.2 節；一筆交易可以對同一則筆記產生不只一個版本，`noteVersions.ts:84-92` 的 `ordinal`）。【推論】這和研究台的規則等價：同一來源的交易序號只增不減，交易內的字依序編號。
- **`meta.base` 是文字的雜湊，不是版本的編號**。同一份文字出現在兩個版本（改回原樣）時，只靠雜湊分不出接在哪一個之後（第 2.3 節、第 7 節第 5 題）。
- **編輯器送來的修改用完就丟**：前端每次存檔把期間的修改合成一個 CodeMirror ChangeSet 送出（`packages/frontend/src/lib/editorChangeLog.ts:50-57`），後端只在筆記有段落錨點時拿來搬錨點（`packages/backend/src/services/blockAnchors/store.ts:506-507`），不存。

### 1.3 第 3 項：合併規則版本的閘門

- 常數在 `packages/backend/src/services/eventLog/bodyMerge.ts:298-303`：`CURRENT_BODY_MERGE_RULE = 4`。註解說「the sync version gate … reads it」，**實際上沒有任何程式讀它**：
  全 repo 只有 `mergeBody`／`mergeUnits` 拿它當預設參數（`bodyMergeMoves.ts:206,406-407`）、`eventLog/index.ts:6` 轉出、一條測試（`packages/backend/src/test/bodyMergeMoves.test.ts:127`）。
- 規則從 2（2026-11-15）、3（2026-11-19）到 4（2026-12-06，commit `c9378221`），`syncDataShape.ts` 的升版說明一次都沒提到合併規則。
- 為什麼會回不了頭：顯示的內文是每台自己算的檢視（`packages/backend/src/spine/stampedMerge/body.ts:1-12`、`packages/backend/src/services/shownBody.ts:46-53` 直接呼叫 `mergeBody`），
  不是同步的狀態。兩台規則不同、資料形狀相同時，同一組頭會**不報錯地**顯示成不同的文字；人存下顯示的文字，那筆就成了真的寫入，傳到每一台。
- 過時的說法（第 0 批順手修）：`stampedMerge/body.ts:1-2` 寫「rule version 2」；[節點同步提案](node-sync-channels-2026-11-14.md)第 105 行的 `BODY_MERGE_RULE_VERSION`（`distributedSync/types.ts`）已不存在
  （[decisions-core-sync.md](../../agents/decisions-core-sync.md)第 274 行已註記改名）。

### 1.4 第 4 項：同一點兩邊同時插入誰在前

- 規則已查清楚並在研究台驗證：FugueMax 的右原點＋「(來源節點 id, 序號) 升冪、小的在左」（[tiebreak-findings](../../research/eg-walker-bench/tiebreak-findings.md)；
  [內文合併提案](body-history-merge-2026-11-14.md)第 10 節）。產品程式裡沒有（`packages/*/src` 搜 `Fugue`、`tiebreak` 都沒有相關結果）。
- 它只在「重播出文字」時用到，存的是「位置＋接在哪幾筆之後」，不含規則的產物。第 1 步只存、不重播，所以**第 1 步不需要它**；第 2 步（影子模式）開始重播之前要定案。
- 但規則的輸入要現在就存對：(來源, 交易序號, 字的序號) 與「接在哪幾筆之後」（第 2.2 節）。

### 1.5 第 5 項：程式產生的修改用算出來的編號

- 自動建立的列已有：`packages/backend/src/services/derivedIds.ts:1-23`（migration 201，v5 UUID）。
- 自動改**內文**的背景工作有兩個：段落標記修復（`packages/backend/src/spine/systemJobs.ts:58-64`，`NODE_UPDATED`）與 PDF 轉頁（`:87-89`，只在伺服器跑）。
  它們的寫入用本機的標記，兩台各自做同一件事會是兩筆不同的寫入。今天合併時「內容相同就算一筆」（`stampedMerge/body.ts` 的 `resolveBody` 用 `sameContent`），所以沒事；
  **換成乙之後**，兩筆「插入同一段字」會變成插兩次。【推論】
- 第 3 步要用的「撤掉輸的那邊」那筆修改（提案第 7.2 節第 4 點）完全還沒有。
- 第 1 步的處理：這兩個工作寫的修改照樣存，但標成「系統」（第 2.1 節 `source`），第 3 步之前再決定怎麼給固定編號。不影響第 1 步。

### 1.6 上線閘門現況

- 傳輸開關是 `ONDEN_PEER_TRANSPORT=1`（`packages/backend/src/services/peerAdmission.ts:92-94`）；永久刪除重做第 1–6 批合完之前，伺服器在開關打開時拒絕啟動
  （`PERMANENT_DELETE_BATCHES_1_TO_6_MERGED = false`，`:100`；`transportStartProblem` `:105-109`）。所以今天同步仍關著，合併規則仍可以照「同步關著」的條件改。
  （2026-12-14 補：閘門 PR 把那個常數改成 true；正式站的 `ONDEN_PEER_TRANSPORT` 仍不設，所以正式站的同步仍關著。）

---

## 2. 第 1 步的設計

### 2.1 存在哪、什麼格式

**新表 `note_body_edits`（一個 body 版本至多一列）。** 草案（欄位名在實作 PR 定）：

| 欄位 | 內容 | 理由 |
| --- | --- | --- |
| `workspace_id`、`note_id`、`gen` | 同 `note_versions` | 永久刪除的分代（migration 266）照抄 |
| `version_key` | 這次修改**得到**的版本；主鍵（`note_id`, `version_key`）；外鍵到 `note_versions` 的（`note_id`, `unit`='body', `version_key`）`ON DELETE CASCADE` | 編號沿用版本的；版本刪就跟著刪 |
| `parent_keys` | 修改**所根據**的版本（通常一個） | 「接在哪幾筆之後」 |
| `parent_by` | `editor`（之後前端送版本編號）或 `hash`（由 `meta.base` 的雜湊找到） | 第 2.3 節的不確定性要看得出來 |
| `source` | `typed`（編輯器的 ChangeSet，驗證過）、`derived`（比對換算）、`system`（背景工作，經比對換算） | 影子模式要能分開統計；第 1.5 節 |
| `lands` | `exact`（根據的版本套上修改＝這個版本）或 `merged`（這個版本是甲把這筆修改和伺服器上較新的內文合起來的結果） | 離線佇列晚到的存檔 |
| `ops` | `[[位置, 刪幾個, 插入的字], …]`，位置以**根據的版本**為座標，由前往後、不重疊 | 研究台量過比 ChangeSet.toJSON 小約 15%（第 3.1 節） |

- **位置單位：UTF-16**（建議，第 7 節第 2 題）。理由：編輯器的 ChangeSet、JavaScript 字串、段落錨點（`block_anchors.from_utf16`）、研究台原型（`bench/src/proto/engine.ts:6`）都是 UTF-16，不用換算。
  收件檢查加一條：不得切開代理對（沿用 `@onden/markdown` 的 `hasLoneSurrogate`）。
- **字元的身分**：第 i 個插入的字＝（版本的來源, 交易序號, 版本的第幾個, i）。不另存；由 `version_key` 與 `ops` 算得出，所以不佔空間。
- **刪掉的字不存內容**：刪幾個就夠重播。要「撤掉某一邊」時，從根據的版本的全文取（全文本來就在版本裡）。
- 一個版本一列（不是一次打字一列）：編輯器本來就是每次存檔送一個合成好的 ChangeSet（`editorChangeLog.ts:50-57`），存檔之間的打字順序前端已經合掉。
  【推論】對合併的影響：同一次存檔期間（停手 1.5 秒以內）自己打了又刪的字不會出現，別人不可能在那 1.5 秒裡和它並行，所以不影響合併結果。
- **建立**（`kind = 'created'`）不寫修改：重播可以從任何一份完整內文起步（提案第 5 節），建立時的全文就在版本裡。省掉每則筆記一列全文大小的修改。

### 2.2 編號與「接在哪幾筆之後」

- 不新增編號：用版本的 `version_key`（`s:<來源>:<序號>:<第幾個>`）。它在寫的那台由該筆交易的標記算出（`noteVersions.ts:84-92`），之後跟著版本原樣傳（版本歷史提案第 2.2 節），各台相同。
- 「接在哪幾筆之後」用版本編號，不用文字雜湊、也不用 `saw`：
  - `saw` 說的是**伺服器**寫入當下看過哪些，離線佇列晚到的存檔，編輯器根據的是更早的文字；
  - 雜湊分不出兩個文字相同的版本（第 2.3 節）。
- 同一點插入的規則的輸入因此是（來源, 交易序號, 第幾個版本, 第幾個字）的字典序；第 1.4 節。

### 2.3 和 note_versions、來源標記的關係

- 版本是「存了什麼」，修改紀錄是「怎麼從上一個變過來」。兩者同一筆交易寫：存檔在 `recordVersion` 之後（`packages/backend/src/services/nodeUpdate.ts:556-564`），在 `applyBodyChange` 之前（`:591`）。
- 根據的版本怎麼找：
  - 今天：寫入的 `meta.base`／事件的 `base_hash` 就是根據的文字的 SHA-256，和 `note_versions.content_hash`（＝`blobs.hash`＝內文的 SHA-256，`packages/backend/src/services/blobs.ts:29-37`）是同一種值。
    找同一則筆記、同一代、`content_hash` 相同、最新的那個版本，記 `parent_by = 'hash'`。
  - 改回原樣時（兩個版本文字相同）會挑錯，但挑錯的兩個版本文字相同，**第 1 步存的修改仍然套得出正確文字**；錯的是並行關係，只影響之後的重播。【推論】
  - 之後：前端在存檔時送它載入的版本編號，記 `parent_by = 'editor'`（第 7 節第 5 題；前端今天不知道版本編號，要另做一批）。
- 來源標記不動：修改紀錄不是同步的單位（不進 `UNIT_SOURCES`），不帶自己的 `saw`、`parts`，所以永久刪除重做的「一個號碼收齊才算握有」（migration 260 的 `parts`）完全不受影響。
  它和版本一樣是「寫下就不改、身分唯一、收到沒有才寫」的集合，聯集就是 join（[sync-merge-is-join](../../decisions/sync-merge-is-join.md)第 1 點）。

### 2.4 寫入點：只有一處

- 所有改既有筆記內文的寫入都經過 `applyBodyChange`（`packages/backend/src/services/bodySideEffects.ts:67`），由守門測試鎖住（`packages/backend/src/test/guards/bodyAnchors.guard.test.ts:1-8`；
  例外清單是空的）。呼叫者四個：`nodeUpdate.ts:591`（REST PATCH、AI 工具、建議的接受、任務頁、匯入、倒帶…都經 `updateNode`）、`packages/backend/src/services/eventRestore/restore.ts:874`（還原）、
  `packages/backend/src/services/noteConflicts.ts:98`（解衝突存下顯示的文字）、`packages/backend/src/modules/importers/notion/database.ts:440`（Notion 資料庫匯入）。
- 修改紀錄就寫在 `applyBodyChange` 裡，和段落錨點同一處、同一筆交易：
  1. 這筆交易有沒有 body 版本（`note_version_positions` 以這筆交易的來源與序號查，見 migration 220 的索引 `note_version_positions_at_idx`）；沒有就不寫（例如收到的修改包，那些版本是別處產生的，`noteVersions.ts:9-11`）。
     一筆交易可能有不只一個 body 版本，要逐一定好誰拿哪一列：
     - 內文改了的那一版（`updated`／`restored`，`content_hash` ＝ 存下的文字的雜湊）：這一步以下的做法。
     - 衝突時另存的那一版（`set_aside`，`nodeUpdate.ts:514-518`、`:554-556`；只在保留現有文字的復原遇到衝突時出現，存的是復原要放回、但沒放進去的文字）：
       從根據的文字換算到它，記在它身上（`exact`）；同一筆交易的 `updated` 那一版照第 3 點換算。
     - 只改標題的那一版（`nodeUpdate.ts:512` 標題變了也產生 body 版本；白板改名 `canvasNodes.ts:37`、任務改名 `tasksStore.ts:409` 不經過 `applyBodyChange`）：
       文字沒變，寫一列 `ops = []`、`parent_keys` 是上一版。不寫的話，之後的存檔用雜湊找到的根據版本會是這一版，而它沒有「接在誰之後」，鏈就斷了。
     - 「有 body 版本卻沒有修改紀錄」的計數只豁免 `created`（第 2.1 節）與收到的版本；上面三種都要有列，計數才能在每條產品路徑斷言為 0。
     - 寫修改紀錄**不得讓存檔失敗**：它在存檔的交易裡，丟例外會讓整筆存檔回滾。找不到版本、驗證不過、換算出錯都退一步（換算、或只計數不寫），不丟；資料庫限制只放一定成立的（外鍵到同一筆交易剛寫的版本）。
  2. **先比對**：有編輯器的 ChangeSet，就用和錨點相同的驗證（`packages/backend/src/services/blockAnchors/changes.ts:75-84` `verifiedEditorChanges`）檢查它是否把**根據的文字**變成**存下的文字**。
     根據的文字：有 `baseMarkdown` 用它（離線佇列），否則是被取代的那份（`previousMarkdown`）。過了就 `source = 'typed'`。
  3. **再換算**：沒有或驗證不過，就先比行、再比字算出修改，`source = 'derived'`（背景工作是 `system`）。
     `deriveChangeSet`（`changes.ts:47`）會把相隔不到 4 個字的兩處合成一處、重寫中間沒變的字（`changes.ts:36`）：搬錨點無所謂，但對修改紀錄來說會讓沒改的字換了身分，
     所以存的版本要用**不合併**的變體（研究台 `bench/src/step1/traceVolume.ts` 的 `derive`；實作時放進 `changes.ts` 共用，不另寫一份）。
  4. 根據的文字和存下的文字不是一路套出來的（甲在伺服器合併了別人的修改，`nodeUpdate.ts:464-465`）：存編輯器那段，`lands = 'merged'`。
     另外一邊（伺服器較新的那幾版）各自已經有自己的列；影子模式要的「分岔點、兩支各自的修改」都在。
- 錨點搬動和修改紀錄共用同一個已驗證的 ChangeSet，CPU 只多一次（今天只在有錨點時驗證）。

### 2.5 非編輯器寫入：先比對再換算

| 寫入 | 今天送來什麼 | 第 1 步存什麼 |
| --- | --- | --- |
| 編輯器存檔（網頁、桌面、手機） | 整篇＋`base_markdown`＋ChangeSet（`packages/frontend/src/lib/data/noteWriter.ts:237`） | 驗證過的 ChangeSet，`typed` |
| 舊版客戶端、沒有 ChangeSet 的存檔 | 整篇 | 比對換算，`derived` |
| AI（MCP 工具、API 金鑰的建議被接受） | 整篇或文字修補（`markdownPatch`） | 比對換算，`derived`（修補今天在鎖內解成整篇，`nodeUpdate.ts:95-97`） |
| 匯入（單筆、資料夾、Notion） | 整篇 | 比對換算，`derived` |
| 任務頁改任務行 | 整篇 | 比對換算，`derived` |
| 還原（`restoreEvent`） | 由歷史算出的整篇 | 比對換算，`derived`；版本的 `kind` 已是 `restored` |
| 解衝突存下顯示的文字 | 整篇 | 比對換算，`derived` |
| 段落標記修復、PDF 轉頁 | 整篇 | 比對換算，`system` |

換算的成本見第 3.1 節（中位數 0.16–0.23 ms）。

**換算要是確定的。** 換算只在產生那個版本的那一台做一次，結果當資料存、之後原樣傳；收的那台只驗證（第 2.6 節），不重算，所以各台的修改紀錄相同不靠換算確定。
但仍要求它是 (根據的文字, 存下的文字) 的純函式，理由有二：第 3 步要給背景工作的修改固定編號（第 1.5 節），兩台各做同一次修復時要算出同一串修改才認得出是同一筆；測試與影子模式要能重算對照。
所以：上限只看大小、不看時間（今天的 `CHAR_DIFF_BUDGET` 就是大小，`changes.ts:24`；`diff` 套件不傳逾時參數），不讀時鐘或隨機數；`diff` 套件升版會改變換算結果，升版只影響之後的新列，舊列不重算。

### 2.6 收包怎麼帶

- **第 1 步不帶**：表在 `packages/backend/src/spine/syncClasses.json` 登記為 `separate`、「not carried yet」，和 `note_versions` 第 1 批一樣（`syncClasses.json:301-304`）。不升資料形狀。
- **之後跟著版本一起帶**：版本歷史提案第 3.2 節的修改包項目 `{kind: "version", …}`，加上它的修改紀錄（可有可無）；快照的 `history` 層同理（同提案第 3.1 節）。
  標籤用同一個 `note_versions` 的歷史數字，不另開一個（同提案第 3.3 節的理由：多一個數字就多一個可能留洞的地方）。
  - 帶的那一批要升資料形狀（舊節點讀不懂多出的欄位）。
  - 一頁上限 4 MiB（`packages/backend/src/spine/stampedBundle.ts:37`）；一列約 0.25 KB，不構成問題。
  - 收件檢查（信任界線第一層）：`lands = 'exact'` 的，收件端用自己握有的根據版本全文套一次，必須等於那個版本的全文雜湊，否則只捨棄該列修改並記錄筆數；位置不切開代理對；`parent_keys` 指同一則筆記、同一代。
  - 收到時根據的版本還沒到（版本列先到、內容後到，同提案第 3.4 節）：修改照樣存，驗證延到內容到齊時；驗證不過就只丟那一列的修改、留版本，並記錄筆數。
    丟不丟只能看那一列與它根據的版本全文（兩者各台相同），不能看到達順序或這台的狀態，否則有的台留、有的台丟，集合就不再是 join。
  - 分段收包（收件匣）：跟著版本走同一條路。歷史第 4 批（#2327，疊在第 3 批 #1988 上，都還開著）在分段時把每頁的版本存在頁旁、最後一步才動數字；修改紀錄放進同一份頁旁的資料，不另開一種收件匣的列。
  - 手機與桌面版（PGlite）跑同一套 migration 與 `applyBodyChange`，所以第 1 批起它們也會自己產生修改紀錄；表與觸發器要在 PGlite 那一輪測試也跑過。
- 已經加入的節點：歷史數字從 0 開始（同提案第 3.3 節），所以加帶修改紀錄的那一版，舊的修改也會補送。

### 2.7 永久刪除怎麼清

- 不另寫清理：外鍵到 `note_versions` 並 `ON DELETE CASCADE`；版本本身對 `content_nodes` 也是 `ON DELETE CASCADE`（migration 220 第 118 行），永久刪除刪掉筆記那一列時連帶清掉（收到別台的永久刪除也一樣，版本歷史提案第 6 節）。
- 隱私：修改紀錄裡有插入的原文，所以「永久刪除後一個字都不留」要靠這條外鍵串聯成立。第 1 批的驗收第③點要直接查 `note_body_edits` 沒有那則筆記的列，
  不能只查版本；修改紀錄不放進 `blobs`，所以 `deleteUnreferencedBlobs` 與它無關。
- 分代：`gen` 照抄版本的（migration 266 的觸發器規則）；收到別的代的修改，和版本一樣拒寫。
- 救回（`dbRescue.ts`）不涉及：修改紀錄不是單位。

### 2.8 要不要升資料形狀

- 第 0 批：不升（只加守門）。下一次合併規則變更時才升。
- 第 1 批（存）：不升（不帶）。
- 帶的那一批：升。號碼排在歷史第 3、4 批之後（#1988 預定 38、#2327 預定 39；sync/next 現在 37）。
- **migration 號碼**：第 1 批要一個新 migration。sync/next 目前到 303；301 留給 #1988；#2327 的 `300_note_versions_waiting.sql` 和 sync/next 的 300 撞號，合併前會改號。
  所以第 1 批開工時取「當時 sync/next 最大號＋1，並避開開著的 PR 已佔的號」，今天看是 304 起、但要先和 #2327 的新號錯開；不在這份文件先佔號。

### 2.9 會動到的檔案

| 批 | 檔案 |
| --- | --- |
| 0 | `packages/backend/src/spine/syncDataShape.ts`（記錄「合併規則 → 資料形狀」的對照）、`packages/backend/src/services/eventLog/bodyMerge.ts`（改註解）、`packages/backend/src/spine/stampedMerge/body.ts`（改註解）、新守門測試、[節點同步提案](node-sync-channels-2026-11-14.md)第 105 行、[decisions-core-sync.md](../../agents/decisions-core-sync.md) |
| 1 | 新 migration（`note_body_edits`、外鍵、分代觸發器、`version_misses` 同類的「有版本卻沒修改」計數）、`packages/backend/src/spine/syncClasses.json`、`packages/backend/src/services/bodySideEffects.ts`、`packages/backend/src/services/blockAnchors/changes.ts`（不合併的換算變體）、`packages/backend/src/spine/noteVersions.ts`（交易內的版本編號給 `applyBodyChange` 用）、只改標題的版本寫空修改的那兩處（`packages/backend/src/services/canvasNodes.ts`、`packages/backend/src/services/tasksStore.ts`）、`npm run db:types` 產生的型別、測試 |
| 2 | 前端 `packages/frontend/src/lib/data/noteWriter.ts`、`packages/frontend/src/lib/editorChangeLog.ts`（送根據的版本編號）、後端讀它（`nodeUpdate.ts`）、`changes/`（使用者看不出差別時寫「不需要更新說明」） |
| 3（帶） | `packages/backend/src/spine/stampedBundle.ts`、`packages/backend/src/spine/stampedImport.ts`、`packages/backend/src/spine/snapshotSql.ts`、`packages/backend/src/spine/syncDataShape.ts`、收件檢查（和 `dbUnits.ts` 的 `check` 放一起）；依賴版本歷史第 3、4 批 |

### 2.10 和即時共編（@codemirror/collab）的關係

即時共編的實驗（#1440，已關；分支 `feat/realtime-collab-experiment`，另一個工作階段正在 `feat/realtime-collab` 上重做）是伺服器裁決：
房間收下每個人的 ChangeSet、排成一條確認過的順序，再「每個作者一次存檔」交給一般的存檔路徑（該分支 `modules/collab/room.ts` 檔頭：`RoomStore.write` → `updateNode` → `applyBodyChange`；
`write` 帶 `base`、`text` 與 `changes: ChangeSet`，`text` 就是 `changes` 套在 `base` 上）。所以：

- **不另開寫入點**：房間的存檔經過第 2.4 節同一處，修改紀錄自然有一列；房間裡同一個作者連續確認的修改合成一列（房間本來就這樣合，`last.changes.compose`），換作者就換一列。
- **房間要把確認過的 ChangeSet 當 `body_change` 送、`base` 當 `baseMarkdown` 送**：這樣存下的是房間確認過的修改（`typed`，`exact`），不是事後比對換算的（`derived`）。實驗分支已經這樣送（`modules/collab/rooms.ts` 的 `storeFor`：`bodyChange: { changes, device: "collab-room" }`、`baseMarkdown: base`）；重做時要留著，並加一條測試鎖住「房間的存檔記成 `typed`」。
- **根據的版本由房間給**：房間在伺服器上、知道上一次存檔產生的版本編號，所以房間的存檔不用等第 2 批前端的工作，可以直接記 `parent_by = 'editor'`（或另取一個值，在第 1 批定）。
- 房間裡沒有並行（伺服器已排好順序），修改紀錄裡的並行只來自不同節點（房間所在的那台和離線的裝置）。房間存檔時伺服器上已有別人較新的文字（`room.ts` 的「a save that met another writer's change」），就是第 2.4 節第 4 點的 `lands = 'merged'`。
- 影子模式與第 3 步：房間的 OT 只管房間裡的那幾個人；跨節點仍由修改紀錄合併。【推論】第 3 步換成 Eg-walker 之後，房間可以改成直接用同一份修改紀錄，這是第 3 步計畫的題目，第 1 步只要上面兩點（送 ChangeSet、送根據的版本）不被重做的分支省掉。

---

## 3. 量測（提案第 6 節第 1 步的驗收數字）

全部在雲端機器的本機 PostgreSQL 16（空的測試資料庫）與 Node v22；**沒有連任何正式伺服器**。腳本與原始數字：

- `docs/research/eg-walker-bench/bench/src/step1/traceVolume.ts` → `bench/out/step1-trace.json`（論文的打字紀錄，換算存檔次數與大小）
- `docs/research/eg-walker-bench/bench/src/step1/saveCost.measure.ts`（＋同資料夾的 `vitest.step1.config.ts`）→ `bench/out/step1-save-cost.json`（真的存檔路徑）

### 3.1 用論文公開的打字紀錄換算

做法：逐鍵紀錄照 Onden 的存檔規則（停手 1.5 秒存一次，`packages/frontend/src/lib/persistScheduler.ts:35-41` 的 `overview`，用在 `packages/frontend/src/lib/data/draftActions.ts:37`）切成存檔，
每次存檔把期間的修改合成一個 ChangeSet，和編輯器送出的一樣。automerge-paper 的時間不是真實打字時間（二十幾萬筆都在一秒內），改用 seph-blog1 的比例（每 17 筆按鍵存一次）。

| | seph-blog1（一篇部落格，90 天內 18 天有寫） | automerge-paper（一篇論文） |
| --- | --- | --- |
| 按鍵紀錄 | 137,154 筆 | 259,778 筆 |
| 完成時的長度 | 56,769 字 | 104,852 字 |
| 存檔次數 | 7,894（有寫的日子平均 439 次） | 15,282（換算） |
| 每次存檔改了幾處 | 中位數 1、p95 2、最多 22 | 中位數 1、p95 3、最多 13 |
| 一筆修改的大小（三元組 JSON） | 中位數 27 B、p95 84 B、合計 318 KB | 中位數 31 B、p95 47 B、合計 456 KB |
| 一筆修改的大小（ChangeSet.toJSON） | 中位數 35 B、合計 377 KB | 中位數 36 B、合計 524 KB |
| 今天每次存檔存的整篇（未壓縮） | 中位數 37 KB、合計 **286 MB** | 中位數 76 KB、合計 **1,000 MB** |
| 驗證編輯器的 ChangeSet（CPU） | 中位數 0.05 ms、p95 0.16 ms | 中位數 0.09 ms、p95 0.16 ms |
| 沒有 ChangeSet 時比對換算（CPU） | 中位數 0.16 ms、p95 0.46 ms | 中位數 0.23 ms、p95 0.47 ms |

- 換算出來的修改處數（中位數 1–2）和編輯器送的（中位數 1）差不多，所以 `derived` 的紀錄不會比 `typed` 粗多少（這兩份紀錄都是單人連續打字；AI 改寫一大段時會粗很多，沒量）。
- 一次把 10 萬字從空白貼進來（automerge-paper 只切一次存檔時）比對要約 98 ms；實作時從空白開始的直接記成一筆插入，不跑比對。

### 3.2 真的存檔路徑

做法：在測試資料庫建一則筆記（內文是 seph-blog1 的真實英文，重複到 5／50／200 KB；只用重複句子時壓縮率不真實），
每次存檔在中間插一段字、近尾刪 6 個字，照前端的格式送 `PATCH /api/nodes/:id`（帶 `base_markdown` 與 `body_change`）。前 2 次暖機，量後 15 次。
「第 1 步多出來的」＝驗證 ChangeSet＋在原型表寫一列的一筆交易，減去同一條連線上一筆空交易。跑了 4 輪，數字穩定（範圍列在括號）。

| 筆記大小 | 今天：時間中位數 | 今天：寫入列數 | 今天：資料庫多了（含未 vacuum 的舊列） | 今天：永久留下的整篇（壓縮後） | 第 1 步：時間 | 第 1 步：列數 | 第 1 步：一列大小 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 5 KB | 37 ms（37.2–39.4） | 17 | 16.5 KB | 3.4 KB | 0.75–0.88 ms | 1 | 243 B |
| 50 KB | 50 ms（49.8–54.7） | 17 | 114 KB | 27.6 KB | 0.93–1.19 ms | 1 | 244 B |
| 200 KB | 95–102 ms | 17 | 441 KB | 108.6 KB | 1.60–2.01 ms | 1 | 245 B |

- 第 1 步多出來的時間約是今天一次存檔的 **2%**；量的是獨立交易（含一次 commit），併進存檔本身的交易後只會更少【推論】。
- 「一列大小」是 `pg_column_size` 的整列（含列標頭）；修改本身 66–69 B。另有主鍵索引一筆，約 80 B【推論：由欄位寬度估】。
- 「今天：資料庫多了」裡大部分是內文欄位整份改寫留下的舊列，vacuum 後會回收；永久留下的是版本的整篇（`blobs`）。
- 沒量：手機（PGlite）上的時間；瀏覽器版每次存整份資料庫的影響（版本歷史提案第 6 節已指出歷史會原樣加進那份）。

### 3.3 一則常寫的筆記一個月

【推論，用 3.1 與 3.2 的數字相乘；不是量到的】

- 每次存檔：一列約 245 B＋索引約 80 B ≈ **0.33 KB**（修改中位數 27–36 B 時）。
- 寫得像 seph-blog1 那樣密（有寫的日子 439 次）、一個月寫 18–20 天：約 **7,900–8,800 列、2.6–2.9 MB**。
- 寫得像 automerge-paper（一篇論文、換算 15,282 次存檔）都擠在一個月：約 **15,300 列、5 MB**。
- 對照：同一段時間今天的版本歷史已經存每次存檔的整篇，seph-blog1 是 286 MB 未壓縮（約 150 MB 壓縮後，以 3.2 節的壓縮率 54% 換算）。
  **修改紀錄約是今天版本歷史的 1–2%（seph-blog1：2.6–2.9 MB 對約 150 MB；automerge-paper：約 5 MB 對約 540 MB）。** 決定「修改先全部永久保留」（提案第 9 節第 4 點）的空間顧慮，主要在版本的整篇，不在修改紀錄。

### 3.4 正式伺服器要量的（唯讀查詢；給業主或部署時跑，這次沒跑）

```sql
BEGIN READ ONLY;
-- (1) 每則筆記每個月存了幾個 body 版本：前 20 名（「常寫的筆記」的實際存檔次數）
SELECT note_id, left(at, 7) AS month, count(*) AS versions
  FROM note_versions WHERE unit = 'body' GROUP BY 1, 2 ORDER BY versions DESC LIMIT 20;
-- (2) 同樣這些筆記，版本的整篇佔了多少（壓縮後）
SELECT v.note_id, count(*) AS versions, pg_size_pretty(sum(pg_column_size(b.content))) AS stored
  FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
 WHERE v.unit = 'body' GROUP BY 1 ORDER BY sum(pg_column_size(b.content)) DESC LIMIT 20;
-- (3) 誰寫的：人、AI、自動（決定 derived 的比例）
SELECT author_kind, kind, count(*) FROM note_versions WHERE unit = 'body' GROUP BY 1, 2 ORDER BY 3 DESC;
-- (4) 整張版本表與內文 blob 現在多大
SELECT pg_size_pretty(pg_total_relation_size('note_versions')) AS versions, pg_size_pretty(pg_total_relation_size('blobs')) AS blobs;
-- (5) 實際的衝突數（影子模式的對照基準）
SELECT left(created_at::text, 7) AS month, count(*) FROM domain_events WHERE event_type = 'BODY_CONFLICT' GROUP BY 1 ORDER BY 1;
ROLLBACK;
```

【推論】`note_versions.at` 是文字（`note_version_at(now())`，`noteVersions.ts:98`），前 7 個字是年月；部署前在測試資料庫確認格式。

---

## 4. 分批計畫（每批一個 PR）

| 批 | 內容 | 驗收 | 前置 |
| --- | --- | --- | --- |
| **0** | 合併規則接上閘門：`syncDataShape.ts` 記一張「每個合併規則版本 → 它生效時的資料形狀」的表；守門測試：`CURRENT_BODY_MERGE_RULE` 必須在表上、而且對應的資料形狀 ≤ 現在的、每多一個規則資料形狀嚴格變大；規則變更沒有新的一列就失敗。**另加一條釘住結果的測試**：一組固定的 (base, incoming, current)（`test/helpers/bodyMergeWriters.ts` 用固定種子產生，加上既有測試裡的反例），對現行規則算 `mergeBody` 的全部輸出，雜湊寫在測試裡、標上規則號碼；結果變了而常數沒變就失敗（常數守門只擋「改了常數忘了升形狀」，擋不住「改了結果忘了改常數」）。同一批補一條測試鎖住「修改包收件時標記序號原樣保留」（第 1.2 節；`adoptForeignStamp` 那條路已有）。改掉三處過時的註解與文件 | 兩條守門各自「修前失敗、修後通過」的輸出（把常數改成 5；改 `mergeBody` 一處行為不改常數）；`node scripts/check-md-links.mjs` | 無。**開關打開前必須合**（第 7 節第 1 題） |
| **1** | `note_body_edits` 表與寫入（第 2.1–2.5 節）；不帶、不讀；「有 body 版本卻沒有修改紀錄」計數（同 `version_misses` 的做法），每條產品路徑的測試斷言它是 0 | ①每條寫入路徑（第 2.5 節表格每一列）各一條整合測試：存一次 → 一列、`source` 正確；②性質測試：任意一串存檔之後，`exact` 的每一列「根據的全文＋修改＝版本的全文」；③永久刪除後列跟著消失、重建後的新一代不接舊修改；④第 3.2 節的量測重跑，多出的時間 ≤ 今天的 5%、每次存檔多寫 1 列 | 第 0 批；版本歷史第 1 批（已做） |
| **2** | 前端送「根據的版本編號」，`parent_by = 'editor'` | 離線排隊兩次、再上線：兩列的 `parent_keys` 正確；改回原樣的情形不再挑錯 | 第 1 批；可延後（第 7 節第 5 題） |
| **3** | 帶：修改紀錄跟著版本走修改包與快照（第 2.6 節），升資料形狀 | 兩節點與三節點交換後，每台的修改紀錄集合相同；收件檢查拒收竄改過的修改；任何到達順序、重送都相同（同版本歷史的性質） | 版本歷史第 3、4 批 |
| 之後 | 第 2 步（影子模式）另寫計畫：先把同一點插入的規則（第 1.4 節）與「字的身分」（第 2.2 節）寫成定案，再做重播 | — | 第 1、3 批；開關已打開 |

**第 0 批進度（2026-12-13）**：規則與資料形狀的對照表（`syncDataShape.ts` 的 `BODY_MERGE_RULE_SINCE_SHAPE`，規則 4 → 17：規則 4 合進來時各分支的資料形狀是 14–16，17 起每個版本都是規則 4）、守門（`bodyMergeRuleGate.guard.test.ts`：固定種子語料上規則 1–4 的輸出雜湊、規則在表上且升了資料形狀、新規則要有自己的編號說明行）、三處過時註解，在 `feat/eg-walker-batch0-rule-gate`。資料形狀沒有升（照第 2.8 節）。「修改包收件時標記序號原樣保留」的測試沒有在這批做。

**第 0 批補上（2026-12-14）**：「修改包收件時標記序號原樣保留」的測試是 `packages/backend/src/test/receivedStampsKept.integration.test.ts`。B、C 兩台都從 A 的快照加入，所以兩邊的序號都從 1 起（同一個號碼在兩個來源各有一筆）；兩台輪流寫（時鐘讀數交錯），修改包的項目打亂、每列的標記倒過來，直接收兩包（後寫的先到）與收一包轉送的（同時帶兩個來源）各一次。收件端每一筆標記：同一個（表、列、單位、來源、序號）的時鐘、作者、裝置、`saw` 都和送來的一樣，或被收件端同一單位上看過它的寫入取代；沒有多出送來以外的標記，收件不寫本機來源的標記、不動本機序號，`have` 正好是修改包說的。結果和照順序收的副本、以及三台交換完的狀態相同。反向對照（改號、改時鐘、刪一筆）各自被點名。**性質成立**（PGlite 上通過）。

**第 2 批進度（2026-12-19，`feat/eg-walker-batch2-editor-parent`）**：編輯器存檔時把根據的版本編號送給後端，修改紀錄記成 `parent_by = 'editor'`。
- 後端：`PATCH /api/nodes/:id` 讀 `based_on_version`（格式不對就當沒送，不拒絕存檔），傳給 `updateNode` 的 `basedOnVersion`（第 1 批已接到 `recordBodyEdits`：版本須是這則筆記、同一代、內容雜湊等於 `base_markdown` 的雜湊、不是 `set_aside`，否則退回雜湊）。
  讀一則筆記的回應（`GET /api/nodes/:id`，`nodeReads.ts` 的 `getLiveNodeRow`）帶 `body_version`：找「這則筆記、目前這一代、`unit='body'`、`content_hash` 等於這一列文字的 SHA-256、不是 `set_aside` 的最新版本」（`bodyVersionSql.ts`；雜湊與世代每列只算一次）；
  送出的文字不是任何版本時（兩台各改過、顯示合起來的檢視）是 `null`。讀很多則的路徑（完整啟動資料、同步增量、`/api/sync/nodes`）、精簡啟動資料與離線下載內文（`/api/sync/bodies`）不帶這個欄位，原因與數字在下面「補修」。存檔成功的回應帶這次存檔鑄出的版本編號（內容不變的存檔也說目前的版本）。
- 前端：`lib/data/bodyVersions.ts` 記「伺服器說這段文字是哪一版」（來源：節點列走過的 `serverCopyOver`、存檔回應的 `settleAcceptedSave`；每則筆記留最近 2 段文字、最多 300 則筆記），只在文字完全相同時才回傳版本。編輯器載入時把版本記在基底旁（`draftActions` 的 `bases`；版本來自單筆讀取或自己的存檔回應，只靠同步增量送來的文字沒有版本，存檔退回用雜湊找），存檔隨 `base_markdown` 送 `based_on_version`；
  存檔成功後基底換成回應裡的新編號。離線連存：佇列重送時，沿用 `writeRecovery.ts` 的 `withoutRefusedBase`（每個請求送出前都過它），第一筆被收下後回應的編號填進「基底文字相同」的下一筆；基底被換掉（refused 的基底）時丟掉原本的編號；對不上就不送，後端退回用雜湊找。
- 沒做／限制：同步增量與完整啟動資料送來的文字不帶版本（見補修）；本機副本（SQLite）不存版本編號，所以離線重新載入後、伺服器還沒再讀過那則筆記以前，編輯器不知道它載入的是哪一版，存檔不帶（退回雜湊）；伺服器合併過的存檔（回應的文字不是送出的文字）不把回應的編號當成原本那段文字的版本。沒有新 migration（補修加了 316，見下），資料形狀沒有升。
- 驗收：`bodyEditsEditorParent.integration.test.ts`（REST 存檔帶版本 → `editor`；改回原樣 A→B→A→C，指名第一個 A 與第二個 A；指名別則筆記、別段文字、亂字串都照樣存檔並退回 `hash`；讀取與增量帶 `body_version`）、前端 `editorBaseVersion.test.ts`、`baseVersionQueue.test.ts`（離線連存兩次再上線）。

**第 2 批補修（2026-12-20，審查的兩點：存檔路徑變慢、讀取成本，原本都沒量）**。量法與數字都在 PGlite（嵌入式資料庫）、同一台機器、同一輪；**沒有 PostgreSQL 可用，沒有在 PostgreSQL 上量**。原始數字：
`bench/out/step1-edit-log-cost-batch2.json`、`bench/out/step1-body-version-read-cost.json`。

① **帶版本的存檔離開了一句完成的快路徑。** 第 2 批之前，`recordBodyEdits` 在 `facts.basedOn` 有值時不算候選、直接走一般路徑（savepoint＋好幾句查詢）；編輯器每次存檔都帶版本，等於每次都走一般路徑，4.1 的表（在快路徑上量的）不再適用。
量法照 4.1 第④點（`editLogCost.measure.ts`，加了 `BASED_ON=1` 帶版本、與每次存檔的語句數；5／50／200 KB，每種 40 次存檔、前 2 次暖機，3 輪取各輪中位數的中位數；修改紀錄自己的時間用 4.1 的直接量法）：

| 筆記大小 | 時期 | 存檔時間：main／分支不帶／分支帶 | 修改紀錄自己的時間：不帶 → 帶 | 佔存檔：不帶 → 帶 | 每次存檔的語句數：不帶／帶 | 寫入列數 |
| --- | --- | --- | --- | --- | --- | --- |
| 5 KB | 修前 | 39.3／39.0／41.9 ms | 0.99 → 2.85 ms | 2.5% → **6.8%** | 63.3／68.3 | 18／18 |
| 5 KB | 修後 | 37.8／37.8／38.3 ms | 1.01 → 1.01 ms | 2.7% → 2.6% | 63.3／63.3 | 18／18 |
| 50 KB | 修前 | 69.6／66.9／71.6 ms | 1.19 → 3.24 ms | 1.8% → 4.5% | 60.3／65.3 | 18／18 |
| 50 KB | 修後 | 66.8／65.3／64.6 ms | 1.21 → 1.15 ms | 1.9% → 1.8% | 60.3／60.3 | 18／18 |
| 200 KB | 修前 | 185.2／186.8／171.9 ms（三輪差到 15%，同機另有人在跑測試） | 3.16 → 4.84 ms | 1.7% → 2.8% | 60.3／65.3 | 18／18 |
| 200 KB | 修後 | 160.9／156.0／157.7 ms | 2.18 → 2.22 ms | 1.4% → 1.4% | 60.3／60.3 | 18／18 |

帶版本的存檔沒有多寫列（三邊都是 18：17 加修改紀錄那一列），但多了 5 句；5 KB 時修改紀錄佔存檔 6.8%，超過第 1 批 ≤5% 的驗收。**修法**：migration 316 重新定義 `note_body_edits_record`（同樣的引數），候選文字可帶 `version`
（寫的人指名的版本）；函式先驗它是這則筆記、這一代、內容雜湊等於候選文字、不是 `set_aside`、不是這筆交易剛鑄的那一版，成立就記 `editor`，不成立照原本順序用雜湊找。條件與 `writeBodyEdits` 的指名分支逐條相同，所以結果和一般路徑一樣
（`bodyEditsEditorParent.integration.test.ts` 加一條「語句數和不帶版本的一樣」，修前 63 對 58；`properties/bodyEdits.property.integration.test.ts` 加隨機指名版本，指對的記 `editor` 在那一版、指別段文字的退回 `hash`）。
修後帶版本的存檔和不帶的語句數、列數、修改紀錄時間都一樣。函式是 `CREATE OR REPLACE`、引數沒變，舊程式（不送 `version`）得到 307 的行為。

② **`body_version` 放在所有帶內文的節點列上，讀取成本沒量。** 量法（`bodyVersionReadCost.measure.ts`）：一則 200 KB、3,004 個 body 版本（3,000 個直接塞進 `note_versions`、4 個真的存檔）的筆記，單筆讀取那一句 SQL（`getLiveNodeRow` 用的）與 `buildSyncDelta` 讀它那一列，
`EXPLAIN (ANALYZE, BUFFERS)` 的區塊數；2,000 則 × 約 5 KB 的完整（帶內文）啟動資料（`buildBootstrap`，`slimBodies:false`，5 次取中位數）；「有統計資料」是塞完資料後跑 ANALYZE（有 autovacuum 的伺服器），「沒有」是嵌入式資料庫的樣子。

| 讀什麼（中位數） | 統計 | main | 第 2 批原版（欄位在共用投影） | 補修後（只有單筆讀取帶） |
| --- | --- | --- | --- | --- |
| 單筆讀取那句 SQL，200 KB／3,004 版本 | 有 | 2.5 ms（另一輪 4.2，同機有別人在跑測試），10 區塊 | 4.3 ms，31 區塊 | 5.0 ms，31 區塊（同輪不帶欄位：2.5 ms，10 區塊） |
| 同上 | 沒有 | 2.6–2.9 ms，31 區塊 | **4,153 ms，45,766 區塊** | 8.0 ms，721 區塊（同輪不帶欄位：3.0 ms，31 區塊） |
| 同步增量讀那一列 | 有／沒有 | 10.3–12.3／10.4–12.0 ms | 10.7／**4,171 ms** | 10.8／12.0 ms（不帶欄位，和 main 一樣） |
| 完整啟動資料，2,000 × 5 KB，每則 1 版 | 有／沒有 | 224、214／196、221 ms | 281（+25%）／331（+69%） | 216／241 ms（和 main 一樣，差距在雜訊內） |
| 同上，每則再加 20 個版本 | 有／沒有 | 216、200／203、229 ms | 283／**1,776 ms**（+780%） | 192／216 ms |
| 讀一則和另外 2,000 則同文的筆記（範本、空筆記） | 有／沒有 | 1.7／1.5 ms | 沒量 | 1.9／3.0 ms（用該則自己的版本主鍵走，沒碰到別則的版本） |

原因有兩個：（甲）濾條件裡的 `sha256(convert_to(整篇內文))` 在沒有統計資料時，計畫是沿著這則筆記的主鍵逐一看它的版本，**每個版本都重算一次整篇的雜湊**（200 KB × 3,000 版）；（乙）即使有統計、走 `note_versions_content_idx`，每一列帶內文的節點列仍多算一次整篇 SHA-256，啟動資料多 25%。
**候選與選擇**：(b)「留在投影裡加索引」要新增 `(note_id, unit, content_hash)` 索引（`note_versions` 每次存檔多一筆索引項；第 1 批試過在這張表多加索引，規劃器反而拿去查別的、讀更多列，見 4.1），而且（乙）的每列雜湊還在，啟動資料照樣 +25%；
(a) 只讓編輯器真的會拿來存檔的讀取（單筆讀取、存檔回應）帶版本，批次讀取不帶，成本完全回到 main，單筆讀取只多一次那則文字的雜湊（200 KB：+2.5 ms；沒有統計資料、3,000 版：+5 ms）。選 (a)；另把雜湊與世代改成每列算一次（子查詢），解掉（甲）。
代價：只靠同步增量或啟動資料送到這台的文字沒有版本，存檔退回用雜湊找（`parent_by = 'hash'`），只有「同一段文字有兩個版本」（改回原樣）時才可能挑錯；離線連存靠存檔回應的編號，不受影響（`baseVersionQueue.test.ts`）。
`body_version` 在讀很多則的路徑上不存在（後端 `bodyEditsEditorParent.integration.test.ts` 最後一條斷言增量、`/api/sync/nodes`、完整啟動資料都沒有這個鍵）；`api-shapes.json` 重新產生。

**補修還沒驗證的**：PostgreSQL（只在 PGlite 量；WASM 的 SHA-256 比原生慢，原生上單筆讀取的 +2.5 ms 會小很多，但「每個版本重算雜湊」的問題在兩邊都有）；3,000 個版本是直接塞的（沒有真的存 3,000 次）；沒有量正式站的資料；
前端沒改，沒有在真的瀏覽器上看「只靠增量送來的文字」存檔時送出的請求（前端測試只證明沒有版本就不送）。

業主看過第 3 節的數字、決定第 7 節的題目之後，從第 0 批開始。第 0 批和第 1 批互不相依，可以同時做。

### 4.1 第 1 批做成什麼樣（2026-12-13，migration 307）

和第 2 節不同或第 2 節沒寫到的地方（其餘照第 2 節）：

- **`parent_by` 多一個值 `latest`**：根據的文字不是任何版本時（存在兩個頭合起來的檢視上、送出的文字被伺服器合併過、呼叫者沒有那份文字），接這則筆記最新的版本，修改從它的文字換算。`editor` 先放進檢查，第 2 批用。
- **漏記計數多豁免一種：這台上這則筆記的第一個版本。** 第 2.4 節第 1 點只豁免 `created` 與收到的；實作後測試抓到兩種找不到可接版本的第一個版本：
  標籤第一次寫描述（標籤的建立與名字不是版本），與從別台收到、還沒帶歷史的筆記上的第一次存檔。它們和 `created` 一樣帶整篇、是重播的起點，不寫修改、不算漏記
  （記在 [mistakes](../../archive/mistakes/2026-12-13-25291ccc.md)）。
- **SQL 函式與提交檢查帶 `SET enable_seqscan = off`，每個查詢都給完整的鍵**（這筆交易這則筆記的位置、版本與修改的主鍵、根據的版本用內文雜湊的索引）：不論統計資料怎麼說都只讀它點名的列。
  不加時，嵌入式資料庫（沒有 autovacuum）在統計資料還是小表時就一直整表讀 `note_versions`。`versionCommitCost.integration.test.ts` 的「一次普通存檔讀幾列」（嵌入式資料庫，sync/next 已含 #2654 的統計資料補法）：
  小工作區 1,091.5 → 1,123.0 列（上限 1,300），多 2,000 則筆記之後 323.5 → 379.0 列（上限是小工作區的 1.15 倍）。另一個量法：一則筆記連存 120 次，統計資料過時的那段每次多讀 24–64 列，
  補過統計資料之後每次多讀 3 列。試過多加一個 `(note_id, content_hash)` 索引：規劃器拿它去查主鍵、每次讀整則筆記的版本，反而更多，沒有採用。
  順帶看到（不是這批造成的，沒有處理）：sync/next 一次存檔讀 `note_versions` 的列數隨那則筆記的版本數長（同一個量法 234 → 634 列，120 次存檔）。
- **寫入分兩條路**：一般的存檔（這筆交易這則筆記只有一個版本、存的就是送來的文字、根據的文字是一個版本）在一個 SQL 函式裡一次寫完（`note_body_edits_record`，
  它自己的 EXCEPTION 區塊就是 savepoint，計畫留在連線上）；其他（另存的文字、一筆交易好幾個版本、要退到 `latest` 或第一個版本）走程式的一般路徑（savepoint 裡讀、算、寫）。第 2 批起，寫的人指名的版本也在這一句裡驗（migration 316，見「第 2 批補修」）；下表是在快路徑上量的。
  只用一般路徑時多花的時間是今天存檔的 6–8%（同一個量法），超過第④點的 5%，所以分出這條。
- **錨點與修改紀錄沒有共用驗證過的 ChangeSet**（第 2.4 節最後一點）：錨點驗證的是「被取代的文字 → 存下的文字」，修改紀錄驗證的是「寫的人說的根據文字 → 他送來的文字」，
  只有沒經過伺服器合併時兩者相同；多驗證一次的 CPU 算在下面的時間裡。
- **第 2.10 節的介面**：`updateNode` 多一個選項 `basedOnVersion`（寫的人知道自己從哪個版本開始時給版本編號）；那個版本存的正是 `baseMarkdown` 才採用，記 `parent_by = 'editor'`，否則照樣用文字雜湊找。
  共編房間重做時，把確認過的 ChangeSet 當 `bodyChange`、`base` 當 `baseMarkdown`、上一次存檔的版本編號當 `basedOnVersion` 送，存下的就是 `typed`＋`editor`。房間那邊的測試留給共編的分支。
- **備份不帶**：`backupCoverage.ts` 記為不帶（還原之後每個版本都是重播起點，修改紀錄從那裡接下去）；之後跟著版本一起帶。

驗收（第 4 節第 1 批的四點）：

- ①②③：後端 `bodyEdits.integration.test.ts`（每條寫入路徑、另存、只改標題、一筆交易兩個版本、系統工作、第一個版本、寫不進去時存檔照樣成功並計數、永久刪除後直接查 `note_body_edits` 沒有那則筆記的列也沒有它插入的字、重建後第 2 代）、
  `properties/bodyEdits.property.integration.test.ts`（任意一串存檔）、`properties/bodyEditOps.property.test.ts`（換算是純函式、套得回去、不切開代理對）；
  `noteVersions*`、`noteConflicts` 的既有測試加上「漏記＝0」。PGlite 與 PostgreSQL 18 都跑過。PDF 轉頁（只在伺服器跑的系統工作）沒有專門的測試，和段落標記修復走同一條 `system` 路。
- ④ 量法照第 3.2 節（同一份內文、同一種修改、真的 `PATCH`，每種大小 40 次存檔、前 2 次暖機，跑 3 輪）；`bench/src/step1/editLogCost.measure.ts` → `bench/out/step1-edit-log-cost.json`。
  PostgreSQL 18（docker `pgvector/pgvector:0.8.2-pg18-bookworm`，空的測試資料庫）。存檔時間兩邊交替比中位數，差距在機器的雜訊內（同一邊兩輪差到 40%），
  所以修改紀錄自己的時間改成直接量：每次存檔後拿掉它那一列，在同一個版本的標記下把同一個呼叫再跑一次，減去同連線一筆空交易。

  | 筆記大小 | 存檔時間中位數（3 輪） | 修改紀錄的時間中位數（3 輪） | 佔存檔 | 每次存檔寫的列數 | 一列大小（含列標頭） |
  | --- | --- | --- | --- | --- | --- |
  | 5 KB | 24.6–32.7 ms | 0.82–1.05 ms | 3.2–3.5% | 17 → 18 | 315 B |
  | 50 KB | 41.3–49.9 ms | 1.44–1.70 ms | 3.4–3.6% | 17 → 18 | 322 B |
  | 200 KB | 69.7–96.4 ms | 2.71–3.82 ms | 3.8–4.0% | 17 → 18 | 323 B |

  「17」是同一個量測檔在 origin/sync/next 上跑的（那裡沒有這張表）；同機同時的存檔時間中位數 5／50／200 KB 是 29.1／33.2／91.5 ms，和上表在同一個範圍。
  「修改紀錄的時間」含量測多送的一句設定標記（一次來回），存檔裡實際的少一點【推論】。一列比第 3.2 節原型大約 70 B：多了 `parent_by`、`lands`、`unit` 與 jsonb 的修改。

### 4.2 第 3 批做成什麼樣（2026-12-20，資料形狀 40，沒有 migration）

**比過的兩種做法**

| | A：修改放在它的版本項目裡（做的是這個） | B：修改是自己一種項目，有自己的標籤與數字 |
| --- | --- | --- |
| 介面 | `WireVersion` 多一個可有可無的 `edit` 欄位 | 多一種歷史項目、`Have` 多一個標籤、收件匣多一種頁旁資料 |
| 會留洞的地方 | 沒有多的：版本到了修改就到了 | 多一個數字：版本到了而修改還沒到是合法狀態，每個讀的人都要處理 |
| 補送給已加入的節點 | 靠歷史數字，和版本同一條路 | 可以只補送修改，不用重送版本 |
| 之後改格式 | 動版本項目，要升資料形狀 | 一樣要升 |

選 A：第 2.6 節原本就寫「不另開一個數字」；B 唯一的好處（只補送修改）現在用不到，因為各台之間的同步還沒在正式環境打開，沒有「已經交換過版本、卻沒帶修改」的節點。
**代價**：在資料形狀 39 交換過版本的兩台，升到 40 之後那些版本的修改不會自己補上（版本已經在、歷史數字不會再送）。所以這一批要在正式環境打開同步之前合併。

**做了的**

- 送：快照歷史層與修改包的兩條查詢各多一欄，從 `note_body_edits` 組出 `edit`；沒有修改的版本不帶這個欄位。
- 收：`checkHistoryItems` 多一道 `editFits`（形狀）；`storeVersions` 最後呼叫 `storeEdits`（撞號、套用檢查、寫入），報告多一個 `edits` 數字。
- 資料形狀 39 → 40；`syncClasses.json` 的說明改成「跟著版本帶」。
- 驗收（第 4 節表格第 3 批）：多台交換後每台的修改集合相同、任何到達順序與重送都相同（性質測試）；格式錯誤拒收整包，套用失敗只捨棄錯誤修改並保留版本全文（修改包與快照）。

**原文晚到和轉送**

收件時能驗就驗。原文還沒到時先存修改，等同代、同筆記的根據版本第一次寫入，再檢查依賴它的修改。驗不過就移除該列並記錄筆數，日誌不含原文或修改內容。
這一步在同一批新修改的撞號檢查之前執行，讓正確修改可以補回。兩筆仍然不同的有效修改依舊拒收。三節點測試驗證中繼節點缺原文時轉送錯誤修改，接收端能保留版本並繼續收下一包，中繼節點取得原文後也會捨棄錯誤修改。

**沒有驗證的**：兩台真的機器之間的交換（只有測試裡的模擬節點與兩個行程的快照測試）。分段收包（收件匣）那條路：頁旁存的是整個版本項目，修改跟著；測試比了分段收與一次收的修改集合相同，沒有測「中途被殺再續」時的修改。

---

## 5. 沒有驗證過的事

- 手機（PGlite）上每次存檔多花多少，沒有量；瀏覽器版每次存整份資料庫，修改紀錄會原樣加進那份。
- 論文的紀錄是英文、單人連續打字。中文輸入法組字時送出的修改長什麼樣（提案第 8 節）沒有量；AI 改寫一大段時換算出的修改有多粗，沒有量。
- `parent_by = 'hash'` 挑錯版本時對影子模式的影響，只做了推論（第 2.3 節）。
- 正式伺服器上的存檔次數與版本大小，只列了查詢（第 3.4 節），沒有跑。

### 已知限制：一邊離線存了兩次以上，兩個頭不會自動合起來（2026-12-19 查證，只讀程式與加一條測試，沒改行為）

- **現象**：內文的每次寫入在標記上記 `meta.base`＝它所根據的文字的雜湊，而且每存一次就往前移。甲存一次（根據 v1），乙存兩次（v2 根據 v1、v3 根據 v2）：兩個頭名的 base 是 v1 與 v2，
  `bodyBaseHashOf`（`spine/stampedMerge/body.ts`）要求每個頭名**同一個** base 才回傳，否則回 null，`resolveBody` 回 `needs-decision`（原因 `no-base`）。
  v1 其實是兩邊共同的祖先，兩人也改了不同段，但仍不合。**沒有任何東西遺失**：較新的文字顯示，另一個頭完整放在 `offered`，人看了決定（符合
  [sync-merge-is-join](../../decisions/sync-merge-is-join.md)第 4 點與「同時修改不默默混合或丟掉」）。測試把今天的行為釘住：`test/bodyShownView.test.ts`「one side saved twice offline…」；
  之後合併規則改了，這條要刻意改成預期 `merged`。
- **多常碰到【推論】**：編輯器停手約 1.5 秒就存一次（第 3.3 節：一則常寫的筆記一個月約 7,900–15,300 次存檔）。所以只要一台離線時對同一則筆記停手超過兩次，就是這個情形；
  兩台在離線期間各改同一則筆記，幾乎都會是「至少一邊存了兩次以上」。只有「各存剛好一次」或剛好共用同一個 base 才會自動合。這不是少見的邊角。（正式伺服器上實際比例沒量，查詢見第 3.4 節。）
- **三條路的比較**
  - (a) 每次寫入在標記上多記一條祖先鏈（`meta.ancestors`，nearest first，上限約 32 個雜湊，約 2 KB／次存檔），顯示時用「每個頭的鏈上最近的共同文字」當 base。
    優點：小、不依賴修改紀錄傳輸、今天就能用；缺點：是第二套譜系，和 `note_body_edits` 的 `parent_keys` 重複，Eg-walker 第 3 批之後會被取代；
    改變「同樣的頭顯示什麼」，所以是新的合併規則（規則 5，資料形狀要升、`bodyMergeRuleGate` 要新一列與輸出雜湊），舊節點不能互換。
    難處已查過：事件修剪不會斷鏈（`pruneEvents` 不刪帶 `body_hash` 的事件；`collectOrphanBlobs` 只刪沒有事件、版本、頭引用的 blob），但 `prune.ts`、`historyLayer.ts`（`liveBodyBases`、`bodyBasesOf`、`baseTiedSql`）、
    `stampedJoin.ts` 都要把祖先的文字也算進「頭名到的 base」；人存在合併檢視上之後那一筆的 base 是檢視的雜湊，沒有事件，鏈會是空的，所以那種情形仍會 `needs-decision`。
    三個以上的頭：`resolveBody` 對同一個 base 逐一折疊，換成較老的共同祖先仍正確，只是衝突會比較多；`mergeAnchors` 只拿 base 的文字比「頭有沒有改過」，錨點不受影響。
  - (b) 等 `note_body_edits` 的版本譜系（#2688，第 1 批）：譜系乾淨、只有一套；但第 3 批之前譜系不會跟著修改包到對方，對方的鏈不在手上，今天不能用；而且 `parent_by = 'hash'` 在文字重複時會挑錯版本（第 2.3 節）。
  - (c) 什麼都不改，等 Eg-walker 第 3 步取代 `mergeBody`：不增加第二套機制、不多一次規則升版；代價是在那之前，離線雙存檔的筆記都落在「兩份並列、人決定」。
- **建議：(c)，並且在第 3 批（譜系跟著版本傳）完成後由 (b) 的譜系自然解決。** 理由：今天的行為是安全的（沒有遺失、只多一次人工決定），(a) 要付一次規則與資料形狀升版加上之後要拆掉的第二套譜系，
  而收益只在「傳輸開關打開、兩台真的離線各自編輯」之前都用不到。若業主認為離線雙存檔太常見、等不到第 3 步，再做 (a)，並把它做成可整段移除（鏈只放在 `meta`、合併端只有 `bodyBaseHashOf` 一個函式不同）。

---

## 6. 和既有決定的對照

- 業主 2026-11-15 第 4 點「修改先全部永久保留，不壓縮」：照做；第 3.3 節的數字顯示修改紀錄不是空間的主要來源。
- [sync-merge-is-join](../../decisions/sync-merge-is-join.md)第 1、2 點：修改紀錄是只增不減的集合（join）；合併後的內文仍是檢視，第 1 步不改。
- 版本歷史提案第 6 節「唯一會刪版本的是永久刪除」：修改紀錄跟著版本走，沒有自己的清理。

---

## 7. 要業主決定的題目

> **業主 2026-12-13 已答：七題全照建議**（在工作階段裡答「全照建議」，由 note-ae 轉述）：第 0 批排在打開 `ONDEN_PEER_TRANSPORT` 之前；位置用 UTF-16；修改紀錄一版一列；非編輯器寫入也存（標換算／系統）；「接在哪一版之後」先用文字雜湊、前端送版本編號留第 2 批；同一點插入規則現在寫進文件定案、程式等第 2 步；部署時跑第 3.4 節的唯讀查詢。

**第 1 題：第 0 批（合併規則接上閘門）要不要排在開關打開之前？**
- 建議：要。它是五項裡唯一「開關打開後才補就收不回來」的，而且只是一條守門測試加一張對照表。
- 後果：做了，之後每次改合併規則都要升資料形狀，所有裝置要一起更新才能再同步（這本來就是提案第 5 節第 3 項的意思）。不做，開關打開後第一次改規則時，兩台會不報錯地顯示不同的文字。

**第 2 題：修改的位置用 UTF-16 還是碼點（一個字一個號，emoji 也是一個）？**
- 建議：UTF-16。
- 後果：UTF-16 和編輯器、錨點、研究台原型一致，不用換算；代價是將來若用 Rust 或別的語言實作，要換算一次（研究台已示範，`bench/src/impls.ts`）。碼點反過來：每次存檔都要換算一次，錨點也要換。
  只有在第 3 批（帶）合併之前都可以改；帶出去之後就定了。

**第 3 題：修改紀錄掛在版本上（一個版本一列，第 2 節）還是掛在來源標記上（一筆寫入一列）？**
- 建議：掛在版本上。
- 後果：編號、分代、永久刪除、之後怎麼傳都沿用版本，第 1 批只要一張表。代價是沒有版本的筆記（系統筆記，`note_version_in_scope` 排除的）不會有修改紀錄；
  換成乙時那些筆記只能用比對換算（它們本來就不是人在編輯器裡寫的）。

**第 4 題：不是編輯器來的寫入（AI、匯入、任務頁、還原），第 1 步就存換算出來的修改，還是先只存編輯器的？**
- 建議：都存，標 `derived`／`system`。
- 後果：每次多一次比對（中位數 0.16–0.23 ms），影子模式才看得到全部的存檔；只存編輯器的，換成乙時那些寫入要從版本補算，而且影子模式的數字會少一塊。

**第 5 題：「接在哪一版之後」先用文字雜湊找，之後再讓前端送版本編號（第 2 批），還是第 1 批就一起做前端？**
- 建議：先用雜湊，第 2 批再做前端。
- 後果：第 1 批只動後端、可以在使用者看不出差別的情況下先開始累積；代價是「改回原樣」的存檔可能接錯版本（文字仍對，只有並行關係錯），影子模式要排除 `parent_by = 'hash'` 且有同文字版本的那些。

**第 6 題：同一點插入的規則（FugueMax＋(來源, 交易序號, 第幾個版本, 第幾個字) 升冪），現在就寫成定案，還是等第 2 步？**
- 建議：現在先寫成定案（只寫文件），程式等第 2 步。
- 後果：第 1 步存的欄位確定夠用；第 2 步開始重播之後就不能再改（改了舊歷史重播出來的文字會變）。

**第 7 題（量測帶出來的，不在第 1 步範圍）：今天每次存檔都存一份整篇的版本，一則常寫的筆記一個月約 150 MB（壓縮後，推論）。要不要先跑第 3.4 節的唯讀查詢，看正式站實際有多少？**
- 建議：要，部署時順手跑，結果記進這份文件。
- 後果：如果正式站的量已經接近版本歷史提案第 10 節第 4 題的 50 MB 門檻（那一題原本是瀏覽器版要不要存全部手寫歷史；瀏覽器版每次存檔存整份資料庫，內文歷史一樣算進去），要先回頭談版本的保留（那會碰到「歷史不丟」的承諾），而不是修改紀錄。
