# 盤點：今天所有「合併時寫回」的地方，每一處怎麼改

> 狀態：提案（2026-12-03，issue #2331）。只寫文件，不改程式。
> 完成後：歸檔
> （逐項改完時，各批把結論寫進 `packages/backend/src/spine/stampedMerge/README.md`。）

> **依據**：擁有者 2026-12-03 的決定「同步的合併只能是 join，其他一律是由資料算出的檢視，合併時不寫回」
> （`docs/decisions/sync-merge-is-join.md`，[PR #2330](https://github.com/oandy-rgb/Onden/pull/2330)，分支 `docs/sync-merge-is-join`，寫這份時還沒合併）；
> 永久刪除新設計（[PR #2314](https://github.com/oandy-rgb/Onden/pull/2314)，`docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md`，以下簡稱「#2314 提案」）。
>
> **寫法**：程式位置都是 `origin/main`（`c93ff918`）的檔案與行號；遷移檔的路徑相對 `packages/backend/db/migrations/`。
> 從程式讀出、沒有用測試確認的說法標【推論】。
>
> 先讀過的：[AGENTS.md](../../../AGENTS.md)、[testing.md](../../agents/testing.md)、issue #2117、
> [stampedMerge README](../../../packages/backend/src/spine/stampedMerge/README.md)、決定（PR #2330）、#2314 提案、
> [交換層的性質](sync-exchange-properties-2026-12-01.md)。

## 0. 結論（先看這裡）

1. **純函式核心本身是 join**：`unit.ts` `mergeUnit`（`packages/backend/src/spine/stampedMerge/unit.ts:184`）對兩邊的寫入取聯集、再留沒被看過的頭（`maximalHeads`，`:133`），是多值暫存器的 join。
   問題都在它的**周圍**：存進去之前把狀態往下砍的純函式、存的時候看「本機現在有沒有某一列」的分支，以及存完之後替產品表算的衍生欄位。
2. **共 35 處**（第 1 節）。分類：
   - **(d) 由 #2314 處理的 9 處**：握有者再送（**唯一一處在合併時配發新序號**）、`droppedBySeen`、連鎖與留值整套、外鍵清空與補回。這些是今天順序依賴的主要來源（#2218、#2019、#2212、#2157；#2296 是候選）。
   - **(a) 改成檢視的 11 處**：`deleted_at` 用本機時鐘（兩處）、複製對方的非同步欄位、自然鍵輸的那列被刪、隨快照送出的物化欄位（`space_id`、`slug`、`spaces.deleted_at`）、`actors_sync_spaces`、收包衍生裡會回流成同步寫入的 `_block_autotag` 與 `value_type`、連結衍生（已是檢視，缺差分測試）。
   - **(b) 改成 join 的 1 處**：「列不在本機就把頭的值拿掉」（`withoutValues`），join 是「有值勝過沒值」，與 `takeWrittenCopies` 已有的規則相同。
   - **(c) 要證明沒問題的 14 處**：`mergeUnit` 本身、`staleCreation`、副本取大、`storeUnit` 當入口、墓碑勝時刪產品列、一般欄位寫勝者的值、`updated_at` 由標記算、排序鍵跟著頭、錨點位置與建議的狀態（同一包裡重算蓋掉抄來的值；建議的 `decided_by` 有一個【推論】的缺口）、刪空間時刪成員、JSON 欄位逐鍵寫回（`writeJsonKey`）、三個合併時改寫 `NEW` 的 BEFORE 觸發器；另有 `have` 與時鐘取最大、只在本機的紀錄（不編號）。
3. **唯一性與外鍵**（第 3 節）：已經做成「算出來的修正」的有 `focus_sessions` 一次一筆（遷移 236 拿掉唯一索引，改成只擋本機寫入）與 slug（宣稱最早的保有名字）；**還沒有的**是標籤同名：唯一索引 `content_nodes_class_tag_workspace_parent_title_uq` 還在（`packages/backend/db/schema.sql:1274`），`content_nodes` 沒宣告自然鍵，【推論】兩台各建同名標籤後每一包都會被 `bundle_unique_clash` 拒收、永遠卡住。這一條要在傳輸第一台加入之前改。
4. **守門**（第 4 節）兩層：執行時「合併不產生這台的新寫入、同一組寫入任何順序存出同一組標記」，程式碼「合併交易裡的寫入點是一份清單，只准減少」。第一道可以先做，清單由這份盤點的 35 項開始。
5. **分批**（第 6 節）：7 批（M0–M6），和 #2314 的 8 批交錯；M1（守門與清單）排在 #2314 第 1 批旁邊，標籤同名（M3）與快照的物化欄位（M4）在傳輸第 8 批之前。

---

## 1. 清單

**範圍**：`spine/stampedImport.ts` `applyChangeBundle`（`packages/backend/src/spine/stampedImport.ts:725-790`）能走到的一切：
`storeMergedRows`（`:756`）、收包後的衍生（`:763`，`services/receivedDerivation.ts`）、`have` 與時鐘（`:764-781`）、握有者再送（`:783`），
以及快照匯入的 `keepOnCreation`（`:472`、`:481`），加上這些路徑上**沒有讓開**的資料庫觸發器與它們呼叫的 SQL 函式。
**不在範圍內**：`mergeUnitsIntoWorkspace`（`:602-607`）裡的 `storeMergedUnits`（`:605`）。它是另一個讓觸發器讓開的入口，`applyChangeBundle` 不呼叫它；它沒有產品呼叫者，只給測試和工具用（`packages/backend/src/test/guards/stampedMergeCallers.guard.test.ts` 檔頭）。它走的純函式 `store.ts` 也一樣（`stampedMerge/index.ts:2-3`）。第 4.2 節的掃描仍把它算進去（見 4.2.1），因為它和產品路徑共用 `storeUnit` 與觸發器，將來若有產品呼叫者，守門會先擋住。
合併開始時 `openMerge`（`:587`）讓 `sync_import_active` 成立，大多數蓋標記的觸發器讓開；下面只列沒有讓開的，以及合併主動呼叫的函式。每個 SQL 函式以最後一次 `CREATE OR REPLACE` 為準。

**欄位說明**：「再送出」＝寫進的東西之後會不會出現在修改包（`spine/stampedBundle.ts` 讀 `sync_stamps`／`sync_stamp_heads` 與列的值）或快照（`spine/snapshotTables.json`；`content_nodes` 只排除 `deleted_by_event_id`，所以 `space_id`、`slug` 都會跟著列走）。
「順序」＝同一組寫入換一種到達順序，會不會寫出不同的東西。

### 1.1 純函式：本身不寫，但結果被存成同步狀態

| # | 位置 | 寫了什麼 | 再送出 | 順序 | 相關 | 分類 |
| --- | --- | --- | --- | --- | --- | --- |
| W1 | `unit.ts:184` `mergeUnit`、`:133` `maximalHeads` | 兩邊寫入的聯集，留沒被看過的頭 | 是（經 W9 存） | 否：聯集與「沒被看過」都是寫入集合的函式 | — | **(c)** 這就是 join；第 5 節的代數測試已有一部分（`stampedMergeAlgebra.test.ts`） |
| W2 | `store.ts:58` `droppedBySeen`（產品路徑：`rows.ts:110`，經 `dbRows.ts`；`store.ts:153` 也呼叫，但 `store.ts` 依 `stampedMerge/index.ts:2-3` 沒有產品呼叫者，不在產品路徑上） | 依 `*` **目前的頭**帶的 `meta.seen` 丟掉刪的人看過的欄位寫入 | 是 | **是**：`*` 之後又換頭（重建後再刪），先收到的那台已丟、晚收到的還留 | #2218、#2212、發現 2、5 | **(d)** #2314 第 1 批：「看過」不跨代 |
| W3 | `rows.ts:106` `staleCreation` | 建立已不是 `*` 的頭時，丟掉那次建立帶的欄位值 | 是 | 【推論】否：只看 `*` 的頭，而頭是 join；被丟的建立已被蓋過 | #2129 | **(c)** 待證：第 5 節的「丟掉的不會再成為頭」；#2314 之後建立只讓代數加一，這條可能整個不需要 |
| W4 | `rows.ts:121` `takeWrittenCopies`／`writtenCopy` | 同一筆寫入的兩份副本：帶 id 的勝過被清空的、有值的勝過沒值的 | 是 | 否 | — | **(c)** 是一個偏序上取大，第 5 節驗三條性質 |

### 1.2 寫標記的入口與它旁邊的直接寫入

| # | 位置 | 寫了什麼 | 再送出 | 順序 | 相關 | 分類 |
| --- | --- | --- | --- | --- | --- | --- |
| W5 | `dbUnits.ts:716-777` `storeUnit` | `sync_stamps`（勝出的頭）與 `sync_stamp_heads`（其他頭），先刪後寫 | 是 | 看呼叫者給的單位 | — | **(c)** 當入口：守門要讓它成為合併路徑上**唯一**寫標記的地方，而且只收 join 過的單位（第 4 節） |
| W6 | `dbRows.ts:448-469` `resendRowsOnRemadeNotes`（`:455` `allocateMergeStamp`；`stampedImport.ts:783` 呼叫） | 以**這台的新序號**在重建的筆記與掛在它上面的列的 `*` 加一個 `meta.resent` 的頭 | 是，這就是它的目的 | **是**：看重建到達時這台是否一直握著活的筆記（`remadeOverUnseenDelete`，`:302-313`）；序號是本機的，各台不同 | #2019、#2012（候選） | **(d)** #2314 第 3 批整套拿掉；**合併路徑上唯一配發序號的地方**，守門第一條就擋它 |
| W7 | `dbRows.ts:767` `dropFieldUnits`（`:777`、`:876`、`:903` 呼叫） | 直接 `DELETE` 非 `*` 欄位的標記與頭 | 送出的同步狀態因此變少 | 是【推論】：看列在不在本機 | #2019 | **(d)** #2314 第 3、4 批：死掉的一代在本機清掉，活的一代不刪單位 |
| W8 | `dbRows.ts:208` `withoutValues`，`:859` `shape`、`:907` | 列不在本機時，把已存的、帶值的頭改寫成沒值的 | 是 | **是**：看本機有沒有那一列 | README「接上傳輸前必須完成」第十輪第 3 點 | **(b)** join＝「有值勝過沒值」（與 W4 同一條）：存的單位留著值，「這台沒有這一列」只是讀的時候不顯示；死掉的一代由 #2314 第 4 批清 |
| W9 | `dbRows.ts:785` 附近，`*` 勝者是墓碑時刪產品列 | `DELETE` 產品列 | 列不在了，只剩標記 | 否：由 `*` 的 join 決定 | — | **(c)** 今天是「產品表是 `*` 的檢視」；#2314 第 4 批把它正名為本機清理（XS11） |

### 1.3 寫產品表的欄位

| # | 位置 | 寫了什麼 | 再送出 | 順序 | 相關 | 分類 |
| --- | --- | --- | --- | --- | --- | --- |
| W10 | `dbUnits.ts:654-685` `writeColumn`（一般欄位） | 勝出的頭的值寫進產品欄位 | 是（列的值） | 否：勝者的函式 | — | **(c)** 物化的檢視 |
| W11 | `dbUnits.ts:660-662` `writeColumn` 的 `deleted` | 刪除時間 `= COALESCE(…, now())`：**這台的牆上時鐘**。兩張表都走這段：`content_nodes.deleted_at`，以及 `spaces` 的 `deleted` 單位寫進的 `spaces.written_deleted_at`（`dbUnits.ts:270`）；W19 的 `spaces.deleted_at` 由後者算出，所以也帶著這個本機時間 | 是（列的值；快照帶） | **是**：先收到哪一個刪除、在什麼時候收到 | — | **(a)** 顯示的刪除時間＝勝出的 `deleted` 標記的牆上時鐘（`hlc_wall`），不用 `now()` |
| W12 | `dbRows.ts:892` `followCarriedColumns`（`DERIVED_WITH`，`dbRows.ts:45`：`content_nodes.deleted_at` 與 `spaces.written_deleted_at`） | 勝出的 `deleted` 來自對方時，抄對方列上的刪除時間（兩張表） | 是 | 是【推論】：對方的值本身可能是 W11 的 `now()` | — | **(a)** 同 W11，改好 W11 後這一支可以拿掉；M2 兩張表一起改，不然 `spaces` 只修一半 |
| W13 | `dbRows.ts:874` `overwriteCarriedColumns` | 勝出的建立是對方的時，把**對方目前列上**的非同步欄位（`space_id`、`created_at`、`updated_at`…）抄過來。`deleted_at` 不在其內：它是 `deleted` 單位的欄位，傳給它的 `keep` 含 `replicatedColumnsOf(src)`（`dbUnits.ts:376`），會跳過 | 是 | 是【推論】：抄到的是對方在那個時刻的衍生值，不是建立本身說的 | — | **(a)** 非同步欄位一律由本機從同步狀態算（W17–W20）；要跟著建立走的（`created_at`）放進建立的值，成為單位的函式 |
| W14 | `dbRows.ts:893` `sync_touch_row_updated_at`（遷移 232） | `updated_at` 設成算數的標記的函式 | 是（列的值） | 【推論】否；新建的列直接用送來的 `updated_at`，寄件那台握有的標記比收件那台少時可能不同 | #2020（沒標記就移動 `updated_at`） | **(c)** 待證：新建的列也走同一個函式，第 5 節驗 |
| W15 | `dbUnits.ts:733-737`（`order_stamp`）、`rules/place.ts` `placedSort`（`rows.ts:114`、`store.ts:103`） | `order_stamp` 與顯示的排序鍵：`parent`、`sort` 兩個單位的頭的函式 | 是（`order_stamp` 在 `ownColumns`，覆寫不拿走） | 否 | — | **(c)** 物化的檢視；守門 `stampedBundle.guard.test.ts`「the merge never renumbers siblings」已有 |
| W16 | `dbRows.ts:944-967` `makeCarriedRow`：自然鍵撞到時 `removeLater`（`:964`）刪掉建立較晚的那列 | 刪掉本機一列，連鎖帶走掛在它上面的列，沒有墓碑 | 列不在了 | 否：依（建立標記、列鍵）決定；但被刪的一列**掛在上面的列**會不會先到，看順序【推論】 | — | **(a)** 兩列都留，檢視顯示勝的那一列、輸的併進衝突（`rules/functionRefs.ts` `mergeDuplicateRefs` 已經是這個檢視，只是沒有讀者）；能改用由資料算出的 id 的表（`review_states`、`block_nodes` 已在走）就消除這種情形 |
| W17 | `dbRows.ts:1240` `deriveNoteSpaces`（`:1250` 寫 `space_id`、slug 暫放 `'~'||id`）；DEFERRED 檢查 `content_nodes_check_space`（`093_spaces.sql:124-154`） | `content_nodes.space_id`，由樹算出；`structure_log`、`membership_epoch`（本機） | **是，隨快照**；包的範圍（`bundleScopeFor`）也讀它 | 否（同步狀態的函式），**但只對受影響的筆記增量重算**【推論】增量漏掉時和全量不同 | #2296（候選，未查證） | **(a)** 物化可以留（延後檢查要它），但要有「增量＝全量重算」的差分測試，快照改成不帶、收的一方重算 |
| W18 | `dbRows.ts:288` `settleReceivedSlugs` → `content_nodes_settle_slugs`（`235_slug_is_a_unit.sql:90-125`）；`:799` 暫放 | `content_nodes.slug`：同一空間要同一名字的活筆記，宣稱最早的保有、其他 `名字-<id 前八碼>` | **是，隨快照**（單位是 `written_slug`） | 否，前提是每次輸入改變都重算到那一組；只重算包裡的組【推論】 | — | **(a)** 已經是算出來的修正（第 3 節）；同 W17 加差分測試、快照不帶 |
| W19 | `dbRows.ts:1272-1278` → `spaces_show_deleted`（`218_space_follows_tree.sql:284-298`） | `spaces.deleted_at`：寫下的刪除＋空間裡有沒有活筆記 | **是，隨快照**（單位是 `written_deleted_at`） | 否；但本機只在 UPDATE 時重算（`218_space_follows_tree.sql:332-334`），DELETE、還原、移入要等下一次合併 | — | **(a)** 同 W17 |
| W20 | `dbUnits.ts:107-118` `expandAnchorUnits`（`note_anchor_places_expand_all`，`215_block_anchors_replicated.sql:255-277`）、`:225-227` `settleDecisions`（`ai_edit_suggestion_items_settle`，`236_snapshot_tables_travel.sql:105-117`）；兩者都由 `dbRows.ts:509-527` `expandTouched` 在 `storeMergedRows` 最後（`dbRows.ts:293`）呼叫 | 錨點列的位置（`block_anchors` 的 `from_utf16`…`at_body_hash` 十欄）；建議項目顯示的 `status`／`decided_by`／`decided_at` | **是，照值**：`snapshotTables.json` 今天**沒有**把它們標成衍生（`ai_edit_suggestion_items` 只 `exclude` `decided_event_id`；`block_anchors` 只把 `moved_how`、`moved_at` 標成 `left out`；`note_anchor_places` 什麼都沒標），所以照值隨快照送出、照值比對「兩台相同」；一列被建立兩次時 `overwriteCarriedColumns`（`snapshotSql.ts:141-153`，`dbRows.ts:874`）也會把對方的值抄過來 | 抄過來的值不留下：抄發生在 `storeTable`（`dbRows.ts:267` 呼叫，`:874` 抄）裡，同一包最後的 `expandTouched` 把包裡每一列建議項目（`:515`）、包碰到的每則筆記的錨點（`bearsOn`，`:516`；`dbUnits.ts:277`、`:294`）重算一次。`settle` 由單位欄位（`written_*`、`accepted*`）整欄重寫三個顯示欄位（`236_…sql:108-114`）；`expand_all` 由筆記的錨點單位與本機內文重寫十個位置欄位（`215_…sql:257-263`）。【推論】兩個缺口：① `settle` 的 `decided_by` 只在本機有那位 actor 時顯示（`:111`），actor 晚一包才到時不會重算（`actors` 沒有 `bearsOn`，`dbUnits.ts:267`），先後不同就留下不同的值；② 本機沒有那則筆記的錨點單位或內文時 `expand_all` 不跑（`dbUnits.ts:110-115`，`dbRows.ts:523`），抄來的值留到筆記與單位到達（筆記列有 `bearsOn`，會再展開一次） | — | **(c)**，理由是「同一包裡由同步狀態重算、蓋掉抄來的值」，不是「已標成衍生」。仍要做：M4 在同一次快照升號裡把這兩組欄位標成衍生（快照不帶、比對不比、覆寫不抄），讓理由不依賴執行順序；缺口 ① 在 M5 讓 actor 到達時重算它被指的建議項目（或顯示時才解析 actor），缺口 ② 由第 4.1 節第 3 點的「衍生＝全量重算」驗 |
| W32 | `dbUnits.ts:687-700` `writeJsonKey`（`:722` 呼叫；欄位清單 `JSON_SOURCES`，`:356-362`） | 產品的 JSON 欄位：`content_nodes.tag_schema`、`spaces.capabilities`、`function_refs.config`（逐鍵，物件型）、`workspaces.modules_off`／`modules_confirmed`（逐元素，集合型）。集合型的新值是**本機欄位現在的內容**加減這一個元素，再排序去重（`:694-696`） | 是（列的值；也是單位） | 【推論】否，前提是欄位裡只有帶單位的元素：那時欄位＝各元素勝者的函式，排序後與順序無關。若欄位裡有沒有單位的元素（例如 209 之前寫下、從同一份快照來的未排序陣列，`209_place_is_one_write.sql:20-21`），它會跟著留下，但每台都一樣 | — | **(c)** 待證：第 5 節「集合」一列的窮舉；`collection_views` 還不送（`NOT_CARRIED_YET`），開始送時要加進 `JSON_SOURCES` 並同樣驗 |

### 1.4 合併路徑上沒有讓開的觸發器

| # | 位置 | 寫了什麼 | 再送出 | 順序 | 相關 | 分類 |
| --- | --- | --- | --- | --- | --- | --- |
| W21 | `dbUnits.ts:752-755` `sync_kept_ref_put`、`:630` `keepOnCreation`（`stampedImport.ts:472`、`:481`）；觸發器 `sync_keep_emptied_id`（`243_kept_ids_on_the_creation.sql:70-102`，`:76` 只在非匯入時提早回） | 外鍵把欄位清空時，把舊 id 寫進 `*` 標記的 `kept_value` | `kept_value` 不在比對內，但快照的 `keptColumns`／`override` 讀它 | **是**：看被指的那一列當時在不在本機 | #2157、#1974 第 2 項 | **(d)** #2314 第 5 批：同步的表上這些欄位不設外鍵、讀時解析 |
| W22 | `sync_restore_kept_ids`（`243_kept_ids_on_the_creation.sql:106-138`，觸發器 `:142-145`，不分合併與本機） | 被指的列建立時，替**其他列**補回被清掉的 id（`focus_sessions.task_id`、`block_nodes.task_id`…）；`content_nodes.parent_id` 刻意不補 | 是（列的值） | 【推論】除了 `parent_id`，先到後到結果相同；`parent_id` 不補是 #2296 的候選原因 | #2157、#2296 | **(d)** 同 W21 |
| W23 | `dbUnits.ts:654-685` `writeColumn` 的外鍵子查詢（被指的列不在本機就寫 NULL） | 外鍵欄位 | 是 | **是** | #2296（候選） | **(d)** 同 W21 |
| W24 | `sync_rows_go_with_note`（`226_stamp_triggers_use_the_key.sql:61-97`；觸發器 `215_block_anchors_replicated.sql:527-529`），**沒有** `sync_import_active` 判斷 | 合併刪掉筆記、連鎖刪掉錨點與段落列時：刪掉「在該筆記建立的列」的全部標記與頭、替移入的列寫 `kept_value` | 刪掉標記＝不再送 | 檔頭主張每台的連鎖都做一樣的事；【推論】只有「每台都有同樣的子列」時成立 | #2019 | **(d)** #2314 第 4 批：本機清理時觸發器讓開，不寫也不刪標記 |
| W25 | `goneWithTheDelete`（`dbRows.ts:384`）、`rowsThatGo`（`:714`，`:809` 刪列、`:814` 刪標記、`moved` 時以 `storeUnit(kept=true)` 寫回）；外鍵連鎖本身（`001_baseline.sql:121` 的 `parent_id ON DELETE SET NULL` 與各子表的 `CASCADE`） | 刪產品列與它們的標記 | 列與標記不在了 | **是**：看重建當下本機握有什麼 | #2019、PR #2024 | **(d)** #2314 第 3、4 批 |
| W26 | `actors_sync_spaces`（`201_derived_ids_function_ref_stamps.sql:306` 起；觸發器 `094_spaces_on.sql:131`），**沒有**匯入判斷 | 合併插入一位人類 actor 時：`workspaces.owner_actor_id`（是 NULL 時）、預設空間的 `space_members`、個人空間與它的成員 | 這些是會同步的表，寫入**沒有標記** | 【推論】「誰當擁有者」看哪一位先到；個人空間是由資料算出的 id，收斂 | — | **(a)** 擁有者與成員由 actors 列算出（個人空間是 (c)）。今天被 `bundle_actor_not_allowed` 擋住、走不到；**開放第二個人經包傳送之前**要改 |
| W27 | `spaces_remove_members_first`（`199_stamps_s3.sql:189-195`，BEFORE DELETE ON spaces） | 合併刪空間時刪 `space_members`，沒有墓碑 | 不在了 | 【推論】否：寄件那台自己的成員墓碑也會到 | — | **(c)**；#2314 第 4 批的本機清理一起看 |
| W33 | `note_pointer_derive_id`（函式 `194_stamps_s2.sql:68`，BEFORE INSERT 觸發器 `:96`），**沒有**匯入判斷 | 合併插入 `note_pointers` 列時把 `NEW.id` 改成由（父、目標）算出的 id | 是（列鍵） | 否：id 只由列的值決定 | — | **(c)** 由資料決定的函式；也是 `UNIQUE (parent_id, target_id)` 不會撞的原因（第 3 節） |
| W34 | `review_states_id`（`236_snapshot_tables_travel.sql:142-148`，BEFORE INSERT），**沒有**匯入判斷 | `NEW.id` 是 NULL 時由（筆記或段落、actor）算出 | 是（列鍵） | 否 | — | **(c)** 同 W33 |
| W35 | `workspaces_sets_sorted`（`209_place_is_one_write.sql:124-131`，BEFORE INSERT OR UPDATE OF `modules_off`、`modules_confirmed`），**沒有**匯入判斷 | 把兩個模組集合排序去重 | 是（列的值） | 否：排序去重是元素集合的函式，和 W32 合併寫回的排序相同 | — | **(c)** 同 W33 |

**另查過、不列項**：`workspaces_default_space`（`201_derived_ids_function_ref_stamps.sql:294-302`，`AFTER INSERT ON workspaces`，沒有匯入判斷）。修改包不會建 `workspaces` 列（`dbUnits.ts:258` 的 `rows: false`）；快照建工作區時**會**走到它，但快照寫完 `workspaces`、`actors` 那一頁後立刻由 `clearWhatInsertTriggersMade`（`stampedImport.ts:474`、`:429-434`）刪掉這些觸發器做出的空間、清空擁有者，空間改由快照帶來。【推論】(c)：觸發器的產物不留下；守門 4.2.5 仍會掃到它，列為「快照路徑已收拾」。

### 1.5 收包之後的衍生（`services/receivedDerivation.ts` `after()`，同一筆交易）

契約（`spine/receivedDerivation.ts:7-9`）：衍生不寫任何單位，`receivedDerivation.integration.test` 比對前後的單位與標記。下面的表都是衍生或只在本機的，**不以單位送出**；問題是兩件事：**每一項都依這一包的前後差異增量觸發**【推論】，以及有兩項的結果之後會**回流**成會同步的寫入。

| # | 位置 | 寫了什麼 | 再送出 | 順序 | 相關 | 分類 |
| --- | --- | --- | --- | --- | --- | --- |
| W28 | `services/receivedDerivation.ts:188` `markReceivedAutoTags` → `services/blockNodes.ts:353` | `node_attributes` 的 `_block_autotag`（`source='derived'`，`ON CONFLICT DO NOTHING`） | 不直接送；但它決定之後**本機存檔要丟掉哪些多出來的標籤**，那是會蓋標記、會同步的寫入 | **是**：只對「這一包新建的標籤」打標記；段落那一列被範圍扣下、晚一包才到，就永遠不打【推論】 | — | **(a)** 「這個標籤是段落存檔做出來的」改成讀時由 `tagsMadeWithTheirMark` 的條件算，不存標記 |
| W29 | `:192` `retypeGoverned` | 非單位列的 `node_attributes.value_type`；會同步的 `value_type` 本身是寫的那台當下依標籤欄位定義推出的值 | 非單位的不送；單位的照 LWW 送 | 【推論】兩台並行（一台改欄位定義、一台加屬性）收斂到的 `value_type` 不一定符合最新定義 | — | **(a)** `value_type` 由（屬性值、目前的欄位定義）算出，不當成寫入的值 |
| W30 | `:178` `deriveFromBody`、`:182` `relinkAfterMove` | 維基連結的 `node_edges`（只送 `origin='manual'`）、`note_link_index`、`note_block_refs`、`block_nodes` 的顯示欄位（`hidden_at` 用本機 `now()`） | 快照帶 `block_nodes` 的顯示欄位 | 【推論】連結解析看別則筆記的標題、slug、空間，只在建立、還原、改名、搬動時補算；觸發條件漏掉時和全量不同 | — | **(a)** 已經是檢視；缺的是「增量＝全量重算」的差分測試 |
| W31 | `:164` `forgetPurgedNotes` | 清本機事件內容、待辦工作、blobs、媒體、網站副本 | 不送 | 依「這台握有過、這一包刪掉」觸發 | — | **(d)** #2314 第 4 批 |

**只在本機、不送出，(c)**（不另編號，守門清單照列）：`blobs`（`:155`、`:158`，內容雜湊為鍵，冪等）、outbox 與 `claimUploadedMedia`（`:200-225`，外部副作用本來就不假定可逆）、`bumpMembershipEpoch`（`:228`；`dbRows.ts:1268`、`:1279`，只當「有變化」的訊號）、`appendReceivedEvents`（`:231`，本機日誌）、`structure_log`（`dbRows.ts:183`，守門確認不進包）、`ANALYZE`、`checkDeferredNow`（只檢查）、`node_tags_state_tracking`、`note_link_index`。
`have` 與時鐘（`stampedImport.ts:764-781`）：每個標籤取最大後合進 `sync_origins.have`、`advanceClockFor` 取最大，**是 join**，(c)。

### 1.6 規則（`rules/*`）：全部是純函式，產品裡沒有人把結果寫回

`spine/stampedMerge/index.ts` 的檔頭寫明 rules 沒有產品呼叫者；實際被 `dbRows.ts` 呼叫的只填回報：`recoverLateEdits`（`dbRows.ts:916`）、`mergeDuplicateRefs`（`:958`）、`trashOrphanedChildren`／`noticesForEditedDeletes`（`orphansOf`，`:1014`），**這三份回報沒有人讀**。
要改的只有一處文字：`rules/functionRefs.ts:17-18` 寫「the caller writes it to the kept row as ordinary writes」，等於准許合併時寫回，和決定衝突，要改成「只當檢視；人下一次編輯時才是寫入」（M1 一起改）。
`recoverLateEdits` 將來照 #2314 第 2 批做成救回清單時，**必須留在檢視**（#2314 提案第 6.5 節「檢視不寫回」）。

---

## 2. 分類總表

| 分類 | 項目 | 由誰改 |
| --- | --- | --- |
| (a) 改成檢視 | W11、W12、W13、W16、W17、W18、W19、W26、W28、W29、W30 | 本案 M2–M5 |
| (b) 改成 join | W8（「有值勝過沒值」） | 和 #2314 第 3 批同一個 PR（同一段程式） |
| (c) 證明它沒問題 | W1、W3、W4、W5、W9、W10、W14、W15、W20、W27、W32、W33、W34、W35，與 1.5 節的本機寫入 | 第 5 節的測試；M1 |
| (d) #2314 處理 | W2、W6、W7、W21、W22、W23、W24、W25、W31 | #2314 第 1、3、4、5 批 |

合計 35：(a) 11、(b) 1、(c) 14、(d) 9。W30 算 (a) 但今天已是檢視，只差差分測試；W9 與 W27 雖然是 (c)，在 #2314 第 4 批改名為本機清理；W20 是 (c)，但它的兩個【推論】缺口和「標成衍生」排在 M4、M5。

---

## 3. 唯一性與外鍵：每一條怎麼變成「算出來的修正」

共同原則：**資料庫的唯一索引與外鍵只擋本機寫入**（人當下改，可以回 409 請他換）；合併收到的值原樣存成單位，衝突由檢視算出顯示的結果。理由：兩台各自合法地寫了值，合併拒收就永遠卡住；合併改寫就是合併時寫回。範本是 `focus_sessions`（遷移 236 拿掉唯一索引，`236_snapshot_tables_travel.sql:151`；改成只擋本機寫入的觸發器 `:155-165`，合併時讓開）。

| 約束 | 今天 | 算出來的修正 | 狀態 |
| --- | --- | --- | --- |
| 一人同時一筆進行中的專注 | 本機寫入擋（409）；合併可以留下兩筆；讀取端 `modules/tasks/focus.ts` 取最新的一筆 | `rules/focus.ts` `resolveRunningFocus`（4.4）：每台由標記選同一筆，其他顯示成「已結束（由另一台）」 | 檢視還沒接到讀取與 `endFocus`（README「接上傳輸前必須完成」）。M2 |
| 網址代稱（slug）不重複（`099_slug_per_space.sql:6-8`） | 單位是 `written_slug`；收包最後 `content_nodes_settle_slugs` 算出：宣稱最早的保有、其他 `名字-<id 前八碼>` | 已是算出來的修正，存在 `slug` 欄位是因為唯一索引要實際的值不重複 | 剩兩件：差分測試（只重算包裡的組＝全量重算）、`rules/names.ts` `resolveSlugs`（`-2`）與產品規則是兩份，留一份（M4） |
| 標籤同名（`content_nodes_class_tag_workspace_parent_title_uq`，`039_class_tag_uniqueness_drop_trigger.sql:25-31`，`schema.sql:1274` 仍在） | `content_nodes` 沒宣告自然鍵（`dbUnits.ts:276-279`）；【推論】撞到時 `bundle_unique_clash`（`dbRows.ts:269`），兩台各建同名標籤之後每一包都被拒 | 照 focus 的做法：索引改成只擋本機寫入的觸發器；顯示的名字由 `rules/names.ts`（4.2：較早的保有、其他「名字 (2)」）算；人下一次改名才是寫入 | **已做（issue #2562，migration 311，2026-12-15）**：索引拿掉，只擋本機寫入的觸發器 `content_nodes_tag_name_free`；兩列都留，顯示的名字由 `services/tagShownNames.ts`（`rules/names.ts` `resolveTagNames`）算，`#名字` 的解析讀同一個檢視 |
| 保留鍵（`content_nodes_reserved_key_uq`，遷移 100） | 同上 | 【推論】保留標籤多半用由資料算出的 id，撞不到；M3 一起確認 | M3 |
| 已宣告自然鍵的表（`block_nodes` ×4、`function_refs` ×2、`ai_edit_suggestion_items`、`review_states`，`dbUnits.ts:299-335`） | `makeCarriedRow` 留建立較早的、**刪掉本機那一列**（W16） | 兩列都留；檢視照（建立標記、列鍵）選顯示哪一列，輸的那列的值是衝突（`mergeDuplicateRefs` 的結果）；能用由資料算出的 id 的就換（`review_states`、`block_nodes` 已在走） | M5 |
| `node_attributes` 的（筆記、鍵） | 有標記的列撞上另一台的衍生列時整包拒收（README「COMMIT 時才檢查的錯誤」附近） | 衍生列不送（已是），撞到時有標記的勝、衍生的在本機重算（衍生本來就是檢視） | M5 一起確認 |
| 子筆記和父層同一空間（`content_nodes_check_space`，DEFERRED） | 合併實體寫 `space_id`（W17） | `space_id` 是樹的函式；延後檢查改查寫入的 `written_space_id` 或只擋本機寫入，`space_id` 是物化的檢視 | M4 |
| 父列必須存在（`parent_id`、`task_id` 等 10 欄 `ON DELETE SET NULL`；34 張子表 `CASCADE`） | 清空＋`kept_value`＋補回（W21–W23）；子列連鎖刪掉並刪標記（W24、W25） | #2314 提案第 2.4 節：指向別列的欄位不設外鍵、id 原樣存、讀時解析（指不到＝讀成沒有：子筆記顯示在頂層、任務沒有母筆記）；子列看得到＝自己活著而且它掛的那一列在同一代活著 | #2314 第 4、5 批 |
| 在已刪除父層底下的筆記（4.9） | `orphansOf` 只回報、沒有人讀；讀取把它當頂層筆記（`it.fails`「rule 4.9, the READ」） | 檢視：跟著最近的已刪除祖先進垃圾桶（`rules/trash.ts` `trashOrphanedChildren` 的 `placed`）；和上一列同一個解析器 | #2314 第 5 批的讀取一起接 |
| 搬動成環（4.10） | `rules/moveCycle.ts` 只在算 `space_id` 時切 | 已是檢視；【推論】樹狀顯示與垃圾桶沒有套同一個切法，要和 4.9 讀同一棵樹（交換層性質 XQ7、#2287） | M4 |
| 筆記指標的（父、目標）不重複（`note_pointers_parent_id_target_id_key`，`schema.sql:1175`） | 由資料算出的 id（遷移 194，W33）：同一組（父、目標）在每台都是同一個 id，兩台各建一次就是同一列，撞不到 | 已是 | (c) |
| `actors` 的三個唯一鍵（登入連結、邀請的電子郵件、邀請的 token） | `dbUnits.ts:261-266`：修改包不建人、不設登入連結、不帶邀請（`spine/actorsInBundles.ts` 拒收前兩者，邀請欄位 `exclude`），這三個鍵只會由本機寫入填 | 不需要：合併寫不到這些欄位 | (c) |
| 個人空間、預設空間一個（`spaces_one_personal_idx` 等，`093_spaces.sql:43`） | 由資料算出的 id | (c)【推論】：條件裡的 `deleted_at` 是 W19 的檢視欄位，W19 改了以後要重看 | M4 |

---

## 4. 守門：用機器擋住新的「合併時寫回」

兩層，都放在既有的守門檔旁邊，不另立第二套（`packages/backend/src/test/guards/stampedMergeCallers.guard.test.ts` 已守「合併只有 `applyChangeBundle` 一個入口」）。#2314 提案第 6.5 節的兩道併進這裡。

### 4.1 執行時（行為）

1. **合併不產生這台的新寫入**：`applyChangeBundle` 前後，這台的 `sync_clock` 下一個號碼不變，`sync_stamps`／`sync_stamp_heads` 裡沒有新的「來源是這一台」的標記。
   放在每個交換與快照測試的結尾檢查（issue #1976 的那一道，README「接上傳輸前必須完成」），模擬器 `StampedWorld.ingest` 也檢查。今天 W6 會讓它紅：用 `it.fails` 釘住，#2314 第 3 批翻成通過。
2. **同一組寫入，任何到達順序存出同一組標記與同一組同步欄位**：既有的 `expectSame`（`packages/backend/src/test/helpers/stampedBundleWorld.ts:543`）比兩台的狀態，但排除 `DERIVED_PER_NODE_COLUMNS` 列的衍生欄位；第 1.3 節 W11–W19 中**會隨快照送出**的欄位不該在排除之列（它們不在標記裡，順序依賴藏在那裡）。M1 把排除清單也標成只准減少，並核對 W11–W19 哪些今天被排除。
3. **衍生＝全量重算**：收包之後，對包碰到的工作區把 W17–W20、W28–W30 用全量重算一次，結果必須和增量的相同。只在測試裡跑（成本見 README 的收包衍生數字）。

### 4.2 程式碼（清單只准減少）

1. **合併交易裡的寫入點是一份清單**：新守門 `mergeWrites.guard.test.ts` 掃 `spine/stampedImport.ts` 能 import 到的模組（`spine/stampedMerge/**`、`services/receivedDerivation.ts` 與它呼叫的 service）。這個範圍**涵蓋** `mergeUnitsIntoWorkspace`／`storeMergedUnits` 與純函式 `store.ts`（同一個檔、同一批模組），雖然它們不在產品路徑上（第 1 節範圍）；清單裡把它們標成「只給測試與工具」，將來有產品呼叫者時要先改分類。掃描列出每一個 `INSERT`／`UPDATE`／`DELETE`／`snapshotRows(` 呼叫的 SQL 函式名稱，和清單比；清單以 `// ratchet:list merge-writes` 標記，每項寫第 1 節的編號與分類。新的寫入點不在清單就紅，叫人先看決定。
2. **標記表只准 `storeUnit` 寫**：合併路徑上直接對 `sync_stamps`／`sync_stamp_heads` 下 SQL 的（今天 `dbRows.ts:768`、`:814`、`:882-883` 與 `sync_kept_ref_put`）列在同一份清單，只准減少；最終只剩 `storeUnit`。
3. **合併路徑上不准配發序號**：`allocateMergeStamp` 與任何呼叫 `sync_clock` 遞增的函式，不准出現在 4.2.1 掃到的模組（今天唯一的違反是 W6，列為例外，#2314 第 3 批刪掉）。
4. **`storeUnit` 只收 join 過的單位**【建議，做法待 M1 比較】：
   - 甲：型別上做一個 `JoinedUnit`（只有 `mergeUnit` 能產生），`storeUnit` 只收它；`droppedBySeen`、`withoutValues` 這類往下砍的函式回傳一般的 `Unit`，型別上就存不進去。
   - 乙：執行時在 `storeUnit` 前斷言「存的頭集合 ⊇ 本機原有的頭中沒被新頭看過的」。
   甲在編譯時擋、不花執行時間，但要遷移所有呼叫者；乙小但只在測試踩到時才擋。建議甲，M1 寫兩個草圖再定（AGENTS.md「新公共介面先比較兩種設計」）。
5. **觸發器在合併時讓開或列名**：掃 `db/schema.sql` 的觸發器函式，條件**不是**「有沒有出現 `sync_import_active`」（W22 的 `sync_restore_kept_ids` 讀它，只是用來暫時切換設定，`243_kept_ids_on_the_creation.sql:114`、`:125`、`:128`，照字面搜尋會漏掉），而是「寫到會同步的表（`syncClasses.json` 的 stamped 類），或在 BEFORE 觸發器裡改寫 `NEW` 的欄位，而且合併時沒有在函式開頭 `IF sync_import_active(...) THEN RETURN` 提早回」。符合的列進清單（今天 W22、W24、W26、W27、W33、W34、W35，以及只在快照路徑走到、已由 `clearWhatInsertTriggersMade` 收拾的 `workspaces_default_space`），每項寫分類，只准減少。判斷「有沒有提早回」用解析函式本體的第一個 `IF`，不是全文搜尋。

---

## 5. 三條性質怎麼測

每一種單位都檢查：**交換**（`merge A B = merge B A`）、**結合**（`merge (merge A B) C = merge A (merge B C)`）、**冪等**（`merge A A = A`），加上決定裡的「本機操作只往上長」（`merge S (op S) = op S`）。
狀態一律從**走得到的狀態**產生（從空的工作區跑一串操作與交換），不用任意的集合：任意集合會違反「同一個標記只有一個內容」「`saw` 只指同單位」這些前提，測出來的反例不是真的。

| 單位種類 | 例子 | 合併（join） | 要額外檢查的 | 產生器 |
| --- | --- | --- | --- | --- |
| 後寫者勝（多值暫存器，顯示取最新） | `title`、`body`、`parent`、`slug`（`written_slug`）、屬性值 | 頭的聯集再留沒被看過的（W1） | 顯示的值只看頭集合；W3 `staleCreation` 丟掉的不會再成為頭；W4 的偏序（帶 id ＞ 被清空，有值 ＞ 沒值） | **窮舉**：`stampedExhaustive.test.ts` 的走法，2 台 × 4 次、3 台 × 3 次，收集每個中間狀態去重，兩兩、三三檢查；三三太多時只取同一個交錯裡出現的三個 |
| 多值（保留所有並行的值） | 衝突的頭、`sync_stamp_heads` | 同上；不同的是顯示「全部」 | 衝突集合（`conflictsOf`）也是頭集合的函式 | 同上 |
| 集合（加入、移除） | `node_tags`、`space_members`、JSON 集合欄位（`writeJsonKey` 的集合型） | 每個元素一個多值暫存器（現行），或加移集合 | 排序後寫入的結果只看元素集合 | **窮舉**元素數 ≤ 3；**隨機**（`fast-check` 風格，種子隨機、找到的反例寫成固定測試）擴大元素數 |
| 代數（只增的計數） | #2314 的 `lives`／`life` | 聯集；`life` 取最大 | XS8 代數只增 | 窮舉，照 #2314 提案第 6.5 節 |
| 「握有」的向量 | `sync_origins.have`、時鐘 | 每個標籤、每個來源取最大 | 和實際握有的寫入一致（沒有缺口時） | 隨機產生到達順序與遺失、重複 |
| 由同步狀態算出的物化欄位 | W11、W15、W17–W20、W28–W30 | 不是 join，是**函式**：要驗「同一份狀態 → 同一個結果」與「增量＝全量」 | 每台算出相同；順序不同算出相同 | 差分：同一組寫入，**每一種到達順序**（窮舉小範圍）都跑完增量，再跑全量重算，三者比對 |

**差分對照**：純函式核心與 Lean 模型（issue #2332）的比對照 #2314 提案第 6.5 節；本案多一層「資料庫存出的結果＝純函式核心算出的結果」：同一串操作同時餵給 `StampedWorld`（記憶體）與兩台 PGlite，結尾比標記與第 4.1 節第 2 點的欄位。

**負向對照**（每一條都要讓上面的檢查變紅，寫成植入的測試）：

1. `storeUnit` 前套 `droppedBySeen`（今天的行為）→ 重建後再刪的交錯裡結合律紅；
2. `deleted_at` 用 `now()`（W11 今天的行為）→ 第 4.1 節第 2 點紅；
3. 收包衍生只對包裡的列增量、漏掉一種觸發（例如拿掉 `relinkAfterMove`）→ 「增量＝全量」紅；
4. 合併時呼叫 `allocateMergeStamp`（W6）→ 第 4.1 節第 1 點紅；
5. 標籤同名的唯一索引留著 → 兩台各建同名標籤的交錯「最終收斂」紅（M3 的固定測試）。

---

## 6. 分批（和 #2314 的 8 批怎麼排）

| 批 | 內容 | 依賴 | 和 #2314 的關係 | 證明 |
| --- | --- | --- | --- | --- |
| M0 | 本盤點（只有文件） | — | 和 #2314 第 0 批並列 | 文件檢查 |
| M1 | **守門與清單**：第 4.2 節第 1–3、5 點（清單由第 1 節開始，只准減少）；第 4.1 節第 1、2 點（W6 以 `it.fails` 釘住）；`rules/functionRefs.ts` 檔頭改寫；第 4.2 節第 4 點的兩個草圖與選定 | M0 | 和 #2314 第 1 批同時或略早；#2314 第 6.5 節的兩道併進這批 | 守門本身的負向對照（植入一個新寫入點會紅） |
| M2 | **刪除時間與專注**：W11、W12 改成由勝出標記的時間算；W13 只抄建立的值；`focus_sessions` 的讀取與 `endFocus` 接 4.4 | M1 | 不碰 #2314 的檔案；W12 拿掉的那支與 #2314 第 3 批碰同一段 `dbRows.ts`，先合者讓另一方 rebase | 負向對照 2；順序不同的欄位比對 |
| M3 | **標籤同名**：先寫會紅的固定測試確認第 3 節的推論；唯一索引改成只擋本機寫入；顯示的名字由 `rules/names.ts` 算並接到讀取 | M1 | 無 | 負向對照 5；真 Postgres 跑 |
| M4 | **快照的物化欄位**：W17–W19 加「增量＝全量」差分測試；快照不帶 `space_id`、`slug`、`spaces.deleted_at`，收的一方重算；W20 的錨點位置十欄與建議項目的三個顯示欄位在 `snapshotTables.json` 標成衍生；`content_nodes_check_space` 改查寫入的空間；slug 留一份規則；4.10 的切法套到樹與垃圾桶 | M1 | 需在 #2314 第 3 批（包與快照格式改版）**同一次資料形狀升號**裡改快照格式，避免升兩次 | 第 4.1 節第 3 點；`seedReplay`、`stampedBundleTwoProcess` 在真 Postgres（#2296 若因此變綠要另外說明，不能當作已修） |
| M5 | **自然鍵與收包衍生**：W16 兩列都留、檢視選一列；W28 `_block_autotag` 改讀時算；W29 `value_type` 改由定義算；W30 差分測試；W20 缺口 ①（actor 晚到時重算或讀時解析 `decided_by`），先寫會紅的固定測試確認推論 | M1、#2314 第 3 批 | W16 動 `makeCarriedRow`，在 #2314 第 3 批（同一檔大改）之後 | 負向對照 3；第 4.1 節第 3 點 |
| M6 | **`actors_sync_spaces`**：擁有者與成員由 actors 列算出；觸發器合併時讓開 | M1 | 無 | 開放第二個人經包傳送之前；兩人各自加入的交錯收斂 |

**(d) 的 9 處**不另開批：W2 在 #2314 第 1 批、W6／W7／W25 與 W8 的 join 在第 3 批、W24／W31 與 W9／W27 的正名在第 4 批、W21–W23 在第 5 批。每一批合併時從第 4.2 節的清單刪掉對應的項目（清單只准減少，這就是進度表）。

**接上傳輸之前必須完成**：M1–M5 與 #2314 第 1–6 批（傳輸第 8 批「第一台加入」之前）。理由同 #2314：M4 改快照格式、M3 不改就有永久卡住的推論。M6 在「第二個人經包傳送」之前；今天被 `bundle_actor_not_allowed` 擋住。

建議的先後：M1 → （#2314 第 1 批）→ M2、M3 → （#2314 第 2、3 批）→ M4、M5 → （#2314 第 4–6 批）→ M6。

---

## 7. 我沒有驗證的

- 標【推論】的都沒有用測試確認，最要緊的三項：標籤同名會永久卡住（M3 先寫固定測試）、收包衍生的增量和全量會不同（M4、M5 的差分測試）、`_block_autotag` 的順序依賴。
- 35 處的清單是讀程式找出來的，不保證完整；M1 的機器清單是第一次「掃得到的全部」，它和這份不同時以它為準，差異補進清單。
- 對 #2296、#2012 的歸因都是「候選」，沒有重現到這份列的某一項。
- 沒有跑任何測試；這份只改文件。
