# 邊界決定：本機備份與匯入（第 6–9 批，2026-09-12）

> 狀態：現行（最後確認 2026-12-11）
> 涵蓋：packages/backend/src/modules/importers/**/*.ts, packages/backend/src/services/backupRestore.ts, packages/backend/src/services/backupExtras.ts, packages/backend/src/services/exportZip.ts, packages/backend/src/services/vaultPath.ts, packages/backend/src/services/taskListFile.ts, packages/backend/src/services/standaloneTasks.ts, packages/frontend/src/lib/localBackup.ts

何時讀：改本機備份、資料夾副本，或 Markdown／Obsidian／圖片匯入之前。
原文自 2026-10-22 之前的 AGENTS.md 逐字搬入，只調整相對連結與標題層級。

## 第六批：本機備份與資料夾副本（2026-09-12）

- **替換操作自身確認落盤。** 比較 UI 額外 flush 與 worker 提供完整契約後，選擇後者。
  `importDatabase` 先驗證候選及工作區、等待 IndexedDB 交易提交，再替換作用中的資料庫。
  失敗保留原資料；RPC 與背景快照在同一 worker 內依序執行，不表示已解決跨分頁競態。
- **先複製再啟用目錄。** `localBackup.ts` 的 `chooseLocalBackupFolder` 封裝選取、複製與設定提交；
  已有 Onden 資料庫的目錄拒絕覆蓋，取消為正常結果，其他失敗回報且不重新載入。
  `switchToBrowserStorage` 先確認本機保存，保留原目錄檔案；設定頁不再各自排列儲存步驟。
- **已確認的本機快照優先。** 資料夾副本可能延遲或寫入失敗；啟動時不能用它覆蓋已有的本機工作區。
  只有沒有本機工作區時才從資料夾初始化，其餘替換走明確的匯入操作。
  這不是雙向檔案同步，也不宣稱資料夾副本永遠最新。
- **備份範圍必須說清楚。** 目前 SQLite 檔是本機快取與佇列，不包含媒體檔、完整伺服器歷史、
  瀏覽器偏好或尚未保存的編輯；還原不倒回伺服器。工作區 ID 比對是防誤用，不能代替後端授權。
  舊 `opfs` 偏好值保留相容性，UI 不再以它宣稱實際使用 OPFS。

實測與剩餘邊界見 [本機備份盤點](../archive/storage-audit-2026-09-12.md)。

## 第七批：匯入資料夾與結果回饋（2026-09-12）

- **重複匯入按來源路徑辨識資料夾。** 比較「同名同父層即重用」與「來源身分加建立紀錄」後，
  選擇 `modules/importers/obsidian/folders.ts` 擁有 `_import_folder_path` 衍生索引與匯入建立紀錄的核對。
  路由只給相對路徑及是否沿用，取得可用父層與新建／沿用／略過數量；不操作資料夾索引。
  已有資料夾的改名、正文和父層不被覆寫；唯一且有匯入建立紀錄的舊資料夾可補上內部索引。
  補索引不算內容修改；不藉前台提供的屬性把普通同名筆記認成資料夾。
- **無法安全解析父層就略過子樹。** 相同來源有多個候選、既有資料夾已移動、缺少讀取或寫入能力，
  都不得改放根目錄或默默另建同名樹。現存重複資料夾不自動刪除、合併；copy 模式仍明確建立另一份。
  這收緊了匯入父層的操作限制：editor 仍可用開放父層，受 read／write_node 或 token／human scope
  限制的父層不再被匯入繞過。資料夾解析與筆記寫入時都在事件鎖內檢查目前父層能力。
- **身分查找和寫入共用事件交易。** 資料夾與單筆 Markdown 各用 `withEventTransaction`，在事件鎖內
  查找、授權、取舊值、寫入並記錄；筆記查找改用交易內的 `q`，並在提交後才計入結果。
  不把匯入資料夾當成筆記的舊標題比對候選。資料夾未知儲存錯誤往共用 HTTP 邊界傳，
  只有已知權限／父層衝突可略過。一次請求的筆記是一個交易、鍵跟著它用掉（`spine/idempotency.ts`「一把鍵代表整個
  操作」），每個檔是裡面的一個 savepoint：未知錯誤整次回滾，同一把鍵重送會全部做完。圖片在交易前存（檢查慢，交易期間
  整個工作區的寫入都在等），重送時依內容找回。分成多個請求的資料夾，只有出錯的那一批回滾。
