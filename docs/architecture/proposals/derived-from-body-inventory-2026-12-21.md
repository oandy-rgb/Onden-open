# 提案：雙真相收斂第一步——盤點「從正文算得出來、卻另外存著」的資料，加一個守門測試

> 狀態：提案（只有文件與一個測試；沒有改產品行為、沒有 migration。2026-12-21 讀 `origin/main`（`ba892d0e9d`）寫成。收斂的順序與做法**擁有者還沒有決定**，第 9 節只是代理的建議）
> 完成後：歸檔

擁有者關於這件事說過的話（逐字）：「那就先做雙真相收斂」；補充範圍時又說：「目前{}不統一」。後一句指的是哪一種不統一，擁有者沒有說明；
這份文件不替擁有者下結論，第 7 節只列出事實和對照。

Onden 的原則是「正文是唯一來源」：筆記正文（Markdown）→ 解析 → 其他都是算出來的。實際上正文之外存著不少衍生資料。
同一件事有兩份時，兩邊可能不一致（雙真相）。這一張只做兩件事：**盤點**（本文）和**一個守門測試**（第 8 節）。

## 目錄

- [1. 一頁結論](#1-一頁結論)
- [2. 後端：算得出來、卻另外存著的資料](#2-後端算得出來卻另外存著的資料)
- [3. 後端：誰在什麼時候寫（寫入路徑）、有沒有重建入口](#3-後端誰在什麼時候寫寫入路徑有沒有重建入口)
- [4. 後端：不是算得出來的（合法的獨立狀態）](#4-後端不是算得出來的合法的獨立狀態)
- [5. 前端：存了一份可從正文或伺服器回應算出來的東西](#5-前端存了一份可從正文或伺服器回應算出來的東西)
- [6. 已知或發現的不一致](#6-已知或發現的不一致)
- [7. 行尾 `{…}` 目前由哪些地方各自解讀](#7-行尾--目前由哪些地方各自解讀)
- [8. 守門測試：從正文重建，和現存的逐筆比對](#8-守門測試從正文重建和現存的逐筆比對)
- [9. 收斂的建議順序（代理的建議，擁有者尚未決定）](#9-收斂的建議順序代理的建議擁有者尚未決定)
- [10. 沒驗證的](#10-沒驗證的)

## 怎麼讀這份文件

每一條都標出依據的種類，三種不要混：

- **【讀】** 我讀程式或文件得到的（附 `檔名:行號`）。沒有跑過。
- **【跑】** 我跑了測試或小腳本看到的（附怎麼重現）。
- **【推】** 我從上面兩種推論的，可能錯。

行號是 `ba892d0e9d` 的行號。不放真實筆記內容，也不放正式站的使用數字。

## 1. 一頁結論

1. **後端有 11 份「可從正文算出來、卻另外存著」的資料**（第 2 節 D1–D11）。其中 D1–D7（7 份）走同一條管線：
   `updateNode`／`createNote`／還原／匯入 → `applyBodyChange`（`bodySideEffects.ts:76`）或 `finishNewNote`（`newNoteDerived.ts:26`）→
   `syncBlockNodes`（`blockNodes.ts:57`）→ `deriveFromBody`（`bodyDerivation.ts:22`），在寫正文的同一個交易裡更新。【讀】
   同步套用（別台的修改包）走另一條：複製的部分隨包進來，算出來的部分用同一個 `deriveFromBody` 重算（`receivedDerivation.ts:280`）。【讀】
   前端另列 11 項（第 5 節 E1–E11；其中 E6、E8、E9、E10 設計上不另存內容）。
   寫入路徑列了 17 條（第 3.1 節），其中**不是「從正文算」的**有一條：有記錄連結的備份還原，連結邊從備份記的目標寫回（`backupLinks.ts:31-50`）。【讀】
2. **沒有任何一份有「單獨呼叫就能從正文重建」的入口**（第 3.2 節）。最接近的是開機補跑的 `deriveStaleNoteLinks`
   （`wikilinkEdges.ts:146`，只補標了 stale 的連結索引）和 `refreshShownBodies`（`shownBody.ts:108`，可指定筆記重算「顯示的正文」）。【讀】
   所以守門測試用「把同一份正文匯入成新筆記」當基準，沒有為了測試改產品程式。
3. **守門測試的結果**（第 8 節）：13 種操作（改字、加新行、加／拿掉任務字與複習字、勾選兩種方式、改時間兩種方式、搬動、刪掉再貼回、匯入、
   還原舊版本、加／拿掉連結、加／拿掉標籤）的隨機序列與兩個固定劇本之後，現存的衍生資料和重新算的一致。**這個比對有一半是「產品對產品」**
   （基準也走同一條 `syncBlockNodes`），所以另加了不經過「寫入的衍生」的獨立答案（連結的切分仍共用 `wikilinkBodies`，見 8.1）：連結用 `@onden/markdown` 的 `wikilinkBodies` 從正文讀、
   任務／複習卡／標籤／連結和測試自己的模型比（第 8.1 節表格逐項寫了哪些是哪一種）。除了下面三個差異，沒有找到別的不一致。三個差異的判定（第 6 節）：
   - **F1**　整篇存檔（沒有編輯器的 ChangeSet）把有標籤的段落改成任務行，錨點變 `maybe`，那一行沒有段落列、也沒有任務。**機制是寫明的設計**
     （`blockNodes.ts:85-90`、`block-nodes.md:366`、`block-anchors-2026-11-01.md:376`）；可見後果算不算缺陷，**待擁有者決定**。
     編輯器送 ChangeSet 的存檔路徑上，**同一份最終文字**不會發生（跑過，第 6.3 節；初稿的這個測試沒有真的改到正文，審查後重寫）。【跑】
   - **F2**　行尾 `{key: value}`：段落解析器與渲染器是刻意預留它、不當標籤；但顯示文字（摘要、片段、匯出）把它當標籤剝掉，而且沒有任何決定紀錄說該不該剝。
     **待擁有者決定** `{key: value}` 該是什麼。【讀】【跑】
   - **F3**　筆記超過 32,000 字元後存檔不再重算段落列，這是 `block-nodes.md:243` 寫明的**刻意上限**，**不算不一致**，已移到「刻意的界線」（第 6.5 節）；
     縮短後再存一次會自己對齊（測試釘住）。值得擁有者決定的是產品問題：多數長筆記使用者看不到任何警告（第 6.6 節）。【讀】【跑】
4. **文件互相矛盾**：[block-nodes.md](../block-nodes.md) 說「拿掉字則收回引用、排程保留」，[function-refs-b3-2026-11-12.md](function-refs-b3-2026-11-12.md)
   說「拿掉字不拿掉卡」。程式與既有測試站在前者（`functionRefs.ts:307`、`reviewWordCards.integration.test.ts:56`）。【讀】【跑】
5. **`{…}` 各處讀法不同**（第 7 節）：第 7.1 節表列出 21 處各自判斷「這一行行尾的 `{…}` 是什麼」（R-1…R-21），
   第 7.2 節表有 9 種「同一行正文、不同處讀成不同結果」的輸入。
6. **這個測試抓不抓得到壞掉的產品程式**：我改了 5 行產品程式（任務不進垃圾桶、拿掉字後引用不收、標籤不刪、連結索引不更新、複習字加不上卡），
   **預設跑法（10 次、固定種子）5 個都變紅**（第 8.6 節）；第一版固定劇本抓不到拿掉複習字（那一行拿掉字後變成隱藏列，引用留在看不到的地方），
   補了「那一行先有標籤」才抓得到。

## 2. 後端：算得出來、卻另外存著的資料

欄位「表（同步類別）」的類別來自 `spine/syncClasses.json`（`derived`＝不跟著同步走，每台自己算；`stamped`＝跟著同步走的資料列；`node-local`＝只屬於這一台）。
「一致靠什麼」＝正文改了之後，這份資料靠什麼保持對。「守門」＝既有會在它錯的時候變紅的測試（我找得到的；沒找到的寫「沒有」）。

| # | 資料（表.欄位） | 同步類別 | 誰在什麼時候寫 | 誰讀 | 一致靠什麼 | 重建入口 | 既有守門 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | **段落列** `block_nodes`：列是否存在、`parent_block_id`、`kind`、`label`、`text_cache`、`hidden_at` | stamped（列的身分隨包；顯示欄位「每台由正文與錨點算出來」`syncClasses.json:181`） | 新列：`syncBlockNodes` `blockNodes.ts:153`；顯示欄位：`deriveBlockRows` `blockNodes.ts:288`、`:295`（正文沒有那一段就隱藏，不刪）；兩者都在每次寫正文的交易裡（第 3 節）；同步套用只跑 `deriveBlockRows`（`bodyDerivation.ts:24`） | 標籤頁與查詢 `blockQuerySql` `blockNodes.ts:509`、複習佇列、段落面板 `blockAnchors/paragraphs.ts`、網站發布 | 每次寫正文重算；正文太長（> 32,000 字元，`blocks.ts:89`）時**不重算**，只寫警告（`blockNodes.ts:66-71`、`:256`）；被拿掉 `{…}` 的列隱藏、資料保留（`blockNodes.ts:14`） | 沒有單獨入口：`deriveBlockRows` 只改顯示欄位、不建列；`syncBlockNodes` 要 `actor` 與 `eventId`，會寫事件、任務、複習引用 | `blockLinkIndex.property.integration.test.ts`（`block-index`）、`receivedDerivation.integration.test.ts`、**本張新增** |
| D2 | **段落標籤** `block_node_tags` | stamped（`syncClasses.json:357`） | `setTags` `blockNodes.ts:347`（只寫差異，保留沒變的標籤的寫入戳）、新列時一次插入 `blockNodes.ts:155`；標籤本身名稱不存在就建立（`resolveTagNames` `blockNodes.ts:370`），並記 `_block_autotag` 供之後沒人用時丟掉（`dropUnusedAutoTags` `blockNodes.ts:436`） | 標籤頁、查詢、標籤使用次數（同步增量 `tagCatalog`） | 每次寫正文重算；名稱用 `tagIdForWrittenName`（先找完全相同的標題，否則只有一個大小寫不同的才算） | 沒有 | `blockNodes.integration.test.ts`、`tags.property.integration.test.ts`、**本張新增** |
| D3 | **行任務** 任務節點（`content_nodes` 的任務、`block_nodes.task_id`）：存不存在、標題、時間／結束時間、起始狀態 | stamped | `syncBlockTasks` `modules/tasks/blockTasks.ts:65`（由 `syncBlockNodes` 經 `tasks.syncLines` 呼叫 `blockNodes.ts:224`）；任務→正文方向：`syncTaskLine` `modules/tasks/lines.ts:21`（改勾選或時間時存回正文，`lines.ts:64`）；取消放置：`placement.ts:299` 把 `task_id` 清掉；循環任務換下一次：`moveTaskLine` `blockNodes.ts:531` | 任務頁／agenda、行事曆、提醒、複習以外的任何任務讀者；正文閱讀時方塊由任務狀態蓋過（`taskLineDisplay.ts`） | 存檔時只把「這次在那一行改了什麼」寫到任務（`TaskLine.was`，`blockTasks.ts:99-108`）；拿掉 `{task}` 或那一行 → 任務進垃圾桶、字回來就還原（`blockTasks.ts:113-123`）；模組關著時存檔不動任務（`tasks/seam.ts:36`） | 沒有 | `blockTasks.integration.test.ts`、`tasksModule.integration.test.ts`、`taskLineDeleteUndo.property.integration.test.ts`、`tasksRecurringLine.property.integration.test.ts`、**本張新增** |
| D4 | **複習卡引用** `function_refs.holder_block_id`（`function_id = 'review'`、`config.via = 'word'`） | stamped（`syncClasses.json:51`） | 段落有複習字：`markCards` `modules/review/seam.ts:25` → `markOwnRefViaWord` `functionRefs.ts:298`；沒有字：`unmarkCardsWord` `seam.ts:32` → `deleteOwnRefViaWord` `functionRefs.ts:307`（只刪 `via = 'word'` 的）；兩者由 `syncBlockNodes` `blockNodes.ts:231-232` 呼叫 | 複習佇列（`loadBlockCards`）、段落面板、AI 的卡片建議 `agentTools/cardAdvice.ts:22` | 每次寫正文重算；**複習模組關著時 `markCards` 不加引用（`seam.ts:26`），但 `unmarkCardsWord` 沒有同樣的檢查**；段落整個不在正文了就保留引用（`blockNodes.ts:206-208`） | 沒有 | `reviewWordCards.integration.test.ts`、`blockReview.integration.test.ts`、**本張新增** |
| D5 | **連結邊** `node_edges`（`origin = 'wikilink'`） | stamped 的表，但「只有 manual 的算數，自動的是 derived」（`syncClasses.json:20`） | `syncWikilinkEdges` `wikilinkEdges.ts:174`（出去的邊，每次寫正文）；`relinkTarget` `wikilinkEdges.ts:323`（進來的邊：建立、改標題／slug／別名、換空間 `spaces.ts:410-422`、從垃圾桶回來 `nodeTrash.ts:683-684`）；**備份還原（有記錄連結的備份）：從備份記的目標寫回，不從正文算**（`backupLinks.ts:31-50`）；同步套用：`deriveFromBody` 與 `relinkTarget`（`receivedDerivation.ts:9-20`） | 反向連結、圖、網站發布 | 同上；邊 id 保留（只刪多的、補少的，`wikilinkEdges.ts:196-203`） | `relinkTarget` 與 `syncWikilinkEdges` 可對單篇呼叫，沒有「整個工作區重算」 | `blockLinkIndex.property.integration.test.ts`（`edges`）、`wikilinkRelink*.integration.test.ts`、`receivedDerivation.integration.test.ts`、**本張新增** |
| D6 | **連結索引** `note_link_index`（`link_lc`、`link_slug`、`stale`） | derived（`syncClasses.json:157`） | `indexNoteLinks` `wikilinkEdges.ts:121`（在 `syncWikilinkEdges` 裡）；開機補跑 `deriveStaleNoteLinks`（`wikilinkEdges.ts`）（伺服器 `server.ts:80`、瀏覽器版 `browser/worker.ts:226`） | `relinkTarget`（用它找「哪些筆記連到這個名字」，不必讀全部正文） | 只在「索引的文字等於筆記現在顯示的文字」時才寫（`wikilinkEdges.ts:121-131` 的 `n.shown = v.body`） | `deriveStaleNoteLinks`（連同 D5 的邊；**只補 `stale = true` 的列，不核對已存在的列**） | `wikilinkRelinkIndex.integration.test.ts`、**本張新增** |
| D7 | **錨點編號索引** `note_block_refs` | derived（`syncClasses.json:153`） | `syncNoteBlockRefs` `noteBlockRefs.ts:13`，由 `deriveFromBody` 呼叫（`bodyDerivation.ts:25`） | 區塊連結的後備查找（`blockRefLookup.ts`） | 每次寫正文重算成「有效錨點的編號」 | 沒有 | **本張新增**（`refs` 規則）；舊測試沒有直接核對 |
| D8 | **顯示的正文** `note_shown_bodies`（兩台各改過時，兩個頭合起來的檢視） | derived（`syncClasses.json:165`） | `refreshShownBodies` `shownBody.ts:108`（唯一寫入者） | 編輯器、搜尋、連結、網站、匯出、AI 都讀它（`AGENTS.md`「這件事歸誰管」） | 由正文單位的頭算出來，每台自己算，從不傳 | **有**：`refreshShownBodies(workspaceId, noteIds?, mode)` 可指定筆記重算 | `shownBodyNeverTravels.guard.test.ts`、`bodyShownView.integration.test.ts` |
| D9 | **行內屬性與前言屬性** `node_attributes`（`source = markdown / frontmatter`） | stamped，只有人或自動化寫的（`syncClasses.json:8`） | 寫正文**之後**（不在交易裡）由 dispatcher 排隊跑 `syncAuthorizedNodeAttributes` `nodes.ts:21` → `syncAttributesAndDispatch` `nodes.ts:140`、`syncFrontmatterAttributes` `nodes.ts:171`（排入 `bodySideEffects.ts:129-135`）；系統工作不推導（`bodySideEffects.ts:126`）；正文只有顯示用的合併檢視時也不推導（`bodySideEffects.ts:93-98`） | 表格／看板檢視、標籤欄位、查詢 | **只加不減**：`nodes.ts:112`「Non-destructive：正文裡沒有的屬性不會被拿掉」；崩潰後由 `runDispatcherCatchup` `dispatcherQueue.ts:467` 補跑 | `syncAuthorizedNodeAttributes(ws, id, markdown, actor)` 可對單篇呼叫 | `inlineAttributes.test.ts`、`agentSessionReplyCascade.integration.test.ts`（#3031 開著） |
| D10 | **語意搜尋向量** `node_embeddings` | derived（`syncClasses.json:169`） | `nodeContentCommitted` → 語意模組的 `embed` 效果（`modules/semantic/index.ts:26`）；補跑 `resumeIndexing` `modules/semantic/indexing.ts:78`（找「還沒有向量」的筆記） | 語意搜尋、相關筆記建議 | **模組沒開時不更新，已存的向量留著、只是不再更新**（`modules/semantic/index.ts:17-24`）；補跑只找「沒有向量的」，不找「向量舊了的」 | `requestBackfill` `indexing.ts:57`（只補沒有的） | `semanticIndexing.integration.test.ts`、`embeddings.integration.test.ts` |
| D11 | **備份副本** `outbox` 的備份意圖（正文的 git／檔案副本） | node-local | `enqueueBackup` `bodySideEffects.ts:120`、`:95`、`newNoteDerived.ts:36` 一帶 | 備份與還原 | 每次寫正文排一筆；`blockNodes` 同步任務行時可能又存檔一次，備份取「存檔後的正文」（`blockNodes.ts:226`、`:236-243`） | 備份還原本身（`backupRestore.ts`，走 `createNote`／`updateNode`，`backupRestore.ts:1224`、`:1283`） | `backupRoundTrip.property.test.ts`、`backupFidelity.integration.test.ts` |

**伺服器的搜尋沒有另存的索引**（前端本機有，見 E11）。伺服器搜尋直接讀 `content_nodes` 顯示的正文（`shownMarkdownSql`）；資料庫上的表達式索引（pgroonga 或 pg_trgm GIN，
`db/migrations/245_search_reads_pdf_text.sql` 檔頭）由資料庫自己維護，應用程式沒有第二份。【讀】我搜過 `sentence`，沒有句子索引表；
`lib/serverSentences.ts` 是錯誤訊息的用字，與正文無關。【讀】

**標題衍生的**（不是正文，但同樣是算出來的）：`content_nodes.slug` 由標題算（`spine/noteSlugs.ts`，同空間不重複，取不到就編號）。本張不盤點。

## 3. 後端：誰在什麼時候寫（寫入路徑）、有沒有重建入口

### 3.1 寫入路徑 × 衍生資料

「✓」＝這條路徑會讓那份資料跟著正文更新（【讀】程式路徑）；「—」＝不更新（附原因）；「?」＝我沒有讀到可以確認的地方。
D1–D7 同一欄是因為它們走同一條管線，下表只在例外時分開寫。

| # | 路徑 | 入口 | D1–D7（段落列、標籤、任務、複習卡、連結邊與索引、錨點索引） | D8 顯示的正文 | D9 屬性 | D10 向量 | 備註 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | 一般存檔（編輯器、REST PATCH、MCP、AI 工具） | `updateNode` `nodeUpdate.ts:89` → `applyBodyChange` `nodeUpdate.ts:614` | ✓ | ✓（寫正文會結束其他頭） | ✓ 排隊、提交後 | ✓（模組開時） | 整篇存檔沒有編輯器的 `ChangeSet`，錨點靠 diff／相似度跟著走（F1） |
| P2 | 還原舊版本 | `restoreNodeVersion` `nodeUpdate.ts:185` | ✓（同一個 `applyBodyChange`） | ✓ | ✓ | ✓ | 【跑】固定劇本與隨機序列都含這一步 |
| P3 | 事件還原／回溯／agent 執行復原 | `restoreEvent` `eventRestore/restore.ts:877`；`history/rewind.ts`、`history/agentRunUndo.ts`；`revertSession` `agentSessions.ts:857` | ✓ | ✓ | ✓ 排隊（依 #3031 的表：`revertSession` 經 `applyBodyChange`；我沒逐條讀） | ? | 還原走自己的路徑再呼叫 `applyBodyChange` |
| P4 | 即時共編房間存回 | `modules/collab/rooms.ts:86` `updateNode` | ✓ | ✓ | ✓ | ✓ | |
| P5 | AI 接受建議 | `aiSuggestions.ts:281` `updateNode` | ✓ | ✓ | ✓ | ✓ | #3039 開著，改「全部接受」的結果；沒有逐條對衍生資料 |
| P6 | 新建筆記 | `createNote` → `finishNewNote` `noteCreate.ts:234` | ✓ | — 單一頭，沒有東西可合 | ✓ **同一個建立交易內**（`noteCreate.ts:232-233`）；但只有 `createNote`：複製 `noteDuplicate.ts:176`（屬性另外整批複製，`:126`）、範本展開 `templateExpander.ts:182`、任務的內文筆記 `tasks/update.ts:251`／`scheduler.ts:174` 走 `finishNewNote`，我沒讀到它們呼叫屬性推導 | ✓ | 初稿把 D9 寫成「經 dispatcher」，錯；見 3.3 |
| P7 | 匯入 | 單筆 `modules/importers/markdown/note.ts:147`（`createNote`）、`:167`（`updateNode`）；資料夾 `importers/obsidian/folders.ts:72`；Notion 資料庫 `importers/notion/database.ts:169`（`createNote`）、`:440`（`applyBodyChange`） | ✓ | ✓ | ✓ | ✓ | 匯入沒有自己的衍生步驟，只走 P1／P6 |
| P8 | 備份還原 | `backupRestore.ts:1224`、`:1283`、`:1352`；連結邊：`backupLinks.ts:31-50` `settleWikilinkEdges` | D1–D4、D6、D7 ✓（`createNote`／`updateNode`）。**D5 例外**：有記錄連結的備份（format 2），還原後的 `[[連結]]` 邊**從備份裡記的目標寫回，不是從正文算**（`note.targets` 分支先刪邊、再逐個 `insertInto("node_edges")`，檔頭 `:8-10`「gets exactly those edges back」，垃圾桶裡的筆記拿回它刪除時留著的邊）；舊備份沒有記錄：活的筆記由正文重算，垃圾桶裡的筆記不留指向活筆記的邊（`:11-14`） | ✓ | ✓ | ✓ | 這是「一份從正文算得出來、卻由另一個來源寫入」的真實例子：備份記的目標和正文可以不同。備份檔裡的任務行重新對上任務用 `block_nodes.task_id`（`backupRestore.ts:1296`、`backupArchive.ts:378`） |
| P9 | 同步套用（別台的修改包、快照、加入裝置） | `receivedDerivation.ts:280` → `deriveFromBody` | D1 顯示欄位、D5、D6、D7 ✓ **重算**；D1 的列與 D2、D3、D4 **隨包複製、不重算**（`receivedDerivation.ts:5-8` 檔頭） | ✓ `refreshShownBodies` | **本機不推導文字**：屬性是隨修改包到達的單位（migration 223），由寫那段文字的節點推導（#3031 合併後，本機較早存檔的排隊任務只寫自己那段仍在的值） | ✓ 若語意模組宣告收到時要做 | 【讀】這條路徑的原則寫得最清楚；測試 `receivedDerivation.integration.test.ts` 比對雙節點 |
| P10 | 衝突處理 | `noteConflicts.ts:98` | ✓ | ✓ | ✓ 排隊（依 #3031 的表：保留顯示版本也經 `applyBodyChange`；若走合併檢視早退那一支 `bodySideEffects.ts:93-98` 則不推導屬性，我沒確認） | ? | |
| P11 | 搬成子筆記、拆分、收回 | `blockChildNote.ts`、`noteSplit.ts`（走 `updateNode`／`createNote`） | ✓ | ✓ | ✓ | ✓ | 範圍內其他段落的錨點、列、複習進度一起搬（`adoptAnchors`） |
| P12 | 任務→正文（任務頁勾選、改時間） | `syncTaskLine` `lines.ts:21` → `updateNode` `lines.ts:64` | ✓（再走 P1） | ✓ | ✓ | ✓ | 取消只改任務、不動方塊（`lines.ts:8`） |
| P13 | 系統工作（把舊 `^id` 轉成錨點、改寫舊連結） | `repairBlockMarkers` `blockMarkerRepair.ts:32`（每 6 小時，`server.ts:149`）、`blockLinkRewrite.ts` | ✓ | ✓ | **—** 系統工作不推導屬性（`bodySideEffects.ts:126`），也不替它建標籤（`blockNodes.ts:373`） | ✓ | 這是刻意的 |
| P14 | 開機補跑 | `deriveStaleNoteLinks`（`server.ts:80`）、`resumeIndexing`、`runDispatcherCatchup`（`dispatcherQueue.ts:467`）、出箱的對帳 | 只補 D5、D6（索引過期的筆記）、D9（崩潰時沒跑完的）、D10（沒有向量的） | — | ✓ 補 | ✓ 補 | 沒有任何開機步驟核對 D1–D5、D7 |
| P15 | 直接改資料庫（migration） | `db/migrations/*.sql` | — 資料搬移不重算 | — | — | — | 例：191 把任務標籤換成引用、195 把複習標籤換成引用（195 做的引用沒有 `via`，所以不跟著文字走，`function-refs-b3-2026-11-12.md:34`） |
| P16 | 永久刪除、垃圾桶、從垃圾桶回來 | `nodeTrash.ts`；回來時 `syncWikilinkEdges` + `relinkTarget`（`nodeTrash.ts:683-684`） | D5、D6 跟著（出去的邊從正文重算，進來的邊 `relinkTarget`）；列與任務隨 FK 級聯（`blockNodes.ts:15-16`「列只隨筆記走」） | — | — | — | |
| P17 | 搬空間 | `services/spaces.ts:410-422` `relinkAfterMove` | 只動 D5、D6：先刪跨空間的連結邊，再對搬過去的筆記 `syncWikilinkEdges` + `relinkTarget`（`[[標題]]` 在空間內解析）；同步收到空間變動的修改包也跑它（`receivedDerivation.ts`） | — | — | — | 初稿漏列 |

### 3.2 重建入口：哪些有、哪些沒有

- **有（指定筆記或補缺的）**：D8 `refreshShownBodies`；D5 `syncWikilinkEdges`／`relinkTarget`（單篇）；D5、D6 `deriveStaleNoteLinks`（補缺，不核對）；
  D9 `syncAuthorizedNodeAttributes`（單篇，且只加不減）；D10 `requestBackfill`（補缺）。
- **沒有**：D1、D2、D3、D4、D7。`syncBlockNodes` 與 `deriveFromBody` 是寫入管線的零件，不是「重算並回報差異」的入口：
  前者會寫事件、任務、複習引用，後者只更新顯示欄位。【讀】
- **沒有「整個工作區、只讀、回報差異」的東西**。守門測試因此用「同一份正文匯入成新筆記」當基準（第 8 節）。
  第 9 節 S5 建議補一個只讀的比對入口，由擁有者決定。

### 3.3 對照開著的 PR #3031 在 `note-writes.md` 加的寫入路徑表

[#3031](https://github.com/oandy-rgb/Onden/pull/3031)（**尚未合併**，我讀的是最新 head `55bc0694b`；下表凡引它的說法，都是「它合併後」的狀態）在 `docs/architecture/note-writes.md` 加了一張表：「會改文字的寫入，各自由誰、何時推導屬性」。
它只講 D9（行內屬性與前言屬性）；本文第 3.1 節講 D1–D10。我用 `gh pr diff 3031` 讀它，沒有改它的檔。兩張表對照：

| # | 事項 | #3031 的表 | 本文第 3.1 節 | 結論 |
| --- | --- | --- | --- | --- |
| 1 | **建立筆記**什麼時候推導屬性 | 「建立的根交易內推導」 | 初稿寫「✓ 經 dispatcher（排隊）」 | **初稿寫錯，已改**：`noteCreate.ts:232-233` 在建立的交易內呼叫 `syncAttributesAndDispatch`／`syncFrontmatterAttributes` |
| 2 | 只有 `createNote` 推導，其他走 `finishNewNote` 的建立 | 沒分（一列「建立筆記」） | P6 已分：複製（`noteDuplicate.ts:176`，屬性另外整批複製，`noteDuplicate.ts:126`）、範本展開（`templateExpander.ts:182`）、任務的內文筆記（`tasks/update.ts:251`、`scheduler.ts:174`）我**沒讀到**它們呼叫屬性推導 | 兩邊沒有矛盾，但 #3031 的一列「建立筆記」比實際寬；是不是刻意（複製已另外複製屬性，範本與任務內文筆記可能沒有 `key:: value`），我沒查，標【未驗證】 |
| 3 | 事件還原、`revertSession`、`noteConflicts` 保留顯示版本 | 都經 `applyBodyChange`，排隊提交後推導 | 初稿 P3、P10 的屬性欄寫「?」 | 依 #3031 補成 ✓（排隊）；`noteConflicts` 保留顯示版本時若走 `applyBodyChange` 的合併檢視早退那一支（`bodySideEffects.ts:93-98`），那一支不推導屬性——**兩邊都沒講這一種**，我也沒逐條確認，標【未驗證】 |
| 4 | 同步收下的內文 | 「本機不推導文字：屬性是隨修改包到達的單位」 | P9 寫「✓（隨包，migration 223）」 | 一致：§3.1 P9 的 D9 欄已改成「本機不推導文字，隨包到達」 |
| 5 | session 回答（`finish`） | 在**同一個交易內、撤銷 token 之前**推導（`deriveInTransaction`） | P1 寫「排隊、提交後」（main 的現況） | #3031 合併後，P1 的屬性欄要多一條例外（`agentSessions.ts` 的 `writeReply`）；現在（main）仍是排隊 |
| 6 | 系統工作不推導 | 一致 | P13 一致 | 一致 |
| 7 | 本文有、#3031 沒有的路徑 | — | 備份還原（`backupRestore.ts:1224`…）、Notion 資料庫匯入（`importers/notion/database.ts:440`）、搬空間、垃圾桶復原 | 這些對屬性的影響本文沒有逐條查（第 10 節），#3031 的表也沒列。**開機補跑不在此列**：#3031 的表有列（`replayIntent`），並寫明那一支沒有交集規則，缺口追蹤在 #3056 |

總結：**兩邊沒有互相矛盾的地方，只有第 1 點是我自己寫錯**。兩張表的範圍不同（屬性對全部衍生資料），也沒有互相指到；之後可以併成一張（第 9 節 S2）。

## 4. 後端：不是算得出來的（合法的獨立狀態）

這些欄位看起來和正文有關，但**不能**從正文重算，不算雙真相。守門測試不比它們。

| 資料 | 為什麼不能從正文算 | 依據 |
| --- | --- | --- |
| 段落列的 `id`、`block_ref`、`anchor_id`；錨點 `block_anchors`、`note_anchor_places`（位置、狀態、候選位置） | 身分：寫的那一台鑄一次，之後隨包走；正文不帶 `^id`，同一段文字換了位置要靠錨點才認得 | `block-nodes.md` 批 3 說明；`syncClasses.json:57`、`:63` |
| `block_link_bindings` | 人確認過「這個連結指向那個段落」 | `syncClasses.json:69` |
| 任務的狀態、完成時間、日期（`when_date`、`deadline`）、重複規則、提醒、`evening`／`someday`、`_twin_of` | 「任務才是它的狀態、標題與時間的真相」；正文那一行可能是舊的 | `blockTasks.ts:9-15`（設計）；`taskLineDisplay.ts` 在讀時用任務的狀態蓋過方塊 |
| 複習排程 `review_states`（每人一份）、沒有 `via = 'word'` 的複習引用 | 每個人的進度；migration 195 與 `setNoteCard` 做的引用不跟著文字 | `block-nodes.md:278`、`functionRefs.ts:295` |
| 被隱藏的段落列（正文沒有那一段，資料保留） | 「拿掉 `{…}` 資料保留、貼回就恢復」是明寫的設計；隱藏列可以握著指向垃圾桶任務的連結 | `blockNodes.ts:14-16` |
| `block_nodes.detached_note_id`、`detached_tags` | 段落獨立成子筆記後，正文裡沒有它，列要留著 | `blockNodes.ts:182-186`、`blockChildNote.ts:348` |
| `node_tags`、`node_attributes`（`source` 是 ui／explicit） | 人或自動化寫的 | `syncClasses.json:8`、`:27` |
| `media_uploads.node_id` | 第一個存檔時引用它的筆記擁有它：權限，不是衍生 | `mediaOwners.ts:1-9` |
| 版本與編輯紀錄 `note_versions`、`note_body_edits`、`domain_events` | 每台自己的歷史 | `syncClasses.json` node-local |
| 同步的戳 `sync_stamps` 與頭 `sync_stamp_heads` | 合併用 | `syncClasses.json` node-local |
| `publish_snapshots.payload`（發布時凍結的網站內容） | **算不算「從正文衍生卻另存」？算是衍生（由筆記正文組出來），但它的目的就是凍結**：網站要維持公開那一版，編輯之後要再發布才變；預覽拿它和新候選比 `siteDiff`（只有下架會改它，`takenDown.ts:32`）。所以不隨正文更新是設計，不算雙真相。同步類別 node-local：「belongs to the node on duty」 | `snapshot.ts:321` 寫、`servedSite.ts:132`、`preview.ts:60-62` 讀、`syncClasses.json:225`；我沒查所有讀取者 |

## 5. 前端：存了一份可從正文或伺服器回應算出來的東西

只列出，不窮盡到每個元件。

| # | 前端存的東西 | 存在哪裡 | 誰更新它 | 備註（依據） |
| --- | --- | --- | --- | --- |
| E1 | 筆記與其正文（本機 SQLite 鏡像） | `lib/localMirror.ts`（列寫入器）、`lib/localDbWorker.ts` | 開機資料持久化、同步增量、worker 的樂觀寫入（`localMirror.ts:1-5`）；薄列（`body_len` 說有正文、`markdown` 是空）不覆蓋已存的正文（`localMirror.ts:6-9`） | 伺服器回應的複本 |
| E2 | 任務列的複本（含 `time`、`until`、`status`、`block_ref`） | `lib/taskMirror.ts:11-14` | 同上 | 任務頁與正文裡的方塊都讀它 |
| E3 | 「讓一行變任務／讓一段變卡」的字 `workspace.line_words` | `lib/workspaceMirror.ts:25`、`lib/localDbWorker.ts:906` | 開機資料與每個同步增量（伺服器 `lineWords.ts:22` 每次現算，不存） | 前端不自己推（`lib/lineWords.ts:1-3`） |
| E4 | 每則筆記的錨點與連結綁定 | `lib/blockAnchorStore.ts:63`（`replaceAllAnchors`）、`:77`（`applyAnchorsOfDelta`） | 開機資料與同步增量 | 伺服器 `block_anchors` 的複本 |
| E5 | 「這則筆記是不是複習卡」的答案 | `modules/review/noteCardStatus.ts:10`（`known` Map） | 只有兩處寫：向伺服器問的答案（`:23`）與使用者切換時的 `rememberNoteReviewCard`（`reviewCard.ts:13`）；**沒有任何地方清掉或隨同步增量更新**（我在檔內與 `modules/review` 只找到 `known.get`／`known.set`）【讀】 | 另一台裝置或 AI 把這則筆記做成／取消卡片後，這台在重新載入之前還是舊答案【推】 |
| E6 | 正文裡的任務方塊顯示成任務的狀態 | `lib/taskLineBoxes.ts:33-43`（`taskOfLine`）、`:49`（`taskBoxesShown`） | 讀時由任務複本與錨點算，不另存 | 和後端 `taskLineDisplay.ts` 是同一個規則（`taskLineBoxes.ts:6`），規則本身在 `@onden/markdown` 的 `taskStatusBox` |
| E7 | 編輯器裡的段落解析結果、任務字集合（`blockTaskWords` facet） | `lib/editorBlocks.ts:41`（`parseBlocks`）、`:83-87`（facet） | 每次文件改動重算；字集合來自 E3 | 解析用的是伺服器同一份 `parseBlocks`（`editorBlocks.ts:11`） |
| E8 | 記憶體裡的 `nodes` 陣列與它的 id 索引 | `lib/appStore.ts`、`lib/nodeIndex.ts:1-5` | 每次寫入換一個新陣列，索引用 `WeakMap` 綁在陣列上，所以不會和陣列脫節（設計） | |
| E9 | 「最近存的段落」 | `lib/recentBlocksStore.ts:1-9` | 帳號偏好 | 只存筆記 id 與錨點 id，不存文字；文字讀的時候才取（設計，**不是**雙真相） |
| E10 | 筆記選單的字數與段落數 | `lib/noteMenuStats.ts:8` | 純函式，不存 | 不算 |
| E11 | 前端本機的**全文索引** `nodes_fts`（SQLite FTS5：每則筆記的 title 與 markdown） | `lib/localDbSchema.ts:191-196` 建表；`lib/localMirror.ts:71`、`:74-80` `reindexNodeText`（每次寫入筆記列、不是薄列時刪掉重插）；刪除 `lib/localDbPersist.ts:62`；開機只在「筆記有、索引是空的」時整批補（`localDbSchema.ts:198-203`） | 每次本機寫入筆記列時順手重建那一列，沒有別的更新者；開機不核對「筆數不為 0 但內容舊」的情況【推】。FTS5 不能用時退回 LIKE（`localDbSchema.ts:204-206`）。**這是離線搜尋用的另存全文**，第 2 節末段的「搜尋沒有另存的索引」只對伺服器成立 |

**前端自己再讀一次行尾 `{…}` 的地方**不在這一節，在第 7 節。

## 6. 已知或發現的不一致

### 6.1 文件互相矛盾

**C1　拿掉複習字，卡還在不在？**【讀】

- [block-nodes.md](../block-nodes.md) 第 271 行：「拿掉字則收回引用，但每個人的排程保留，字寫回來就接著排（`unmarkCardsWord`）。其他方式做成的卡（遷移 195 搬來的）不跟著文字走。」
- [function-refs-b3-2026-11-12.md](function-refs-b3-2026-11-12.md) 複習一節：「段落隨存檔，內文 `{複習}` 一類的字加引用，**拿掉字不拿掉卡**」。
- 程式：`deleteOwnRefViaWord`（`functionRefs.ts:307`）刪掉 `config.via = 'word'` 的引用；`unmarkCardsWord`（`modules/review/seam.ts:32`）每次存檔對「沒有字的段落」呼叫它（`blockNodes.ts:232`）。
- 測試：`reviewWordCards.integration.test.ts:56`「adding the word makes the paragraph a card; taking it out ends the card but keeps the schedule; putting it back resumes it」。
- 【推】後者那句只對「不是字做出來的卡」成立（195 搬來的、`setNoteCard` 做的），對字做出來的卡不成立。該文件是現行文件，這一句應改（第 9 節 S2）。

**C2　`{#task}` 與 `{ task }` 是同一個字？**【讀】【跑】

- `lineWordRules.ts:4` 的註解與 `writtenTagName`（`lineWordRules.ts:5`）：「`{#task}` 與 `{ task }` 寫的是同一個字：去掉 `#` 與空白」。
- 段落解析器（`blocks.ts:550-556`）先問 `isTagList`，名稱規則 `isTagNameShape` 不接受 `#`，所以 `{#task}` **根本不是標籤**：存檔後沒有段落列、沒有任務（第 8.3 節固定案例【跑】）。
  `{ task }`（空白）是任務字，沒有問題。
- 【推】`writtenTagName` 的去 `#` 對大括號來源是死程式碼；它在 `#tag` 形式（`hashtagBlock`，`blocks.ts:496`，名稱已不含 `#`）也用不到。只有註解和實際行為不一致，沒有資料後果。

### 6.2 程式裡兩處各自判斷同一件事

| # | 同一件事 | 判斷一 | 判斷二 | 結果不同的輸入 | 依據 |
| --- | --- | --- | --- | --- | --- |
| J1 | 行尾 `{key: value}` 是不是標籤 | `isTagList` 說是（`text.ts:168-175`，且顯示文字拿掉，`blockId.ts:58`、`linkTargets.ts:124`、`blockChild.ts:196`） | `parseBlocks` 不當段落（`splitTags` 把有冒號的丟掉，`blocks.ts:542-545`）；渲染器也留著它（`remarkBlockId.ts:10-11` 註解寫明） | `段落 {status: draft}`、`- [ ] x {task: x}` | 見 F2【跑】 |
| J2 | 這則筆記有沒有複習卡 | 伺服器：`review` 或 `複習`，且沒有被同名普通標籤佔走，加上模組標籤現在的名字（`modules/review/seam.ts:14-18`），模組要開著 | 前端 `noteCardStatus.ts:39`：任何 `{…}` 裡含 `review` 或 `複習` 子字串、不分大小寫、不限行尾、不看模組（【跑】`{preview}`、`{reviewing, x}`、`` `{review}` ``、`\{review\}`、`{review} 後面還有字` 都判成有） | `段落 {preview}` | 第 7.2 節 R-6【跑】 |
| J3 | 行尾 `{…}` 有沒有任務字 | 伺服器：`parseBlocks` 的標籤清單（一項一個名字，逗號分隔）裡有任務字，要核取方塊（`lineWordRules.ts:17`） | 前端 `editorBlocks.ts:109-112`：行尾 `{…}` 內容用空白與逗號都切開，有一段是任務字就算（`endsWithTaskTag`）（【跑】`{好 task}` 判成是；伺服器：一個叫「好 task」的標籤，不是任務） | `- [ ] 買 {好 task}` | 第 7.2 節 R-5【跑】 |
| J4 | 長筆記要不要重算段落 | `syncBlockNodes`／`deriveBlockRows` 超過 32,000 字元就不動（`blockNodes.ts:66`、`:256`） | 新筆記匯入同一份長正文時同樣不動，所以兩者「一樣不重算」，但和「由短變長」的筆記不同 | 這是 `block-nodes.md:243` 寫明的刻意上限，不是不一致（6.5） | 【讀】【跑】 |

### 6.3 某條寫入路徑沒有更新某份衍生資料

F2 在 6.2 的 J1；F3 在 6.5（刻意的界線）。這一節只剩 F1 與資料／前端上的缺口。

| # | 路徑 × 資料 | 事實 | 後果 | 依據 |
| --- | --- | --- | --- | --- |
| F1 | P1（整篇存檔）× D1、D3：把有標籤的段落改成任務行 | 沒有編輯器的 `ChangeSet` 時，錨點靠 diff／相似度跟著走；種類從段落變成清單項目，錨點對不上而成 `maybe`；`syncBlockNodes` 對 `maybe` 的錨點「保留列在找不到的段落，不另建第二列」。這一行於是**沒有可見的段落列、也沒有任務** | 把 `行2 … {alpha}` 改成 `- [ ] 行2 … {alpha, task}`，任務沒有建立；同一份正文匯入成新筆記卻有（新筆記沒有舊錨點，不會碰到這條） | 機制：【讀】`blockNodes.ts:85-90`「`maybe`／`lost` 的錨點保留它的列，不另建第二列」、`block-nodes.md:366`「`maybe`／`lost` 不會被默默換掉」、`block-anchors-2026-11-01.md:376`「相似度低於 keep 就走找回、不沿用位置」；現象：【跑】 |
| F4 | P13（系統工作）× D9 | 系統工作不推導屬性（`bodySideEffects.ts:126`） | 刻意的：系統工作改寫的是區塊標記，不是屬性文字 | 【讀】不算缺陷，記在這裡免得誤判 |
| F5 | D10：語意模組沒開 | 向量不再更新，已存的留著 | 之後打開模組，補跑只找「沒有向量的」筆記，不找「向量舊了的」 | 【讀】`modules/semantic/index.ts:17-24`、`indexing.ts:78`；【推】舊向量不會被補跑修正，只有那則筆記下次被存才會更新 |
| F6 | D4：複習模組關著 | `markCards` 在模組關著時不加引用（`seam.ts:26`），`unmarkCardsWord` 沒有同樣的檢查（`seam.ts:32`） | 模組關著時：加字不會成卡，拿字卻會收回引用；不對稱 | 【讀】；【推】沒有資料後果的路徑我沒有找到，可能是設計；沒有測試釘住 |
| F7 | D9：行內屬性只加不減 | 正文拿掉 `key:: value` 後，屬性值還在（`nodes.ts:112`） | 屬性和正文可以長期不一致；表格檢視顯示屬性的舊值 | 【讀】文件寫明的設計，但這就是一份算得出來又另外存、且不收斂的資料 |
| F8 | E5：前端的卡片答案不更新 | 見 E5 | 另一台裝置改了之後，這台的「是不是卡」選單項目是舊的 | 【讀】；【推】 |

**F1 的判定（照審查的依據改寫）**：機制是刻意的，**可見後果算不算缺陷，待擁有者決定**；基準沒有不公平（它就是「同一份正文，走另一條路」）。
這個測試只是讓「同一份正文兩條路結果不同」被看見，不替擁有者決定哪一邊該改。

**2026-12-26 更新**：F1 不再發生。段落改成認自己的字（#3455、PR #3472）之後，整篇存檔的錨點也留在 `valid`，段落列與任務和重新算的一樣；本節與第 8 節表裡的「現況」是當時的紀錄，測試已改成一般的 `it`。

**F1 最小重現**（測試：`packages/backend/src/test/properties/derivedFromBodyRebuild.property.integration.test.ts` 的「F1 現況（整篇存檔）」）

1. 新筆記，三行：`- [ ] 行1 … {task}`、一個段落 `行2 … {alpha}`、`- 行3 … {review}`。
2. 整篇存檔（`PATCH /api/nodes/:id`，只送 `markdown`），把第二行改成 `- [ ] 行2 … {alpha, task}`。
3. 現存：`block_anchors` 狀態 `valid@0`、`maybe@0`、`valid@81`；可見段落列 2 筆（行 1、行 3），活著的任務 1 個。
4. 重新算（同一份正文匯入成新筆記）：可見段落列 3 筆，任務 2 個（行 2 的任務在）。

F1 是隨機跑發現的（關掉「略過 pending」時，第一個反例就是它；審查者用種子 101、202、303 各跑 40 次也一樣），之後釘成固定案例，所以不需要種子就能重現。

**F1 在「編輯器送修改紀錄（ChangeSet）的存檔」路徑上不會發生**（補測，【跑】）：測試「F1：同一份最終文字，整篇存檔的錨點成為 maybe，帶編輯器 ChangeSet 的存檔錨點全是 valid」
把兩條路徑放在同一個測試裡比：
1. 一個 `ChangeSet`（行 2 行首插入 `- [ ] `、`{alpha}` 裡插入 `, task`，並刪掉行與行之間的兩個空行）套在原文上，結果文字**和 F1 整篇存檔的文字逐字相同**（測試斷言 `after === whole` 且 `after !== before`）。
2. 用 `body_change`（`ChangeSet.toJSON()`）連同全文送出：三個錨點全是 `valid`，段落列、任務和重新算的一樣，沒有任何違規。
3. 同一份文字不帶 `body_change`（整篇存檔）：錨點含 `maybe`，違規規則是 `blocks` 與 `tasks`（就是 F1）。

所以差別在 ChangeSet，不在文字。**初稿的版本沒有真的測到**：它把 `ChangeSet` 套在字串上（要吃 CodeMirror 的 `Text`），正文沒變，測試永遠綠；審查發現後重寫，並用變異 N3（後端忽略 ChangeSet，`bodyChange: undefined`）確認新測試會紅（第 8.6 節）。
**只測了這一種改動形狀**（兩處插入、兩處刪空行）；其他形狀（刪掉再打、貼上整段）沒有測。

### 6.4 與開著的 PR 的關係

- **#3031**（修 #3027；**尚未合併**，以下是它最新 head `55bc0694b` 合併後的狀態）：session `finish` 後，回答裡的屬性在撤銷 token 之前、同一個交易內推導；
  提交後排隊的推導用**交集規則**：筆記沒被改過時行為不變；已被改過時，只寫「它自己存的那段文字給出、而且現在顯示的文字仍然給出」的值——較新文字改掉或拿掉的值不寫（舊文字不蓋新值），只有較新文字才有的值也不寫（不用前一個寫入者的名字寫別人的字）。
  例外：開機補跑（`replayIntent`）那一支**沒有**交集規則，整份儲存內文用該次寫入的操作者推導（修前就是這樣，#3056 追蹤），所以 #3031 合併後不是每條路徑都有這個保護。
  它處理的是 D9 的**寫入順序與歸屬**（舊文字蓋掉新值、值掛在錯的人名下），不是「只加不減」（F7）。本張不重做，也沒有測 D9：非同步、提交後才跑，和這個測試的「每一步後立即比對」不合。
- **#3022**（每條本機寫入路徑都要有分類）：它的清單和第 3.1 節的路徑矩陣互補；第 3.1 節是「這條路徑讓哪些衍生資料更新」，#3022 是「這條路徑算哪一類寫入」。本張沒有讀它的程式，只看了標題。
- **#3039**（AI 建議：全部接受與逐處接受得到同一個結果）：P5 的行為變動；本張的測試沒有走 AI 接受。

### 6.5 刻意的界線（不算不一致）

**F3　超過 32,000 字元的筆記不重算段落列。** 這不是不一致，是寫明的設計：

- 【讀】`block-nodes.md:243`：「**長度上限**：正文超過 `BLOCK_PARSE_MAX`（32,000 字元）時不解析，**子節點維持原樣**（不隱藏、不改），存檔時記一筆 log。… 上限是永久的界線，不只是暫時措施。」
  `markdown/src/blocks.ts:80-90` 的註解同樣寫「a longer note keeps the block nodes it has」。
- 所以「超過上限時，列和任務和『重新算』不同」不是缺陷：基準（新匯入的長筆記）一開始就沒有列，永遠比不出「保留舊列」。初稿把它列成不一致，**判定錯誤，已改**。
- 【跑】測試「長筆記的界線」釘住三件事：超過上限時，已刪掉的任務行的列和任務**仍留著**（不重算）；縮回上限以下**再存一次**，列與任務**自己對齊**到重新算的結果、任務隨之進垃圾桶。
- **使用者多半看不到任何警告**（【讀】）：伺服器的警告日誌只在正文含 `{` 或 `^` 時才寫（`blockNodes.ts:66-68`）；編輯器的「太長」面板只在 `mayHaveBlocks(text)` 為真（有行尾 `}` 或 `^id`）時出現
  （`editorBlocks.ts:40`、`:274-275`，文案 `i18n.zh-TW.late.ts:2546`）。測試用的長筆記（700 段、都沒有 `{`）兩個都不會出現。這一點是產品問題，列在 6.6，不替擁有者決定。

**其他同類的刻意設計**（都不算雙真相，已在第 4 節）：被隱藏的段落列保留資料；`maybe`／`lost` 錨點保留列等人確認；系統工作不推導屬性；任務是狀態與標題的真相。

### 6.6 待擁有者決定的產品問題

下面都是「事實已列、判斷是擁有者的」。我沒有替擁有者決定任何一條，也沒有寫成已決定。

| # | 問題 | 事實在哪 | 我的建議（不是決定） |
| --- | --- | --- | --- |
| Q1 | F1：整篇存檔把有標籤的段落改成任務行後，那一行沒有任務——這個可見後果算不算缺陷？要不要保證「有核取方塊與任務字的行就有任務」 | 6.3 | 若算缺陷，S7（高風險，動錨點身分規則）；若不算，把「整篇存檔後可能需要確認」寫進使用者看得到的地方 |
| Q2 | F2：`{key: value}` 該是標籤、屬性還是文字？顯示文字該不該剝它？全形 `｛｝` 要不要認？`{a} {b}` 兩組要不要都認？ | 6.2 J1、第 7 節 | S3 |
| Q3 | F3：多數長筆記使用者看不到「這篇太長，段落功能暫停」。要不要在沒有 `{`／`^` 時也提示、或讓存檔回應帶一個提示？（界線本身是刻意的，不需要改） | 6.5 | 低風險的前端／回應提示；不動 32,000 的界線 |
| Q4 | F7：行內屬性只加不減，要不要改成跟正文收斂？ | 6.3 | S8（等 #3031 先落地） |
| Q5 | C1：拿掉複習字是否收回引用？程式與 `block-nodes.md` 是，`function-refs-b3` 說不是 | 6.1 | 先確認現行行為是想要的，再改文件（S2） |

## 7. 行尾 `{…}` 目前由哪些地方各自解讀

擁有者說「目前{}不統一」，沒有說是哪一種不統一。這一節只列事實：每一處怎麼讀，和別處哪裡不同。**不下結論。**

### 7.1 每一處

「當成什麼」：**T**＝主題標籤（普通標籤）、**F**＝功能字（任務字、複習字）、**T+F**＝兩者、**—**＝只當文字（要不要拿掉顯示）。

| # | 位置 | 檔案:行號 | 當成什麼 | 規則（我讀到的） |
| --- | --- | --- | --- | --- |
| R-1 | **段落解析器**（唯一認定「這是不是標籤」的地方；編輯器、存檔、渲染都用它） | `markdown/src/blocks.ts:473`（`fromLine`）、`:518`（`trailingBraces`）、`:542`（`splitTags`）、`:550`（`tagBraces`） | T+F | 只看**區塊最後一行**行尾的**最後一組** `{…}`，不能含 `{`、`}`、換行；`\{` 或 `\}` 轉義不算；要在一般文字裡（不在程式碼、連結、HTML 裡）；內容用逗號分隔，每一項必須是名稱或路徑 `a/b`（`isTagList`），否則整組是文字；有冒號的項目被丟掉（`key: value` 留給「以後的段落屬性」），丟光了就不是標籤；空 `{}` 不是；**只認半形 `{ }`**（全形 `｛｝` 全 repo 找不到任何處理，我 grep 過） |
| R-2 | 名稱規則 | `markdown/src/sharedContract.ts:441`（`isTagNameShape`）、`text.ts:168`（`isTagList`）、`:178`（`isTagPath`） | T+F | 名稱不能含 `; ( ) [ ] = < > * \| $`、引號、`#` 這類符號（`# ` 也不行：`{#task}` 因此不是標籤）；名稱可以含空白（`{好 task}` 是**一個**叫「好 task」的標籤）；`idea (2)` 這種同名編號可以 |
| R-3 | 舊式 `#標籤 ^id`（Obsidian 相容） | `blocks.ts:496`（`hashtagBlock`）、`blocks.ts:750`（`parseLegacyBlocks` 一帶） | T | 區塊有 `^id` 又有行內 `#標籤` 才是；只給遷移、匯入、還原舊備份用 |
| R-4 | **存檔：任務字與複習字** | `services/blockNodes.ts:112-123`；`lineWordRules.ts:5,9,17`；`modules/tasks/seam.ts:28`；`modules/review/seam.ts:14` | F（也從 T 讓出） | 任務字：`task`（除非工作區有別的同名普通標籤，則只剩模組標籤現在的名字，沒有模組標籤就用 `任務`）加模組標籤現在的名字；**要有核取方塊才算任務行**，且任務模組開著（`lineIsTask`）。複習字：`review`、`複習`（各自除非有同名普通標籤）加模組標籤現在的名字；**任何段落都算**，不需要核取方塊；複習模組要開著才加引用。比較時去掉 `#`、空白、轉小寫（`writtenTagName`）。任務字與複習字**不會被解析成標籤**（`blockNodes.ts:123`），存檔不會因此建出同名標籤；一組 `{task, review}` 兩者都是 |
| R-5 | 標籤名稱解析 | `blockNodes.ts:370`（`resolveTagNames`）、`tagHierarchy.ts:343`（`tagIdForWrittenName`） | T | 從根層一層層找；每層先找名稱完全相同的，沒有才找大小寫不同的且**只有一個**才算；名稱找不到就建立（系統工作不建）；路徑 `課程/week1` 存成標籤 `week1`，父層 `課程`（【跑】標籤的標題是 `week1`） |
| R-6 | 工作區送給前端的字 | `services/lineWords.ts:12-23` | F | 每個有行字的模組一份 `{words, on}`；隨開機資料與同步增量送（`sync/delta.ts:508`、`workspaceSettings.ts:53`） |
| R-7 | **顯示文字拿掉行尾 `{…}`** | `markdown/src/blockId.ts:53`（`LINE_TRAILERS`）、`:58`（`withoutLineTrailers`）；用在 `summary.ts:58`、`snippet.ts:74`、`plainText.ts:111`、`blockLink.ts:78`、`linkContext.ts:72`、`partLinkExport.ts:33`、前端 `lib/blockSafety/recovery.ts:35` | —（只決定拿不拿掉） | 正規表示式：行尾空白後的 `{…}`（最多 200 字元、不含括號與換行），後面可接 ` ^id`；內容只要 `isTagList` 為真就拿掉。**`{key: value}` 拿掉**（R-1 不當標籤）；不看轉義與是否在程式碼裡（`` `{a}` `` 在摘要裡是 `{a}`，因為先轉成純文字） |
| R-8 | 連結標籤用的段落文字 | `markdown/src/linkTargets.ts:124` | — | `\s*\{([^{}]*)\}$` 加 `isTagList`，同 R-7 的判斷但是另一份正規表示式 |
| R-9 | 搬成子筆記時的選取與標題 | `markdown/src/blockChild.ts:141`（`rest`）、`:196`（`titleOf`） | — | 選取尾巴的 `{…}`（含空的）若是標籤清單就一起搬走；標題拿掉行尾標籤清單。同 R-7 的 `isTagList`，另外兩份正規表示式 |
| R-10 | 標題文字的結尾 | `blocks.ts:460`（`headingTextEnd`） | — | 用 R-1 的 `tagBraces`，且 `{…}` 內容不能是空白 |
| R-11 | 渲染 | `markdown/src/remarkBlockId.ts:28-36`、`blocks.ts:266`（`treeMarks`） | T（輸出 `data-block-tags`，不顯示名稱） | 用 R-1；渲染時把標記從文字拿掉；`{key: value}` 與空 `{}` 原樣留著（`remarkBlockId.ts:10-11`）；名稱不顯示，因為發布出去的網站不能洩漏私人標籤 |
| R-12 | **前端：行尾有沒有任務字**（Enter 要不要給下一行方塊） | `frontend/src/lib/editorBlocks.ts:109-112`（`endsWithTaskTag`） | F | 自己的正規表示式 `\{([^{}]*)\}\s*$`，內容用**空白與逗號**切開，有一段是任務字（`lib/lineWords.ts:14`：小寫完全相等，不去 `#`、不 trim）就算；不看核取方塊 |
| R-13 | **前端：寫入前的拒絕與刪除對應** | `editorBlocks.ts:101-104`（`taskTagRefusal`）、`:244`、`:260` | F | 名稱先去掉 `[\s{},]` 再比；`:244` 判斷「輸入剛好打出任務字」時也去掉同樣字元；標題與引用不能放任務字 |
| R-14 | 前端：標籤膠囊 | `editorBlocks.ts:121-134`（`TagChips`）；`:173-180` | T+F | 用 R-1（`parseBlocks`）的 `tags`；任務字畫成圖示，其餘畫成膠囊；複習字沒有特別畫（和普通標籤一樣），除非 `line_words` 另有說 |
| R-15 | 前端：打 `{` 時的建議 | `frontend/src/lib/editorCompletion.ts:110`（`BLOCK_TAG_TYPED`） | T | `{`、`{a, ` 後面打名稱；`\{` 是文字；不分是不是行尾 |
| R-16 | **前端：這則筆記有沒有複習卡** | `frontend/src/modules/review/noteCardStatus.ts:39`（`REVIEW_WORD_IN_BRACES`） | F | `/\{[^{}\n]*(?:review|複習)[^{}\n]*\}/i`：任何位置、含子字串、不看模組開關、不看工作區改過的字 |
| R-17 | 前端：有沒有段落節點 | `frontend/src/components/NodeInspector.tsx:118` | T | 先 `body.includes("{")` 再 `parseBlocks(body).some(b => b.tags.length > 0)`；用 R-1 |
| R-18 | AI 提示與卡片建議 | `services/noteFunctionsPrompt.ts:29-45`、`agentTools/cardAdvice.ts:22` | F（教模型怎麼寫） | 提示告訴模型「同一對大括號可放多個字 `{a, b}`；標記是行尾最後一樣東西」；字取自 `cardWords`／任務字，所以和存檔一致；模型寫出來的仍由 R-1 判斷 |
| R-19 | 範本變數（另一種意思） | `markdown/src/templateVars.ts:19-22` | 都不是 | 展開範本時，**任何位置**的 `{date}`、`{datetime}` 換成日期；其他大括號原樣。和行尾標籤無關，但看起來一樣 |
| R-20 | 匯入／匯出 | 匯入走 `createNote`／`updateNode`（第 3.1 節 P7），讀法同 R-1；單篇匯出的段落連結文字用 R-7（`partLinkExport.ts:33`）；工作區 zip 匯出把每段有效錨點寫成行尾 ` ^id`（`block-nodes.md` 批 3 收尾） | 同上 | 匯入沒有自己的 `{…}` 解讀 |
| R-21 | 網站發布 | 渲染 R-11；網站發布讀 `block_nodes`／標籤的查詢走 `blockQuerySql`（`blockNodes.ts:509`） | T | 不顯示名稱；`data-block-tags` 只有標記，名稱不外露 |

### 7.2 同一段正文，不同處讀成不同結果

下表的每一列，**我都跑過**（【跑】第 8.3 節固定案例：存檔後的資料庫結果；`@onden/markdown` 兩個函式的結果；前端兩個正規表示式用 `node` 對同一批輸入跑，原樣抄自原始碼）。

| # | 輸入（一行正文） | 存檔（R-1＋R-4） | 顯示文字（R-7） | 前端 R-12／R-16 | 不同在哪裡 |
| --- | --- | --- | --- | --- | --- |
| 1 | `段落 {status: draft}` | 不是標籤、不是段落列 | **拿掉** | — | 顯示文字拿掉，解析器不認（F2） |
| 2 | `- [ ] 買 {task: x}` | 不是標籤、沒有任務 | **拿掉** | R-12：false | 同上 |
| 3 | `- [ ] 買 {好 task}` | 一個叫「好 task」的標籤，**沒有任務** | 拿掉 | R-12：**true（把它當任務字）** | 前端切開空白，伺服器不切 |
| 4 | `段落 {preview}` | 一個普通標籤 `preview`，**不是卡** | 拿掉 | R-16：**true（有複習字）** | 前端看子字串 |
| 5 | `段落 {reviewing, x}`、`` 段落 `{review}` ``、`段落 \{review\}`、`段落 {review} 後面還有字` | 都不是卡（第 1 個是標籤 `reviewing`、`x`；其餘不是標籤） | 第 1 個拿掉 | R-16：**四個都 true** | 前端不看位置、轉義、程式碼 |
| 6 | `- [ ] 買 {task} {review}` | 只認最後一組：**是卡，不是任務** | 只拿掉最後一組（顯示 `- [ ] 買 {task}`） | R-12：false（最後一組沒有任務字）；R-16：true | `{task}` 留在文字裡，沒有任何處理 |
| 7 | `- [ ] 買 {#task}` | 不是標籤、沒有任務 | **不拿掉** | R-12：false | `lineWordRules.ts:4` 的註解說 `{#task}` 與 `{task}` 同字（C2） |
| 8 | `- [ ] 買 ｛task｝`（全形） | 不是標籤 | 不拿掉 | R-12：false | 全形沒有任何處理；各處一致，列在這裡讓擁有者看到 |
| 9 | `段落 {task}` | 標籤清單是空的（任務字被讓出），**沒有段落標籤、沒有任務**；列存在 | 拿掉 | — | 要有核取方塊才是任務；沒有方塊的 `{task}` 在顯示文字裡消失 |

### 7.3 讀程式能看出的其他不同（沒有逐條跑）

- 大小寫與空白：伺服器的任務字／複習字比較去掉 `#`、trim、轉小寫（`lineWordRules.ts:5`、`blockNodes.ts:114`）；前端 `isLineWord`（`lib/lineWords.ts:14`）只轉小寫、不 trim、不去 `#`。因為 R-1 已經 trim，`{ task }` 到前端是 `task`；差別只在含 `#` 的輸入，而 `#` 進不了 R-1。【推】實務上看不出不同。
- 逗號並列：R-1、R-4、R-7 都按逗號分；R-12 還按空白分（#3）；R-16 不分。
- 「工作區有同名普通標籤時功能字讓給標籤」：只有 R-4 與它餵的 R-6 知道；R-16（前端 regexp）不知道；R-14 靠 `line_words`，所以知道。
- 多組 `{a} {b}`：R-1 只認最後一組（第 7.2 節 #6）。`block-nodes.md` 只寫「句子中間的大括號就是普通文字」，沒有說「同一行行尾的第二組」怎麼辦。【讀】

## 8. 守門測試：從正文重建，和現存的逐筆比對

檔案：[`packages/backend/src/test/properties/derivedFromBodyRebuild.property.integration.test.ts`](../../../packages/backend/src/test/properties/derivedFromBodyRebuild.property.integration.test.ts)。

### 8.1 它做什麼

- 隨機產生一串對一則筆記的操作，**每一步都走真實路由**（`/api/nodes`、`/api/nodes/:id/versions/:versionId/restore`、`/api/tasks/:id`）：
  改字、加／拿掉標籤、加／拿掉任務字與複習字（含大小寫變化與「沒有核取方塊的 `{task}`」）、勾選（改正文裡的方塊，或在任務頁勾）、
  改任務時間（改正文裡的前綴，或在任務頁改）、搬動段落、刪段落再貼回、加新行、匯入一則新筆記、還原舊版本、加／拿掉 `[[連結]]`。
- 每一步之後有兩種比對：
  - **產品對產品**：把這則筆記**現在的正文**原封不動匯入成一則新筆記（基準：`createNote` → `finishNewNote` → 同一條 `syncBlockNodes`），讀出兩邊的衍生資料逐項比對，基準比完丟進垃圾桶。**基準和被測者共用同一條管線**，兩邊一起壞就看不出來。
  - **獨立**：不經過「寫入資料庫的衍生」的答案：連結從正文讀（`@onden/markdown` 的 `wikilinkBodies`；**它和產品的 `extractWikilinks` 是同一個切 `[[…]]` 的函式**，所以切法本身有錯時兩邊一起錯，抓那一種的是 `model-links`，而它只在被操作的那則筆記上比），任務、卡、標籤、連結和測試自己的模型比。匯入的新筆記那一側（`verify(importedId)`）只有 `refs`、`links-body` 是獨立的，其餘是「新筆記對基準新筆記」，兩者都走 `finishNewNote`，只有 `createNote` 路徑才有的錯抓不到。

| 規則（失敗訊息裡的名稱） | 比什麼 | 種類 |
| --- | --- | --- |
| `blocks` | 可見的段落列（種類、標籤文字、全文、上一層、自己的標籤名、有沒有活著的任務） | 產品對產品 |
| `tasks` | 筆記底下活著的任務（標題、狀態、時間、結束時間）；每個活著的任務都連著一個可見的任務行 | 產品對產品（後半句獨立） |
| `box` | 可見任務行在正文裡的核取方塊 ＝ 它的任務狀態（done 打勾） | 獨立（正文對任務） |
| `cards` | 每個可見段落是不是複習卡 | 產品對產品 |
| `links` | `note_link_index` 的連結目標與連結邊的目標標題 | 產品對產品 |
| `refs` | `note_block_refs` ＝ 有效錨點的編號；每個可見段落列的錨點是有效錨點 | 獨立 |
| `links-body` | 連結索引與連結邊 ＝ `wikilinkBodies` 從正文讀到的連結 | 獨立 |
| `model-tasks` | 活著的任務標題 ＝ 模型裡「有任務字、有核取方塊」的行 | 獨立（對模型） |
| `model-cards` | 複習卡 ＝ 模型裡有複習字的行 | 獨立（對模型） |
| `model-tags` | 每行的段落標籤 ＝ 模型裡那行的標籤（去重、小寫、路徑取最後一段） | 獨立（對模型） |
| `model-links` | 連結索引 ＝ 模型裡的連結 | 獨立（對模型） |

- `model-*` 只在被操作的那一則筆記上比（匯入的新筆記沒有模型）；`links-body` 兩種筆記都比。
- 兩個固定劇本（劇本一：加字、勾選、搬動、刪貼、還原、匯入；劇本二：**拿掉**標籤、拿掉複習字、拿掉任務字，再加回來，最後**還原舊版本**到「任務、卡、標籤都在」的那一版）每一步都比，劇本二並直接斷言那一步留下什麼。
- 支援 `PROPS_SEED`、`PROPS_RUNS`（`helpers/propsConfig.ts`）；預設 10 次、種子 `20261023`；失敗時印種子、縮小後的操作序列與兩邊的值。
- 不比：錨點與列的 id、複習排程、被隱藏的列（正文沒有那一段，資料保留）、指向垃圾桶任務的連結（隱藏過的列保留舊連結，是設計）。

### 8.2 一個刻意的縮小（`pending`）

錨點是 `maybe` 或 `lost` 的筆記（人還沒確認的「找不到的段落」，`blockNodes.ts:85-90`）本來就可能和重新算的不同。隨機跑時對它**只比 `refs`、`links-body`、`model-links`**（和錨點狀態無關的幾項），
其餘略過並計數；固定的 F1 案例用 `compare` 照比。我跑過的幾組種子，約 25%–35% 的步驟被略過（每次跑完會印 `compared N steps, skipped M`；
最近四組：507／180、447／185、421／204、712／267〔5000 次的長跑模式，封頂 150 次〕）。
**這是一個縮小範圍**：略過之後，那則筆記後面的步驟對段落列、任務、卡、標籤都不比，所以隨機跑對「已經出現 `maybe` 的筆記」沒有能力。
我試過不略過：第一個反例就是 F1，後面全被它擋住，看不到別的。

另一個測試限制：還原舊版本之後，操作「貼回刪掉的行」可能得到兩行一模一樣的文字，而比對的「方塊對照」用文字找行，會對錯行（種子 222 因此紅過一次，我逐步重放後確認兩邊資料其實一致，是測試的問題，不是產品）。現在這種貼回會被略過。
另有一次 `model-tags` 的誤報（子項目的文字包含在父項目的全文裡，查到了父項目的標籤）：改成用只含自己那一行的欄位找列。

### 8.3 `{…}` 固定案例

同一個檔案另有 3 個測試（不隨機）：

1. 28 行正文存檔後的資料庫結果（段落列的標籤、有沒有活著的任務、是不是卡）和表上寫的一致（釘住現況；規則改了就要改表與本文第 7 節）。
2. 同樣 28 行對 `parseBlocks`（R-1）與 `withoutLineTrailers`（R-7）各自的判斷（釘住現況）。
3. `it.fails`：F2 該一致（見 8.4）。

### 8.4 釘住的案例與它們的意思

| 名稱 | 種類 | 內容 | 修好或決定之後 |
| --- | --- | --- | --- |
| F1 現況（整篇存檔） | 一般 `it` | 錨點含 `maybe`，不一致的規則**只有** `blocks` 與 `tasks`（連失敗原因一起釘） | 擁有者決定要改行為時，這個案例會紅，要改它 |
| F1 該一致（待擁有者決定） | `it.fails` | 「整篇存檔把有標籤的段落改成任務行，段落列與任務和重新算的一樣」 | 行為改了之後轉綠，`it.fails` 失敗，提醒改成一般 `it` |
| F1 同一份文字，ChangeSet 對整篇存檔 | 一般 `it` | 同一份最終文字：整篇存檔含 `maybe`（違規 `blocks`＋`tasks`）；帶 `body_change` 三個錨點全 `valid`、沒有違規 | — |
| F2 該一致（待擁有者決定） | `it.fails` | 「顯示文字剝掉的行尾 `{…}` ⇒ 解析器認得的標籤」。這個不變條件是這張盤點自己訂的，**不是已記錄的決定** | 擁有者決定 `{key: value}` 之後，哪一邊改都會轉綠 |
| 長筆記的界線 | 一般 `it` | 超過 32,000 字元不重算；縮回之後再存一次對齊（不是不一致，見 6.5） | — |

隨機那一個測試**不**用 `it.fails`：它不能有紅。環境變數 `PROPS_SKIP=blocks,tasks,…` 可以略過整條規則（給調查用），**預設是空的、不略過任何規則**。

### 8.5 這個測試涵蓋與不涵蓋

- **涵蓋**：D1–D7；操作：改字、標籤、任務字、複習字、兩種勾選、兩種改時間、搬動、刪掉再貼回、匯入、還原舊版本、連結；拿掉字的固定步驟。
- **不涵蓋，列進後續**：D8（顯示的正文，有自己的守門）、D9（屬性：非同步、提交後才跑；#3031 開著）、D10（向量：要語意模組）、D11（備份）；
  同步套用（雙節點，`receivedDerivation.integration.test.ts` 有）；AI 接受建議；備份還原；Notion／Obsidian 資料夾匯入（走同樣的 `createNote`）；
  循環任務（換下一次）；取消任務（取消不動方塊，所以「方塊＝狀態」的規則不成立）；工作區同時有同名普通標籤與任務字；模組開關切換；
  搬空間與垃圾桶復原對連結邊的影響；多人同時存檔；回溯與垃圾桶。
- **ChangeSet 存檔**：只測了 F1 的那一種改動形狀（兩處插入、兩處刪空行）；隨機部分全是整篇存檔。
- **刻意縮小的**：見 8.2。

### 8.6 它抓不抓得到壞掉的產品程式（變異測試）

審查者改產品程式一行、跑整個測試、再改回；我照同樣的 5 個變異在**預設跑法**（10 次、固定種子 `20261023`，PGlite）重做一次，每次改一處、跑整個檔、`git checkout` 還原（確認產品檔乾淨）：

| # | 改動（產品程式） | 結果（預設跑法） | 誰抓到 |
| --- | --- | --- | --- |
| M1 | `modules/tasks/blockTasks.ts` 拿掉任務字後不把任務放進垃圾桶 | **紅** | 固定劇本二第 7 步（拿掉任務字）；「長筆記的界線」也紅 |
| M3 | `services/functionRefs.ts` `deleteOwnRefViaWord` 不刪 | **紅** | 固定劇本二第 5 步（拿掉複習字）。**第一版固定步驟沒抓到**：那一行拿掉字後變成隱藏列，引用留在看不到的地方；補成「那一行先有標籤、拿掉字後仍是可見列」才抓到 |
| M4 | `services/blockNodes.ts` `setTags` 不刪掉拿走的標籤 | **紅** | 固定劇本二第 2 步（拿掉一個標籤） |
| M5 | `services/wikilinkEdges.ts` 連結索引衝突時不更新（`ON CONFLICT … DO NOTHING`） | **紅** | 固定劇本一第 9 步與隨機第 1 步，規則 `links-body`（審查者的版本在 100 次隨機也沒抓到，因為基準走同一個壞函式；現在由獨立的 `links-body` 抓到） |
| M11 | `services/functionRefs.ts` `markOwnRefViaWord` 變成什麼都不做 | **紅** | 4 個測試：固定劇本一與二、`{…}` 固定案例，**隨機部分也紅**（`model-cards`，第 1 步），所以不只是固定案例守 |

這 5 個變異在補上「略過 pending 時仍比連結」那一項之後又重跑了一次，結果相同。

複審後補的三個變異（都在預設跑法下改一行、跑整個檔、還原）：

| # | 改動（產品程式） | 結果（預設跑法） | 誰抓到 |
| --- | --- | --- | --- |
| N1 | `bodySideEffects.ts`：還原舊版本（`node.version.restore.cascade`）不跑 `syncBlockNodes` | **紅**（修之前的版本抓不到：還原到的那一版和現在的衍生結果相同） | 固定劇本二最後一步：先拿掉卡與任務字，再還原到有字的那一版，任務與卡沒有回來 |
| N3 | `bodySideEffects.ts`：忽略 ChangeSet（`bodyChange: undefined`） | **紅**（修之前的測試仍然綠，因為它沒有真的改到正文） | 「F1 同一份最終文字」：帶 ChangeSet 的錨點成為 `valid, maybe, valid` |
| N2 | `newNoteDerived.ts`：`finishNewNote` 不跑 `deriveFromBody` | 審查者驗過：紅（固定劇本一第 9 步）；我沒有重做 | — |

其餘 8 個審查者變異（M2、M6–M10、M12、M13）我沒有重做，結果沿用審查留言（M2 預設跑法抓到，其餘 100 次隨機抓到）；我這邊沒有重新驗證。

### 8.7 執行成本（我實測的）

- 預設跑法（10 次，PGlite，整個檔 10 個測試）：整檔約 27–38 秒（兩次量到的範圍；其中測試 17–24 秒、載入與轉換約 10–14 秒）。
- 隨機部分約 1.2–1.5 秒一次（PGlite，100 次約 105–140 秒；整檔 130–155 秒）。審查者另在真 Postgres 量到 100 次約 116 秒。
- **每週 `test:props:long`（`PROPS_RUNS=5000`、600 秒的測試時限，`package.json:25`、`ci.yml:1138-1145` 分 6 片）**：初稿沒有封頂，5000 次推算 97 分鐘以上，會逾時。
  現在 `checkAsync` 的上限是「有設 `PROPS_RUNS` 就最多 150 次」。我實際跑了 `PROPS_RUNS=5000 vitest run --testTimeout=600000`：整檔 240 秒、隨機部分 228 秒、通過（本機 PGlite；**沒有在 CI 上跑**）。
- **「Repeat changed tests（5 次、隨機種子）」**（`ci.yml:114-`，每個變更的測試檔單獨跑 5 次、最多 12 檔、有 28 分鐘的預算）：它跑預設跑法，一次約 27–38 秒，5 次約 2.5–3 分鐘（用上面的單次成本推算，**沒有在 CI 上跑**）；
  預算不夠時腳本會列出沒跑到的檔，不會靜默略過。草稿 PR 不跑這個工作。
- 守門通道（`guard-lane.sh`）只跑 `src/test/guards` 等，**不含**這個檔，所以守門通道不會變慢。

## 9. 收斂的建議順序（代理的建議，擁有者尚未決定）

> 這一節是代理（寫這份文件的 Claude）的建議。擁有者只說過「那就先做雙真相收斂」與「目前{}不統一」；順序、做法、哪一種不統一要先解，都還沒有決定。
> 每一步是一張可獨立審的 PR；風險寫在「風險」欄。

| 步驟 | 內容 | 風險 | 需要擁有者決定什麼 |
| --- | --- | --- | --- |
| S1 | 讓守門測試常駐：已在 `test:props`（每次 CI）與每週 `test:props:long`（封頂 150 次，8.7）；補同步套用（雙節點）、AI 接受建議、搬空間與垃圾桶復原的連結邊、ChangeSet 存檔的更多改動形狀，仍然只是測試 | 低：只加測試；機器忙時可能變慢 | 無 |
| S2 | 純文件：改 [function-refs-b3-2026-11-12.md](function-refs-b3-2026-11-12.md) 複習一節（C1）；改 `lineWordRules.ts` 註解對 `{#task}` 的說法（C2）；把 `note-writes.md`（#3031）的屬性表與本文第 3.1 節併成一張 | 低 | 確認複習字拿掉就收回引用是想要的（程式與測試現在是這樣） |
| S3 | `{…}` 的**唯一讀法**：在 `@onden/markdown` 放一個「行尾標籤清單」函式，讓顯示文字（R-7）、連結標籤（R-8）、搬成子筆記（R-9）、標題結尾（R-10）都用 R-1 的結果，不再各寫一份正規表示式；順便決定 `{key: value}`（F2） | 中：顯示文字的結果會變（摘要、片段、匯出）；要掃有沒有 `{status: x}` 這類真實寫法（只能看自己的資料，不能看正式站） | `{key: value}` 該是標籤、屬性、還是文字；全形括號要不要認；`{a} {b}` 兩組要不要都認 |
| S4 | 前端不再自己讀 `{…}`：R-12、R-16 改用 `parseBlocks` 的結果與 `line_words`（伺服器已經送），`noteCardStatus` 的快取（E5）隨同步增量更新或每次問 | 低到中：只改前端判斷；要手機與平板各看一次 | 無（只要 S3 的規則定了） |
| S5 | 只讀的重建入口：`derivedDiff(workspaceId, noteId?)`，用基準筆記的做法在事務裡算、回報差異、不寫資料；先只給維運腳本與測試用，不接路由。有了它，測試的基準就不必經過新建筆記 | 中：要避免真的寫入（要在回滾的事務裡或用只讀版本的 `syncBlockNodes`）；PGlite 與 Postgres 都要驗 | 要不要有；回報給誰看 |
| S6 | 長筆記（F3，6.5）：**界線本身是刻意的**，建議只做提示：沒有 `{`／`^` 的長筆記也讓使用者知道段落功能暫停（Q3） | 低 | 要不要提示、怎麼說 |
| S7 | F1：整篇存檔時錨點對不上的處理（例如：種類變了但文字還在時，直接把 `maybe` 當作同一段，或存檔回應帶「有一段要確認」） | 高：這是「身分」與「一致」的取捨，動到錨點提案（`block-anchors-2026-11-01.md`）的核心；回歸成本大 | Q1：這個可見後果算不算缺陷 |
| S8 | D9 屬性：決定「只加不減」要不要改成跟正文收斂（拿掉 `key:: value` 就收回 derived 值） | 中到高：人手動設的值與 derived 值的優先序（`rule: "priority"`）；#3031 先落地 | 屬性與正文哪個是真相（Q4） |
| S9 | 補齊「開機補跑」：向量（D10）改成可偵測「舊的」；`unmarkCardsWord` 與模組開關對稱（F6） | 低到中 | 無 |

我的看法（也是建議）：S1、S2 沒有產品風險，可以先做；S3、S4 對應「目前{}不統一」，可以一起審；S5–S8 要擁有者先決定「哪一邊是真相」才開。

## 10. 沒驗證的

- 第 3.1 節 P3、P10 的屬性欄，我只依 #3031 的表補成 ✓；`revertSession`、`noteConflicts` 保留顯示版本的實際程式我沒有逐條讀；P10 是否走合併檢視早退那一支（不推導屬性）沒有確認。
- 複製、範本展開、任務的內文筆記**沒有**呼叫屬性推導（第 3.3 節 #2）：我只 grep 到呼叫點，沒有判斷是不是刻意。
- D9（屬性）、D10（向量）、D11（備份）沒有用這個測試核對；D9 與 #3031 的關係只讀了 diff，沒有跑它的測試。
- `publish_snapshots`（第 4 節）：我讀了寫入（`snapshot.ts:321`）、讀取（`preview.ts:60`、`servedSite.ts:132`）與下架（`takenDown.ts:32`），判斷它是發布時凍結的歷史副本；沒有逐一查所有讀取者。
- 前端各項（第 5 節）只讀了檔頭與關鍵函式，沒有跑；`nodes_fts` 重建只在筆數為 0 時發生，筆數不為 0 但內容舊的情況（E11）是推論。R-12、R-16 的結果是把原始碼裡的正規表示式原樣抄出來對輸入跑，不是跑真正的編輯器。
- 第 7.2 節 #3、#4、#5 的「前端」欄就是這樣跑的。重現：把 `endsWithTaskTag` 與 `REVIEW_WORD_IN_BRACES` 兩行抄進一個 `.mjs`，對那幾個輸入呼叫。
- F1 在 ChangeSet 路徑只測了一種改動形狀（第 6.3 節）。
- 8.7 的長跑與「Repeat changed tests」成本：長跑我在本機用 `PROPS_RUNS=5000` 實際跑了（封頂後 240 秒），**CI 上的每週長跑、「Repeat changed tests」沒有跑**（草稿 PR 不跑），後者是用單次成本推算。
- 8.6：M2（審查者：預設跑法就抓到）、M6–M10、M12、M13（審查者：100 次隨機抓到）沿用審查留言，沒有重做。
- 沒有在真的 Postgres 上跑守門測試，只用 PGlite（`ONDEN_DB_DRIVER=pglite`）；審查者在真 Postgres 上跑過初稿的版本，通過。
- 守門測試是**單節點**的；多裝置同步後的一致只靠既有的 `receivedDerivation.integration.test.ts`。
- 不知道正式站上有沒有 F1、F2、F3 的實際案例；我沒有連正式機，也不該連。
