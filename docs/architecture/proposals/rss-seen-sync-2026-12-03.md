# 提案：`rss_seen`（RSS 已讀）怎麼跟著修改包走

> 狀態：提案（2026-12-03）。**存法乙已實作**（migration 253，見下面「實作」）；還沒做的只剩共用已讀（第 6 節第 1 題，另開一批）。以下第 0–7 節是提案原文，沒有改；現行規則在[合併核心 README](../../../packages/backend/src/spine/stampedMerge/README.md)「矛盾時較晚的贏」與 `dbUnits.ts` 的 `rss_seen` 那一列。
> 完成後：歸檔
> 依據：讀 `origin/main`（2026-12-03）的程式。推論一律標【推論】，沒驗證的標【沒驗證】。
> 上層文件：[自己的節點之間的傳輸 §2.11、§6 第 5 列](own-node-transport-2026-11-22.md)、[合併核心 README](../../../packages/backend/src/spine/stampedMerge/README.md)。
> 這份提案解開的事：A6 檢查（`packages/backend/src/test/carriedTables.integration.test.ts:55-58`）今天照實拒絕加入，
> 因為 `rss_seen` 是快照帶、包不帶的最後一張表；它擋住第一台裝置加入（第 8 批）之前的 A6。

## 實作（2026-12-03，擁有者在 #2310 照建議決定第 6 節五題）

- **記號的鍵**：（訂閱, 人, guid），一列一個單位 `seen`（`seen`＋`seen_at`）。遷移 253 加三欄並由文章列回填、換主鍵、改掛訂閱外鍵；`staging_id` 拿掉（由訂閱＋guid 就找得到同一篇，不會少任何東西；這是刪欄，部署前要擁有者同意，遷移檔頭有只讀預覽）。
- **矛盾時較晚的贏、不留衝突**（第 2 題）：核心原本每一張表都把輸的那筆留成衝突頭，沒有「這張表不記衝突」的開關；照 #2311 的討論加了一個有名字的設定 `conflicts: "later-wins"`（`dbUnits.ts` `RowSource`），純函式（`store.ts`、`rows.ts`、`mergeUnit`）與資料庫那一端（`storeUnit`、`readUnit`）走同一個 `settleHeads`；只准減少的允許清單（`guards/conflictRule.guard.test.ts`）今天只有 `rss_seen`。代價：輸的那筆不留，誰也看不到。
- **記號先到、文章後到**、**兩台各自抓到同一篇**：兩種到達順序結果相同（`test/rssSeenTravels.integration.test.ts`）。
- **孤兒記號**（第 4 題，**決定改了**）：擁有者 2026-12-03 在 #2343 決定「先不清，之後交給永久刪除新設計的本機清理」，取代原本的「90 天後清掉」。這台沒有那篇文章的記號照留，只是畫面上不顯示（讀取時對不到文章）；這一批不做任何會同步出去的清理。回收交給永久刪除重新設計（`permanent-delete-redesign-2026-12-03.md`，PR #2314，還沒合併）第 2.8 節（本機清理、因果穩定、離線期限）與第 2.12 節（清理不破壞加入）的本機清理：只在本機、因果穩定之後刪，不同步刪除（PR #2314）。
- **共用已讀還不同步**（第 1 題）：空間開了「共用已讀」，標已讀寫的是文章列自己的 `seen_at`，那一欄不跟著走。「我的裝置」頁還沒做，[傳輸提案 §5.2](own-node-transport-2026-11-22.md) 的畫面草圖寫了這一句，做那一頁時照寫。
- **快照**：照樣帶「被帶走的記號對得到的文章」（改用訂閱＋guid 對），讓剛加入的一台在第一次抓取之前就看得到已讀。

## 0. 結論（先看這裡）