- **UI 區分讀檔、提交與清單刷新。** 讀檔失敗沒有發出請求；送出後失敗可能已有部分提交。
  使用 `writeFailureMessage`，保留結果並提供重新選擇；已提交後刷新失敗不改判匯入失敗。
  此入口沒有跨請求的冪等鍵、離線佇列或 CSV 去重；媒體去重由下一批補上。
  不自動重送，也不能宣稱重匯絕對安全。
  本批當時仍缺 vault 命名空間與後續編輯保護；第九批已收緊這兩項契約，後續修改依第九批。

本批實測與剩餘限制見 [匯入盤點](../archive/import-audit-2026-09-12.md)。

## 第八批：匯入媒體與讀取授權（2026-09-12）

- **私有內容索引保留不透明 URL。** 比較雜湊直接當 URL 與私有雜湊對照後，選擇後者。
  migration 082 的 `imported_media` 按工作區、操作者、消毒後位元組與格式記錄隨機檔名；
  它是不可變檔案的內部索引，不是節點、權限、來源 vault 或事件。重用仍須 `canReadMedia` 允許，
  不能把知道內容或索引存在當成可讀證明。既有未索引媒體不猜測回填。
- **媒體準備隱藏儲存知識，正文重寫保有來源。** `prepareImportedImages` 統一驗證、SVG 消毒、
  內容比對、授權與落盤；路由只使用 `media.rewrite(body, sourcePath)`，Notion 正文也給原始頁面路徑。
  `importedImageLinks` 只處理來源路徑與語法：明確相對路徑不退回根目錄，短檔名須唯一，
  歧義或失敗路徑保留原引用並計數。程式碼、frontmatter 與普通連結不被圖片替換影響。
- **只重用相同內容，不覆寫舊圖。** 每檔在既有工作區事件交易鎖內查找及更新索引；磁碟暫存檔
  完整寫入並 rename 後再提交。變更內容建立新 URL；已索引檔案缺失／損壞時只用相同位元組修復。
  不合法圖片可略過，未知磁碟／DB 錯誤向共用錯誤邊界傳遞。DB 失敗可能留下孤立檔案，
  不確定 COMMIT 後不貿然刪檔；這不是整批原子性、持久化冪等或孤立檔案清理方案。
- **授權引用查找使用字面包含語意。** 實際 PostgreSQL 證明 PGroonga ILIKE 索引掃描會漏掉圖片 URL，
  不能再把空引用結果與三個跳過的媒體測試歸因於測試框架。`canReadMedia` 的正文及屬性查找
  改用 `strpos(lower(...))`，再沿用既有節點／公開集合政策；無引用圖仍要求已登入。
  三個案例已重新啟用，完整回歸沒有跳過；不宣稱已驗證發布快取或所有撤權入口。

實測、migration 與剩餘邊界見 [匯入圖片與媒體讀取盤點](../archive/import-media-audit-2026-09-12.md)。

## 第九批：匯入來源與覆蓋保護（2026-09-12）

- **來源身分必須明確。** 比較根資料夾名稱作 key 與使用者選擇持久 ID 後，選擇 UUID 來源；
  同名來源仍獨立，名稱只供顯示。`legacy` 明確沿用無來源 ID 的舊匯入，不自動認領到新來源。
  `modules/importers/shared/identity.ts` 集中路徑索引、建立事件歸屬與狀態基準；複製屬性不能偽造匯入來源。
  來源清單由可讀 live 節點的建立紀錄取得，使用 `readableScopeSql`；知道 ID 不能代替逐筆授權。
  不新增來源資料表或政策系統；來源全部不可讀／已刪除時不在清單出現。
  自己的裝置之間交換 4b 收尾（migration 251）起：身分只看匯入寫的 `_import_*` 值（來源 `import`，只有匯入會寫，帶標記、跟著筆記到別台），
  不再讀本機的建立事件；來源 id 與名稱也是這種值（`_import_source_id`、`_import_source_name`），清單由它們取得。在別台重新匯入同一個資料夾因此不會重複。
  既有的值只有建立事件是匯入的才轉成 `import`；其他來源寫的 `_import_*`（例如前言、還原的副本）仍不是身分。
