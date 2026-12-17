# 邊界決定：側欄與寫作模式、指令面板、筆記匯出等介面決定的原文（歷史）

> 狀態：歷史紀錄（寫於 2026-09-15；現行規則見 [decisions-ui.md](decisions-ui.md)）

這是 `decisions-ui.md` 在 2026-11-17 改寫前的全文，一字未改，只搬了位置：比較過的設計草圖、當時的理由、分批進度、已被取代或已移除的做法
（例如頂欄「三段對齊三欄」、上一頁／下一頁按鈕、`hideWhenSingle`、`useContainerWide`、`STORED_VIEW_LAYOUTS`、`onToggleFocus`、
手機分頁名 ⌄ 的 sheet 與「內容 ⌄」按鈕、「⋯ 只留四件事」）都在這裡。現在成立的規則已重寫、逐項對過程式，放在 [decisions-ui.md](decisions-ui.md)；
兩邊不一致時以現行檔與程式為準，不要照這份做。


何時讀：改側欄收合、寫作模式、指令面板或筆記匯出／剪貼簿之前。
原文自 2026-10-22 之前的 AGENTS.md 逐字搬入，只調整相對連結與標題層級。

## 第二十三批：側欄收合與寫作模式（2026-09-15）

- **顯示偏好不決定手機頁面可見性。** 桌面收合只作用於 901px 以上，並真正釋放左右欄；
  手機列表／編輯／資訊由既有手機導覽決定。偏好讀寫失敗保留當次顯示狀態，不阻止開啟筆記。
- **收起側欄與暫時寫作是不同意圖。** 比較合併成一個持久模式與保留兩個明確入口後，選擇後者，
  避免每次恢復桌面偏好都要求全螢幕。頂欄改稱「收起／顯示側欄」；編輯器的「寫作模式」
  不持久化。`useZenMode()` 擁有頁面 class、可選全螢幕及退出生命週期，元件只呼叫 toggle。
- **退出須還原自己取得的畫面狀態。** 按鈕、Escape、瀏覽器退出與 unmount 都恢復導覽；
  全螢幕拒絕仍可寫作，不能退出其他宿主已開啟的全螢幕。晚到的進入結果須服從目前退出意圖。
  這是筆記寫作模式契約；PDF 的「放大」改由 `useExpandedPane` 擁有（app 內放大、每篇記住、瀏覽器全螢幕對整頁）。
- **閱讀空間與出口一起驗證。** 寫作模式使用單一筆記欄、正文區捲動及持續可見的工具列；
  手機退出按鈕至少 44px，480px 以下收起字數統計，保留編輯／預覽。長文驗證要實際到達最後一段，
  不能只量測容器高度。
- **測試明確宣告政策前置條件。** composition 的正向 viewer 案例明確設定隔離 fixture 的 task policy；
  migrations 預設 task 要求 editor，不能靠其他測試先清掉 schema 來通過。正式預設政策不變。

本批證據與未完成項目見 [寫作模式與回歸補驗](../archive/focus-mode-audit-2026-09-15.md)。

## 第三十九批：指令面板搜尋與操作結果（2026-09-17）

- **查詢擁有自己的結果與失敗。** 比較僅在effect清空與每次開啟／query／retry有獨立身分後，選擇後者。
  渲染只使用目前請求結果，取消與晚到回應守衛並用；A→B→A不能復活舊回應。
  失敗保留查詢並明確重試，不能變成「沒有結果」或建立同名筆記的依據。
- **指令完成後才清空搜尋輸入。** 比較強制所有回呼丟錯與沿用既有createNode的拒絕結果後，
  選擇PaletteAction可回Promise，false表示領域已拒絕並回饋、面板保留查詢。
  共用錯誤仍由reportWriteFailure去重；同步導覽／開表單不額外延後，避免焦點交接錯亂。
  這不代表舊模板／特殊建立內部吞掉的錯誤已解決；未接callback也不能被視為已實作功能。
- **操作順序以畫面呈現為準。** 分組後的方向鍵、原生button啟動、焦點返回與手機關閉共用同一面板。
  Enter啟動前消耗預設行為，避免回到入口焦點後再次開啟；可用條件讀目前context，不捕捉啟動時快照。
  新增筆記共用現有快速捕捉入口，不再指向隱藏的白板側欄。

正常／拒絕實測、回歸與未完成的業務指令見
[指令面板盤點](../archive/command-palette-audit-2026-09-17.md)。

## 第四十批：筆記匯出與剪貼簿（2026-09-17）

- **匯出不隱含保存。** 比較每個入口先保存再GET與共用文字快照後，選擇
  `useNoteExport().exportNote(format)`／`copyMarkdown()`；空字串仍是有效草稿。
  文件編輯器可見時使用其自有草稿，其他檢視使用節點正文；slim必須補讀成功，不能匯成空文。
  等待期間的切換／撤權gate取消晚到輸出，新輸入不改變已捕捉快照或被覆寫。
- **排版與保存各自擁有責任。** `POST /nodes/:id/export-preview` 是目前可讀筆記的唯讀轉換，
  沿用既有renderer／主題／安全過濾，沒有筆記寫入、發布或離線重播；GET舊匯出保留。
  前後端須一起套用。舊後端不支援時明確失敗，不回退成下載舊正文；這批尚缺真實HTML／PDF成功輸出。
- **輸出結果須如實。** 剪貼簿接受後才顯示已複製；失敗保留選單／query並提供Markdown下載。
  PDF是瀏覽器「列印／另存」，呼叫print不等於已存檔；失敗關閉自己開的空視窗。
  媒體仍是引用，單篇文字匯出不能宣稱完整離線備份。選單與手機布局使用同一完成契約。
- **單篇Markdown＝zip裡那篇（D52，2026-10-17）。** 下載與複製都送 `export-preview`
  `format: "markdown"`，由後端 `exportedSingleNoteFile` 套 zip 的同一規則（標題、tags、
  目前屬性、筆記連結）；唯一差別是媒體：zip 指向 `./attachments/`，單檔沒有附件夾，
  前端改成原伺服器的絕對網址（同HTML匯出）。不再有離線下載原文；複製用待定的
  ClipboardItem 在手勢內開始寫入。

## 嵌入編輯面板（2026-10-23）

- **點嵌入不再變回原始碼。** 編輯器裡 `![[筆記#^id]]`／`#標題`／整篇嵌入，點哪一行都開啟「編輯：<筆記標題>」
  面板（手機底部面板、桌面側邊面板，`components/EmbedEditSheet.tsx`），編輯來源筆記中該嵌入顯示的範圍
  （`@onden/markdown` `embedEditable`：段落、含子項的清單項、標題區段、整篇）；`^id` 保留，
  拆段時留在第一段。繪圖嵌入點圖開啟繪圖，同樣不顯示原始碼。
- **保存沿用白板卡片的路徑。** `useCardDraft` ＋ `drafts.saveBody`（以開啟時的全文為三方合併 base，離線佇列照舊）；
  來源就是目前開著的筆記時走 `drafts.editText` 進該筆記草稿。關閉時等保存結果，被拒絕就留在面板並保留輸入。
- **顯示 `![[…]]` 一律是明確動作：** 方向鍵進該行、點嵌入下方的細條（行尾）、手機長按，或面板內
  「編輯嵌入語法」。來源不可編輯時面板唯讀並說明原因；讀不到／找不到顯示「無法存取的內容」／
  「找不到這個段落」，不帶來源標題。
- **尚未做：** ↗ 只開來源筆記，還不能捲到該段（跨筆記導覽目前沒有 block 定位）；預覽模式的嵌入維持唯讀。

設計比較、真實Markdown證據與未完成的後端／列印驗證見
[筆記匯出盤點](../archive/note-export-audit-2026-09-17.md)。

## 手機筆記首頁：標籤分頁（2026-10-23）

擁有者決定（手機）：分頁為「標籤 | 筆記」，預設「筆記」，上次選的分頁依裝置記住
（`PREFS.sidebarPane`，只在手機寬度還原與寫入）。原本第三個分頁（待審）2026-10-30 起拿掉：等你決定的事
只在兩處——筆記最上面的「有 N 處等你決定」（`NoteDecisions`），和收件匣頁最上方的「等你決定」
（`modules/capture/DecideSection`）；兩處共用 `hooks/DecisionsContext` 的同一份資料與既有的決定元件／寫入。

- 標籤分頁（`SidebarTagTree`）只列標籤階層：▸ 只展開子標籤、不列筆記，右側為直接套用數
  （`directTagUsage`），點名稱開標籤頁。維持「你的標籤」與預設收合的「來自模組」，＋建立沿用
  `useNewTag`（與桌面標籤區塊共用）。標籤列用 `--muted`（淺色 4.82:1、深色 6.46:1，皆過 4.5:1），
  比筆記標題淡一階並加 `#`。
- 手機筆記分頁不再有「# 標籤」chips；筆記樹本來就排除標籤節點，另有測試固定。
- 預設底部導覽列只釘「任務」（`DEFAULT_PHONE_PINS`）；標籤仍可在導覽列設定釘選，
  已儲存的釘選不變。
- 桌面不動：它沒有分頁，標籤 chips 區塊在筆記樹下方，e2e 與使用習慣都依賴它；換成樹
  需要另外決定捲動範圍與高度。

### 手機只留一份標籤清單（2026-10-23，業主決定）

手機曾有兩份標籤清單：底部列釘選的「全部標籤」頁，與筆記首頁的「標籤」分頁。決定留分頁
（標籤與筆記同在一個瀏覽清單，Apple Notes／Bear 的做法）。

- 「標籤」目的地（底部列、更多、指令面板、網址、標籤頁的「全部標籤」連結）在手機一律進筆記首頁並選「標籤」分頁：
  由 `useUiMode` 的 `setMode("tags")` 單一入口轉向，不在各入口補分支。已釘選的標籤槽位仍可釘，點下去落在分頁；
  分頁顯示時亮的是「標籤」而不是「筆記」（`NavLocation.tagsTab`）。桌面的 `TagsOverview` 不變。
- 列：色點＋淡色 #名稱＋直接筆記數。沒有子標籤的清單不留展開欄（`sb-tagtree-list-flat`），名稱與標題對齊。
- 順序（每一層同規則，`pinnedThenUsed`）：釘選的在最前（依釘選順序）→ 其餘依筆記數多到少 → 同數依名稱。
  釘選沿用 `usePinnedTagViews`（`PREFS.pinnedTagViews`，帳號範圍，既有資料不用遷移）；它存在本機、依帳號分區，
  不是跨裝置同步。釘選只在同一層內排前：子標籤被釘選也不會跳到最上層。
- 長按／右鍵（`useLongPress` 的 contextmenu 路徑）開選單：釘選到最上面／取消釘選、重新命名、刪除。
  重新命名用側欄既有的就地改名（`nodeActions.rename`）；刪除用從 `SchemaLens` 抽出的 `TagDeleteConfirm`
  （先讀影響報告、確認後才刪，標籤頁與清單共用同一份）。重新命名與刪除只給擁有者，系統標籤不能刪。
  非手勢路徑：標籤頁自己的釘選按鈕與「標籤動作」選單，重新命名用標題。
  `useLongPress` 的 `fired` 現在在任何按鍵按下時重設，連續兩次右鍵才都會開選單。
- 篩選框只在自己的標籤多於 12 個（`TAG_FILTER_THRESHOLD`）時出現；＋新增標籤維持標題列唯一的＋。
- 「整理：N 個標籤來自已移除的模組」搬到 設定 › 模組（`RemovedModuleTags`，擁有者、N>0 才出現，
  檢視流程不變，點標籤會關閉設定並開該標籤）；桌面「全部標籤」頁的整理列不再列這一項（其餘未用標籤、
  名稱相近、沒用到的模組仍在）。

### 桌面側欄：筆記樹在上、可收合的「標籤」區在下（2026-10-23，業主決定）

標籤與筆記都是節點：一個入口、兩側。手機維持「標籤｜筆記」分頁；桌面沒有標籤分頁，
側欄是筆記樹加上它下方可收合的「標籤」區（Bear／Apple Notes／UpNote 的做法）。上一節「桌面不動」作廢。

- **同一個元件**：`SidebarTagTree` 同時是手機的標籤分頁（`placement="tab"`）與桌面的區塊（`placement="section"`，
  標頭「▸ 標籤 ＋」收合，開或關記在本機 `PREFS.sidebarTagsOpen`，預設展開）。列、選單、排序、隱藏行都在這一份；
  只有標頭不同。晶片列 `SidebarTagPanel` 與它的 CSS 已刪除（`useNewTag`／`NewTagField` 搬到 `NewTagField.tsx`）。
- **標籤不是導覽目的地**：桌面頂欄、手機底部列與「更多」都沒有「標籤」；`lib/navLayout` 的 `PHONE_EXCLUDED` 已不需要
  （候選裡沒有 `tags`，`resolveNavLayout` 本來就丟掉未知 id，舊的已存版面自然去掉它）。`mode`／`?view=tags`
  不再存在（舊連結走一般的「未知 view」回退）。指令面板「前往標籤」與標籤頁麵包屑的「全部標籤」改呼叫
  `useUiMode().showTags()`：回筆記首頁、手機切到標籤分頁、並請側欄標籤區展開並聚焦（`focusSidebarTags`／
  `consumeSidebarTagsFocus`，與搜尋框聚焦同型）。`TagsOverview` 頁已刪；「整理」三項（沒在用的標籤、名稱相近、
  沒用到的模組）搬到 設定 › 模組 的 `TagTidy`，在 `RemovedModuleTags` 旁。
- **點與選單**：點名稱＝在主區開標籤頁並亮該列（`aria-current`），不篩選筆記樹；▸ 只展開／收合子標籤。右鍵或
  長按開選單：釘選到最上面／取消釘選、從側欄隱藏／在側欄顯示、重新命名、刪除（重用 `TagDeleteConfirm`）。
  釘選與隱藏人人可用（是自己的檢視選擇），重新命名與刪除只給擁有者。