1. 問題比傳輸提案寫的小一點：**文章的 id 不是亂數**。新抓的文章用「訂閱 id ＋ guid」算出 id（`modules/rss/fetch.ts:230-232`，名稱規則在 `packages/markdown/src/sharedContract.ts:48`），
   所以兩台各自抓同一篇，新的列 id 相同。卡住的只有兩件事：(a) 記號的外鍵指向文章，記號先到時建不起來；(b) 遷移 201 明說**舊文章沒有改 id**
   （`db/migrations/201_derived_ids_function_ref_stamps.sql:56-59`），舊文章的 id 是 `gen_random_uuid()`（`080_rss_staging.sql:38`），兩台一定不同【推論：舊列在那次改版之前抓進來】。
2. 三種存法：**甲** 記號掛在算出來的文章 id 上（拿掉外鍵）；**乙** 記號掛在（訂閱, guid）上（文章表本來就有這個唯一鍵）；**丙** 文章也跟著走。
3. **推薦乙**：不需要兩台的文章 id 一致，所以不必改舊文章的 id；記號不再依賴一個每台自己抓的衍生列，先到後到都不影響；成本是一次回填（只讀預覽先給擁有者看）。
4. 乙沒解決、要擁有者決定的：共用已讀的空間（`shared_seen`）今天寫在文章列自己的 `seen_at`，那一欄不會跟著走（第 6 節第 1 題）。

## 1. 今天的樣子（逐項附出處）

| 事實 | 出處 |
| --- | --- |
| `rss_seen` 主鍵（staging_id, actor_id），`staging_id` 有外鍵指向 `rss_staging(id)` `ON DELETE CASCADE`，欄位 `seen`（`false`＝這個人又把它標回未讀）與 `seen_at` | `db/migrations/092_per_person_progress.sql:27-34` |
| 表上沒有 `workspace_id`、也沒有「哪一則筆記」可以查，所以標記的觸發器在 migration 198 就被列為例外 | `198_stamps_s4.sql:16`；`202_stamps_genesis.sql:38` |
| 分類是 `stamped`，快照只帶起始標記（`genesis`） | `spine/syncClasses.json:111-115` |
| `rss_staging` 是 `derived`，快照只帶「某個被帶走的 `rss_seen` 名到的文章」，因為外鍵需要它們；不蓋標記 | `spine/syncClasses.json:172-177`；`spine/snapshotTables.json:356-367`（`where` 的 `EXISTS (SELECT 1 FROM rss_seen …)`） |
| 快照帶 `rss_seen` 時只帶這個人自己的、且文章所屬訂閱在可見空間內的列 | `spine/snapshotTables.json:368-377` |
| 文章列的唯一鍵是（訂閱, guid），抓到同一篇 `ON CONFLICT DO NOTHING` | `080_rss_staging.sql:55`，改名見 `145_rss_subscriptions_table.sql:254`；`fetch.ts:230-237` |
| 文章 id＝`derivedId(rssArticle(訂閱 id, guid))`，註解寫「誰抓都做出同一列」 | `fetch.ts:231-232`；`sharedContract.ts:47-48` |
| 保留清掃：看過很久的文章清掉內文、留下列（guid 的墓碑），列不會被刪 | `fetch.ts:298-305`；`TOMBSTONE_AFTER_SEEN_DAYS = 90`、`KEEP_FLOOR_PER_SOURCE = 50`（`fetch.ts:54-55`） |
| 讀記號：`COALESCE(個人記號, 文章列的 seen_at 不是空)`；個人記號用子查詢，不是 JOIN，所以「沒有記號」本來就是合法狀態 | `modules/rss/items.ts:29-36` |
| 寫記號：一般空間寫 `rss_seen`；空間開了 `shared_seen` 就改寫**文章列的 `seen_at`**，並刪掉這些文章上所有個人記號 | `modules/rss/staging.ts:15-31` |
| 修改包的單位來源表（`UNIT_SOURCES`）裡有 `rss_subscriptions`、`rss_mutes`（`source` 欄位就是訂閱 id），沒有 `rss_seen` | `spine/stampedMerge/dbUnits.ts:313-317` |
| A6 的「還沒帶」清單只有這一項，且只准減少 | `carriedTables.integration.test.ts:55-58`、`:95-103`；`spine/stampedMerge/README.md:333` |
| 傳輸提案原本的提議：「集合（在／不在）一個元素一個單位，和 `modules_off` 同一個機制；鍵＝(訂閱, 文章)」 | `own-node-transport-2026-11-22.md:238`；`modules_off` 的設定在 `dbUnits.ts:360`（`shape: "set"`） |