- **單筆匯入由領域擁有。** 比較路由組裝查找與 helper 判斷，及完整領域操作後，選擇
  `importMarkdownNote({ actor, workspaceId, source, file, parentId, reuse })`。
  它封裝目標、權限、基準、逆向 patch、標籤、事件與 backup／embed；路由編排檔案及計數。
  imported／updated／unchanged／refused 明確區分；拒絕只回輸入路徑與原因，不洩漏目標內容。
- **覆蓋以前次成功匯入狀態為準。** 基準涵蓋標題、正文、父層、節點型別、標籤及非匯入索引屬性，
  排除 row ID／時間戳；在同一事件交易內比對及保存。內容相同的重匯不推進基準，
  不能藉 unchanged 批准未來覆蓋本機修改。需要更新而缺基準、有後續修改、已刪除或多個候選時拒絕。
  不再用標題／slug 認領手動筆記，也沒有 force、三方合併或改名追蹤。
- **內部索引與失敗歸屬一致。** frontmatter 同步不寫入 `_` 開頭的保留屬性，原 Markdown 保留。
  標籤解析在覆蓋核對之後，`tagHierarchy` 的 segment lookup 用 `q` 看見同交易的共同祖先。
  單筆未知儲存失敗向共用 HTTP 邊界傳遞，筆記、標籤、基準與事件一起回滾；
  同一請求的其他筆記一起回滾，預先準備的圖片與更早請求的筆記不回滾；CSV／Notion 尚未遷移這份更新契約。
- **提交前選來源，失敗後保留選擇。** API 的 `upsert:true` 必須附 source，缺少時在寫入前回 400。
  UI 先讀檔，再顯示來源／檔案數與開始按鈕；不明回應後同表單沿用來源 ID。
  ID 不是請求冪等鍵，不能宣稱整批原子性或跨重載重試已解決。衝突保留內容並列出原因。
  手機設定導覽的選擇器須能抵抗共用桌面 CSS 的載入順序，避免直排側欄造成大片空白。

實際驗證、相容性與剩餘邊界見 [匯入來源與覆蓋保護盤點](../archive/import-source-audit-2026-09-12.md)。

## 獨立任務的匯出與匯入（T7，2026-10-24）

- **範圍。** 獨立任務＝沒有 `parent_id` 的 hidden 且掛 `#task` 的節點（`standaloneTasks.ts`）。
  筆記裡的 `- [ ]` 行本來就在 Markdown 裡，不動（匯出時框照連著的任務的狀態，見[段落節點 B4](../architecture/block-nodes.md)「任務為準」）；本批只處理沒有宿主筆記的任務，
  因為它們的欄位（`_task_*`）不在任何筆記文字中，匯出會漏。
- **一個檔案、一份文法。** Markdown 匯出把它們寫成 `任務/任務.md`（`?lang=en` 為 `Tasks/Tasks.md`），
  文法只在 `taskListFile.ts`：`renderTaskList` 寫、`parseTaskList` 讀。符號對應 Obsidian Tasks：
  ⏳ scheduled＝何時做（`_task_when`，讀時也認舊的 `_task_due`）、📅 due＝截止（`_task_deadline`）、
  🔁＝`_task_recur`（`2w`⇄`every 2 weeks`）、✅＝完成日、`[ ] [x] [-] [/]`＝todo/done/cancelled/doing。
  Obsidian Tasks 沒有符號的欄位（`_task_evening`、`_task_someday`、`_task_remind_at`、`_task_recur_mode`、
  其他 `_task_*`、非標準狀態）用 Dataview 行內欄位 `[evening:: true]`，所以任何欄位都不會被漏掉。
  行尾 `^t-<節點 id 前 12 碼>` 是穩定代碼。有內文的任務另存 `任務/<標題>.md` 並在行內用 `[[…]]` 連過去
  （連結與圖片照一般筆記改寫成相對路徑與 `attachments/`）。