- **隱藏只是不列在側欄**：標籤照常運作。隱藏一個標籤也把它的子標籤一起收起（避免隱藏的資料夾下還有孤兒列）。
  最後一行安靜的「還有 N 個隱藏的標籤」展開後把它們以淡色列回來，選單變「在側欄顯示」。這與標籤自己的
  「隱藏標籤」（擁有者、全工作區、D104、`tag.hidden`）是兩件事：後者的標籤也算進這一行，展開後選單給擁有者
  「取消隱藏標籤」——原本「全部標籤」頁的「已隱藏」入口就此併進來。
- **釘選與隱藏跟著帳號**：偏好鍵 `sidebarTags`（`{ pinned, hidden }`，後端 `services/actorPrefs.ts` 的 schema），
  手機與桌面共用，跨裝置同步。同步機制抽成 `lib/syncedPrefStore.ts`（`createSyncedPrefStore`／`useSyncedPref`），
  導覽列版面 `navLayoutStore` 與 `sidebarTagsStore` 都建在它上面：本機副本立即生效、`dirty` 離線補送、
  有未送出的編輯時本機勝出、沒有時採用伺服器。舊的裝置本機釘選（`pinnedTagViews`）在伺服器已問過、帳號尚無
  清單時搬進帳號一次，之後刪除舊鍵（`useSidebarTagPrefs`）。快照欄位由 `layout` 改名 `value`。
- **拖放**：筆記樹的筆記拖到標籤列＝加上該標籤（`useSidebarDrag` 的指標拖曳多一種放置目標 `data-sb-tag-id`，
  走既有的 `tagWriter.apply`，已有該標籤、標籤節點、不可編輯者不顯示放置目標），放開後「已加上 #X」並附「復原」
  （`tagWriter.remove`）。標籤拖到另一個標籤＝移到它底下：先跳確認（`TagMoveConfirm`），確認後 `noteWriter.patch`
  改 `parent_id`——單一 parent，是「移動」不是新增第二個 parent；`canMoveTagUnder` 擋掉自己、自己的後代（循環）與
  現有的 parent，伺服器的 `assertReparent` 是最後防線。標籤的拖曳是滑鼠手勢（原生 HTML5 drag）；手機長按是選單，
  不拖標籤。
- **鍵盤**：上下鍵在側欄所有列間移動，跨過筆記樹與標籤區（`OverviewSidebar` 的 `NAV_ROWS`）；Enter 開啟（原生按鈕）；
  右鍵／左鍵在有子層的列展開／收合（標籤列、筆記群組、區塊標頭）。


## 第 41 批：＋ 開建立面板，手機工具列改成 🔍 ＋ ⋯

- **一個建立面板**：側欄 ＋ 開 `components/CreateSheet.tsx`（手機底部面板、桌面從 ＋ 彈出），分「類型」與「放在」，
  一個「建立」鈕走 `useNodeCreation.create`。類型來自 `lib/createKinds`；新增內建類型 `tag`（`named`：先在面板命名才建立，
  標籤同一個 parent 下不可同名、沒有「未命名」標籤；只有擁有者看得到）。標籤用 `tagWriter.create(name, { parentId })`，
  `POST /api/tags` 多收一個可選 `parent_id`（服務層 `createTag` 早已支援，父層種類與功能檢查沿用 `insertTagRow`）。
  建立失敗（例如同名）時面板與輸入保留。
- **「新筆記放在」只有一個值**：`lib/newNoteTarget.ts` 讀寫 `PREFS.quickCaptureTarget`，只有 ＋ 使用
  （2026-10-29 起快速捕捉不再共用，它有自己的設定，見 decisions-modules.md「捕捉」）；沒選＝＋ 放最上層。標籤的「放在」只對這次建立有效，不存。
  選位置沿用 `placementCandidates`（筆記：不含標籤；標籤：只含標籤、不含功能），列表在面板內，不再疊一層對話框。
- **手機工具列兩個分頁一致**：🔍 ＋ ⋯。⋯ 收排序（筆記四種；標籤「筆記數／名稱」，`PREFS.sidebarTagSort`）、
  全部展開／收合（標籤分頁展開的是標籤樹，功能區塊維持自己的順序）、「新筆記放在…」（只在筆記分頁）。
  標籤樹的展開狀態與排序由側欄經 `TagTabTools` 控制。桌面維持文字按鈕，只有 ＋ 改開面板。
- **標籤列「在裡面新增 ▸」**：擁有者、非功能列；開面板、類型＝標籤、放在＝該標籤。

## 第 42 批：標籤文案與帳號層級的一次性提示

- **文案只說真的會發生的事**：本文裡的 `#字` 是文字、不是標籤（T10）。整篇用標題下方「+ 標籤」；
  只標一段，在段落最後寫 `{標籤名}`（`block-nodes.md`）。編輯器打 `{` 後接名字才開標籤選單（單獨一個 `{` 不開），
  `{新名字}` 的標籤不存在時存檔會建立。側欄空狀態、巢狀標籤被拒的訊息（改指向標籤頁 ⋯ 選單的「移到另一個標籤底下」）
  和歡迎卡片都照此說法，不再叫人打 `#`。
- **一次性提示是帳號層級**：`actor_prefs` 的 `hintsSeen`（提示 id 字串陣列，≤100 個、每個 ≤64 字）。前端 `hooks/useHintOnce(id, legacy?)`
  經 `lib/hintsSeenStore` 讀寫：先記在本機（待同步）、連線後寫回；寫回時與伺服器的清單取聯集，清單只增不減，
  離線的裝置不會抹掉別台已看過的提示。帳號清單還不知道時（沒同步過、也沒有本機副本）不顯示，避免閃現已看過的提示。
- **舊的裝置旗標一次性搬遷**：`legacy` 旗標是 `"1"` 就寫進 `hintsSeen` 並刪掉舊鍵（`"0"` 只刪鍵）；未綁定帳號時只讀不刪。
  已搬：`welcome`（歡迎卡片）、`palette-prefix`（指令面板前綴提示）。`PREFS.inkPenSeen` **不是提示**：它是
  `useInkInputPrefs` 搬遷「手指是否捲動」的舊狀態，不顯示任何東西，所以沒有搬到 `hintsSeen`，保持原樣。
- **`#字 → {字}` 提示**（`hashtag-to-scope`）：使用者打完 `#字` 加空白或換行時，在旁邊出現一次
  （`lib/hashtagScopeHint`、`components/HashtagScopeHint`）；排除標題、純數字、網址錨點、行內與區塊程式碼、表格、前言。
  出現當下就算看過（按換掉、關閉、忽略都不再出現）。按鈕把 `#字` 拿掉並用 `addBlockTag` 寫到該區塊最後（`^id` 之前）；
  不自動改字、不搶焦點。

## 筆記頁右側資訊面板：功能｜標籤｜關係｜AI（分頁；2026-11-01 改版）

- **四個分頁**（`NodeInspector`）：「功能」＝這則跟 Onden 其他功能的關係（`InfoFunctions`，第一個也是預設）、
  「標籤」＝每個標籤一張卡（`InfoTagsTab`）、「關係」、「AI」。資訊欄的重點是**這則筆記跟其他功能的關係**；這則本身的資訊放在筆記上。
  預設分頁見 `lib/infoPanel.initialInfoTab`（功能有東西就開功能，沒有才落到標籤、關係、AI）；手動選的記在 `PREFS.infoPanelTab`，
  存過的舊值 `headings` 當作沒選過（`pickedInfoTab`）。
- **「功能」分頁**：上半「跟這則有關的功能」，每個一張可展開的卡（圖示、功能名稱小字、一句狀態、要人決定的數字徽章用主題色其餘灰；
  展開有細節 ≤ 3 條、一個動作、一個「跳過去」）；下半一行「還能用在這則：…」，展開每個功能一句說明與一顆按鈕。
  列的資料型別是 `NoteFunctionRow`（`modules/types.ts`）：各模組自己提供（`noteFunctionRows`、`noteCommands[].row`），面板不寫 if。
  任務的跳轉先到任務頁（任務頁還沒有「只看這則」的篩選）；白板的跳轉打開第一塊白板，沒有選中那張卡；AI 的「看第一處」捲到筆記的建議列。
- **段落改成內文右側邊緣目錄**（`NoteEdgeOutline`，3 個以上標題才出現；手機不顯示）：細線一條一個標題，滑過去或鍵盤聚焦顯示標題名，
  點了跳到那一段，捲動時標出目前段落。沿用 `lib/noteOutline` 與 `hooks/useActiveHeading`。
- **這則本身的資訊在筆記上**：⋯ 選單最上面是字數、閱讀時間，下一行小字是段落數、任務數、建立日期（`NoteStatsBlock`，開選單時才載入）；
  標題下修改時間後面接「AI 改過 N 次」（歷史版本中作者是 AI 的次數，`NoteEditedLine`），整段點了開歷史。⋯ 選單不再列模組指令
  （`NoteCommand.inNoteMenu` 已移除），只留預覽／編輯、顯示、找字、歷史、新增檢視、匯出、複製 Markdown 等怎麼看、怎麼拿出去。
- **欄位結構屬於標籤，筆記只填值**：`NodeAttributesPanel` 已拿掉自由新增列。不屬於任何標籤欄位的舊屬性只在有的時候顯示於卡片下方，
  擁有者可「變成 #X 的欄位」（同標籤頁「升級成欄位」的 `withPromotedField` ＋ `tagSchemaWriter.update`，屬性與值保留）。
- **段落跳轉**：`OverviewEditor` 依檢視（編輯／預覽）向 `lib/noteOutline.registerOutlineTarget` 登記捲動與量測；面板只讀不碰編輯器。
  純字串解析，不經 markdown 解析器、不進 localDbWorker。
- **不再常駐（2026-10-27 改）**：舊決定是 ≥ 1280px 常駐、不給開關（`inspectorPinned`）。業主要「開關在寬螢幕也有效」，
  所以拿掉 `inspectorPinned` 與 `INFO_PANEL_PINNED_QUERY`：≥ 1000px 預設開、使用者關掉就維持關（存在 `PREFS.inspectorOpen`），
  < 1000px 預設關。專注模式由既有 `body.onden-zen`／`focus-mode` CSS 一起收起。