**兩台各自抓到同一篇**（要求 2 的問題）：

- 新文章：兩台各 INSERT 一列，id 因為是算出來的而相同，內容（標題、內文）可能略有不同（各自抓的時間不同）。這張表是衍生的，不帶，所以不需要合併它們；差別只在每台自己的 `seen_at`（超過回填窗口的文章抓進來就是「已看」，用本機 `now()`，`fetch.ts:221-222,234`），這也不跟著走。
- 舊文章：id 各自亂數，同一篇在兩台是兩個不同 id。任何「鍵含文章 id」的做法，舊文章都對不起來。
- 訂閱本身：`rss_subscriptions` 已經跟著包走（`dbUnits.ts:313`），所以訂閱 id 兩台相同；**如果兩台各自加了同一個網址**會是兩個訂閱 id，兩邊的記號互不相干。這是訂閱層的問題，不在本提案；`rss_subscriptions` 有沒有「網址代稱」之類的同名處理【沒驗證】（`rules/names.ts` 寫了標籤與檢視的規則，沒有看到訂閱）。

## 2. 三種存法

評比用的準則：(一) 記號先到、文章後到會不會壞；(二) 舊文章（亂數 id）對不對得上；(三) 要改的資料有多少、能不能預覽；(四) 讀取的熱路徑（每次列出文章都要算已讀）變慢多少。

### 甲：記號掛在算出來的文章 id 上，拿掉外鍵

- **單位**：一列一個單位 `seen`（`seen` ＋ `seen_at`，整列一起；分開合併會做出沒人寫過的組合，例如「已看」配上「又標回未讀」的時間【推論】）。
- **鍵／自然鍵**：（文章 id, 人）；文章 id 必須兩台相同，所以只對新文章成立。
- **合併規則**：多值暫存器，標記大的贏（README「一個單位怎麼合」）。同一個人在兩台互相矛盾（一台已看、一台標回未讀）取較晚的；要不要把輸的留成衝突是第 6 節第 2 題。
- **收件檢查**：`seen` 只能是布林；`seen_at` 不得晚於收件時鐘上限（核心已有時鐘檢查，`DEFAULT_MAX_SKEW_MS`）；文章 id 必須是 uuid；**不能檢查「文章存在」**（記號先到就是不存在），這是拿掉外鍵的代價。
- **遷移與要改的資料**：(1) 拿掉外鍵；(2) 加 `workspace_id`（由文章列回填，像 236 對三張表做的）；(3) 舊文章要把 id 改成算出來的值，連同 `rss_seen.staging_id`、`rss_staging.saved_node_id` 以外所有指到它的東西。**這會動到正式站每一篇舊文章**，遷移 201 當初為了「不碰每個使用者的資料」才明說不改。
- **孤兒記號**（沒有文章）：要有清理。拿掉 `ON DELETE CASCADE` 之後，訂閱被刪、文章被刪時記號不會跟著走，要用訂閱外鍵或掃描補回。
- **成本**：讀取路徑不變（還是用文章 id 查）；寫一次遷移＋一批要預覽的重寫；風險最高的是第 3 點。

### 乙（推薦）：記號掛在（訂閱, guid）上，文章 id 退出鍵

- **單位**：同甲，一列一個單位 `seen`。
- **鍵／自然鍵**：（訂閱 id, guid, 人）。這組（訂閱, guid）在文章表已經是唯一鍵（`080_rss_staging.sql:55`），而且是 `fetch.ts` 判斷「同一篇」的依據，所以**不需要新發明身分**。
  遷移後 `staging_id` 欄位可以保留成「目前這台對得上的那一列」的快取，也可以拿掉；讀取時改用（訂閱, guid）對文章表（`items.ts:34` 的子查詢條件改一處）。
  guid 可能很長：鍵放 guid 原文還是它的 SHA-256（`utils.ts` 的 `sha256Hex`）是實作時的選擇，我傾向存原文、另加摘要欄位建索引【推論：guid 長度沒量過，【沒驗證】】。
