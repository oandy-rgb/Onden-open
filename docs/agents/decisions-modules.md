# 模組分類的決定

> 狀態：現行（最後確認 2026-11-18）
> 涵蓋：packages/backend/src/modules/index.ts, packages/backend/src/modules/types.ts, packages/frontend/src/modules/index.ts, packages/frontend/src/modules/types.ts, packages/backend/src/modules/importers/**, packages/backend/src/modules/capture/**, packages/backend/src/modules/semantic/**, packages/frontend/src/modules/graph/**, packages/frontend/src/modules/capture/**, packages/backend/src/modules/rss/sources.ts, packages/backend/src/modules/website/index.ts, packages/backend/src/modules/rss/savedNotes.ts, packages/backend/src/modules/rss/save.ts

何時讀：新增或搬動模組、決定一個能力該不該有開關、改 `modules/index.ts` 兩邊的註冊表時。

## 業主決定（2026-10-28）：模組分三種

| 種類 | 是什麼 | 程式上 | 例子 |
| --- | --- | --- | --- |
| **功能** | 透過標籤引入，會讓筆記多出資料或行為（可勾選、日期、複習、RSS、網站） | 後端 `ModuleDefinition.library`、前端 `FrontendModule.library`；可開關，列在 設定 › 功能 | 複習、RSS、網站、任務 |
| **內建模組** | 程式上是模組（清楚邊界、懶載入、註冊表），但永遠可用、沒有開關、不出現在 設定 › 功能 | 後端 `ModuleDefinition` **不帶** `library`；前端 `BuiltInModule`（`BUILT_IN_MODULES`） | 匯入、關係圖 |
| **核心** | 存放、同步、歷史、備份還原、空間權限 | 不做成模組 | — |

2026-12-08 補充：功能也是「收集散在整個工作區的東西」的那一層；它自己產生的筆記不放進筆記樹，功能關掉時也一樣，但永遠找得到（見[三層：筆記樹、檢視、功能](../decisions/three-layers-folder-moc.md)）。

判斷：能力是否讓筆記多出資料或行為、或使用者合理想關掉它？是→功能。只是一條永遠要有的入口、
邊界清楚但沒有理由關閉→內建模組。其他系統依賴它才能成立→核心，不要放進模組（核心不得依賴模組）。

功能頁的內部位址由模組自己定義。需要在並排第二頁保留指定位置時，在 `ModuleScreen.addressOf` 登記轉換，殼層只負責把位址放進該頁的導覽紀錄。

## 內建模組的規則

- 後端：`modules/<id>/index.ts` 匯出沒有 `library` 的 `ModuleDefinition`，加進 `MODULES`。`mountModules`
  對沒有 `library` 的模組不掛寫入閘（`module_not_imported`），agent 工具與節點 hook 也不被擋——它永遠在。
- 前端：`modules/<id>/index.tsx` 匯出 `BuiltInModule`（`id`、`settings`，純前端的再加 `frontendOnly: true`），加進 `modules/index.ts` 的
  `BUILT_IN_MODULES`。沒有 `library` 卡、沒有「已關閉」狀態，`moduleStatusFor`、設定 › 功能、
  側欄導覽都不認得它；設定列放在它宣告的 `tab`（`BUILT_IN_SETTINGS` 由 `settings/registry.tsx` 展開）。
- 前後端對齊由 `moduleDefinitionsAlign.test.ts` 守住：前端 `MODULES` ＋ `BUILT_IN_MODULES` 的 id 等於後端
  `MODULES`；`BUILT_IN_MODULES` 恰是後端沒有 `library` 的模組。
- 其他程式只經模組的 `index` 進入（eslint `module-entry`、前端 `moduleBoundary.test.ts`）。
- 即時共編（`collab`）是內建模組的形狀（沒有 `library`、在 `BUILT_IN_MODULES`），但整個由伺服器的 `ONDEN_REALTIME_COLLAB` 決定有沒有：關著時後端不掛路由，前端的 `noteEditorCompanion.useActive` 回答否、不下載它的程式。筆記編輯器經 `BUILT_IN_MODULES` 的 `noteEditorCompanion` 找到它，不指名（[realtime-collab.md](../architecture/realtime-collab.md)）。

## 匯入（importers）屬於內建模組

- 後端 `modules/importers/`：`routes.ts`（`/api/import`，路徑與形狀不變）、`obsidian/`（資料夾匯入編排與資料夾核對）、
  `notion/`、`csv/`、`markdown/`（單筆筆記、任務清單）、`shared/`（來源身分、圖片、圖片連結、關聯對應）。
- 同一個資料夾裡重複的 `^id`：匯入前換號（`obsidian/blockIds.ts`，規則見 [decisions-import-storage.md](decisions-import-storage.md)「同名的段落代號」）。
- 前端 `modules/importers/`：資料夾匯入設定（設定 › 你的資料 › 匯入）、批次上傳規劃、Excalidraw 轉換（形狀、文字、圖片都進手寫頁：`excalidrawElements.ts`，細節見 [decisions-import-storage.md](decisions-import-storage.md)）。
  `reads.modules.importers.sources` 是它的讀取。
- 寫入仍走原本的 `mutate`／`createNote`／`updateNode` 與 spine authority，搬家沒有新增旁路；
  `require-read-gate`、`spineGate`、`attributeWriters`、`bodyWriteGuard` 的檔案清單改成新路徑，沒有放寬。
- 留在 `services/` 的：`importRefusal.ts`（其他模組也用同一條「什麼可以略過並計數」的規則，模組之間不互相 import）；
  `taskListFile.ts`（匯出 `exportZip`／`exportTasks`／`standaloneTasks` 也用，核心不得依賴模組）。
  備份還原與匯出不使用匯入模組的任何檔案。
- `components/ObsidianImport.css` 沒有搬：它其實是 TagsPanel、OverviewPreview、BuilderWorkspace、RSS 共用的樣式表，
  不是匯入元件。

## 關係圖（graph）屬於內建模組（2026-10-28）

並排時，圖中心跟著所在窗格的導覽位置。交換兩邊後，從另一側返回複習範圍不應改變這張圖的中心。

- 純前端：圖由前端已有的筆記與關聯畫出，沒有後端程式，所以沒有後端模組；`graphModule` 帶 `frontendOnly: true`，
  前後端對齊測試與 `moduleBoundary.test.ts` 的「同 id 後端模組」只對沒有這個旗標的內建模組要求。
- 全域圖以所在頁的 `node` 標示選取。畫布上的強調色與輔助清單的 `aria-current` 使用同一筆選取，第二頁沒有選取時不沿用第一頁。
- 前端 `modules/graph/`：`AllCardsGraph`（力導向圖與其樣式）、`LocalGraphLens`（Graph 頁與 `?view=graph&focus=` 的「完整關係」）、
  `graphCap`、`graphRoleForce`，測試放在旁邊。`index.tsx` 匯出 `graphModule` 與懶載入的 `GraphScreen`
  （經 `modules/index.ts` 重新匯出），`SecondaryLensOutlet` 只用 `GraphScreen`；力導向圖仍在獨立 chunk，不進主套件。
- 網址、介面、儲存的設定都沒變，沒有遷移。留在核心的：`noteNeighborhood`（資訊面板「有關」也用）、
  `edgeKinds`／`edgeRoles`；`useGraphLayout`、`useGraphViewState`、`graphCallbacks` 名稱雖有 graph，其實是白板（canvas）的，沒有搬。

### 整體圖：手機與電腦同一套（#3930、#4068）

定位是「整理時偶爾看一次的地圖」；找筆記用清單與搜尋。「完整關係」（`focus=`）仍是 `AllCardsGraph`，整體圖是另一個元件，不留兩套總圖。

- 元件是 `WorkspaceGraph`（SVG），畫什麼由 `graphVisibility` 決定。排版是純函式：`graphGroups`（哪一頁有哪些群與點）、
  `graphLayout`（擺放）、`graphHomes`（一群裡的點照連結排）、`graphPage`（一頁的完整內容，含「只看標籤」藏掉什麼）。
- 每個點和群有固定的家，上面這幾個純函式決定；`graphMotion` 決定怎麼動：拖開、連著的跟著、放開彈回家。力的名字和數字只在
  `graphHomes` 與 `graphMotion`（`d3-force`）。動的時候直接改 SVG 元素的座標，不重畫 React；停下來後沒有排著的工作，頁面藏起來或元件卸下就回家。
  系統或 app 的「減少動態」打開時沒有散開和彈跳：跟著手，放開就在家。
- 頁：整體（每個最外層資料夾一塊底，沒有資料夾的筆記合成一塊「沒有資料夾」）、一個資料夾（下一層資料夾是底、其他是點、
  連到別群的放在邊上並寫連結數，最多 8 個，其餘併成一個）、沒人連的筆記。「連結」只算筆記之間的關聯，資料夾上下層與標籤不算。
- 手機：沒人連的筆記是一頁；點一下亮、再點進去或打開。電腦：是右邊一欄（預設收著）；滑鼠停著就亮，點一下群就進去；
  畫面寬時整體頁每群寫幾個連結最多的名字（不蓋到別的才寫）。滾輪縮放，左鍵與中鍵拖曳。
- 沒人連的筆記不畫成點，只在清單裡；圈的大小跟著畫出來的點數，沒有連結的資料夾是一個小圈加名字，仍可點進去。
  資料夾頁只列那個資料夾的沒人連的筆記。兩群之間的連結一條一條畫，超過 8 條（`BUNDLE_OVER`）才合成一條。資料夾名字最多兩行。
  整個資料夾都沒有連結（沒有圈也沒有點可畫）時，那一頁直接是這份清單。名字換行時標點不放第二行開頭，第二行也不只一個字。
- 拖著一個點時，它和它拉動的點之間的每條連結都一條一條畫出來（合成一條的、連到子資料夾圈的也是）；拖著的點與名字畫在最上層。
- 要重新排位置的點超過 `AT_ONCE` 時（例如第一次打開很大的工作區），先畫圈與資料夾名字，位置分段算完才補上點和線
  （`graphPage` 的 `placing`／`circlesOnly`）；已經畫過整張的頁，重算期間留著上一張。「其他資料夾」那一塊裡的點仍在畫圖時一次算完。
- 拖點或拖一群的空白處才是拖；放大之後拖空白處是平移。移動超過 `DRAG_SLOP_PX` 才算拖，拖完不算點擊。
- 名字與底不互相覆蓋。最小的點距還放不下時，最小的資料夾收進一塊「其他資料夾」。
- 位置固定：同樣的資料排出同樣的圖；上次的位置記在這台裝置（`PREFS.graphPlaces`，依帳號，不同步），只有真的擠到才移動。
  一群裡連結沒變的點留在原地，加一條連結只重排牽涉到的點。記住的格式帶版本號，舊版的位置不沿用。
  記住的位置屬於排版當時的畫面大小：別的大小只是照它按比例畫，不寫回；筆記有增減時先在那個大小上排好再挪過來。
  點距變小只在放不下時發生，那一次整頁重排。畫面比記住的大很多（面積 1.25 倍以上）而且放得下更大的點距或更多資料夾時，
  改用新的大小重排（例如第一次是在窄視窗打開）。
- app 自己建的「任務」筆記不畫，用推導出的編號判斷（`tasksNoteId`），使用者自己取名「任務」的照畫。
  原筆記被刪、app 另建的那一篇用隨機編號，認不出來，會照畫。

## RSS 訂閱是設定，存在資料表，不是筆記（2026-10-29，migration 145）

- 業主決定：訂閱是「設定」，在閱讀頁管理；筆記樹裡不再有訂閱源筆記。`rss_subscriptions`（工作區、`space_id`、網址、名稱、
  建立者、etag、更新間隔、上次抓取／錯誤、auto_tag、embed、auto_dismiss_days、存到預設、總是載入全文）取代
  `_rss_kind = 'source'` 的筆記與它的 `_rss_*` 屬性。061 當初選筆記是為了跨裝置合併、可從歷史救回、吃空間權限；
  前兩點對設定不重要，第三點保留：表帶 `space_id`，讀取走 `readableSpaceScopeSql`（`services/readPolicy.ts`），
  「訂閱放在哪個空間」（`sourceSpace.ts`）照舊有效。
- 「訂閱來源是誰」只有一個入口：`modules/rss/sources.ts`（`listSources`／`getSource`／`findSource`；表的唯一寫入者）。
  寫入在事件鎖內、用 `resolveCurrentActor` 取當前身分、`space_write` 檢查該空間的 `edit` 權限（`changeSource`
  包了這三步），不產生領域事件（設定沒有可復原的歷史；spineGate 白名單寫明理由）。
- 訂閱的 id 沿用原本那篇筆記的 id：存下來的文章上的 `_rss_source`、`rss_staging`、`rss_seen` 都不用改寫。
  `rss_staging.source_node_id` 改名 `subscription_id`，外鍵改指向新表。outbox 的 `rss_fetch` payload 改用 `subscriptionId`。
  （「同一篇文章只存一次」原本靠 `rss_staging.saved_node_id`，每篇文章一個指標；2026-11-18 起改為下一條，那一欄不再讀也不再寫。）
- **存下來的 RSS 文章，每人一篇筆記**（業主 2026-11-18；實作 `modules/rss/savedNotes.ts`、`save.ts`）：
  1. 讀者讀得到一篇活的、就是這篇文章的存檔筆記（例如存在共用空間）→ 對他而言文章就是「已存」，按存＝打開那篇，不新建。
  2. 否則讀者得到自己的一篇，而且只有一篇：再存＝打開它。
  3. 列表的「已存」狀態與單篇讀取用同一個答案；讀不到的筆記不顯示為已存，也絕不回傳它的 id（帶別人私人筆記 id 的存檔請求回 409，與「id 已被占用」同一個答案）。
  4. 垃圾桶／復原照舊：這位讀者的存檔在垃圾桶、而且他讀得到也寫得到被保留的那份，再存＝還原它，不另建；只能看的成員得到自己的一篇，別人的那篇留在垃圾桶。
  機制：沒有新表，也沒有指標。存檔筆記本來就帶 `_rss_guid`＋`_rss_source`（`sources.ts` 的 `K`），「哪一篇是這位讀者的」由 `findSavedNote(s)`
  一個函式回答（列表、單篇讀取、存檔都用它）：帶這組屬性、讀者讀得到的筆記裡，先取在讀者自己個人空間的，再依 (`created_at`, `id`)；
  列表一次查詢、不逐列查。新存檔的 id 由 `derivedIdName.rssSavedNote(空間, 訂閱, guid)` 算出（與日記、任務同一機制，`newIdFor`；
  id 被別的東西占用才用隨機）：私人空間每人一個、共用空間每個空間一個，所以同一個人的兩台裝置離線各存一次會是同一篇。
  空間＝筆記實際落的空間：存到某篇筆記底下就是那篇的空間，否則是存檔者的個人空間（`services/spaces.ts` `whereNewNoteLands`，與 `newNoteSpace`
  同一條規則、不檢查寫入）；權杖與暫時工作階段沒有個人空間，用隨機 id（仍由屬性找到同一篇）。客戶端在「落在自己個人空間」時算同一個 id
  （`RssReaderPanel`，條目 JSON 帶 `guid`）；舊客戶端排隊的隨機 id 照舊接受，但只會接回「就是這篇文章的存檔且讀者讀得到」的筆記。
  已經存在的重複筆記不清理、不合併（那是使用者的筆記）。回退到舊版後端：舊版讀 `saved_node_id`，這次之後存的筆記它看不到（文章顯示未存，
  再存會多一篇）；這次之前存的筆記指標還在。`saved_node_id` 欄位保留未刪（刪欄位要擁有者同意）。
- 原訂閱源筆記：底下有子筆記、寫過內文、有標籤／連結／指標／白板卡片的，留成一般筆記（拿掉 `_rss_*`、`source_type`
  改 `manual`，子筆記不動）；其餘軟刪除（`NODE_DELETED` 事件，系統身分 `migration:145`，可從歷史救回）。
  舊的「用訂閱筆記自己的標籤＋ auto_tag、存在訂閱底下」預設，轉成明確的存到預設，存放位置不變。
- 取消訂閱＝刪除那一列（連同它的串流暫存）；已存的文章是筆記，不動。再訂閱同一個網址是新的訂閱、新的串流。
- 前端：閱讀（RSS）「在用」＝至少有一個看得到的訂閱；數量來自閱讀頁既有的訂閱清單輪詢（`useRssSourceCount`），
  經 `modules/index.ts` 的 `useSubscriptionCount` 進 `ModuleUseData.subscriptions`。
- 已知限制：訂閱不在筆記備份／匯出（zip）裡，備份請用 OPML 匯出；新資料表不進 `/api/sync`，前端靠 `GET /api/rss/sources`。

## 捕捉（capture）屬於內建模組（2026-10-29）

業主：「快速捕捉不夠快速，要想該放哪」、「日記是模組，不一定會用到」、「快速捕捉是個功能，沒有預設的時候筆記附著在上面」、「先當內建」。
研究（Drafts、Todoist、Keep、Amplenote、NotePlan、OneNote）的共通點：先寫字，位置在設定裡選一次；目的地用一行小字顯示；不偷偷記住上次的位置；不硬依賴日記。

- **內建模組，有後端孿生**：前端 `modules/capture/`（`captureModule`，在 `BUILT_IN_MODULES`）、後端 `modules/capture/`（沒有 `library`）。
  永遠開著，不列在 設定 › 功能。`BuiltInModule` 因此多了 `screen`（`?view=capture`，在「更多」裡）與 `NavIndicator`
  （待整理數量）；`moduleEntry`、`MODULE_SCREENS`、`importedFeatures`、`moduleFilterFor` 都認得內建模組的頁面（內建模組不會是「未匯入」）。
- **模組標籤＝收件匣**：`tag_schema.module = 'capture'`，第一次需要時由 `POST /api/capture/inbox` 建立（後端 `ensureInboxTag`，
  照任務模組的 `ensureTaskTag`：任何能寫入的成員都可以；根層已有「收件匣」時依序改用「捕捉」「收件匣 (capture)」）。
  沒有 `library`，所以**不走** `workspaceModules.ensureModuleTag`（那是擁有者開啟功能模組用的）——這是最小且與任務模組一致的做法。
  第一次建立需要連線；離線且標籤還不存在時，文字保留並告知，不假成功。
  放進「今天的日記」同理（2026-11-22）：裝置從沒聽過伺服器、不知道個人空間時不建日記，文字保留並說一句
  「連上網路後才會建今天的日記」（`dayNotes` 的 `PersonalSpaceUnknownError`）；有本機副本的裝置離線也知道個人空間（`lib/spaces.ts`）。
- **收件匣標籤不能手動加**（2026-11-07，業主回報）：帶這個標籤的筆記會離開筆記樹，手動加上去筆記就不見了。`BuiltInModule.appliesOwnTag` → `isAppliedByAppTag`：所有標籤選單都不列，打完整名稱也不列；標籤本身照常顯示，也能從筆記移除。
- **「記一筆」的樣子**（業主 2026-12-24）：文字直接寫在面板上，不再框中框；「放進：…」在標題那一列，名字太長就截短；上方不留空白。
- **沒有位置的捕捉**＝最上層的一般筆記＋收件匣標籤＋保留屬性 `_captured`＝true（建立筆記的同一個請求帶 `tag_ids`、`attributes`，不會做成一半）。
  `_captured` 在整理（移到筆記底下、拿掉標籤）之後**留著**，這是「某天記下的捕捉」能找到已整理的捕捉的唯一依據
  （`capturesOnDay`，依 `created_at`，先有函式與測試，尚未接畫面）。未整理的捕捉不出現在筆記樹（capture 模組的 `featureNotes`，`lib/featureNotes`），
  只在收件匣頁；整理後就是一般筆記。
- **預設收件處只有一個設定**（`captureDestination`，跟帳號走，`createAccountPref`）：`inbox`（預設）｜`today`（日記模組開著才出現）｜某篇筆記的 id。
  日記被關掉、筆記不見或不能寫入時，**用的時候**退回收件匣，不改設定。已移除兩種隱性預設（上次選的位置、正開著的筆記）；
  `lib/newNoteTarget` 只剩側欄 ＋（CreateSheet）使用，不再與捕捉共用。「放進：…」那一行可點、用 `PlacePicker` 改**這一則**，送出後忘記。
- **文字裡的分類不擋送出**：`#標籤` 只套用**已存在**的標籤（不建立，T10 的「`#word` 不建標籤」仍成立，只是現在會套用已有的）；
  `[[筆記名`（到 `]]` 或行尾）用 `reads.notes.search` 找到後放到那篇底下；一行含日期詞（`parseTaskInput`）且任務模組開著，建立獨立任務
  （`quickTaskFromReading`／`createQuickTask`，與任務的快速新增同一個對應）。找不到、解析失敗就照樣存成文字。
- **不另寫第二套**：位置選擇＝`PlacePicker`（新增 `topLabel`，頂列叫「收件匣」）；移動＝`MoveToDialog`＋`nodeActions.assignToGroup`；
  加標籤＝`TitleTagRow`；手寫與白板（筆記的起始分頁）／檔案／書籤＝`useNodeCreation.create` 的既有種類（照片與檔案同一個 `upload`）；「更多…」＝`CreateSheet`。
  建立之後在收件匣的捕捉再補上標籤與 `_captured`。
- **只有一個網址＝書籤**（2026-12-06，issue #2476）：送出的內容只有一個 `http(s)` 網址（前後空白不算；判斷只有一份：`lib/share` 的 `bareHttpUrl`），
  或是「分享 → Onden」只分享了網址（上面一行網頁標題不算，`SharedCapture.bookmarkUrl`）而且框裡沒改，在線時改用 `captureWriter.bookmark`（`POST /api/bookmark`），
  再照同一個位置放好：收件匣標籤＋`_captured`，或 `noteWriter.patch` 移到選定的筆記／今天的日記底下。離線、請求失敗：照上面一般捕捉的路存，網址保留。
  書籤已建好但放不到位置：不再建第二份，錯誤由 writer 回報，提示只寫「已儲存」。書籤不再是建立選單的一種。
- **改名**：筆記頁上方原本叫「收件匣」的分頁其實是 AI 修改的待審清單，改叫「待審」（英文 Review queue），相關句子同步；「收件匣」只屬於捕捉。
- **不搬舊資料**：以前記在日記底下的捕捉維持原樣，沒有 migration。

## 網站開關要擋到伺服器，但不能讓公開的網站下線（2026-11-14）

- 以前網站模組沒有 `routePrefixes`，所以「網站」關閉（或從沒同意過）時，`POST /api/publish`、`/api/publish/include`、`/api/publish/preview`、`/api/preview` 照樣能用。現在 `routePrefixes` 是 `/api/publish`、`/api/preview`、`/api/site`、`/api/snapshots`，底下的寫入在模組關閉時回 409 `module_not_imported`，與其他模組一樣；只有只會撤下頁面的兩條（`POST /api/site/take-down`、`POST /api/snapshots/:snapshotId/remove`）由 `openWhileOff` 點名照開。
- **不擋的**：所有讀取——`GET /api/site*`、`/api/snapshots`、`/api/export-static`、`/api/git/diff/:hash`——因為「關掉模組只是收起功能，資料保留」，而且已經公開的網站不能因為這次部署就停止提供。公開網站的服務與靜態副本照舊。
- **撤下一律可用**：把筆記標為「不發布」、移到垃圾桶、改空間發布開關，都走核心的筆記／屬性寫入，不經網站路由；它們觸發的 `site_rebuild` 重推原本被 `hooksWhenImported` 擋掉（模組關閉就不排）。網站模組現在宣告 `nodeHooksWhenOff: true`：它的 hook 只會「請求以最新快照減去撤下項目重推」（`republishSite` 不新增任何東西，也不會發布從沒發布過的網站），以及清掉被永久刪除筆記的快照內容，所以關閉時照跑。這個旗標只給「只會移除」的 hook；會新增或對外送出內容的 hook 不得使用。
- **撤下要嘛整個成功、要嘛整個不算**（業主 2026-12-31）：hook 各在自己的 savepoint 裡，失敗只記警告、使用者的寫入照舊；唯一例外是 `takedownNotRecorded`（`spine/nodeHooks.ts`）：網站模組在這次改動讓公開網站少了東西（丟垃圾桶、合併標籤、不發布、隱藏、拿掉標籤、搬到不公開的空間、關掉空間發布、清空公開內文），而重建要求寫不進去時丟它，整個回滾，回 500 `site_takedown_not_recorded`（佇列當一般失敗重試；同步時也列為可重試）。只新增或只改網址的照舊；沒有公開中的網站也照舊。分類只在 `modules/website/index.ts` 一處。
- **改自訂網域也排一次重推**（2026-11-16）：`spine/nodeHooks.ts siteConfigCommitted`（網站設定真的有鍵改了才送）由網站模組接，`custom_domain` 變動時 `requestSiteRebuild`，讓 CNAME 與靜態副本的位址跟上；它同樣只是「請求以最新快照減下架重推」，所以關閉時照跑（`nodeHooksWhenOff`）。
- **收進來的修改也聽得到**（2026-11-22，同步 4a 批）：一台收下另一台的修改包時，`services/receivedDerivation.ts` 用同一組 hook 通知模組（`spine/nodeHooks.ts` 的 `received`），但**只通知宣告 `nodeHooksOnReceive: true` 的模組**：網站（另一台把一頁標成不發布、隱藏、丟垃圾桶、永久刪除或換空間，這台也要請求重建，不然繼續公開＝外洩）與語意索引（每台自己的嵌入）。會寫複製資料的 hook 不得宣告：任務模組重新打開時搬 `block_nodes.task_id`（單位），寫的那台已經寫過、修改包帶過來了。
- 沒有新的路由可以「取消發布整個網站」；撤下是逐篇的，這次沒有新增。

## 語意搜尋要真的對人有用（2026-11-14）

- 開啟模組時，`library.whenTurnedOn`（在 `setModuleImported` 的交易內）排一個 `embed_backfill` outbox 意圖，把已有的筆記補上嵌入：一次 20 則，做完再排下一批（同一個 dedup key，outbox 以 xmin 保證自己排的下一批不會被當成已完成）；待做的筆記由正在填的那個模型的向量表推導，所以重啟、失敗重試都從停下的地方繼續。伺服器每次啟動時（`startBackground`，測試不跑）也會替「模組開著、還有沒準備好的筆記」的工作區排一次（`resumeIndexing`）——涵蓋這次改動前就已開啟的工作區，以及重試用完而停下的情況；同一個 dedup key，不會重複。沒有新增手動按鈕或寫入路由。全部嵌入後才用「擁有者看得到的筆記」重算每則筆記的相關建議（`suggested_link` 邊）。模組關閉後下一批一開始就結束，不再嵌入。
- 單篇筆記嵌入後（`embed` effect）同樣在伺服器端重算它的建議，所以不需要前端呼叫 `POST /api/nodes/:id/suggested-links`；選擇事件後在伺服器做，是因為嵌入完成才是建議有意義的時間點，而且白板端（`useGraphLayout`）本來就會畫 `status = 'suggested'` 的邊。
- 建議是以工作區擁有者的讀取範圍算的：只建議擁有者讀得到的筆記，擁有者讀不到的筆記不產生建議。邊本身是共用資料，但同步（`sync/bootstrap.ts`）只送出兩端都讀得到的邊，所以別人看不到自己讀不到的筆記。已知限制：多人工作區裡，只有成員自己讀得到的私人筆記沒有建議。
- 一般搜尋（`reads.notes.search`，`lib/data/noteSearch.ts`）在線上、模組開著、查詢有純文字且沒有 `#標籤`／`key:value` 時，於精確結果（與錯字容忍）之後多一層「意思相近」的筆記，最多 5 則，來自 `GET /api/semantic/search`（`semanticSearchNodes`，讀取範圍下推到查詢）。離線沒有這一層。查詢至少 2 個字（`SEMANTIC_QUERY_MIN_GRAPHEMES`，以字數計，伺服器路由與客戶端共用；一個字不是意思，也避免每個按鍵花一次模型）；精確搜尋沒有這個門檻。模型、它的向量放哪張表、距離門檻定義在同一處（`services/embedder.ts`）；現用 bekko-embedding-v1-a25m 的門檻 0.65 取自實測分得最開的 0.649（30 則中英混合筆記，[PR #3161](https://github.com/oandy-rgb/Onden/pull/3161) 的模型資料留言）。
- 嵌入的文字是標題＋內文，筆記有 PDF 頁面文字（屬性 `pdf_text`）時接在後面（`indexing.ts` 的 `withPdfText`）；`pdf_text` 改了，`nodeHooks.attributeCommitted` 會替那則筆記重排一次 `embed`。
  已知限制：補嵌入（`embed_backfill`）只挑有標題或內文的筆記（`embeddable`），只有 `pdf_text`、沒有標題與內文的筆記要靠上面那個 hook 才會被嵌入。
- **模型要擁有者按一下才下載**（`POST /api/semantic/model`，只有擁有者；`services/modelFiles.ts`）：固定版本的網址，轉址只跟到 huggingface.co、`*.hf.co`、`*.huggingface.co` 的 https。每次嘗試用自己的暫存資料夾，每個檔寫完先同步到磁碟、讀回來驗 sha256；改名是唯一的上線動作，所以兩個行程同時下載不會寫壞彼此。中斷留下的暫存資料夾超過 10 分鐘沒人寫就清掉。載入失敗且磁碟上的檔和清單不符時整包移走，回到「還沒下載」。執行環境自己的下載功能關掉。沒下載或模型不能用時「意思相近」不回任何結果，文字搜尋照常（AI 取用也是）。
- **換模型（`services/embeddings.ts`）**：伺服器上已有舊模型 multilingual-e5-small 的檔案、工作區也有它的向量時，搜尋繼續用舊的；新模型下載後在背景分批算進另一張表（`node_embeddings_bekko`，migration 321），兩個模型各一張表，連近似索引都不混。**切換是整台伺服器一次**：刪舊向量的那一筆交易裡，直接查每個還有舊向量、模組開著的工作區是否每則該有向量的筆記（含舊模型算過的已刪筆記）都有新向量；少一則就不換。舊向量的寫入和切換用同一把鎖。切換後放掉記憶體裡的舊模型，並重算建議。回填不記「階段」，每一步都重新看資料庫剩什麼。舊模型只從硬碟讀，不再下載；硬碟上沒有它（例如換了沒帶 volume 的新容器）就等於沒有舊模型。
- **一次最多給模型 2048 個詞元**（`services/embedder.ts`，呼叫者不知道）：記憶體隨長度平方成長（真模型：2048 時行程最高約 1.1 GB，其中載入約 730 MB；bekko 自己的上限 8192 約 5.1 GB，主機 4 GB）。舊模型用它自己的 512。長筆記只有開頭能用意思找到，後面的字由文字搜尋找到（含 PDF 文字）。選擇截掉而不是分段：一則筆記一個向量，分段要時間隨長度增加，多段平均成一個向量的效果沒有真模型可量。完整但載不起來的模型檔，10 分鐘後才再試一次。
- 執行環境是 `@huggingface/transformers` 4.x：3.x 會記住第一次模型載入失敗，之後同一行程每個模型都失敗。
- 設定 › 功能 › 語意搜尋顯示「N 則筆記裡有 M 則準備好了」（`GET /api/semantic/status`，只算這位讀者讀得到的筆記），準備中會自動更新。

## 移除標籤自動化（2026-11-15，業主決定）

- **決定**：標籤自動化整個移除。「功能」取代了它；AI 技能是手動按鈕，不由事件觸發。自動化指存在
  `tag_schema.behaviour` 的 `on_apply`／`on_remove`／`on_attribute_change`（原由 `tagDispatcher` 與 `services/dispatcher/*` 執行；
  處理器種類 `set_hidden`／`set_attribute`／`delete_attribute`／`notify`／`when`／`sequence`／`builtin`）。
- **後端**：`tagDispatcher.ts`、`dispatcher/*`、`GET /api/handlers/manifest`、模組的 `dispatcherHandlers`、`invalid_behaviour` 400 都已刪。
  套用／移除標籤的事件由 `tagMembershipWrites` 的 `recordTagEvent` 記錄；屬性寫入、內文屬性同步、欄位預設值不再「通知」任何規則。
  既有的 `dispatcher_pending`／`dispatcherQueue`（內文屬性的提交後派生與重啟補跑）不是自動化，保留；`source = 'dispatcher'` 的屬性來源保留（舊資料與 agent 寫入仍用）。
- **寫入**：`tagWrites.withoutAutomation` 讓每個寫入入口（標籤 PATCH、標籤包匯入、AI 提案、備份還原、事件復原）忽略這三個鍵；
  `keepStoredAutomation` 讓已存的舊規則不被任何寫入改動或清掉。備份還原在報告 `skipped.tag_automation` 計數。
- **舊資料不動**：這批沒有 migration；舊鍵留在 `tag_schema` 裡不動作。之後是否清除由業主決定。
- **前端**：標籤頁沒有「還在執行自動化」與「移除自動化」；標籤刪除預覽、標籤包審核卡片、移除標籤確認不再提自動化。

## 模組自己的標籤在模組在用時不能刪、不能合併掉（2026-11-18，業主回報「我不應該能刪掉收件夾的」）

- **規則**：`tag_schema.module = <模組 id>` 的標籤，在該模組「在用」時不能刪除、不能被合併掉（409 `module_tag`；當合併目標一律由 `tagMerge.assertMergeTarget` 拒絕）。
  「在用」只有一個答案：`workspaceModules.workspaceUsesModule`——內建模組（沒有 `library`，例如擷取）一律在用；函式庫模組開著才在用；沒出貨的模組不算。
  任務標籤維持原本的無條件保護；已拿掉的版面（表格、月曆…）的遺留標籤不在內（沒有東西讀它、模組不能關、合併本來就拒絕）。模組關掉時照舊：設定頁的 `RemovedModuleTags` 可以刪。
- **唯一入口**：後端 `reservedTags.assertTagDefinitionChange`（`nodeTrash.markTrashed` 與 `tagMerge` 都經過）；前端 `lib/systemNodes.ts` 的 `isTagDefinitionLocked`——標籤頁 ⋯ 選單與筆記動作清單的刪除都用它，鎖住的標籤不顯示刪除與合併。
- **已刪掉的怎麼辦**：`moduleTagRevive.reviveModuleTag`：擷取的下一次 `ensureInboxTag` 發現沒有活的模組標籤、垃圾桶裡有，就經 `nodeTrash.undeleteNode`（一般的 `NODE_UNDELETED` 事件）救回（挑裡面活筆記最多的、再挑最舊的），筆記的標籤關聯本來就在（`node_tags` 不隨刪除消失），所以舊擷取會回到收件匣；不鑄第二個。只救收件匣：函式庫模組（技能）關掉時刪掉標籤、再開啟，照舊鑄新的（`workspaceModules` 不能 import `nodeTrash`，會成環，`importCycles.test.ts`）。名稱被別的活標籤佔了、或該操作者無權還原標籤（能寫筆記的成員，不是擁有者）時，不救回、照舊鑄新的。沒有 migration。
- **刪掉後又擷取過的（兩個收件匣並存）**：一次性修復 `services/strandedInboxRepair.ts`，由操作者手動跑 `packages/backend/scripts/repairStrandedInbox.ts`（預設只回報各工作區的數量；`--apply` 才執行），**不在開機時跑**。它把留在垃圾桶舊收件匣上的最上層擷取，用一般的 `TAG_APPLIED` 事件（擁有者身分、逐筆可復原）貼到現在的收件匣；放在筆記底下的擷取不動；舊標籤留在垃圾桶；跑第二次不會再動。執行前須由擁有者同意。


## 地圖是功能，預設關（2026-12-08，業主；#2511）

- **種類**：功能（後端 `modules/map` 有 `library`、前端 `modules/map` 有 `library`），列在 設定 › 功能 的「搜尋」組。它收集散在全工作區的地點，不是看一個資料夾的檢視。
- **預設關**：新工作區、既有工作區都關，業主要用時自己打開。函式庫只有 `confirmOnce` 是「說好之前都關著」，所以用它；確認視窗寫明底圖來自這台伺服器、地點不發布；AI 看不到座標（`services/harness/aiWithheld.ts` 在 harness 擋，不是各工具各擋）。
- **只讀**：地點是核心的筆記屬性 `_place`（PR A），地圖模組不寫任何東西；關掉只是收起頁面，地點都留著。`routePrefixes: ["/api/map"]` 下沒有寫入路由。地點連結的解析 `POST /api/nodes/:id/place-link` 屬於核心（標題下那一行在模組關著時也能用；要能改那則筆記才會讀或抓），不在模組前綴下。
- **資料**：`GET /api/map/places`（`places.ts`；查詢在 `services/nodeSearch.ts` 的 `notesWithPlace`／`notesWithoutPlaceByMonth`），讀取政策 `readableScopeSql` 下推到查詢；形狀在 `@onden/contract` 的 `MapPlacesResponse`。底圖 `GET /api/map/basemap.pmtiles`（`basemap.ts`）只給登入的人，分段（Range）下載，檔案不進 git，**沒有預設區域**（業主 2026-12-08：不預設地圖位置、台灣也不當預設）：`scripts/maps/build-basemap.sh` 要求自己給範圍與最大縮放，各級大小用 `--dry-run` 量；路徑 `ONDEN_MAP_TILES`（見 [deploy.md](deploy.md)）。
- **打開地圖的位置**（`mapModel.openingView`）：這台裝置上次看的位置（`PREFS.mapView`，不同步）→ 有地點就縮放到看得到全部 → 沒地點用底圖檔標頭的範圍 → 沒有底圖（瀏覽器版、沒放檔）就不畫地圖，只有清單與「怎麼加第一個地點」。不用定位、不寫死任何地區。回應 `placesCutOff` 是超過上限（`MAP_PLACES_MAX`）被截掉的則數，清單底下會寫。
- **前端**：`index.ts` 只有登記資料；`MapScreen`、`MapCanvas`、MapLibre 與 PMTiles 都在用到時才載入。

## 一個模組的畫面可以住在另一個模組的頁裡（2026-12-13，業主「把日記拔掉」）

- 任務模組開著時，日記不再是導覽列的一頁，是日程頁右邊面板的「日記」分頁。做法是畫面宣告 `ModuleScreen.hostedBy`（主頁的 id）與 `openInHost`（主頁打開前要先切到它的設定），
  不是讓任務模組 import 日記：日記分頁的元件經註冊表交給任務頁，模組之間照舊不互相 import。
- 只有一條規則決定「開某個畫面時實際開哪一頁」：`modules/index` 的 `viewShownAs`。導覽、網址解析、`openModule` 都經過它；主頁關著時回到畫面自己（日記頁照舊）。
- 不寫 migration、不改資料：既有日記筆記、存著的導覽版型都不動，版型裡的 `daily` 在主頁開著時不顯示。

## 空間頁是內建模組（`spacepage`，2026-12-29）

- 純前端（`frontendOnly`），畫面 `?view=spacepage&m=<空間>[.<功能>]`，不列在導覽裡。
- 頁上的功能列由各模組的 `spaceFeature` 登記（`modules/index` 的 `SPACE_FEATURES`），空間頁不認識任何功能的名字；
  一個功能給 `Page`（畫在空間頁裡）或 `open`（收窄別的頁再過去）二選一。
- 「這個空間列不列某功能」存在 `spaces.capabilities` 的 `page:<模組 id>`：沒寫就照預設（自己的空間全列，共用空間只列任務）。
  只影響列不列，不改誰能讀寫、不刪筆記。用既有欄位所以不需要 migration；沒有用另開資料表。