- **每一欄的開關在它自己那一側的最上方列（2026-10-27 推翻舊決定）**：舊決定是「開關在筆記標題列、上方列只留一個版面按鈕」。
  理由：業主說標題列的資訊鈕「位置很奇怪」——它夾在「更多」旁，看起來像這篇筆記的動作，而不是版面的開關；
  VS Code、Obsidian 的做法是左側欄開關在左上、右側欄開關在右上，位置固定、不隨筆記變。現在：
  - **左**：Onden 字樣右邊是「隱藏／顯示側欄」（專注模式，`onToggleFocus`，沿用 `aria-label`／`aria-pressed`、`⌘\`）。
  - **右**：搜尋框右邊是 PanelRight 圖示鈕「資訊」（`AppTopbar` 的 `inspectorToggle`，`aria-label`「資訊」、`aria-pressed`、`⌘.`）；
    桌面與平板寬度（> 900px）出現，整頁的畫面（網站工作室、歷史等）沒有資訊欄所以沒有這顆。寬螢幕也有效。
  - **標題列**只留「⋯」（與模組的 `noteHeaderAction`，目前只有技能的「交給 AI」）。
  - **手機（≤ 900px）不變（B 版）**：資訊鈕留在標題列、同一個位置，按下去＝打開資訊畫面（`BuilderWorkspace.showInfo`），
    「‹」回該筆記內容；手機 ⋯ 裡沒有「資訊」。專注模式下按資訊鈕＝`toggleInspector`：離開專注模式並開面板
    （左側欄一併回來），不另做「只顯示資訊面板」的第三態。
  上方列右側控制項（搜尋、圖示鈕、頭像、同步點）桌面寬度一律 34px 高，圖示鈕 34×34、圖示 16px；觸控範圍靠 `.tap-target` 的 `::after`。

## 上一頁／下一頁；發布搬到資訊欄「功能」（2026-10-27）

使用者回饋：標題列「分享」沒什麼用、資訊鈕位置怪、導覽後的「‹」功能不明顯。

- **上一頁／下一頁**：上方列左側、側欄開關旁、導覽分頁**之前**一對圖示鈕「‹ ›」（`.topbar-history`），沒有可去之處時變灰（`disabled`）。
  tooltip「上一頁（Alt+←）」「下一頁（Alt+→）」，快捷鍵在 `lib/shortcuts` 的 `nav-back`／`nav-forward`：不含 `$mod`，
  所以 `matchShortcut` 在輸入框／編輯器裡不會觸發（Mac 上 Alt+← 是編輯器的「往左一個字」），輸入法組字中也不會（既有守門）；
  軌跡走完時不攔截，交給瀏覽器自己的上一頁。它取代舊的「‹」（只有上一頁、夾在導覽分頁中間、容易和麵包屑「往上一層」混淆）。
  手機不顯示這一對，照舊用筆記頂列的「‹ 返回」。
- **軌跡規則**（`useWorkspaceFocus`）：只有點連結（`followLink`／`pushNav`）才把目前的筆記推進「上一頁」堆疊；`goBack` 把目前位置
  推進「下一頁」堆疊並還原上一個（筆記＋分頁）；`goForward` 反過來。**任何新的開啟**（連結、側欄、指令面板，都經 `openNote`）清空「下一頁」，
  和瀏覽器開新頁一樣。每個堆疊上限 50。
- **發布搬到資訊欄「功能」段**：拿掉標題列的「分享／已分享」（它不能把筆記分享給人，名字誤導）。網站模組不再提供 `noteHeaderAction`，
  改提供 `noteFunctionRow`（`modules/types.ts`，`NodeInspector` 在「標籤」分頁的「功能」段畫出，只在模組已引入、筆記可編輯時）；
  `noteHeaderAction` 擴充點保留給技能模組。列的內容用白話狀態＋動作（`modules/website/PublishNoteRow.tsx`）：
  不在網站上 · 發布（＝標記）／已標記，下次發布網站時上線 · 現在發布（擁有者）／網站上是舊版本 · 更新（擁有者）／
  已在網站上 · 複製連結 · 開啟頁面／取消發布；被隱藏的筆記與不可發布的空間只說明原因（空間可再「移到可發布空間」，沿用 `usePublishMove`
  與「誰會看得到」的確認）。有尚未標記的子筆記時有「連同底下 N 篇子筆記一起發布」（連同這篇本身）。
  狀態仍讀 `GET /api/site/status/:id`、發布走 `usePublishReview`、標記寫 `_published`，後端不變。手機的資訊畫面看得到同一列。
- **標題下的空間小標籤**就是「誰看得到」的入口（`SpaceChip`，title「誰看得到這篇筆記」）：點開看到空間裡的成員，並可「換到其他空間…」
  （先說明誰會多看到／少看到）。本批沒有改它。

## 桌面上方列分三段；左右兩格開關；連結跳轉記進瀏覽器歷史（2026-10-30，業主決定）

業主：最上面一欄看起來不協調（整條橫過去沒對齊下面三欄、按鈕有的有框有的沒有、左開關其實是兩側一起收、右邊獨立的 ⚙ 與綠點）。
**取代**上面「上一頁／下一頁」的 ‹ › 按鈕與「側欄開關在左、資訊開關在右」兩處。

- **三段對齊三欄**（`AppTopbar.css`，只有 >900px）：左段寬＝側欄寬、右段寬＝資訊欄寬，只讀欄位自己的 CSS 變數
  `--onden-sidebar-width`／`--onden-inspector-width`（`lib/paneWidths`），拖曳側欄時頂列跟著動；筆記首頁資訊欄預設 300px，其他頁 300–340px。
  欄收起（側欄收起、資訊欄關閉、整頁畫面）時，那一段用 `auto` 縮到只放得下自己的東西（`app-topbar--no-sidebar`／`--no-inspector`，
  由 `BuilderWorkspace` 依實際有沒有那一欄傳 `columns`）。分段邊界**畫線**：延伸下面欄位那條 1px `--line`，
  不另畫一條——同一條線所以不會有兩條對不齊；欄收起時線也跟著不見。
- **左段只有「Onden」；中段**左「筆記 任務 日記 更多」（`AppNavigation`，放不下收進更多的量測不變）、右「搜尋… Ctrl+K」；
  **右段**頭像＋最右上角兩格開關。
- **兩格開關 [◧｜◨]**（`PaneSwitch`，56×34）：左格＝筆記列表（`.notes-sidebar-toggle`）、右格＝資訊欄（`.notes-inspector-toggle`），
  開著的那格 `aria-pressed` 並亮底色；整頁畫面兩格 `disabled`；手機不顯示。取代舊的「兩側一起收」左開關與舊的右邊資訊開關，沒有留兩套。
- **只收左側欄**：`useWorkspacePanes` 加 `sidebarCollapsed`（`PREFS.sidebarCollapsed`，同其他窗格存在本機裝置）、`sidebarVisible`、`toggleSidebar`。
  版面只多一個變數 `--onden-sidebar-track`（收起時 0px；各 grid 原本的側欄寬度變數是它的退路），側欄留在原位但隱藏。
  「兩側一起收」（`focusMode`）保留，只剩 Ctrl+\ 與指令面板；新增 `toggle-sidebar`（Ctrl+Shift+B，`$mod+b` 是編輯器粗體）。
  三個開關與「設定」都在指令面板（`useCommandPalette`）。設定原本沒有快捷鍵，這次也沒新增。
- **把手拖窄到底＝收起**（`PaneResizer`）：放開時比最小寬度再窄 `COLLAPSE_DRAG_OVERSHOOT`（48px）以上就收起那一側
  （`collapsePane` 發請求、`useWorkspacePanes` 聽並用上面的狀態），並把存起來的寬度還原成這次拖曳之前的值，再打開時回到原寬度；
  過了門檻把手線變淡、窗格變半透明（`data-collapsing`）；取消拖曳（pointercancel）不收。
- **連結跳轉記進瀏覽器歷史**：`pushNav`（`followLink`、wikilink／建立自連結等會推進軌跡的路徑都經它）先經
  `useUrlLocation.openTrailEntry` 推一筆標記的歷史，之後狀態→URL 同步把它改寫成目標筆記；
  側欄／指令面板開筆記仍是 replaceState。**一次跳轉只記一筆**：跳轉同時換頁（任務／時間軸議程項目、`openTask`、`openWikilink`）
  時，狀態→URL 同步看到剛開的軌跡項目（`trailFresh`）就 replaceState 它，不再為 view 改變多推一筆；軌跡的位置也記 view，
  上一頁回到原頁面（任務頁），不是筆記首頁。
  標記是遞增序號（`state.ondenTrail`）：popstate 由「到達的項目序號 < 離開的」判斷為上一頁、「>」為下一頁、相等不是軌跡步
  （設定視窗自己的 `history.back()` 就屬於相等），不再用「node 等於軌跡頂」猜。歷史只有 `useUrlLocation` 一個擁有者：
  軌跡步走 `followBrowserStep(步向)`，所以瀏覽器上一頁、滑鼠側鍵、Alt+←、手機的「‹」是同一件事；`goBack`／`goForward`
  在軌跡有對應歷史時用 `history.back()`／`forward()`，沒有（重新整理過）就只改狀態。
  已知限制：軌跡與歷史是兩份，中間換過頁再用 Alt+← 時只退軌跡、不退歷史。
- **收起的窗格不佔寬度**：`fitPaneWidths`／`maxPaneWidth` 以 `ShownPanes`（`usePaneWidthVars({ sidebar, inspector })`）計算，
  側欄收起時資訊欄可拉進空出的空間。Ctrl+. 與指令面板、頂列同走 `panes.toggleInspector`。
- **⚙ 與綠點收進頭像**：桌面頭像選單與手機共用同一段（同步狀態＋立即同步、設定）；同步有問題用頭像上的小標記
  （`useSyncTrouble`＋`.user-badge`，離線／等待同步／錯誤；兩邊共用）。
- **按鈕一致**：頂列控制項同高 34px、平常無外框，hover 與「正在用」（目前頁面、開著的格、展開的頭像）同一個淡底色
  `--topbar-tint`（`--onden-overlay-hover`）；搜尋鈕也不再有框。

## 移動到…：一個選位置的畫面（空間＋筆記）；建立面板「放在」收成一行（2026-10-26）

- **一個選位置的元件**：`components/PlacePicker`（搜尋在上、依空間分組、每組「最上層」在前、沒搜尋時依樹狀縮排至第 3 層、
  搜尋時平鋪並在列下用小字顯示上層標題、上限 50 列）。選項由 `lib/placeGroups` 決定（`movePlaceGroups`、`newNotePlaceGroups`、
  `tagPlaceGroup`），規則仍是 `placementCandidates`（D101）；選擇回報 `{ spaceId, parentId }`，寫什麼由呼叫者決定。
  `ParentCombobox` 只剩 `inline`、`pin`；`dialog` variant 被取代。
- **「移動到…」**（`MoveToDialog`，筆記選單的 `move`）：只提供原空間，加上「可移出原空間（`canMoveOut`）且可移入（`canMoveInto`）」的其他空間；
  離線或不能移出時只有原空間（一組、不顯示空間標題）。目前的位置標「現在的位置」、不能選。
  選同空間 → 原本換上層的寫入（`onPick`）。選別的空間（最上層或其中一篇）→ 不寫入，先進確認畫面：
  `spaceApi.previewMove` 的預覽（`MovePreviewSummary`，與 `SpaceChip` 的對話框共用），按「移動」才 `spaceApi.move`；
  成功後若目標是某篇筆記，再用同一條換上層寫入設上層（伺服器移空間時會清掉上層）；409 重新預覽，不自動重送。
- **`unparent` 拿掉**：「從上層移出」＝選擇器裡的「最上層」。選單、指令面板、快捷鍵沒有別處依賴這個動作；
  白板連線刪除按鈕的「Remove from parent」（`KnowledgeWorkspace`）是另一個字串，沒動。
- **文字**：`Move to…`（筆記選單）＝「移動到…」；`SpaceChip` 的換空間下拉改用 `Move to another space…`＝「換到其他空間…」。
- **建立面板「放在」**（`CreateSheet`）：一行按鈕「放在　<空間圖示><空間名> › <筆記或最上層>　›」（只有一個可寫空間時沒有空間名）。
  點下去用同一個選擇器（建立模式：不顯示「現在在」、目前那列打勾可再選；2026-10-29 起不再提到快速捕捉）。
  選擇器**取代**面板內容（不另開一層）：桌面的 popover 在按到外面時會關閉，從它再開 Modal 會被當成「外面」。
  標籤（`named`）沿用同一個選擇器，只有一組（標籤沒有空間）。`pickPlace` 直接打開選擇器。

## 筆記與標籤頁的視角分頁：內容｜白板｜表格…｜＋（2026-10-26；2026-11-03 改成頁面標題列）

使用者決定：表格、月曆、看板、卡片、白板都是「把這一頁換一種方式看」，放在同一個位置——標題上方那一排。
白板是看筆記的一種視角，不是特別的東西。

- **一個元件**：`components/viewTabs/ViewTabs`，筆記與標籤頁共用（`NotesWorkspace` 在 `.center-lens-bar` 放它，取代舊的 `LensStrip`，已刪）。
  它只負責列出、新增、改名、排序、刪除分頁；開著哪一頁是呼叫者的（`useWorkspaceFocus.selectTab`），一頁顯示什麼是頁面的。
- **分頁 key**：`content`（內文／標籤頁）、`canvas`（白板）、或檢視 id（`lib/viewTabs.ts`）。位置：`lens=canvas` 是白板；
  `lens=editor&tab=<檢視 id>` 是檢視分頁；都沒有就是內容。分頁切換和 lens 一樣用 `replaceState`（不灌歷史），
  瀏覽器返回由 `popstate` 依網址還原分頁（`useUrlSync`）。白板型筆記（`node_type: canvas`）的內文本身就是白板，
  它的「白板」分頁對應 editor lens，且不能移除。
- **分頁存在哪**：沿用伺服器的檢視記錄（筆記：`content_nodes.collection_views`；標籤同），順序用既有的 `pin_order`。
  白板存成 `layout: "canvas"` 的一筆（只記名稱、位置、是否隱藏；它沒有列要跑，卡片仍在白板上，`canvas_memberships`）。
  後端只放寬 `layoutSchema`（`STORED_VIEW_LAYOUTS`），`VIEW_LAYOUTS` 不變，所以不會多出檢視模組標籤。
  已經有白板內容（有卡片放在這篇上）的筆記，在還沒有記錄時就顯示「白板」分頁；第一次改名、移動或移除才寫入記錄。
  移除白板分頁＝把那筆記錄標 `layout_config.hidden`，白板版面與卡片資料不動；再從「＋」加回來＝取消隱藏。
- **分頁列＝頁面的標題列**（2026-11-03，業主看過示範後決定；取代 #1186 的 `--view-start` 對齊內文欄，以及 10/29 的「筆記新增檢視只在 ⋯ › 檢視」）。
  電腦與平板：`.center-lens-bar` 是中間欄頂端一條滿寬的列（高 48px、觸控 52px、底線與自己的底色，左邊距＝頁面 gutter），
  切分頁時位置完全不動；`--view-start` 只剩 `.view-pane`（表格等檢視分頁的內文起點）使用。理由：白板、表格是滿版的，
  分頁若對齊內文欄，平板上左邊會空一大塊；別家（Asana、Linear、ClickUp、GitHub）也是把分頁放在滿寬標題列、永遠靠左。
  - 左邊：`ViewTabs`＋「＋」；**筆記和標籤頁一樣有 ＋**（`addFromMenu` 已刪，`useNoteAddView` 與 ⋯ 裡的「檢視」區已刪，`NoteActions` 沒有 `addView`）。
    只有「內容」一個分頁的筆記，標題列仍顯示（才找得到 ＋）。重新命名／刪除／排序仍是分頁的右鍵／長按選單。
  - 右邊兩個插槽（`components/viewTabs/ViewStrip`，`useViewStripHost` 在 `NotesWorkspace`）：`tools`＝目前分頁專用的按鈕
    （白板的「顯示」與「全螢幕」，`BoardViewMenu`），`more`＝筆記的 ⋯。分頁內容用 `ViewStripEnd` 以 portal 放進去，
    所以按鈕仍由各自的元件擁有（編輯器產生的 displayRows 照舊在編輯器裡交給同一個 `WiredNoteActions`，沒有第二份選單邏輯）；
    沒有標題列時（手機、沒有分頁的頁面）`ViewStripEnd` 把內容畫在原處。內容分頁的 ⋯ 由 `OverviewEditor` 放進 `more`；其他分頁由 `NoteTabActions` 放。
    麵包屑、存檔狀態、離開寫作模式仍在編輯器頂列。資訊欄開關 ◨ 在電腦仍是 App 頂列右側那一個（`PaneSwitch`），標題列不再放第二個；手機的 Info 鈕仍在 ⋯ 旁。
  - 白板全螢幕（⤢）：隱藏 App 頂列與側欄（`--onden-sidebar-track: 0`），**標題列保留**（「顯示」與離開全螢幕在那裡）。
  - 手機（`useIsMobile`；2026-11-07 業主決定，取代 11/03 的「內容 ⌄」按鈕與抽屜）：沒有 `.center-lens-bar` 這條固定的標題列，
    但分頁仍在**標題上方**那一排：`NotesWorkspace` 在 `.notes-center-wrap` 最前面放 `.phone-view-tabs`，裡面是同一個 `ViewTabs`
    （清單、新增、改名、排序都不另寫一份）。它在頁面內容裡、不是固定的，往下捲就跟著標題離開畫面；只有「內容」一個分頁也顯示（＋ 才找得到）。
    分頁多時左右滑動（`overscroll-behavior-x: contain`，不觸發整頁返回手勢），打開的分頁捲進畫面，＋ 接在最後。
    長按分頁開選單（改名、刪除、移動…）沿用 `lib/touchHold`：手指先動超過 slop 是滑動、不開選單；停住 300ms 才抬起分頁、不再滑動。
    ⊟ ⋯ 仍在筆記頂列（`NotesMobileTabs`），不搬進這排，頂列因此只有 ‹ 與筆記位置（`PhoneNoteLocation` 變寬）。
  - **例外：手機全螢幕白板**（永遠全螢幕、左上 ‹、標題 ⌄、右上「顯示」，#1264）沒有標題可放在下面，保留 `BoardPhoneNav` 的標題抽屜
    （`ViewTabs`＋「＋ 新增視角」＋ ⊟ ⋯）；那是唯一的手機分頁抽屜。
  - 沒動：白板底部工具列的 ⋯（排列、匯出、匯入…）；視角的資料與後端。
  - **白板上的分頁屬於這張白板的筆記或標籤**（2026-11-15）：點空白處（清掉選取）、選一張卡片、加群組都不改變分頁。
    `useWorkspaceFocus` 的 `pageNode`／`pageTag` 是唯一的「頁面是誰」：開著白板時是白板的主人，其餘就是選取的筆記或標籤；
    `useViewOwner`、分頁列、手機白板的標題抽屜與 ⋯ 都吃它，`selectTab` 也對它動作（選著卡片時按「內容」會回到主人，而不是卡片）。
    側欄資訊欄仍跟著選取的卡片。
  以下「＋」的列法適用於所有頁面的 ＋：
- **「＋」只列「設定 › 功能」開著的檢視**（`useModuleFilter`；白板看 `useCanvasImported`），白板在頁面已有分頁時不再列。
  看板／月曆缺欄位時不出現灰掉的按鈕：選了之後面板用白話說明要加什麼欄位（標籤頁另有「編輯欄位」直接打開欄位設定；
  筆記說明要替子筆記加有該欄位的標籤）；月曆沒有日期欄位時說明可以用「建立時間」「最後編輯日期」，仍可新增。
- **右鍵／長按選單**（`Menu`）：重新命名、往左移、往右移、刪除；也能拖曳排序（桌面）。繼承自父標籤的分頁（標「經由 #X」）唯讀。
  沒有編輯權的人看得到分頁，但沒有「＋」（標籤頁）與選單。刪除檢視需確認，且只在確認後才離開該分頁。
- **每篇筆記記住上次停在哪**：`PREFS.noteViewTabs`（帳號分區，節點 id → `canvas`／檢視 id；沒有＝內容；取代只記標籤頁的 `tagViewTabs`）。
  從側欄開筆記回到記住的分頁；點目前已開的那篇、或跟隨連結（`followLink`）一律顯示內文。記住的檢視已不存在時退回內容。
- **非內容分頁用整個筆記區的寬度**（`OwnerViewPane`＝標題＋`CollectionView`）；`CollectionView` 現在只畫「一個檢視」
  （取代舊的分頁籤／「全部 ▾」／新增檢視），檢視的篩選、版面、欄位選項在它自己的「檢視選項」。檢視清單由 `lib/ownerViews` 共用，
  分頁列與面板看到同一份。
- **筆記下方「子筆記」**只剩簡單清單（`SubNotesList`），沒有檢視選單；標題可折疊，記成全筆記共用的 `PREFS.noteSubNotesFolded`。
- **標籤頁的「內容」＝現有標籤頁的主內容**：標題、功能、說明、欄位入口與成員清單（原本的「全部」）。標籤的檢視分頁取代
  原本成員區裡的分頁籤。檢視模組標籤（#月曆…）的頁面只彙整使用它的標籤，沒有分頁列。
- **手機**：見上，分頁名 ⌄ 的 sheet（2026-11-03 取代橫向捲動的分頁列）；觸控目標 ≥ 44px。
- **內部名稱不外露**：月曆的日期欄位顯示「建立時間」「最後編輯日期」，看板標題也走 `fieldDisplayName`。

## 筆記標題列 ⋯ 選單精簡：手機底部選單、功能搬進資訊欄（2026-10-27）

使用者看過 #836 的「更多 ›」收納版仍覺得擠：要「拿掉」，不是收起來。

- **⋯ 只留整篇筆記的四件事**：這篇筆記的歷史、複製一份、匯出為 ›（複製 Markdown、Markdown 檔、HTML、列印／存成 PDF）、刪除。
  顯示哪幾個由 `lib/data/noteActionList` 的 `NOTE_HEADER_ACTIONS` 決定；`noteActionList` 仍是「哪些動作成立」的唯一來源，
  標題列只是挑其中幾個（旁邊有守門測試：清單裡仍有被拿掉的動作）。「更多 ›」子選單、「顏色」收合列與對應 CSS 已刪。
- **手機 ⋯ ＝底部選單**（`ui/Menu` 的 `sheet`：把手、背景變暗、從底部滑上來；Esc、點外面、方向鍵與桌面相同）：
  一排等寬 4 格（找字、預覽／編輯、歷史、匯出；PDF、手寫沒有預覽就不顯示那格；匯出點了在選單內展開），
  下面圓角區塊只有「複製一份」，最後獨立紅色「刪除」。沒有「更多動作」標題與 ✕。桌面維持右上彈出選單，無標題。
  用哪一種由 `useIsMobile()`（≤900px）決定，內容共用同一組匯出列。
- **拿掉的動作去哪裡**（原先只有部分在那兩處，這批補齊，測試在 `test/noteMenuSlim.test.tsx`）：
  釘選、設定顏色 → 側欄右鍵／長按選單（筆記）與 ⌘K（`a-pin-note`、`a-set-color`；寫入走 `lib/data/noteMarkActions`，
  標題列、側欄、⌘K 共用，不各自組屬性寫入）；重新命名 → 側欄右鍵選單（標題直接點改）；
  依標題拆分、合併子筆記、把待辦送到任務 → **整個拿掉**（業主 2026-10-27：整篇一次改太粗，之後改成段落選單的單段操作；勾選框加 `{task}` 本來就是任務，`lib/noteSplit.ts`、`checklistTasks.ts`、`noteStructure` 的 split／merge 一併刪除）；圖片 → 內文 `/`（已有「圖片、音訊或影片」）；
  寫作模式（手機）→ ⌘K（`a-writing-mode`；桌面編輯器工具列的入口不動）。
- **模組的筆記指令離開 ⋯**：資訊欄「標籤」分頁最下面的「功能」（`InfoFunctions`、`hooks/useNoteFunctions`）只列 `available` 為真的模組指令，
  每列＝圖示、一句關於這篇筆記的話、右邊按鈕；沒有就整段不顯示；看板卡片（`noHeadings`）不顯示。文字由模組的 `NoteCommand.row` 提供
  （「底下有 12 張卡片 · 複習」、「內文有 3 組問答 · 做成卡片」、「引用了 2 篇論文 · 匯出參考文獻」）。
  「複習這篇筆記底下的卡片」現在要底下真的有卡片才成立：`modules/review/cardsUnder` 從已載入的筆記一次掃過算出每篇的卡片數，
  只在筆記或標籤集合換掉時重算。
- **插入引用 → `/` 選單**：`FrontendModule.slashInserts`（一個模組可給多項）；`MarkdownEditor` 的 `moduleInserts` 由 `OverviewEditor` 依已匯入模組組出，
  選了先移除 `/` 再執行，落在原本的游標處。**新增技能不放 ＋ 新增面板**（`createEntry` 維持單一項，與 main 相同；新增面板的整理由 `fix/create-sheet-slim` 處理）：
  「新增技能」是沒有 `row` 的筆記指令，只在 ⌘K，不列在資訊欄「功能」；「匯入 SKILL.md」留在 ⌘K 與「技能」標籤頁。
- **手機標題列空間**：資訊鈕、⋯（與模組的分享鈕）同樣 32px 外觀、44px 觸控範圍；分頁列右側留白由 84px 加到 120px。

## 網站編輯器：最外層直接放內容，版面要排版時才加（2026-10-26）

使用者回饋「筆記在堆疊裡很反直覺」。照 Puck 官方 demo 的用法：最外層是一條清單，任何區塊都能放；版面（`stack`、`sidebar`…）是可選的區塊，用 slot 裝子區塊。

- **規則**：巢狀規則只有 `allowedAt(place, type)` 一處（`@onden/site` registry）；`TOP_ALLOW` 加入內容類型，`validateDesign` 與 `designModel` 都呼叫它，不各寫一份。內容可在最外層；其餘巢狀規則不變（版面裡放內容與內層零件、內層零件只放內容、最外層內容沒有 slot）。
  不再自動包 stack（拿掉 `normalizeTopLevel`、`TOP_CONTENT` 與 `validateDesign` 裡對應的一段）。Puck 的 `allow` 表達不了的深度規則仍由 `Bridge`＋`nestingViolation` 還原。
- **發布結果不變**：`@onden/site` 的 `withImplicitStacks` 在畫的時候（`SiteFrames`、編輯器預覽、`PublishedHomePreview`、手機預覽）把每個最外層內容
  當成包在一個預設 `stack` 裡；它**各自**包一個，不把連續的一串併成一個 stack——併起來會讓間距變成 slot 的 gap，和舊版「各自包」的 HTML 不同。
  `render.test.tsx` 比對「平放」與「各自包預設 stack」的 HTML 完全相同。實際存的資料不含這層。
- **舊資料**：不寫 migration，也不在編輯器讀入時改寫。已經被包進堆疊的首頁照原樣顯示與保存（那個 `stack` 就是使用者的一個版面，可繼續編輯或自己拆開）；
  只有新放在最外層的內容才是平放。後端不動資料。
- **編輯器外觀**：空的版面（Puck 的空 dropzone）改成一行淡淡的「把區塊拖進來」，高度 44px 仍可放進去；最外層內容在畫布上補同樣的上下留白，與發布後一致。
  最外層內容沒有上一層，Puck 不再顯示「選取上一層」；版面裡的內容才有。
- **手機版**：以最外層區塊為單位的列，最外層內容就是一列（可上移、下移、換筆記／標籤檢視、刪除）；插入仍是區塊範本。
- **建議**：「後面的收成一組」現在也接受最外層內容（連同只含內容的內層零件）收進一個 stack。
- 部署：`@onden/site` 前後端共用，前端與後端要一起部署（後端的 `validateDesign` 要接受新形）。

## 桌面段落把手（2026-10-27）

- **桌面的「這一段」入口＝滑鼠旁的一個把手，選單是手機 ¶ 的同一份。** 滑鼠在寬螢幕上移到段落、標題或清單項目時，
  編輯區文字左邊外側出現一個淡淡的 ⋮⋮（`components/ParagraphHandle.tsx`）；點了開 `ParagraphMenu` 的選單
  （加標籤、交給 AI、複製段落連結、這段的歷史、搬成子筆記、轉任務、展開回內文——2026-11-01 起與工具列同一份動作清單，見文末「段落工具」）。
  `ParagraphMenu` 以 `entry: "handle"` 重用同一個 Entry，差別只有觸發鈕與「先把游標放進把手的那一段」
  （選單之後的寫入都以游標所在段落為準）。
- **只有一個把手、不佔版面。** 絕對定位在 `.md-editor-wrap` 內、文字左緣之外，位置由滑鼠所在行算出；
  不隨每段建 DOM、不改編輯區寬度、不聽捲動事件（捲動時它跟著頁面走，下一次滑鼠移動才重算）。
  滑鼠停在同一行 60ms 後才查那一段（查段落要解析整篇），打字時把手消失，滑鼠再動才回來；選單開著時把手固定，關閉後消失。
  程式碼區塊、表格、frontmatter、空行沒有段落（`paragraphStartAt` 回 `null`），不顯示。
- **觸控與手機不顯示**（`useIsMobile`／`pointer: coarse`），仍用格式列 ¶。**唯讀筆記**只提供讀取類項目
  （目前只有「這段的歷史」）；沒有可提供的項目就不顯示把手。選單內的寫入類項目由 `readOnly` 在選單處統一濾掉，不靠呼叫者各自少給。
- **鍵盤：`Alt+P`（快捷鍵 `paragraph-menu`，編輯器群組）。** 游標在段落裡時開同一份選單；不是 `$mod` 組合，
  所以只在編輯器內有效（`matchShortcut` 對可編輯欄位的規則不變），可在「設定 › 鍵盤快速鍵」改。游標不在段落（程式碼等）時什麼都不做。
- **「已複製區塊連結」提示**（`useCopyBlockLink`）改成英文與繁中同一個意思：已複製、也存進「最近存的段落」，
  在任何地方打 `((` 就能引用；英文 key 與繁中一併換成新句。

## 空間與成員：左右兩欄連動，手機兩層（2026-10-27，業主決定）

設定 › 空間與成員（`settings/spacesAndMembers/`）以前一打開是三段說明、圖例框、兩個分頁和每張空間卡一組勾選框，使用者看不懂。
新版參考 Notion 的空間設定與 Google 雲端硬碟的分享視窗：**最上面一句白話說誰看得到、每個人一個權限選單、說明放在選單裡。**

- **兩份清單互相連動。** 左「空間」、右「成員」（人與 AI 角色都在，AI 頭像是虛線框）。選一個空間 → 右欄標題變「誰在「X」」，
  在裡面的人右邊是權限選單（`PermissionControl`：可編輯／只能看／移出這個空間，每項附一句後果），不在的人列在「不在這裡」之下、變淡，右邊「加入」
  （人預設可編輯、AI 預設只能看）。選一個人 → 左欄每個空間右邊變成他的權限選單，不在的空間寫「看不到」＋「加入」；
  再點同一個人回到看空間。自己的空間不能加人（分隔改寫「這是你自己的空間，不能加人」、不顯示加入）；擁有者固定顯示「擁有者」。
- **最上面一句**（`sentences.ts`）：自己的空間「只有你看得到，邀請的人也看不到」；共用但只有你「目前只有你，加人之後他們才看得到」
  （不再出現「所有成員：只有你」）；其他「你和 … 看得到這裡的筆記」；選人時「小明：在 2 個空間」。
- **空間的設定在左欄清單下面**：「「X」裡的筆記」三個開關（可以發布到網站／AI 可以讀／包含在備份，各有一句白話），
  更多設定、改名、刪除空間…（沿用 `SpaceDeleteDialog`）。**人的設定在右欄那個人底下**（只屬於工作區層級的東西）：
  移出工作區…（確認）、擁有者的轉移擁有權、等待中的邀請連結、AI 角色的怎麼運作／暫停／金鑰（`AiRoleDetail`、`HelperKeys`、`HelperMention`）。
  邀請成員與加 AI 角色是右欄最後一列「＋ 邀請成員或加入 AI」開的選單，表單照舊（`AddMemberForm`、`AddAiRoleWizard`）。
- **寬版兩欄、窄版兩層。** 以設定右側內容區的寬度判斷（≥ 760px，`useContainerWide`；不是視窗寬度）。窄版第一層＝空間清單＋成員清單，
  點空間進空間頁（‹ 返回、那一句、誰在這裡＋權限選單、＋ 加人或 AI、三個開關、改名／刪除）、點人進人頁（他在的空間＋權限選單、
  不在的空間＋加入、移出工作區／AI 設定）。同一組 `SpaceList`／`PeopleList` 元件，只差誰組合它們。
  桌面設定視窗每一頁同樣大（寬 `min(1080px, 95vw)`、高 `min(720px, 90vh)`，長頁在內容區裡捲動），
  不再為這一頁加寬（舊的 `settings-modal--wide` 已刪）；守門 `settingsPageSize.guard.test.ts`。
- **改權限、加入、移出立刻生效並給「復原」提示**（`changeStanding`；復原是依目前權限執行的新操作，不再提供下一次復原）；
  刪除空間、移出工作區維持確認。不再有「套用」前的確認列。
- **從筆記的空間標籤或移動進來**（`openSpacesAndMembers(spaceId)`）＝選取那個空間，不再是「只顯示這個空間」的篩選。
- **共用元件的連帶修正**：`Menu`／`Popover` 在 Modal 裡（設定視窗就是 Modal）原本渲染在 `<body>`，被 top layer 的 `<dialog>` 蓋住、按不到；
  現在渲染進最上層 Modal（`floatingHost`）。`ToastStack` 同理，Modal 開著時提示（含「復原」）放進該 Modal。測試：`overModal.test.tsx`。
- 用字不露技術細節：不寫 git／GitHub／金鑰／id（金鑰管理本身仍在 AI 角色的細節裡）。

## 筆記標題區：頂列＋標題＋一行灰字（2026-10-27）

使用者說標題附近有點擠：檢視分頁、麵包屑、標題＋按鈕、小標籤列、標籤列、「插入檔案／顯示」共六層。
參考 Notion、Obsidian、Apple Notes、Bear，改成「筆記頂列 → 標題 → 一行灰字 → 內文」。⋯ 的形狀沿用 #836，只多一項。

- **筆記頂列**（`.note-topbar`，筆記區最上方，不是全域的 AppTopbar；高約 34px）：左邊 `NoteBreadcrumb` 只放上層筆記
  （自己的標題就在下面，不再重複；超過 3 層中間收成「…」可點開），後面是「移到…」——安靜的文字鈕，滑鼠移到頂列或鍵盤焦點進來才明顯
  （手機與觸控沒有 hover，一直顯示）；右邊是模組鈕、⋯、「離開寫作模式」（寫作模式中其他東西都收起，只有這個與 ⋯ 留著，Esc 照舊），
  以及只在出錯時出現的存檔提示。標題旁不再有任何按鈕。
- **標題下一行灰字**（`NoteMetaLine`，取代 `NoteTagsBlock`）：「🔒 只有我 · 11 天前修改 · #標籤 #標籤 ＋」。空間小標籤、唯讀、AI／RSS 來源、
  修改時間（點了開歷史）照舊；標籤用 `TitleTagRow` 排在同一行：點標籤開它的欄位卡（卡片在灰字行下面展開，卡片裡有連到標籤頁的連結），
  移除的 ✕ 只在滑鼠移到該標籤、鍵盤焦點進來或卡片展開時出現，＋ 找或建標籤。沒有標籤時，桌面的「＋ 標籤」只在滑鼠移到標題區或焦點進來時出現
  （不佔位置、不讓內文跳動）；手機與觸控永遠顯示淡淡的 ＋。字數與閱讀時間在筆記 ⋯ 選單最上面（2026-11-01 由資訊欄底部搬來；`InfoNoteFooter` 已刪），標題區不顯示。
  `FeaturedFields`／`InlineProps` 維持有值才出現。
- **檢視分頁列**：筆記只有「內容」一個檢視時不顯示（`ViewTabs` 的 `hideWhenSingle`；標籤頁照舊一直顯示）；有兩個以上照舊出現、含自己的 ＋。
  要新增檢視：⋯ 的「檢視」區直接列出可加的種類（白板若可加、表格、月曆、看板、卡片），桌面與手機同一份；按表格、白板當場建立並切過去，
  月曆、看板、卡片先在原處（手機同一張底部面板、桌面同一個位置）換成 `LayoutChooser` 的選欄位步驟，選完才建立。清單與建立只有一份：
  `viewTabs/useAddView.ts` 的 `useAddView`，分頁列 ＋ 的 `AddViewPanel` 用它（`NoteActions` 現在不直接用），不再有跨元件的請求事件。
- **拿掉「插入檔案／顯示」那一列**：「插入檔案」不進 ⋯——`/` 選單的「圖片、音訊或影片」本來就有（與拖放、貼上同一條上傳路徑），手機格式列的插入照舊
  （桌面滑鼠環境的這顆按鈕本來就藏起來）；「顯示」收成桌面 ⋯ 的一項「顯示…」子選單（`NOTE_HEADER_ACTIONS` 加 `display`，其他項目順序與分組不動）：
  寬版、寫作模式（2026-11-02 起：編輯｜並排｜預覽 改成 ⋯ 旁的三顆圖示，見「視角＋並排」）。PDF、手寫沒有寬版與這三顆。列的清單由 `OverviewEditor` 依這篇筆記組出（`NoteDisplayRow`），
  `NoteActions` 只負責畫；手機 ⋯ 完全不變。其他入口（側欄選單、⌘K）不列「顯示…」。上傳進度提示照舊在內文上方。
- **間距**：標題上方空白縮到頂列 34px；內文第一行在 1280×800（開資訊欄）從 y=310 上移到 y=188（測試頁量測，見 PR）。

## 檢視一律可用（`fix/views-always-on`，業主 2026-10-28）

業主：檢視＝內建，功能＝要引入的函式庫。檢視（表格、看板、月曆、圖庫，所有 `view` 模組）不帶資料、只換排列方式，
開關沒有意義，還讓人得先離開筆記去設定。要不要用某種檢視，由使用者在分頁列的「＋」自己選。

- **程式上檢視仍是模組**（註冊表、`mod.view` 契約、懶載入都不變），只是不參與「引入／關閉」：
  前端 `moduleFilterFor` 對 view 模組一律回 true（`moduleStatusFor`、`importedModules` 等讀同一個 filter，不另寫例外）；
  後端 `registerLibraryModule(..., { alwaysOn })`（由 `viewLayout` 推得）讓 `moduleOn` 回 true，所以 `workspaceHasModule`、
  `assertLayoutImported`、寫入閘門與 wire 的 `modules` 都一致；`setModuleImported` 對這些模組的「關閉」回 400。
- **介面**：`AddViewPanel` 列出所有內建檢視；`CollectionView` 不再有「已關閉」狀態（找不到 layout 的保底「不支援的版面」仍在）；
  設定 › 功能 用 `inModuleLibrary` 不列檢視（白板不是 `view` 模組，仍在「檢視」群組、可開關）。
- **已存的工作區**：`workspace.modules`／`modules_off` 裡有沒有檢視模組都不影響，沒有 migration；既有的表格等分頁照常顯示。

## 標籤範本只給欄位，不蓋子筆記（`fix/tag-templates-no-children`，業主 2026-10-28）

業主：幫筆記加上 #書籍，底下卻多了四篇空的英文子筆記，「書籤為啥有子節點，應該有嗎」。決定：不應該。筆記只填欄位值，結構放在標籤頁；
子筆記範本以後若要做，是標籤頁上看得到、能開關的功能，不是隱形的預設。

- **starter pack**（書籍、人物、會議、專案）不再帶 `template_children`。`tag_schema.template_children` 與 `templateExpander` 不動，留給之後的「範本」功能；
  `fitTemplateToTags`（「會議筆記」範本遇到自帶子筆記的標籤就讓步）仍成立，只是內建 pack 不再觸發，所以會議標籤下的「會議筆記」照常寫出標題與議程。
- **欄位名稱跟介面語言**：新建立的標籤經 `localizeStarterPack`（`data/starterPacks.ts`，走 `lib/i18n` 的 `t`）取得標籤名、欄位標籤與選項；
  欄位 key 不變。已建立的標籤不自動改名（使用者在標籤頁改）。會議「review」選項改為「review meeting」，避免和「複習」模組的字串撞在一起。
- **migration 144**（`144_remove_starter_template_children.sql`）：只把「pack 蓋出來、從沒動過」的空子筆記軟刪除（`NODE_DELETED`，可從垃圾桶或歷史救回），
  並把 template_children 與 pack 完全相同的標籤清成空陣列（`TAG_SCHEMA_UPDATED` 留舊清單）。判斷『沒動過』看事件紀錄：除了建立事件與建立所引起的屬性事件，
  不能有別的事件；找不到建立事件就不刪。條件全文在 migration 註解，測試在 `removeStarterTemplateChildrenMigration.integration.test.ts`。

## 可拖曳的清單與分頁，觸控一律用 `lib/touchHold` 的手勢（`fix/tabs-shared-hold`，業主 2026-10-29）

業主：手機上長按檢視分頁（內容｜白板｜卡片…）只能調順序、叫不出選單，所以刪不掉分頁；長按與拖拉要跟側欄共用同一套。
原因：`ViewTabs` 自己寫了 500ms 計時，手指一晃就取消，而且分頁是 HTML5 `draggable`，Android 長按會先開始原生拖曳，把選單搶走。

- **規則（側欄筆記列、標籤列、檢視分頁相同）**：觸控／觸控筆按住 `HOLD_MS` → 那一列浮起（短震動）；移動超過 `HOLD_SLOP` → 拖曳排序；
  原地放開 → 開該列的選單、什麼都不搬；放開後那一下 click 被吞掉；按住期間瀏覽器自己的 contextmenu 被吞掉（`createTouchPressGuard`）；
  浮起前就移動 = 在捲動清單，交還給瀏覽器。新的可拖曳清單或分頁用 `beginTouchHold`，不再自己寫計時與 `pointermove` 取消。
- **滑鼠與鍵盤不變**：滑鼠可拖、右鍵開選單；ContextMenu／Shift+F10 開選單。
- **觸控時不能帶 `draggable`**：最近一次按下是觸控／筆，分頁就拿掉 `draggable`（並擋掉 `dragstart`），避免原生拖曳搶手勢；滑鼠按下再裝回。
- **水平清單**：`createEdgeAutoScroll(…, { list, axis: "x" })`；預設仍是側欄的垂直清單。
- **檢視分頁**：只有 `tab.editable` 的分頁有這些；「內容」不能拖，也不能當放下的目標。選單是改名、左移、右移、刪除（刪除先確認）。
- **還沒改用的**：`NavLayoutEditor` 的 `useLongPress`（導覽列編輯器、`MobileNav`、標籤列的滑鼠長按後備）是「按住 500ms 就開選單」且滑鼠也算，
  改成「放開才開」會改變使用者看得到的行為；`useDragReorder` 是抓握把立即拖曳，不是按住手勢。要統一須先決定這兩個行為，留待另一個 PR。

## 手機底部 sheet 只有一個：`ui/Sheet`（`refactor/one-bottom-sheet`，業主 2026-10-30）

業主：手機上「移動到…」在搜尋框打字時 sheet 高度跳來跳去，鍵盤還蓋住下半。原因：至少 8 個底部 sheet 各寫各的（圓角 12/14/16px、vh 與 dvh 混用、
safe-area 有的沒有），只有建立 sheet 處理了虛擬鍵盤。「直接統一」。

- **規則**：手機（≤600px）貼底的面板一律用 `components/ui/Sheet`（建在 `ui/Modal` 上），或選單／彈出面板的 `<Menu sheet>`／`<Popover sheet>`；
  不要自己寫 `[open] { align-items: flex-end }`、`16px 16px 0 0` 圓角、safe-area、鍵盤處理。外觀記號（圓角、最大高度、進場動畫）在 `ui.css` 的 `--ui-sheet-*`，Menu 與 Sheet 共用。
  守門：`test/guards/sheet.guard.test.ts`（`ui/` 以外的 CSS 不得出現上述寫法）。
- **鍵盤**：Sheet 內部用 `useVirtualKeyboard`，把 `--kb-inset` 寫在卡片上；卡片底部貼在鍵盤上緣，最大高度 = `100dvh − --kb-inset − 24px`（上限 85dvh）。不另寫 `visualViewport` 監聽。
- **`steady`**：高度固定、內容變少也不縮，只有鍵盤開關會改變；清單區填滿剩下空間並在裡面捲動。有搜尋過濾清單的 sheet 一律用：
  移動到…／釘選到…、建立的「放在」（`picking` 時）、捕捉的「選位置」（`choosing` 時）。
- **桌面不變**：`cardClassName` 是卡片自己的類別，桌面尺寸、邊框、陰影留在各元件；≥601px 預設置中。原本桌面也貼底的（收工、歷史還原、更多、首頁工作室）用 `desktop="bottom"`。
- **切點統一為 600px**：捕捉與快速加任務原本到 900px 都是貼底，現在 601–900px 是置中卡片（與其他 sheet 一致）。
- **還沒收進來**：頭像的帳號 sheet（`AppTopbar` 的 `account-sheet`，`feat/topbar-three-segments` 進行中）仍是舊寫法；該 PR 合併後只要給它的 `ShellDialog` 加 `sheet` 並刪掉 `AccountPanel.css` 的 sheet 規則。

## 設定簡化：用畫面說，不用文字說（`fix/settings-simplify`，業主 2026-10-30）
業主：「設定盡可能簡化，透過畫面引導而不是多餘文字」。參考 iPhone 設定（右邊顯示值、每個 App 的設定只出現一次、刪除放該頁底部紅字）、Things 3、Bear／iA Writer（外觀即時預覽）。

- **一份清單**：手機與電腦同一組列（`settings/registry.tsx` 的 `TABS`／`LIST_SECTIONS`），五個不寫組名的區塊：帳號／外觀·導覽列·寫作／空間與成員·功能／語言·日期與時間·打開時／資料與備份·關於。
  每列右邊顯示目前的值（`settings/listValues.ts`），不再用說明句；只存在這台裝置的頁（外觀、語言、打開時）有小手機圖示；擁有者才能改的控制項對其他人顯示停用＋鎖頭（`OwnerLock`），不寫說明。
- **每個設定只有一個家**：功能自己的設定（日記的換日時間與新日記放哪、閱讀的存放位置、收件匣的捕捉位置…）只在 `module:<id>` 那一頁（`settings/ModuleSettingsPage`），
  清單不再另列一組「功能」。`tab: "modules"` 的設定＝該功能頁的設定。功能頁的開關與「關掉前先問」共用 `components/FeatureSwitch`。
- **沒有危險操作頁**：刪除／重設放在所屬頁最底下、紅字（`SettingDef.danger`，`TabBody` 一律排在頁尾）。空間刪除在空間頁、取代這台裝置副本在資料與備份頁、登出在帳號頁。
- **控制項用畫面**：`SettingDef.control`＝色塊（主題）或兩端是圖示的滑桿（字級、內文寬度、內文大小）；外觀頁最上面是即時預覽卡（`AppearancePreview`，用真實筆記頁的變數）；導覽列頁最上面畫出真正的導覽列（`NavBarPreview`）。
- **搜尋**：`test/settingsSimplified.test.tsx` 走過整個 registry，斷言每個設定都有名稱或關鍵字、對得到所在頁；搬過家的設定（換日時間、捕捉位置、伺服器網址…）另有搜尋斷言。
- **名稱一致**：RSS 的功能名統一為「閱讀」（`library.title`）。
- **已知限制**：換日時間在日記頁；日記關著時該設定隱藏（影響全工作區的換日規則請先開日記）。

## 視角＋並排：兩邊各放一個目的地（2026-10-31）

業主：「讀書時如果旁邊隨時能做筆記應該不錯」「視角＋並排改版先做」；「我以為是把按鈕給拖過去另一邊，然後就會打開」「導覽列功能也可以拖」。
一套通用的左右並排，不是只有「白板」或「閱讀」各做一套。

- **契約**：一個窗格放一個目的地 `PaneTarget`（`lib/splitView.ts`）：`{ kind: "note", id, tab }`（一則筆記或標籤的某個視角，`tab` 是
  `content`／`canvas`／檢視 id）或 `{ kind: "page", mode }`（導覽列的目的地，`mode` 是 `AppMode`，由 `NavDestination.view` 給）。
  左邊永遠是原本的工作區（`mode`＋選取的筆記＋視角分頁），右邊才是窗格；剛好兩邊，不能三欄。
- **兩種設計草圖**：(A) 把工作區改成「兩份獨立的工作區狀態」（每邊自己的 mode、selectedId、草稿），左右完全對稱；
  (B) 左邊維持唯一的工作區，右邊是一個「目的地窗格」，開法由一個 hook（`useSplitView`）集中。
  選 B：編輯草稿（`overviewDraft`）、選取、白板、URL 同步都是全域單例，A 要先把它們全部參數化，風險遠大於這次要解的事；
  B 讓「拖、選單、快捷鍵、Ctrl 點連結」都收斂到 `openRight`／`openLeft`／`swap`，且 ⇄ 對調時右邊直接成為左邊（有編輯器的那邊）。
- **兩邊不會同時編輯同一則筆記（選了哪個）**：只有左邊有編輯器；右邊的筆記內容是**讀取檢視＋「記一下」**（`QuickNote`，
  寫入走既有 `rssQuote.appendToNote`：樂觀更新、離線佇列、`baseMarkdown` 合併，失敗保留輸入）。
  再加上 `panesConflict`：同一個已存檢視（或白板）不能兩邊都開、同一個功能頁不能開兩次（開的當下用一句白話拒絕，不是靜默換掉）；
  同一則筆記的內容＋白板／表格是允許的（那正是用途）。左邊後來換成右邊顯示的同一個視角時，右邊收起並提示。
- **並排＝同一則筆記左邊編輯、右邊看成品（業主 2026-11-02「並排用現有的函式」）**：寬螢幕筆記右上角 ⋯ 旁三顆圖示 編輯｜並排｜預覽
  （`ui/Segmented`，參考 HackMD 的 Edit｜Both｜View）。並排＝`requestSplitOpen` 把這則筆記的內容開在右邊，不再有編輯器自己的並排預覽
  （`PREFS.noteSplit`、`.note-split*` 刪除）。所以「同一則筆記的內容兩邊都開」改為允許：右邊仍只是讀取檢視，讀左邊編輯中的草稿
  （`overviewDraft`，打字即時更新），這時不顯示「記一下」、也不出現「放進另一邊」（不寫回同一則）。右邊用筆記頁自己的 `OverviewPreview`（與預覽同一份字體與欄寬）。
  並排時資訊欄自動收起（業主選），沿用白板分頁的做法（`useWorkspacePanes` 的 `sideBySide`：這裡的開關只記這一次、不寫入偏好，離開就回到原狀）；
  左右寬度用既有的 `SplitDivider` 拖（25%–75%，記在帳戶偏好）。
- **開法只有一組**：`lib/splitViewStore.ts` 的 `splitDrag`（`begin`／`move`／`drop`／`cancel`）是唯一決定落點的地方：
  視角分頁（HTML5 拖曳）、側欄的筆記（既有的指標拖曳，`useSidebarDrag` 在 `activate`／移動／放開／結束各呼叫一次）、
  導覽列的功能（HTML5 拖曳）、右窗格標頭（拖回左半＝在左邊看）。右半邊出現「放在右邊」落點（`SplitDropHint`，只畫不接事件，
  所以分頁列內重排、側欄拖到標籤／空間完全不受影響）；Esc 取消。選單「開在右邊」走 `requestSplitOpen`，與放開同一條路。
- **拖到左邊**：左邊本來就是點一下載入的地方，只有「右窗格標頭拖回左邊」顯示左落點。
- **窗格內容用同一個元件**：功能頁＝`SecondaryLensOutlet`（左右同一個），已存檢視＝`OwnerViewPane`，標籤頁＝標籤頁元件。
  窗格寬度跟著 `container-type: inline-size`。功能頁裡點開筆記（任務、歷史、表格列…）在另一邊開（`openBeside`），不取代功能頁自己；
  一般點連結在點的那一邊開，Ctrl／⌘ 點連結開在另一邊（`notePress`／`isModClick` 記住點下去那一下）。
- **選取文字「放進另一邊〈筆記名〉」**：`QuoteToOther`，只有另一邊是筆記內容時出現；寫入走 RSS 的摘錄（`appendQuote`：引文、來源連結、`^id`），
  來源是被選的那則筆記。
- **狀態**：右邊放哪個目的地＋左邊保留多寬＝帳戶偏好 `splitPane`（`createAccountPref`，每個人自己的；後端 `PREF_SCHEMAS.splitPane`
  只收 `note:<id>:<tab>`／`page:<mode>` 字串與 0.25–0.75 的比例）；網址 `&right=…`（`useUrlSync` 寫、`popstate` 讀），重新整理與分享連結不掉。
  網址優先，沒有才用帳戶偏好。沒有資料結構變更。
- **快捷鍵**：業主指定 Ctrl+\（Mac ⌘\）＝並排，原本的「專注模式」讓出，改成 `$mod+alt+f`（只動預設值；使用者自己改過的不受影響）。
- **手機不提供並排（業主 2026-11-08，取代 2026-11-02 的兩段式切換）**：原因：電腦存的帳號偏好 `splitPane` 讓手機載入時自己開並排，
  而手機並排的版面從上線就是壞的（內容被擠到半寬）；手機「邊讀邊記」已有閱讀器的「寫點什麼」、「引用到筆記」與底部 ＋。
  「這台裝置能不能並排」只有一個答案：`lib/splitViewStore` 的 `canSplit()`（與 `useIsMobile` 同一個判斷）。手機上：
  不套用帳號的 `splitPane`、網址的 `right=`（只顯示左邊那一篇，也不寫出 `right=`），`remember()` 不寫回帳號（手機不能改到電腦的並排）；
  `setRight`／`requestSplitOpen`／`splitDrag.begin`／`toggleCurrent`／`openRight` 都直接不動作，`openBeside` 退回在這一屏開；
  「開在右邊」（分頁選單、導覽列選單）不出現，Ctrl+\ 不動作。桌面與平板（非手機版面）完全不變。
  視窗從寬縮到手機寬時，已存的右邊不顯示也不清掉（變寬就回來）。PhoneSplitBar、`phoneSide`、`.split-phone-*`、手機的「記一下」框已刪；QuickNote 仍在桌面右窗格。
- **帳號偏好的「跟著誰」（2026-11-09）**：`createAccountPref` 的 spec 必須寫 `follows`。`splitPane` 是 `deviceKind`：手機與桌面各存 `splitPane.phone`／`splitPane.desktop`，
  舊的 `splitPane` 只當各自的起點（後端仍收、不再寫）；手機視窗（≤900px，含直立平板）仍不並排（`canSplit`），這裡只是讓兩邊的值不互相覆蓋。
- **這批沒做**（寫在 PR 說明）：右窗格畫白板（白板是全域的單一畫板）、把段落拖到白板變卡片、表格／看板列的 side peek、
  側欄收成窄條（目前重用整個收合）、標籤列（側欄的標籤）拖到右邊、分頁選單的「在這裡看」。

## 段落工具：「加標籤」決定變成什麼，其他動作各自一顆按鈕（`feat/paragraph-tools-2`，業主 2026-11-01，取代 #1151）

- **沒有「這段」按鈕與選單。** 動作清單只有一份（`lib/toolbarLayout` 的 `PARAGRAPH_TOOLS`：加標籤、交給 AI、複製段落連結、這段的歷史、變成子筆記，
  再加只在適用時出現的「轉成任務」「展開回內文」）；手機格式列、選取列（浮動與手機）、桌面把手選單都由 `useParagraphPanels().tools` 產生，各自只決定面板開在哪一側。
  每顆都能在「設定 › 工具列」開關、排序，沒放上的在「⋯」；觸控列只有前兩顆 Onden 按鈕帶字，其餘自動進「⋯」。
- **「加標籤」＝這段變成什麼。** 「試試功能」讀功能清單（`lib/tagFunctions` 的 `blockFunctions`：有 `blockAction` 的功能，目前是任務與複習），
  不另寫分類；已開的直接套用，還沒開的先出 `exampleOf` 的範例卡，「開啟並套用」只給能決定的人。「你的標籤」只列 `TagItem.kind === "own"`（`tagKind`）。
  **有欄位的功能（論文）沒有放進段落**：段落沒有地方存欄位（`docs/architecture/block-nodes.md` B3 的「之後的屬性」還沒做），等段落屬性有儲存再接 #1110 的欄位元件。
- **記下是哪一段。** 會開面板的按鈕（加標籤、交給 AI、這段的歷史）按下時記住段落範圍並框起來（`lib/editorParagraphFrame`，CodeMirror 行裝飾＋StateEffect，不進復原紀錄、不進筆記）；
  面板裡所有動作都作用在記下的範圍（`frameRange`，會跟著別處的編輯移動），不再讀當下游標。一按就做的（複製段落連結、變成子筆記）讓那段閃一下框。
  框包含隱藏的 `^id`（引用或列表的 id 單獨一行也算）。標題只框標題那一行，不框整節。
- **交給 AI 用既有的 `HandToAi`**（`HandToAiMenu`），作用在記下那段的文字（選取時是選到的字）；不寫 `@ai` 行。
- 所有面板開在觸發它的控制項同一側：手機列上方、浮動列與把手下方。


## 白板卡片顯示：每張可摺、展開有高度上限、縮遠只顯示標題（`feat/board-card-display`，業主 2026-11-02「按示範」）

參考 Heptabase（每張卡片可摺、縮到 30% 以下只顯示標題、越遠字越大）；避開 Obsidian Canvas（縮遠標題固定大小）、Logseq（摺起來仍留好幾行、新卡片預設無法改）、Milanote（長卡片一直往下長）被抱怨的地方。規則集中在 `lib/cardDisplay.ts`，卡片、「顯示」選單、選取列、樹狀排列都讀那裡。

- **三個舊概念收成一套**：「精簡卡片」（`data.compact`，只存在記憶體）→ 白板的「卡片預設：摺起來｜展開」；`zoom < 0.5` 的 simplified → 「縮小時只顯示標題」（預設開，可關）；沒人能切的 `folded` → 每張卡片自己的選擇。
  舊值遷移：精簡開 → 預設摺起來；關或沒存 → 預設展開（`cardDefaultFromCompact`；`display.compact` 舊鍵也照此讀）。以前「卡片數 ≥ 12 自動精簡」取消，改由展開高度上限擔任。
- **誰決定一張卡片摺不摺**：這張卡片自己的選擇（`foldedIds`／`expandedIds`，存在白板分頁 `layout_config.display`，跟樹狀設定同一個分頁、同一套寫入佇列 `useBoardTabSetting`）> 舊的 `card.folded` 旗標 > 白板預設。
  自動樹狀產生的卡片沒選過就跟預設，使用者切了才寫入；卡片本身的座標與大小不因摺疊或縮放改變。標籤白板沒有分頁，設定只留到離開頁面（和以前「精簡卡片」一樣）。
- **「全部摺起來／全部展開」** ＝ 把預設設成那一邊並清掉每張的個別選擇，一次寫入（不經事件歷史，沒有逐筆復原）。
- **用詞**：「摺起來／展開」只指卡片內文；樹狀分支改叫「收起子筆記／展開子筆記」。
- **展開高度上限**：沒手動調過高度的卡片，內文最多 170 畫布 px，超出淡出，下面「開啟完整筆記」（走 `onOpenCard`）。拉過高度的卡片保留自己的高度；選取列「重設大小」清掉寬高。樹狀上下間距依卡片實際高度排（摺起來 44、自訂高度、否則 232＝標題 38＋內文 170＋按鈕列 24，保證不重疊）。
- **縮遠只顯示標題的門檻表**（單調）：zoom ≥ 30%：照每張卡片的摺疊狀態；15% ≤ zoom < 30%：只畫標題（螢幕字級 30%–22% 13px、22% 以下 16px，畫布字級 ＝ 螢幕字級 ÷ zoom，無上限；不掛載內文與編輯器）；zoom < 15%：區塊內的卡片隱藏、只留區塊標題。開關關掉時，縮遠照摺疊狀態畫內文，區塊內卡片仍在 15% 以下隱藏。
  標題寬度 ≥ 卡片寬、≤ 到右邊下一張卡片之前（`titleOnlyMaxWidth`）；連線在縮遠時用 `non-scaling-stroke` 保持螢幕上約 1.5px，並跟著標題中央。點標題 ＝ 放大到約 90%、置中並選取（`useBoardCamera.focusCard`）。

## 輸入清單：內文 `#` 是 Markdown，段落標籤用 `{`（`fix/editor-popup-context`，業主 2026-11-02）

- **內文的 `#` 永遠只是 Markdown**（標題或文字），不提供標籤清單：清單選了只寫進文字、筆記並沒有加上標籤，畫面暗示了不存在的功能，也跟標題語法撞。
  段落標籤的輸入入口是 `{`（`detectPopupTrigger` 的 `blocktag`），整篇筆記的標籤用標籤選單。第一次打完 `#word` 仍會提示一次「改成 {word}」（`lib/hashtagScopeHint`、`hashtag-to-scope`），與清單無關。
- **模組標籤（「加入「…」功能」）在 `{` 清單**：同一個建議主人（`lib/editorCompletion` 的 `getCompletions`，順序＝你的標籤、已開功能的標籤、尚未開功能的標籤）；
  選尚未開的 → 回傳 `import-module`，功能開好才由 `writeBlockTagName` 寫入 `名稱}`。`{` 清單沒有「建立標籤」列：新名稱直接打，存檔時才建立。
- **所有輸入清單共用一個「這裡可不可以跳」的判斷**：`popupBlockedAt(state, pos)`（`lib/editorCompletion`，讀編輯器語法樹：FencedCode、CodeBlock、InlineCode、InlineMath、BlockMath）。
  `detectPopupTrigger(text, blocked)` 保持純文字可測，`MarkdownEditor.detectTrigger` 把判斷傳進去；`{`、`((`、`[[`、`@`、`/` 一視同仁。
  取代舊的逐行掃 fence 與各觸發自己的判斷。正在打、還沒關上的行內程式碼（該行游標前有未配對的反引號串；`\`` 是文字，``a`b`` 已關上）也算在這個函式裡；一次性的 `#word` 提示（`hashtagScopeHintAt`）同樣經它判斷。
  例外：```` ```steps ```` 區塊雖是 fenced，內容是 Markdown，裡面照常跳。沒關上的行內 `$` **不擋**：`花了 $5 {預算` 這類貨幣符號後面還要能打段落標籤，打公式時多跳一次清單只要按 Esc。

## 編輯器：行內符號只淡化不隱藏；整塊的東西三種畫法（`feat/editor-block-render`，業主 2026-11-02）

- **行內符號（`**` `#` `[]()` `>` `-`）一直顯示，只是淡色，絕不隱藏。** 不做 Obsidian 即時預覽那種游標進出就跳字的做法
  （跳字、游標錯位、中文輸入法選字被打斷）。整塊的東西才畫成成品，而且文字本身永遠不改。
- **三種畫法，各選一種，不混用**（都在 `lib/editorRendered.ts` 這一組，之後「原文模式」設定整組拿掉）：
  1. **永遠是成品：勾選框**（`lib/editorCheckboxes`）。`[ ]` 三個字畫成框，游標在那行也一樣；點一下走 `lib/taskCheckbox` 的 `taskToggleEdit`
     （一個字元的編輯，可復原）。任務行（`… {task}`）也是同一個編輯：伺服器從框讀完成與否（`blockNodes`），不另有第二條完成路徑。
  2. **點了才變原文：表格**（`lib/editorTables`）與嵌入、公式。游標經過（方向鍵）不切換；按角落「編輯」、點一下，或在表格內找字／復原，才顯示原文；
     游標離開再畫回來。高度差很多，所以切換時保持點擊位置不動（`keepOnScreen`）。
  3. **只加樣式不換字：提示框**（`lib/editorCallouts`）。標題行一直是原文，只在每一行加色條與底色（line decoration）；
     類型與顏色同閱讀模式（`parseCalloutMarker`、`styles/calloutColors.css`）。
- **輸入法組字中**（`lib/editorComposing` 的 `composingField`）：三樣都不新增、移除或替換任何 widget／裝飾，只讓位置跟著編輯移動，選字結束才更新。
- 新增「畫成品」的東西，先選上面一種，放進 `editorRendered` 同一組。

## 白板：放上別人看不到的筆記時先提醒放的人（`feat/board-card-audience`，業主 2026-11-02）

- 白板卡片是指標：伺服器不送看不到的卡片與連線（`routes/boards.ts`、`sync/bootstrap.ts`、`sync/delta.ts`）。把可見範圍比白板窄的筆記放上共用白板時，
  白板的其他成員只是少一張卡片，放的人卻不知道；**看的人那邊不顯示任何東西**（「有 N 張看不到」本身就是洩漏），所以只提醒放的人。
- 既有筆記上白板只有一個主人：`useBoardWorkspace` 的 `placeExistingNote`（工具列「加入既有筆記」與拖進白板都經過它，`useCanvasActions` 兩處都呼叫它）。
  它先問 `lib/boardCardAudience.chooseNotesToPlace`：筆記與白板同空間就不問；否則用 `spaceApi.previewMove(筆記, 白板空間)`，有人（不含 AI 助手）會多看到＝現在有人看得到白板卻看不到這篇，才提醒。
  權限判斷只來自伺服器的預覽，前端不另算；離線時預覽失敗不擋放置，被拒（403，沒權限搬進去）也照放並提示「白板上有些人可能看不到」。連續放多張時一次問一個（排隊）。
  **白板上建立的筆記**不經過提醒，而是直接建在白板的空間（`boardSpaceId`：雙擊建卡、拖圖片進來、白板開著時用新增面板），所以看得到白板的人都看得到；自動樹狀的子筆記卡片、連線也不經過這裡。
- 提醒用跟側欄拖到別的空間**同一個**確認畫面 `MoveToSpaceConfirm`（同樣的 `MovePreviewSummary`），多了可選的 `knownPreview`、`alsoMove`、`detail`、`secondaryAction`、`moveLabel`、`wrapTitle`，側欄行為不變。
  三個選項：「移到這個空間」（`moveToSpace`，筆記進該空間最上層，畫面上的「移動到」一行照實寫）後放上白板、「照樣放」（不移動，只有看得到的人看得到卡片）、「取消」（不放）。
  一次放多張只跳一次，摘要列出每張在哪個空間，三個選項套用到有問題的那幾張，沒問題的照常放；多篇只搬成功一部分時，只放搬成功的。按「取消」時選擇器不會當成已加入。確認畫面與查詢邏輯都延後載入（開機只帶 `lib/cardAudienceGate` 這個小 store）。

## 編輯器小功能：依標題收起、標出相同的字、寫到底不黏底、多欄選取（`feat/editor-small-features`，業主 2026-11-02）

- **收起只是顯示。** 範圍來自 `@codemirror/lang-markdown` 的標題摺疊（讀語法樹，程式碼區塊裡的 `#` 不算）；`lib/editorFold.ts` 只加箭頭、「…」小標、
  自動展開與記憶。文字、存檔與合併都看不到收起。frontmatter 不算標題。
- **箭頭在標題最後一個字後面，不在左側。** 左側桌面是段落把手（`ParagraphHandle`，24px＋4px）、手機只有 16px 邊；右側是大綱側軌。
  箭頭是標題行的 `::after`（不插 widget，不碰輸入法與游標），命中判斷量文字尾端（`onFoldArrow`）；觸控螢幕寬 44px 且常駐淡色，桌面滑過才出現、收起時常駐。
- **自動展開**：游標或選取範圍進到收起處（含搜尋命中剛好在段尾）；`revealFolded` 給只捲動不動游標的跳轉（`revealRange`、`scrollToLine`）。
  「全部收起／全部展開」走指令面板 → `FOLD_ALL_HEADINGS_EVENT`（`lib/foldInNote.ts`，OverviewEditor 轉給目前這篇的編輯器）。
- **記住**：`lib/editorFoldStore.ts`，`PREFS.editorFolds`（帳號分區的本機偏好，不同步、不進筆記）；以「標題文字＋同名第幾個」記，對不上就丟；最多 200 篇。
  編輯器因換筆記而替換內文（`ExternalSync`）不算使用者收起，不存。
- **快捷鍵**只綁標題收起：`Ctrl+Shift+[`／`]` 收起／展開游標所在標題的段落（Mac `⌘⌥[`／`]`），`headingFoldKeymap`。
  **不用 CodeMirror 的 `foldKeymap`**：它的 `Ctrl+Alt+[`／`]` 在德、波、北歐等 Windows 鍵盤是 AltGr 打 `[`／`]`，會把字吃掉；且它也會收段落、程式碼、表格。
  全部收起／展開只走指令面板。與 `lib/shortcuts.ts` 登記的沒有衝突（那邊沒有括號鍵）。
- **寫到底不黏底**：不用 CodeMirror 的 `scrollPastEnd()`，它依自己的捲動容器高度留白，而筆記編輯器的 `.cm-scroller` 是 `overflow: visible`（捲的是頁面），
  會留一整篇的空白。改用 `lib/editorEndRoom.ts`：只在編輯中（有焦點、非唯讀）於最後一行下加一塊空白（可見高度的 30%，64–220px，手機鍵盤升起時跟著縮），
  並在游標離文末不到這個距離時加同樣的底部捲動邊界（與手機格式列的邊界取較大者）。沒在寫時不留白，筆記下方的內容照舊貼著。
- **相同字標記**：`highlightSelectionMatches`，至少 2 個字、最多 100 個、只算畫面上的範圍；不分詞，中文選取照樣標。外觀 `.cm-selectionMatch`（淡灰底＋底線），與搜尋命中的強調色分開。
- **多欄選取**：`rectangularSelection`＋`crosshairCursor`（Alt＋拖曳），觸控螢幕（`isCoarsePointer`，編輯器建立時判斷一次）整組不啟用。桌面為此開 `allowMultipleSelections` 並用 `drawSelection` 自己畫選取（瀏覽器只畫主選取）；
  Ctrl／⌘＋點擊仍是跟著連結走，不加游標（`clickAddsSelectionRange` 關掉）。部分 Linux 視窗管理員把 Alt＋拖曳用來搬視窗；
  改按 Ctrl＋Alt＋拖曳（一樣有按著 Alt，視窗管理員通常不攔）。觸控筆沒有 Alt，不受影響。

## 設定改版：照通則分類、用展示的方式選、外觀與筆記分開（`feat/settings-redesign`，業主 2026-11-02）
業主：「盡量以展示方式寫設定。按通則分類設定。外觀還可以（指示範）。」通則來自 Apple HIG Settings、Android AOSP settings guidelines、GNOME HIG。**之後新設定照這份放，不另開第二套。**

### 六條通則（新增或搬動設定前先對照）
1. **好的預設優先，能不設就不設。** 系統已有的設定不重做，預設跟系統（介面字體拿掉、減少動態預設「跟系統」）。
2. **在用的地方改；設定頁只放很少改的。** 筆記的字體／大小／寬度在筆記 ⋯ ›「文字樣式」（`components/NoteTextStyleSheet`，與設定頁同一組偏好與元件）；手寫工具列的 ⋯ 有「手寫設定…」；段落工具列的「更多」尾端有「編輯工具列…」。
3. **照「東西」分組，不照模糊的動作。** 不再有「寫作」這種雜物籃。
4. **一頁 ≤ 10–15 項，常用的在上，少用的收起**（至少 3 項才值得收成「更多」；用 `SettingDef.advanced` ＋ `section: "More"`）。
5. **每一列直接顯示目前的值**（`settings/listValues.ts`，例如外觀「深色 · 藤紫」、筆記「楷體 · 標準」、導覽列「釘了 5 個」）。值一律讀自這台裝置，開設定不問伺服器。
6. **系統已有的不重做。**

### 「展示方式」
選項用「看得到結果」的方式呈現，不用文字下拉：主題是色塊、字體是用該字體寫「永 Ag」的方塊、大小是會即時變的預覽；≤ 5 個選項用分段按鈕或圖卡（圖示＋字）；
下拉選單只留給長清單（時區、語言…）。**每頁只有一個預覽**（`PreviewBlock`）。共用元件在 `components/ui/Choice.tsx`：`ChoiceCards`（圖卡）、`Segmented`（分段）、`PreviewBlock`（預覽區塊）；
`SettingDef.control` 有 `swatches`（主題）、`segmented`、`cards`（每個選項一個圖示）、`slider`（滑桿，列上寫出目前值的文字）。

### 分類表
| 區塊 | 列 | 內容 |
| --- | --- | --- |
| 你 | 帳號 | 個人資料、同步狀態、登出；伺服器位址收在「連線」區（白話，預設收起） |
| 看起來 | 外觀（這台） | 主題、顏色、介面大小（小／標準／大）、減少動態（跟系統／減少／不減少）；一個預覽（縮小的 App） |
| | 筆記（這台） | 預覽、字體（黑體／明體／楷體／等寬＋電腦字型）、文字大小、寬度、工具列；更多：跟著視窗變大、電腦裡的其他字型 |
| | 導覽列 | 釘在導覽列的項目＋「打開 App 時」（今天的日記／首頁／上次離開的地方，圖卡） |
| | 通知（這台） | 推播提醒；之後的提醒類都放這 |
| | 快捷鍵 | 只在電腦版列出（`TabSpec.desktopOnly`） |
| 工作區 | 空間與成員、功能 | 功能頁：手寫（觸控筆、手指、停住修形）、快速記錄（落點）、日記（新日記放哪）…各功能自己的設定 |
| 在地 | 語言、日期與時間 | 時區、旅行時詢問、一天幾點開始 |
| 資料 | 資料與備份、關於 | 備份還原、匯出、匯入；版本、更新紀錄、背景工作 |

舊分頁 id 不壞：`lib/settingsTab.ts` 的 `resolveSettingsTab`（`writing`→筆記、`launch`→導覽列）；`openSettings` 與設定畫面都先經過它。

### 偏好遷移（舊值不丟，也不改寫舊 key）
新設定先讀自己的 key，沒有就由舊 key 推出（`settings/legacyPrefs.ts`）：基準字級＋介面密度→介面大小（字級 ≤12 或密度緊湊＝小，≥16 或寬鬆＝大）；內文大小（%）→文字大小（五格取最近）；
編輯器字體→字體；帳號的「內文字型」（電腦字型）＝字體的第五張卡，選內建方塊會清掉它，不再有兩個互蓋的設定；減少動態 開／關→跟系統／減少。
**會丟的只有兩項**：介面字型（介面一律跟系統）與標題大小「標準」（標題現在一律跟文字大小等比）。

### 字體
黑體＝Noto Sans TC、明體＝Noto Serif TC、楷體＝霞鶩文楷 TC（`@fontsource/lxgw-wenkai-tc`，OFL-1.1，只引 400 字重）、等寬沿用。字型檔跟著 App 提供，每台裝置一樣；
楷體依 unicode-range 切片，只有畫面上真的用到楷體字才下載，不在開機 JS（CSS 在 `styles/fonts-noto.css`，開機後才載入）。

### 這批沒做
- 「連線」不是獨立子頁，是帳號頁裡預設收起的一區；工具列同理是筆記頁裡收起的一區（「編輯工具列…」會展開它）。
- 快速記錄畫面上選落點沿用既有的單次選擇（`CaptureWherePicker`），沒有新增入口。

## 手機鍵盤與游標：Android 讓鍵盤縮小版面，游標只由人的操作捲動（`feat/editor-keyboard-owner`，業主 2026-11-09「好 然後進白名單」）

**問題**：Android（Brave 安裝版）鍵盤開著捲動筆記會抖。實機逐幀量測：`scrollY` 不動，`visualViewport.offsetTop` 每幀跳動。
舊的 `useVirtualKeyboard` 以 `innerHeight − vv.height − vv.offsetTop` 當鍵盤高度，手捲時的平移被當成鍵盤變化，
編輯器因此重排工具列、要求 `scrollIntoView(游標)`、重算底部空間，瀏覽器又平移回去，形成回授。圖片元件不是原因。

**定案**
1. `index.html` 的 viewport 加 `interactive-widget=resizes-content`（Chrome／Brave／Edge 108+、Firefox Android）：鍵盤像原生 App 一樣縮小版面，
   `position: fixed; bottom: 0` 直接落在鍵盤上，visual viewport 不再為鍵盤平移，`useVirtualKeyboard` 的 inset 在那裡是 0。
   工具列出現時，底部導覽列與同步列用 CSS 讓位（`MobileNav.css`），否則它們會浮在鍵盤上方。
2. 游標規則只有一條：游標只被**人造成的交易**（打字、移動游標、工具列／選單指令、貼上、輸入法確定）用 CodeMirror 自己的 `scrollIntoView` 帶進畫面，
   邊界是工具列高度＋小間距。視窗縮放、鍵盤高度變化、visual viewport 平移**永不捲動**。唯一例外：鍵盤開完（穩定 250ms）後做一次 `nearest`（游標已在畫面內就不動）。
   輸入法組字中不改文字或裝飾（最後一行下方的空間等組字結束才動）。
3. 擁有者：`lib/editorKeyboard.ts`（編輯器端：`editorKeyboard()` 的 scrollMargins、`typewriterScroll`）與 `hooks/useEditorKeyboard.ts`（React 端：讀鍵盤、量工具列、決定空間）。
   分兩檔是因為 `lib/` 依分層不得 import `hooks/`；兩檔合起來是同一個擁有者，登記為目錄 `editor-keyboard`。
   最後一行下方的空間在開始寫作時決定一次（可視高度的三成，64–220px），不隨 inset 變化重算；沒有 resizes-content 的瀏覽器（iOS Safari）在鍵盤穩定後只增加一次到「鍵盤＋工具列」那麼多。
4. iOS／不支援的瀏覽器：visualViewport 只用來**擺工具列**（`--kb-inset`），不拿來捲動任何東西。
5. 守門：`fe-keyboard-state`（只有 `components/ui/` 與 `hooks/useEditorKeyboard.ts` 能 import `hooks/useVirtualKeyboard`）、`fe-editor-scroll-margin`（只有 `lib/editorKeyboard.ts` 能用 `EditorView.scrollMargins`）。

## 手機上寫作時，焦點、游標、捲動都歸編輯器（`feat/editor-touch-owner`，業主 2026-11-09「一次修好，或是看看有沒有通用的解決方案」→「好」；接在上一節之後）

瀏覽器的原生觸控行為與編輯器在三件事上互搶：捲動（上一節）、焦點、游標落點。三件事同一個擁有者（登記項 `editor-keyboard`）：`lib/editorKeyboard.ts`（`editorKeyboard()` 一次裝好全部）。
擁有者多一個同級檔 `lib/editorTouch.ts` 管落點，而不是塞進 `editorKeyboard.ts`：它是一條獨立的規則（只有 pointer 事件，沒有幾何），分檔讓各自能單獨測；對外仍是同一個 extension 入口。

1. **焦點**：附在編輯器旁的浮層（`/` 選單與列、`#` 提示、標籤候選、選取工具列、段落選單、連結晶片、手機工具列）按下去**不從編輯器拿走焦點**。
   實機量測：按 `/` 選單的邊緣（`.slash-menu` padding）→ `.cm-content` focusout、浮層（`tabIndex=-1`）focusin、可視高度 515 → 833（鍵盤收起）。
   規則只在共用層寫一次：`usePopover` 的 `keepFocus` 浮層在整個表面擋下 mousedown 預設（列不必再寫）；表面外的按鈕、列用 `components/ui` 的 `keepFocus`。
   手指捲動不產生 mousedown，所以不受影響；鍵盤導覽與 Esc 不變；浮層裡真正的輸入框（濾鏡、連結網址）不擋，仍可聚焦。
2. **游標**：手指點在不是文字的地方（最後一行下方的空間、行的左右邊界、區塊元件旁的空隙）由 CodeMirror 對應（`posAtCoords`，夾到最近的行；最後一行之下＝最後一行行尾），
   只送出**一次**選取並擋掉原生預設，原生游標就不會落在行外、也不會 pointerdown 一次、pointerup 又一次地跳。點在文字上維持原生（輸入法、長按選取把手、放大鏡需要）；輸入法組字中不處理；圖片、嵌入、勾選框、連結自己的處理照舊（只認目標是內容區、捲動區或最後一行下方空間本身的點擊）。
3. **捲動**：見上一節。

**守門**：`fe-focus-steal-guard`——手寫的 `onMouseDown`／`onPointerDown`，函式只做 `preventDefault()`（可包在 `if` 內、後面最多接一個呼叫），只准在 `components/ui/` 與擁有者檔案；其他地方用 `keepFocus`。
偵測刻意收窄：拖曳把手、畫布與手勢（`SplitDivider` 等）除了 `preventDefault` 還做指標捕捉、改狀態，語句較多，不被抓到；`lib/pageText/useTap.ts` 用 `addEventListener("mousedown")` 擋觸控相容事件，不是 JSX 屬性，也不在偵測範圍。基準維持空物件，沒有例外清單。
**需要真機**：Android Brave 上按 `/` 選單邊緣不收鍵盤、點最後一行下方游標只落一次（業主部署後用 adb 驗）。

## 「返回」先關最上面那一層（2026-11-14，業主規則）

業主規則：Android 返回鍵／瀏覽器返回，先關最上面開著的浮層，沒有浮層才回到原本的位置。

- **一個入口**：`hooks/useEscapeKey.ts` 的 `useDismiss(onDismiss, open)`。開著時登記，Esc 與「返回」只讓**最新登記的那一個**關；`onDismiss` 必須把它關掉。
  `ui/usePopover`（所有 Menu／Popover，含手機的 `sheet`）已內建，呼叫處不用改。`useEscapeKey` 只留給拖曳這類只聽 Esc 的手勢。
- **做法（比較過兩種）**：
  1. 為每個浮層推一筆同網址的歷史紀錄（`useHistoryEntry` 的做法）：Chrome 的返回會先給最新的 `<dialog>`／close watcher、不先給歷史，所以 Modal 裡的選單永遠輪不到它；
     每筆還留在歷史裡（Forward、長按返回鍵的清單看得到）。
  2. **選這個**：瀏覽器的 `CloseWatcher`。與原生 `<dialog>`（`ui/Modal`，已經靠它運作）在同一個堆疊、依建立順序，所以「Modal 裡的選單」天然是選單先關；不留歷史。
  沒有 `CloseWatcher` 的瀏覽器（Firefox、jsdom）：Esc 照舊（window 的 keydown 聽最上層）；「返回」改走後備——每個開著的 `useDismiss` 浮層推一筆同網址的歷史紀錄（`pushOverlayEntry`），返回把它取下並關最新的那一層；浮層自己關掉時把那筆取回（`leaveOverlayEntry`：等這一輪結束才退，同一次點擊打開的面板或換頁直接取代那一筆；退的途中寫入的歷史等它退完再寫，免得 `history.back()` 晚到把新的那筆帶走，真瀏覽器檢查在 `backClosesSurfaces.mjs` 第 4 段）。桌面瀏覽器工具列的返回鍵是歷史，所以也先關浮層（測試 `backClosesMenus.test.tsx` 用 `history.back()`）。例外：`ui/Modal` 靠原生 `<dialog>`，沒有 CloseWatcher 的瀏覽器上返回仍離開頁面。
- **歷史型保留**：手機資訊頁（`usePhoneInfoScreen`，#1611）與 RSS 文章、連結頁的 `useHistoryEntry` 留著。規則：整頁式的詳細畫面（不在 `<dialog>` 裡）用歷史紀錄，這樣返回到別篇筆記也能離開資訊；浮層、面板、模式用 `useDismiss`。資訊頁上若開著選單，先關選單，再退資訊。兩者不並存於同一個畫面。RSS 的兩處——它們不在 `<dialog>` 裡，歷史紀錄在所有瀏覽器都有效，改成 close watcher 反而讓 Firefox 退步。設定第二層在 `<dialog>` 裡，改用 `useDismiss`（原本 Back 會一次關掉整個設定，還留下一筆歷史）。
- **已接上**：全部的 Menu／Popover（含編輯器旁的 inline popover）、設定第二層與「從哪個頁面進來」、「全部的事」、任務頁的日期月曆、側欄搜尋、寫作模式、放大的窗格、白板全螢幕、白板工具（筆／卡片／區塊）、PDF 工具、手寫區域框、日記月曆、集合檢視的設定面板、標籤頁的功能面板與「移到…」、RSS「寫點什麼」、更多頁的長按選單、取代為…面板。
  工具模式：Esc 怎麼離開，「返回」就怎麼離開（不分手機或桌面）。
- **還沒接**：`dismissStack.guard.test.ts` 的 `ESC_ONLY_SURFACES`（取色器、全域 Esc 清除畫布搜尋／建立面板、編輯器尋找列），只准變少。白板上選取卡片的「返回」仍走網址歷史（選取是頁面位置，不是浮層）。
- **守門**：`dismissStack.guard.test.ts`——處理 Esc 的檔案必須註冊到堆疊或列在例外清單；只有堆疊能建立 `CloseWatcher`。
- **需要真機**：Android Brave（PWA）與 Samsung Internet 平板按返回鍵；瀏覽器版 e2e（`e2e/browser-app/backClosesSurfaces.mjs`）以 Esc 送出同一種 close request，手機視窗是 Pixel 5 模擬。

## 複習按分組練（2026-11-15，業主決定）

業主決定：複習卡可以按組練習，但**沒有新的「題組」物件**——一組就是已經存在的東西：一個標籤，或一則筆記與它底下的筆記。
原則：標籤不擁有功能，但每個功能都可以拿標籤當範圍。

- **一個選卡規則**：`modules/review/service.ts` 的 `planSession`（今天這個範圍會給哪些到期卡、哪些新卡，含全域每日上限）。`queue` 的內容就是它，
  `groups`（`GET /api/review/groups?by=tag|note`）每一列的到期／新卡數是它的長度；範圍由 `cardsInScope` 選（`root`、`tag_id`、`untagged`，一次一種）。
  不是每個標籤各呼叫一次 stats。每日上限仍是全域（不做每組上限，業主：現在不做）。
- **按標籤**：每個有卡的標籤一列（卡算在它的段落／筆記帶的每個標籤底下，沿用 `tag_id` 的 `memberTagIds` 規則，所以上層標籤也有列）；
  隱藏標籤與 app 自己保留的標籤不列，只帶這類標籤的卡進「沒有標籤」列（`untagged=true`）。所以所有「按標籤」的列合起來涵蓋每張卡至少一次。
- **按筆記**：卡「放在哪則筆記」——段落卡是它所在的筆記；整則筆記卡是它的上一層筆記（一堂課底下的卡片筆記算在那堂課），上一層讀不到或沒有就是它自己。
  每則「最上層、有卡放在它裡面的筆記」一列，數它底下的筆記（沿用 `root` 的子樹規則）；列剛好把卡分成互不重疊。
- **看得到什麼**：卡本來就依讀取政策選出，別人讀不到的筆記不會有列、也不進數字。
- **網址**：頁裡的位置（全部卡片／複習狀況／某一組）是網址的 `m=`（`lib/moduleAddress.ts`；意義由 `modules/review/reviewPlace.ts` 定）。
  進入某一組是新的一筆歷史（返回回到複習狀況），所以重新載入與返回都留在那一組。組名由編號查本機的筆記／標籤名稱，找不到顯示「未命名」。
- **記住選擇**：「按標籤｜按筆記」是帳號偏好（`reviewGroupBy`），跟著帳號。
- **AI**：`reviewQueue` 工具收同樣三種範圍（`root`／`tag_id`／`untagged`），結果與畫面的「練這組」相同。
