# 任務模組（tasks）

> 狀態：現行（最後確認 2026-11-18）
> 涵蓋：packages/backend/src/modules/tasks/**, packages/backend/src/spine/taskIdentity.ts

狀態：**已實作後端與資料層**（2026-10-24，T1）。日程頁的新介面、自然語言快速新增、日記頁、連結／嵌入、匯出由其他批次接手；它們都照本文的資料合約。
前置：[模組庫](module-library.md)（內建模組預設全開）、[段落節點 B4](block-nodes.md)（勾選行即任務）、[空間](spaces.md)。

## 一句話

「任務」是模組庫裡的內建模組（它的模組標籤節點 `#task`，`tag_schema.module = tasks`，之後移除；任務節點已不靠它）。任務還是節點：筆記裡的勾選行照舊與任務雙向同步（兩邊不一致時以任務為準：存檔只寫改到的那一行，讀出時框照任務顯示，見[段落節點 B4](block-nodes.md)「任務為準」）；新增**獨立任務**，沒有所屬筆記，在自己的空間，可以有內文，也能「放進筆記」變成一行，再「拿出來」。

> **2026-10-30 起**：新增的任務都寫成筆記裡的一行（快速新增寫進今天的日記），獨立任務只剩匯入、備份還原與舊離線佇列會產生，
> 既有的獨立任務已由 migration 147 搬進日記。任務多了開始／結束時間（`_task_time`、`_task_until`，寫在那一行的行首）、
> 完成時間（`_task_done_at`）與專注紀錄（`/api/tasks/focus`）。見[日子時間線](day-timeline.md)。

## 模組與標籤

- 模組 id `tasks`，後端在 `packages/backend/src/modules/tasks/`（路由、更新、列表、排程器、重複規則、放進／拿出筆記、勾選行同步）。
- `#task` 不再是保留標籤（`reserved_key = task` 移除，migration 135；page、workspace-config 不動）。任務節點原本是掛著模組標籤的隱藏節點；**2026-11-12（migration 191）起改記一筆功能引用，見下「任務節點記一筆引用」**。
- 標籤節點只在擁有者於設定打開模組時建立（2026-11-12 起，新增任務與寫 `{task}` 不再建立它）。名稱是 `task`；根層已有同名的一般標籤時，新標籤叫 `任務`。段落不繼承任何標籤（2026-11-09，`block-nodes.md` §5），所以任務段落底下的段落不是任務。
- 標籤仍受保護：不能刪除、不能合併進別的標籤或讓別的標籤併入（409 `reserved_tag`，`services/reservedTags.ts assertTagDefinitionChange`）。要看任務標籤用名稱找沒有用，用 `schema_module`。
- 核心留下的部分（模組關掉也要能運作）：任務節點的基礎（`services/tasksStore.ts`、`taskIdentity.ts`：讀取政策、空間範圍、同步、垃圾桶、備份都要認得任務節點）、日記頁的當天任務（`services/dayLens.ts`）、`services/taskLineHook.ts`。核心不 import 模組；核心要呼叫任務行為的三個地方（筆記存檔、備份還原、`POST /api/nodes/:id/tasks`）經 `services/taskSeam.ts` 或由模組自己掛載。

## 兩種任務

| | 勾選行任務 | 獨立任務（新） |
|---|---|---|
| 寫法 | `- [ ] 標題 {{task}}`（舊寫法 `{task}` 一樣算數） | `POST /api/tasks` |
| `parent_id` | 所屬筆記 | `null` |
| 空間 | 筆記的空間（資料庫保證子節點與父節點同空間） | 建立者的個人空間，或 `space_id` 指定（要有寫入權） |
| 出現在筆記樹 | 否（隱藏節點） | 否 |
| 內文 | 無（標題就是那一行） | 可以有；用一般節點路由讀寫（`GET/PATCH /api/nodes/:id`），`has_body` 表示有沒有 |
| 讀取權限 | 任務節點自己的空間規則，等同宿主的空間；宿主要存活 | 任務節點自己的空間規則；沒有宿主要等 |

讀取一律是「節點自己的空間」：`readableNodeIdSet`、`canReadNode`、`readableScopeSql`、同步、bootstrap、membership 核對都用同一條規則；差別只在 `taskHostLiveSql`：有宿主的任務，宿主在垃圾桶就一起隱藏；沒有宿主的不受影響。同步列的 `node_id` 可以是 `null`，過濾改用 `taskRowReadable`（任務自己的 id，以及有宿主時宿主的 id）。

## 資料合約

屬性（`node_attributes`，key 由 `taskIdentity.K` 定義）：

| key | 值 | 意義 |
|---|---|---|
| `_task_status` | `todo｜doing｜waiting｜done｜cancelled` | 永遠有。`later` 已不存在（見下） |
| `_task_when` | `YYYY-MM-DD` | 何時做（取代 `_task_due`） |
| `_task_evening` | `true`（關＝沒有這一列） | 當天晚上；有 `when` 才有意義 |
| `_task_someday` | `true`（關＝沒有這一列） | 隨時：不排日子，擱著 |
| `_task_deadline` | `YYYY-MM-DD` | 截止 |
| `_task_recur` | `<n><d｜w｜m>`，n ≥ 1 | 重複 |
| `_task_recur_mode` | `fixed｜after`（`fixed` 不存） | 重複方式 |
| `_task_remind_at` | ISO 時間（含時區），或 `YYYY-MM-DDTHH:MM[:SS]`（工作區時區） | 提醒時間 |
| `_task_times` | JSON 清單，見下「一個任務排好幾段時間」 | 排過第二段的任務才有 |

各欄位互相獨立，伺服器不強制互斥：`someday` 有值時任務屬於「隨時」，即使還留著 `when`（舊的 `later` 任務就是這樣轉過來的）。要不要同時清掉日期是介面的決定。

任務列（bootstrap `tasks`、sync `tasks.upsert`、`GET /api/tasks/agenda`、各寫入回應）：既有欄位 `id, workspace_id, node_id, title, status, due_date, recur, created_at, updated_at` 不變，其中 `node_id` 可為 `null`；新增 `when_date, evening, someday, deadline, recur_mode, remind_at, space_id, has_body`。`due_date` 永遠等於 `when_date`（舊客戶端與離線佇列的名稱）。agenda 的列另有 `node_title`（獨立任務為 `""`）與 `bucket`；buckets 名稱不變：`overdue today upcoming waiting later unscheduled scheduled`，`someday` 的任務在 `later`。

### 寫入

| 請求 | 說明 |
|---|---|
| `POST /api/tasks` | body `{ id?, title, when_date?, evening?, someday?, deadline?, recur?, recur_mode?, remind_at?, space_id? }` → 201 任務列。`id` 是客戶端產生的 uuid，重送同一個 id 回同一個任務；id 已是別的東西 409 `id_conflict`。沒有寫入權的空間 403 |
| `PATCH /api/tasks/:id` | `title status when_date evening someday deadline recur recur_mode remind_at`，`null` 清除（旗標清除＝關）。空 body 400；`when_date` 與 `due_date` 同時給而不同天 400。`line_box: true` 表示勾的是筆記那一行畫出來的框（編輯器、預覽、白板卡片）：日記裡日子未到的重複任務回 409 `task_not_due_yet` |
| `POST /api/nodes/:id/tasks` | 在筆記底下新增（路徑與先前相同），收同樣的欄位 |
| `POST /api/tasks/:id/place` | body `{ note_id, after_block_ref? }` → 任務列＋`block_ref`。404 找不到任務／筆記／區塊，409 `already_placed`、`not_a_note`，403 沒寫入權 |
| `POST /api/tasks/:id/unplace` | → 任務列。409 `not_placed` |

全部走 spine `mutate()`：每個欄位的變更是自己的 `ATTRIBUTE_SET／ATTRIBUTE_DELETED` 事件，標題是 `NODE_UPDATED`，建立是 `NODE_CREATED`，同一個交易、可復原。權限在事件鎖內以當前 actor 重判。

### 舊客戶端相容

- `due_date`（建立與 PATCH 都收）：日期部分是 `when_date`；帶時間的 `YYYY-MM-DDTHH:MM` 其時間成為 `remind_at`（沒另外給 `remind_at` 時）。回應仍帶 `due_date`（＝`when_date`，不帶時間）。
- `status: "later"`（舊的「擱著」）：寫入視為 `status: todo` ＋ `someday: true`。伺服器不再回傳 `later` 這個狀態。已知限制：舊客戶端用 `status: todo` 把擱著的任務拉回來，不會清掉 `someday`。
- 前端 `NodeTask.status` 型別仍留 `"later"`，只為了讀得懂舊資料；本機鏡像在遷移時把 `later` 列轉成 todo＋someday。

## 一個任務排好幾段時間（`_task_times`）

規則的主人是 `packages/markdown/src/taskSpans.ts`（解析、下一段、過了沒、提醒基準）與 `taskSpanEdit.ts`（寫入：合併、三個欄位怎麼寫）。

- 只排過一次的任務沒有清單，存法和行為與以前一樣。排第二段時才存 `_task_times`（`[{id, date?, start?, end?}]`，有日期的最多 50 段；原本那一段的 id 固定是 `first`），之後清單是依據，刪到剩一段也留著；有日期的段一段都不剩（清掉日期、而且沒有過去的段）就不再有清單，回到排一次的任務，時間留在任務上。
- `_task_when`／`_task_time`／`_task_until` 由清單寫出（下一段，沒有就最後一段），讓舊版看得懂。欄位只在寫入時更新，不跟著時間走；新版一律從清單讀。
- 寫入只走 `PATCH /api/tasks/:id`：`times: { from, to }`（寫入者原本看到的清單與改完的清單），依 id 併進現存清單。兩邊各加一段都留下；一邊改一邊刪，改的留下；同一段兩邊都改，後存的勝。
- 有日期的段超過 50 的寫入（併進清單或舊版的「排到某天」）整個拒絕（409 `task_times_full`），什麼都不存，也不刪掉已經過的段來騰位置；上限只在 `taskSpanEdit.ts` 的 `editTaskSpans` 管。
- 清單裡最多一段沒有日期（id 固定 `undated`），它放「下一次」：沒有還沒到的段時要記的時間在這裡，清掉日期時即使沒有時間也留著。它不畫在行事曆上、不提醒；沒有還沒到的段時，任務顯示它的時間、沒有日期。還沒有清單的任務若只有時間、沒有日期，那個時間就是這一段，加段時一起留下。
- 舊版只送日期／時間（行首打的時間也走這裡）：只送時間，改下一個有日期的段，沒有就放進沒有日期的那段（沒有就新增；它不算在 50 段內，所以行首打字不會讓筆記存不進去）。給日期或「排到今天」，那天已有的段就用它；否則先填沒有日期的那段（時間帶著走），沒有才搬唯一還沒到的段，沒有或兩段以上就加一段。`when_date: null` 把還沒到的段收成沒有日期的那段，留下任務原本顯示的時間。**已經過去的段，這三種都不改**，只剩一段過去的也一樣。只剩過去的段時 `when_date: null` 補一段沒有日期、沒有時間的段，任務顯示沒有日期、不算逾期。
- 排過兩段的任務，行首沒有時間：原本寫在行首的時間在排第二段那次存檔拿掉；之後使用者在行首打時間，照上一條收進清單，同一次存檔從行上拿掉；同一次存檔又打勾，時間算在剛打勾的那一次，下一次不受影響。放回來的行當成新的：行上有時間就以行上為準（拿掉期間改過也一樣）。只有這次存檔真的改了行首的時間才改任務的時間。把整份筆記換回排第二段之前的舊內文（行首有時間）算這次打的，寫進當下的下一段。重複任務做完或漏做後，下一次的行首沒有時間；改字、把那行或 `{task}` 拿掉再放回，任務的時間都照舊。行首沒有時間只有兩種情形會清任務的時間（提醒跟著清掉的時間走），而且都只限沒有多段清單的任務：這次存檔把行首的時間刪掉；或那一行（或 `{task}`）拿掉之後放回來、行首沒有時間，而這個任務不重複。所以「沒有清單、也不重複的任務，時間就寫在行首」要一直成立：清單收回成一個時間時（清掉所有日期）、取消重複時，那個時間寫回行首。
- 各段都過了的任務沒有日期（在待辦裡，不算逾期）。打勾後，打勾當下還沒開始的段不畫。
- 重複任務的下一次只帶 `first` 那一段（原本只有時間、沒有日期的，帶那個時間）；各段都過了排程器才算漏做。
- 提醒若是「開始前多久」，每一段都提醒；指定時刻只提醒一次。
- 限制：兩台自己的裝置直接互相同步（沒有伺服器）時，`_task_times` 整列以後寫者為準，和固定時段 `_schedule` 一樣。
- 畫面：任務單（`modules/tasks/TaskSheet.tsx`）一段一列，「安排時間」（`modules/daily/day/ArrangeTime.tsx`，經 `modules/dayParts.ts`）把各段放在一天的時間格上改。改清單要寫成什麼只由 `lib/tasks/spanChanges.ts` 決定：只排過一次的照舊寫日子與時間，第二段起送 `times`。有一段還沒有日期時，給的日子就填進那段、時間帶著走，不另外加一段（和伺服器給日子的規則一樣）；點日子給的，再點另一天就改成那天，其他的段點日子只是看那一天。時間格上能動的只有這個任務的段（呼叫者用 `TimeGrid` 的 `canMove` 說）。「先擱著」會清掉還沒到的段，和刪一段一樣可以「復原」；擱著的任務只有多出還沒到的段才取消擱著。

## 重複

- **fixed（照時間表）**：完成時，下一次是排程上 `max(when, 今天)` 之後的第一個日子（既有 break-or-make「make」）；提早或晚完成都不改變時間表。排程器的「過期就往後推」（「break」）只作用在這種：日子（有期限的，連期限）過了還沒處理的 `fixed` 重複任務被標成取消（`TASK_OCCURRENCE_MISSED`，歷史裡留一筆「錯過重複任務」），並產生下一次，落在排程上**今天或之後**的第一個日子。沒有 `when` 的 `fixed` 任務沒有時間表可跟，完成時不產生下一次。
- **after（完成後起算）**：完成時，下一次是**完成當天**加一個間隔，沒有 `when` 也可以。排程器完全不碰。
- **筆記裡的重複任務行指到哪一次**只由 `modules/tasks/currentLine.ts` 決定，畫面、API、排程器、AI、歷史的復原都經過它：行永遠指著這串裡最早一次還開著的，全部結束時指著最新一次（垃圾桶裡的不算，永久刪除的那一次讓串到此為止）。某一次完成、取消或錯過，行往後走；重開較早的某一次，行不論走了幾步都回到它。日記（`dayNoteDate`）裡的框不能完成日子還沒到的重複任務（`modules/tasks/lineBox.ts`；存內文時勾的與畫面上直接寫任務的框問同一條規則）：勾完一次後行指到下一次（日子一定在今天之後），同一個框再勾不會把它也完成；要提早做，在任務頁或日程勾。行停在已結束的那次（舊資料，或兩台的改動合併後），在那則筆記下次存檔或排程器下次執行時移過去，只改指向、不改內文，並在兩個任務上各記一筆 `TASK_UPDATED`，讓畫面重讀。
- 下一次沿用 `evening`、`recur`、`recur_mode`；`deadline` 與 `remind_at` 保持與日子的相對距離；不沿用 `someday`（有了日子就不是「隨時」）。
- `someday` 的任務、模組關掉的工作區：排程器不滾動。純函式在 `modules/tasks/recurrence.ts`（`nextOccurrence`），scheduler 與完成共用。
- 排程器每一輪經 `onlyOnDuty`（`services/dutyNode.ts`）：自己節點傳輸開著且有多台節點時，只有值班那台滾動下一次；只有一台或開關關著時照舊每輪都跑。

## 放進筆記／拿出來

一個事件交易內完成，任務的搬移、筆記的修改與連結一起提交或一起退回：

1. **放進**：任務若在別的空間，先用 `moveToSpace` 搬到筆記的空間（搬動規則照原有：來源是自己的個人空間才行）；再把任務掛到筆記底下（`updateNode` 改 `parent_id`）；最後在筆記裡寫一行 `- [ ] 標題 {{task}}`（已完成的任務寫成 `[x]`）。`after_block_ref` 給的區塊：有標籤的區塊（區塊節點）或任何以 `^ref` 結尾的一行；清單項目接在它與它的子項目之後，其他區塊接在下一個空行之前。沒給就放在筆記最後。筆記的存檔會替那一行建立區塊節點，這時模組把**這個任務**接到它（`adoptTaskForLine`），而不是從那一行再造一個。
2. **拿出來**：先解除區塊與任務的連結（否則刪掉那行會把任務丟進垃圾桶），從筆記刪掉任務自己的那一行（底下的子項目留在筆記），任務的 `parent_id` 清掉。任務留在目前的空間（不搬回個人空間）。從沒有行的位置（用 `POST /api/nodes/:id/tasks` 建在筆記底下的）拿出來，只是不再掛在筆記底下。

## 刪除任務（2026-11-18）

只有一個刪除入口：`DELETE /api/nodes/:id`（前端：日程頁／任務單的「刪除任務」→ `nodeMutations.deleteNode` → `taskWriter.remove`；任務節點不在筆記清單裡，所以不能走 `noteWriter.remove`）。

- **寫在筆記裡的任務**（有可見的區塊連結、筆記還在）：一個事件交易內，任務進垃圾桶（`trashNode`，事件的 `ui_context` 是 `task.delete`，`tx_meta` 記下那一行在哪、跟在哪個區塊後面）、區塊與任務的連結解除、筆記存檔時少了那一行（與「拿出來」同一個 `withoutLine`；底下的子項目留在筆記）。實作在 `modules/tasks/deletion.ts`，由 `services/taskSeam.ts` 的 `deleteTaskLine` 接到路由。之前只刪任務節點，那一行還在，筆記下次存檔時 `syncBlockTasks` 會把「行還在、任務已刪」的任務還原。
- **刪日記前先問**（`lib/data/nodeActions`，規則在 `lib/journalTasksAhead`）：要刪的筆記或它底下有日記頁，裡面的任務行還有沒做完、日子或期限在今天以後（含今天）、或會重複的，以及未來日期那天日記裡沒設日期的，先列出名稱讓人決定；取消就什麼都不動。只是介面上的詢問，API 與 AI 的刪除照舊（刪除仍可復原）。不問的情形：離線剛打、還沒送到伺服器的任務行（本機還沒有任務列）；從歷史紀錄復原（收回一則日記的建立）。
- **復原**（`POST /api/nodes/:id/undelete`，刪除後的「復原」）：`undeleteTaskLine` 把任務放回來，並在原位寫回那一行（刪除時記下那一行自己的縮排，以及同一層的上一項；沒有同一層的上一項就記它排在哪個父項目或標題底下的第一個位置，都沒有就是筆記最前面；寫回時對應地放在同一層上一項（含它的子項目）之後、父項目或標題底下第一個、或最前面，上一項／父項沒了就寫到筆記最後；沿用原本的錨點 id，連到那一行的連結仍有效；行尾的記號照刪除前的寫法寫回（刪除事件的 `line_marks`；那樣寫已不算任務、或舊事件沒記時寫 `{{task}}`）；任務是同一個節點，欄位完整）。子任務復原後仍是子任務；上一項有子項目時不會被縮進去；標題底下第一項回到標題正下方；父項目有續行文字時，第一個子項目回到續行之後；只有清單項目或標題算「父」，段落或程式碼區塊後面（縮排 1–3 格的任務也一樣）一律是「跟在那一塊後面」，不會寫進段落或圍欄裡面；程式碼區塊不是寫回可以「跟在後面」的區塊，它後面的任務若後面還有項目，復原會寫到筆記最後（都有測試）。刪除時也記下那一行上下各有幾個空行，以及原本巢在它底下、刪除後留在筆記裡的第一個子項目（寫回時放在那個子項目之前，子項目回到它底下），所以筆記文字逐位元組回到原樣（`taskLineDeleteUndo.property.integration.test.ts`：每次換新種子，隨機產生標題／段落／最多三層清單，逐一刪除再復原）。已知限制：留下的子項目縮排 4 個空格或一個 tab 時，刪除後它們排在筆記最前面或空行之後，可能被讀成程式碼區塊；文字照使用者寫的保留（不改縮排），復原後回到原樣。刪除、「拿出來」與搬到別的空間，都在拿掉那一行的那次存檔裡、移動錨點之前先讓那一行的錨點失效（`updateNode` 的 `retireAnchors`，用那次存檔的戳記；不是存檔前另外一筆寫入，否則筆記在兩台各改過、錨點有兩個頭時那筆寫入會被擋下）：否則它會落在原位，把下一個縮排的子項目當成自己的區塊（子項目就丟了自己的錨點與任務連結）。已知限制（不是這次的改動，一般存檔也一樣）：任務行底下巢著另一個任務行時，把底下那一行拿掉（在編輯器手動刪、刪除任務、「拿出來」都一樣），上層那一行的錨點因為引文少了子項目而變成 `maybe`，筆記存檔就把上層的任務丟進垃圾桶、再從那一行生出新任務；原因在錨點對應（`services/blockAnchors/mapping.ts`），尚未修。復原時操作者還看得到筆記、但已不能寫：整個復原被拒（403），任務維持已刪除；筆記已不存在或看不到：任務單獨回來。History 的「用事件復原」只把任務節點放回來，不寫回那一行（任務變成筆記底下沒有行的任務，之後筆記存檔不會再把它丟掉）。
- **重複任務**：行代表目前這一次；刪掉它，這一次的任務與那一行都沒了，不會補產生下一次（只有完成才產生），先前完成的那幾次不動。
- **離線**：刪除照舊排進佇列（`DELETE /api/nodes/:id`）；送出時由伺服器拿掉那一行。本機的筆記內文到線上同步後才少那一行；其間在本機改這則筆記，存檔時帶著舊的 `base_markdown`，伺服器三方合併，不會把那一行寫回來。
- **擋下的情形**：找不到那一行的區塊（例如超過解析上限的長筆記），或操作者不能寫那則筆記——整個刪除被拒（409 `task_line_not_found`／404），什麼都不改。只刪任務節點會留下那一行讓下次存檔把任務帶回來，只切連結則會讓下次存檔從那一行生出新任務。
- 不是行的任務（獨立任務、建在筆記底下沒有行的任務、行上的 `{task}` 已被手動拿掉）：照舊只刪任務節點。

## 模組關掉

- 任務資料與 `#task` 標籤保留，不刪不改。
- 排程器跳過這個工作區（SQL 依 `workspaces.modules_off`）。
- `/api/tasks` 底下的寫入與 `POST /api/nodes/:id/tasks` 回 409 `module_not_imported`；讀取（agenda）照常回應，因為移除模組保留資料。
- 筆記存檔：`{task}` 不再建任務、既有的行任務不被同步或丟進垃圾桶、標籤不會被新建；一般勾選框 `- [ ]` 是核心，照常能勾。重新打開之後，下一次存那篇筆記會替新寫的 `{task}` 行建任務；關掉期間勾或改過的既有任務行，任務以任務為準、不跟著那次存檔改（同步第 4c 批：存檔只寫改到的那一行），要再改那一行才會寫進任務，畫面上的框照任務顯示。
- 介面收起日程頁與提醒是前端的事（`modules` 清單不含 `tasks`）。

## Migration 135

見 `db/migrations/135_tasks_module.sql`；不刪任何資料。

1. `reserved_key = 'task'` 的標籤改成模組標籤（保留 id、名稱、顏色與成員），`tag_is_inheritable` 預設關；放在它底下的標籤、或它自己有父標籤，照 migration 129 的規則搬到根層並讓子標籤「延伸」它，工作區的 `membership_epoch` 加一。
2. `_task_due` 改名 `_task_when`（值截成日期）；帶時間的值，時間放進 `_task_remind_at`。
3. `later` → `todo` ＋ `_task_someday = true`。
4. 每天掃描的部分索引 `node_attr_task_due` 換成 `node_attr_task_when`。

重跑沒有影響。還原演練：屬性數量會增加（新增提醒與 someday 兩種列），已用 `-- drill: allows attributes` 聲明；任務數量以「保留 key 或模組標記」計（`packages/backend/scripts/drillInvariants.ts`）。

## 任務節點記一筆引用；標籤不再讓筆記成為任務（2026-11-12，migration 191）

提案：[功能引用第三批](proposals/function-refs-b3-2026-11-12.md)第 2、7 節。

- **身分**：任務節點是**有一筆 `function_refs`（`function_id = 'tasks'`，引用者＝該節點）、並有 `_task_status` 的隱藏節點**；不再掛任務模組標籤。判斷只在 `spine/taskIdentity.ts` 的 `hasTaskRefSql`／`isTaskSql`（用 `function_refs_holder_node_idx`）；建立在 `tasksStore.createTaskNode`／`insertTaskNodeTx`／`addTaskRefTx`（引用由建立節點的事件記下，不另記事件）。同步給客戶端的 `tasks` 列、備份匯出的任務表示法不變。
- **`{{task}}` 與 `{task}`**：`{{task}}`（`{{任務}}`）是功能寫法，永遠算任務行，程式寫新行一律用它（見 [block-nodes.md](block-nodes.md)）。`{task}` 是舊寫法，任務模組自己的保留字（`taskIdentity.TASK_TAG_NAME`；編輯器用的字由伺服器決定，經 `workspace.line_words.tasks` 送到前端：`services/lineWords.ts`、`lineWordRules.ts`、前端 `lib/lineWords.ts`；前端不再自己推），`blockNodes` 存檔時不把它交給 `resolveTagNames`，所以不會在任何情況下新建 `task` 標籤。保留字是**任務模組標籤目前的名稱**（沒有那個標籤節點時是 `task`）。存檔認的字是「標籤現名 ∪ 保留字 `task`」（工作區另有普通的 `task` 標籤時不含 `task`），編輯器認同一組（寫新行用 `{{task}}`）；模組關掉時 `on` 為假，兩邊都不當任務：標籤被改名、或因已有普通的 `task` 根標籤而叫 `任務` 的工作區，舊行的 `{任務}` 照認，與 main 上「靠標籤認」的行為一致，普通的 `{task}` 標籤也不會被拿掉；標籤節點移除時再決定改名的工作區怎麼轉；行內任務的 `block_node_tags` 列移除，`block_nodes.task_id` 不動。
- **移除第三種任務**：標籤的 `tasks_checkable`／`tasks_dates` 功能、`services/noteTasks.ts`、`PATCH /api/nodes/:id/task`、agenda 與日記對它的支援、前端 `lib/tasks/noteTasks.ts` 全部拿掉。migration 把仍持有這兩個功能的引用列刪掉（NOTICE 印出標籤 id）；筆記與它們的 `_task_*` 屬性值不動，只是不再被當成任務。
- **備份**：還原舊備份時，備份裡的任務標籤不當標籤還原（`TagAction` 的 `tasks_tag`），任務由 `createTaskNode`／`createStandaloneTask` 重建並得到引用。
- **模組標籤節點**這一批仍在（之後的 PR 移除）；沒有程式再依賴它存在。

## 驗證

- 後端：`tasksModule.integration.test.ts`（獨立任務、讀取範圍、欄位、重複、放進／拿出、模組關掉）、`tasksModuleMigration.integration.test.ts`、既有的 `tasksAsNodes`、`taskPhase3`、`blockTasks`、`taskScopeContract`、`dayLens`、`writePermissionMatrix`、`apiContract`、`taskBucketRule`。
- migration 191：後端 `tasksIntoFunctionRefsMigration.integration.test.ts`（搬遷前後任務列、agenda、同步列相同）；`functionRefs.integration.test.ts`（筆記當引用者）；`blockTasks.integration.test.ts`（`{task}` 不建標籤）。
- 前端：`taskWriterStandalone.test.ts`、`taskMirror.test.ts`、`taskBucketRule.test.ts`、`workerImports.test.ts`（本機資料庫 worker 的大小與 import 守門）。
