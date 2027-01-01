# 邊界決定：介面（側欄與頂欄、指令面板、匯出、選位置、視角分頁、設定、編輯器）

> 狀態：現行（最後確認 2026-12-24）
> 涵蓋：packages/frontend/src/components/AppTopbar.tsx, packages/frontend/src/components/NoteLocations.tsx, packages/frontend/src/lib/notePlaces.ts, packages/frontend/src/hooks/useWorkspacePanes.ts, packages/frontend/src/hooks/useUrlLocation.ts, packages/frontend/src/lib/pageScrollRestore.ts, packages/frontend/src/hooks/usePageScrollRestore.ts, packages/frontend/src/hooks/useCommandPalette.ts, packages/frontend/src/hooks/useNoteExport.ts, packages/frontend/src/components/SidebarTagTree.tsx, packages/frontend/src/components/CreateSheet.tsx, packages/frontend/src/components/PlacePicker.tsx, packages/frontend/src/components/PlaceSheet.tsx, packages/frontend/src/lib/placeGroups.ts, packages/frontend/src/components/viewTabs/**, packages/frontend/src/components/ui/Sheet.tsx, packages/frontend/src/lib/splitViewStore.ts, packages/frontend/src/hooks/useEscapeKey.ts, packages/frontend/src/lib/editorKeyboard.ts, packages/frontend/src/lib/cardDisplay.ts, packages/frontend/src/settings/registry.tsx, packages/frontend/src/modules/review/reviewPlace.ts, packages/frontend/src/components/ui/initialFocus.ts, packages/frontend/src/components/tagPage/FieldPopover.tsx, packages/frontend/src/lib/editorBlockMove.ts, packages/markdown/src/movableBlocks.ts

何時讀：改側欄與頂欄、寫作模式、指令面板、筆記匯出與剪貼簿、移動到…／選位置、筆記與標籤頁的視角分頁、並排、設定頁、編輯器的輸入與鍵盤行為之前。
這份只留今天成立的規則。當時的比較、理由、分批進度與已被取代的做法（原文一字未改）在 [decisions-ui-history.md](decisions-ui-history.md)；
兩邊衝突時以這份與程式為準。節標題被程式註解當名字引用（「視角＋並排」「設定改版」「白板卡片顯示」…），改名前先 `grep`。

## 側欄、頂欄與寫作模式

- 觸控與筆拖曳左右側欄時先移動分隔線，放開才套用寬度；選取欄內文字時不能誤拖。觸控 AI 欄只在可見握把調寬。講義重新適寬時維持視窗頂端的頁內位置。

- **設定 → 外觀 → 左右側欄**：裝置記住自動、一次只開一側、允許同時開啟。自動以視窗扣除兩欄偏好寬度（預設 240、300）後不足 720 CSS px 時只顯示最後開的一側；變寬還原雙欄。再按已開的一側可全收。手機導覽另管。

- **手機（≤900px）沒有 app 頂欄**：每一頁在內容最上面放自己的 `PhonePageHead`（分頁或頁名、搜尋、⋯、最多一個實心鈕；規則見 [appearance-rules.md](appearance-rules.md)「手機最上面一排」）。帳號、同步狀態和設定在底部「更多」第一列；同步有狀況時「更多」有警告色的點。
- **桌面（>900px）頂欄分三段，每頁相同**（`AppTopbar.tsx`、`AppTopbar.css`）：左「Onden」；中是導覽（筆記＋釘選的目的地，放不下的收進「更多」）與搜尋鈕；
  右是頭像、兩格開關、設定齒輪。三段只有自己內容那麼寬，**不跟下面的欄位對齊**，所以拖側欄或資訊欄的邊不會牽動頂欄。
  點「接下來」與點「日程」都在使用中的窗格開啟日程頁。該側已顯示日程頁時，頂欄隱藏「接下來」。
  控制項同高 34px、平常無外框，hover 與「正在用」共用 `--topbar-tint`。手機（≤900px）左邊是頁名，右邊依序是頁面動作、搜尋、頭像；設定在頭像的面板裡。
  同步有問題用頭像上的小標記（`useSyncTrouble`）；頂欄沒有常駐的同步點。
- **兩格開關 `PaneSwitch`**：左格＝筆記列表（`toggleSidebar`、`PREFS.sidebarCollapsed`），右格＝資訊欄（`toggleInspector`、`PREFS.inspectorOpen`）；
  手機沒有開關。桌面單開全頁功能時停用兩格——**自己有左右欄的頁面除外**：它用 `lib/pageColumns` 的 `usePageColumns` 交出兩欄的名稱、開著沒有與怎麼切換，兩格（與 `toggle-sidebar`、`toggle-inspector`、指令面板）就管它的欄，開關由頁面自己按裝置記住，不動筆記頁的偏好；並排時跟著作用中的窗格。目前只有日程頁：左＝月曆與篩選（`PREFS.tasksSideShown`；收起時「新增任務」移到行事曆上方）、右＝待辦與日記（`PREFS.tasksTodoShown`），頁面自己不再放清單鈕與 ×。手機與並排的窄窗格不交（兩格不適用），那裡保留頁面自己的入口。並排時即使第一頁是全頁功能，第二頁的筆記仍可開資訊欄，前提是兩頁各能保留至少 360px。單頁筆記的資訊欄在 ≥1000px 預設開，使用者關掉就維持關，沒有「常駐」模式。
  快捷鍵：`toggle-sidebar`（`$mod+shift+b`）、`toggle-inspector`（`$mod+.`）、`split-view`（`$mod+\`）、`focus-mode`（`$mod+alt+f`，筆記首頁兩側一起收）。
  新快捷鍵登記在 `lib/shortcuts.ts`；`$mod+b` 是編輯器粗體，不要佔。
  並排的共用資訊面板和筆記指令跟著作用窗格；編輯器用 `useContext(PaneCommandsActive)` 決定是否接收共用指令、登記插入點和大綱。不能用筆記編號辨別，因為同篇可以雙開；也不能靠當下焦點，因為點進面板仍須保留原側。標題可用 Alt＋方向鍵前後導覽，Mac 保留文字移動。
- **拖窄到底＝收起**：`PaneResizer` 放開時比最小寬度再窄 `COLLAPSE_DRAG_OVERSHOOT`（48px）就收起那一側，並把存起來的寬度還原成拖曳前的值（再打開回到原寬度）。
  收起的窗格不佔寬度：`fitPaneWidths`／`maxPaneWidth` 以 `ShownPanes` 計算。
- **手機頁面可見性由手機導覽決定**，桌面的收合偏好不影響；偏好讀寫失敗保留當次顯示狀態，不阻止開啟筆記。
- **寫作模式（編輯器的暫時模式）與「收起側欄」是兩件事**：`useZenMode()` 擁有頁面 class、可選全螢幕與退出；不持久化。按鈕、Esc、瀏覽器退出與 unmount 都要還原，
  全螢幕被拒仍可寫作，不退出別人開的全螢幕。PDF 的「放大」由 `useExpandedPane` 擁有。
- **上一頁／下一頁沒有按鈕**。`Alt+←`／`Alt+→`（`nav-back`／`nav-forward`，不含 `$mod`，所以編輯器裡不觸發）與瀏覽器、手機的「‹」是同一件事。
  歷史由 `useUrlLocation` 一個擁有者管：何時 push、何時 replace 的表在該檔檔頭；連結跳轉先經 `openTrailEntry` 標記一筆（序號在 `state.ondenTrail`，
  一次跳轉只記一筆），上一頁／下一頁由序號大小判斷，不靠「目前筆記是不是軌跡頂」猜。軌跡堆疊上限 50（`lib/linkTrail.ts`）。
  軌跡的每個位置記著它那一筆歷史的深度：到達某一筆時，經過的位置一次全部換邊（一次上一頁可能越過好幾筆，例如跳過已移除筆記的那一頁），不靠「一次事件等於一步」計數；
  只有到達的那一筆有軌跡位置、且就是同一頁時才放回分頁，否則畫面跟著網址（`onTrailPop` 收到目的地與深度）。
  關係圖點相鄰筆記換中心只新增一筆紀錄。交換並排位置後，圖在右邊就把中心寫進 `right=`。在圖上返回或前進時，另一側仍保留剛才看的頁面。
- **上一頁／下一頁回到離開時的捲動位置**（業主 2026-11-18「做」）：位置屬於**歷史紀錄的那一筆**，不屬於筆記——每筆歷史的 `state.ondenEntry` 是唯一 id（每次 push 新一個、replace 保留），
  同一篇筆記在軌跡裡出現兩次就有兩個位置。Back 與 Forward 都放回（`lib/pageScrollRestore`：`markHistoryStep` → `arriveAtScreen`，在版面效果裡先放回再繪製）；
  別的方式打開的筆記（列表、搜尋、面板、連結）從最上面開始（桌面的捲動容器會比筆記活得久，手機的視窗也是，所以開新頁時主動放回 0；2026-11-18 量到過新筆記沿用上一篇的位置），重新載入也是（記憶只在這個工作階段的記憶體，不存儲、不同步、不寫進筆記，上限 50 筆）。
  **明確的目標永遠贏**：要揭露的行（`pendingReveal`）、要找的字（`hasPendingFind`）、游標交接（`hasPendingCursor`）存在時不放回位置。放回位置的筆記，編輯器不再為游標捲動，游標本身不動。
  **人先動就不跟他搶**：內文還沒到就碰了、捲了或按了鍵，放回游標時不捲畫面，內文多晚到都一樣；明確的目標照樣捲。
  只管這一次開筆記的等待：內文到了之後的下一個動作就解除，切預覽／手寫再切回來照舊回到游標。和上面那條由同一個問題回答（`caretMayScroll`）。
  實測的捲動容器（不是猜的）：桌面是 `.obsidian-main.note-document` 這一個元素（編輯與預覽都是它；`.cm-scroller`、`.obsidian-preview` 在頁面裡不捲動），標 `data-scroll-memory`（`note-edit`／`note-preview`，所以只放回離開時所在的那個檢視）；手機是視窗。
  離開前最後的位置由 `markHistoryStep` 當下讀取（捲動事件可能在畫面換掉之後才送到，那一筆不屬於任何頁面）；其餘靠 `scroll` 事件記錄，換頁的過程中（版面效果到寫入歷史之間）的事件不記。
  並排時用各窗格的導覽項目持有位置，因為一筆瀏覽器歷史可能由另一側寫入，筆記編號也可能重複。`usePaneReading(mainRef, nodeId, view)` 在離開時記捲動，編輯器在同一項目記選取；交換不換項目。剛進入並排（打開第二窗格、視窗變寬）時，左側還是同一篇同一檢視，就沿用目前的捲動，不歸零；換了筆記或檢視才從頂端開始。右欄頁面內的換頁（關係圖換中心、複習換範圍）會 push 一筆，上一頁逐步退回右欄之前的位置（見「視角＋並排」）。頁籤／檢視切換是 replace，不算上一頁。使用者在放回過程中捲動、按鍵、觸控就立刻停手，最長等 4 秒（本文延後載入、圖片撐高）。
- **「返回」先關最上面那一層**：浮層、面板、模式用 `hooks/useEscapeKey.ts` 的 `useDismiss(onDismiss, open)`，Esc 與返回只關最新登記的；`ui/usePopover`（所有 Menu／Popover／sheet）已內建。
  實作是瀏覽器的 `CloseWatcher`（與原生 `<dialog>` 同一個堆疊、不留歷史）；沒有的瀏覽器 Esc 照舊、返回維持離開頁面。手機資訊頁與單頁 RSS 文章沿用 `useHistoryEntry`。並排時文章與同來源連結由各自的窗格處理返回，瀏覽器每層留一筆歷史。
  只聽 Esc 的例外（取色器、全域 Esc、編輯器尋找列）與手勢類在 `dismissStack.guard.test.ts`，只准變少。需要真機驗：Android Brave（PWA）、Samsung Internet 按返回鍵。

## 打開時落在哪

- 「打開時」沒選過的人是**上次離開的地方**；沒有、或那則筆記已刪除、在垃圾桶、看不到，就開最近改的筆記（擁有者 2026-12-25 同意，[#2250](https://github.com/oandy-rgb/Onden/pull/2250)）。已經選過「今天的日記」或「首頁」的照舊。
- 這個預設**不建立**今天的日記：日記只在開日記頁或捕捉時建立。第一次打開維持空白；網址直接指到筆記或頁面時照網址。
- 規則只在 `hooks/useLandingNote.ts` 與 `lib/launchPreference.ts`。

## 指令面板

- **一個字就搜尋**（2026-11-18）：面板的筆記搜尋從第一個字開始（沒有長度下限），與側欄同一個 `reads.notes.search`；離線且內文未下載完時，結果上方說「可能不完整」。

- **查詢有自己的結果與失敗**：每次開啟／query／重試有獨立身分，晚到或取消的回應不採用；失敗保留查詢並提供重試，不當成「沒有結果」、也不當成建立同名筆記的依據。
- **動作完成後才清空輸入**：`PaletteAction` 可回 `Promise`，`false` 表示領域已拒絕並回饋、面板保留查詢（錯誤由 `reportWriteFailure` 去重）；同步導覽或開表單不延後，避免焦點交接錯亂。
  未接 callback 的指令不能視為已實作。
- 方向鍵、原生按鈕啟動、焦點返回與手機關閉共用同一面板；Enter 啟動前消耗預設行為；可用條件讀目前 context，不捕捉開啟時的快照。新增筆記共用快速捕捉入口。
- 側欄、頂欄開關與設定都在面板（`useCommandPalette`）；「前往標籤」呼叫 `useUiMode().showTags()`。
- **「插入貼紙…」**：只在畫面上有手寫頁或白板的貼紙按鈕時才可用（按鈕出現時向 `lib/stickerPanelRequest` 登記、離開時撤掉；面板用到才載入），
  不可用時顯示原因「請先打開手寫頁或白板」；指令只是替按鈕開面板，放置仍走頁面或白板自己的貼上。

## 筆記匯出與剪貼簿

- **匯出不隱含保存**：`useNoteExport().exportNote(format)` 與 `copyMarkdown()`（選單與指令面板共用，回 boolean，false 時選單／輸入保留）。
  文件編輯器可見時用它的草稿，其他檢視用節點正文；slim 列必須補讀成功，不能匯成空文；等待期間換筆記就取消晚到的輸出。成員檢查升起時那次嘗試作廢，檢查完用最新內容重做（`madeBetweenChecks`，白板匯出同一個）；檢查後看不到了，說一句話。
- **排版是後端的唯讀轉換**：`POST /nodes/:id/export-preview` 沿用既有 renderer／主題／安全過濾，沒有寫入、發布或離線重播；舊後端不支援就明確失敗，不退回下載舊正文。前後端要一起部署。
- **單篇 Markdown＝zip 裡那篇**：下載與複製都送 `format: "markdown"`，由後端 `exportedSingleNoteFile` 套 zip 的同一規則；差別只有媒體（單檔改成原伺服器的絕對網址）。
  複製用待定的 ClipboardItem 在手勢內開始寫入（`lib/clipboard`）。
- **結果如實**：剪貼簿接受後才顯示已複製，失敗保留選單並提供 Markdown 下載；PDF 是瀏覽器「列印／另存」，呼叫 print 不等於已存檔；列印從頁內看不見的框框叫出（`lib/noteExportPrint` 的 `printInPage`），上傳的圖片由本頁先取好寫進那份文件（重開文件的框框拿不到瀏覽器版的附件），不開新視窗：Samsung Internet 主畫面模式在新視窗列印會整個當掉（2026-12-07 Tab S9 實測），也不必允許彈出視窗；失敗時不留框框。列印的監聽掛在框框重開文件（`doc.open()`）之後，之前掛的會被瀏覽器清掉；`printInPage` 會回報：框框 30 秒載不完、`print()` 丟錯、Android App（WebView 的 `print()` 沒有作用）都說出來。選單裡選列印會收起選單，手機的底部選單才不會蓋住那句話；
  媒體仍是引用，單篇匯出不能說成完整離線備份。
- 筆記標題列 ⋯ 只列 `NOTE_HEADER_ACTIONS`（歷史、複製一份、複製 Markdown、匯出、顯示、文字樣式、刪除）；`noteActionList` 是「哪些動作成立」的唯一來源，標題列、側欄選單、⌘K 共用，
  不各自組屬性寫入（釘選、顏色走 `lib/data/noteMarkActions`）。手機 ⋯ 是底部選單（`Menu` 的 `sheet`）。模組的筆記指令在 ⋯ 自成一組（`NoteFunctionItems`，擁有者 2027-01-01）。

## 側欄的標籤、建立與拖放

- **標籤與筆記一個入口、兩側**：`SidebarTagTree` 同時是手機筆記首頁的「標籤」分頁（`placement="tab"`）與桌面側欄筆記樹下方可收合的「標籤」區（`placement="section"`，開關 `PREFS.sidebarTagsOpen`）；
  列、選單、排序、隱藏都在這一份。手機分頁為「標籤｜筆記」，記在 `PREFS.sidebarPane`；預設底部列只釘「日程」（`DEFAULT_PHONE_PINS`）。標籤不是導覽目的地。
- 列只列標籤階層，▸ 只展開子標籤；點名稱開標籤頁；右側是直接套用數（`directTagUsage`）：**筆記數加段落數**（業主決定 2026-11-19，與標籤頁分開列筆記與段落的方式一致）——標籤直接掛在筆記上算一個，直接掛在段落上也各算一個，所以一則裡 5 段帶同一標籤算 5，不等於「幾則筆記」；只掛在段落上的標籤不算「沒在用」。段落數是伺服器目錄的 `block_usage_count`。排序每層同規則（`pinnedThenUsed`）：釘選 → 用量多到少 → 名稱。
  篩選框只在標籤多於 `TAG_FILTER_THRESHOLD`（12）時出現。右鍵／長按選單：釘選、從側欄隱藏、重新命名、刪除（`TagDeleteConfirm`）、在裡面新增；重新命名與刪除只給擁有者。
- **釘選與隱藏跟著帳號**：偏好 `sidebarTags`（`services/actorPrefs.ts`），同步機制在 `lib/syncedPrefStore.ts`（本機副本立即生效、離線補送、有未送出的編輯時本機勝出）。
  側欄隱藏只是不列出，標籤照常運作，與標籤自己的「隱藏標籤」（擁有者、全工作區）是兩件事，後者也算進「還有 N 個隱藏的標籤」。
- **拖放**：筆記拖到標籤列＝加標籤（`useSidebarDrag` 的 `data-sb-tag-id`，走 `tagWriter.apply`，放開後附「復原」）；標籤拖到另一標籤＝移到它底下，先經 `TagMoveConfirm`，
  `canMoveTagUnder` 擋自己、後代與現有 parent，伺服器 `assertReparent` 是最後防線。手機長按原地放開是選單，按住移動是拖標籤（跟筆記列同一套手勢）。鍵盤：上下鍵跨筆記樹與標籤區（`NAV_ROWS`），左右鍵展開／收合。
- **放到一則筆記上＝直接搬**（業主 2026-12-31：「對於一般來說都是單純拖拉居多」；取代 2026-12-05 的二選一）：在側欄把筆記放到另一則筆記「上」（列的中間）就搬到它底下，不問；放下後的提示「已移到「…」」帶「復原」，回到原來的上層與順序。
  跨空間照舊先確認（`MoveToSpaceConfirm`）；搬不過去的列不亮、放了沒有作用；放到「兩則之間」照舊排序，放到自己的上層不做事。要同時出現在兩處，用筆記選單的「也放在…」。
- **一個建立面板**：側欄 ＋ 開 `CreateSheet`（手機底部面板、桌面彈出），類型來自 `lib/createKinds`（`tag` 是 `named`：先命名才建立、同 parent 不可同名、只有擁有者看得到）。
  手寫和白板不是另外的類型：「筆記」一列三顆起始分頁按鈕（`NOTE_STARTS`：文字 · 手寫 · 白板），都走筆記這一種的同一個 `run`，只差 `start`；手寫出生就是 `pagedNoteShape` 加一頁空白頁（`@onden/markdown/note-pages`，與 PDF 筆記同一份形狀），離線也能建。
  沒有筆記、沒打開筆記的空狀態（`OverviewEditor`、`OverviewSidebar`）用 `NewNoteChoices` 畫同一份清單裡 `inEmptyState` 的類型，不另寫按鈕。
  「新筆記放在」只有一個值（`lib/newNoteTarget.ts`，`PREFS.quickCaptureTarget`），只有 ＋ 用；快速捕捉有自己的落點設定。建立失敗時面板與輸入保留。
- **整理標籤**：只剩已移除模組的標籤，在那個功能自己的設定頁（`RemovedModuleTags`）。「N 個沒在用的標籤」「名稱相近」那一行已拿掉（業主 2026-12-13「這個刪掉」）：不在側欄、也不在設定；沒在用的標籤從標籤頁刪除或合併。
- **一次性提示是帳號層級**：`hintsSeen`（只增不減，寫回時與伺服器取聯集；帳號清單未知時不顯示），前端用 `useHintOnce(id, legacy?)`；舊的裝置旗標一次性搬入後刪除。
  段落標籤用 `{名稱}`，本文的 `#字` 只是文字；提示文案只說真的會發生的事。

## 移動到…與選位置

- **一個選位置的元件**：`PlacePicker`（搜尋在上；下面是最近用過的位置與依空間分組的樹；搜尋時平鋪、附上層標題，用 `lib/noteSearch.ts` 的 `rankByTitle`：完全相符在前、字照順序跳著打也找得到，有最佳結果的空間排第一）。樹的上限（200 列）每個空間各算，全部合計 1,000 列，但每個空間至少看得到前 10 列（空間超過 100 個時合計會超過）；清單不佔 Tab 順序。選項由 `lib/placeGroups` 決定，每個呼叫者一個函式
  （`movePlaceGroups`、`newNotePlaceGroups`、`tagPlaceGroup`、`parentPlaceGroups`、`pinPlaceGroups`、`noteChoiceGroups`、`dayNoteParentGroups`），規則仍是 `placementCandidates`；
  選擇回報 `{ spaceId, parentId }`，寫什麼由呼叫者決定。`topLabel={null}`＝選的是一則筆記，沒有「最上層」。沒有自己卡片的呼叫者用 `PlaceSheet`（手機底部面板、寬螢幕置中）。
  分支一開始收著，只有目前位置與通往它的路打開；箭頭是 44px 的按鈕，←／→ 開合。最近用過最多 5 個，存這台裝置、分帳號（`lib/recentPlaces.ts`），只列這次有提供的。
  選一則筆記放到白板、網站首頁、關聯欄位、複習範圍的清單不是「放哪裡」（要顯示各自的狀態、數量或只列已發布），仍用各自的清單。
- **「移動到…」**（`MoveToDialog`）：只列原空間，加上「可移出且可移入」的其他空間（`canMoveOut`／`canMoveInto`）；離線時只有原空間。同空間 → 換上層寫入；
  跨空間 → 先進確認畫面（`spaceApi.previewMove` 的 `MovePreviewSummary`），按「移動」才 `spaceApi.move`，成功後再設上層；409 重新預覽，不自動重送。
  「從上層移出」＝選「最上層」，沒有 `unparent` 動作。
- **捷徑（`note_pointers`）的說法**：筆記的 `parent_id` 是「主要」位置，捷徑是「也放在」另一則筆記底下；介面不用「釘選」說捷徑（釘選是排到最上面）。
  筆記選單「也放在…」緊接在「移動到…」下面、同一組；捷徑那一列的選單是「打開本尊」「從這裡拿掉」。側欄主要那一列有捷徑時加小標記「在 N 處」（`lib/notePlaces.ts` 的 `shortcutCounts`）。
  筆記有捷徑時，資訊欄「有關」列出「位置」（`NoteLocations`：主要＋每個捷徑，可點過去；捷徑有「從這裡拿掉」「改成主要」）。放在資訊欄而不是標題下一行：那一行已經有空間、修改時間與標籤，手機上更擠。
  「改成主要」＝`pins.makePrimary`：一般搬移、原本的主要上層變成捷徑（原本在最上層就不留）、刪掉新位置的捷徑；搬移會被 `placementRefusal` 擋下（例如跨空間）或離線時停用並寫出原因。
- 建立面板的「放在」是一行按鈕，點下去選擇器**取代**面板內容（桌面 popover 在外面按時會關閉，不能再疊 Modal）。

## 筆記與標籤頁的視角分頁

- **只有「PDF」或「手寫」分頁的筆記，頁面上方不放筆記名字**（擁有者 2026-12-27：「為啥有標題」「都拿掉」）。名字在筆記清單，改名也從那裡（右鍵或長按 → 重新命名）；加回「內容」分頁的筆記，標題照舊在那一頁。
- 填滿筆記欄的分頁用分頁列下方的剩餘高度，讓內容自己捲動。平板鍵盤開啟時也要保留整列手寫工具。
- 觸控裝置上，手寫／PDF 頁下方的工具列（`InkToolbar docked`）一行會切掉按鈕時換成多行的格子：每顆按鈕都在畫面裡、至少 44px，復原和重做在同一行，顏色與粗細收成一顆。手機寬（工具列 ≤600px）固定兩行、每行最多七顆（業主在 PR #3331 選的）：第一行是繪圖工具（筆、螢光筆、橡皮擦、形狀、手、文字、選取），第二行是顏色、插入、復原、重做、貼紙、更多、放大；其他工具（引用、劃線……）、「預設筆…」與「貼上」在「更多」裡（圖示加文字，貼上只要能編輯就在），用著收起的工具時「更多」顯示選取、選單打勾。哪些收起只由 `InkToolbar` 的 `TOOLS_ON_THE_PHONE_BAR` 決定，沒有「⋯」的工具列不收。選中的底色畫在 44px 裡面，不貼工具列邊緣。橫放（>600px）與白板全部留在列上；手機版面（≤900px）筆記欄鎖在一屏；標題＋頁面＋工具列放不下時（不分直橫，只看可用高度）頁面區保有 380px（欄本身更矮就佔滿整欄），筆記欄改為可捲、標題捲得走，工具列黏在欄底（`ViewTabs.css`）。電腦版與白板的浮動工具列維持一行、工具左右捲。檢查 `inkToolbarPhone.mjs`。

- **一個元件** `components/viewTabs/ViewTabs`：只負責列出、新增、改名、排序、刪除；開著哪一頁由呼叫者決定（`useWorkspaceFocus.selectTab`）。分頁 key：`content`、`canvas`、或檢視 id（`lib/viewTabs.ts`）。
  網址：`lens=canvas` 是白板，`lens=editor&tab=<檢視 id>` 是檢視，都沒有是內容；切分頁用 replace。白板型筆記的內文本身就是白板，其「白板」分頁不能移除。
- **存在伺服器的檢視記錄**（筆記：`content_nodes.collection_views`，標籤同），順序用 `pin_order`；白板存成 `layout: "canvas"` 的一筆（只記名稱、位置、是否隱藏）。
  能存哪些版面只看 `services/viewLayouts` 的 `isStoredViewLayout`。移除白板分頁＝標 `layout_config.hidden`，卡片與版面不動。
- **分頁列＝頁面的標題列**（電腦與平板）：`.center-lens-bar` 是中欄頂端滿寬的一列，切分頁位置不動，左邊分頁＋「＋」（筆記與標籤頁都有，只有「內容」也顯示），
  右邊兩個插槽 `ViewStrip`：`tools`（目前分頁的按鈕）與 `more`（筆記 ⋯），內容用 `ViewStripEnd` 以 portal 放進去，按鈕仍由各自元件擁有。白板全螢幕保留標題列。
- **筆記區只有約 435px 時（平板三欄都開）**：捲動的是分頁清單（`.view-tabs-list`），不是整列；「＋」固定在清單右邊，永遠按得到。清單放不下時兩端用 CSS 漸層變淡
  （`background-attachment: local` 疊色，不用腳本）提示可以滑。版面一律看容器自己的寬度，不加看視窗的 `@media`。
  量測見 `e2e/browser-app/tabletViews.mjs`（1204×714、觸控）；原始碼層的守門是 `test/guards/narrowColumn.guard.test.ts`。
- **手機**：沒有固定標題列，分頁在標題上方（`.phone-view-tabs`，同一個 `ViewTabs`，可左右滑、＋ 在最後）；⋯ 仍在筆記頂列（`NotesMobileTabs`）：按鈕與存檔提示經 `ViewStripEnd` 的 `more` 插槽成為頂列同一列的項目，和返回、位置共用一條中心線；列高只由 `--ac-mobile-note-topbar-height` 決定，只有路徑與路徑＋標題兩種狀態同高。
  唯一例外是手機全螢幕白板，保留 `BoardPhoneNav` 的標題抽屜。
- **手機的標籤頁只有上面一排**（擁有者 2026-12-30 改）：筆記照上一點；標籤頁改用 `PhonePageHead`（返回、同一個 `ViewTabs` 含「＋」、搜尋、「⋯」），沒有第二排分頁。
  「⋯」是 `TagActionsMenu`，手機上另外收「釘選」「重新命名」「功能」（功能列平常不畫）；表格、看板分頁用 `TagPage headOnly` 畫同一個標題與「⋯」。
  標題下依序是說明、一行淡字欄位名（按名字開欄位設定）、筆記清單；什麼都沒有時是一句話與「加筆記」。電腦版不變。
- **「頁面是誰」只有一個答案**：`useWorkspaceFocus` 的 `pageNode`／`pageTag`（開著白板時是白板的主人，其餘是選取的筆記或標籤）；`useViewOwner`、分頁列、手機白板抽屜都吃它，
  在白板上點空白、選卡片、加群組都不改變分頁。
- 分頁列的 `useOwnerTabs` 隨頁面載入。新增視角的選項和欄位預設值由 `AddViewMenu` 開啟時才準備，沿用離線預載。寫入狀態留在分頁列，面板關掉後仍能等寫入完成並切換分頁；等讀取或寫入期間換到別則（或分頁列已收掉），檢視照樣加上，但不切分頁。
- 「＋」只列「設定 › 功能」開著的檢視。選了檢視，面板已有預設答案（日期欄位、封面＝自動、看板的選項欄位）就直接建立，之後在檢視設定改；
  沒有答案時才停下來說明（看板沒有可分欄的欄位）：標籤頁的說明帶「加一個「狀態」欄位」按鈕，加完直接建立看板；筆記頁只有說明（子筆記的標籤不是這個面板能決定的）。
  面板的樣式跟著 `LayoutChooser` 載入（`LayoutChooser.css`），不放在較晚載入的檢視樣式表裡，否則第一次打開會是 66px 寬。右鍵／長按選單：重新命名、往左移、往右移、刪除（需確認）；
  繼承自父標籤的分頁唯讀；沒編輯權的人看得到分頁，沒有 ＋ 與修改指令，桌面仍可開到另一側。
- 右鍵、長按及 Shift+F10 共用同一個分頁選單。選單外框立即接手焦點和關閉，指令由 `TabCommands` 開啟時載入，也會隨離線預載準備好。只記住頁面和分頁鍵，指令依目前的分頁與編輯權更新，切換頁面或分頁已不存在就關閉。
- **每篇記住上次停在哪**：`PREFS.noteViewTabs`（帳號分區，節點 id → `canvas`／檢視 id）；從側欄開筆記回到記住的分頁，點目前已開的那篇或跟隨連結一律顯示內文。
- 非內容分頁用整個筆記區寬度（`OwnerViewPane` 畫模組的筆記檢視，一次只畫一個）；檢視清單由 `lib/ownerViews` 共用。筆記下方「子筆記」只剩簡單清單（`SubNotesList`）。
- **右側面板是「有關｜AI」（擁有者 2026-12-30：「像旁註」，#3920）**：它是「這篇筆記的對外查詢」，只看現在這一篇。電腦永遠在右側面板（筆記下面只留子筆記清單），手機按「資訊」從右邊打開一欄（擁有者 2027-01-01：「使用者預期應該是開右欄」「畢竟圖示是這麼寫的」；取代 2026-12-31 從底部拉出的面板），兩邊同一個元件 `NoteMargin`；不自己收起來、內容不跟游標跳。句子之間的空白（24px，合併負責人 2026-12-31 改的：#3920 寫 32px，做出來 48px 太散）要大過句子和它來源的空白，但小過段和段之間（32px）。**只放使用者自己的字，系統不造句**（擁有者 2027-01-01：「我覺得有關不要顯示太多系統文字」，看過圖後「可以」）：由上到下是提到這篇的句子（先 5 則，可「開在旁邊」；有連結的在前、名字用強調色，只寫到名字沒連結的接在後面、名字不上色）、一列一個名字（`NoteMarginRow`：各功能模組經 `noteFunctionRows` 給的，再加沒有句子可引的連入、連出去、其他關聯，先 5 則），前面的小圖示分種類，圖示的意思只在滑鼠移上去與讀屏時說、標籤（名字與篇數，按了到標籤頁；最近改過的 3 篇；填過的欄位）、最下面兩列「段落」（按了展開）與「完整關係」。不說放在哪個資料夾（筆記上方已經有）、不說標籤有什麼功能（標籤頁有）、不說內文有幾組問答（⋯ 有「把問答做成卡片」）。沒有東西只有一句「還沒有跟這篇有關的東西」。面板只說，不做事：能對這篇做的事（新增任務、做成卡片、網站發布；「播放簡報」不放，擁有者同日：「播放簡報能去掉了」，從簡報分頁或 ⌘K 播）在筆記的 ⋯，自成一組、排在「刪除」上面（擁有者 2027-01-01：「把 ＋ 搬進 ⋯」；取代面板分頁列右邊的 ＋）。「完整關係」是去看東西，是「有關」最下面的一列（擁有者同日：「照建議搬回「有關」」），有關係可看才出現。取代舊的「功能」「標籤」「關係」分頁與筆記下方的反向連結、白板、更多；存著舊分頁名的裝置打開「有關」。手機的那一欄是 `ui/Drawer`：佔寬的 86%，左邊留一條筆記可以點掉；往右滑、×、返回鍵、點了裡面的連結也會關，筆記讀到的位置不動。它只有「有關」，沒有分頁：手機的 AI 只從上排的 ✨ 打開（擁有者 2027-01-01：「重複ai入口」）。⋯ 裡每件事一行字，字本身說得出對什麼做（「當成技能」，不是「開啟」加一行灰字）；要看狀態才能按的（網站發布）打開自己的視窗，選單裡不放狀態。白板、簡報、PDF、手寫按同一顆鈕開同一欄，沒有另一個「資訊畫面」。
- **整個畫面不給雙指放大、介面文字不給選（業主 2026-12-07）**（`styles/global.css`）：根元素 `touch-action: pan-x pan-y`，手指只捲動，瀏覽器的雙指放大整頁與點兩下放大都沒有；
  PDF、手寫頁、白板的雙指縮放是程式自己在兩指放下時接手（`lib/ink/touchSplit`、`useBoardCamera`），不靠瀏覽器，照舊。字要大一點用「內文大小」；瀏覽器協助工具的「強制縮放」仍可蓋過。
  按鈕、分頁、選單、工具列、側欄、頂欄與底部導覽列的字不能選、長按不跳系統選單；筆記內文、AI 回答、歷史、錯誤訊息照舊能選；裡面的輸入框與編輯器把選字還回去。
  發布出去的網站（`html.onden-site`）是給別人讀的，保留 `manipulation`：讀者照樣能雙指放大，只是沒有點兩下的等待。獨立樣式的 404 頁跟 App 一樣，單篇 HTML 匯出則跟發布網站一樣保留雙指縮放。兩條值與兩個守門共用 `src/test/guards/rootTouchRule.ts`。
  桌面的瀏覽器縮放（Ctrl＋滾輪、Ctrl＋＝）不受影響。驗證：`e2e/browser-app/noPageZoom.mjs`（含把舊規則放回去就會放大的對照）。
- **可拖曳清單與分頁的觸控手勢只有一套**（`lib/touchHold`）：按住 `HOLD_MS` 浮起、移動超過 `HOLD_SLOP` 是拖曳、原地放開開選單；新的可拖曳清單用 `beginTouchHold`／`createTouchPressGuard`，
  不自己寫計時；觸控時分頁不帶 `draggable`。滑鼠可拖、右鍵與 Shift+F10 開選單。
  拖曳只認起手的那一指，畫面收掉時用 guard 的 `cancel()` 拆監聽。拖到邊緣自動捲的是實際會捲的那一層（`lib/scrollerAt`）：寬版側欄是清單自己，
  手機是整頁，邊緣取固定頂列（`data-top-bar`）下緣與底部導覽列上緣之間。
- **「內容」分頁可以移除、從「＋」加回（2026-11-16，PDF 頁面提案步驟 1a，`docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md` 第 2.5 節）**：
  任何筆記都可以。「內容」有兩種樣子：**沒有紀錄**（所有既有筆記）＝內建分頁，排第一個、不能改名，選單有「往左移／往右移」與「移除分頁」；
  **「內容」不一定要在第一個（業主 2026-11-23）**：第一次把它移離最前面（或把別的分頁移到它前面）時建立它的紀錄（顯示、不隱藏、帶新位置，需要連線，離線說一句「第一次移動『內容』分頁需要連線」、什麼都不動），之後照紀錄排；沒離開最前面的移動不建紀錄，其他分頁照舊從 0 編號（`lib/viewTabs` 的 `reorderTabs`、`lib/contentTab` 的 `placeContentTab`）。「內容」移走後，沒有記住分頁的筆記開在排第一的分頁（`defaultTabKey`：開在白板的那個，否則第一個看得到的，與 PDF 提案第 2.5 節同一條）。標籤頁的第一個分頁（清單）沒有紀錄可存，不能移動，別的分頁也不能移到它前面；
  **有紀錄**（`collection_views` 一列，layout `content`，`CONTENT_LAYOUT` 在 `@onden/markdown/contract`，只給筆記、標籤的檢視會拒絕；一則筆記只有一列）＝照 `pin_order` 排、可移動，
  `layout_config.hidden` 控制顯示——與白板同一個機制，沒有第二套。**名字固定**：存 `"Content"`，畫面一律顯示當下語言的「內容」，不能改名（「＋」、確認訊息、詢問都這樣叫它）。
  移除＝寫一列 `hidden: true`（沒有紀錄就新建一列，需要連線，離線在確認前就擋掉），**不碰文字**，
  所以搜尋、發布、匯出照舊包含它；確認訊息白話寫「文字還在，只是分頁看不見；搜尋、發布、匯出仍然包含它」。唯一看得到的分頁不能移除；
  **「一則筆記沒有別的分頁可顯示時，「內容」不是收起來的」由伺服器保證，「內容」能不能移除也只有伺服器一個答案**（`services/functionRefs` 的 `contentTabRemovable`：還有沒收起來的其他檢視紀錄，或一塊有卡片卻還沒有白板紀錄的白板，或已退役的白板種類；白板紀錄收起來了就不算）。列出檢視的回應帶 `content_tab_removable`，畫面（`buildViewTabs` 的 `contentRemovable`）只讀它，再加「這頁畫得出另一個分頁」（模組關著的紀錄畫不出來）才提供「移除分頁」。寫檢視紀錄的三個函式（`services/functionRefs` 的 `insertView`／`patchView`／`removeView`）在同一筆交易最後都過
  `keepContentTabShowing`，所以建立、複製、備份還原、別台或 MCP 刪掉最後一個分頁都得到同一個結果，客戶端不補請求。那次清掉 `hidden` 與觸發它的寫入在同一筆交易、同一個事件（`COLLECTION_VIEW_*` 對準這則筆記）之下，別台經同步重送的筆記列（`collection_views` 由資料庫現況組成）拿到最後的旗標；事件的復原資料只記被刪的那一列，所以復原那次刪除不會把「內容」再收起來。MCP 的 `queryView` 只認標籤的檢視，「內容」這一列回「view not found」，不會當資料檢視執行。畫面的保底（`buildViewTabs` 沒有任何分頁時顯示「內容」）
  只給「紀錄還在但這台畫不出來」（模組關著）：那是每次算出來的，模組回來就又收起來。`content` 一則一列只靠服務層（`createNoteView` 已有就回那一列並套用要求的 `hidden`），沒有資料庫層的唯一限制；
  事件重播或復原若造出兩列，畫面取第一列、另一列是死列。這筆紀錄的名字不參與檢視名稱是否重複的判斷。
  **已知的不一致**：隱藏的「內容」唯一的另一個分頁是算出來的白板（有卡片、沒有白板紀錄）時，最後一張卡片離開白板不會有任何檢視寫入，存著的 `hidden` 與畫面顯示會不一致，直到下一次檢視寫入（那時 `keepContentTabShowing` 才清掉）；頁面在沒有分頁可畫時會顯示「內容」，所以不會丟東西。
  「＋」在「內容」被隱藏時第一個列出它；加回＝清掉 `hidden`、排最後（`lib/contentTab.ts` `showContentTab`）。
  **已拿掉的版面（表格、看板、卡片、月曆，#4008）**：紀錄照存、照帶（`@onden/markdown/contract` 的 `isRetiredViewLayout` 是唯一判斷），
  `buildViewTabs` 不給它分頁，指到它的網址或記住的分頁由分頁列落到第一個分頁。伺服器照常接受它（舊版頁面、備份），不讓寫入卡在佇列。
  **分頁順序只有一個擁有者**：`buildViewTabs` 依 `(pin_order, name)` 排（筆記自己那列的檢視是建立順序，`/views` 才依位置）。
  **預設分頁只有一條規則**（`lib/viewTabs.ts` `defaultTabKey`）：開在最前的白板，否則內建「內容」（若在），否則第一個看得到的分頁；
  頁面、分頁列、並排右側都問它（白板分頁自帶 `opensFirst`，舊的白板種類筆記由 `retiredBoard` 帶入，所以每個呼叫者都只傳 tabs）。記住的分頁、瀏覽器歷史、不帶分頁的網址、指令面板「內容」指向被隱藏的「內容」時開預設分頁
  （`useWorkspaceFocus` 一個 effect，到達方式不拘；只在這個工作階段第一次告知一次「文字還在，從＋加回」）；並排的右側同理（`SplitPane`）。
  需要文字落點的動作（反向連結／提及／任務跳到某一行的 `pendingCursor`，搜尋結果與段落引用的 `setPendingFind`；`hasPendingTextJump`／`dropPendingTextJump` 是同一個概念）也走那一個 effect（它只信這則筆記自己的分頁，不讀同一次提交裡還屬於上一則筆記的畫面狀態）：被隱藏就先開預設分頁、問一次「這則筆記沒有內容分頁，要加上嗎？」，
  否、拒絕或人已離開＝丟掉這次跳轉並清掉 `pendingCursor`；唯讀成員不問、不指向「＋」，說「文字被收起來了，你沒有權限把它加回分頁列」（`lib/contentTab.ts`，延後載入）。並排窗格「開在右邊」、側欄拖放等仍寫死開「內容」，並排改寫時一併換掉，這次沒改。
  複製筆記帶著「內容」那一列（連同 `hidden` 與位置）。舊版客戶端不認得這個 layout，會多顯示一個叫「內容」的檢視分頁（不論是否隱藏），
  點開只說「這個檢視的版面不支援」；刪掉它＝刪掉這一列，新版的「內容」就回到內建樣子（文字不受影響）。

## 視角＋並排

兩側的功能頁共用 `workspace/PaneView`。頁名、拖曳方向與圖上選取取自同一個目的地。第二側只有筆記或標籤才掛載版本紀錄與筆記工具列。
標籤和筆記的分頁也由 `PaneView` 依目前分頁選擇。白板保留自己的畫面，筆記檢視（簡報、手寫）優先於標籤成員清單，標籤自己的內文仍是說明。兩側沿用所在頁的導覽與同一套欄位編輯權限。
兩側筆記共用 `workspace/PaneEditor`。只有正在顯示工作區首頁的內文分頁才讀取最近筆記、釘選與任務。交換不改變各頁開啟筆記與日記的目的地。
首頁上方的清單最多占含分頁列欄高的 40%，手機用可見高度，長標題換行，清單和正文各自捲動，鍵盤仍能走到最後一列。

全域關係圖的選取由各頁的 `node` 決定。局部圖的中心另存於 `focus`。交換、返回與關閉右頁時，選取跟著原頁走。

- 一個窗格放一個目的地 `PaneTarget`（`lib/splitView.ts`）：`{ kind: "note", id, tab }` 或 `{ kind: "page", mode, focusId?, moduleAddress?, nodeId? }`（頁面內的位置：關係圖中心與選取、模組頁的 `m=`，例如複習範圍）。A 是工作區，B 是第二個窗格。位置、歷史、網址與交換都由 `useSplitView`（配 `splitViewStore`）決定，呼叫端只問「使用中的窗格」，不自己判斷左右。`splitView.swap()` 只改排列，避免重開筆記遺失選取與組字；歷史、焦點與捲動跟著實例。網址與指定側開啟才換算畫面左右。
  開法集中在 `lib/splitViewStore.ts`：`splitDrag`（視角分頁、側欄筆記、導覽列功能、兩側頁名的拖曳都用它決定落點）與 `requestSplitOpen`。Esc 取消拖曳。
  共用筆記清單與標籤樹依作用窗格標出目前頁面，展開該頁的父層。作用窗格沒有對應筆記時清除標示，保留另一側自己的選取。
  頂欄、設定和指令面板共用作用窗格的功能入口。指令啟動時決定筆記與去向，對話框晚回覆也沿用原窗格。頁內導覽和歷史還原則由各頁自己處理。
  編輯器、白板卡片、功能頁、標籤成員與已存檢視由 `useSplitView.linkDestination` 在點擊時決定開啟位置。一般連結留在原頁，Ctrl／⌘ 點連結開在另一頁。等候建立或解析期間縮到單頁時，在可見頁開啟。
  放置提示框就是可放入的範圍。單頁時用容器的一半，並排時貼齊目的頁，避開側欄、資訊欄和分隔線。每次移動和放開都讀提示框當下的位置，提示框未出現時不開啟。
- 拖入功能頁時資訊欄預設收起。使用者可在筆記側手動開啟，切換到功能頁時不為未選取的筆記保留空白欄位。切回筆記依原先偏好與可用寬度顯示。日程頁用 `usePaneSize` 量行事曆本身。窄桌面窗格用單欄、月曆和篩選選單、可展開的下方待辦與日記，收合狀態不覆寫寬版偏好。週曆保留桌面的時段操作及訂閱行程。桌面各欄寬都要看得到七天，開啟左右面板後依每個日欄的實際寬度優先保留行程標題。
- **手機的行事曆**（≤900px）：分頁列下只有一列「‹ 日期 ›」加 週｜月；日期本身打開 `ui/DatePicker`（今天、明天、挑一天）。「待辦」收成底部一行（名稱與數量），點一下展開，這台裝置記住（`PREFS.tasksTodoUnfolded`），「一天」與「行事曆」同一個選擇；時間格拿走其餘高度、自己捲。左右一滑換上一個／下一個天、週、月（`hooks/useSwipe`：螢幕左右 24px 留給系統返回，停住超過長按時間才動的是拖曳或畫時段，能左右捲的區塊照捲）。窄週的格子只寫標題（上課時間由位置看）；一天裡三件以上並排時藏時間與計時鈕。「到期」放在時間格上方，最多約兩列高、自己捲；手機橫拿看多天時只有日期列黏在頂端，到期與「這天要做」跟著時間格捲走。窄週不畫訂閱的行事曆行程。
- 並排筆記共用 `ViewStripBar` 和 `ViewTabs`。每側顯示可拖曳的頁名、分頁、新增與該頁操作。交換和關閉放在共用頂列。資訊面板在兩頁最右側，交換前後都不佔任一頁的內容寬度。
  單頁的「並排」開啟同篇的第二頁，原頁回到編輯，第二頁先預覽。開啟後各頁只切換自己的編輯與預覽，關閉由共用頂列負責。
- 並排功能頁也用 `ViewStripBar`。兩側都能拖曳頁名交換，入口跟著畫面上的左右位置。分頁和按鈕仍由功能頁自己提供。開關並排只增減頁首，保留原本的功能頁和操作狀態。單窗格不顯示這列。第二頁和資訊面板共用扣除頂欄後的可用高度，載入期間也沿用同一規則。 單頁也使用並排根容器，樣式隨工作區載入，第二頁的程式才在需要時載入。
- 兩側用 `OverviewEditorHost`。比起各自維護標題、文字和重試狀態，`drafts.useSnapshot(node.id)` 只訂閱該筆記的同一份快照；檢視切換歸窗格。同篇並排右側先預覽，可切回編輯。存檔鍵只存作用側。
- 每側的筆記路徑都能替該頁設定或更換上層。共用的 `OverviewEditorHost` 接上 `nodeActions.assignToGroup`，由 `NoteBreadcrumb` 傳入該頁的筆記編號。唯讀筆記只顯示路徑。
- 點「有關」裡的白板名字，原窗格開啟該白板的分頁。即使交換過兩側，也依點選的白板編號開啟，保留另一側的頁面。
  同一功能頁、白板或已存檢視可以同開。兩側各記目前位置與前後歷史，交換時整組移動（在畫面上只改順序）。白板的鏡頭、選取和復原屬於各窗格，布局由白板共用。
- ⇄ 只改兩個窗格在畫面上的順序：DOM、編輯器、閱讀位置與各自的歷史都留在原窗格，只有網址、拖放落點與分隔線換算成畫面左右。✕ 關**使用中的那一頁**（頂端有色線的那頁），不管它在哪一側，按鈕名稱寫它會關掉誰（「關掉『任務』」；業主 2026-12-22「我建議關閉是關當前頁面，而不是固定右邊」）。
  呼叫端只用 `useSplitView` 的 `closeActive`／`activePage`。關第二窗格時另一頁原封不動；關工作區那一頁時，第二頁要搬進工作區（兩個窗格不能互換 React 元件），會重新掛載：
  筆記、分頁、編輯／預覽、前後歷史、捲動、選取、編輯器復原紀錄（`ReadingPlace`）帶過去，元件自己的暫時狀態（白板鏡頭與復原、功能頁的捲動與展開）不帶。`Ctrl+\` 不變：開旁邊／關第二窗格。
- 刪除第二窗格正在顯示的筆記：依側欄順序開下一篇、上一篇或父筆記；伺服器拒絕時只還原仍停在接替頁的窗格。另一台裝置刪除時，等工作區載入並確認存取權後再選仍可讀的鄰居。
- 狀態：帳號偏好 `splitPane`（`follows: deviceKind`，手機與桌面各存一份）＋網址 `&right=…`。網址決定兩頁內容，寬度取自帳號偏好；交換時偏好記的是畫面右側那一頁與左側比例，重開後順序不變。偏好載入前已調整分隔線、交換或關閉時，以這次操作為準。
  `right=` 有兩種寫法：簡寫（`note:<id>:<tab>`、`page:<mode>`）；頁面帶著頁內位置時寫成跟主頁一樣的整段網址再編碼（`right=view%3Dgraph%26focus%3D…`，`useUrlLocation` 的 `readRightFromUrl`／`paneSearch`）。
  帳號偏好仍只存簡寫，所以重新整理靠網址留住頁內位置，換裝置只回到那一頁。
  右欄頁面讀自己的頁內位置要經 `PanePageContext`（`lib/moduleAddress.ts`；`useModuleAddress` 與關係圖已接），不讀主頁的全域值；改位置用 context 的 `change`，經 `navigate(…, { history: "push" })` 新增一筆歷史，
  所以上一頁會逐步退右欄。這是提案 [panes-as-pages](../architecture/proposals/panes-as-pages-2026-11-16.md) 3.4「每個窗格各有歷史」的一小部分（只有右欄頁內換位置；右欄換目的地仍是取代），
  「歷史紀錄記哪個窗格動的」還沒做。
- `lib/paneWidths.ts` 的 `fitSplit` 扣掉側欄、資訊與分隔線後，各側內容至少 360px。拖曳、鍵盤與顯示共用同一限制；收起輔助欄仍不足時只顯示單頁，放寬後恢復偏好。
- **手機不並排**：「這台裝置能不能並排」只有一個答案 `canSplit()`（與 `useIsMobile` 同一判斷）；手機不套用 `splitPane` 與 `right=`，也不寫回帳號。視窗縮到手機寬度（≤900px）再拉回時，已存的右欄會恢復，但兩側前後歷史重置、使用中窗格回到左邊。
- `useSplitView` 的 `openActiveNote(id)` 供共用側欄與搜尋；點擊或聚焦內容切換使用側，頂欄與側欄不搶走它。`useUrlSync` 依前進／返回方向請使用側移動，返回無路時收起並排。詳見[並排定案](../architecture/proposals/panes-as-pages-2026-11-16.md)。

## 資訊欄、標題區與段落工具

- **資訊欄兩個分頁**（`lib/infoPanel.ts` 的 `InfoTab`）：有關｜AI（沒開 AI 或在手機只有「有關」）；預設由 `initialInfoTab` 決定，手動選的記在 `PREFS.infoPanelTab`。各模組列的名字與 ⋯ 裡能做的事同一個資料型別 `NoteFunctionRow`（`modules/types.ts`），
  各模組自己提供（`noteFunctionRows`、`noteCommands[].row`），面板與選單不寫 if；網站模組的是「已發布到網站」一列和 ⋯ 的「網站發布」。`noteHeaderAction` 只剩技能模組使用。
  手機（≤900px）的資訊鈕留在標題列，按下去從右邊打開那一欄。
- **這則本身的資訊在筆記上**：字數、閱讀時間在 ⋯ 選單最上面（`NoteStatsBlock`）；標題下一行灰字 `NoteMetaLine`（空間小標籤 `SpaceChip`、唯讀、來源、修改時間、`TitleTagRow`）；
  `NoteEditedLine` 顯示「AI 改過 N 次」。欄位結構屬於標籤，筆記只填值（`NodeAttributesPanel` 沒有自由新增列）。段落跳轉的目錄是內文右側的 `NoteEdgeOutline`（3 個以上標題才出現，手機不顯示）。
- **段落工具只有一份清單**：`lib/toolbarLayout` 的 `PARAGRAPH_TOOLS`；手機格式列、選取列、桌面把手選單都由 `useParagraphPanels().tools` 產生，只決定面板開在哪一側；每顆都能在「設定 › 工具列」開關排序。
  會開面板的按鈕按下時記住段落範圍（`lib/editorParagraphFrame`），面板的動作都作用在記下的範圍。「加標籤」讀 `lib/tagFunctions` 的 `blockFunctions`，不另寫分類。
  桌面的入口是滑鼠旁的單一把手 `ParagraphHandle`（觸控與手機不顯示；唯讀筆記只給讀取類項目）與 `Alt+P`（`paragraph-menu`）。
- **嵌入編輯面板**：編輯器裡 `![[…]]` 的顯示一律是明確動作（方向鍵進該行、行尾細條、手機長按、「編輯嵌入語法」），點嵌入開 `EmbedEditSheet` 編輯來源筆記中被嵌入的範圍
  （`@onden/markdown` 的 `embedEditable`）；保存沿用白板卡片路徑（`useCardDraft`），被拒絕就留在面板並保留輸入；來源不可編輯時唯讀並說明原因。

## 空間與成員（設定）

- 左「空間」右「成員」（人與 AI 角色）互相連動：選空間看誰在裡面、選人看他在哪些空間，權限選單附一句後果；改權限、加入、移出立刻生效並給「復原」提示，刪除空間與移出工作區才確認。
  最上面一句白話（`sentences.ts`）說誰看得到。空間的設定在左欄清單下，工作區層級的人設定在右欄那個人底下。
- 寬版兩欄、窄版兩層，以設定內容區寬度（`TWO_COLUMNS_MIN`＝680px）判斷，不是視窗寬度；窄版先收合空間清單，兩種版面用同一組 `SpaceList`／`PeopleList`。裝置直接列在擁有者本人名下，可收合。同步狀態涵蓋整台裝置，不能推測個別空間進度。
- 設定視窗每一頁同樣大（`settingsPageSize.guard.test.ts`）；`Menu`／`Popover` 在 Modal 裡渲染進最上層 Modal（`floatingHost`），否則會被 `<dialog>` 蓋住。用字不露 git／金鑰／id。

## 手機底部 sheet 與輸入

- **手機（≤600px）貼底的面板一律用 `components/ui/Sheet`**（或選單的 `<Menu sheet>`／`<Popover sheet>`）；不自己寫圓角、safe-area、鍵盤處理，外觀記號在 `ui.css` 的 `--ui-sheet-*`；
  守門 `sheet.guard.test.ts`。`steady` 讓高度固定（有搜尋過濾清單的 sheet 一律用）；鍵盤高度由 Sheet 內的 `useVirtualKeyboard` 處理；601px 以上預設置中，貼底用 `desktop="bottom"`。
- **面板一個動作只動一次**：視窗因螢幕鍵盤或轉螢幕改變大小時，`Sheet` 與停靠面板在那一格不做動畫（`ui/withWindow`）；出現動畫只播一次。
  逐格檢查：`e2e/browser-app/phoneEveryPanel.mjs`（新面板加進它的清單）。
  手機面板開著時，需要立即顯示的通知在同一個對話框內排在卡片上方，通知和卡片各自可捲動，避免關閉或復原按鈕遮住輸入框。
- **Android 鍵盤讓版面縮小**：viewport 帶 `interactive-widget=resizes-content`（`appShell/head.ts` 的 `KEYBOARD_RULE`，每個 shell 都有）。游標只被**人造成的交易**捲進畫面，視窗縮放、
  鍵盤高度變化、visual viewport 平移永不捲動；擁有者是 `lib/editorKeyboard.ts`（編輯器端）與 `hooks/useEditorKeyboard.ts`（React 端）。沒有 resizes-content 的（iOS Safari、平板 Chrome 的「桌面版網站」，不看 user agent，看「版面沒縮但 visual viewport 縮了」＝inset ＞ 0）visualViewport 用來擺工具列，也算進游標的底邊距：筆記欄的底還在視窗底、被鍵盤蓋住，所以邊距＝筆記欄底到工具列頂（含鍵盤高度）＋間隙（`barClearancePx`）；整頁捲動（手機寬度）時 CodeMirror 從視窗底部量邊距（不是從可視區底部），所以工具列與最後一行下面舒適空白的邊距都含鍵盤高度。兩種瀏覽器都保證游標落在工具列上方。Chrome 在人打字後自己平移 visual viewport、工具列跟著升起時，只在「平移緊接在 `beforeinput` 之後、靜止 6 個影格、游標行在工具列下」才補一次「nearest」（每次輸入一次）；單純的平移（手捲）仍永不捲動。檢查 `typeAtTheEnd.mjs` 的 panning 情境（實機 Tab S9 補測抓到）。
- **程式把焦點還給寫字的欄位一律走 `lib/documentAccess` 的 `focusKeepingCaret`**（現在只有成員資格檢查結束時的 `GateTypingBuffer`）：編輯器自己接手，照它記得的游標
  （期間的遠端修改已算進去）拿回焦點；直接 `focus()` 會讓瀏覽器把游標放到筆記開頭，打到一半的句子就落在那裡（2026-12-24）。
- **焦點、游標落點、捲動都歸編輯器**（`lib/editorTouch.ts` 管落點）：附在編輯器旁的浮層按下去不拿走焦點，共用層做一次（`usePopover` 的 `keepFocus`，表面外的按鈕用 `components/ui` 的 `keepFocus`）。
  守門規則 `fe-keyboard-state`、`fe-focus-steal-guard`、`fe-editor-scroll-margin`（`test/guards/allowlist/fileRules.ts`）。需要真機：Android Brave 按 `/` 選單邊緣不收鍵盤、點最後一行下方游標只落一次。
- **鍵盤分段升起（2026-11-20，Tab S9 的三星鍵盤多一排工具列、升得慢）**：「鍵盤開好了」是鍵盤**大小**（`useVirtualKeyboard` 的 `size`，resizes-content 下 `height` 恆為 0）靜止 250 ms 之後，每次大小變化都重新計時，平移不重算也不捲動；
  之後才做一次「nearest」。檢查 `e2e/browser-app/caretClearOfBar.mjs` 在 Pixel 5 與 1204×714 平板各跑瞬間升起與分段升起（150、+120、+80 px，各隔 300 ms）。
- **統一做法（2026-11-20，業主在 #1931 同意）**：①resizes-content 的瀏覽器上，筆記欄在工具列處結束（`html[data-kb-bar]` 加 `--ac-kb-bar-height`，`global.css` 讓 `.obsidian-main` 的 `margin-bottom` 等於工具列高），
  瀏覽器原生與 CodeMirror 的游標捲動都停在工具列上方；`barClearance` 改成「工具列蓋住捲動區底部多少」＋間隙（`barClearancePx`），捲動區本來就止於工具列時只剩間隙；沒有 resizes-content（iOS）仍用 visualViewport 與 inset。
  ②任何單擊（文字、空白行、最後一行下面）由編輯器放游標並做一次「最近」捲動（`lib/editorTouch`）；長按、雙擊、連結與控制項、輸入法、S Pen 維持原生。
  點最後一行下面（手指與手寫筆）：文件尾多一行空行、游標放上去；最後一行是一般文字時就像在行尾按 Enter，是清單、標題、圖片、表格等區塊時前面再留一個空行；最後一行已經是空行就只放游標，所以重複點不會一直多行（擁有者 2026-12-06：「問題是不要重複新增，不是不要新增」；`lib/editorAfterBlock`）。滑鼠不變。
  ③鍵盤打開後的那一次捲動等「捲動區與鍵盤大小連續 6 個影格都沒變」（ResizeObserver＋`size`），不用固定毫秒；一次鍵盤打開只做一次（鍵盤再變大才重做）。實際等待：60 Hz 約 100 ms、120 Hz（Tab S9）約 50 ms、掉到 30 fps 約 200 ms；一次長任務只算一格（延後但不縮短），所以太早做的那次會被之後的大小變化再做一次補正。隨機組合測試的步間停頓取 40／150／300 ms。
  ④`@codemirror/view` 6.43.1 → 6.43.15（它要 `@codemirror/state` ≥ 6.7.0，所以 state 也到 6.7.6，鎖定檔只動這兩個套件；測試環境 happy-dom 要在編輯器更新中把 `selectionchange` 事後送達，見 `test/setup.ts`）。
  ⑤「鍵盤曾開」只屬於它被看到的那次寫字：上一次寫字結束時關掉的鍵盤，不會讓下一次點擊在鍵盤升起前就被當成「鍵盤關了」而離開編輯器（隨機組合測試抓到）。
  檢查 `e2e/browser-app/caretKeyboardMatrix.mjs`：點的位置 × 鍵盤升法 × 尺寸（Pixel 5／1204×714）隨機組合，種子每次隨機並印出，`--seed` 重播；在 main 上紅（種子 424242 九項、種子 7 八項）。
- **寫到底不黏底，由版面幾何達成（2026-11-20，業主：「打字時最下面不要突然塞幾行空白」）**：resizes-content 的瀏覽器（Android 的 Chromium 系與 Firefox；以鍵盤造成的 inset 為 0 判斷，不看瀏覽器名稱）
  **沒有**會出現或長大的結尾空間（電腦沒有觸控工具列，結尾空間照舊在最後一行靠近底部時出現）：筆記欄止於工具列，最後一行捲得到工具列正上方，底部只靠編輯器本來就有的固定 padding（`.md-editor-cm .cm-content` 的 70 px），從載入到最後一個字都不變。
  沒有 resizes-content 的（iOS）才用 `editorEndRoom`，而且只在鍵盤停住時一次放入（大小 = 鍵盤＋工具列，鍵盤本身變大才加大），不再等游標靠近底部才出現，打字中不變；結尾空間的大小不再當作游標的捲動邊距（邊距只取可見高度的三分之一，64–220 px）。
  檢查 `e2e/browser-app/typeAtTheEnd.mjs`（Pixel 5、1204×714 平板、iPhone 視窗；長筆記與短筆記；在最後一行打字加 Enter 十次：頁面高度每次只多一行、最後一行完整在工具列上方）；在 main 上紅（Android 有結尾空間；短筆記第一個 Enter 讓頁面一次多 247 px）。
- **短高度打字版面（2026-11-20）**：寫字、鍵盤開著、可見高度低於 520 px（`SHORT_VISIBLE_PX`；平板橫向鍵盤開著約 364）時，頂欄與筆記的分頁列讓路（`html[data-typing-short]`，`global.css`），
  文字多拿到它們的高度；狀態來自同一個鍵盤擁有者（`useEditorKeyboard`），殼只讀這個屬性，沒有第二個偵測器；游標那行在筆記往下捲過時不動（`keepCaretLineStill`），
  在筆記最上面時文字跟著欄位上移那兩列的高度（頂端之上無處可捲）。返回鍵、編輯器自己的工具列不變。檢查 `e2e/browser-app/shortTypingLayout.mjs`。
- **編輯功能列何時出現（2026-12-21，#3051）**：寫字中且（手機版面 ≤ 900 px，或主要指標是手指 `(pointer: coarse)`，或**螢幕有觸控但主要指標不是手指、而且螢幕鍵盤真的升起了**）。
  第三條給寬的平板：接了滑鼠、觸控板、觸控筆或系統這樣回報時，`(pointer: coarse)` 是 false，只靠它功能列與短高度版面（同一個 `barUp`）都不出現。
  「螢幕鍵盤升起」只能從可見高度變小推，而變小也可能是拉矮視窗、下方停駐開發者工具、分割螢幕、捏合放大，所以規則寫在**一個純函式**（`lib/screenKeyboardSteps.ts` 的 `stepScreenKeyboard`，轉移表在檔案開頭，`hooks/useEditorKeyboard` 只餵事件、讀結果）：
  升起是相對**手指或筆按進編輯器那一刻**的可見高度（不是「曾看過的最高」），在按下（或之後取得焦點，取較晚者）之後的時間窗內少了超過 150 px、寬度沒變、沒有被捏合放大，才算鍵盤；
  時間窗 `RISE_WINDOW_MS` 3 秒、第一段太小（≤ 150 px）但已經開始降時**每次按下最多延長一次** `FALLING_EXTEND_MS` 1 秒（所以最長約 4 秒；一個每 0.9 秒矮 10 px 的視圖延不下去），**兩個數字都是暫定值，沒有實機量測**（repo 只記錄 Tab S9 的三星鍵盤分段、升得慢，測試用 300 ms 一段、約 0.7 秒到位）。
  窗內再按一次（手指或筆）時，比較的基準取「舊基準」與「這時的可見高度」中較高的那個：晚升起的鍵盤收起、不到 3 秒又點一下，不會拿比現在矮的舊高度當基準，功能列才回得來。
  認定之後就不再被滑鼠按下清掉（接滑鼠的平板在編輯器裡點一下移游標，功能列與焦點都不變）；只在可見高度回到按下前的水準（150 px 內）或離開編輯器時結束，收起照舊 350 ms 後離開編輯器，閃一下（切輸入法面板）不會讓功能列與短版面來回。
  沒被認定為鍵盤的高度變化，永遠不出功能列、不進短版面、不會讓編輯器被 blur。
  取捨（照實）：(1) 按下之後時間窗內的縮窗或分割畫面分不出來，仍會被當成鍵盤，還原時編輯器會被 blur；(2) 比時間窗晚升起的鍵盤、輸入法自己的按鈕叫出的鍵盤抓不到，**再點一下編輯器也不會出現**（升起是相對按下那一刻的高度，這時已經矮了）；要有功能列，得先把鍵盤收起、隔 3 秒以上再點（main 在這類裝置上任何時候都沒有功能列，這不是更差）；
  (3) 從別的輸入框（標題）帶著鍵盤點進編輯器：別的輸入框有焦點時，比較的基準改成最高的那個，所以按下當下就認定、功能列立刻出現、頂端列收起，文字會上移一次，那一下可能點歪；
  (4) 已認定鍵盤後寬度變了（旋轉、分割畫面）會回到 idle，功能列和短版面一起收掉，編輯器照舊 350 ms 後被 blur（在 main 上同一步驟，主要指標是手指的平板也一樣 blur：功能列 false、焦點 false；主要指標不是手指的平板 main 根本沒有功能列，沒有可比的）；(5) 編輯器掛上時鍵盤已在、又沒有輸入框有焦點，分不出是鍵盤還是小視窗；(6) 鍵盤只蓋在頁面上、兩個高度都不變時沒有訊號。檢查 `e2e/browser-app/keyboardBarTabletLandscape.mjs`、`lib/screenKeyboard.test.ts`、`lib/editorKeyboard.test.ts`。
  **讓開與回來有短動畫（2026-12-21，擁有者：「我的感覺是上面那塊突然消失」）**：版面仍在屬性一設上就切換（頂端列本來就是 `fixed`；分頁列改成不佔位的絕對定位、貼著欄的頂端），
  正文在第一格就拿到最終高度，所以游標那行的補償只做一次、不隨動畫逐格重排；兩條列只做 200 ms（`--ac-duration-panel`）的 `transform`＋`opacity` 滑出淡出與滑入淡入，
  之後 `visibility: hidden`（看不見的列不能被聚焦或讀出），動畫中 `pointer-events: none`。套用既有的動態系統（§4.16）：時間 `--ac-duration-panel`、回來 `--onden-motion-ease`，寫法同 `.ui-sheet-dock`；離開用 `--onden-ease-leave` 是實作者的選擇，擁有者還沒決定；另兩個選項是離開也用 `--onden-motion-ease`，或另加一個跟著鍵盤的時間 token；「減少動態」不另寫規則，沿用 `theme-tokens.css` 那條統一的規則（過場 0 秒；OS 與 `html[data-reduce-motion]` 都適用）。
  檢查 `e2e/browser-app/typingShortMotion.mjs`（每一格量游標那行、筆記欄高度與兩條列的 opacity）。
  **和鍵盤一起起跑（2026-12-21，擁有者問：「能不能改成跟著鍵盤同步往上」；以下是實作者的作法，擁有者沒有決定這個作法或數值）**：
  能不能逐格同步，目前無法下定論：網頁的標準介面（`visualViewport` 的 `resize`、`navigator.virtualKeyboard` 的 `geometrychange`、`env(keyboard-inset-*)`）都沒有提供逐格進度，但 Chromium 內的兩處說法不一致
  （Android Chrome 的 `CompositorViewHolder` 說鍵盤動畫開始前就以最終 inset 排版、`onProgress` 是空的，也只在 `overlays-content` 才把鍵盤位置傳給網頁；`VirtualKeyboardState` 卻提到 `resizes-content` 會容納動畫中間格）；另有一則 WebKit 的單一回報（2023 年，iOS Safari 在瀏覽器介面展開時到動畫結束才改 visual viewport），那是另一個平台的資料，不是和 Chromium 矛盾，
  要用實機量測才知道（探針頁沒有放進 repo）。在量到之前只做「同時起跑」：`useVirtualKeyboard` 記住這個寬度下鍵盤升起後的可見高度（`rememberedOpenHeight`，唯一的記錄，沒有第二個偵測器），`useEditorKeyboard` 在取得焦點、鍵盤還沒量到時，
  若記錄低於 `SHORT_VISIBLE_PX` 就先設 `data-typing-short`；`GUESS_MS` 內鍵盤沒來就撤回，等待期間可見高度完全沒變小才忘掉記錄（實體鍵盤不會每次點都閃一次），來了就交給量到的值。
  `GUESS_MS = 700` 與總長上限 `GUESS_MAX_MS = 2500` 都是暫定值，沒有任何實機量測的依據。鍵盤大小每變一次，等待就重新計時，第一段還沒過 150 px（還不算「開著」）也算（分段升起、段間有停頓時不會中途把兩條列放回來又收走）；限制：兩段之間停頓超過 `GUESS_MS`，兩條列還是會回來一次，但已經升起一段就不會忘掉記錄，下次點進文字照樣先收；等待期間鍵盤收起也會重新計時，兩條列最多多藏 `GUESS_MS` 才回來。重新計時有總長上限：從預判開始起算最多 `GUESS_MAX_MS`，大小一直變動（間隔都小於 `GUESS_MS`）也不會讓兩條列一直藏著（沒有上限時審查量到 8 秒），到了上限就交給量到的值（鍵盤真的把可見高度壓到 520 px 以下就仍是短版面）。
  不預判的情形：「減少動態」開著（OS 或設定，`reducedMotion()`）時完全不預判，因為沒有動畫可以重疊，預判錯（實體鍵盤）在減少動態下還會觸發 #3059 的游標行跳動；縮放（`visualViewport.scale` 不是 1）時的高度不當成鍵盤高度記錄（否則放大後的下一次點進文字會白白出入一次）。
  收起時本來就是失焦或量到高度變大就回來。時間與緩動不變（`--ac-duration-panel`），沒有新的數值。檢查 `e2e/browser-app/typingShortAnticipate.mjs`（含「慢速分段升起」情境）與 `lib/editorKeyboard.test.ts`。
- **紙在兩種主題都是白的（2026-11-20，擁有者：「紙應該要白色的吧」）**：手寫頁、PDF 頁、嵌在筆記裡的手繪圖（`styles/embeds.css` 的 `.md-drawing-picture`）、引用的手寫區域，底色是 `--ac-pure-white`（`#fff`，兩種主題相同），
  筆跡用存下來的（淺色主題）顏色畫，**不**反轉；周圍的介面仍跟主題。`lib/ink/color.ts` 的明度反轉只給吃主題的面（白板畫布）。筆預設近黑。守門 `inkPaper.guard.test.ts`；`handwritingTab.mjs` 在深色主題量畫布像素。
- **並排開同一張手寫白紙**（2026-12-19）兩個畫面共用一份 `InkNotebook` 與 `InkSaver`。筆劃完成就重畫對側，復原和重做共用，工具、縮放和捲動各自保留。最後一側離開時釋放，從歷史還原時重讀。這批只接沒有 PDF 頁面清單的手寫分頁。
- **手寫／PDF 頁與筆工具列在筆記欄置中**：`.view-pane-fill` 左右都是頁面留白（`--ac-page-gutter`）；原本跟表格一樣從 `--view-start` 起算，1204 寬時左邊離螢幕邊 134 px、右邊 24 px。檢查 `handwritingFillsHeight.mjs` 的置中斷言（含 1204×714 側欄開／關）。

## 編輯器的畫法與輸入清單

- **行內符號只淡化不隱藏**，文字本身永遠不改；整塊的東西三種畫法各選一種（都在 `lib/editorRendered.ts` 這一組）：永遠是成品（勾選框 `lib/editorCheckboxes`，點一下走 `taskToggleEdit`）、
  點了才變原文（表格 `lib/editorTables`、嵌入、公式）、只加樣式不換字（提示框 `lib/editorCallouts`）。輸入法組字中（`composingField`）三樣都不新增、移除或替換 widget。新增「畫成品」的東西先選一種。
- **任務字（`{task}`）一次寫好框**：套用任務字時，同一次編輯（一次復原）給那一塊勾選框（`@onden/markdown` 的 `taskBoxEdit`，伺服器 `syncTaskLine` 共用）。
  好幾行組成的一段（中間沒空行）一行一件：每個非空行變成 `- [ ] 那行 {task}`，段落原有的標記帶到每一行，完成後提示「已建立 N 件任務」；最後一行只有標籤（Enter 後才打 `{task}`）時，上面每行帶標籤、刪掉只剩標籤的那行；本來就寫成 `[ ] …` 的行只補 `- `。
  伺服器端同一規則：在日程頁勾選或排時間給一件還沒有框的「好幾行段落」任務，筆記會拆成好幾件，只有第一行跟著變，其他行成為新的未完成任務。
  標題與引用做不到：不寫標籤，提示原因（`taskTagRefusal`、`taskNotice`）；手打的 `}` 保持原樣但同樣提示。
- **內文的 `#` 永遠只是 Markdown**；段落標籤輸入入口是 `{`（`detectPopupTrigger` 的 `blocktag`）。所有輸入清單（`{`、`((`、`[[`、`@`、`/`）共用 `popupBlockedAt`（`lib/editorCompletion`，讀語法樹：
  程式碼區塊、行內程式碼、公式不跳；```` ```steps ```` 例外；沒關上的行內 `$` 不擋）。建議順序由 `getCompletions` 擁有。
- **小功能**：標題收起只是顯示（`lib/editorFold.ts`，快捷鍵 `Ctrl+Shift+[`／`]` 只綁標題收起，不用 CodeMirror 的 `foldKeymap`，它在 AltGr 鍵盤會吃字；記在 `PREFS.editorFolds`）；
  寫到底不黏底用 `lib/editorEndRoom.ts`，不用 `scrollPastEnd()`；相同字標記與多欄選取（Alt＋拖曳，觸控裝置不啟用）在 `lib/editorSelectionTools.ts`。

## 設定改版

- 手機與電腦同一份清單（`settings/registry.tsx` 的 `TABS`／`LIST_SECTIONS`）：我｜外觀、書寫、語言與時間｜空間與成員、AI、功能｜資料與備份、關於 Onden。舊分頁 id 經 `resolveSettingsTab`（`lib/settingsTab.ts`），併進別頁的 id 再經 `settingsAnchor` 帶到那一段。**分組是提案，業主尚未確認**（2026-12-23，`feat/slimmer-settings`）。
  - 通知併在「語言與時間」：同樣是「這台裝置怎麼跟我說話、哪一天算今天」；無法送通知的伺服器上不畫任何卡片（業主 2026-12-24）。
- **長工具是一個步驟，不攤在頁上**：導覽列編輯（含「打開 APP 時」）屬於外觀，編輯器工具列、鍵盤快捷鍵屬於書寫，完整更新紀錄屬於關於。做法是 `TabSpec.parent` 的分頁加一列 `type: "page"` 的設定；返回回到所屬頁。不另做第二套子頁機制（功能的 `module:<id>` 頁照舊）。
- **清單列只有圖示和名稱**（業主 2026-12-23「把設定標題旁的文字拔掉」）：列右邊不顯示目前的值，也沒有裝置圖示；只留提醒注意的記號（「我」的狀態點、「關於」的「新」）。
- **每一頁一個形狀**（業主 2026-12-23「這個頁面我覺得也要重新設計」）：一種列（`settings/DataRow.tsx`：左名稱、名稱不夠清楚時下面一句說明；右邊開關、短選單、一顆小按鈕，或整列帶箭頭開一步；放不下的欄位、圖片選項、清單放在列的下面，整列寬），同一件事的列在一張卡片裡（`TabBody`），間距只在 `DataRow.css`。開東西不用滿版按鈕。自己畫框的長工具（空間、AI、功能清單、工具列與導覽列編輯、快捷鍵、更新紀錄；卡片、圓角與標題和其他頁一樣）與頁面預覽用 `CustomSettingDef.frame`，不套卡片；預覽黏在頁首，改設定時一直看得到；框裡含設定的那一種（書寫）在設定頁本身很矮時（高 ≤440px，例如手機橫放）不黏，否則下面的列沒有地方看。
  書寫頁的順序：預覽（文字大小在同一個框裡，`SettingDef.inPreview`）、字體、版面（寬度、視窗很寬時放大文字）、工具列與快速記錄、手寫（一張卡片：觸控筆、手指、修成形狀、我的貼紙）、電腦裡的其他字型。「我的貼紙」是自己的一步：貼紙圖片的格子，按一張開和貼紙面板同一個選單（`components/stickers/useStickerActions`）。
- **名稱打開一步**（業主 2026-12-24）：要先看說明才決定的動作（資料與備份的每一列、伺服器位址），列上只有名稱，名稱旁不放值也不放文字（`DataRow` 沒有放值的入口）；按下去在列的下面展開目前的值、說明與按鈕（`DataRow` 的 `opens`）。覆蓋、清除、漏掉什麼的句子都在按鈕之前；收合時元件仍在（跑到一半的還原照樣追蹤）；不看就該知道的狀態放 `alert`。設定搜尋靠 `SettingDef.says`／`keywords` 找得到這些句子（`settings/dataSentences.ts`）。資料與備份依想做的事分四組：備份與還原、換到另一台裝置、匯入與匯出、這台裝置的副本（最後一組的標題自己說了裝置）。
- **功能清單只有名稱和開關**（業主 2026-12-24）：功能是什麼寫在它自己那一頁；需要別的功能的，按了開關才說「要先打開…」（`FeatureSwitchNotes`）。
- **工具列與導覽列同一個元件**（`components/NavLayoutEditor` 的 `BarLists`）：一張卡片，「在列上」與「在更多裡」，⊖／⊕、拖拉、方向鍵。手機的導覽列上面只列手機的列；只有電腦的列有的項目（手機上它們在「更多」裡）另成一張清單「也在電腦的列上」，可以排序、⊖ 從電腦的列移除、⊕ 加到手機的列。列上的 ⊖ 只從手機的列拿掉，電腦的列不動；列滿時按 ⊕ 會問要換掉哪一個，或只加到電腦的列。外觀的「左右側欄」在手機上也列出，排在該頁後面（`SettingDef.lowOnPhone`）。
- **「選一個」只有一種樣子**（業主 2026-12-24）：目前的選擇靠右、沒有外框、一個小三角，原生選單與開挑選器的按鈕（`.settings-choice`）同一套樣式（`DataRow.css`）。名稱不夠清楚就改名稱，不加說明文字。
- **不藏設定**（業主 2026-12-23「隱藏進階設定全部刪掉」「應該是讓不常用的設定放比較下面，不是直接藏起來」）：沒有「顯示進階設定」，順序就是 registry 的順序（功能的設定照模組清單）。取代原本「少用的收進『更多』」。
- **沒有效果的地方才不列**（不改儲存鍵、範圍、預設值）：「跟著視窗變大」在手機版面（≤900px，字級固定）不列；「寬度」在 ≤600px（視窗比任何寬度都窄）以 CSS 不顯示；「電腦裡的其他字型」只在瀏覽器讀得到已安裝字型時列出（已選的字型仍在字體選單裡）。
- **只存在這台裝置的設定說在卡片標題上**（業主 2026-12-23「只存本台裝置的部分應該用其他方式呈現」；**這個呈現方式是提案，尚未確認**）：清單選項在打開的清單上寫「觸控筆 · 只限這台裝置」（`DataRow` 的 `ChoiceOptions`，原生選單的 `optgroup`，螢幕閱讀器讀同一句；業主 2026-12-24），卡片不因此拆開；沒有清單可開的開關、滑桿、按鈕，仍寫在卡片標題「這台裝置」（有主題時「文字 · 這台裝置」），這種卡片不混入不存本機的設定（`SettingRenderer` 的 `headingMark`）。判斷依設定定義（`SettingRenderer.isOnThisDevice`）：沒有自己 `get`／`set` 的值設定用預設儲存（本瀏覽器），其他寫 `SettingDef.onThisDevice`；開步驟的列在步驟裡全是這台裝置時才算。刪除類（`danger`）仍排最後。
  工具列與導覽列跟著帳號（工具列依手機／電腦各存一份），不算這台裝置。選電腦裡安裝的字型跟著帳號（`note.local_font`）；內建字體存在這台（`note.font`）。
- **寫字工具列的按鈕只有圖示**（業主 2026-12-23「我提議都不要帶文字」）：名稱是無障礙名稱與 tooltip，「更多」選單與工具列編輯的列仍寫名稱；沒有兩種按鈕、也沒有帶字按鈕的數量上限。圖示兩兩不同（`components/toolbarIcons.ts`，測試守著）。已存的排列照舊有效。
- 「關於」的版本只寫更新日期，不寫更新內容（業主 2026-12-27「這句話不需要」）；打開就算看過更新，內容都在「更新紀錄」步驟。「這次更新」卡片的「看全部」直接開那一步。
- 設定 › 資料與備份有兩列只給擁有者（`ownerOnly`）、都延後載入：「帶到另一台裝置」（`DeviceFileSetting`，製作整個工作區的檔案；要先經 `ReconfirmDialog` 換一次性憑證）與只在瀏覽器版出現的「從另一台裝置帶過來」（`BringSetting`，經 `lib/localOnlyStatus` 的 `bringNotes` 才有）；說明與流程見 [browser-app.md §18](../architecture/browser-app.md)。
  **每個設定只有一個家**：功能自己的設定只在 `module:<id>` 那一頁（`ModuleSettingsPage`）；刪除與重設放在所屬頁最底、紅字（`SettingDef.danger`）；擁有者才能改的控制項對別人停用並顯示鎖頭（`OwnerLock`）。
- 通則：好的預設優先、系統已有的不重做；在用的地方改（筆記字體、大小、寬度在筆記 ⋯ › 文字樣式 `NoteTextStyleSheet`）；一頁約 10–15 項、少用的放下面；
  選項用看得到結果的方式呈現（`components/ui/Choice` 的 `ChoiceCards`、`Segmented`、`PreviewBlock`，每頁一個預覽，下拉只給長清單）。新設定照這份放，不另開第二套。
- 偏好遷移：新設定先讀自己的 key，沒有就由舊 key 推出（`settings/legacyPrefs.ts`），不改寫舊 key。字體：黑體、明體、楷體（`@fontsource/lxgw-wenkai-tc`，依 unicode-range 切片，不進開機 JS）、等寬。
- 守門測試 `settingsSimplified.test.tsx` 走過整個 registry：每個設定都有名稱或關鍵字、對得到所在頁；存在這台裝置的是哪些（`accountPrefs.test.tsx` 另外實際寫入值設定，確認宣告與儲存一致）；分組前後的設定清單（id、類型、儲存鍵、預設值）完全相同；每個步驟恰好有一列打開它。

## 白板卡片顯示與提醒

- **摺疊規則集中在 `lib/cardDisplay.ts`**（卡片、「顯示」選單、選取列、樹狀排列都讀它）：這張卡片自己的選擇 > 舊的 `card.folded` > 白板的預設（摺起來／展開）；展開內文最高 `BODY_MAX_H`（170 畫布 px），超出淡出並提供「開啟完整筆記」。
  縮遠門檻：zoom ≥ 30% 照摺疊狀態；15%–30% 只畫標題（可關）；< 15% 區塊內卡片隱藏、只留區塊標題。「摺起來／展開」只指卡片內文，樹狀分支叫「收起／展開子筆記」。
  只畫標題時：螢幕字級分三檔（13／16／18 px，在 22%、12% 換檔，`TITLE_SCREEN_PX`），檔內不隨縮放變；但字不超過「扣掉左右內距後一行放得下 6 個字」的上限
  （`titleOnlyCapPx`，框寬取卡片寬與 `titleOnlyMaxWidth` 較大者；卡片只寫這個不隨縮放變的 `--title-only-cap`，CSS 取它和容器 `--ac-title-only-size` 的較小值）；最多 `TITLE_MAX_LINES`（3）行，超過用「…」。
  存的寬高不變。窄卡在 30% 以下由上限決定字級，螢幕上的字會小於三檔的值。
- **放上別人看不到的筆記先提醒放的人**：既有筆記上白板只有一個主人 `useBoardWorkspace` 的 `placeExistingNote`，先問 `lib/boardCardAudience`（權限判斷只來自伺服器 `spaceApi.previewMove`，前端不另算；離線不擋放置）；
  提醒用與側欄拖到別的空間同一個 `MoveToSpaceConfirm`。看的人那邊不顯示任何東西（「有 N 張看不到」本身就是洩漏）。白板上建立的筆記直接建在白板的空間。
  「只有我」的筆記放上另一個空間的白板（`boardCardSpaceRefused`，伺服器同一條、拒絕碼 `board_space_mismatch`）：就算沒人會多看到也提醒，只能「移到這個空間」或「取消」；
  一起放的其他筆記仍可「照樣放」，那篇留在白板外。查不到預覽（離線）時那篇不放，用伺服器的同一句話說明。
- **開著白板時新增的筆記只有在白板的空間才自動放上**（2026-12-11 試用發現：「只有我」的白板開著，從側欄「所有成員」的 ＋ 新增，筆記被放上私人白板）：
  判斷只在 `hooks/useNodeCreation` 的 `create` 一處（`joinsBoard`）。指定了別的空間（側欄某空間的 ＋、新增面板的「放在」）就不放，
  留在白板上並提示一句，提示帶「打開」（業主 2026-12-11「留在白板，提示可打開」）；標籤的白板沒有空間，照舊放。
  新增面板的「放在」在開著有空間的白板時從白板的空間開始（業主 2026-12-11「白板開著時預設白板的空間」；起點只在 `lib/newNoteTarget` 的 `initialNewNoteTarget`，
  不改記住的位置；從某空間的 ＋ 開的面板仍從那個空間開始，⋯ › 新筆記放在… 從記住的位置開始，標籤白板照舊）。不改走 `placeExistingNote`：共用→私人方向沒有人「多看到」，提醒不會出現，等於照放。
  「加卡片」清單（`CanvasNotePicker`）裡和白板不同空間的筆記標出所在空間（標籤白板不標）；真正放上去仍只走 `placeExistingNote`。

## 網站編輯器

- 最外層可直接放內容，版面（`stack`、`sidebar`…）是可選區塊；巢狀規則只有 `allowedAt(place, type)` 一處（`@onden/site` 的 registry，`validateDesign` 與 `designModel` 都呼叫它）。
  發布結果不變：畫的時候 `withImplicitStacks` 把每個最外層內容各自包進預設 `stack`，實際存的資料不含這層，沒有 migration。`@onden/site` 前後端共用，要一起部署。

## 複習按分組練

- 沒有「題組」物件：一組就是一個標籤、或一則筆記與它底下的筆記。選卡規則只有 `modules/review/service.ts` 的 `planSession`；範圍由 `cardsInScope`（`root`／`tag_id`／`untagged`，一次一種）選，
  `GET /api/review/groups?by=tag|note` 每列的到期／新卡數就是 `planSession` 的長度；每日上限仍是全域。AI 的 `reviewQueue` 工具收同樣三種範圍。
- 頁裡的位置是網址的 `m=`（`lib/moduleAddress.ts`，讀由 `modules/review/reviewPlace.ts`、寫由 `modules/review/reviewAddress.ts` 定）；「按標籤｜按筆記」記在 `PREFS.reviewGroupBy`。
- 從任一側首頁點待複習總數會開啟「全部」，點「複習狀況」會開啟狀況頁，點筆記則只練習該筆記下的卡片。只有沒有指定位置的入口才沿用上次範圍。
- **範圍（業主 2026-11-20「複習應該能按分類複習」）**：複習主頁標題下有「範圍」選擇器（`ReviewScopePicker`），預設「全部」；選項是筆記（連同底下全部，`root`）、標籤（`tag`）、有卡片才出現的「沒有標籤」。
  範圍就是 `ReviewPlace` 去掉 `status`（`ReviewScope`，多一個 `all`），變成請求只經 `reviewPlace.scopeQuery`；佇列、剩餘張數、`/stats`、`/status`（複習狀況）讀同一個範圍，每日上限仍是全域。
  選項與張數就是狀況頁「分組」的列（`GET /api/review/groups`，由 `placeOfGroup` 轉成範圍），所以「練這組」與選擇器開同一個範圍、同一條程式路徑。
  筆記選項＝該筆記底下（含自己）有卡片的最上層筆記（`by=note` 的列），顯示它上面的路徑（如「2.Area › 作業系統」），選項多於八個時出現搜尋。
  最後一次的選擇記在帳號偏好 `reviewScope`（`reviewScopePref`），頁面沒有位址時用它填入位址（不新增歷史項目），所以重新整理與上一頁都保留範圍；狀況頁讀同一個值。
- **標籤範圍（讀取時算，不寫進卡片）**：卡片屬於標籤 T，當它自己、它所在的筆記、或它所在筆記往上任何一層筆記帶有 T（`tagHierarchy.memberTagIds` 的成員標籤也算）。
  只有 `service.ts` 的 `tagScope` 一處；群組列、佇列、`/stats`、`/status` 與「沒有標籤」都經它，所以選擇器的張數等於之後佇列給的張數，一張卡在同一範圍只算一次。
  段落仍不繼承標籤（`block-nodes.md` §5）：這是讀取時的歸類，沒有把標籤寫到任何段落或卡片。

## 對話框的初始焦點

- 有主要文字欄的 `Modal`／`Sheet`，打開時焦點就在那一欄（觸控裝置也一樣，鍵盤會升起：打開表單就是要打字）；只有按鈕的落在第一個**不是 ×** 的控制項；`initialFocus` 仍優先。規則只有一處：`components/ui/initialFocus.ts`，由 `Modal` 在 `showModal()` 之後套用。
- 原因：關閉中的 `<dialog>` 是 `display:none`，`autoFocus` 聚焦不到，`showModal()` 才把焦點給第一個控制項（標題列的 ×）。所以 Modal／Sheet 裡的欄位不必再寫 `autoFocus`（`dialogFocus.guard.test.ts` 擋：開 Modal／Sheet 的檔案不准寫，例外要列理由）。手寫的標題列 ✕ 要展開 `DISMISS_PROPS`（或用 `SheetHeader`），否則焦點會落在它上面。可見性用 `checkVisibility`，CSS `display:none` 的欄位會被跳過。
- **搜尋框在觸控螢幕（`pointer: coarse`）不自動聚焦**，不分底部面板或整頁 Modal（移動到…、放在、選位置、加入既有筆記、設定視窗的「搜尋設定…」）：鍵盤會蓋住一半清單。焦點落在對話框本身（`Modal` 的 `<dialog>` 有 `tabIndex=-1`），點搜尋框才升鍵盤（業主 2026-11-19）。「這個對話框就是要你輸入」的（新增欄位、命名、任務、網址）是一般文字欄，照常聚焦；滑鼠裝置也照常聚焦搜尋框。判斷只在 `initialFocus.ts` 一處，各面板不自己關，也不傳 `initialFocus` 指向搜尋框（`CanvasNotePicker` 已拿掉，改走同一條規則）。打開是為了「看」而不是「填」的對話框（編輯任務 `TaskSheet`），傳 `initialFocus="dialog"`：焦點在對話框本身，不論有沒有欄位、什麼裝置。
- `Popover` 不是對話框，不套用（色盤這類工具面板跳進色碼欄會彈鍵盤）；表單型 Popover 自己在欄位寫 `autoFocus`（它開啟時已顯示，有效）。
- Enter：欄位有內容＝送出；沒有內容＝不做事、不關閉。「新增欄位」先輸入名稱與種類，按「確定」才建立（`tagPage/FieldPopover` 的 `NewFieldBody`），取消不留任何東西。
- 守門：`dialogFocus.guard.test.ts`；行為：`dialogInitialFocus.test.tsx`；`test/setup.ts` 讓測試環境的 `showModal`／`focus()` 像瀏覽器。

## 地點與地圖（2026-12-08，業主；#2511）

- **三層原則**：筆記樹放使用者自己整理的東西；檢視（分頁）看一個資料夾；**功能收集散在全工作區的東西**，功能自己產生的筆記不放進筆記樹。
- **地點**是筆記自己的保留屬性 `_place`（`@onden/markdown/place`），不是標籤欄位；只接受貼 Google 地圖連結；入口在標題下灰字那一行（`components/notePlace`），不放進 ⋯。
- **地圖是功能，不是檢視**（`modules/map`，預設關，`confirmOnce`）：一頁畫出讀者讀得到的所有地點（讀取政策下推到查詢）。
- **資料夾的小地圖之後再做**；`MapCanvas` 只認地點、不認筆記，寫成之後拿得出去重用。
- **發布一律不帶座標**（網站、靜態匯出、發布快照，含 `onden-base` 表格）；AI 預設看不到（`services/harness/aiWithheld.ts`）；一般匯出（`location: [緯度, 經度]`）與備份保留。

## 系統內縮（狀態列、瀏海、手勢列、側邊缺口）

- **三種殼的 viewport 都有 `viewport-fit=cover`**（`appShell/head.ts` 的 `SHARED_VIEWPORT`，不是選項）。沒有它，`env(safe-area-inset-*)` 一律是 0，頁面沒有任何辦法在系統把視窗畫成邊到邊（新版 Android 的已安裝網頁 App、iPhone 主畫面 App、Capacitor App）時讓位。
  Capacitor 的原生層（`SystemBars`）在 WebView ≥140 且有 `viewport-fit=cover` 時不再自己墊 padding，把內縮交給 `env()`，所以那一殼也靠頁面讓位。
- **只有一處讀 `env(safe-area-inset-*)`**：`styles/chrome-heights.css` 的 `:root` 把它轉成 `--onden-safe-top|right|bottom|left`，其他樣式表一律讀這四個（`safeArea.guard.test.ts` 擋；已發布網站自己的樣式表不載入那個檔，列在守門的例外）。
  好處是測試能設定這四個變數看「有內縮的視窗」（Chromium 無法讓 `env()` 非 0：`e2e/browser-app/safeArea.mjs`）。
- **頂端**：`--ac-topbar-height` ＝ 列自己的 48px ＋ 頂端內縮；列的背景填滿狀態列那一條，按鈕在下面的 48px。所有讀它的畫面（工作區上緣、`100dvh - var(--ac-topbar-height)`、並排的窗格、側邊拖曳條）自動下移，沒有內縮時與原來逐像素相同。
  頂端列不顯示的情況（寫作模式、手機的筆記頁、鍵盤升起的短版面、閱讀器、手機白板全螢幕）由頁面自己的第一條補上：頁面頂條 `padding-top`，或工作區 `padding-top: var(--onden-safe-top)`。**不要在內容上再加一次** `--onden-safe-top`（`.obsidian-main` 以前自己加過，頂端列有內縮後會讓位兩次，已拿掉）。
- **底部**：手機的底部導覽、同步條、底部面板與浮動通知本來就讀它（現在改讀變數）。寬螢幕（>900px）沒有底部導覽，整頁面板的高度讀 `--ac-workspace-height`（視窗減頂端列減底部內縮），所以手勢列下方不放內容。
- **左右**：`.app-shell` 的左右內距吃側邊內縮（橫向拿 iPhone 時的缺口），裡面的東西（例如手機筆記頁的頂條）**不要再加一次**；放在 `.app-shell` 外面、自己 `position: fixed` 的（頂端列、底部導覽、同步條、底部面板、通知、手機輸入工具列、登入頁）各自吃一次。
- **浮在上面的東西**（通知堆、手機輸入工具列、裝置通知、旅行時詢問）離邊緣的距離寫成 `max(原本距離, 內縮)` 或 `原本距離 + 內縮`，沒有內縮時與原來相同。彈出選單（`ui-popover`）由 `usePopover` 算位置，不在 CSS 讓位，頂端列在它上方，一般碰不到邊。
- **覆蓋整個視窗的東西**（放大的 PDF／手寫頁、對話框 `.ui-modal`、歷史、錯誤頁、設定）把內縮算進自己的內距，背景仍鋪滿到螢幕邊。
- **瀏覽器回報 0、視窗卻在狀態列底下**（issue #3051：擁有者的 Galaxy Tab S9 橫向，系統更新後）。`appShell/statusBarBoot.js` 的 `assumedInsets` 在下面**全部**成立時假定頂端內縮 24px（Android 狀態列至少 24）：
  `display-mode: standalone`、Chromium on Android、沒有元素在全螢幕、視窗寬＝螢幕的某一邊（±2，兩邊的四捨五入）、螢幕另一邊減去視窗高 < 24。其他情況一律 0。
  - Android 用 `"onorientationchange" in window`（Chromium 只在 Android 版開 `OrientationEvent`，「電腦版網站」改了 user agent 也不影響）加 `navigator.vendor === "Google Inc."`（排除 iOS WebKit）判斷，所以桌面的已安裝 App（含工作列隱藏的最大化視窗）、iPhone 主畫面 App 是 0；Android App（Capacitor）與瀏覽器分頁不是 standalone。
  - **三星瀏覽器（user agent 有 `SamsungBrowser`）只看量到的大小**，不問 `display-mode`、也不問是不是 Chrome 的廠商名（2026-12-28）：擁有者的平板用的是三星瀏覽器 31，12-23 加的規則在上面沒有生效；從截圖看頁面底部被切掉，頁面高度幾乎等於螢幕，所以高度條件成立，沒過的只剩「認出是安裝版」那幾條。（真正的原因見下面 2026-12-30。）分頁有瀏覽器自己的工具列，沒用到的高度超過 24，不會誤判；使用者自己關掉狀態列又收起工具列時，上面會多空 24px。
  - 視窗高：輸入欄位有焦點時取這個寬度看過最高的值（鍵盤縮小視窗不改答案），沒有焦點時取現在的值（進分割畫面會發現）。
  - head 裡的行內 script（第一次繪製前就有答案，不進開機 JS；`appCsp.ts` 列它的雜湊，改了函式要更新）寫 `--onden-assumed-safe-top`；`chrome-heights.css` 只在 `env()` 是 0 時採用它，瀏覽器一回報真的內縮就以它為準，兩者不相加。
  - 不處理（維持原狀）：三鍵導覽列（沒用到的高度是 48）、分割／浮動視窗、頁面縮放不是 100%、Firefox。實際狀態列高於 24 時仍會蓋住超出的部分。
  - **2026-12-30 用 USB 在那台平板讀到的**（Galaxy Tab S9、Android 15、三星瀏覽器 31，安裝版）：視窗 1205×753 就是整個螢幕，四邊 `env()` 都是 0，`display-mode: standalone` 成立，而 **`screen` 固定回報 1440×900**，所以前兩版拿 `screen` 比大小永遠不成立。現在「三星、安裝版、`screen` 是 1440×900」直接假定頂端 24、底部 16（手勢列實測 15）。同一台的一般分頁不是 standalone；Chrome 的安裝版回報真的 `screen`，視窗也在兩條列之間，都不受影響。拿掉 `viewport-fit=cover` 重新載入，結果一樣。
- **三星瀏覽器的安裝版讀不到鍵盤（尚未修，2026-12-30 實機量到）**：鍵盤升起時 `innerHeight`、`visualViewport.height` 都不變，沒有任何 `resize`；`navigator.virtualKeyboard.overlaysContent = true` 之後 `boundingRect` 仍是 0，也沒有 `geometrychange`。網頁沒有辦法知道鍵盤在哪裡，所以手機輸入工具列不出現、游標可能在鍵盤後面。
  同一台上，三星瀏覽器的一般分頁（625 → 284）和 Chrome 的安裝版（`visualViewport` 658 → 316）都正常，工具列也出現：用 Chrome 安裝就沒有這個問題。不加 `overlaysContent`：它在這台沒有用，還會讓其他瀏覽器不再縮版面。
- **2026-12-23：Android App 的系統列圖示跟著 App 的深淺色**（擁有者的手機截圖：三鍵導覽、深色 App，下方系統列是白的）。原生的 `SystemBars` 沒被告知時跟著**系統**的深淺色；套用主題的同一處（`settings/themeColor.ts`）在開機與執行中切換時也告訴它 App 的深淺色（狀態列與導覽列一起）。
  **只在頁面畫到系統列底下時才改**（`lib/documentAccess.ts` 的 `pageUnderSystemBars`：四個內縮變數有一個大於 0）。沒有內縮時（WebView 140 之前、Android 14 以下）原生層自己替系統列留白，底色是系統主題的 `windowBackground`，而且每次 `setStyle` 都會重設成它；這時改成 App 的圖示深淺可能淺底配淺圖示看不見，所以保留原生預設、不呼叫。開機時主題在第一次畫面出來前就套用，那時原生層還沒把系統列交給頁面（內縮是 0），所以視窗改變大小、頁面變成畫到系統列底下時，再用最後要的深淺色套一次（`onPageUnderSystemBarsChange`）。腳本跑起來之前（啟動畫面）仍跟系統。測試：`test/systemBars.test.ts`。
- **安裝到主畫面的網頁 App 的導覽列**：網頁沒有設定導覽列顏色的 API。依公開回報（不是官方文件），新版 Chrome 用安裝當下 manifest 的 `theme_color` 畫導覽列（[Chromium 40759522](https://issues.chromium.org/issues/40759522)），只有一個固定值；Onden 的是淺色紙色，深色主題下看起來就是白的。改成深色會換淺色主題的人遇到反過來的情況，所以沒改，留給擁有者決定。
- **沒有查證到的**：官方文件沒寫已安裝 PWA（WebAPK）從哪個 Android／Chrome 版本起強制邊到邊，也沒寫沒有 `viewport-fit=cover` 時頁面會被怎麼放；這份規則不依賴那個答案（內縮是 0 就什麼都不變）。實機沒驗過。

## 在筆記裡搬區塊

業主說的：Markdown 本身的語法就是區塊的記號，存的正文仍是 Markdown；圖片是區塊、可以上下拖；表格也一樣；搬的是它在第幾行。
以下是實作時定的範圍，不是業主的決定（契約與完整規則在 `movableBlocks.ts` 檔頭）：

- 只在同一篇、同一台裝置的編輯器裡搬；不改儲存格式，不另給區塊編號。
- 標題帶整個小節，只能放在同級或更高級標題之前與文末；清單項目帶子項目，只能放到縮排位置相同的項目前後（最外層的項目也能放到其他區塊之間），文字不重新縮排；其他區塊不能插進清單中間；收合的小節當成一整塊。
- 搬完任何區塊的種類或文字會改變的位置一律不給放；只在兩塊會黏在一起時補一個空行。
- 電腦：拖段落旁的把手、段落選單、`Alt+PageUp／PageDown`（Mac `⌃⌘↑／↓`）。`Alt+↑／↓` 仍是搬一行，`Ctrl+Shift+↑／↓` 仍是選字。手機與平板另有下一條的把手；工具列的上移／下移，以及點圖片出現的兩個箭頭照舊。
- 手指與觸控筆（手機版面或主要指標是手指，也就是滑鼠把手不畫的那些畫面）：游標那一行左邊的把手（`lib/editorBlockGrip`），按住（`lib/touchHold` 的同一套）浮起再拖；從把手上滑動照常捲頁。不做長按文字就拖（會和選字搶手勢）。高 44px；寬最多 44px，但不超過文字左邊的留白（手機約 23px），不蓋字。選到文字時不顯示（系統的選取把手在同一塊留白）；出現與消失不寫頁面選取，按它不失焦，鍵盤不收。
- 拖動時落點讓出空位、淡色顯示被拖的那一塊（`lib/editorBlockSlot`，只顯示、不改正文）；太長的只寫標題與還有幾段。落點照沒開空位時的位置挑，指標也換回同一套座標，所以空位不會讓落點自己跳。超過約 8,000 字的筆記要指標停住才開空位（檢查能不能放要整則重讀）。把手旁整段高的留白都能抓（清單項目只到自己那幾行，子項目有自己的把手；沿著留白移動把手會跟著換）。空位上下留放手後的段落間距、文字和正文對齊，放手時下面的內容不再動（只寫標題的長段落和縮小的大圖除外）。長筆記沒等指標停住就放手，照放手的位置重新挑，只落在放得進去的地方。
- 在編輯器裡段落錨點、收合狀態、游標跟著區塊走，一次復原。存檔時編輯器附上錨點的新位置（`carried_anchors`）；伺服器只在那裡真的是錨點記的那段字、且沒有兩個錨點搶一處時採用（`services/blockAnchors/mapping.ts`），文字重複的段落才分得出來。不成立就照改動與文字找回。
- 別台改過之後才復原，插入的字可能落到隔壁段（issue #3235），做多台搬移之前處理。

## 設計例外與尚未做

- 還沒統一的手勢：`NavLayoutEditor`／`MobileNav` 的 `useLongPress`（按住就開選單、滑鼠也算）與 `useDragReorder`（抓握把立即拖）；要統一須先決定這兩個行為。
- `ESC_ONLY_SURFACES` 與 `ESC_GESTURES`（`dismissStack.guard.test.ts`）只准變少。

> 2026-11-18：標籤頁 ⋯ 選單與筆記動作清單對「在用模組的標籤」不顯示刪除與合併（選單改顯示一句說明），判斷在 `lib/systemNodes.ts` 的 `isTagDefinitionLocked`；命令面板只是多傳一個事實給既有的動作清單。

> 2026-12-07：連到其他筆記的懸浮預覽只限滑鼠和觸控筆、只能看，手指之後量過再決定。何時開關的規則在 `lib/linkHoverPreview.ts`（手指永遠不觸發），編輯器與閱讀畫面共用 `components/LinkHoverPreview.tsx`；目標沿用 `editorLinkFollow` 的解析（`previewTargetOf`），不另寫一套（issue #2474）。

> 2026-12-30：業主「套到註腳應該是套用目前的懸浮預覽」。註腳編號用同一個窗、同一份開關規則（`lib/linkHoverPreview.ts`）；預覽的目標是「一則筆記或這篇的一條註腳」，內容取自這篇現在的文字、不送請求（`@onden/markdown` 的 `readFootnotes`）。手指只有閱讀畫面的註腳編號點一下就開（原本跳到文末）；編輯器裡手指點仍是放游標，滑鼠點仍是跳到文末。嵌入的別篇文字裡的編號沒有預覽。匯出與公開網站不變。