- **匯入認檔案，不認路徑。** frontmatter 有 `onden_export: tasks` 的檔案才是任務清單
  （`modules/importers/markdown/taskLists.ts`）：每行變回獨立任務，連到的內文檔變成任務內文而不是另一篇筆記，
  段落標題忽略（可任意搬動行）。沒有標記的檔案——包括別人寫了 Obsidian Tasks 符號的筆記、
  一篇叫「任務」的筆記——照原本的匯入行為。更新匯入（`upsert`）遇到 `^t-…` 已對到本工作區可讀的任務就略過，
  不更新其欄位；一般匯入永遠新建。
- **「不發布」的 frontmatter 鍵**（2026-11-12）：標成「不發布」（`_published`＝`false`）的筆記匯出成 `publish: false`
  （Obsidian Publish 的同名開關）；匯入讀回成同一個標記。作者自己已有 `publish` 欄位（值不是 `false`）時匯出不覆蓋，
  標記改寫成 `onden_publish: false`；匯入兩個鍵都認，`onden_publish` 讀完不留在筆記裡。作者自己的 `publish: false`
  已經表達同一件事，不再多寫第二行。常數在 `@onden/markdown` 的 `PUBLISH_OFF_KEY`／`PUBLISH_OFF_FALLBACK_KEY`。
  匯入一份「檔案沒變、但本筆記還沒有 `_published`」的舊匯入筆記也會補上標記（已有任何值就不動，之後使用者給的「發布」不被覆蓋）。
- **地點的 frontmatter 鍵**（2026-12-07，#2511）：有地點（`_place`）的筆記匯出成 `location: [緯度, 經度]`（Obsidian 地圖外掛讀的寫法；
  `@onden/markdown` 的 `placeExportEntry`），作者自己有 `location` 欄位時不寫。地名不匯出。匯入時把座標讀回 `_place`
  （issue #3079；`importers/shared/place.ts`，資料夾匯入、任務清單的筆記檔、CSV 資料庫的頁面內文都走它），名稱用座標、內文拿掉那一行。
  檔案看不出座標是誰寫的，所以**任何 `location` 裡的一組座標都當成私人地點**（`readImportedPlace`，也認 `[經度, 緯度]`）；不是座標的 `location` 照舊是作者的欄位。
  修正前匯入的筆記仍留著一般欄位，用同一來源重新匯入（覆蓋）才會修好。備份的 `.onden/` 照舊保留完整的 `_place`，還原時當成筆記自己的屬性寫回。
- **讀取與復原。** 匯出走 `readableScopeSql`，別人個人空間的任務與內文不會出現。
  `taskHostLiveSql` 現在把沒有宿主的任務視為自己存活（原本一律當成「宿主已刪」，
  任何節點授權與讀取都看不到它）。備份還原把獨立任務經 `createStandaloneTask` 還原
  （內文、所有 `_task_*`、落在目標空間）；原本它被當成「宿主不可放置」而靜默丟掉。
- **限制。** 標題結尾若恰好長得像欄位（`⏳ 2026-01-01`、`[k:: v]`、`^t-…`）會被匯入讀成欄位；
  完成日 ✅ 取自最後更新日，匯入時不回存；匯出只帶 `_task_*` 欄位，任務上的其他標籤與屬性不在清單中
  （備份的 sidecar 有）；備份的 Markdown 半邊不含任務清單。`createStandaloneTask` 是匯入／還原用的建立入口，
  T1 的任務建立路徑合併後應由它取代。

## 匯出帶得走：檔名用標題、連結對得到檔案（盲測修正第 2 批，2026-11-02）