- **合併規則／收件檢查**：同甲，另外收件端可以檢查「訂閱 id 是這個工作區的訂閱」，但**訂閱不存在時不拒絕**（訂閱本身也可能在同一包的後面才到；單位來源之間先後由「所有表都進來之後才寫」處理，`dbRows.ts` 的 `expand` 註解），留成「掛著」的標記。
- **記號先到**：記號列照樣建起來，因為它不再有指向文章的外鍵。文章之後抓到時，讀取路徑自然對得上，**不需要任何「補列」動作**。這是乙和傳輸提案原本想法（「照 `goesWithNote` 留著值、抓到文章時補列」，README:333）的差別：不補列，因為根本沒有列要補。
- **舊文章**：對得上（只靠訂閱 id 和 guid，兩台都一樣）。
- **遷移與要改的資料**：(1) 加 `subscription_id`、`guid`、`workspace_id` 三欄，由文章列回填（一次 UPDATE…FROM，**不改任何既有 id**）；(2) 主鍵換成（訂閱, guid, 人）；(3) 拿掉外鍵、改掛訂閱外鍵 `ON DELETE CASCADE`（訂閱被刪，記號跟著走）；(4) 補觸發器與 `UNIT_SOURCES` 一筆（`workspace` 用第 1 欄、`rows: true`，像 `rss_mutes`，`dbUnits.ts:317`）；(5) 升 `SYNC_DATA_SHAPE_VERSION`（單位多一種）；(6) 從 `NOT_CARRIED_YET` 刪掉這一項（`carriedTables.integration.test.ts:57`），README:333 改成「已做」。
  回填前的唯讀預覽（實作批要附，這裡先寫形狀）：
  ```sql
  -- 只有 SELECT。各數字給擁有者看過才在正式站跑遷移。
  SELECT count(*) AS marks_total,
         count(*) FILTER (WHERE st.id IS NULL) AS marks_without_article,   -- 預期 0：外鍵保證
         count(DISTINCT st.subscription_id) AS subscriptions_touched,
         max(length(st.guid)) AS longest_guid
  FROM rss_seen rs LEFT JOIN rss_staging st ON st.id = rs.staging_id;
  SELECT count(*) AS duplicate_keys FROM (
    SELECT st.subscription_id, st.guid, rs.actor_id FROM rss_seen rs JOIN rss_staging st ON st.id = rs.staging_id
    GROUP BY 1,2,3 HAVING count(*) > 1) d;                                  -- 預期 0：（訂閱, guid）唯一
  ```
- **孤兒記號**：記號可以比文章活得久（文章被清掃成墓碑後列還在，所以對得上；訂閱被刪則記號跟著被刪）。真正的孤兒＝記號先到、這台永遠抓不到那一篇（例如那篇已經滾出來源的 feed）。要有保留期限；沿用 `TOMBSTONE_AFTER_SEEN_DAYS`（90 天，`fetch.ts:54`）是最不用新定的數字【推論：與傳輸提案 §8 決定 5 的 90 天離線上限是同一個量級，兩者要不要刻意一致沒查】。
- **成本**：讀取路徑多一個以（訂閱, guid）對文章表的條件；文章表已經有這組唯一索引，所以不需要新索引來讀文章這一端；記號表要有（訂閱, guid）上的主鍵索引（本來就是主鍵）。比甲多三欄、少一次 id 重寫。

### 丙：文章也跟著走

