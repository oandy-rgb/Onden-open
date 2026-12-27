# 整個工作區的「歷史」API

> 狀態：現行（最後確認 2026-12-26）
> 涵蓋：packages/backend/src/services/history/**, packages/backend/src/routes/history.ts

何時讀：改 `routes/history.ts`、`services/history/*`，或前端「歷史」畫面（`components/history/`）時。
後端全部限制在「呼叫者讀得到的筆記」（`readableScopeSql`；已刪除用 `readableTrashedNodeIds`）。

## 合約（最終版）

**`space` 查詢參數**（`/activity`、`/day`、`/feed`、`/deleted`、`/deleted/:id`，可選）：空間 id。有給時只算 `n.space_id = <id>` 的筆記，
疊在讀取範圍之上；呼叫者讀不到或不存在的空間＝沒有任何資料（空結果／404），不洩漏空間是否存在；不是 uuid 回 400；不給時行為不變。
AI 執行只列該空間的筆記，一篇都不在該空間的執行不出現。回應裡每筆筆記（`DayNote`、agent run 的 `notes`、`deleted`）都帶 `space_id`（可為 null）。
撤銷／取消撤銷 API 不變，前端只送篩選後的 `node_ids`。

| 路由 | 回應 |
| --- | --- |
| `GET /api/history/activity?days=14&until=YYYY-MM-DD` | `{ days: [{ date, you, agents }] }`，`days` 1–90，最後一天是 `until`（預設今天），沒有修改的日子補 0 |
| `GET /api/history/day?date=YYYY-MM-DD` | `{ notes: [DayNote], agent_runs: [{ run_id, agent_name, started_at, summary, notes: [{ id, title, added, changed, removed }], undone }] }`；`DayNote` = `{ id, title, edits, first_at, last_at, actors: [{ name, kind }], created, change, ink, board_ink }`（`ink`／`board_ink`：當天在手寫頁／白板筆層畫了、擦掉幾筆，沒變＝null）；另有 `rewinds: [RewindCard]`（見下） |
| `GET /api/history/day/notes?date=YYYY-MM-DD&offset=0&limit=50` | `{ notes: [DayNote], notes_total, edits_total }`：該天第 `offset` 篇起的 `limit` 篇（那天的日記排第一，其餘新到舊，`limit` 1–200），與 `/day` 的 `notes` 同一順序、同一內容；`/feed` 只送每天最前面 50 篇，「顯示更多」用這條取後面的 |
| `GET /api/history/feed?until=YYYY-MM-DD&days=14` | `{ days: [{ date, end_at, notes: [DayNote], notes_total, edits_total, agent_runs, rewinds }], earlier_day }`：每天的 `notes` 只有前 50 篇（那天的日記排第一——標題或 slug 就是那天的日期——其餘新到舊），`notes_total`／`edits_total` 是該天（呼叫者讀得到的）全部篇數與修改次數；`[until-days+1, until]` 之間**有修改的日子**，新到舊，沒有修改的日子不回傳；`days` 1–31，`until` 預設今天 |
| `GET /api/history/deleted?days=30` | `{ notes: [{ id, title, deleted_at, space_id, blank, under }] }`（`under`：同一次刪除帶走、在它底下且看得到的筆記數；任務等隱藏筆記不算），`days` 1–365；救回用既有 `POST /api/nodes/:id/undelete` |
| `GET /api/history/deleted/:id` | `{ id, title, markdown, deleted_at }`：一篇刪除筆記刪除前最後的內文（兩欄版右欄的預覽）。不是已刪除、已永久刪除、或呼叫者讀不到（`canReadRetainedNode`）一律 404 |
| `POST /api/history/deleted/purge` body `{ items: [{ node_id, expected_ids }] }` | `{ results: [{ node_id, purged: true, media_removed } \| { node_id, purged: false, code }] }`，1–200 筆 |
| `GET /api/history/rescues` | `{ rows: [RescueRow] }`：被永久刪除時另一台還在改的筆記，與那些修改的白話說法（`packages/contract/src/history.ts` `RescueRow`：`title`、`items`、`with`、`day`；`id` 只給動作用）。只列呼叫者讀得到的空間的。同一個 id 已重建（例如重開那天的日記）的筆記，死掉那一代的救回照樣列出。`day`：這一行是呼叫者自己個人空間裡某一天的日記、而且有可以放回的內文時是那一天（`YYYY-MM-DD`；從救回的標題或網址代稱找，找不到就從刪除那天往前後各 20 年逐日比對算出來的 id），否則 `null` |
| `POST /api/history/rescues/:id/put-back-into-day`（沒有 body） | `{ day }`：「放回 <那一天> 的日記」：伺服器自己讀這一行救回的內文，接在那一天的日記後面（那天已重開就接在後面；沒有就以同一個 id 建下一代），只把**放回去的**處理掉：內文，加上日記現在的值和救回的值一樣的筆記欄位（標題、網址代稱就是那一天、新筆記本來就有的值）；另一台改的標題這類日記沒寫的，和掛在筆記上的標籤、屬性等，都留在清單上，同一筆交易。權限同「不要了」（403 先於其他檢查）；這一行不是呼叫者某一天的日記、或已沒有內文 409 `not_a_day_note`；那天沒有日記又關了日記功能 409 `no_day_note`（什麼都不寫）；404 同上 |
| `POST /api/history/rescues/:id/save`，body `{ default_title }` | `{ note_id }`：「存成新筆記」：用救回的標題（救回沒留標題時用畫面送來的 `default_title`，已是使用者語言；缺或空 400）、內文在原空間建一則新筆記，套上還存在的救回標籤，再把這一行處理掉（同一筆交易）。沒有這一行或讀不到 404 `rescue_not_found` |
| `POST /api/history/rescues/:id/dismiss` | `{ set_aside }`：「不要了」：這一行的修改（連同掛在筆記上的列）在每一台都處理掉。只有人能按（權限 irreversible），404 同上 |
| `POST /api/history/agent-runs/:runId/undo` body `{ node_ids }` | `{ undone, conflicts, kept, skipped, mixed }`（皆為筆記 id 陣列） |
| `POST /api/history/agent-runs/:runId/redo` | 同上 |
| `GET /api/history/at?t=<ISO>&space=` | 見〈回到某個時間點〉：`{ at, counts, notes }` |
| `GET /api/history/at/:id?t=&space=` | 一篇筆記當時與現在：`{ id, status, title_then, markdown_then, title_now, markdown_now, deleted }`；讀不到或不在清單內 404 |
| `POST /api/history/rewind` body `{ t, space?, restore_ids, undelete_ids, delete_ids }` | `{ rewind_id, restored, undeleted, deleted, stale, unwritable, skipped }`（皆為筆記 id 陣列；`rewind_id` 為 null＝什麼都沒寫） |
| `POST /api/history/rewinds/:rewindId/undo` body `{ node_ids }` | `{ undone, conflicts, kept, skipped }` |

- **`change`**（`DayNote`）：這天這篇的內文變化。基準＝當天第一次儲存**之前**最後的內文（沒有就是 ""，即新建），
  對上當天最後一次儲存的內文，用 `summarizeChange` 同一套段落對齊算出
  `{ added, changed, removed, sections, sample, sample_kind }`。`sample` 是第一處（文件順序）有字可顯示的改動段落：
  新增或改寫用新內容、刪除用舊內容（`sample_kind` = `added | changed | removed`），去掉開頭的標題／清單／任務框／引用記號與結尾的 `^id`，
  多行併成一行，最長 120 字（超過截成 119 字加「…」）；沒有可顯示的文字時 `sample` 與 `sample_kind` 為 null。
  內文當天沒變（只改標題，或改了又改回來）時三個計數為 0。任一邊內文已被清除時整個 `change` 為 null。
  段落對齊與「哪些段落被動到」在 `noteVersions.ts touchedSegments`，筆記版本清單（`summarizeChange`）與這裡共用，輸出不變。
- **`/feed`**：與 `/day` 同樣只含呼叫者讀得到的筆記與 agent 執行，內容是同一個函式（`notesEditedBetween`／`agentRunsBetween`）一次算多天。每天只取前 `FEED_NOTES_PER_DAY`（50）篇，變更摘要與參與者只對這些列計算（排名、總數在同一個查詢內，參與者每個（日、筆記）只聚合一次）；前後內文雜湊用一個語句的 LATERAL 查出。
  `earlier_day` 是窗口之前最近一次內文儲存所在的日子（null＝沒有更早的）：下一頁用它當 `until`，整段 14 天都沒修改也能一步跨過。
  它是提示，不是保證：那次儲存可能屬於一個在窗口內結束的修改，所以下一頁可能是空的，但會再給出更早的 `earlier_day`，一定會走到 null。
- **`blank`**（已刪除）：一般筆記（不是白板）、內文去空白後為空、沒有任何以它為上層的筆記（不論是否一起被刪）、沒有存在內文以外的內容（`ink_data`、`sketch_data` 等；`_` 開頭的匯入／發布紀錄不算），而且標題只是預設名稱：空的、「未命名」「Untitled」「新筆記」「New Note」，或只有日期（空白的日記）。新筆記建立時一定有預設名稱，不會是空標題。
  所以永久刪除它只會帶走它自己，前端送 `expected_ids: [id]`。
- **`POST /deleted/purge`**：對每一筆各呼叫一次 `purgeDeleted`（各自的交易、權限檢查與 `expected_ids` 比對，與單筆完全相同），
  被拒絕的筆（`not_found`、`not_deleted`、`plan_changed`、`live_descendant`、無權限等，`code` 是單筆會回的錯誤碼）記在結果裡，其餘照做；
  資料庫錯誤等非拒絕的例外會中止並照一般錯誤回應。
- **日**：以工作區的時區與「一天從幾點開始」（設定 › 時間；沒設過時為 `ONDEN_TIMEZONE`，再沒有就 UTC；`localDay.ts`）切日，`end_at` 是下一天開始的前 1 毫秒。`date` 缺省為今天；格式錯誤回 400。
- **修改次數**：同一篇、同一作者、相鄰兩次保存不超過 5 分鐘合成一次；建立與還原各自算一次。版本清單另外在整篇被換掉的那次存檔分列（下方「合併成一列」），這裡、近期變動與日記時間線不分，所以次數可以比清單的列數少。
  一次修改歸在它最後一次保存的那天。`you` 是人類（含其他成員），`agents` 是 agent。
- **作者名稱**：版本清單、手寫變更、當天的「誰改了」、還原卡與備份的歷史都從事件的 `actor_id` 接 `actors` 那一列（`services/authorName.ts`）。
  **只有這台自己的 `actors` 列、`type = 'session'` 才算臨時工作階段**：讀取面送種類 `session`、名稱 `null`，畫面寫「臨時工作階段」（`lib/history/historyAuthor.ts`，版本清單與段落歷史共用）。
  這台沒有列的作者（被移除的成員或 AI；別台的工作階段的列不會來到這台）**不是**證據：名稱 `null`、種類照事件自己記的（畫面「某位成員」／「AI」），當天活動不列。
  畫面只在作者名稱等於目前登入的人時寫「你」；沒有名稱的作者不會是「你」。
  從備份帶進來的版本只用它帶來的名稱（`tx_meta.history_import.actor_name`）；那個名稱是 `null` 時就是沒有名字，**不再**落到做還原的人（`versionAuthor`）。
  事件清單（`/api/events`）只回 `actor_id`、沒有名稱與種類；畫面怎麼顯示一個查不到的 id 見[工作階段讀開啟者的個人資料](proposals/sessions-reads-own-2026-11-17.md) 第 3 節。
- **`summary`**：session 的提示文字（空白壓成一格、超過 80 字截短加「…」）；沒有 session 的舊紀錄為空字串。
- **`added/changed/removed`**：該次執行前後內文的行數差（一行被改成另一行算 `changed`，其餘為新增或刪除）。
- **`undone`**：這次執行裡「可以回去的筆記」（非本次建立、有執行前內文）全都已撤銷且之後沒有取消。
- 撤回只拿掉這次執行自己寫的：別人在它兩次寫入之間打的字會留下（每一段連續的 AI 寫入各自反向合併）。以段落為單位比對（`services/noteMerge/undo.ts`）：人沒改過的段落回到執行前、執行新增的段落拿掉，人改過的那一段才可能衝突。兩邊改過同幾行時留別人的字，筆記列在 `kept`（也在 `undone`）。
- 沒有權限寫入的筆記、不在這次執行裡的筆記、本次執行建立的筆記（沒有「之前」）、內容已被清除的筆記：不動，放進 `skipped`。
- 執行改的每一段都和人後來的修改混在一起、撤回（或取消撤回）什麼都拿不掉的筆記：不存檔、不記成已撤回、不進收件匣，放進 `mixed`（不在 `undone`）。
  沒有撤回標記，所以也沒有取消撤回可做（`updateNode` 對這種存檔丟 409 `agent_run_mixed`，`agentRunUndo` 接住）。
  有重疊行而進收件匣的筆記同時在 `undone` 與 `conflicts`。重送同一個動作（回應遺失後重試）不再寫入，仍回報在 `undone`。
- 找不到該次執行（或其中沒有讀得到的筆記）回 404。

## 回到某個時間點（看那時的樣子、還原到這時）

### 第 0 步的結論：事件紀錄能可靠重建什麼

| 項目 | 能不能重建 | 依據與取捨 |
| --- | --- | --- |
| 標題與內文 | **可以，會還原** | 每個 `NODE_CREATED`／`NODE_UPDATED`／`NODE_RESTORED` 帶 `title` 與 `body_hash`（內文在 `blobs`）；T 當時的版本＝T 之前（含）最後一個這類事件。事件不會被改寫或刪除（唯一例外是永久刪除時的內容清除）。 |
| 筆記在不在 | **可以，會還原** | T 之前有內文事件，且最後一個 `NODE_CREATED`／`NODE_DELETED`／`NODE_UNDELETED` 不是刪除 → 當時在。「T 之後新增」要有**正面證據**：它的 `NODE_CREATED` 在 T 之後，而且 T 之前沒有任何內文事件。沒有建立事件（其他種建立、事件已清除）的筆記不會被當成「之後新增」，所以不會被刪。 |
| 位置（parent） | **不可靠，這版不還原** | `NODE_CREATED` 不一定記上層；搬動走好幾條路（編輯 PATCH 的 `parent_id`、搬到別的空間、標籤合併、升格…），不是每條都記下舊位置。猜錯會把筆記放到錯的地方，寧可維持現在的樣子。 |
| 標籤 | **不可靠，這版不還原** | `TAG_APPLIED`／`TAG_REMOVED` 有，但標籤合併、刪除、串聯移除等路徑不會逐篇留下對稱事件，重建結果可能與當時不同。 |
| 白板／手寫內容、媒體檔、標籤定義、模組、設定、網站發布 | 不在範圍 | 它們的資料不是靠這條內文事件鏈；確認畫面白話寫「只還原筆記的內容」。 |

筆記屬於哪個空間用**現在**的 `space_id`（搬過空間的筆記算現在那個空間）。只算 `node_type = 'content'` 且不隱藏的筆記。

### `GET /api/history/at`

`t` 是帶時區的 ISO 時間（沒有或格式錯回 400；比現在晚就當現在）；`space` 同其他路由。只算呼叫者讀得到的筆記
（活的：`readableScopeSql`；已刪除保留的：`readableTrashedNodeIds`，與 `canReadRetainedNode` 同一條規則），讀不到的完全不出現。
一次 SQL 取每篇 ≤T 的最後內文事件與最後生命週期事件（`DISTINCT ON`），不是每篇一個查詢。

| `status` | 意思 |
| --- | --- |
| `same` | 當時在，標題與內文跟現在一樣（只計數，不列出） |
| `changed` | 當時在、現在還在，標題或內文不同；附 `change = { added, changed, removed, sections }`（當時 → 現在，與版本清單同一套段落對齊；只算前 300 篇，其餘為 null） |
| `deleted_since` | 當時在、現在在「最近刪除」 |
| `created_since` | T 之後才建立、現在還在 |

回應 `{ at, counts: { same, changed, deleted_since, created_since, total }, notes: [...] }`；`notes` 不含 `same`，依 changed、deleted_since、created_since 排。
不回傳內文；單篇用 `GET /at/:id`。

### `POST /api/history/rewind`

伺服器**不信任**瀏覽器送來的清單：在工作區事件鎖內重算 T 的狀態，再逐個 id 檢查它確實屬於被指定的那一組
（`restore_ids`⊂changed、`undelete_ids`⊂deleted_since、`delete_ids`⊂created_since；有給 `space` 時只算該空間），
不屬於的記在 `stale`（例如之後又被改過、不在這個空間）。三組加起來超過 2000 篇回 400 `rewind_too_many`，什麼都不寫。
一個交易完成（`withEventTransaction`；每篇一個 savepoint，一篇被拒不影響其他篇）。每篇都走既有的寫入服務，權限、事件、slug、衍生狀態都與一般操作相同：

- 還原內容：`updateNode` 寫一個**新版本**（T 的標題＋內文）。沒有刪或改任何舊事件。內文與標題已經是 T 的就不寫。
- 救回：`undeleteNode`（`restoreLive`，連同一起刪掉的子孫與被刪的上層），之後若內文不是 T 的，再寫一個新版本。
- 之後新增的：`trashNode`（軟刪除，進「最近刪除」，絕不硬刪）。它底下活著的子筆記照既有規則一起進垃圾桶，所以**只要底下有一篇不是「之後新增」的筆記
  （例如較舊的筆記後來被搬進來），這篇就整個跳過**（`skipped`），不把舊筆記連帶刪掉。
- 沒有寫入權限（`AuthorityError`／`ScopeError`）的記在 `unwritable`，其他不動。全部沒寫 → `rewind_id: null`，不留紀錄。
- 重送同一個請求：idempotency key 重複＝原結果；沒有 key 時，狀態已是 T 的筆記變成 `stale`，不會再寫一遍。

### 怎麼記、怎麼撤回（沒有新的資料表）

每個寫出的事件的 `tx_meta` 帶 `rewind_id`（隨機 uuid）、`rewind_to`（T）、`rewind_kind`（`restore`｜`undelete`｜`undelete_content`｜`delete`）。
feed 的 `rewinds`（`/day` 與 `/feed` 每天）由這些事件依 `rewind_id` 分組：`{ rewind_id, to, at, actor_name, notes: [{ id, title, space_id, kind }], undone }`，
只含呼叫者讀得到的筆記；一張卡片都沒有可讀筆記就不出現。**選擇不把還原建模成 `agent_runs` 那樣的 run**：agent run 的「前後內文」是從 run 分組推出來的，
還原的前後內文本來就在事件鏈上（上一個內文事件），而且還原要處理刪除／救回，agent run 沒有這兩種；沿用的是 `agentRunUndo` 的**合併作法**（`updateNode` 的 `baseMarkdown`＋`keepOnConflict: "current"`）。
Migration `136` 只加兩個 partial index（`tx_meta ? 'rewind_id'`／`'undoes_rewind'`）讓查詢不用掃整張事件表，沒有資料變更。

`POST /rewinds/:rewindId/undo`（也是一個交易、依目前權限、每篇一個 savepoint）：

| 當初 | 撤回 |
| --- | --- |
| `restore` | 三方合併：base＝還原後的內文、theirs＝還原前的內文、ours＝現在。之後別人改的行保留；同一行兩邊都改，筆記保留現在的字，另一邊進收件匣（`BODY_CONFLICT`，回在 `conflicts`）。還原之後標題又改過就不動標題。 |
| `undelete` | 再刪一次——除非這篇（或底下的筆記）在還原之後又有人改過內文：那就保留（`kept`），因為刪掉會藏起新的工作。 |
| `delete` | 從最近刪除救回。 |

撤回的事件帶 `tx_meta.undoes_rewind`，卡片的 `undone` 與重送的 no-op 都由它推得。沒有可讀筆記或找不到 → 404 `rewind_not_found`。

### 前端

- 過去某天的清單底下有一個「那天的樣子」（今天沒有：沒有東西可比），是回頭看的唯一入口；筆記列與 AI 卡片沒有各自的「回到這之前」。
  T＝那天在工作區時區的最後一毫秒（`endOfDayInstant`）。`/rewind` 本身接受任何時間點，畫面只送一天的結束。
- 預覽（`RewindPreview`）：寬螢幕在右欄，窄螢幕是全螢幕 Modal；一句數字、三組清單（沒變的只計數）、點一篇看當時與現在的段落差異（`alignParagraphs`）、最下方「回到這一天」→ 確認畫面（`RewindConfirm`，三組各自可勾、預設全勾、一句範圍說明、離線停用）。
  預覽開著時，清單裡比 T 新的列（在月曆點較晚的一天時看得到）變淡並標「會被撤銷」，T 那天的清單上方有一條線，頁面上方有說明列；關掉預覽就恢復。窄螢幕的預覽是 Modal，關掉才看得到清單。
- 還原卡片（`WorkspaceHistoryRewindCard`）：「還原到 10/23 下午06:00 · N 篇」、列出筆記與各自發生的事、「撤銷這次還原」（先選筆記）。

### 限制

- 位置與標籤不還原（見上）。若之後要做，需要先讓每條搬動與標籤路徑都記下舊值。
- 「T 之後新增」只認 `NODE_CREATED`；其他種建立的筆記不會被刪。
- 同一個交易內的事件共用 `created_at`，切點落在同一個交易中間時以事件 id 的順序為準。
- `changed` 的段落數字只算前 300 篇。

## 版本清單與時間點讀版本表（歷史複製第 2 批，2026-11-22）

筆記、白板與標籤說明的內文、標題、手寫歷史讀版本表（`note_versions`，migration 220；規格：歷史跟著同步走的提案（PR #1935）第 5 節），不再讀 `domain_events`。
**讀者**：版本清單與 `?raw=1`（含段落歷史）、`GET /api/nodes/:id/history`、還原一版、回到某一天（`noteStatesAt`）與倒回的「回到倒回之前」（`revertStep`）、
「近期變動」（`recentVersions`）、日記視角的「這天改過」（`saveOnDaySql`）、手寫的版本／修改／當天變化（`inkChanges.ts`、`nodeReads.ts`）、備份的版本歷史（[備份搬家](backup-move.md)）。
一個入口 `services/history/storedVersions.ts`：順序、身分、作者都在那裡，各讀者不各寫一份。

- **身分**：回應的 `id`（清單、`?raw=1`、手寫的 `id`／`before_event`／`after_event`）是 `version_key`，只在一篇筆記（一個手寫單位）內有意義。
  **舊的數字網址再留一個版本**（業主 2026-11-22 決定 8）：`POST /api/nodes/:id/versions/:id/restore`、`/ink-versions/:id/restore`、`/ink-change?before=&after=` 收 key，也收這台事件的編號
  （查 `note_version_events`：那個事件記下的版本）；不是這篇的版本一律 404。過渡期過後刪掉（`spine/noteVersions.ts` 的 `resolveVersionKey`）。
  `restored_from` 是被還原那一版**所在那一列**的 key（以前是那一列的時間，畫面用 id 找列，所以對不上）。
- **順序**（第 5 節）：版本的時間（邏輯時鐘的牆上部分，沒有時鐘的舊版本用寫下的時間，毫秒）、時鐘計數、`ordinal`、key。舊版本就是以前的（`created_at`, `id`）。
  **切時間點**（回到某一天、倒回）與「這天」用 `at`，也就是畫面上顯示的那個時間（微秒）。
- **合併成一列**：同一作者、5 分鐘內合成一列（建立、還原、贏了內文衝突的存檔、把內文清空（只剩空白）的存檔各自起一列，清空前的那一列因此仍顯示原文、按得到還原；合併存檔時另存了送出的原文，合併結果從下一列開始，原文留得住自己的一列）。「同一作者」＝（`author_kind`、`author_id`、`recorded_by`），這台再加上記下那個版本的事件的行動者
  （兩個 AI、兩個臨時工作階段在這台仍是兩位作者；別台來的版本沒有事件，只分到種類）。與前一版標題和內文都相同的版本不算一個時間點，併進前一個（備份帶進來的筆記，建立那次與最後一次帶來的存檔就是這樣）。
  **整篇被換掉也另起一列**（規則是 `bodyEvents.ts` 的 `replacesSql`，`storedVersions.ts` 用它）：一次存檔讓前一版的字剩不到一半（全選貼上、清空），就從這次存檔開始新的一列，被換掉的那一版是前一列的最後一版，清單上看得到、按得到還原。判法：取前一版最多約 32 段（每段 8 字，不足 16 字的更短）在新內文任何位置找，找得到的不到一半就算；所以搬動段落不算。前一版不到 8 個字不算（那是還在打的字）。分好幾次、每次只刪一點的改寫仍併成一列，分兩次各刪一半也是。
  只有可能成立的那幾對才讀內文：這次存檔在編輯紀錄（`note_body_edits`）裡刪掉的量達前一版大小的八分之一；沒有編輯紀錄的版本（紀錄開始前的舊歷史、備份搬來的歷史），前一版在 512 bytes 以內的直接比內文，更長的要大小少了八分之一以上才比，所以那些長內文換成差不多長或更長的別的字仍併成一列。系統筆記的清單讀事件紀錄，不套這條。
- **別台的版本**：`recorded_by` 不是這台時（「這台」＝現在的節點編號，加上還原換號之前用過的編號，`sync_origins` 的 `self-restore`），回應的列多一個 `on_another_device: true`（只有為真時才有），畫面在作者後面寫「・在另一台裝置上」（沒有裝置名稱，等裝置清單那一批）。今天沒有東西從別台來；測試用手放進去的版本驗證。
- **只有筆記真的有過的版本算狀態**（審查 #1948 A1）：`set_aside`（衝突時被放到一邊的字、舊衝突事件鑄的畫）是筆記從來沒有過的內容，**不參與**清單、「那時的字」、最新版本、前一版、近期變動、這天改過與備份；
  所有讀 `note_versions` 的地方（含用 key 取一版的 `resolveVersionKey`）都用 `spine/noteVersions.ts` 的 `STATE_VERSION_SQL`（`bodyEvents.ts` 轉出；`historyReadersSetAside.integration.test.ts` 把同一份放到一邊的字餵給每個讀者）（近期變動、這天改過、手寫的修改與當天變化再加 `EDIT_VERSION_SQL`：基準不是那天的修改）。基準版本只有在它是最早的一個狀態時，清單上才帶標記 `baseline`，畫面寫「最早留下的樣子」（migration 220 也會為「沒有任何版本指到的現況」鑄基準，那可能晚於舊版本：就是普通的一列）。備份的歷史檔在基準那行多 `baseline: true`（舊讀取者當作建立），匯入時存回基準。
  **一個例外：寫的人送出的原文**（`services/nodeUpdate.ts`）。合併存檔存下別的文字、歷史裡又沒有送來的那份時，原文以 `updated` 另存成一個狀態版本，即使筆記從沒顯示過它：
  業主要的保證是「存檔被接受後，送出的整篇內文在歷史裡查得到、可復原」，而 `set_aside` 讀不到也還原不了。它排在同一次寫入的存出版本之前，所以「最新版本」與「那時的字」仍是筆記實際的內容。
  其他讀者照一般狀態讀它：合併版本的「前一版」是送出的原文（倒回與它的復原存檔不另存原文，取到的前一版不受影響）；「近期變動」多列一筆存檔；「這天改過」同一篇同一時刻多一個版本；備份的版本歷史帶著它。
- **復原是自己的一列**：清單認一個版本是不是復原，看版本的種類、`restored_from`，以及**鑄下這個版本的存檔**是不是版本還原或事件復原（`tx_meta.restored_from`）——`restored_from` 只有在結果和某個更早的版本內容相同時才有，只看它會讓「結果不同的復原」併進前後的段落（審查 #1948 第 3 輪）。近期變動與日視角不列重複存檔、基準與內文已不在 `blobs` 的存檔（和清單同一條規則）。
- **統計**：migration 225 在升級時 `ANALYZE` 三張版本表；沒有 autovacuum 的節點（PGlite）由 `keepVersionStatisticsCurrent` 維持：讀取只**觸發**（十分鐘一次、請求不等、失敗只記一行，不進請求），分析用寄件統計的同一條規則 `spine/senderStatistics.ts`。進行中的那一次被記下：關閉資料庫（`onBeforePoolEnd("version-statistics")`）與測試離開或關掉一個節點（`awaitVersionStatistics`）會等它做完。
- **標籤說明與標籤頁白板也有版本**（歷史第 8 批，migration 231；業主 2026-11-22 的另外決定）：`note_version_in_scope` 多收標籤，`hasVersionList` 因此對標籤說也是「有」，清單、還原、近期變動、這天改過、備份的歷史、手寫歷史都走上面同一條路，沒有為標籤另寫的分支。標籤的版本是它的**說明**（`markdown`）與頁面白板（`board_ink`）的版本：**建立標籤與改名都不鑄版本**（名字另外寫成 `TAG_UPDATED`，標籤沒有帶內文的建立事件，舊清單也不把這兩件算存檔），一個請求同時改說明與名字時，版本記存檔事件記的那個名字。升級時舊歷史由 `tag_versions_backfill` 補成版本（只動標籤，已對到版本的事件略過，所以可以再跑）；升級前後的清單逐列相同，差別只有列的位址（版本的 key，不再是事件編號；舊的數字網址仍可還原）。**只有系統筆記**仍沒有版本、仍讀事件（`noteVersions.ts` 最後一段是原來的查詢）。
  系統筆記讀事件的那一份，從另一台收進來的修改（同步 4b 批，`spine/receivedEvents.ts`）排在**寫的時間**（`tx_meta.written_at`，`history/bodyEvents.ts` 的 `EVENT_WRITTEN_AT_SQL`），不是收到的時間。收包不鑄版本，所以收進來的修改不在有版本的清單裡（筆記、白板、標籤），由歷史提案第 4 批帶版本；收進來的事件不能單獨復原（`made_elsewhere`）。
- **仍讀事件的**（本機的帳，不是版本）：AI 的工作與審閱（`agentRuns`、`agentRunUndo`）、一天的修改次數與「誰改了」（`activity.ts`，要看 `ui_context` 的系統整理）、倒回的事件列（`rewindEvents`）、
  事件復原（`eventRestore`）、贏了內文衝突的標記（`BODY_CONFLICT`，只用來斷列）。
- **證明**：`historyReadersMatchEvents.integration.test.ts`——同一份資料庫（舊版拷貝 `makeOldCopy history`，加上遷移後的新存檔），舊的事件讀法（`helpers/legacyHistoryReaders.ts`，只在測試裡）與新讀法
  的清單逐列、最新版、每天與每個版本時間點的「當時的樣子」、每個版本的還原內容、手寫逐列相同；不同的只有測試裡 `INTENDED` 列出的幾種，PR 說明逐一列出。

## 怎麼分辨「一次執行」

`spine/mutate.ts` 發事件時，若操作者用的是 agent session 的 token（`tokenScope.sessionId`），
事件 payload 帶 `agent_run_id` = session id（由操作者推導，呼叫端不能傳）。執行 = 同一個 `agent_run_id`。

沒有這個欄位的舊事件（以及常駐 token 的寫入）：同一個 agent、只算改內文的事件
（`NODE_CREATED/UPDATED/RESTORED` 帶 `body_hash`），相鄰間隔不超過 10 分鐘為同一次，`run_id` =
`legacy:<actor_id>:<第一筆事件 id>`。同一份歷史算出的 id 固定；進行中的執行會隨新事件延伸，id 不變。
沒有 migration。

## 撤銷與取消撤銷

每篇筆記，`pre` = 執行第一次寫這篇之前的內文（該筆記更早的最後一個內文事件）、`end` = 執行最後一次寫之後的內文、
`now` = 現在：

- 撤銷：`base = end, ours = now, theirs = pre` 的逐段合併（`mergeSavedText` 的 `by: "run"`），之後人類自己改的段落保留。
  段落被搬動或字完全相同而分不出是哪一段、且沒有任何配對通過出口檢查（人寫的段落都在、沒有段落、詞或字多出一份、人刪掉的字沒有回來、三份都有的字沒有變少）時，筆記原樣保留，即上面的 `mixed`。
- 取消撤銷：`base = 撤回存下的內文, theirs = 撤回取代的內文, ours = now`，同一個逐段合併：只放回撤回真正拿掉的；人在撤回前後刪掉的段落不放回，筆記裡已經有的字不再放一份。撤回之後沒人改過時，剛好回到撤回之前。
  「撤回取代的內文」是那次撤回存檔自己的事實：用它存下的內文和它的 `inverse_patch` 還原（`rebuildPreEventBody`），不從事件順序再推。兩台各自改過時筆記顯示的是合起來的檢視，不是任何一次存檔的內文，讀撤回前最後一個事件只會拿到勝出那台的，另一台的字會被取回拿掉。還原不出來的筆記跳過（`skipped`）。
  已知例外：撤回之後，人自己把 AI 那段打在別的位置，取回會有兩份（字不同位置，認不出是同一段）。
- 同一段兩邊都改過：筆記保留 `now`，另一邊的文字進 `BODY_CONFLICT`（收件匣），不覆蓋任何人寫的字。
  做法是 `updateNode(..., { baseMarkdown, keepOnConflict: "current" })`，合併在事件鎖內、依目前寫入權限進行。
- 每篇一個一般的 `NODE_UPDATED`，操作者是按下的人，`tx_meta.undoes_agent_run = runId`、
  `agent_run_action = undo|redo`；`undone` 就是由這個標記推得。
- 只復原內文；agent 改的標題不動。

## 限制

- `GET /day` 的 `agent_runs` 會掃過本工作區所有 agent 的內文事件來分組（agent 事件遠少於人類事件；
  若成為瓶頸，再為 `(workspace_id, actor_type, event_type)` 加索引或快取 run 邊界）。
- 本次執行建立的筆記不能用這支 API 撤銷（要刪除請用筆記的刪除與救回）。

## 前端畫面

- 歷史頁只看整個工作區（標題「歷史」一行）。一篇筆記的歷史一律是時間滑桿（`NoteHistory`），
  從筆記標題下「N 天前修改」、筆記 ⋯ 選單、歷史頁的列進去；沒有「這篇筆記｜整個工作區」切換，也沒有每篇的事件清單。
  `?view=timeline` 開這一頁；舊的 `?lens=timeline` 開該筆記的編輯器。
- **「變更」一次只看一天**：月曆（`WorkspaceHistoryMonth`，畫的是 `ui/MonthGrid`，和日程頁同一個元件）是「選日子」，有筆記修改的日子有一個點；
  清單只顯示選中的那一天（標題、AI 執行卡、筆記列，那天的日記排第一，最後是「那天的樣子」）。預設是最新一個有修改的日子（最近 14 天都沒有就是今天）；
  點任一天（含沒有修改的日子；還沒到的日子不能點）換成那一天。月曆的 ‹ › 只翻月份，不換選中的日子，翻到本月為止。
  選中的日子在比較舊的頁，就用 `useHistoryFeed.loadThrough` 載到那天，載入中顯示「載入中…」；
  載完仍沒有資料顯示「這天沒有修改」。點的資料用 `/activity` 問畫出來的那幾天（35 或 42 天）。
- **兩欄**：歷史頁自己的寬度（`useElementWidth`，不是視窗寬，因為側欄可收合）≥ 1100px
  （`TWO_COLUMN_MIN_WIDTH`）時，左欄是分頁＋月曆＋清單，右欄是選中那一列的細節；兩欄各自捲動。
  更窄時維持單欄，點「變更」的列跳出時間滑桿視窗；「最近刪除」沒有細節視窗（列上本來就有「救回」）。
- 右欄由各分頁自己用 portal 放進頁面提供的 `DetailSlot`（`detailSlot.ts`），所以資料與選取狀態留在各分頁裡：
  - 「變更」：同一份 `NoteHistory` 以 `inline` 嵌入（沒有 Modal 與返回鍵，頂端多「打開筆記」），開在該列那天結束時的版本
    （`initialIndex(points, versionId, day)`）。預設選選中那天的第一列；換日子時改選新那天的第一列，方向鍵只在那天的列之間走；
    選取一旦決定就保留，重新載入清單時不會因為最上面多出新的一列而換掉右欄。
    在右欄回到某版、只拿回一段、另存新筆記後，左欄清單與月曆重新載入。
  - 「最近刪除」：用 `GET /deleted/:id` 讀內文，以唯讀 Markdown 預覽顯示並附「救回」；空白筆記那一行選中時顯示「N 篇空白筆記，沒有內容可看」。
  - 鍵盤：清單上下鍵換選（焦點跟著），Enter 在「變更」打開筆記。

- **空間篩選**：標題列（分頁右側）的「全部空間 ▾」選單，只在讀得到 ≥2 個空間時出現。選擇由 `historySpace.tsx` 的 context（`useHistorySpace()`）提供給月曆、
  清單、AI 卡片與最近刪除，記在 `PREFS.historySpace`（帳號範圍的 localStorage）；記住的空間已不存在或讀不到時退回全部。
  切換時 `useHistoryFeed` 以 space 為依賴重新載入，右欄已選的筆記清掉。「全部空間」且 ≥2 個空間時，每列筆記標題後面有淡色小字空間名稱；選了單一空間不顯示。

## 版本關係：`body_hash` 與 `base_hash`（遷移 162，2026-11-02 業主決定）

事件紀錄本身是一條直線（流水號＋反向補丁）。從 162 起，改動筆記內文的事件（`payload.body_hash` 存在者：
`NODE_CREATED`／`NODE_UPDATED`／`NODE_RESTORED`）在 `domain_events` 多記兩欄，讓版本關係之後可以還原成 DAG
（分散式同步、匯回更新、簽章會用到）。**現在只記錄，不改任何使用者看得到的行為**；事件重播、復原、同步、匯出不讀這兩欄。

- `body_hash`：這筆之後的內文。與 `payload.body_hash` 同值，另存一欄是為了能用索引（`domain_events_body_hash_idx`，部分索引）
  回答「哪筆事件的 body_hash = X」；放 `tx_meta` 做不到而且每筆事件都要付 jsonb 運算式索引的代價。
- `base_hash`：這筆寫入是從哪個內文做出來的。編輯器存檔送 `baseMarkdown`（合併基準）時是它的雜湊；其他寫入
  （補丁、AI／MCP、匯入、復原、重做、複製、自動化）是「該筆記上一筆帶 body_hash 的事件」的內文，也就是被取代的那版。
  筆記的第一版為 `NULL`。
- 雜湊規則：內文 UTF-8 位元組的 SHA-256 十六進位（`utils.ts` `sha256Hex`，與 `blobs.hash` 同一個），**不做任何正規化**——
  換行、前後空白、frontmatter 都算在內，因為存下來的就是這份文字。目前只有後端計算，所以沒有放進 `@onden/markdown`；
  前端若要算，與 `blobs` 對得上的唯一做法是對同一份字串做同樣的 SHA-256，不要先 trim 或換行轉換。
- 唯一填寫處：`db.ts` 的 `insertEvent`（所有事件都經過它，`mutate`／`event` 皆然）。呼叫者不算雜湊；只有編輯器存檔經
  `mutate({ event: { baseHash } })` 帶入合併基準（`services/nodeUpdate.ts`）。新的改內文寫入路徑只要把 `body_hash` 放進 payload 就自動被記。
- 舊事件不回填：欄位為 `NULL`，讀的人退回 `payload.body_hash`，且只有「上一版」一個父版本。
- 版本的父子關係：每版的父版本＝`base_hash` 與「當時的最新版（上一筆內文事件）」，兩者相同就只有一個；合併存檔有兩個。
  目前沒有程式把它還原成圖（原本只供測試用的 `versionParents` 已於 2026-11-14 刪除），要用時從這兩欄重建。
- 寫入成本：每筆帶內文的事件多一次以 `domain_events_target_idx` 往回找上一筆內文事件的查詢（通常第一列就命中），
  加一個部分索引的維護；沒有內文的事件不付任何成本。
- 守門：`test/eventBodyHash.integration.test.ts`——帶 `payload.body_hash` 的事件必須帶同值 `body_hash`，除第一版外必須有 `base_hash`。

## 筆跡歷史（手寫頁與白板筆層）

一則筆記有兩份筆跡，歷史各列各的：`GET /api/nodes/:id/ink-edits?kind=handwriting|board`（每次編輯畫了、擦掉幾筆，新到舊）、
`/ink-change?kind=&before=&after=`（兩張圖，打開那一列才讀）、`/ink-versions?kind=`，以及 `POST /api/nodes/:id/ink-versions/:eventId/restore?kind=`
（回到該次儲存後的樣子：只寫該 `kind` 自己的屬性，成為一筆新的儲存）。沒帶 `kind` ＝ `handwriting`，其他值 400。
哪個事件算哪一種、migration 172 搬過的白板舊事件怎麼接，見 [ink-attributes.md](ink-attributes.md) 的「歷史」。
`/day`、`/feed`、`/activity` 的「編輯」與「這天編輯過的筆記」把兩種筆跡的儲存都算進去（`editEventSql`）。
發布的網站用同一條規則回答「這一頁何時更新」：`lastContentEdits(workspaceId, nodeIds)`（`bodyEvents.ts`）取每則筆記最後一次 `editEventSql` 的時間，沒有就用建立時間；快照的 `updated_at` 是這個值（見 [網站的呈現模型](site-render-model.md)）。