- **檔名＝標題。** `services/vaultPath.ts` 的 `vaultName` 以標題（其次 slug、id）命名，
  把檔案系統與連結不能用的字元（`\ / : * ? " < > | # ^ [ ]`、控制字元）換成空白，擋 Windows 保留名；
  同一資料夾重名依序加 ` 2`、` 3`。資料夾仍照筆記樹（父筆記＝資料夾加旁邊同名檔）。
- **改名的檔案要能被連結找到。** 檔名與標題不同時（清過字元、被截短、重名），`exportZip.ts` 把檔名
  寫進該筆記的 `aliases`（Onden 與 Obsidian 都認），並把指向它的 `[[標題]]` 改寫成 `[[檔名|標題]]`
  （`#標題` 錨點保留、程式碼內不動）；匯入端靠別名解回同一篇，所以匯出→匯入的連結圖不變。
  同標題的多篇在 Onden 本來就是同一個連結目標，維持 `[[標題]]` 不改寫。
- **匯入把改寫讀回來（2026-12-26）。** Onden 匯出檔的 `[[檔名|標題]]` 只在**同一次匯入請求的檔案證明**那個檔名就是唯一叫這個標題的筆記時，
  寫回 `[[標題]]`（`vaultPath.ts` 的 `exportedLinkReader`）。長得像標題的自訂文字（`[[What|What?]]`）沒有證據，保持原字。
  取捨：資料夾分批送出時，指向別批筆記的連結保持匯出的寫法（靠別名仍連得到）；不查工作區，免得結果隨分批先後不同。
- **id／slug 仍在 front matter。** 還原需要的 `id`、`slug` 沒搬去 `.onden/`；完整備份的 sidecar 不受影響。
- **Markdown 連結要編碼。** 檔名有空白，`[文字](./a b.md)` 會斷，所以 `rewriteLinks` 輸出 `%20` 等。
- **不寫出壓縮檔裡沒有的路徑。** 連到垃圾桶或看不到的筆記時，`rewriteLinks` 只留下連結的文字；認不出是連結的寫法就留著原位址。
- **匯入路徑只擋絕對路徑與網址。** 檔名中間的 `:`（`Note: 草稿.md`）是普通字元；
  先前 `^[a-z][a-z0-9+.-]*:` 會讓一個檔名使整批 400。
- **匯入報告列出沒轉成任務的核取方塊。** `- [ ]` 沒有 `{task}` 標記就是一般核取方塊；
  `checkboxes_not_tasks`／`checkboxes_with_dates` 回報數量，不改任務語意。
- **跳轉排序四級。** 標題完全相符 > 前綴 > 包含 > 其餘：伺服器兩個引擎共用 `titleTiersFirst`，
  瀏覽器端的標題挑選器（`[[`、指令面板的標籤）用 `rankByTitle`。pgroonga 的排序案例在 PGlite 上具名跳過，需真 Postgres 驗。
- **每一種附屬資料一列（2026-12-25）。** 筆記內文以外的資料（屬性鍵）在 `services/exportFates.ts` 一張表寫明：寫進 frontmatter、畫成圖、
  複製它指的檔案並接在內文後、由匯出的內容重建、app 自己的記號，或列進「未匯出的內容」。新的鍵沒有列，`guards/exportFates.guard.test.ts` 紅。
- **文字框和圖片歸誰（2026-12-26）。** 「內容」是手寫頁時，`ink_data` 那本本子的頁（`page` 與加出來的頁）歸內容，其餘頁鍵歸「手寫」分頁；
  分頁拿掉時只有分頁的不匯出。匯出和「手寫」分頁用同一個判斷（`@onden/markdown/ink` 的 `contentInkPageKeys`）。
  複習進度不在屬性裡，是匯出者本人在 `review_states` 的列（筆記與段落卡片，含已不是卡片的），照同一個讀取範圍數篇數。


## 備份還原的保真與搬整個工作區（2026-11-06）