- **單位**：`rss_staging` 從 `derived` 改成 `stamped`：一篇文章一個單位 `*`（建立後不變）＋ `seen`／`saved`／`body` 各自的欄位。記號保留外鍵。
- **鍵／自然鍵**：文章 id（要兩台相同＝同樣只對新文章成立，舊文章要改 id，同甲第 3 點）。
- **收件檢查**：內文大小上限、網址只准 http(s)（`fetch.ts` 已經在抓取時做，收件端要重做，因為包裡的內容不可信）。
- **誰抓**：傳輸提案 §2.13 說有外部效果的背景工作只在中心跑；若只有中心抓，裝置只收，兩台「各自抓到同一篇」就不會發生，但手機／桌面離線時就沒有新文章。
- **成本**：資料量最大（內文，傳輸提案 §2.10 要包有上界）；清掃（老化、墓碑）也變成會被複製的寫入，每台各自清掃會互相覆蓋；`saved_node_id` 指向筆記，又多一條「筆記先到還是文章先到」的次序問題。收益只有「文章也同步」，而使用者要的是「已讀同步」。
- **結論**：把一個設計成「每台自己抓、可再抓」的衍生表升格，只為了讓一個記號的外鍵成立；不採用。

### 比較

| | 甲：算出的 id | 乙：（訂閱, guid） | 丙：文章也走 |
| --- | --- | --- | --- |
| 記號先到文章 | 能（拿掉外鍵） | 能（沒有外鍵要成立） | 靠 `missing-ref` 機制，次序要證明【推論】 |
| 舊文章 | **不能**，除非重寫 id | 能 | 不能，除非重寫 id |
| 動到既有資料 | 每篇舊文章的 id | 只回填三欄，不改 id | 重寫 id ＋ 文章表加標記 |
| 要有的新規則 | 孤兒清理、id 一致 | 孤兒保留期限 | 文章的合併、清掃、誰抓 |
| 讀取路徑 | 不變 | 多一個（訂閱, guid）條件 | 不變 |
| 包的大小 | 小 | 小 | 大（內文） |

## 3. 兩台各自抓到同一篇文章時怎麼辦（乙之下）

1. 兩台各自在自己的 `rss_staging` 留一列；兩列 id 對新文章相同、舊文章不同；**不合併**，因為這張表是衍生的，每台自己抓、可再抓。
2. 使用者在手機標已看：寫一筆（訂閱, guid, 人）的記號，包帶到桌面版；桌面版讀取時用（訂閱, guid）對上自己那一列，不管它的 id 是什麼。
3. 桌面版還沒抓到那一篇：記號先留著，之後抓到就自然顯示已看，不補列、不重送。
4. 兩台各自標了互相矛盾的狀態：較晚的贏；留不留衝突見第 6 節第 2 題。
5. 這個人在兩台都沒標：誰也不寫，各自用自己文章列的 `seen_at`（回填窗口與自動老化的結果）；兩台可能對「沒人標過的舊文章」顯示不同，因為 `seen_at` 用本機時鐘（`fetch.ts:221-222,234`；老化 `fetch.ts:283` 起）。這是衍生資料每台自己算的結果，不是遺失；要不要讓它一致見第 6 節第 3 題。

## 4. 實作批會動哪些檔（推論，非定案）

- `db/migrations/`：新遷移（號碼要在實作批挑，244–246 已有開著的 PR 在用）、`SYNC_DATA_SHAPE_VERSION`（`spine/syncDataShape.ts:41`，今天 10）升一號。
- `spine/stampedMerge/dbUnits.ts`：加 `rss_seen` 一筆單位來源；`spine/syncClasses.json:111`：加 `wired: true`、`snapshot: "rows"`；`spine/snapshotTables.json:368`：`where` 不再靠文章列（改成直接用記號列自己的訂閱欄）；`snapshotTables.json:356` 與 `syncClasses.json:172` 的 `rss_staging` 不再需要被「依賴」帶走，`snapshot` 改成 `"no"` 或照衍生處理（要重算那一筆的 `snapshotNote`）。
- `modules/rss/items.ts:34`（讀）、`modules/rss/staging.ts:26-30`（寫，`ON CONFLICT` 的鍵改成新主鍵）、`modules/rss/index.ts:29`（`personalTables`）。
- 測試：`carriedTables.integration.test.ts:55-58`（清單清空、`:95-103` 的拒絕改成通過，這是「只准減少」的方向）、`stampedShellCases.ts:72`、`helpers/stampedWorld.ts:156`、`rssStorage.integration.test.ts:192-208`、`backupCoverage.ts:70`、`backupExtras.ts:23`（備份的說明寫「文章會重抓」，要確認改鍵後備份與還原仍成立【沒驗證】）。
- 守門：`writePermissionMatrix.integration.test.ts:413` 的 `POST /api/rss/items/:id/seen` 允許集合不變（權限不是這批的範圍）。

