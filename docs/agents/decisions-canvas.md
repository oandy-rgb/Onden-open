# 邊界決定：白板與手寫

> 狀態：現行
> 涵蓋：packages/frontend/src/lib/data/canvasWriter.ts, packages/frontend/src/lib/sectionCarry.ts, packages/frontend/src/lib/canvasAlignment.ts, packages/frontend/src/lib/canvasExport.ts, packages/frontend/src/lib/jsonCanvas.ts, packages/frontend/src/lib/boardTree.ts, packages/frontend/src/lib/boardTreeSettings.ts, packages/frontend/src/lib/boardTouchGestures.ts, packages/frontend/src/lib/whiteboardTab.ts, packages/frontend/src/lib/cardDisplay.ts, packages/frontend/src/lib/penShortcutBridge.ts, packages/frontend/src/lib/inkInputPrefs.ts, packages/frontend/src/lib/inkPrefs.ts, packages/frontend/src/lib/inkRegionQuote.ts, packages/frontend/src/hooks/useCanvasUndo.ts, packages/frontend/src/hooks/useBoardHistory.ts, packages/frontend/src/hooks/useBoardCamera.ts, packages/frontend/src/hooks/useBoardMotion.ts, packages/frontend/src/lib/boardZoom.ts, packages/frontend/src/lib/stableNodes.ts, packages/frontend/src/lib/boardFit.ts, packages/frontend/src/components/BoardCornerControls.tsx, packages/frontend/src/components/BoardSelectionBar.tsx, packages/frontend/src/hooks/useBoardTree.ts, packages/frontend/src/hooks/useCardDraft.ts, packages/frontend/src/hooks/useEyedropper.ts, packages/frontend/src/hooks/useBoardFullscreen.ts, packages/frontend/src/lib/ink/**, packages/frontend/src/lib/pageText/**, packages/frontend/src/lib/pageImages/**, packages/frontend/src/lib/pageLayer/**, packages/frontend/src/lib/pdf/pageUnits.ts, packages/frontend/src/pagebook/**, packages/frontend/src/components/page/**, packages/frontend/src/hooks/usePageClipboard.ts, packages/frontend/src/lib/boardClipboard.ts, packages/frontend/src/components/InkNodeView.tsx, packages/frontend/src/components/PdfNodeView.tsx, packages/frontend/src/components/CanvasInkLayer.tsx, packages/frontend/src/components/BoardPhoneNav.tsx, packages/frontend/src/modules/handwriting/**, packages/markdown/src/inkPages.ts, packages/markdown/src/inkFormat.ts, packages/markdown/src/inkRegion.ts, packages/markdown/src/inkShapes.ts, packages/markdown/src/pageImages.ts, packages/backend/src/services/inkChunks.ts, packages/backend/src/modules/handwriting/index.ts, packages/frontend/src/lib/ink/pageDrawPlan.ts, packages/frontend/src/lib/ink/pageDrawPlanStore.ts, packages/frontend/src/components/pdf/drawQueue.ts, packages/frontend/src/components/pdf/textQueue.ts, packages/frontend/src/components/pdf/PdfPageBackground.tsx, packages/frontend/src/components/pdf/pagePreviews.ts, packages/frontend/src/components/pdf/viewMotion.ts, packages/frontend/src/components/pdf/releaseCanvas.ts, packages/frontend/src/lib/ink/committed.ts, packages/frontend/src/lib/boardTidy.ts, packages/frontend/src/lib/boardLinks.ts, packages/frontend/src/lib/boardLayered.ts, packages/frontend/src/lib/parentEdgePath.ts, packages/frontend/src/lib/parentEdgeGeometry.ts, packages/frontend/src/lib/editOrder.ts

何時讀：改白板（保存、布局、匯出入、卡片編輯、手機手勢、自動樹）或手寫與 PDF（筆與輸入、頁面本子、頁面文字框與圖片、形狀與顏色、引用區域、手寫分頁、存檔）之前。
這份只留今天成立的規則，每條都對過程式。分批的比較過程、當時的實測步驟與限制、已被取代的做法，原文在
[decisions-canvas-history.md](decisions-canvas-history.md)（第 22、26–38 批與 2026-10～11 各批）。

## 白板：保存與布局

- 並排時不能輪流呼叫 `select`（會撤掉另一側），也不另建 writer（會分裂未確認布局與拒絕回復）。`const leave = canvasWriter.observeBoard(id, show)` 訂閱該板，卸載 `leave()`；同板共用布局、寫入順序與重連核對。每個 `KnowledgeWorkspace` 各有自己的選取、鏡頭與操作歷史，交換只改排列。

- **寫入走 canvas writer。** 卡片的加入、位置、移除與開啟白板的核對由 `lib/data/canvasWriter.ts` 擁有（`place`、`save`、`refreshOpenCanvas`）；
  UI 只表達意圖，不自己讀 store 拼布局。
  寫入器的程式跟著白板畫面載，不在開機那段：`lib/data` 的 `canvasWriter` 是只有轉接的門（`lib/data/boardWriterDoor.ts`，還沒載到就先載、照呼叫順序執行），
  組裝在 `lib/boardWriter.ts`；會搬卡片的畫面匯入它（同步的方法只有那些畫面能叫），離線預熱另有 `loadBoardWriter`。追加用 `placeCanvasNode(canvasId, nodeId, position?)`：呼叫者保留開始時的白板 ID，writer 判重（已有擺放保持原幾何）、
  算預設位置、讀最新布局；同一追加進行中共用同一個 Promise。
- **同步等核對。** `syncEngine` 等 `refreshOpenCanvas()` 完成才解除本次畫面核對；不假定增量已含布局。
- **等結果的操作回傳 Promise。** 加入、移除、改名、復原都等伺服器或離線佇列接受才關閉或收尾，拒絕時保留輸入並走 `reportWriteFailure`，不用 `backgroundWrite`；
  待同步不顯示成已同步。
- **白板成員來自 `activeCanvas.data`**，不從搜尋、聚焦或虛擬化後的顯示清單判定（加入選單 `CanvasNotePicker` 的重複判斷同理）。
- **顯示與保存分開。** 卡片摺疊／展開與遠景只顯示標題（`lib/cardDisplay.ts`，存在白板分頁 `layout_config.display`，見 [decisions-ui.md](decisions-ui.md)〈白板卡片顯示〉）、縮放、
  分組標題避碰（`layoutSectionHeadings`，只回傳顯示位置）、對齊用的即時量測，都不寫回位置與尺寸；縮圖用的尺寸是 React Flow 量測投影成的 `Node.measured`。

## 白板：位置手勢、復原、匯出入、卡片編輯

- **一個手勢一組位置。** `captureCanvasPositions(data, cardIds, sectionIds)` 取所選卡片與所選分組原成員的聯集（重疊只移一次，隱藏成員也算）；
  `applyCanvasPositions(nodes, sections)` 是正向與復原唯一的布局入口：只合併位置、保留其他欄位、已移除的卡片不重建，缺少目標分組整筆拒絕。
- **分組成員看儲存幾何。** 以卡片中心點判定（`lib/sectionCarry.ts`，含預設尺寸與折疊高度），不隨顯示密度變；縮放傳完整 `CanvasBounds`（原點與寬高同次保存），
  分組縮放不搬成員、搬移才搬。`alignCanvasCards(renderedNodes, selectedIds, mode)` 的八種對齊／分布優先用即時量測，只保存位置。
- **復原。** 位置項目（`useCanvasUndo`）登記在白板唯一的 `useBoardHistory`：⌘Z／⌘⇧Z 依時間順序退回，上限 50，只在開著的白板內有效、不跨工作階段（跨工作階段是 `restoreEvent`）。
  項目在伺服器或離線佇列接受後才移出；退回只動仍停在手勢留下位置的卡片，之後被移動過的保留較新位置。
  手拿著筆時畫面有兩條下方工具列（白板工具列在最下、筆的 `InkToolbar` 在它上方，互不重疊），兩條的「復原」是同一份紀錄，所以此時左下角的復原／重做不畫，只留筆工具列的一組。
- **打開白板的鏡頭**（`lib/boardFit.ts`，由 `useBoardCamera` 在沒有記住的視角時設定）：只有觸控螢幕（平板、手機，`COARSE_POINTER_QUERY`）用「可讀」規則：縮放 0.75–1，放不下就從內容左上角開始，不置中裁掉；滑鼠與寬螢幕（業主 2026-11-19 決定）維持整張縮到看得見。觸控走 `openViewport`（`useBoardCamera` 依 `readableOpen` 分，只有這一處）；滑鼠照舊呼叫 React Flow 的 `fitView`（量實際卡片，含展開的長卡片）。
- **白板自己的筆記不算「從別處點到的卡片」**（`useBoardCamera` 的 `boardNoteId`）：它在白板打開時本來就是目前選到的筆記，也可以是板上的一張卡片。鏡頭不因此移過去，記住的視角與第一次的「看全部」才不會被蓋掉。從樹、關係圖、指令面板選到**別張**卡片照舊置中一次。
  「顯示全部」仍是 React Flow 的完整適合（所有卡片都看得到），名實相符，所以窄欄裡會小於打開時的比例。
- **選取一張卡片的按鈕列固定在白板頂端正中**（`.board-selection-dock`，與多選的對齊列同一個位置，兩者不會同時出現），不跟著卡片走：跟著走時會蓋住上方的卡片。它作用的是目前打開的那張卡片；不管怎麼選的（點、框選、Enter／空白鍵、拖動、貼上或複製一份），只剩一張被選時那張就是打開的卡片（`KnowledgeWorkspace` 的 `openSole`），醒目的卡片和按鈕列作用的卡片不分家。例外：開著「只看相鄰」時，拖動和貼上不換打開的卡片（換了會讓卡片從畫面上消失），醒目留在原來那張。
- **匯出**（`prepareCanvasExport`，`lib/canvasExport.ts`）：用完整儲存成員與幾何，不用顯示清單；缺或 slim 的卡片用 `reads.notes.full` 補讀，失敗丟 `WriteActionError`、不下載；
  只匯出會畫在圖上的連線；白板筆跡（`board_ink`）另附 SVG。等待、防重送與晚到完成由 `useCanvasExport` 管。
- **匯入**（`fromJsonCanvas`，`lib/jsonCanvas.ts`）：建立第一筆之前先驗完整份輸入，格式錯丟 `JsonCanvasFormatError`（指出位置，不附正文）。
  `importCanvasFile` 把讀檔、格式、提交失敗分開回饋；提交階段是多個獨立寫入，沒有整批原子性，失敗訊息要說明可能已有部分內容建立，不自動重送。
- **卡片編輯。** `useCardDraft` 擁有卡片輸入：停頓保存、blur／取消選取／卸載交接、pagehide、失敗重試；已被拒絕的內容不因普通 blur 自動重送。三方合併的基準是「這次輸入改的那段字」：卡片的 CodeMirror 編輯中不跟著外面更新，所以由它傳自己改動前的文字（`edit` 的 `typedOnto`），不拿筆記最新的內文。標題欄是自己的元件 `components/CardTitle.tsx`（`useFieldDraft`）：欄位消失（遠景只顯示標題、白板關掉）或頁面隱藏都會送出打到一半的標題；清空不算改名。
  進行中寫入由 `writeLifecycle` 登記 `protectPendingWriteOnExit`；直接 HTTP 拒絕時 `writeQueue` 呼叫 `preserveDirectRejection`，用 `storeRejectedWrite` 建一筆不可重播的持久列，
  復原面板只給複製與移除。
- **開始編輯是鏡頭意圖。** `onNodeEditStart(nodeId)` 由白板置中並至少 1 倍，原本更大的倍率保留；編輯期間的版面限制不改保存的卡片尺寸。

## 大白板的流暢度：移動、縮放、點選（2026-12-04）

實測（Tab S9，77 張卡、71 條虛線）：平移掉 194 格、縮放每格約 150 ms、點選 178 ms、取消選取 292 ms。現行規則：

- **移動中誰決定**：`hooks/useBoardMotion` 一處。移動中容器帶 `data-board-moving`，`KnowledgeWorkspace.css` 讓 `.react-flow__viewport` 變成自己的合成層（`will-change: transform`）；停下 60 ms 後拿掉，瀏覽器以新比例重畫，字不糊。不要在別的元件另寫一份。
- **縮放值有兩份**：即時值是容器上的 CSS 變數 `--ac-board-zoom`（每格由 `useBoardMotion` 直接寫 DOM，同時寫 `--ac-title-only-size`，只顯示標題的字級由 CSS 取它和卡片自己寫一次的 `--title-only-cap`（依卡片寬度，不隨縮放變）較小的那個，不經 React；區塊標題的比例仍由停下後的值排版）；停下後的值在 `lib/boardZoom` 的 store。卡片與區塊只用 `useBoardZoom(selector)` 讀停下後的值，selector 回傳布林，跨過門檻才重繪（三段門檻仍是 `lib/cardDisplay`）。白板本身（`KnowledgeWorkspace`，角落的縮放百分比、虛線的遠看樣式、區塊標題排版）是畫出 Provider 的那一層，讀不到自己的 context，所以用 `useBoardZoomOf(store, selector)` 直接讀自己的 store（測試：`boardSettledZoom.test.tsx`）。**移動中卡片不換顯示方式**，停下才換一次；不得再用 `useStore(s => s.transform[2])` 訂閱連續縮放值。
- **點選**：`KnowledgeWorkspace` 衍生給 React Flow 的節點經 `lib/stableNodes.reuseNodeObjects`，輸入沒變的節點沿用同一個物件；選一張卡只重繪那張卡。新增衍生輸入要放進該節點的 `deps`。
- 測試：`test/boardMotion.test.tsx`（render 計數與負對照）。
- 範圍外：卡片陰影與虛線樣式不動；`onlyRenderVisibleElements` 不開。

## 白板是筆記的視角

- 「有白板」＝筆記有一筆 canvas 檢視（白板分頁），卡片位置以這篇筆記自己的 id 為鍵；`node_type = 'canvas'` 已退役，讀取端把它與白板視為同一回事
  （後端 `boardStore.whiteboardNoteSql`、前端 `lib/whiteboardNote.ts`），不要各處判斷節點類型。契約見 [canvas-as-view.md](../architecture/canvas-as-view.md)。
- 白板分頁的 `hidden` 鍵與「內容」分頁的移除是同一個機制（`lib/viewTabs.ts` 的 `isTabHidden`，原名 `isWhiteboardHidden`；「內容」見 [decisions-ui.md](decisions-ui.md)）。
- **給筆記一個白板只有一條路**：`lib/whiteboardTab.ts` 的 `ensureWhiteboardTab`（加分頁或取消隱藏）。不再建同名複本白板；
  建立白板筆記只剩全新的（空白、建立選單、匯入 JSON Canvas）。守門 `guards/board-copies.guard.test.ts`、驗證 `noBoardCopies.test.ts`。
- 白板筆跡存在筆記的 `board_ink`，不是 `ink_data`（`ink_data` 只屬於手寫頁與 PDF）；各屬性的歸屬見 [ink-attributes.md](../architecture/ink-attributes.md)。

## 白板自動樹

規則與資料位置見 [canvas-as-view.md](../architecture/canvas-as-view.md)〈白板自動樹〉，這裡只記設計：

- **即時算、不另存**：`lib/boardTree.ts`（純函式）排版沿用 `lib/treeLayout.ts` 的 `layoutTree`；`hooks/useBoardTree.ts` 把已存卡片與樹卡片合成一張白板交給 `useGraphLayout`、`useCanvasActions`、復原與群組，其他程式不必知道有樹。
- **拖過才存**：`useBoardWorkspace.saveBoardData` 存檔前濾掉與樹畫的位置／大小／顏色／折疊完全相同、也沒存過的樹卡片；不另開第一次拖的寫入路徑。
- 設定存在白板分頁 `layout_config` 的 `tree` 鍵（`lib/boardTreeSettings.ts`），不進卡片資料。預設模式在第一次看到這張白板時決定並在該次開啟內固定（空白板 auto、有卡片 manual）。
- 點卡片不換白板：`useWorkspaceFocus.onActiveBoard` 把 auto 白板根筆記底下的子孫算作在這張白板上。
- 總量與層數是常數（`TREE_CARD_BUDGET`：手機 30、電腦 100；`TREE_CHILD_PAGE` 8；`TREE_DEPTHS`）。換中心（`centerOn`／`backTo`）是只讀瀏覽，不另存位置。

## 白板：整理與上下層線

- 右鍵選單由開啟它的窗格提供 `board`；不在按下選項時重猜作用側。指令面板則以作用窗格的 `arrange.current?.("tidy")` 走畫布工具列同一條復原路徑。直接呼叫全域 writer 會漏掉畫布歷史，按白板編號找控制器則無法區別同板雙開。
- 「整理」「排成樹」只算出要移動的卡片與新位置（`useCanvasActions`），由畫布自己交給復原紀錄，再走和對齊同一條寫入（`onApplyPositions`）。復原的目的地不從之後的畫面讀回來：下一次版面改變不一定是整理的結果。沒移動的卡片不算在這一步裡；沒有卡片要移動就不寫入、也不多一步復原。

- **上下層關係＝主要位置加捷徑**（2026-12-05，擁有者破例，issue #2387）：白板上兩張卡之間的上下層由 `lib/boardLinks.ts` 的 `boardLinks` 決定——筆記的 `parent_id`，
  加上父層與本尊都在這張白板上的捷徑（`note_pointers`）。每則筆記一張卡，每個位置一條線；捷徑跟主要位置同一個父層時不另畫。畫線（`useGraphLayout`）與「整理」用同一份。
- **捷徑造成的繞圈**（例如捷徑把 A 放在 A 的子孫底下；後端允許，見 `services/pointers.ts` 的 `createPointer`）：主要位置全部保留，捷徑依（父層、本尊）排序逐條加入，
  本尊已經走得到父層的那條不算。規則與資料到達順序無關，每台算出一樣；不寫回資料。捷徑的線在白板上不能刪（刪捷徑在側欄）。
- **整理是分層排法**（`lib/boardTidy.ts` → `lib/boardLayered.ts`，自己寫、沒有套件）：由左往右，卡片排在最深的父層右邊一欄；欄內先照側欄順序，再以重心法減少交叉（只接受交叉變少的順序）；
  同一欄左緣對齊（前面各欄最寬的卡片加 80 間距，直角線的主幹永遠在空白處）；欄內位置用「保持順序與間距下最接近鄰居中心」排，最後讓父層對齊子筆記的中間。跳欄的關係在經過的每一欄留一格空位給線。
  排版程式在按「整理」時才載入（`useCanvasActions` 的 `import()`），不進開機 JS。
- **寬的上層換欄**（修 #2378）：一個父層底下有 `WRAP_MIN`（10）個以上「單純子樹」（自己和底下每一則都只有這一個父層）時，這些子樹各自排成樹，
  再由上往下、由左往右排成幾欄，欄數取長寬比最接近 0.75 的那個；列與列之間 `BLOCK_ROW_GAP`（48）。少於 10 個照舊一欄。線畫成梳子（見「線的畫法」），欄間距沒有為此加寬。
  數的是白板上的子卡片，加上這張白板**收在「+N 篇」裡**的子筆記：跟著子筆記的樹狀白板只畫前 8 張時，收起來的也算（`useBoardTree` 的 `folded`＝`foldedSubNoteCounts`，經 `tidyPositions` 的 `folded` 傳給 `layoutLayered` 的 `unseen`，只算數量、不給位置），所以 12 個子筆記收起來整理也會換欄，展開後再整理也是；
  沒放上白板的子筆記不算：一般白板上只手動放了幾張子卡片，父層在工作區裡子筆記再多，整理後仍是一欄；
  「+N 篇」卡跟著整理後的排法，放在排序最後一張的下一格（`useBoardTree`），沒整理過的樹仍是樹自己的位置。測試：`boardTidy.test.ts`。
- **線的畫法**（`lib/parentEdgePath.ts`、`lib/parentEdgeGeometry.ts`；#2446）：直角加 5px 小圓角、實線、同父共用主幹。主幹永遠在兩欄空隙的正中間（`gapMiddle`：左邊那欄卡片的右緣與這一欄左緣的中點，
  只看主幹經過的那幾列的卡片，別的群組的寬卡不影響）；手動把單張子卡左右微調時，只要從同父最左子卡的共用主幹水平拉進卡片不穿過別的卡，仍共用同一條主幹不分裂成多條平行直線。最後一段水平線就是卡片接點的高度，上下移動都在空隙裡，卡片門口不轉彎。
  一個父層有 `COMB_MIN_CHILDREN`（6）個以上子筆記、分在不只一欄時畫成梳子：第一欄照常走主幹，其他每一欄一條直的脊（欄左空隙正中），從所有子筆記上方一列（`PASS_CLEARANCE` 16）掛下來，
  不再有橫跨欄的長橫線；上方不通就改走下方。`parentLinePlan` 回傳主幹位置與（梳子或跳欄的）繞行；跳欄、其他擋路的情形仍由它找離兩端最近的空列。
  一張卡有兩條以上的線從左邊進來（兩個父層），接點錯開，各自的主幹跟著錯開，不疊在一起；空隙比錯開的距離窄時，主幹最多移到空隙邊緣，不移進旁邊的卡片。手擺的盤面欄位參差：錯開後的主幹找不到路時改走空隙正中，第一個轉彎可走任何一段沒有卡片的空隙（含兩張緊貼的卡之間），以不穿卡優先。連結與捷徑的曲線不在這一批。
- **沒變的**：沒有關係的卡片照舊排格子放在下方；分區裡的卡片不動；整張白板一次 `saveCanvasData`，一步復原。
- 驗證：`packages/frontend/src/test/boardTidyDag.test.tsx`（菱形、繞圈、隨機 DAG 不重疊與線不穿卡、同輸入同輸出、60 個子筆記的寬樹長寬比在 1/3 到 2 之間）。

## 手機上的白板

- 手勢只在手指落在空白處、主要輸入是手指時：單指移動、兩指縮放加移動、長按 `BOX_SELECT_HOLD_MS`（400ms）後拖曳才框選；第二指落下取消進行中的框並還原選取。
  做法是 `lib/boardTouchGestures.ts` 在 window capture 階段扣住第一次落下，長按夠久才補送給 React Flow，不改 React Flow。
- 手機（`phone`，≤900px）的白板永遠全螢幕且頁面不捲動：只由 `useBoardFullscreen`（`always` 選項）一個入口管，`body.onden-board-locked` 鎖頁；
  藏掉頂列與導覽後的出口由 `components/BoardPhoneNav.tsx` 提供（‹ 返回、標題面板含視角分頁與資訊／更多）。守門 `e2e/browser-app/boardPhoneFull.mjs`。

## 手寫：輸入規則與筆

- **輸入規則只在 `lib/ink/inputPolicy.ts`。** 設定 `penDraws`（預設開）：筆在任何工具下都畫，手指與滑鼠不受影響；兩個裝置層級偏好（不跟帳號同步）由 `lib/inkInputPrefs.ts` 一處讀寫：
  手指＝舊的 `inkStylusOnly`（`"1"`＝只捲動），筆＝`inkPenDraws`（`"0"`＝照工具列）。第一次偵測到筆（引擎 `onPenSeen` → `notePenSeen()`）只在這台裝置從沒選過手指設定時才把手指改成只捲動。
  「手指也能畫」固定在 `PageMoreMenu`，手寫頁、PDF、白板共用；工具列不放觸控筆開關。
- **權限確認時落下的筆不掉**（`lib/gateStrokes.ts`、`components/GatePenBuffer.tsx`）：遮罩還透明時落在它上面的筆，只把指標事件記在記憶體；確認通過、
  同一則筆記同一頁、仍可寫，才交回原本的收筆面，由引擎照平常畫與存。撤權、沒確認就放行（離線）、換頁、唯讀就丟。收筆面是任何走 `InkEngine.addPointerHandlers` 的元素，新的面不用另外接。
- **引擎分開記「最後的繪圖工具」與「手形」**（`InkEngine.tool`／`hand`），`getTool()` 仍回傳工具列目前的樣子。
- **筆 ↔ 橡皮擦的快捷動作**（`lib/ink/penShortcut.ts`，純狀態機；宿主用 `usePenShortcutTool(tool, setTool, enabled?)`，手寫頁、白板、PDF 已接）：
  網頁收不到側鍵本身，只認實機量到的間接訊號（懸空時 pen `buttons` 變化、約 150ms 後無前導指標的 `contextmenu`、畫到一半的 pen `pointercancel` 只保留已畫部分不切換），
  不辨識瀏覽器。判斷時間窗是 `PEN_SHORTCUT_QUIET_MS`（600）、`PEN_SHORTCUT_DOUBLE_MS`（3000）、`PEN_SHORTCUT_CANCEL_MS`（2000，iPad 長按放大鏡的誤觸）。
  唯讀筆跡不切換、不攔 contextmenu。**iPad 全部未在實機驗證**：`test/inkPenDevices.test.ts` 用 jsdom 重播文件上的事件序列，不等於 Safari 真的這樣送。
- **懸停預覽**（`lib/ink/penHover.ts`）只在 `pointerType: "pen"` 且沒有 pen 按著時顯示，`PEN_HOVER_IDLE_MS`（400）沒有懸停事件就消失；滑鼠與手指不顯示。
- **原生殼入口**（`lib/penShortcutBridge.ts`，`bootApp.ts` 安裝）：`window.ondenPenShortcut(source?)` 或 `onden:pen-shortcut` 事件；殼尚未實作，沒有殼就沒有人呼叫。
- **停住修形**（`lib/ink/recognize.ts`，純函式）：只認直線、箭頭、矩形、橢圓／圓、三角形、菱形，只對筆；寧可不修。0.5 秒（`HOLD_MS`）由引擎計時，動過 4px 重算；
  放開時 `InkModel.snapStrokeToShape` 一次提交，一步復原回原筆畫。開關是帳號偏好 `inkAutoShapePref`（預設開）。
- **顏色與預設**：帳號偏好都在 `lib/inkPrefs.ts`（`inkPalettePref`、`inkShapeKindPref`、`inkAutoShapePref`、`inkShapeFillPref`、`inkPresetsPref`），後端 `PREF_SCHEMAS` 同形狀，
  `backend/src/test/prefKeysContract.test.ts` 對 key。顏色存十六進位值；白板畫布（吃主題的面）在深色模式渲染時反轉亮度，**紙不反轉**：手寫頁、PDF 頁、嵌入的手繪圖、引用的手寫區域在兩種主題都是白底（`--ac-pure-white`）、筆跡用存下來的顏色（2026-11-20，見 decisions-ui.md「紙在兩種主題都是白的」）。筆預設最多 `MAX_PRESETS`（6）個，名稱至多 `INK_PRESET_NAME_MAX`。
- **取色器**（`hooks/useEyedropper.ts`、`lib/ink/colorPick.ts`）從資料取色、不讀畫面像素：引擎登記成取色來源，文字框根元素帶 `data-ink-color`。
  取色時下一次按壓以 capture 階段攔下 pointer／mouse／touch／click，且這次按壓的後續事件也不讓頁面看到（`keepFromPage`），否則筆的 `buttons≠0` 會被當成側鍵切成橡皮擦。
- **形狀**：幾何只有一份，`@onden/markdown` 的 `inkShapes.ts`，引擎、頁面 SVG、靜態 SVG 共用；形狀是引擎的工具（`InkActiveTool` 的 `"shape"`），不在宿主另寫一個指標面。
  形狀只增不改（橡皮擦整個拿掉、復原還原），不認得的 kind 原樣保留不畫。填色 `InkShape.fill?: "none" | "solid"`，半透明 `INK_SHAPE_FILL_ALPHA`（0.25），外框不透明；
  還不能選取已畫好的形狀再改填色。
- 引擎依手指是否捲動把互動元素的 `touch-action` 設成 `pan-x pan-y` 或 `none`，並設 `-webkit-touch-callout: none`、擋 `selectstart`；白板的 `.canvas-ink-capture`（`CanvasInkLayer.css`）也是 `touch-action: none`。Scribble 是否仍吞事件未實測。
- 插入圖片／相機：`InkToolbar` 的 `insert`，只有手寫頁與白板傳，PDF 不傳（`page-images.guard.test.ts`）；上傳只有 `hooks/useImageUpload.ts` → `uploadMedia` 一條路。
  白板的插入重用拖放圖片的 `dropImagesAsCards`。

## 手寫與 PDF：頁面本子與存法

- 手寫與 PDF 分頁共用頁面本子。鍵盤縮短視窗時，底部工具列仍要能操作，紙面在剩餘高度內捲動，最後一頁與新增頁按鈕都要能到達。

- **一種頁面。** PDF 筆記與手寫筆記都是 `pagebook/PageBook`：它只認頁面信封 `InkPages`（`@onden/markdown/ink`，`inkPages.ts`），背景是 `(page) => ReactNode` 插槽，不認得 PDF；
  不要在頁面元件寫死「是不是 PDF」。頁 key：`pdf:<n>`（舊 PDF 筆記）、頁面清單（`note_pages`）裡 PDF 段的頁 `<段的前綴>:<n>`、手寫第一頁 `page`、其餘空白頁用 uuid（只由 `@onden/markdown/note-pages` 的 `mintPageId` 產生，不重複使用）、投影片保留 `slide:<id>`（尚未畫）。頁寬固定 1000 單位，筆跡與縮放無關。
- **鏡頭**：一個原生捲動容器；縮放是頁的 CSS 寬度（`PAGE_ZOOM_MIN`–`PAGE_ZOOM_MAX`＝0.5–4）；兩指縮放用 `touchSplit` 預覽，甩動用 `lib/ink/glide.ts`。
  每頁一個引擎，只有畫面附近的頁才有（`PageInkSurface`），其他頁畫 `PageInkSvg`；引擎收掉前先把內容交回 `InkPageSession`（`lib/ink/pageSession.ts`）。
  `tool` 為 `null` 時不掛 `PageInkSurface`（PDF 的選取與文字工具、唯讀手寫），讓文字層收得到指標。頁是固定高度的紙，不會因筆跡往下長。
- **頁面清單筆記的 PDF 頁上的劃線是摘錄**（2026-12-03）：「劃線」工具（`components/pdf/PdfMarkLayer.tsx`）把選的那段寫成摘錄附加到這則筆記的內文（`lib/data` 的 `noteBodyEdits.appendExcerpt`），
  色塊每次由頁的文字層算出來（`lib/pdf/locateQuote.ts`），不存座標；「移除」拿掉那段摘錄、「→ 卡片」走區塊→子筆記，子筆記裡的劃線照樣畫。
  PDF 頁的「引用」框可「加到內容」（同一個附加函式）。舊的整篇 PDF 筆記（`PdfNodeView`）照舊用 `ink_data` 的位置紀錄，兩者並存到搬遷（劃線提案第 5 步）。
- **「手指只捲動」時，劃線與引用工具上的手指**（`lib/ink/fingerPress.ts`，`usePageTextDrag` 與 `useInkRegionFrame` 共用，時間與距離和白板框選、筆記列表長按同一組 `HOLD_MS`／`HOLD_SLOP`）：
  停著放開 ＝ 點一下（劃線：開色塊選單；引用：收起舊框）；移動超過 `HOLD_SLOP` ＝ 捲動，這次按壓作廢；停滿 `HOLD_MS` ＝ 接手並 `vibrate`，之後拖動才選字／拉框，放開後的選單與筆選的一樣。
  只在長按成立後才 `preventDefault` touchmove，成立前什麼都不擋；`fingerSurface`（＝`holdSurface`）要在手指落下前就掛上非 passive 的 touchstart（Samsung Internet 在手勢開始後改 `touch-action` 沒用）。
  第二根手指或 `pointercancel` 作廢。筆、滑鼠、「手指也能畫」照舊：直接拖就選；「手」工具時筆照樣寫字（`penDraws`）。元件不讀 `pointerType`。
- **PDF 頁的文字一律帶位置，掃描頁在瀏覽器裡辨識**（業主 2026-12-07 破例，#2497）：OCR 只用在沒有文字層的 PDF 頁（`lib/pdf/ocr.ts`，有文字層的頁直接讀 pdf.js 的行），
  在瀏覽器跑（tesseract.js、繁中＋英文，檔案由自己網站 `/ocr/<版本>/` 提供，用到才載；`lib/pdf/ocrEngine.ts`），逐頁寫入、可停可續；
  兩種來源存成同一個隱藏屬性 `pdf_lines`（每行 `{ text, box }`，頁寬 1000 單位；`@onden/markdown` 的 `pdfLines.ts`），`pdf_text` 由它導出（`lib/pdf/pdfPageText.ts` 是唯一寫入口）。
  掃描頁沿用同一套 pdf.js 文字層與「劃線」（`PdfPageBackground`／`PdfMarkLayer` 的 `scanLines`），不另做選字。手寫不做 OCR，交給 AI 看圖（#2495）。
- **引用一塊帶得出框裡的字**（#2497 PR B）：規則只有一份，`@onden/markdown` 的 `pdfAreaText`（行的高度至少一半在框內才算、字的中點在框內才取）；伺服器讀法集中在 `services/regionQuotes.ts`，
  getNode 的 `region_quotes`、AI 筆記區塊的「引用內容：…」、搜尋（引用它的筆記也找得到，PDF 文字命中帶 `pdf_hit` 頁與行）、Markdown 匯出與發布網站的引用行都從那裡來；只取讀者（AI 則是可送出）讀得到的筆記。
- 引用框與已引用區域的底色是半透明，框裡看得到底下的頁面與劃線。
- 觸控裝置上，手寫頁與 PDF 的停靠工具列一行放不下時換成多行（`InkToolbar docked`，見 [decisions-ui.md](decisions-ui.md)）；白板的浮動工具列不換行。
- **PDF 只有一條工具列**（共用 `InkToolbar`，PDF 以 `leadingTools`／`trailingTools` 加「選取」「文字」與 `PageMoreMenu`）；`PdfNodeView` 的 `selectTool` 是唯一換工具入口，離開繪圖工具前先 `commitDrawSession()`；
  Esc 回選取並保留已畫的；復原／重做：文字工具作用在文字框，手形在文字框有步驟時也是，其他工具作用在筆跡。
  清除全部標註先經 `confirmDialog`。「放大畫面」是共用的 `ExpandPaneButton`＋`useExpandedPane`。
- **存法有兩種格式，PDF 雙寫。** PDF 的 `ink_data` 信封多 `units`（`InkPages`）與 `unitsFrom`（寫 `units` 時舊欄位的指紋），舊欄位 `pages[n]`＋`drawing`／`shape` 記錄仍由 `units` 產生，讓舊版前端照樣讀寫。
  讀：`units` 與舊欄位指紋相符才信 `units`，否則從舊欄位轉（`pagesFromLegacy`，純函式，不寫 migration；在 `@onden/markdown/ink` 的 `pdfLegacyInk.ts`，前端 `lib/pdf/pageUnits.ts` 轉匯出，伺服器的 PDF 頁面轉換 `services/pdfPageConversion.ts` 用同一份）。
  **寫舊格式的唯一入口是 `lib/pdf/pageUnits.ts` 的 `setPdfPageDoc`**（`guards/ink.guard.test.ts` 鎖住）；停寫舊格式要先問業主。
  手寫筆記的 `ink_data` 本身就是第一頁，其餘頁在 `morePages`（`notePages`／`noteDoc`），不另存第二份；沒有 `toolId` 的舊筆跡讀成 `toolId: "uniform"`（等寬）。
  不需要 `requires`：舊前端原樣保留 `units`／`unitsFrom`，`mergeEnvelope` 只在三方都相符時才重算 `unitsFrom`。
  例外是頁面清單的本子（`note_pages`，2026-11-17）：第一頁可能是 PDF 的頁，沒有自己的 `page`，`noteDoc` 存一張空的載體頁並在 `morePages` 標 `carrier`
  （`inkPageOrder` 不把它當一頁），同時寫 `requires: ["note-pages"]`（`INK_KNOWN_FEATURES` 從這版起認得），所以舊前端只能唯讀開啟，不會把載體頁存成真的一頁。
- **三個屬性、一種視角一份筆跡**：`ink_data`（內容是手寫頁或 PDF）、`board_ink`（白板筆層）、`note_ink`（手寫分頁）；鍵的清單 `INK_PAGE_ATTRS` 在 `@onden/markdown` 的 `sharedContract.ts`，前後端都從那裡來，
  同一個 codec、`saveInk(nodeId, doc, base, { attr })`、同一條 `PUT /attributes/:key` 合併與離線佇列。
- **離開頁面不掉筆跡**：`pagehide`／分頁隱藏時 PDF（`commitDrawSession`）與 `InkNodeView` 立刻以 `keepalive` 存出還沒存的筆跡。
- **抬筆就記下**（2026-11-22，[筆記寫入：筆跡：抬筆就記下](../architecture/note-writes.md#筆跡抬筆就記下2026-11-22)）：引擎提交新筆畫時多報 `onAdded`（只有那幾筆），
  宿主做出只含它們的圖（`lib/ink/additions`、`lib/pdf` 的 `pdfWithOnly`）交給 `InkSaver.keepAdded`，記成佇列裡「從無做的存檔」的一列，鍵是下一次存檔的鍵；
  停頓後的整份存檔照舊，用那一列的鍵送出。抬筆不編碼整份圖。
- **存檔基底**（`lib/ink/surfaceSaver.ts` 的 `InkSaver`，手寫、PDF、白板共用）：伺服器回合併值時，下一次存檔先在本機 `mergeInk` 合併再以伺服器文字為基底送 patch，
  不能直接拿伺服器的回答當基底（引擎還看不到別台的筆，下一次存檔會把它們刪掉）；前一次被拒絕的存檔之後的存檔，等沒有存檔在途時用伺服器現值當基底重存，而且從第一筆被拒絕的存檔起，每一次存檔「從哪份筆跡改成哪份」都記下來（`unsent`），重存時依序套在伺服器文字上、各用自己的基底（只用一個舊基底，伺服器已接受的擦除會被當成對方的擦除，使用者之後的復原就丟了）；每一步都做與用戶端先合併同一個檢查（`mergeDropsSent`）：有一步丟掉本機這一版（另一台也改了同一筆、排序在後），就不送重播結果，改送畫面上的筆跡、base 用這串改動最早的那份，由伺服器合併並用 `submitted_value_ref` 留下（#1783 第 4 輪，`test/inkSaverLoser.test.ts`）；
  從歷史還原後 `announceDrawingRestored(nodeId)`，開著的筆層重新載入。
- **另一台的筆跡出現在開著的手寫分頁**：由共用的 `InkNotebook` 唯一決定，`InkNotebook.adopt(laidOut)` 只收「畫面現在的樣子加上別台新增的筆跡、加上同一批頁面的另一種排列」。
  頁數或頁鍵不同、原有的筆跡被改或被拿掉、頁面設定不同、有待重做的操作、還有尚未存的修改或正在落筆（`InkPageSession.isClean`）時整個不收，由下一次存檔照上面的規則合併。
  每個已掛載的畫布先各自驗證（`InkModel.takeStrokes`；筆跡規則在 `lib/ink/additions.ts` 的 `onlyAddsStrokes`；復原堆疊裡「變形」留下的筆跡 id 保留，同 id 的筆跡不會畫兩次），全部通過才一起換，兩側同時重畫；
  不記成編輯，所以不觸發存檔，復原只回到本機的操作，不會拿掉別台的筆。沒有掛載的頁面下次掛載時讀到書本。
  來源有三個，都走同一個入口（`OpenBook.remote`）：同步送來的 `note_ink`／`note_pages`（`onRemoteNoteInk`）、伺服器對本機存檔的回答多了別台的筆（含離線佇列之後的回答，`InkSaver` 在沒有存檔在途、排隊、被拒時才通知）。
  普通手寫簿直接用通知帶的值（`InkSaver.takeRemote`：畫面真的顯示了，才把它當下次存檔的基底）。列有 PDF 的書不信通知帶的值，也不用本機舊清單去畫：任何來源都只讓書「欠一次讀取」，
  向伺服器一次讀 `note_pages` 與 `note_ink`（`reads.notes.listedInk`，兩側共用，同時間只有一個讀取，期間又來的通知只多讀一次）；讀到清單加筆跡才採納。
  讀不到（該篇有排隊或進行中的寫入、離線、逾時、沒權限）、讀到了但現在不能顯示（正在落筆、有尚未存的修改）時維持「欠著」，等下一次通知、存檔回答、重新連線時再讀；讀回來時書本、版本、匯入、工作區任何一項已換掉就丟掉答案。
  欠著時存檔（`OpenBook.save`）會先讀一次（最長等一次讀取的逾時，15 秒；讀取失敗或丟例外也照常送出）：讀到換檔就把這份筆跡放進復原區、不送出；讀不到（離線）就照常存檔、仍欠著，之後讀到換檔就鎖定。等著送出的存檔由 `InkSaver.later` 保管：抬筆已記下的筆畫歸它（等多久都不放掉），之後的筆另起一列；這段期間讀回來的圖一概不收（它沒有看過那些筆跡，收了再送出會把別台的筆當成本機刪掉），書照舊欠著。
  **沒有保護的情況**：換檔前已畫在離線、已進寫入佇列的筆，重新連線時由佇列直接送出，書本來不及判斷，仍可能併進新檔（要伺服器端的前提條件才擋得住，另案處理）；偵測到之後只擋住之後的寫入。
  頁序與筆跡一起換：`OpenBook.receive` 用「現在讀回的清單」照開書時同一個 `buildNoteBook` 排出畫面該有的樣子，`adopt` 通過後才發布新清單，兩邊同一步更新；`PageBook` 在只是換順序時讓各側留在原本看的那一頁（引擎不換）。
  別台新增整頁、刪頁、擦除、改形狀等 `adopt` 回「跟不上」（`behind`）的差異不在這條路上：畫面維持原狀，窗格頂端用 `handwriting-pane-notice` 說「在別台有更動，重新開啟就會看到」，讀到「跟不上」就算讀過（不再欠著，之後每次存檔不會多讀），換檔由下一個通知重新欠一次讀取偵測；提示在重新開啟後消失（某次讀取剛好又收得下時也會消失）。正在落筆或有未存修改只是「等」，不顯示。
  自己存檔的舊回聲晚到不會誤報：讀取前後該篇有寫入或待傳的屬性就當作沒有答案，收下前還要求本分頁沒有任何存檔在途、排隊、被拒。
- **PDF 被另一台換成別的檔案**：筆跡只記頁鍵不記檔案。讀回的清單（不是開書時的清單）裡同一個頁鍵前綴（`keyPrefix`，沒有就用 run 的 id）指到別的檔案時，`PageList.lock` 讓兩側轉唯讀並提示重新開啟筆記；
  正在落筆的筆等抬筆、結算後才鎖（`InkPageSession.whenSettled`），鎖定後（含落筆中）畫的東西整份走 `keepReplacedPdfInk` 進復原區，不送出、不排隊、不寫鏡像，也不再寫清單或插入空白頁。
- **合併一次吃所有頭**（`@onden/markdown/ink` 的 `mergeInkHeads(base, heads)`；`mergeInk` 是兩個頭）：結果只看 base 與那組頭，與到達順序、重複、把 base 當一個頭無關；
  兩邊改同一樣東西時由頭的文字順序決定留哪一版並回報。輸掉的那一版要找得回來：伺服器在衝突紀錄多存 `submitted_value_ref`（後端 `sentVersionLost`），
  `revertInkConflicts` 兩個方向都能拿回。**用戶端先合併時同一條規則**：先合併的結果若丟掉本機這一版（`lib/data/inkMergeLoss.ts` 的 `mergeDropsSent`，與後端 `sentVersionLost` 同一個判斷），`InkSaver` 不送合併值，
  改送本機原版加真正的 base（上次存的那份），由伺服器合併並留下；`rebasedOnStored`（伺服器不認得 base 的超大請求）照舊送合併值：原樣整份送出會蓋掉現值、靜靜藏掉另一台新畫的筆（#1783 第 3 輪審查），所以這條少見的路接受「寫入者那一筆有爭議的版本沒被記下」。
  本機贏的那一方，對方的版本本來就是它自己的存檔、在歷史裡。**伺服器判定本機輸了時只告訴人，不在筆底下換掉畫**（業主 2026-11-20「按建議」）：
  `saveInk` 收到的回答帶 `conflict.ink_conflicts`、且合併丟掉了這次送出的版本（同一個 `mergeDropsSent`）時，跳一次提示（`lib/inkVersionNotice.ts` 的 `notifyInkVersionNotKept`），
  畫面維持本機版本到重新載入；衝突紀錄在收件匣，按還原拿回。兩邊都改過的同一筆由固定順序決定，不是後存的贏（業主沒有反對）。

## 手寫存檔量

量測在 [pdf-ink-save-measure-2026-11-15.md](../research/pdf-ink-save-measure-2026-11-15.md)。

- **上傳**：`makePatch`（`packages/markdown/src/textPatch.ts`）沒有行錨點時改以物件邊界當錨點切多個 hunk，一筆只送一筆。只有用戶端做 patch，舊用戶端與協定版本不受影響。
  整份請求超過上限時先讀伺服器現值、本機合併再送 patch（`lib/data/rebasedPatch.ts` 的 `rebasedOnStored`）。
- **儲存**：超過 `INK_CHUNK_THRESHOLD`（192 K 字）的墨水值依內容切成約 8 KB 區塊，存在該筆記自己的 `ink_chunks`，`ink_manifests` 記每次存檔的區塊清單（`services/inkChunks.ts`，migration 203）。
  事件的 `value_ref` 仍是整份值的 sha256；讀取點（`readInkValues`／`readInkValue`）兩種格式都讀。區塊只屬於一則筆記，永久刪除時 `ON DELETE CASCADE` 一併帶走。
- **清理**：沒有任何事件還指到的清單與區塊，由 `services/maintenance/prune.ts` 的 `collectOrphanBlobs` 清掉；事件仍指到的歷史版本不精簡（刪資料要業主同意）。值本身沒有大小上限（只有 nginx 的 20 MB）。
- **備份**帶當前的整份值（`node_attributes`），不帶區塊與清單、也沒有墨水的版本歷史（`backupInventory` 把 `ink_chunks`／`ink_manifests` 列為「不在備份」）；還原後該筆記第一次存檔就是它自己的區塊。
  世界產生器 `packages/backend/src/test/helpers/roundTripArb.ts` 的 `bigInk` 讓部分筆記帶超過門檻的 `ink_data`，
  `packages/backend/src/test/properties/{backupRoundTrip,backupHostHop,backupRestoreRerun}.property.test.ts` 都開著它；
  還原演練 `packages/backend/scripts/drillInvariants.ts` 檢查區塊與清單列數不減、事件指到的墨水版本都讀得到；瀏覽器版用 `e2e/browser-app/bigInk.mjs`。

## 頁面文字框與圖片層

- 文字框（`page_text`）與圖片（`page_images`）是**核心書寫層**，各是獨立屬性、不放進 `ink_data`；格式與合併在 `@onden/markdown/page-text`、`page-images`（頁面單位、同一套 `pageKey`）。`v` 大於 1 只讀，未知欄位原樣保留。
- 元件 `components/page/TextBoxLayer.tsx`、`PageImageLayer.tsx`；狀態與存檔時機在 `lib/pageText/controller.ts`、`lib/pageImages/controller.ts`，共用骨架 `lib/pageLayer/store.ts`（文件、復原堆疊、選取、與上次不同才存並帶 base）與 `useLayerController`。
- 後端合併走 `attributeWrites` 的 `ITEM_MERGES` 表（依 id 三方合併；兩邊都改→後存的為準並記成 `ATTRIBUTE_CONFLICT`，欄位 `page_text_conflicts`／`page_images_conflicts`；一邊刪一邊改→保留修改）。
  一次儲存是一筆 `ATTRIBUTE_SET`，不開新事件類型或路由。輸入法組字中不存、不動作。
- 圖片的 `src` 只認 `/api/media/<id>`，其他位址讀取時丟掉；圖片本體在墨水下面（`part="art"`），控制在墨水上面（`part="controls"`）且只在手形工具時出現。
- **復原順序只有一份**（`lib/editOrder.ts`）：筆跡、文字框、圖片（含貼紙）各有自己的堆疊，每一步帶同一套順序號。復原（按鈕、⌘Z、兩指點）退最新的一步，重做（三指點）放回最早退回的一步，與目前選哪個工具無關；一次貼上、搬移、刪除、拆成筆跡共用一個號。任何新編輯讓退回的步驟都不能再重做。離開畫面的頁引擎帶走它自己的步驟，其他順序不變。文字框編輯中的 ⌘Z 只管文字框。
- 手寫分頁（`HandwritingPane`，含 `NotePagesBook` 的 PDF 頁）也有文字框與圖片層：跟筆跡一起讀 `page_text`／`page_images`，用 `hooks/usePageLayerSources.ts` 做成與「內容」分頁同樣的來源交給 `InkNodeView`（一套接線，不另寫）；疊放一樣是 PDF 背景之上、筆跡之下。
  拖進或貼上的圖片走同一個「插入」（`NotePagesSurface.insertImages`；檔案種類照 `lib/fileIntake` 的 into-pages）。例外：**沒有頁面清單**、而且「內容」是手寫頁（`ink_data` 是一頁）的筆記，分頁不顯示這兩層——兩邊的第一頁都是 `page`，會共用同一批文字框與圖片；這時 `InkNodeView` 沒有文字層，不顯示「文字」與「插入」。

## 手寫頁的引用一塊區域

- 單位是一塊矩形區域，不是一組筆畫：筆畫留在原頁，之後補寫的也會出現。語法 `![[筆記|ink=頁@x,y,w,h]]`，解析與序列化在 `@onden/markdown` 的 `inkRegion.ts`
  （前端、後端發布、網站共用）；頁用 page key，座標是頁內單位的整數，最小邊 `INK_REGION_MIN`（24）。標題不能當名字時改用 `onden://node/<id>`（`titleNamesNote`，與解析同一個規則）。
- 畫區域與畫整張圖共用 `@onden/markdown` `inkSvg.ts` 的 `drawDocument(ink, within?)`；app 內只用讀得到的筆記解析，讀不到＝「找不到」，不露筆畫。
- 發布時（業主 2026-11-20，參考 Quartz）：已發布筆記嵌入的手寫（整張或一塊區域）**跟著嵌入它的筆記**凍結成圖，即使手寫所在的空間不發布；
  只出去嵌入的那一張圖（區域外的筆畫、其他頁、標題、名字都不出去），手寫本身沒有頁面也沒有連結。手寫自己標「不發布」、被刪、在別人的個人空間、發布者讀不到，就不帶圖，
  由 `redaction.ts` 變 label 或網站語言的佔位字（中文網站「（未公開）」），區域參數不當成 label。規則與下架見 [網站的呈現模型](../architecture/site-render-model.md)〈嵌入的圖跟著筆記走〉（`drawingEmbeds.ts`）。
  純文字讀法（摘要、搜尋片段、反向連結前後文、閱讀時間、AI 面板）一律不顯示區域參數（`splitWikilink`、`blankInkRegionSyntax`）。
- 本機存檔與別台同步來的變化（`announceDrawingChangesOf`）都讓區域嵌入重畫；同一來源被引用多次共用一次讀取（`drawingChangeSerial`）。手寫頁工具列的「引用」是 `QUOTE_TOOL`（手機直向在「更多」裡）。

## 手寫頁的「選取」與複製貼上（業主 2026-12-05 破例）

- **一個機制**：手寫頁複製進白板那份記憶體剪貼簿（`lib/boardClipboard.ts` 的 `BoardClip`，無卡片、帶 `ink` 與 `layers`），筆跡部分就是白板的 `InkClip`（`lib/ink/clip.ts`）。
  白板複製的筆跡貼得進手寫頁；手寫頁複製的筆跡貼得進白板。白板沒有文字框與圖片層：貼上時只貼筆跡並提示一句，只有文字框／圖片時提示「沒有東西可貼」，不默默丟。
- **選取工具**（工具列「選取」）：拖一個框，碰到的筆跡（看得見的點）、形狀、文字框與圖片就是選到的東西；空的文字框不算。
  **選取是一組 id，不是那個矩形**（業主 2026-12-24：「選取框拖動時會一起帶走」）：直到重新選或收起前不變，貼上後正好是貼上的那些；
  拖到別的字上面、別台在框下加了筆畫，都不會變成選取的一部分。復原或別台拿掉的東西離開這組，空了框就收起。
  這組 id 與它的外框、搬移、縮放、刪除、取副本只有一個主人 `lib/ink/pageSelection.ts`（呼叫者不知道東西在筆跡、文字框或圖片哪一份）。
- **外框**：貼著整個被選的東西（不是拖出來的範圍），留一點邊、不填色；文字框高度由行數估（不存高度），自動換行的長段落框會偏矮。
- **拖動中**：內容跟著手指走（`lib/ink/selectionGhost.ts`：筆跡畫一次在自己的畫布、頁面上暫時不畫；文字框與圖片套 CSS transform），放開才寫入，取消什麼都不改。
  手指在選取框上一定是拖它（即使「手指只捲動」），第二指落下取消拖動並照常兩指縮放。
  一次只有一個拖動（`hooks/useInkRegionFrame.ts`）：拖動中紙上落下的手掌或筆一律不理，不接手、不取消，也不算點一下或長按；只有手指拖動時落下的第二指是縮放。
- **框下的列**：複製、存成貼紙、刪除、取消（44px 圖示）；工具列只有「貼上」，同一個動作不出現兩次。列永遠留在看得到的範圍（`hooks/useBarInView.ts`）。
  「引用」工具用同一個框元件，行為不變。
- **頁面上的控制項歸按它的人**：`lib/ink/pageControl.ts` 是唯一清單（按鈕、輸入框、連結、`data-page-control`）。觸控分流與引擎不取消它上面的筆觸、不當成筆畫；
  其他地方筆照畫。例外：筆壓在紙上時落下的其他接觸一律是手掌，按鈕上的也取消；筆剛抬起的寬限期（`PALM_GRACE_MS`）內手指照樣按得到按鈕，但不算進兩指縮放。框與角是拖曳面，不在清單裡（筆在上面仍要擋住捲動）。
- **貼上**：放在目前**真的看得到**的範圍中央（含放大後的水平位置）、不超出頁面；原件還在複製的位置、會蓋到它時改放在旁邊。筆跡 `engine.pasteClip`（新 id，走一般存檔），文字框 `addBox`、圖片 `addImage`（控制器換新 id、各自存檔）。貼完選到的就是貼上的那些。
- **復原**：一次貼上、搬移／縮放或刪除寫到筆跡、文字框、圖片三份時用同一個順序號（`hooks/usePageClipboard.ts`），照「復原順序只有一份」整次退回。
- **存成貼紙**（貼紙第 1 批，[設計](../architecture/proposals/stickers-2026-12-06.md)）：框下方的列（手寫頁與白板）多「存成貼紙」，用同一個框取的內容（`usePageClipboard` 的 `take`，不另寫取框）；存檔走 `lib/data` 的貼紙 writer，對話框在失敗時留著輸入。
- **入口**：工具列在選取工具時多「貼上」按鈕（觸控不靠鍵盤；手機直向在「更多」裡，任何工具下都在，貼上後切到選取），其餘動作在框下的列；桌機 ⌘/Ctrl+C、V 走頁面的 copy／paste 事件，焦點在文字框或輸入框時屬於文字。
- **搬移與縮放（貼紙第 2 批，業主 2026-12-06）**：選到的筆跡、形狀、文字框、圖片一起走；拉四個角等比例縮放。算法只有一份：`lib/ink/frameTransform.ts`（舊框對應到新框），手寫頁與白板共用（白板角落縮放在 `hooks/useInkSelectionScale.ts`，只動筆跡、不動卡片）。一次拖動或縮放是一個復原步驟；縮放記下前後的點（`InkModel.reshapeItems`），不靠反運算，所以復原不會累積誤差。
- **貼紙面板（貼紙第 3 批，業主 2026-12-06）**：手寫頁與白板的工具列各一個看得到的「貼紙」按鈕（`components/stickers/StickerPanelButton`，不在 ⋯ 裡），桌面指令面板有「插入貼紙…」（`lib/stickerPanelRequest`）。面板本體 `StickerPanel` 第一次按才載入：窄於手機（頁面自己的寬度 ≤ 600px，不看視窗）是底部抽屜，否則是按鈕旁約 320px 的彈出面板。分頁：最近用過（帳號偏好 `recentStickers`，最多 24 個 id，`lib/stickerRecent`）、收藏、各貼紙集（「未分類」最後）、最近刪除的貼紙（放回、永久刪除、全部清空，不自動清）；搜尋在本機比名稱與集名。**點一下＝放下**：白板走既有的貼上（`useBoardClipboard.placeClip`，只放筆跡與形狀）；手寫頁放成一張圖片，見下一點。也可以**拖到頁面**（業主對提案回「做」）：手指與筆按住浮起再移動，滑鼠直接拖；原地放手（觸控）或右鍵（滑鼠）開選單，手勢是共用的 `trackPointerDrag`。拖著時面板收成一條「拖回這裡取消」（手機在底部，彈出面板在靠工具列那一側），版面不動，放手後清單還在原處；Esc／返回只取消這次拖曳。手寫頁上拖著的大小就是放下的大小（`useStickerPlacing.landingSize`）；看不見的頁面、白板範圍外放手不放並說明。選單有：改名、搬到別集、收藏、刪除；「選取」可多張一起搬或刪。**這批還沒做**：「刪一整集」是逐張移到最近刪除（沒有伺服器端的整集一次操作與一次復原）；內建分頁（第 5 批）。
- **放上手寫頁的貼紙是一張圖片**（業主 2026-12-24：「目前貼紙很難用」「貼紙應該是圖片吧」「目前貼紙比較像重新寫一遍」「貼紙我認為可以開始強化了」；以下是做這件事時的解讀，[提案 §8.4](../architecture/proposals/stickers-2026-12-06.md)）：
  - 它是什麼、怎麼畫、落在哪、怎麼拆回筆跡，只有 `@onden/markdown` 的 `placedSticker.ts` 知道；存在 `page_images`（內容自己帶著，不上傳），畫面、匯出、發布、引用區域都呼叫它。面板只說「放這一張」。
  - 一個物件：拖、拉角、上方把手轉（一般圖片也能轉，接近 45° 的倍數會吸過去）、一顆刪除、一步復原；橡皮擦不切它。
  - 選取時的按鈕（圖片一顆、貼紙最多兩顆）只由 `lib/pageImages` 的 `actionsPlace` 決定位置：照轉過後看得到的圖形，貼在圖旁最近的空位，不碰圖與任何把手，整顆在紙上且在目前看得到的範圍（`useOnScreen`）；圖把畫面占滿時才蓋在圖上。拖動與轉動時從原來的位置跟著走，不左右跳。螢幕鍵盤與頁面上浮著的控制項不算在看得到的範圍外。
  - 點一下落在**真正看得到的那一塊**的中間（含左右捲動與放大），大小最多看得到範圍的六成；連點不會完全疊在一起。
  - 放下後直接選著、可以馬上拖，**筆不換**：按別處就放開選取，照原本的工具繼續寫。
  - 手機點一下後抽屜收起來，下次打開記得分頁；寬螢幕面板留著。
  - 「⋯」裡有「拆成筆跡」。轉過角度的形狀拆開後是線（填色拿掉），文字框擺正。
- **面板裡的貼紙不寫名稱（業主 2026-12-28「不用寫名稱」）**：只有圖；名稱留給螢幕報讀、滑鼠停住的提示與搜尋。畫不出來的貼紙（灰色圖示）仍寫名稱；設定裡整理貼紙的那一頁也照寫。
- **內建貼紙**（[提案 §8.5](../architecture/proposals/stickers-2026-12-06.md)）：60 張隨 App 的 Fluent Emoji 在面板的「內建」分頁，沒有自己貼紙的人一開就在這裡。資料在 `lib/builtinStickers`，只能經 `hooks/useBuiltinStickers` 載入（開機守門）；不進貼紙表，放下的是自帶 SVG 的貼紙，走同一個放置模組。新增圖要改 `packages/frontend/scripts/builtin-stickers.mjs` 與清單，編號不重用。
- **貼紙白邊**（業主 2026-12-24 對清單回「都派」）：放下的貼紙在「⋯」選單有「白邊」開關，一步可復原；選擇記在這台瀏覽器，下一張照用，預設關（開關都在白紙上比過：手寫開了只多一圈陰影，沒有明顯比較好）。
  - 只存 `fx: { edge: "white" }`，不存畫好的圖。外框由 `@onden/markdown` 的 `stickerEdge.ts` 算成一條向量路徑（只有 `placedSticker.ts` 呼叫它），不用 SVG filter；粗細以頁面單位計，所以大小貼紙一樣粗；小缺口補起來、外圈圍住的地方填滿。
  - 透明圖片要知道哪些像素不透明，只有主機解得了圖：App 是 `lib/stickerCover.ts`，伺服器是 `services/stickerPictures.ts`（sharp），都掛在 `PictureHref.cover`；沒有時框它的長方形。
  - 內建貼紙是自帶的 SVG：App 一樣解成像素沿圖案走；伺服器不替它算輪廓，畫在網站與嵌入時框長方形。
  - 自帶的 SVG 是筆記內容，能改筆記的人都寫得進去，伺服器又會把它畫成圖：`readStickerArt` 只收平面圖形（路徑、圓、橢圓、方塊加純色），其他一律當成看不懂的貼紙（灰框、原樣留著）。實測 388 個字的濾鏡就能讓伺服器算 2 秒。平面圖形太多也會慢（40 萬字的一條交叉路徑 50 秒），所以上限 16,000 字，內建最大的約 2,000 字。以後要加漸層圖，先放寬這裡。
  - 發布的網頁與嵌入帶著的圖（`pendingPictureHref`）刻意沒有 `cover`，圖片的白邊框它的長方形：照輪廓畫會存進圖裡，圖片收回權限後仍看得出形狀。
  - 開了白邊的貼紙是一塊白紙：深色下裡面的墨色不反相。
  - 畫面上白邊一次做幾張（`StickerArtView`），整頁先出來、白邊跟上。
  - 貼紙面板的縮圖、白板上的貼紙（是筆跡）、拆成筆跡後都沒有白邊。
- **筆畫不再是「畫好就不變」**：搬移與縮放在同一個 id 上改點的座標（點的數量不變，所以以點的編號記的擦除仍對得上）。存檔時判斷「有沒有變」、跨裝置合併時判斷「是不是同一條」，都用 `@onden/markdown` 的 `strokeKey`（id、樣式、點數、頭尾點），只有這一份；合併照 id 三方合併：一邊搬了、另一邊沒動，採用搬過的；兩邊搬得不一樣，記成衝突。規則寫在 `packages/markdown/src/ink.ts` 檔頭。
- **限制（還沒做）**：歷史的筆跡差異（`inkDiff`）看不到「搬了」；剪貼簿在記憶體，重新整理就沒了（與白板相同）；不寫入系統剪貼簿的自訂格式。不改資料格式、沒有 migration。

## 任何筆記都能開「手寫」分頁

- 筆跡存在這則筆記自己的 `note_ink`（`NOTE_INK_ATTR`），格式就是手寫筆記的頁面信封；不用 `ink_data`，因為 `OverviewEditor` 看到 `ink_data` 會把「內容」分頁換成手寫頁。
- 分頁是 `function_refs` 的一列，layout `"handwriting"`（`HANDWRITING_LAYOUT`），不需要 migration。後端 `modules/handwriting`（`noteViewLayout: true`），前端 `modules/handwriting` 的 `noteView`；
  handwriting 仍是內建模組（筆的設定頁在設定 › 書寫 的「手寫」段），`NOTE_VIEW_MODULES` 把內建模組與 library 模組合成同一個清單。每則筆記最多一個，已有就開啟它（`useAddView` 的 `firstTabOf`）。
- **刪分頁不刪筆畫**：`deleteNoteView` 只移除那一列，筆畫是另一個屬性，再加回分頁就看得到。內容已是手寫頁（`ink_data`）或 PDF（`pdf_url`）的筆記，「＋」不列「手寫」（`useHasPageSurface`）。
- 畫面與 `OverviewEditor` 共用 `InkNodeView` 與 `useInkSurfaceSaver(attr)`；沒有編輯權限的成員看得到分頁，顯示唯讀提示。`getNode` 的屬性不含筆跡屬性（`isInkPageAttr`），也不含 `note_pages`／`pdf_text` 的原值（`pdf_text` 只給有文字的頁數）；PDF 的文字另在結果的 `pdf_text` 欄（每頁一行），給 AI 讀全文。
- **頁面清單（`note_pages`，2026-11-17，[提案](../architecture/proposals/pdf-pages-in-note-2026-11-16.md) 第 1 步）**：筆記有 `note_pages`（空白頁與 PDF 檔的頁段，`@onden/markdown/note-pages`）時，
  `HandwritingPane` 改載 `NotePagesBook`（延後載入，一般手寫分頁不載 pdf.js），畫面仍是同一個 `InkNodeView`。筆畫仍在 `note_ink`，以頁 key 為鍵。
  清單由伺服器以 `mergeNotePages` 合併（`MERGED_KEYS`）；比這版新的清單不能寫（409 `pages_version`）。沒有 `note_pages` 的筆記與以前完全相同；
  **建立這種筆記的入口（提案第 2 步，2026-12-01）**：「＋ → 上傳檔案」做的 PDF 筆記是一段 PDF 頁＋`pdf_text`＋分頁「PDF」排第一與隱藏的「內容」（`lib/pdf/pdfNote.ts`，一個請求）；PDF 拖到有頁面清單或空的手寫分頁，接在最後（`addPdfsToNotePages`）。已有自己手寫頁、沒有清單的分頁不接。文字裡拖入與 `/` 仍是舊形狀。沒有 migration。
  **加頁與刪頁（提案第 3 步，2026-12-01）**：「＋ 新增一頁」（頁面最下方與工具列「⋯ › 在這頁後面加一頁…」）開 `AddPageSheet`（手機是底部面板）：「空白頁」或「PDF…」，
  都放在**畫面上這一頁後面**；落在 PDF 段中間就切段（`insertBlankPage`／`insertPdfPages` 共用 `cutAfter`，舊頁 key 不變）。PDF 可一次選多個檔、在面板裡看縮圖選頁（全選、全不選、打「1-3, 5」），
  按「加入」才上傳，全部上傳完才寫一次清單（`addPdfsToNotePages`）。「⋯ › 刪除這一頁…」先確認；清單用 `removeNotePage` 切掉那一頁，筆跡由畫面存檔帶走，
  `page_text`／`page_images`／`pdf_text` 裡那一頁由各自的寫入拿掉（`removePageFromLayers`）；PDF 檔不動。刪完的提示有「復原」，一次放回全部；之後在歷史裡（畫的版本與清單）也找得回。離線不能刪頁、不能加 PDF。
  已有自己手寫頁、沒有清單的分頁仍不能加 PDF（第一頁 `page` 是保留字，放不進清單；要搬就得改它的 key），「＋」照舊在最後加空白頁。
  區域引用 `ink=` 的頁 key 可以是 PDF 頁（`<prefix>:<n>`，`inkRegion.ts`）；這版之前的讀法不認得時把那段當標籤、畫整張圖（不壞）。
  同步、歷史（`inkEventSql(…, "note")`）、備份、複製筆記都跟著屬性走；匯出只在筆記還有手寫分頁時把 `note_ink` 接在內容後面成為 SVG。

## PDF 捲動時的圖片，與被瀏覽器收走像素的 canvas

- **每一頁都有小圖**（`components/pdf/pagePreviews.ts`，每份文件一個，2026-12-26，#3357 列 190）：固定寬 200 canvas px，開著文件就留著，滑過、跳到、滑回來看到的是模糊的那一頁，不是空白。
  頁面元件只交代小圖放哪、自己在哪一層；只畫有頁面元件的頁（只引用部分頁的筆記不花額度在別頁，加頁面板不畫小圖）；同一頁掛兩次只畫一次、第二張拿複本；畫哪一張、什麼時候、丟哪張只寫在這一檔。畫面上沒有小圖的頁先畫（移動中也畫；移動中開始畫的那張畫完，不因滑走取消，否則快速滑動時一張也畫不完）；
  其餘從畫面往外一張一張補，畫面一動就讓路。清楚圖畫好後直接縮成小圖，不重畫同一頁。總量上限 `PREVIEW_BUDGET_PIXELS`＝800 萬像素（32 MB，約 260 張 4:3 投影片或 140 頁直式 A4），滿了先丟離畫面最遠的，畫了也會立刻被丟的頁在畫面移動前不重畫。上限是每份文件各算。
  手機尺寸模擬（390 px、DPR 2.75、CPU 放慢 6 倍、70 頁）：`node e2e/probes/pdfFastLanding.mjs 70 --phone [--wait=毫秒]`。補完 70 頁約 25–30 秒，還沒補到的頁快速滑過時仍可能短暫空白。
- **快速滑動時不開始畫清楚圖**（`components/pdf/viewMotion.ts`：捲動、滾輪、手指移動，靜止 150 ms 才算停；捲動每秒不到一個畫面算慢，量到之前與沒有捲動位置可量時一律當快，兩指縮放當快）。慢慢讀時照樣畫下一頁；文字層與小圖填補仍等停下。

- 每頁的手寫引擎是否啟動、掛載位置由 `Sheet` 自己持有。滑過一頁時不應為這兩項狀態重畫整本。建置瀏覽器版後在前端跑 `node e2e/probes/pdfFastLanding.mjs 300`，用連續八幀大幅改變捲動位置，量最後一次移動至目標頁出圖、清晰的時間。這是模擬，需在同機同負載下比較。

- **清楚圖只給畫面上與附近的頁**（`lib/ink/pageDrawPlan.ts` 的 `planDraw`）：`onScreen`／`near`（畫面與前後半個螢幕）畫清楚圖，`far` 不開始畫。畫好的圖在頁面離開範圍時從頁面拿下來、留在記憶體（`components/pdf/sharpPictures.ts`，所有開著的 PDF 合計 `SHARP_BUDGET_PIXELS`＝600 萬像素，超過先丟離畫面中央最遠的；正在看或快看到的不丟），回頭直接放回、不重畫。
  清楚圖的像素上限是 `cappedPixelRatio`。計畫在 React 之外算（`DrawPlanStore`），每頁只訂閱自己的層級；文字層、連結與手寫面只跟 `near`。
- **一次畫一張，順序只在一處**（`components/pdf/drawQueue.ts`）：畫面上的清楚圖、畫面上的文字層與缺的小圖、附近的清楚圖、更遠的、最後是小圖填補；同一類裡沒有清楚圖的先於縮放重畫，再看離畫面中央近的。
  只有更優先的「類」會取消正在畫的工作（回到佇列），只是比較靠近中央不會。
  同一次提交多頁離開範圍不逐張啟動又取消；畫超過 30 秒的取消並再要求一次（第二次放棄）；在背景的時間不算。
- **canvas 的內容由 canvas 自己回答**：瀏覽器會收走 canvas 的像素（app 在背景、圖形程序重啟；Chromium 可用 CDP `Browser.crashGpuProcess` 重現）——canvas 留著、寬高不變、內容空白。
  PDF 頁在 `contextlost`／`contextrestored`（包含畫到一半時）與回到前景 `isContextLost()` 時，把它當成沒有圖，經同一條佇列重畫；`page` 連同它所屬的文件存，文件換掉舊的不再用。
  手寫（也是白板）的 `Canvas2dCommittedRenderer` 同樣丟掉圖塊並重畫。進行中那一筆的 wet canvas 每次移動整筆重畫，自己會好。
- **文字層只在停下來時鋪**（`components/pdf/textQueue.ts`，每份文件一條佇列，像 `drawQueue.ts`）：什麼時候鋪、什麼時候拆只寫在這一檔，頁面只說「要這頁的字」。
  捲動、滾輪、手指移動中不鋪（靜止 150 ms 才開始），畫面上還有清楚圖沒畫完時也不鋪；一次一頁，畫面上的先；每個 task 只餵 pdf.js 60 段字，鋪好再分批掛上。
  在離線的元素裡鋪：掛在文件裡時，每加一個 span，下一次 `ctx.font` 就重算整份樣式（多 Type 3 小字型的 PDF 捲動要幾百秒主執行緒，#3275）。
  被選取碰到的層，選取離開前不拆、不換。
- **縮放不重量字**：層固定在鋪字時的字級（`--pdf-text-scale`），整層用 `transform` 跟著頁面縮放，所以一步縮放不重排任何字，不呼叫 `TextLayer.update`。
- **捲動時只讀 `scrollTop`**：檢視高度在大小改變時記下（`DrawPlanStore`）。`scrollTop` 是決定畫哪些頁一定要知道的值。
  其餘會逼重排的讀取在指標移過頁面時（`PageBook` 的 `pageAt`／`pageRects`）與縮放保持錨點時，不在捲動路徑上。
- **長任務量測**：`e2e/probes/measurePdfTextJank.mjs`（Type 3 與沒有 Type 3 各一份，`--against` 比兩個建置），只報告不擋。
- **量測與驗證**：`e2e/probes/measurePdfScroll.mjs` 只量不判（`--wide --s9` 是業主平板的幾何），判斷的是 `pdfScrollPicture.mjs`、`pdfContextLost.mjs`、`inkContextLost.mjs`。都是模擬，真機（Android 手機、平板）要由業主確認。


- **拖線方向**：箭頭永遠從開始拖的卡指向放開的卡（父子模式：放開的卡成為子筆記），與抓到 source 或 target handle 無關；
  由 `lib/connectDirection.ts` 的 `orientConnection` 依 `onConnectStart` 記下的起點還原（Loose 模式從 target handle 拖時 React Flow 會對調）。已畫反的舊箭頭不動。

## 並排手寫的指令歸屬（2026-12-19）

手寫頁和白板共用 `PaneCommandsActive`。系統筆快捷鍵、文件層級的剪貼簿事件和指令面板的貼紙操作只交給作用窗格。切換到文字側就不截走它的貼上。直接落在紙上的筆畫仍由那張紙的引擎處理。交換左右保留各頁工具，不把選筆和橡皮擦存進文件。

同篇筆記的文字由筆記 writer 保存，手寫分頁仍以 `note_ink` 寫入原有佇列。這兩種寫入離線時各自待送，重連後分別驗證。測試見 `paneInkCommands.test.tsx`、`pageClip.test.ts`、`e2e/layout-audit/pane-handwriting.mjs` 和 `offlineHandwriting.spec.ts`。兩側同一張紙同步落筆的合併與實機筆事件另驗。

在同篇手寫分頁，兩側共用一個 `InkNotebook`。文字框與圖片各有一份文件、復原紀錄和存檔基準，跟著這本筆記的生命週期。每側的控制器各自處理選取、輸入和拖曳。另一側開始編輯後，前一側不能把新修改併入先前的打字或拖曳，也不能因取消拖曳而拿掉對方的修改。任一側讀到新版格式時，該層停止寫入。格式限制與個別窗格的唯讀狀態分開。

同一視窗並排開啟列有 PDF 的手寫分頁，若只交換筆跡，兩側仍會拿舊頁序保存。沿用每篇筆記一份書本的做法，清單、清單寫入基準與筆跡在一起。例：左側插入空白頁後，右側再插頁以左側剛寫的清單為基準。各側自行開 PDF、繪圖、縮放與捲動。等頁面尺寸就緒才建立共用的手寫簿，晚開的一側不重設它。匯入 PDF 時一起關閉書頁並重讀，從歷史復原或切換工作區後不沿用舊書。