- 還原保留 slug（未刪除優先，垃圾桶筆記用暫時 slug 再改回）、連結一次決定、任務欄位對齊備份、筆記本身的系統屬性跟著回來；
  新增 `mode=workspace`（僅擁有者、僅新工作區，不重建成員）與 `.onden/extras.json`（備份格式 2，舊備份仍可還原）。
  規則、屬性分類表與「新的工作區」的精確定義見 [backup-move.md](../architecture/backup-move.md)。
- 新的還原行為要先在 `src/test/backupFidelity.integration.test.ts`／`backupWorkspaceMove.integration.test.ts` 加案例；
  新增要搬的資料放進 `backupExtras.ts`，不要在 `backupRestore.ts` 再加分支。
- 貼紙（2026-12-06，貼紙第 1 批）也在 extras：圖片依雜湊重新存，存完雜湊對不上或缺檔的，`importExtras` 回 `stickerPicturesLeftOut`，
  還原報告記進 `skipped.attachments_unreadable`，使用者看得到少了幾張。
- 大小上限與還原：貼紙超過一個 extras.json 的量時分到 `.onden/stickers-<n>.json`；超過長度上限的筆記（含獨立任務，
  `createStandaloneTask` 的 `held`）照原樣放回。細節見 [backup-move.md](../architecture/backup-move.md) 的「大小上限」。

## 備份還原的缺口補齊（2026-11-14，`fix/backup-restore-gaps`）

- 任務的內文／標籤／屬性、各種檢視、報告的略過計數、中途失敗清理不得永久刪除後來的工作：規則見 [backup-move.md](../architecture/backup-move.md)（任務、檢視列），報告與中途失敗的清理見 [restore-writes.md](../architecture/restore-writes.md) 最後一節。
- 備份格式沒有改（仍是 2；舊備份照樣能還原）：需要的資料本來就在 sidecar 裡。進行中的 `feat/move-backup-history`（格式 3）只動 `moved.history` 與 `FullBackupSetting` 的搬家區塊，這批的契約欄位（`tasks`、`views`、`skipped.*`）與畫面（`RestoreResult`）在不同位置。
- 新增要搬的種類：先在 `test/helpers/backupInventory.ts` 登記為「帶」或「不在備份裡（理由）」，保真測試才會過。

> 2026-11-18：備份還原「清除內建範例」遇到被保護的標籤（reserved、任務、在用模組的標籤）時，保留該標籤並照常繼續（`ReservedTagError` 算清除的拒絕，`cleared.tags` 不計）；其他還原規則不變。

> 2026-12-11：還原的卡片也守白板放卡的空間規則（[canvas-as-view.md](../architecture/canvas-as-view.md)〈誰怎麼建立〉）：合併還原時，重建在「只有我」的筆記遇上原樣留在另一個空間的白板，只略過被拒的那幾張：每一批先用 `cardsRefusedByBoardSpace`（`services/boardWrites.ts`）挑出被拒的卡片，只把它們記進 `skipped.positions`；同一批其他卡片和白板分區照放，合併還原和搬家還原都一樣，還原照常完成。`applyBoardChanges` 寫入鎖裡的 `BoardSpaceError` 只是保險（挑選與寫入在同一個事件交易裡，正常不會走到）。

## 備份帶的是筆記顯示的文字（2026-12-03，內文合併檢視）

- 一則筆記的內文有兩個頭時（兩台改了不同段落），畫面顯示合併後的文字（`services/shownBody.ts`，投影表 `note_shown_bodies`）。
  備份不帶頭也不帶戳記，所以備份寫的是筆記顯示的文字（`exportZip.ts` `writeVault`，跟 Markdown 匯出一樣），錨點側檔量在同一份文字上（`backupArchive.ts`）。
  還原後那則筆記只有一個頭、顯示備份前畫面上的同一份文字，沒有投影列要重建；`note_shown_bodies` 在 `backupInventory.ts` 列為不進備份。
  守門：`backupFidelity.integration.test.ts`「a note that showed two heads merged comes back showing that text」。

## 同名的段落代號（2026-12-28）