## 5. 不做的事

- 不改權限：記號仍然只屬於本人（`snapshotTables.json:368` 的 `{person:…}`），臨時工作階段的記號不蓋章也不送（遷移 236 對其他三張表的做法，這張表要照辦並測試）。
- 不改「保存」「已看」的產品行為，不改畫面。
- 不做「整份對齊」（傳輸提案 §2.11 後半）：這張表在第一台加入之前接上，走預設那條路。

## 6. 要擁有者決定的問題

1. **共用已讀的空間（`shared_seen`）要不要跟著走？** 今天空間開了這個開關，標已看是寫文章列自己的 `seen_at` 並刪掉個人記號（`staging.ts:15-24`），而 `rss_staging` 是衍生的、不帶。例子：實驗室空間開了共用已讀，A 用手機標某篇已看，B 在桌面版仍看到未讀，因為這個狀態只在手機那台的文章列上。
   - 選項一（建議）：這一批照樣只處理個人記號，在文件與畫面（「我的裝置」頁）寫明「共用已讀還不同步」，另開一批；
   - 選項二：這一批順手把共用的已看也存成記號（用一個保留的「共用」人身分），多一個保留值要定。
2. **同一個人在兩台互相矛盾時，輸的那一筆要不要留成衝突？** 例子：手機標「已看」，同時桌面版離線把同一篇標回「未讀」。建議：**較晚的贏，不顯示衝突**，因為這個狀態沒有需要人判斷的內容；代價是核心的衝突紀錄會多一些沒人看的列（可以對這張表設成不記，要核心支援，【沒驗證】現在有沒有這個開關）。
3. **沒人標過的舊文章，兩台顯示不同算不算問題？** 例子：兩台的「回填窗口」與「自動老化」以各自的時鐘算，同一篇沒人標過的文章在手機是已看、桌面版是未看。建議：不算，這是衍生資料；若要一致，可以讓老化的結果也存成記號（寫入量大），不建議。
4. **孤兒記號留多久？** 例子：手機標了一篇已看，桌面版離線兩個月，那篇早已滾出來源的 feed、桌面版永遠抓不到。建議：照 `TOMBSTONE_AFTER_SEEN_DAYS`（90 天）之後清掉；不清則這張表只增不減。
   **決定（2026-12-03，取代原建議）**：先不清；回收交給永久刪除重新設計（`permanent-delete-redesign-2026-12-03.md`，PR #2314，還沒合併）第 2.8／2.12 節的本機清理（因果穩定、不同步刪除，PR #2314）。見上面「實作」。
5. **回填舊記號的遷移要不要等你看過數字？** 乙不改任何文章 id，只加三欄並回填，但仍是正式站每一筆記號的 UPDATE。建議：實作批附第 2 節的唯讀預覽，部署前你看過數字並同意（共同規則）。

## 7. 我沒有驗證的

- 兩台各自加了同一個網址的訂閱會怎樣（第 1 節末）。
- guid 的實際長度與資料量；記號表目前有多少列。
- 核心有沒有「某張表的衝突不記」的開關（第 6 節第 2 題）。
- 備份與還原（`backupExtras.ts`）在改鍵之後是否仍成立。
- 丙的「記號先到文章」靠 `missing-ref`（`dbRows.ts:837,944`）處理是否足夠，沒有讀到足以證明的測試。