- 一個工作區裡一個代號只有一個錨。備份或資料夾帶進兩次（兩則筆記各打了 `^summary`），或帶進這裡已經有的（副本放在原件旁邊），後面那段**換新代號，不丟**。誰保留誰換只由 `services/blockIdClaims.ts` 決定：備份自己的錨先認領，打字的記號讓它。
- 還原在「讀備份」時就換好（`services/backupBlockIds.ts`），任務行、複習進度、段落連結綁定不各自對照；舊寫法 `[[筆記#^id]]` 也在讀備份時換成段落連結（`services/backupOldLinks.ts`）。指到副本的連結仍指原件（原件還在，代號沒變）。「副本」指併入時放在原件旁的另一版（`copy`）；整批新建的筆記彼此的連結照樣跟著換。
- 新代號由工作區、筆記、舊代號算出。併入判斷「有沒有變」時，比的是這份備份還原後會存成的文字（`^id` 記號拿掉、代號換好），所以同一份備份併入兩次不會多出副本。
- 連結指的是哪一則，由 `@onden/markdown/block-rename` 的 `linkTargetIndex` 查一次建好的表（標題、slug、別名、`onden://node/<id>`）。
- 資料夾匯入（`modules/importers/obsidian/blockIds.ts`）的新代號由來源、路徑、舊代號算出，同一個檔再匯入不算改過。**限制**：分成多個請求送的資料夾，跨請求的 `[[別檔#^id]]` 不會改寫。

## Excalidraw 手繪圖匯入（2026-12-05，擁有者破例）

- 一組 Excalidraw 元素轉成手寫頁物件只有一個純函式：`modules/importers/excalidrawElements.ts` 的 `elementsToInk`
  （圖的匯入用它；之後匯入 `.excalidrawlib` 的每個項目也用它，不另寫第二套）。只用現有欄位：長方形（含圓角）、橢圓、菱形
  → ink 形狀（有填色且樣式會上色 → `fill: "solid"`，填色用外框顏色）；文字 → `page_text` 的文字框（綁在形狀上的放形狀中央）；
  圖片 → `page_images`。
- ink 形狀沒有旋轉：旋轉過的形狀不用直的形狀充數，改成照角度畫的外框線條，有填色時在匯入報告寫「只保留外框」；
  旋轉過的圖片與文字擺正（位置與大小保留），同樣寫進報告。
- 圖片檔隨同一個請求以影像檔上傳（`<筆記路徑>.files/image-<第幾張>.<副檔名>`，依圖裡第一次出現的順序編號；不用 Excalidraw 的檔案 id，
  因為沒存成的圖片會以這個路徑列在匯入結果裡給使用者看），頁面先以這個路徑指它，
  後端 `importedDrawing` 用 `prepareImportedImages().urlFor` 換成 `/api/media/<id>`；沒存成的、或用戶端直接寫媒體位址的圖片一律丟掉。
- 圖裡的文字不再放進筆記內文。本機搜尋讀 `page_text`（`localDbWorker`）；伺服器搜尋目前不讀 `page_text`
  （手寫頁自己打的文字框也一樣）。這對匯入的圖是退步：以前圖裡的文字放在內文，伺服器搜尋找得到；
  重新匯入後改放進 `page_text`，伺服器搜尋就找不到。追蹤：#2420（伺服器搜尋讀 `page_text`）。
- 匯入出來的筆記是一頁手寫（`note_pages`＋`note_ink`，文字框與圖片跟著那一頁，`@onden/markdown` 的 `drawingAsPagedNote`），開在「手寫」分頁。
  以前匯入、仍是 `ink_data` 的筆記再匯入時照舊更新那個形狀，不轉換。
- 重新匯入：手寫、`page_text`、`page_images` 全都相同才算「沒變」；新版圖沒有文字或圖片時，舊的那一層清成空的，不留下。
  元素沒有 `updated` 時間用固定的 1970 時間，同一張圖每次轉出同樣的值。

## 匯入 Excalidraw 貼紙庫（`.excalidrawlib`，2026-12-24）

- 「庫檔 → 這些貼紙、這些沒帶進來的」只有一個純模組：前端 `modules/importers/excalidrawLibrary.ts`（兩種檔案格式；轉換用 `elementsToInk` 的
  `fit: "natural"`，保持圖本身的大小；不帶任何位址，只收一般顏色）。預覽是 `StickerLibraryDialog.tsx`，寫入走 `lib/data` 的 `stickerWriter.importSet`。
- 上限在 `@onden/markdown` 的 `STICKER_IMPORT_LIMITS`（檔案 8 MB，先看大小才讀；500 個項目；一次存 8 MB）與一張貼紙的 `STICKER_LIMITS`。
- 後端 `services/stickers.ts` 的 `importStickers`：一次寫入、一筆 `STICKER_SET_IMPORTED` 事件；它的復原是整批移到「最近刪除」（不毀掉任何列）。
  id 由「擁有者＋庫（檔案的 `source`，沒有就檔名）＋項目」推導（`derivedIdName.importedSticker`），同一檔匯入兩次或兩台各匯入一次是同一批列。
  永久刪除過的再匯入，是同一個 id 的新一代（migration 262），不換隨機 id。
- 匯入的復原用「id＋列的世代」認自己的列：世代在每台裝置相同，兩台各匯入、同步後兩邊都復原得了；永久刪除後重匯入是新一代，舊的復原不碰它。
  不用 `created_at`（同步後是較晚匯入那台的）。
- 庫檔裡的髒資料各只在一個入口處理，之後的程式假設資料是好的：元素的數值在 `excalidrawElements.ts` 的 `elementOf`（不是有限數字就丟掉那個元素
  並列出原因；圖檔匯入走同一個入口）；文字裡的 NUL 與落單 surrogate 在前端讀檔時、後端讀請求時換掉（`@onden/markdown` 的 `storableText`），不拒絕整批。
- 「哪些已經有了」是讀取：`GET /api/stickers/import?library=`。匯入的 `id` 在歷史裡記成貼紙事件的對象，不可以是別人貼紙的 id（409）。
- 授權：庫檔沒有作者與授權欄位，預覽讓人選「不知道（預設）／Excalidraw 社群庫（MIT）／自己做的」並可填作者；只記錄，不擋匯入。
  提案第 7.5 節原本建議預設 MIT；預設改「不知道」，免得把別人私下給的檔記成 MIT。
- 一張貼紙只能畫在自己的框附近：線寬、文字大小、座標、顏色由 `stickerBounds.ts` 在存與匯入時擋（`STICKER_LIMITS`）。轉換前先依元素估點數
  （每項 20,000、整個檔 300,000），小檔案不能讓畫面卡住。
- 已知缺口：匯入的列，名稱、集、收藏、刪除「跟著建立」。另一台離線時匯入同一個檔，它的建立較晚，同步後會蓋掉先前在這台做的改名、搬移、
  收藏或刪除。擁有者 2026-12-24 選了改合併規則（親手改過的欄位優先），另一張 PR 處理（[紀錄](https://github.com/oandy-rgb/Onden/pull/3202#issuecomment-8029833493)）；建議它先合併。

## 匯入不丟檔（2026-12-25；PR #3201 提案的第 0 批）

- 不是 UTF-8 的 `.md`／`.csv` 在前端拒收並列出（`folderImport.ts` 的 `readImportText`），不解成替代字元。
- 不能當標籤名的 frontmatter 標籤不建立，原字串留在筆記的 `unimported_tags` 屬性，筆記照常匯入。
- BOM 不進內文：匯入記成 `_import_bom`，Markdown 匯出時寫回檔頭。
- 一個請求最多 200 檔（父筆記與子筆記、任務清單、資料庫仍要同一批，可超過）。分成多個請求時，關聯欄位等最後一批送完才用一個只接關聯的請求接回；內容沒變、關聯還是檔案原文的筆記，再匯入一次也會接回。
- 標籤名能不能找到或建立只由 `tagHierarchy.ts` 回答。「複製 Markdown」不帶 BOM。
