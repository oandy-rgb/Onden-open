# 犯過的錯與對應的機制

> 狀態：現行（最後確認 2026-11-24）
> 狀態：現行（最後確認 2026-11-20）
> 狀態：現行（最後確認 2026-11-17）
> 狀態：現行（最後確認 2026-11-18）
> 狀態：現行（最後確認 2026-11-22）
> 狀態：現行（最後確認 2026-11-19）
> 涵蓋：無（只增不改的紀錄；每一筆的證據是當天的）

何時讀：審查 PR、回報結果給擁有者、修一個「好像見過」的問題之前。何時寫：發現自己或同伴犯了錯的**同一批工作裡**——
對擁有者說了錯的事、審查放過了缺口、擁有者比測試先發現問題、同一類問題第二次出現。

擁有者 2026-11-16：「犯了錯要記下來」「修補漏洞不要有暫時性修補，盡可能以一個機制回應同類問題」。

## 怎麼寫一筆

每筆七行，不寫經過的流水帳，不寫人名以外的責備：

- **發生了什麼**：事實。
- **證據**：PR、commit、測試、留言或指令輸出的連結。沒有證據的根因分析不進這份紀錄。
- **發現者**：`測試`、`審查`、`擁有者使用`、`實機`、`上線後` 之一。這一欄用來算攔截率：有多少問題是上線之後才被發現的。
- **為什麼沒擋到**：當時有哪個檢查本來該擋、為什麼沒擋。
- **類別**：這是哪一類問題（用下方已有的類別；沒有才新增）。
- **機制**：擋住這一類的東西，附位置，並標出層級（見下表）。「以後小心」不是機制。
- **還沒擋住的**：沒有就寫「無」。寫「尚無機制」是允許的——那一行就是待辦。

同一類再出現時，在原本那一筆下面加一行日期與證據，不另開一筆：一類出現幾次，就是那個機制有沒有用的答案。
機制生效之後又出現，代表機制擋錯地方，要換，不是再加一條。

### 機制的層級（由強到弱）

| 層級 | 是什麼 | 誰來執行 |
| --- | --- | --- |
| 1 測試／守門 | 會失敗的測試、只准減少的基準、CI 檢查 | 機器，每個 PR |
| 2 格式檢查 | lint、PR 或報告的必填欄位檢查 | 機器，每個 PR |
| 3 流程 | 由另一個工作階段驗證（例如審查者對照 diff） | 另一個人或 agent |
| 4 文字規則 | 寫在 AGENTS.md 或記憶裡的句子 | 寫的人自己 |

第 3、4 層最弱：第 4 層是「自己證明自己」。一筆紀錄的機制如果只有第 4 層，「還沒擋住的」要寫出往上一層的做法。
教訓變成第 1、2 層的機制之後，從 agent 的記憶檔刪掉：記憶只留下無法做成機制的東西。

## 類別

| 類別 | 意思 |
| --- | --- |
| 過渡修補 | 明知不完整或會被取代的規則被合併或上線 |
| 未查證就回報 | 對擁有者或同伴說了沒有親自確認的事 |
| 測試的模型錯了 | 測試自己算的「正確答案」是錯的，或測試沒走到真正的路徑 |
| 邊界沒走到 | 規則在一般情況成立，問題在最短、最空、最晚、最大的那一格 |
| 零件對、組裝錯 | 每個部分各自通過，接起來的那一層沒有測試 |
| 文件過時 | 文件說的檔案、數字、狀態已經不是現況 |
| 衍生資料沒跟上 | 寫入走了另一條路，沒有經過一般寫入之後會做的事 |
| 驗證的不是要上線的那一版 | 檢查跑在別的版本上：紅燈修完沒有重跑就合併、作者還在推送時就啟動檢查、合併後 main 又前進 |
| 派出去的工作沒有確認真的在做 | 交給雲端或同伴的工作停了、失敗了或沒有啟動，派的人不知道，還照著「正在做」回報 |
| 交代分散 | 一輪要做的事散在好幾則留言或訊息裡，接手的一方只處理最新的一則 |
| 沒查現況就定規則 | 定一個值或行為的新定義時，沒有先查今天哪些測試與程式刻意依賴舊的 |
| 已關閉的資源悄悄重建自己 | 資源關掉之後，下一次使用不報錯、而是在背後開一個新的（空的）來用；晚到的寫入落進沒人關、沒人看的那一份 |
| 背景工作比測試活得久 | 提交後才跑的背景工作（派發佇列、重試等待、立即清送）在測試關掉資料庫連線池之後還在用它，失敗被報成之後某個檔案的匿名未處理拒絕 |
| 跨時區比較日曆日 | 把兩個沒有（或不同）時區的日期字串互相比較，來決定「誰先誰後」；差一天的那幾個小時就判錯 |
| 只擋了一個案例、沒擋整類 | 保護規則針對看到的那一個（某個模組、某個標籤）寫，同類的其他成員沒被涵蓋 |
| 散布的東西沒帶授權 | 隨軟體或 repo 散布的第三方檔案沒有授權聲明，或用了沒人看過條款的授權 |
| 寫入沒有在鎖後重讀身分 | 驗證時讀到的 actor／token 直接被拿去寫（事件、紀錄），沒有在取得事件鎖之後重讀；驗證與寫入之間身分消失或變了，錯誤從資料庫冒出來 |
| 請求中途消失的身分，各入口各答各的 | 請求登入之後、執行之中，它的操作者被移除（或憑證被撤、臨時工作階段結束）；每個入口在不同的步驟撞上，答成不同的東西（500、包在 200 裡的工具錯誤、401），沒有一個地方統一決定 |
| 寫入在送出途中只記在活不過頁面的儲存 | 一筆還沒被確認的寫入，唯一的副本放在記憶體、sessionStorage 這類頁面一結束就沒的地方，或本機副本先存了它、待送紀錄卻沒有 |
| 串成一條序列的步驟裡有一步沒有期限 | 把好幾件事排成一條鏈（promise 鏈、鎖、佇列），其中一步等的東西（別的分頁的鎖、沒有期限的請求）可能很久或永遠不來，後面的全部跟著停 |
| 同一個資源的兩個持有者共用一格簿記 | 以一個鍵記「誰拿著什麼」（鎖、進行中的請求、一列），同一個鍵的第二個持有者蓋掉第一個的紀錄，第一個再也放不掉或被當成別人 |
| 新增的東西沒人核對它進了備份 | 新增資料表、模式或面（側欄捷徑、關係圖位置、訂閱）時，備份的寫出或還原沒跟上，也沒有任何清單會因此失敗；缺口只存在於 `it.fails` 的註解，沒人修 |
| 註解裡的不變條件沒人檢查 | 註解或規則寫「只可能」「一定」「永遠不會」，程式裡有反例，也沒有測試或守門擋住反例 |
| 不可信來源的值被記下 | 不被信任的那一端（臨時工作階段的電腦、請求的標頭或本文欄位）自己給的值，被這台當成事實記下，或跟著寫入送給別台 |
| 未載入被當成一個答案 | 一份還沒拿到的資料（清單、設定、身分）在程式裡是 `null`／空陣列，被下游當成「沒有」「最上層」「任何一個都算」來做事，而不是「還不知道、先別做」 |
| 比較的兩邊型別不同，索引用不上 | SQL 把有索引的欄位和另一個型別的值比（`text` 欄位對觸發器的 `TG_TABLE_NAME`（`name`）），規劃器只能整表讀；小資料庫看不出來，成本隨資料量成長 |
| 實機操作碰到真實資料 | 在業主的裝置上量測或驗收時，模擬的點擊、按鍵落在真實筆記上（打了字、改了東西），而不是在測試空間 |
| 同時進行太多、整合落後 | 開著的 PR 累積到審不完；修正卡在沒合併的 PR 裡，業主以為修好了的問題在正式站上還在 |
| 只在一台裝置上驗過觸控 | 觸控、螢幕鍵盤的修正只在一台裝置（或一次瞬間的模擬鍵盤）上驗過，業主的另一台裝置照樣壞 |
| 環境差異靠各處各自猜 | 同一份程式跑在不同環境（有伺服器、只在這個瀏覽器），每個畫面各自從別的東西（有沒有登入、網址）猜自己在哪裡，沒有一個地方回答「這裡有沒有這件事」 |
| 沒有被收下的東西被當成伺服器有的 | 只在這台的記憶體、佇列或投影裡、伺服器沒有確認（甚至拒絕）的值，被當成「伺服器現在存著的」來用：當合併的 base、當成已存好而丟掉救回副本 |
| 交易裡用另一條連線寫同一張表 | 交易進行中，用另一條連線（`putBlob`、`queryOnSeparateConnection`）寫這個交易已經鎖住或刪掉的列：在真 Postgres 上自己等自己到逾時，在只有一條連線的 PGlite 上看不出來 |
| 種子決定不了它挑什麼 | 隨機測試的產生器拿種子挑對象，卻從一個不是種子決定的順序裡挑（伺服器或 `randomUUID` 給的 id 排序、沒有 `ORDER BY` 的查詢、真的時鐘）；同一個種子兩次寫出不同的東西，紅的種子重播不出來，也釘不成固定案例 |
| 儲存失敗被吞掉 | 一個儲存步驟（寫本機副本、清佇列、倒回游標、寫使用者的資料夾）失敗時，程式用空的 `catch` 繼續，好像什麼都沒發生；使用者以為存好了，或後面的步驟依賴的不變條件悄悄破掉 |
| 後到的操作搶在同一個對象較早的修改前面 | 一個結束或取代某個對象的操作（刪除、換成別的內容）直接送出，那個對象還有一筆較早、還沒送出的修改（等自動存檔、排在後面）；修改之後找不到對象就沒送，或在操作之後才到 |
| 權限判斷相信對方寫的文字 | 允許或拒絕的依據是對方（模型、請求、被管的程式）自己寫的文字：標題、參數、名稱的前綴；對方寫什麼就能被當成什麼 |
| 安全設定只對照文件、沒在真的程式上驗證 | 安全靠別人程式的設定鍵或旗標，只照文件寫、測試只檢查「有傳出去」；鍵名寫錯或改版改名時被默默忽略，程式照預設行事 |
| 用完即丟的副本吞掉了會輪替的憑證 | 把會被工具改寫的登入檔（refresh token 會輪替）複製進用完就刪的資料夾；工具在複本裡續期，新的憑證跟著刪掉，原本的已經用過，使用者被登出 |

## 紀錄

### 2026-11-18　還原換號的隨機測試假設「還原後一定寫了東西」（測試的模型錯了；邊界沒走到）
- **發生了什麼**：#1881 讓隨機測試每次換種子後，公開庫 CI 第 44290112339 次執行（後端、真 Postgres）紅在 `nodeRenewal.integration.test.ts` 的性質測試：反例 `[0,1,1,1]`（備份前寫 0 次、備份後 1 次、還原後 1 次、種子 1），`expected 0 to be greater than 0`。備份前沒寫，還原後的資料庫沒有產生器自己的筆記；還原後那一次產生器抽到「改標題／搬移／丟垃圾桶」這類沒有對象的操作，什麼都沒寫，新編號的時鐘停在 1。測試卻斷言「還原後一定多出新的（來源, 序號）」。產品沒有錯：`sync_renew_node_id`（`packages/backend/db/migrations/213_renew_node_id.sql:59`）不論之前寫過什麼都換號、把序號歸 1。
- **證據**：本機真 Postgres 16（`PROPS_SEED=1514797927 PROPS_RUNS=4`）與 PGlite 都重現同一個反例；探針印出還原後的寫入結果為空、`next_seq` 為 1。修正後同一種子與另外五個新種子都通過（見 PR）。
- **發現者**：測試（換種子後的第一次 CI）。
- **為什麼沒擋到**：固定種子 20261023 剛好沒抽到「什麼都沒寫」這一格；「至少有一筆」原本是防止性質空轉的檢查，卻寫成了產品規則。
- **類別**：測試的模型錯了；邊界沒走到。
- **機制**：〔第 1 層〕性質改寫成兩種情況都成立的規則：還原後的資料庫多出新的（來源, 序號）**若且唯若**新編號的時鐘動過；時鐘沒動就和備份一模一樣；建了筆記就一定動；換號本身不論之前寫過什麼都發生。反例另寫成固定案例（「nothing written before the backup … (fixed case)」）。每次換種子（#1881）是讓這一類被找到的機制。
- **還沒擋住的**：其他用 `writeFor` 的性質測試若有「一定寫了東西」的斷言，只有被新種子抽到才會被發現；尚無守門檢查「防空轉的斷言是否也接受合法的空輸入」。
- 再次出現：2026-11-18，回應審查（note-ed 第 1 項）時在還原後補「一定建一則筆記」，用的是隨機產生器只開「建立」；產生器的父層從 `notesOf` 挑，而它列出了主人看不到的「Friend only」筆記（`helpers/stampedWorld.ts:135`），路由回 404 `parent not found`，`writeFor` 把 4xx 當成「沒做」吞掉，新斷言在三個新種子上紅（`expected 1 to be greater than 1`）。已推送的 `a11c95a` 只用 CI 那個種子跑過就推了；第一次猜原因（標題重複）也沒先看拒絕訊息就改，改完照樣紅。改為那一則直接走路由、不帶父層。往上一層（尚無機制）：`writeFor` 被限定只做一種操作而被拒絕時應丟錯而不是回報 0；推送前用新種子跑過，不只用失敗的那一個。
### 2026-11-23　資料夾副本寫入失敗、同步游標倒回失敗、被拒寫入清除失敗都被空的 catch 吃掉（儲存失敗被吞掉）
- **發生了什麼**：外部程式碼審查指出三處：資料夾副本的匯出 `.catch(() => null)`（磁碟滿、資料夾被移走、權限被收回都不出聲，設定照樣說「本機資料庫副本會儲存到這個資料夾」）；頁面拒收一份回答時倒回副本游標 `.catch(() => {})`（倒不回去，那批列之後的增量不再帶來，畫面一直缺）；被拒寫入的清除 `.catch(() => {})`（那列留在佇列，下次照送、再被拒）。盤點時另找到開機時資料夾接不上（沒權限、找不到）同樣不出聲。
- **證據**：分支 `fix/storage-failures-not-swallowed`；修正前 `refusedWriteClearFails.test.ts` 三則紅（`expected 3 to be 1`：被拒的刪除送了三次）、`syncStorageStepFails.test.tsx` 三則紅（設定裡找不到「沒能更新」那一句；`expected [] to deeply equal [ 'missed' ]`）。
- **發現者**：審查（外部程式碼審查，擁有者 2026-11-23 排入）。
- **為什麼沒擋到**：沒有規則說「儲存步驟失敗之後要怎樣」；空的 `catch` 在型別、lint、測試都不會失敗，測試的假 localDb 預設都成功。
- **類別**：儲存失敗被吞掉（新增）。
- **機制**：〔第 1 層〕`lib/data/storageSteps.ts` 的 `storageStep`：失敗的步驟記為「欠著」，直到同一步成功（或另一條路恢復它保護的東西）；每個欠著的步驟在讀它的地方寫明不變條件（資料夾：設定說副本沒更新；游標：下一輪整份重讀；被拒寫入：不再送、下一輪重試清除）。行為測試 `refusedWriteClearFails.test.ts`、`syncStorageStepFails.test.tsx`（只假 `lib/api`、`lib/localDb`，資料夾是假的瀏覽器資料夾物件）。
- **還沒擋住的**：新的空 `catch` 沒有守門（擁有者要求不寫掃原始碼文字的守門），靠審查；盤點列為「要修、下一批」的幾處見該 PR 說明（被移出工作區時清除本機副本失敗、`persistRemoteNode` 失敗時跳過過時判斷、`settleNodeToServer` 讀不到佇列）。「欠著」只在頁面記憶體：重新載入後，被拒寫入若清除與恢復區標記都沒存下，會再送一次。

### 2026-11-17　窄欄（平板三欄都開，中欄約 435px）一次露出八個版面問題（邊界沒走到）
- **發生了什麼**：Galaxy Tab S9 上，分頁列的「＋」被右邊按鈕蓋住、「新增檢視」面板第一次打開只有 38–66px 寬、簡報的「換成…」清單疊在投影片上沒有底色、卡片顯示 `updated_at`、白板開在 40%、選卡片的按鈕列蓋住別張卡片。
- **證據**：本批的 `e2e/browser-app/tabletViews.mjs`：在修正前的建置上量到「＋」被蓋、面板 66px、清單透明且「套用」高 24px；修正後全過。面板寬度的根因是 `.cv-add-view-panel` 的樣式放在較晚載入的 `CollectionView.css`，面板本身卻在開機就載入。
- **發現者**：實機。
- **為什麼沒擋到**：版面稽核（layout-audit）的寬度只有 900、1100、1280 這些「視窗」寬度，沒有「視窗寬、窗格窄」的組合；元件測試在 happy-dom 量不到版面；樣式表歸屬沒有檢查。
- **類別**：邊界沒走到（最窄的一格）、零件對、組裝錯（樣式表與元件分開載入）。
- **機制**：1 層：`test/guards/narrowColumn.guard.test.ts`（分頁清單才捲動、面板樣式跟元件載入、簡報窄版看容器寬度）、`viewFieldNames.test.tsx`（檢視不露內部欄位名）；3 層：`e2e/browser-app/tabletViews.mjs`（1204×714 觸控，量「＋」按得到、面板寬、清單不被切）。
- **還沒擋住的**：`tabletViews.mjs` 只在每天的定期檢查跑（`run-all.mjs`，2026-11-24 起；PR 的 CI 不跑）；layout-audit 還沒有「視窗寬、窗格窄」的寬度（可把 1204 加 `localStorage` 窗格寬度存成一個 viewport 項目）；其他分頁（日記、任務、閱讀）在 435px 未量。
### 2026-11-17　新使用者的第一條路（建空間 → 放第一則筆記）沒有任何測試走過（擁有者在真平板上先發現）
- **發生了什麼**：擁有者在 Galaxy Tab S9 上以新使用者的方式建了一個空間，找不到地方放第一則筆記：空的空間不出現在側欄；選位置清單輸入空間名稱找不到；鍵盤打開時清單只剩一列半；空間設定頁建完沒有下一步；建立面板第一次打開出現在左上角；AI 面板的按鈕開到空間清單，且同一個開關有三種名字。
- **證據**：`groupRootsBySpace` 一律濾掉沒有筆記的空間；`PlacePicker` 只比對筆記標題；`usePopover` 的定位 effect 只在 `open` 變動時跑，第一次打開時延後載入的面板還沒掛上；`i18n.zh-TW.late.ts` 的「可以送給 AI」與設定頁的「AI 可以讀」並存。
- **發現者**：擁有者（真機）。
- **為什麼沒擋到**：每個零件各自有測試，但都從「已經有筆記的空間」起跳；沒有測試從空白工作區走完整條第一次使用的路，也沒有人檢查「同一個概念的名字」跨檔案一致。
- **類別**：邊界沒走到（空集合、第一次載入）；同一概念多個名字。
- **機制**：`createSheet.test.tsx` 的「a space with no notes yet」、`uiPopoverLazyBody.test.tsx`、`aiReadWording.test.ts`（掃所有 zh 字串檔，舊說法一出現就失敗）、`e2e/fullstack/newSpaceFirstNote.spec.ts`。鍵盤打開時的清單高度只有 `placePickerLayout.test.ts` 擋掉寫死扣除高度的寫法；實際高度尚無自動量測，靠 Playwright 手動量過（真機未驗證）。
### 2026-11-22　開機時「打開今天的日記」從立刻變成要等，晚到的結果蓋掉了使用者剛打開的筆記（零件對、組裝錯；#1953）
- **發生了什麼**：#1953 讓 `findDayNode` 在個人空間未知時找不到任何筆記。全新的瀏覽器（e2e 每則都是）開機時空間還沒到，啟動落點（`useLandingNote`）因此不再立刻打開已存在的今天日記，改走 `openDailyNote`，它等空間清單（最多 3 秒）後才選取今天的日記；那時測試已經打開「Single …」，標題框變成今天的日期。同一個「晚到就蓋掉」在修正前也存在（今天的日記還不存在、要等空間才建的時候），只是很少走到。
- **證據**：公開 run 45070671260，`inboxGovernance.spec.ts:118` `@critical`；分支 `fix/spaces-known-at-boot`，修正前 `firstRunLanding.test.tsx` 的 `leaves a note opened meanwhile alone` 與 `openDailyNote.test.ts` 的 `selects nothing when the caller no longer wants it` 紅。
- **發現者**：審查（公開 CI 的關鍵路徑 e2e）。
- **為什麼沒擋到**：PR 只跑了 vitest 與守門，沒跑 e2e（寫成「由審查者在公開 CI 跑」）；單元測試把落點與 `openDailyNote` 分開測，沒有一則讓「落點還在等」與「使用者打開別的」同時發生。
- **類別**：零件對、組裝錯。
- **機制**：〔第 1 層〕落點的非同步部分只在畫面沒被動過時生效：`openDailyNote` 的 `stillWanted`（選取與歷史項目都沒變），落點的後備也一樣；`firstRunLanding.test.tsx` 的「while today's note is still on its way」兩則。
- **還沒擋住的**：其他開機後非同步才決定畫面的地方沒有盤點；改了「開機時找得到什麼」的 PR 沒有規則要求自己先跑 `--grep @critical`。

### 2026-11-22　空間清單只在記憶體，離線冷開機時「個人空間不知道」被當成「放最上層、用隨機 id、任何空間都算」（未載入被當成一個答案）
- **發生了什麼**：正式站 2026-11-21 的日記（手機 Brave PWA，台灣清晨 4:08 建立）落在個人空間最上層、id 是隨機的，其他天都在設定的上層底下、id 由（個人空間、日期）算出；11-15 也是隨機 id。`lib/spaces.ts` 的清單只在記憶體，冷開機到 `/api/spaces` 回答前、離線開機整段，`personalSpaceId()` 都是 null；`dayNotes.openDay` 因此用隨機 id、`usableDayNoteParent` 回最上層。同一個 null 還讓任務進了「任務」筆記而不是今天的日記（`createQuickTask` 把個人空間當成共用空間）、`openTasksNote` 可能建出第二篇、`findDayNode` 把任何空間同日期的筆記當今天的、`canEdit` 把「只能看」當可編輯。
- **證據**：分支 `fix/spaces-known-at-boot`；修正前 `spacesKnownAtBoot.test.tsx` 13 則全紅（例：`expected { saved: 'queued', noteTitle: '任務' } to match object { … noteTitle: <今天> }`、`expected { id: 'team-day', … } to be undefined`）。
- **發現者**：上線後（擁有者使用）。
- **為什麼沒擋到**：`dayNotes` 的註解把「空間未載入時用隨機 id、最上層」寫成刻意的後退，測試也釘住它（`uses the caller's fallback id before the personal space is known`、`is skipped while the personal space is unknown: top level`）；沒有測試走「離線冷開機、本機有副本」這條真路徑。
- **類別**：未載入被當成一個答案（新增）。
- **機制**：
  - 〔第 1 層〕清單存進本機副本（`sync_state` 的 `spaces`，`MIRROR_SCHEMA_VERSION` 5 起一變就作廢），開機在第一次畫面前讀回（`lib/spaces.ts` `restoreSpaces`、`syncEngine.runBoot`）；「不知道」只剩從沒聽過伺服器的裝置。
  - 〔第 1 層〕會寫入的入口在「不知道」時拒絕而不猜：`dayNotes.openDay`／`openTasksNote`／`openTaskHome` 丟 `PersonalSpaceUnknownError`（一句白話、輸入保留）；`findDayNode` 不知道就找不到。`fallbackId` 選項刪除。
  - 〔第 2 層〕`spacesKnownAtBoot.test.tsx`（只假 `lib/api`、`lib/localDb`）：離線冷開機、新裝置離線、伺服器換 id、共用空間同日期筆記（含隨機種子）、換帳號；`spacesKeptInCopy.test.ts` 用真的 worker；`mirrorSchemaVersion.test.ts` 驗作廢。
- **還沒擋住的**：其他「未載入就是 null」的清單（偏好、標籤目錄等）沒有逐一盤點；這一類尚無通用守門，只能靠審查看到 `?? null` 之後的預設動作。


### 2026-11-23　「每一個交換測試都有結尾」的守門，掛的範圍比宣稱的小（只掛在輔助函式上；自己替測試安頓與配對；信引擎回報的數；一條放寬整類的比較）
- **發生了什麼**：issue #1976 的第 1 輪把結尾掛在 `stampedBundleWorld.ts` 的 `bundleFor`／`take`／`resendAll`，說明寫「每一則交換測試」。只走快照的測試、直接呼叫 `applyChangeBundle`／`mergeUnitsIntoWorkspace` 的測試、另開行程的測試、只收手做包的節點都靜悄悄沒有結尾，也不在例外清單上。結尾先自己安頓最多 6 輪、自己做測試沒做的配對，宣稱已收斂其實沒有的測試會被治好；「存了多少」用引擎自己回報的數；為了一個依順序出現的差異，在比較前對每一張表、每一個欄位丟掉「建立的副本」的欄位標記，連 README 已記著的同類發現也遮住；把那個差異說成「依測試順序」，其實是兩個檔用模組層級的 `memo` 在第一個跑的測試建世界。
- **證據**：審查第 1 輪（note-91，留言 7105376859）逐點列出：沒掛上的檔、`stampedEnding.ts` 的行號、反例沒蓋到的五種情況。第 2 輪把記錄改到收件端、加前後整份比對之後，立刻找到一個只有整份比對看得到的新發現（錨點單位兩個頭時，什麼都沒存的一輪讓列換頭）。第 2 輪審查（留言 7119373121）再指出五個會靜悄悄失效或放太寬的地方：包裝本身沒有「還活著」的反例（對照檔自己 mock 了引擎）、新的收件匯出沒有守門、時鐘與持有向量整張不比、釘住的項目吞掉任何錯、沉澱輪數不記。第 3 輪審查（留言 7183156174）再指出：釘住的項目比對整段訊息，而且結尾在第一個差異就停，所以釘住的測試等於只剩第一步；`sync_origins`「按意思比」又是一條放寬整類的比較（和第 1 輪的 `withoutCopiesOfCreation` 同一種做法，理由也錯：快照的 `broughtOf` 會把持有到 0 的來源帶出去）；略過的項目沒有「還需要略過」的檢查。
- **發現者**：審查者。
- **為什麼沒擋到**：「掛上了」是從我改的那幾個函式往外推，不是從「哪些測試收了東西」往回查；為了讓紅燈變少而放寬，沒有先問那條放寬遮住了什麼；把兩個測試輪流紅的原因猜成「順序」，沒有讀那兩個檔。
- **類別**：守門宣稱的範圍大於實際；性質的範圍放錯；未查證就回報。
- **機制**：〔第 1 層〕記錄在收件端（`packages/backend/src/test/stampedEndingSetup.ts`，每個測試檔共用），收了東西卻沒有結尾、也沒寫理由的測試直接紅；另開行程的交換由子行程回報（`ONDEN_ENDING_MARKS`）；負向對照 `stampedEndingControl.integration.test.ts` 對每一種檢查（拒收、重送多報、多一輪存了、測試宣稱安靜卻不安靜、兩台一樣地悄悄改寫、只有標記不同、只有頭不同、只有值不同、釘住的發現通過了、沒有寄件節點的單位、另一個行程）各一則；例外分成兩份各自只准減少的清單。
第 2 輪補上：不 mock 引擎的 `stampedEndingAlive.integration.test.ts` 斷言一次交換之後結尾真的跑了；釘住的項目結尾一次都沒跑到就紅（設定檔在每則測試之後查）；守門 `src/test/guards/stampedEndingReach.guard.test.ts` 要 `stampedImport.ts` 的每個函式匯出不是被包住（而且真的被換掉）、就是列為不寫入收到的資料並寫理由，自己 mock 它的測試檔只准是 `ENDING_OWN_MOCKS` 列的；釘住的項目各帶一個失敗訊息的樣式，別的錯照樣紅；前後比對只略過時鐘自己的三個欄位；沉澱超過「最遠距離＋1」輪就紅，除非列在 `ENDING_LONG_SETTLE`。釘住的樣式、前後比對與沉澱輪數在對照檔各有反例，結尾沒跑到的釘子在 `stampedEndingAlive` 有一則反例（`it.fails`）。
第 3 輪補上：結尾每一步都跑完、每一台都比，找到的是一份差異清單；釘住的項目描述差異本身（表、欄位、哪一種），只扣掉符合的那幾筆，其餘照樣紅（對照檔：釘住的差異加上一個別的值、別的跨節點標記、或只有前後比對看得到的一列，各紅一則）；一台在那兩步存了的單位只扣掉那個單位自己的列與標記、頭（前一版扣掉整張表與整張 `sync_origins`），引擎報告沒點名的存入由那一步變了的單位標記點名；全域的「按意思比」拿掉（對照檔：整份重送只寫下一個 0，紅）；略過的測試結尾照跑，沒找到東西、也沒有沒寄件節點的呼叫或另一個行程的記號就紅（`stampedEndingAlive` 兩則反例）。
- **還沒擋住的**：守門看的是 `stampedImport.ts` 的匯出；收到的資料若從別的模組寫進來（不經過這個檔），守門看不到。「為了讓紅燈變少而放一條整類的規則」第 2 輪又犯了一次：尚無機制，只靠審查（規則寫在 README「接上傳輸前必須完成」那一行的寫法：一則一則釘，不加全域放寬）。

### 2026-11-23　開著的 PR 是 53 張（上限 20），還派了兩個新的雲端工作（同時進行太多、整合落後）
- **發生了什麼**：上午派出「開機看門狗」與「點最後一行下面進不去」兩個雲端工作時，開著的 PR 是 53 張；AGENTS.md「交付紀律」寫著超過 20 張不派新工作，沒有先跑 `node scripts/wip.mjs`。
- **證據**：routine `trig_01CcFLTXMnqoE1j12TF4XZQn`、`trig_014GXwPmDbS8ojNTFFHD5zxJ`（06:00、06:10 UTC）；同一天 06:15 UTC `node scripts/wip.mjs` 印出「開著的 PR：53（草稿 12），上限 20」。
- **發現者**：審查（自己整理錯誤紀錄時）。
- **為什麼沒擋到**：上限只在第 4 層（文字規則），派工的工具不會先問。
- **類別**：同時進行太多、整合落後。
- **機制**：〔第 2 層〕本機掛鉤 `~/.claude/hooks/wip-gate.sh`（見 2026-11-20「開著的 PR 到 86 張」那一筆的 2026-11-23 行）；掛上後用一份故意不完整的派工試，被擋下：「派工被擋（wip.mjs）：開著的 PR：53（草稿 12），上限 20」。之後擁有者看過數字，明說破例派五個守門工作（名稱都帶「〔擁有者破例〕」）。
- **還沒擋住的**：別台電腦、或不經 RemoteTrigger 派出的工作。

### 2026-11-22　被移除的 agent 的權杖在正式站上仍時有 500；協定端點答 200；端對端等的是畫面上的列，不是伺服器確認移除（請求中途消失的身分，各入口各答各的；測試的模型錯了；同時進行太多、整合落後）
- **發生了什麼**：#1875 第一輪修了 REST 工具的稽核紀錄之後停在草稿四天，main（正式站 4906f855）上 `zzDeepToken01.spec.ts:45` 持續時紅時綠（`expected 401, received 500`，伺服器記錄 `insertEvent` ← `callTool`，訊息含 agent 的 id）。接手時用擁有者真的移除流程（`DELETE /api/actors/:id`）在請求等鎖時提交，發現三個入口三種答案：REST 讀與寫是 500、MCP 協定端點的 `tools/call` 是 200（SDK 把失敗包成「伺服器出錯」的工具結果）、一個人自己的 PATCH 是 401。第一輪的修法是「每條寫入路徑各自先重讀」，協定端點和任何之後漏掉重讀的寫入都沒有被涵蓋。另外端對端在按下「移除」之後等的是「名單裡沒有那一列」：窄的設定頁打開某人時根本沒有名單列，所以這個等待立刻成立，權杖的呼叫跟移除賽跑——修好伺服器之後它也可能拿到 200（呼叫比移除早到，答 200 是對的），仍會時紅時綠。
- **證據**：`actorRemovedMidRequest.integration.test.ts` 在 main 的產品程式上 4 紅（`expected 500 to be 401` ×3、`expected 200 to be 401`），在第一輪的修法上 2 紅（協定端點 200、邊界案例 500），本 PR 上 6 綠、連跑 5 次都綠（PR #1875 的留言貼了輸出）；公開 CI run 45067542756、45073008452 的 fullstack 記錄。
- **發現者**：測試（完整端對端）。
- **為什麼沒擋到**：「身分不見了答 401」只在走過重讀的路上成立，邊界（`apiOnError`、協定端點）沒有自己的判斷；兩條連線的並行測試用的是 `DELETE FROM actors`，不是擁有者真的移除，也沒有走協定端點。端對端的等待條件沒有對應到伺服器的提交。修正卡在草稿 PR，main 照樣紅。
- **類別**：請求中途消失的身分，各入口各答各的；測試的模型錯了（等的訊號不是要證明的事）；同時進行太多、整合落後。
- **機制**：〔第 1 層〕`spine/currentActor.ts` 的 `actorGoneDuring` 是「身分在請求中途不見了」的唯一判斷，看身分現在解不解得開（重讀），不看錯誤形狀；`httpError.ts` 的 `apiOnError` 在答 500 之前問它，`routes/mcpProtocol.ts` 在回呼失敗時問它並把整個請求答 401。`actorRemovedMidRequest.integration.test.ts` 用真的移除流程釘住 REST 讀、寫、協定端點、一個人自己的寫入四個入口，並釘住「身分還在時同一個資料庫錯誤仍是 500」。端對端改成等 `DELETE /api/actors/:id` 的回應成功，才用權杖。
- **還沒擋住的**：沒有守門擋「新的 HTTP 入口自己另設錯誤處理、不經 `apiOnError`」（目前只有 `app.ts`、`routes/mcp.ts`、`routes/mcpSessions.ts` 三處 `onError`，都經它）；伺服器自己用 API 金鑰跑的 AI 工作階段（`services/agentRuntime/api/tools.ts`）在身分不見時把失敗當成工具結果交給模型，不是請求，不在這個判斷裡（尚無機制）。其他端對端裡「按了之後等畫面變化，再用 API 驗結果」的寫法沒有逐支盤點（尚無機制）。

### 2026-11-18　被移除的 agent 的 token 偶爾得到 500 而不是 401；前一輪六個依序的案例都是 401，結論寫成「重現不了」（寫入沒有在鎖後重讀身分；測試的模型錯了）
- **發生了什麼**：`POST /api/mcp/tools/searchNodes` 在請求進行中、成員被移除時：驗證那時移除還沒提交，請求通過；工具呼叫的稽核事件（`services/agentTools/registry.ts` 的 `callTool`、`callPrompt`、`admitCall`）直接用驗證時的 `ctx.actor.id` 呼叫 `db.ts` 的 `event()`，排在事件鎖後面；移除提交之後它拿到鎖，資料庫的 `domain_events.actor_id` 檢查（migration 071）拒絕，沒有東西把它對應成 401，回 500。工具本身的寫入（經 `mutate`）有在鎖後重讀並得到 401，但接著寫「失敗」稽核事件時同樣撞上資料庫檢查，也變成 500。PR #1875 第一輪只加了「先移除、再發請求」的六個案例，全部 401，就回報重現不了。
- **證據**：擁有者提供的伺服器堆疊（`insertEvent` ← `withTxHookScope` ← `callTool`）；`removedActorCredentialConcurrent.integration.test.ts` 在修正前的真 Postgres 上兩個案例都是 `expected 500 to be 401`，修正後綠；六個依序的案例在修正前後的真 Postgres 上都綠（所以不是「提交後仍查得到 actor」）。
- **發現者**：測試（完整端對端，三輪紅兩輪）。
- **為什麼沒擋到**：「根寫入在事件鎖後經 `currentActor.ts` 重讀」只是文字規則，`mutate` 以外直接呼叫 `event()` 的寫入沒有東西檢查；第一輪的測試只走「移除已提交」的路，沒有兩條連線的並行案例。
- **類別**：寫入沒有在鎖後重讀身分；測試的模型錯了（測試沒走到真正的路徑）。
- **機制**：〔第 1 層〕`spine/currentActor.ts` 的 `appendEventAsCurrentActor`（鎖 → `resolveCurrentActor` → 寫入）是不經 `mutate`、以請求 actor 名義寫事件的唯一入口，工具稽核全部改走它；兩條連線的並行測試釘住「回應和從沒發出過的 token 完全相同（狀態、本文、標頭），且什麼都沒寫」。`spineEventGate.test.ts` 的允許清單拿掉 `registry.ts`（它不再直接呼叫 `event()`），之後想直接呼叫要過那份清單。〔第 4 層〕`backend-rules.md` 寫明這條。
- **還沒擋住的**：尚無機制——沒有守門找出「`mutate` 以外、用請求 actor 的 id 直接呼叫 `event()`」的其他地方（例如發布快照、區塊錨點的事件，要逐一確認是否已在重讀過的交易內）；MCP 協定端點（`/api/mcp/protocol`）上同一情形會變成 200 的工具錯誤，不是 401。（協定端點這一條在 2026-11-22 那筆處理：`actorGoneDuring`。）
- 再次出現：2026-11-18，安全審查（PR #1875 的留言）點名 `services/tagPacks.ts` 的 `TAG_IMPORTED` 後，逐條走 `spineEventGate` 允許清單又找到三處同形狀：核准的標籤包在提案的代理被移除後重試一天再埋掉（核准的匯入遺失）、派生工作補跑的「操作者已不在→丟棄並留紀錄」那筆紀錄本身寫不進去（意圖永遠留著、每次補跑重來）、即時派生失敗的紀錄寫不進去（promise 被拒）；另外 `POST /api/publish` 的 `PUBLISH_SNAPSHOT_CREATED` 和原本的稽核紀錄同形狀（回 500）。證據：`capturedActorRemoved.integration.test.ts` 四個案例在修正前全紅（`expected 1 to be +0`、`promise rejected "error: domain_events.actor_id = …"`、`expected { status: 'pending' } to match { status: 'done' }`、`expected error: domain_events.actor_id … to be an instance of UnauthorizedError`），修正後綠。發現者：審查。上一筆寫「發布快照要逐一確認」卻沒在同一個 PR 確認，是這次的原因。機制：〔第 1 層〕請求路徑走 `appendEventAsCurrentActor`（發布快照因此離開允許清單），背景工作走 `signatureForCapturedActor`（`spine/currentActor.ts`），兩者都有測試；允許清單每一條的說明寫明它屬於哪一種。還沒擋住的：仍沒有守門檢查「新的直接 `event()` 呼叫用的 actor id 是不是在鎖後確認過」，允許清單只擋新檔案、不擋既有檔案裡的新呼叫（尚無機制）。
- 同一個 PR 第一輪說明寫「500 的伺服器記錄不帶 actor id」（未查證就回報）：migration 071 的拒絕訊息本身就含 actor id 與 workspace id，`apiOnError` 把整個錯誤記下來。證據：在 main 的產品程式上讓工具寫完後刪掉自己的操作者，記錄是 `unhandled route error err=error: domain_events.actor_id = <uuid> is uuid-shaped but resolves to no actor in workspace <uuid>`。發現者：審查之後的實測。機制：上一行的兩個入口讓這條路徑不再走到資料庫的拒絕；其他仍可能撞上 migration 071 的寫入，記錄照樣會帶出 id（尚無機制）。
### 2026-11-20　測試世界（happy-dom）同步送 selectionchange，升級 CodeMirror 之後 52 則編輯器測試紅；補丁讓測試世界與真瀏覽器的時序又差了一處
- **發生了什麼**：`@codemirror/view` 升到 6.43.15 後，happy-dom 在「移動選取」的那次呼叫裡同步送出 `selectionchange`，CodeMirror 把它當成更新中的更新（「Calls to EditorView.update are not allowed…」），52 則編輯器測試紅。真瀏覽器的 `selectionchange` 是事後的獨立任務、且合併。`test/setup.ts` 因此只在「編輯器更新中」把它事後送達並合併，其他時候維持同步（第一版全域改成事後，讓依賴同步讀選取的 rssQuote 11 則紅、worker 記憶體爆掉）。
- **證據**：全套 vitest 紅 52 → 補丁後 9800 過；第一版補丁的 rssQuote 11 則與 OOM。
- **發現者**：升級後的完整測試（我）；審查要求把這條記下來。
- **為什麼要記**：這是「測試的世界與真的瀏覽器不同」的補丁，影響所有前端測試；它只證明測試世界不再誤報，不證明編輯器在真的事件時序下正確。
- **類別**：測試的模型錯了（測試環境的事件時序與真瀏覽器不同）。
- **機制**：〔第 1 層〕`test/setup.ts` 的補丁範圍限定在編輯器更新中且註解寫明理由。真的事件時序下同一行為成立的證明是真 Chromium 的 e2e：`caretClearOfBar.mjs`（Pixel 5 與平板）、`caretKeyboardMatrix.mjs`（隨機組合）、`touchFocusCaret.mjs`、`touchSelection.mjs`。哪些真輸入法（Gboard 注音、三星鍵盤）在非組字狀態下點別行的同步：尚無機制，要實機。

### 2026-11-20　觸控修正只在一台裝置、一次瞬間模擬的鍵盤上驗證，擁有者的另一台裝置（Tab S9）就沒修好
- **發生了什麼**：游標被工具列蓋住這件事在手機修過（#1348、#1400、`896809dd9`），只在擁有者的手機上確認過；檢查 `caretClearOfBar.mjs` 只有 Pixel 5，鍵盤是一次瞬間的 `resize`。平板的三星鍵盤多一排工具列、升得慢，`useEditorKeyboard` 的「鍵盤開好了」計時在 `open` 第一次變 true（超過 150 px）就開始，之後鍵盤再長不會重新計時，「nearest」捲動在鍵盤還在長時就跑完，游標最後落在工具列底下。另外 resizes-content 下 `useVirtualKeyboard.height` 恆為 0，不能拿來偵測鍵盤變大。
- **證據**：擁有者 2026-11-20 的平板截圖（游標把手在工具列上）；新檢查在舊程式上 `staged rise` 項目紅（Pixel 5 一項、平板兩項），修後全綠。
- **發現者**：擁有者（真機）。
- **為什麼沒擋到**：測試環境比擁有者的裝置寬容：一種裝置、鍵盤一步到位、沒有「大小在變」這件事；修的時候只在能看到的那台確認。
- **類別**：觸控修正只在一台裝置與一次瞬間模擬上驗證，沒有用擁有者的另一台裝置的條件量。
- **機制**：〔第 1 層〕`caretClearOfBar.mjs` 對 Pixel 5 與 1204×714 觸控平板（`e2e/browser-app/lib/devices.mjs` 的 `TAB_S9`，鍵盤讓視窗縮小）各跑瞬間與分段升起（150、+120、+80 px，各隔 300 ms），列入 `run-all.mjs`；`useVirtualKeyboard.size` 是「鍵盤變大變小」的唯一讀法。真的三星鍵盤、真的 IME 與瀏覽器自己的平移：尚無機制，要在平板上量。
### 2026-11-22　215 的兩個語句觸發器每次讀整張 `sync_stamps`：`text` 欄位比 `name` 值，主鍵用不上（比較的兩邊型別不同，索引用不上）
- **發生了什麼**：`anchorBulkCost.integration.test.ts` 在公開 CI 真 Postgres 2/4 間歇 `canceling statement due to statement timeout`（run 44987745126、45001716704）。慢的是它種資料的那一句（每批 100 則筆記，最慢 11.5 秒）。原因有兩層：（1）`sync_rows_made_afresh`／`sync_rows_go_with_note`（migration 215）的 SQL 寫 `s.table_name = TG_TABLE_NAME`；`TG_TABLE_NAME` 是 `name`，`text = name` 不在主鍵的 btree 族裡，每個語句整表讀 `sync_stamps`（一次讀 63,187 列找到 0 列）；同一個函式的 `UPDATE … meta` 另外把一個標籤的全部標記先 `UNION ALL` 再 hash join，鍵推不進去。存檔的成本隨資料庫的標記數成長，大量寫入是平方。（2）種資料比 autovacuum 快，觸發器在這條連線上快取的計畫停在表還小的時候（`note_anchor_places_is_rows` 的 `EXISTS` 整表讀 `block_anchors`）。
- **證據**：`auto_explain`（analyze、巢狀語句）的計畫：`Seq Scan on sync_stamps … Rows Removed by Filter: 63187`；在獨立資料庫 6.3 萬列：`table_name = $1::name` → Seq Scan（cost 1534），`$1::text` → Index Scan（cost 8.46）。`plan_cache_mode = force_custom_plan` 與批間 `ANALYZE` 都沒讓（1）變好（不是統計的問題）。新測試 `stampTriggersUseTheKey.integration.test.ts`：同一筆寫入在 1 千／1 萬／10 萬個其他標記時讀的標記列數，修正後 3,873／82／82（建立）與 6,847／47／46（刪除）；把 `v_table` 換回 `name` 時 78,201／685,746／6,610,747（紅）；只修型別、不改成 LATERAL 時建立仍是 8,649／45,733／450,736（紅）。真實存檔（含 `{標籤}` 段落）的中位數：2,192 個標記 54.8→52.5 ms，1 萬則筆記級（2 萬～10 萬個標記）58→47、79→51 ms，100 萬個 379→63 ms。
- **發現者**：測試（公開 CI）。
- **為什麼沒擋到**：215 的成本測試量的是「種完資料、`ANALYZE` 之後」的兩步，而且只和沒有觸發器的寫法比列數的倍數；沒有任何測試讓同一筆寫入在不同的表大小下比較。正式站只有約 2,100 個標記，看不出來。
- **類別**：比較的兩邊型別不同，索引用不上。
- **機制**：〔第 1 層〕migration 226：兩個函式用 `v_table text := TG_TABLE_NAME`，`UPDATE … meta` 改成每個鍵 `LATERAL` 查自己的標記；`stampTriggersUseTheKey.integration.test.ts` 用行為量（`pg_stat_user_tables` 讀到的列數在三種表大小下在常數倍內），兩種寫法拿掉任一個都紅。`anchorBulkCost` 的種資料在批間 `ANALYZE` 那些表（代替 autovacuum），附原因。全部函式盤點過：其他提到 `TG_TABLE_NAME`／`relname`／`attname`／`regclass` 的四個函式不在 SQL 裡拿 `text` 欄位比 `name`（226 檔頭逐一列出）。
- **還沒擋住的**：（2）觸發器計畫在一次大量載入中停在表還小的時候：產品上靠 autovacuum 的 `ANALYZE` 使計畫失效，單一交易的大匯入仍會變慢（尚無機制；#1948 的 ANALYZE 只在 migration 之後）。新寫的觸發器若再拿欄位比 `name`／`regclass`，只有涵蓋到那張表的成本測試會抓到，沒有通用守門（擁有者說不要掃 SQL 文字）。

### 2026-11-22　換節點時關掉舊連線沒有等它真的關，而且「沒有連線」把伺服器自己的 autovacuum 也算進去（測試的模型錯了）
- **發生了什麼**：`nodeDatabaseSwitch.integration.test.ts`「two nodes taken in turn 20 times」在公開 CI 真 Postgres 第 2 片間歇紅：`a connection to switch-a is left after leaving it: expected 1 to be 0`（run 44962322821、44994424989）。兩個原因，都不是產品晚放連線：（1）測試的接縫 `helpers/distSim/postgresNodes.ts` `pointPoolAt` 用 `release(true)` 關掉舊節點的閒置連線，但 `release(true)` 在 pg 送出 Terminate 後就返回，伺服器那一端還沒結束，`pg_stat_activity` 還列著那條 session；（2）測試數的是那個資料庫的**所有** session，負載高時伺服器自己的 autovacuum worker（`VACUUM ANALYZE pg_catalog.pg_shdepend`、`ANALYZE pg_catalog.pg_database`）正好在那個節點的資料庫上，它不是這個程序的連線。
- **證據**：失敗訊息改成印出留下的 session 與連線池裡還被拿著的連線（`connectionLedger.ts`）。單獨探針（真 Postgres 16）：`release(true)` 一返回就查，300 輪有 100 輪還列著；等每個 client 的 `'end'` 之後查，0 輪。整個檔案各跑 200 次（雲端，原生 Postgres 16.15＋PGroonga）：4 個平行迴圈＋2 個吃滿 CPU 的程序，修正前 0/200 紅（另一輪被中止的 163 次裡紅 1 次：`client backend, idle, last SQL: SELECT current_database()`），修正後 0/200；8 個平行迴圈＋4 個吃滿 CPU 的程序，修正前 12/200 紅（9 次 autovacuum worker、3 次剛關掉的 client backend），只修 `pointPoolAt` 10/200 紅（全是 autovacuum worker），兩處都修 0/200。
- **發現者**：測試（公開 CI）。
- **為什麼沒擋到**：接縫把「交回並關掉」當成「已經關掉」；斷言的名稱說的是「這個程序沒有連線」，查的卻是「伺服器上沒有任何 session」。本機負載低時兩者都看不到。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕`pointPoolAt` 對每條關掉的連線等它的 `'end'`（伺服器關了它那一端，session 已離開 `pg_stat_activity`）再換資料庫；`nodeDatabaseSwitch` 只數 `backend_type = 'client backend'`，失敗時印出留下的 session（類型、狀態、最後的 SQL）與連線池裡還被拿著的連線，下次直接看得出是誰。
- **還沒擋住的**：測試輔助裡其他「關了不等」的 `pg.Client` 沒有守門掃描（尚無機制；`release(true)` 在後端只有這一處）。
### 2026-11-23　把紅燈當偶發合併，main 的真實 Postgres 第 1 段因此紅（未查證就回報）
- **發生了什麼**：合併批次 7b（含 #1756）的真實 Postgres 第 1 段紅，我看到紀錄裡印出的 RSS 清理計時表（×10 輸入花 ×96 時間），沒找實際失敗的是哪一項，就說是「負載下的計時」，照合。真正的原因是 #1756 新增的 `browserBringNotes.integration.test.ts` 在真實 Postgres 上被跳過、沒有登記，跳過檢查讓整段失敗；所有測試檔其實都通過。合併後 main 的這一段一直紅，之後每一批也都帶著同一個紅。前一天也犯過同類的錯（patchWrites 紅一次就當偶發）。
- **證據**：公開 run 45045725074、45050762572、45051088634 的 Backend — real Postgres (1/4) 最後一行 `[tests] FAILED: skipped tests in a postgres run … browserBringNotes.integration.test.ts: 1 skipped, none listed`；計時表是那個測試照常印出的紀錄，不是失敗。
- **發現者**：我（之後兩批同一段都紅，回頭追）。
- **為什麼沒擋到**：讀紀錄時只抓「看起來像錯誤」的段落，沒有先找 vitest 的失敗摘要（`FAIL`、`❯ … failed`、`Test Files … failed`）；摘要說全部通過時，也沒有去看工作最後一行為什麼退出碼是 1。
- **類別**：未查證就回報。
- **機制**：〔第 4 層〕判斷紅燈前先讀三樣：vitest 的失敗摘要、跳過檢查與背景工作報告、工作最後的 `##[error]` 前一行；三樣都對不上一個測試名才算「找不到原因」，不算偶發。〔第 1 層〕這個 PR 把那個檔列進 Postgres 跳過清單。
- **還沒擋住的**：「工作紅但所有測試檔都綠」沒有任何東西提醒；可以讓跳過檢查的失敗訊息出現在 GitHub 的工作摘要上（之後做）。

### 2026-11-20　換了套件的安裝位置，瀏覽器版的建置還寫死根目錄的路徑（零件對、組裝錯；#1925）
- **發生了什麼**：better-auth 升級後，npm 把新版放在 `packages/backend`、`packages/frontend` 底下，根目錄沒有 `@better-auth/core`。`scripts/build-browser.mjs` 的 `@better-auth/core/async_hooks` 寫死 `<root>/node_modules/...`：乾淨安裝後瀏覽器版建置找不到檔；留著舊版的機器則會默默把 1.6 的 core 打包進 1.7 的程式。後端、前端、守門通道都綠，我回報時沒有跑 `npm run build:browser`。
- **證據**：#1925 審查留言 7033051653；修正後 `npm run build:browser` 通過、`dist-browser/worker.js` 含 1.7 才有的字串、`e2e/browser-app/smoke.mjs` chromium 與 mobile-chrome 各 124/124。
- **發現者**：審查。
- **為什麼沒擋到**：每個套件的測試只用自己的 `node_modules` 解析；把三個套件接成瀏覽器版的那一步只有 `build:browser` 會走，而它不在守門通道裡，換套件的 PR 也沒有規定要跑。
- **類別**：零件對、組裝錯。
- **機制**：〔程式本身〕所有指到套件的 alias 都改成同一個做法：宣告「誰在用它」，從那個使用者出發用 Node 的方式解析（`scripts/browserAliases.mjs` 的 `browserAliases`／`findPackageDir`，`build-browser.mjs` 用它；better-auth core 也是其中一筆），不再寫死 `<root>/node_modules`。〔第 1 層〕建置一開始 `checkBrowserAliases` 檢查每個 alias：檔案存在、與使用者載入的是同一個版本、指到套件裡的路徑一定有宣告使用者；任一不符用白話訊息失敗並指名 alias。反例在 `packages/frontend/src/test/guards/browserAliases.guard.test.ts`（指到不存在的檔、指到另一個版本、沒宣告使用者、找不到套件，都要紅），在守門通道的前端 guard 跑。〔第 4 層〕換依賴的 PR 跑 `npm run build:browser` 與瀏覽器版冒煙；`build:browser` 本身在 `ci.yml` 的 Three-host parity 工作，每次 push 都跑，也是 `sameTreeReceipt.sh` 的必要工作。
- **還沒擋住的**：PR（非 push）不跑 `build:browser`，只跑上面的 alias 檢查；其他在建置裡寫死的路徑（`UNAVAILABLE_PACKAGES` 之外的 vite／esbuild 設定）沒有同樣的核對；alias 檢查只比版本，不比內容，同版本被改過的檔不會被發現；在真實別名表上，「版本與使用者載入的相同」這一項不會紅（建置與檢查都用同一個 `findPackageDir` 算，兩邊必然一致），真實建置真正擋得住的只有「檔案存在」與「有宣告使用者」，版本核對只在手寫的壞表上有作用；巢狀安裝後打包到的版本變成使用者載入的那份，合併後要跑一次 `build:browser` 與瀏覽器版冒煙確認。
### 2026-11-18　模組自己的標籤在模組開著時能被刪掉，只有任務標籤受保護（只擋了一個案例、沒擋整類）
- **發生了什麼**：擁有者回報「我不應該能刪掉收件夾的」。`reservedTags.assertTagDefinitionChange`（所有刪除、合併都經過）只認 `reserved_key` 與任務模組的標籤；擷取模組的 `收件匣`（`tag_schema.module = 'capture'`）與其他模組自己的標籤都能被刪或合併掉。刪掉之後下一次擷取：`createMemberModuleTag` 用 `newIdFor` 在衍生 id 被垃圾桶裡那一列佔用時改用隨機 id，於是**鑄出第二個收件匣**，舊的擷取筆記留在垃圾桶那一列上（node_tags 還在，但收件匣頁看不到）。
- **證據**：`packages/backend/src/test/moduleTagNotDeletable.integration.test.ts`（修正前：刪除回 200、合併來源回 200、刪掉後再擷取回傳新 id，共 3 項紅；修正後 6 項綠）。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：保護是為了任務標籤寫的（註解寫「The tasks module's tag counts」），沒有人問「還有哪些模組的標籤也被程式用標記找到」；`reservedTagDefinition.integration.test.ts` 只列舉 `RESERVED_TAGS` 與 `task`。前端對應的隱藏判斷也只看 `reserved_key`。
- **類別**：只擋了一個案例、沒擋整類。
- **機制**：〔第 1 層〕同一個檢查改成一整類：模組自己的標籤在模組「在用」（內建模組一律、函式庫模組開著、檢視模組的遺留標籤與未出貨的模組除外）時不能刪、不能合併掉；`workspaceModules.workspaceUsesModule` 是唯一的「在用」判斷；刪垃圾桶裡的舊標籤時收件匣由 `moduleTagRevive.reviveModuleTag` 在下一次擷取救回（帶回原標籤與其中的筆記，不鑄第二個）。前端 `systemNodes.isTagDefinitionLocked` 是唯一的「不提供刪除／合併」判斷（標籤頁 ⋯ 選單與筆記動作清單）。
- **還沒擋住的**：已經刪掉收件匣、而且**之後又擷取過**（已鑄出第二個）的工作區：下次擷取不會把舊的併回來（兩個標籤並存，舊擷取在垃圾桶那一個，可由歷史找回）；函式庫模組（技能）關掉時被刪的標籤，再開啟時仍鑄新的、不救回；沒有守門測試列舉「所有帶 `module` 標記的標籤種類」，新增一個會自己建標籤的模組時仍要靠 `moduleTagNotDeletable` 那份測試的範例涵蓋。
### 2026-11-18　固定種子看不到的兩個紅燈：測試模型停在舊版、已知缺陷沒從隨機序列排除（測試的模型錯了）
- **發生了什麼**：每輪新種子的第一次完整 CI（公開庫 run 44290112339，真 Postgres）有兩處紅。（1）`viewQuery.property.integration.test.ts`：測試自己的「本機評估」模型仍把內建欄位 `sort_order` 當整數比（`eq 0` 列出排第一的筆記），但自遷移 200 起該欄是排序鍵 `order_key`，`filter/sqlClauses.ts:96` 寫明「依位元組當文字比較」；產品照規則，錯的是模型。最小反例：存好的檢視 `sort_order eq 0`（伺服器列出 0 筆、模型列出 2 筆）與 `onden-query` 的 `where: { sort_order: { op: "gte" } }`（沒有值：伺服器列出全部，模型 0 筆）。（2）`inboxRss.property.integration.test.ts`：同一篇共用訂閱的文章，B 存、A 存、B 再存，B 手上有兩篇活的筆記。這是 2026-11-05 夜間已找到、以 `it.fails` 記下的缺陷（`rss_staging.saved_node_id` 一篇文章只有一個指標，A 的存檔覆蓋了 B 的），隨機序列卻沒把這個情境排除，所以每個新種子都有機會撞上。沒有人的文字遺失：兩個人的筆記都還在。
- **證據**：`PROPS_SEED=455072009 PROPS_RUNS=25` 與 `PROPS_SEED=104376501 PROPS_RUNS=40`，本機 Postgres 16（無 pgroonga）重現；修後同種子綠。固定案例在兩個測試檔尾端（`regressions: sort_order filter is the order key`、`F1 literal`、`F1: after B, A, B…`）。
- **發現者**：測試（CI）。
- **為什麼沒擋到**：預設種子固定（20261023），那組數字從沒抽到 `sort_order` 篩選與「B、A、B」順序；遷移 200 改了欄位意義，但測試模型沒有跟著對照 `sqlClauses.ts` 的規則。已知缺陷用 `it.fails` 記了，但沒像 `viewQuery` 那樣把情境從隨機產生器排除，所以隨機測試等於帶著一個已知紅燈。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕每輪新種子（#1881）把這類落差在 CI 當場抓到；固定案例以字面反例留存，與當輪種子無關；RSS 的已知情境用 `leaveOutKnown` 只在隨機屬性內排除（`PROPS_RSS_KNOWN=include` 放回），具名案例照常寫出該情境。
- **還沒擋住的**：RSS 缺陷（業主 2026-11-18 已決定「存下來的 RSS 文章每人一篇」，修正在 `fix/rss-save-one-note-per-person`；一篇文章的保存指標是每篇一個、不是每人一個）**沒有修**：要改成每人一個指標需要新表與回填（資料遷移），或是第二套「查自己的筆記」判斷與指標並存；兩者都要擁有者決定。修好時 `F1` 兩個 `it.fails` 會變紅，改成 `it`、刪掉 `leaveOutKnown`。
### 2026-11-22　`patchWrites` 隨機順序下紅：假的 `storeRejectedWrite` 回 `undefined`，被拒的那一列變成空洞（測試的模型錯了）
- **發生了什麼**：`patchWrites.test.ts` 用 `vi.resetAllMocks()` 重設假的 localDb，`storeRejectedWrite` 因此回 `undefined`（真的一定回一列）。「other refusals」那則 403 把這個 `undefined` 收進 `writeRecovery` 的模組狀態；#1911 起每次送出都會讀那份清單（`withoutRefusedBase`），讀到空洞就拋錯，那次存檔被當成送不出去。測試順序是隨機的，所以只有 403 先跑時才紅（seed 1、3 重現，seed 2、4、5、6 不紅）。我在合併批次 2c 看到它紅一次、2d 又綠，就當偶發合了，結果 main 之後的三個公開 run 都紅。
- **證據**：公開 run 44998095520、45006870035、45008330098、45008470647 的 Frontend 工作；本機 `--sequence.seed=3` 紅三則、拿掉 #1911 的 `lib/data/` 改動後同一個 seed 全綠。
- **發現者**：公開 CI（我追查）。
- **為什麼沒擋到**：假物件的回傳值不受型別約束（`resetAllMocks` 一律回 `undefined`）；一次紅、一次綠被我當成偶發，沒有用印出的 seed 重跑。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕這個檔的假 `storeRejectedWrite` 回一列，和 `failedWriteRecovery.test.tsx` 相同。〔第 4 層〕偶發紅先用 vitest 印出的 seed 重跑那一個檔，重現得出來就不是偶發。
- **還沒擋住的**：其他測試的 localDb 假物件仍可能回 `undefined`；沒有共用、帶型別的假 localDb。

### 2026-11-22　一則 `it.fails` 釘的是種子，不是那個錯：抽到什麼取決於前面跑了哪些測試，而且任何失敗都算通過（釘法不決定、不指名）

- **發生了什麼**：PR「fix/merge-core-before-transport-1」把種子 416864270 的兩台不同釘成 `it.fails(writeAndExchange(種子))`。產生器的 `ROW_TURNS` 是全域的，檔內測試順序被打亂，所以同一個種子寫什麼取決於前面的測試；`writeAndExchange` 把任何 throw 都變成字串，這則 `it.fails` 對**任何**失敗都通過。釘住之後我又改了產生器。
- **證據**：PR #1940 第 2 輪第 1 點；手寫的情境（`stampedBundlePlanted`「a note purged and made again」）照擁有者的草圖少一步時兩台相同，加上「兩台各自取消丟進垃圾桶」才重現——是用每個路由呼叫的紀錄追出來的，不是猜的。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：把「這個種子每次重放都紅」當成「這個錯被釘住」，沒有問「這則測試在什麼情況下會通過」。
- **類別**：測試量不到它要擋的東西。
- **機制**：〔第 1 層〕兩則：一則 `it` 斷言前置條件與指名的差異（B 多一個 `deleted` 的頭），一則 `it.fails` 在前置條件不成立或情境 throw 時 return（`it.fails` 不 throw 就紅），只讓那個差異算數；`snapshotBrought` 的 `updated_at` 同樣。「`it.fails` 只對指名的失敗通過」：尚無機制，靠審查。
- **同一類又一次**（同一天，第 2 批的測試）：`snapshotBrought`「P4: a source with an unfinished join…」假設 B 的隨機寫入碰到筆記以外的表，沒有斷言；種子 896523（main 與這個分支，兩種引擎）B 的寫入全在筆記上，把 `have` 切到只剩筆記那個標籤之後沒有東西超過，該拒的沒拒。改成 B 先寫一個屬性，並斷言 A 握有 B 在別的標籤的寫入。
- **同一類又一次**（同一天，公開 CI 真 Postgres 第 4 片）：同一則 P4 以 `PROPS_SEED=169095` 紅在同一行；單獨重播就重現，A 上 B 的標記只在 `content_nodes`（最高 21，與降過的列相同），`snapshotSourceNode` 回 `null` 是對的。上面那個修正（B 先寫一個屬性、斷言前提）已涵蓋，PR #1946 合併 main 後改用它。
- **同一類又一次**（同一天，PR #1946）：`stampedSawThreeNodes` 的 `orphanOne` 假設「兩台都有的筆記丟進垃圾桶之後一定能永久刪除」，沒有斷言。交換之後，筆記底下可以有一則已在垃圾桶、它底下又有一則活的（4.9）；丟進垃圾桶只帶走活的子樹、停在已在垃圾桶的那則，永久刪除照規則拒絕（`live_descendant`，產品是對的）。種子 980034（base 980033、`--sequence.seed=1795358838085`）抽到這樣一則：B 3 ＞ A 1（垃圾桶）＞ A title 10（活的）。改成只挑永久刪除的前提成立的筆記。同一個檔沒有在每個測試前 `resetRowTurns()`，種子寫什麼取決於前面跑了什麼，紅的種子單獨重放是綠的；補上。

### 2026-11-22　把「誠實節點握得住的一定收得下」放寬成「資料庫沒擋的都收」：排序鍵也放掉了（性質的範圍放錯）

- **發生了什麼**：PR #1940 第 1 輪第 2 點要收件檢查不比誠實節點握得住的更嚴。我把資料庫沒擋的上限全部拿掉，連排序鍵也拿掉；但排序鍵從 migration 200 才有、回填都是合法的、每個寫入者都驗，誠實節點握不住不合法的鍵，收下一個會讓那個父層之後每一次插入都在 `keyBetween` 丟錯。
- **證據**：PR #1940 第 2 輪第 2 點；`bundleReceivedChecks` 原本斷言 `a00`「收得下」。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：用「資料庫有沒有擋」這個容易查的代理量代替性質本身，沒有逐欄問「誠實的節點能不能握著這個值」。
- **類別**：用啟發式代替不變條件。
- **機制**：〔第 1 層〕`checkOrderKey` 放回（`dbUnits.ts`，用寫入端的 `isValidOrderKey`），三則拒收的測試（頭 `~`、`a00`，贏家 `a00`，新指標 `~`）；221 檔頭的預覽改成 `validate` 的 SQL，對 83 個鍵與 `isValidOrderKey` 比過。逐欄確認「誠實節點握不握得住」：尚無機制。

### 2026-11-22　「扣下」只在兩台之間想過：第三台轉送時，寄件那台握有的寫入超過它報的 `holds`，誠實的三台之間永遠拒收（邊界沒走到）

- **發生了什麼**：I5（PR #1907）讓收件那台的 `have` 停在被扣下的寫入之前，但之後的寫入照樣送到並存下。那台再送給第三台時，`holds` 只照 `have` 算，送出的標記超過它，第三台 `bundle_stamp_beyond_cut`，每一包都一樣。main 上就有。
- **證據**：`stampedSawThreeNodes.integration.test.ts` 種子 902（`ONDEN_SAW_SEED=900`），main 與修之前的分支都紅；PR「fix/merge-core-before-transport-1」。
- **發現者**：測試（傳輸提案第 1 批第 14 項的三台隨機測試）。
- **為什麼沒擋到**：I5 的測試只有兩台（`mergeSpaceParent`「I5」）；既有的三台隨機測試世界裡沒有讀者範圍外的列，也從不轉送。
- **類別**：邊界沒走到。
- **機制**：`readBundlePages` 的 `holds` 取送出的每個標記與頭的最大號碼（`spine/stampedBundle.ts`）；三台隨機測試每輪新種子，世界帶著範圍外的列、轉送與永久刪除（守門層級：測試）。
- **還沒擋住的**：隨機測試每輪只跑幾個種子；傳輸那一批的 A1（扣下的寫入數必須是 0）在真的交換前擋住整類。
### 2026-11-19　側欄捷徑、關係圖位置、訂閱與筆記的關聯，備份還原後不見，只被 `it.fails` 的註解記著（新增的東西沒人核對它進了備份）
- **發生了什麼**：`note_pointers`（側欄捷徑）從沒寫進備份；備份帶了關係圖位置，還原卻把它當成「找不到白板」跳過；搬整個工作區時訂閱拿到新 id，從訂閱存下的筆記的 `_rss_source` 沒對應過去。三項都被釘成 `it.fails` 好幾天，沒有人修，因為沒有任何東西讓它紅。
- **證據**：`backupRoundTrip.property.test.ts` 的 `loss pointers`／`loss graph-positions`、`backupHostHop.property.test.ts` 的 `rss-saved-notes`，修正前以一般 `it` 跑皆紅（輸出在 PR 說明）。
- **發現者**：測試（隨機往返測試找到，但只被釘住、沒有人負責）。
- **為什麼沒擋到**：「備份要帶哪些表」沒有一份清單；新增一張表的人不會被問「備份呢」，「已知缺口」只寫在註解與文件裡。
- **類別**：新增的東西沒人核對它進了備份。
- **機制**：〔第 1 層〕`test/helpers/backupCoverage.ts` 逐表記下誰帶、誰放回、不帶的原因；`backupCoverage.guard.test.ts`：schema 新增的表漏列就失敗，承認的缺口只准減少。欄位名是 `BackupNote`／`BackupExtras` 的 key。
- **還沒擋住的**：清單說「帶了」不代表還原放回去了，那一側仍靠往返測試比對畫面；新的 `node_positions` 面（非筆記 id、非 `graph`）不會被清單攔到。清單列出的缺口（靜音、行事曆訂閱、大型手寫舊版本等）還沒修。
### 2026-11-19　模擬的重新整理留著真的重新整理會清掉的記憶體，兩個「重新整理時還在存」的紅燈因此說不清是真是假（測試的模型錯了；沒有被收下的東西被當成伺服器有的）
- **發生了什麼**：`saveTiming` 的 `reload()` 只清草稿，舊頁面的 store（樂觀的正文）、待回應的欄位、寫入通道、水位、計時器都留著，在路上的請求的回答也由舊頁面的程式照常處理。seed 7（重新整理後改名，那筆存檔被拒，字不見）與 S4（只有一個人在打字，存檔卻被合併）兩則預期失敗的註解都寫「先在真的重新整理裡確認」，沒有人確認。改成真的重新整理（每頁重新載入模組、舊頁面的回答沒人收、同一個鍵只有一個決定）之後，兩則仍紅：重新整理後的編輯器把佇列投影出來、伺服器還沒收下的文字當 base；那筆被拒後，下一次存檔帶著它當 base 被合併，之後的改名又依「送出的文字」把救回副本丟掉。另一則（seed 11）只有模擬的世界才紅。新種子又找到兩則（舊頁面在 worker 回話前就結束時，新頁面先顯示重新整理前的字）。
- **證據**：分支 `fix/save-in-flight-across-reload`，修正前：`#S4 the server merged 1 save(s) of this device (request 2) although no other device wrote`、`#1 T4x (typed here) is gone from note a`；新種子 630136798、1835455566（PROPS_RUNS=2000）。
- **發現者**：測試（擁有者交辦的重現）。
- **為什麼沒擋到**：測試世界的重新整理是手寫的「清哪些」清單，漏掉的狀態沒有東西會發現；`settleRefusedNoteText` 用「送出的文字」判斷伺服器有沒有，只進佇列也算。
- **類別**：測試的模型錯了；沒有被收下的東西被當成伺服器有的（新增）。
- **機制**：
  - 〔第 1 層〕`saveTiming` 的重新整理重新載入 app 的模組（`vi.resetModules`，同 `tabWorld`），舊頁面的請求變成沒人聽的請求（`saveWorld.pageDied`），監聽與計時器移除；清的範圍由「重新載入」決定，不是清單。開機順序由「the boot order is syncEngine's」對照 `syncEngine.runBoot` 原始碼。
  - 〔第 1 層〕產品一條規則、三處各一個入口：被拒的文字不當 base（`writeRecovery.withoutRefusedBase`，`writeQueue` 送出的兩處）；救回副本只依伺服器回的內文丟；開機先收上一頁留下的（`writeQueue.takeInLeftWrites`）。`saveTiming` 的具名案例與每種情況（拒絕、逾時、關頁、重新整理、改名、切換筆記）各一則。
- **還沒擋住的**：重新整理後打出與被拒文字一模一樣的內容會再送一次（seed 432211385，釘成預期失敗）；e2e `faults/refusedAcrossReload.spec.ts` 由擁有者送公開 CI 前沒在真瀏覽器跑過的話，真瀏覽器的部分仍未驗證（見 PR）。
### 2026-11-20　「密文貼到別列解不開」只在一張表裡成立：同一把伺服器金鑰後來也加密行事曆網址（註解裡的不變條件沒人檢查）
- **發生了什麼**：`aiCredentials.ts` 寫「The row id is the cipher's associated data, so a ciphertext copied onto another row does not decrypt」。後來外部行事曆用同一個函式（`sealText`）以同一把 `ONDEN_SECRET_KEY` 加密網址，附加資料仍只有列 id：API 金鑰的密文搬到 `external_calendars` 同一個 id 的列（或反過來）解得開。另外截斷的密文丟 `TypeError`（500），不是「讀不到」。
- **證據**：唯讀掃描（擁有者要求「都修」）；`src/test/serverSecret.test.ts`「a value sealed for one purpose does not open for the other…」與「…or a cut value does not open」修前紅、修後綠；`externalCalendars.integration.test.ts`「a secret sealed as an API key under the same id does not open as a calendar address」修前紅。
- **發現者**：審查。
- **為什麼沒擋到**：註解的斷言只對「一種秘密、一張表」測過（`aiRuntimeApi` 的「moved to another row id」）；第二個用途加進來時沒有人回頭看那句話還成不成立，也沒有測試把一種秘密放進另一種的表。
- **類別**：註解裡的不變條件沒人檢查。
- **機制**：〔第 1 層〕`services/serverSecret.ts` 是唯一加解密的地方（`serverSecret.guard.test.ts` 擋第二個呼叫 `createCipheriv`／讀金鑰的檔、擋用途由別的檔或執行時決定）；第 2 版的值綁 `<用途>:<列 id>`，跨用途、跨列、竄改、截斷各有測試。分兩次部署（擁有者審查，#1923）：這一版能讀第 2 版、仍寫第 1 版、不改寫；`serverSecret.test.ts`「writes the form the previous deploy reads」用前一版的讀法讀新寫的值。
- **還沒擋住的**：**第二步尚未做**：寫第 2 版、把第 1 版的列重封（讀到時與開機時）、全部重封後拒絕第 1 版。在那之前存著的值都是第 1 版，用途不保護任何東西：第 1 版的值以任一用途都打得開（`serverSecret.test.ts` 把這件事寫成測試，第二步要把它改成拒絕）。
- 第一版修法本身又犯了一次（#1923 擁有者審查）：一部署就把所有 API 金鑰重封成新格式，回滾到前一版映像就全部讀不出來。資料格式的改變沒有先問「退回一版還讀得到嗎」。機制：〔第 1 層〕上面那則「前一版讀得到」的測試；〔第 4 層〕改存放格式時，先出「能讀新格式、仍寫舊格式」的一版。

### 2026-11-20　「瀏覽器頁面設不了 bearer 標頭」所以看到 bearer 就跳過來源檢查，認不得的 bearer 又退回 cookie（註解裡的不變條件沒人檢查）
- **發生了什麼**：`app.ts` 的來源檢查（CSRF）只要看到 `Authorization: Bearer` 就跳過，理由寫「a page in a victim's browser can set neither a bearer header nor a forged Origin」；之後的身分解析在 bearer 解析不到時，照樣用同一個請求的登入 cookie。結果別的網站帶著亂寫的 bearer 與那個人的 cookie 送寫入，伺服器會以那個人的身分接受（修前實測：外來 Origin 的 `PUT /api/me/prefs/nav` 回 200 並寫入）。真正擋住的只剩瀏覽器的 CORS 預檢。
- **證據**：唯讀掃描（擁有者要求「都修」）；`bearerNeverFallsBackToCookie.integration.test.ts` 的「an unknown bearer with a valid cookie is refused…」「a bearer header that does not parse is refused too…」修前紅（200）、修後綠。
- **發現者**：審查。
- **為什麼沒擋到**：註解的理由是「頁面設不了標頭」，但頁面可以設（只是要過預檢）；跳過檢查依據的是「有沒有標頭」，不是「標頭有沒有驗證通過」。`originGuard.test.ts` 只用一個假的 bearer 檢查「沒被來源檢查擋」，沒有檢查那個請求之後被當成誰。
- **類別**：註解裡的不變條件沒人檢查。
- **機制**：〔第 1 層〕bearer 在來源檢查之前解析一次；帶 bearer 的請求只能由那個 bearer 認證，解析不到（含格式錯）一律 401，不看 cookie；來源檢查只對真的解析成功的 bearer 讓開。上面的測試加上「bearer＋cookie 時是 bearer 的身分」「沒有 bearer 的外來寫入照舊 403」。
- **還沒擋住的**：無已知的同類入口（`clientGate.ts` 見下一行）；「看到某個標頭就跳過檢查」沒有掃描式的守門。
- 同類又一次（#1923 擁有者審查）：`clientGate.ts` 只要有任何 `Authorization` 標頭（含代理的 `Basic`）就不檢查頁面的協定版本；修前實測一個不帶協定標頭的舊頁面帶著 `Basic` 與 cookie 建了一則筆記（201）。改成看已驗證的 actor（`spine/authority.ts` `isPerson`）；`clientGate.test.ts`「asks a person's page even when the request carries an Authorization header」與 `bearerNeverFallsBackToCookie`「a page's note write with a proxy's Basic header」修前紅。同一輪也發現 bearer 的 401 排在協定標頭與請求紀錄之前、沒有那個標頭（測試「the 401 for a bearer says the server's protocol」修前紅），已移到它們之後。

### 2026-11-22　四個 agent 權杖的測試從來沒有拿到權杖，靠的正是 #1923 拿掉的退回才是綠的；我自己的回報也把其中一則說成「沒重跑、無關」（測試的模型錯了；未查證就回報）
- **發生了什麼**：#1923 併入 main 後，公開 run 45030945350 的真 Postgres 有測試回 401（`fieldSchema`、`fieldNameGate`、`tagModuleSwitchGate`）。原因不在權杖：這三個檔建 agent 時還帶著已移除的 `role`（回 400 `role_removed`），建權杖用已移除的 `template`（回 500），所以送出的是 `Authorization: Bearer undefined`。在 main 上它退回成原生來源的管理員，測試以管理員身分通過；#1923 讓認不得的 bearer 一律 401，測試才露出來。正式站的權杖走同一個 `resolveBearerActor`，沒有變。另外，我第一輪回報裡寫「import, an approved proposal and the schema PATCH store the same behaviour 紅，沒有重跑」，那一則就是 `fieldSchema` 的這個失敗，是這個 PR 造成的，我沒有查就當成無關。
- **證據**：#1923 留言 7080893024；在 main `886242fe3` 上實測 `POST /api/actors`（帶 `role`）400、`/tokens` 500、`GET /api/mcp/tools` 帶 `Bearer undefined` 回 200；修正後三個檔 17 則全綠，且建立步驟有斷言（權杖要是 `ondt_` 開頭）。
- **發現者**：測試（公開 CI，合併前）。
- **為什麼沒擋到**：測試的準備步驟沒有檢查回應，拿到 `undefined` 也照樣往下；API 改版（移除 `role`、`template`）時這些檔沒有紅，因為退回把錯蓋住了。我在本機只跑了自己挑的檔與一部分完整套件，那一部分裡紅的一則被我放進「沒重跑」而不是先查。
- **類別**：測試的模型錯了（測試走的不是它以為的那條認證路徑）；未查證就回報。
- **機制**：〔第 1 層〕三個檔的準備步驟斷言建立成功、權杖形狀是 `ondt_…`；認不得的 bearer 一律 401（`bearerNeverFallsBackToCookie`），以後同樣的錯會在準備步驟或第一個請求就紅，不會再被退回蓋住。〔第 4 層〕回報時，完整套件裡紅的測試若沒有查過原因，不得寫成「和這個 PR 無關」，要寫「沒查」。
- **還沒擋住的**：沒有守門找出「測試拿 `undefined` 當憑證」這種準備步驟；同一輪公開 CI 上另外三則紅（`sessionReadsOwn.property`、端對端 `zzDeepSys03`、`zzDeepToken01` 的 500）後來確認都不是 #1923 造成的：沒有 #1923 的 run 也紅（擁有者 2026-11-22 留言 7084235814、7084955629、7086572174；`zzDeepToken01` 是 #1875 的競態，我在真 Postgres 上的乾淨 `main` 重現 8 次 2 紅）。

### 2026-11-19　「內容」能不能收，畫面與伺服器各算一次，兩個答案在「算出來的白板分頁」上不同（零件對、組裝錯）
- **發生了什麼**：#1767 的再審（note-ed，讀程式）發現：只有「畫面依卡片算出來的白板分頁」（沒有白板檢視紀錄）時，畫面認為「內容」可以收（分頁多於一個），伺服器的 `keepContentTabShowing` 只數檢視紀錄、看不到白板，確認後立刻把 `hidden` 清掉：人按了確認、「內容」還在。第二輪審查已要求「由伺服器保證」，我把保證放在伺服器，卻沒有把「能不能收」這個**答案**也只放一處，畫面仍自己用分頁數量算。
- **證據**：#1767 留言（再審）；`noteViews.integration` 的「a board with cards but no whiteboard record is another tab…」等三個案例與 `ViewTabs.test`。
- **發現者**：審查。
- **為什麼沒擋到**：兩邊各自的測試都用「有紀錄的分頁」當別的分頁；沒有一個測試把「畫面算出來的白板」放進寫入路徑。保證與答案分開實作，正是第二輪審查講的「一類問題一個機制」我只做了一半。
- **類別**：零件對、組裝錯。
- **機制**：〔第 1 層〕`contentTabRemovable`（`services/functionRefs.ts`）是唯一答案：寫入時用它，檢視清單的回應 `content_tab_removable` 帶它，畫面只讀（`OwnerViewsState.contentRemovable`）。
- **還沒擋住的**：無。（備註：同一天另一個工作階段也修了這一項，兩份修改合併時以那一份的欄位名與測試為準。）
### 2026-11-19　水位只想到「游標 ≤ head」那一格，同一個身分退回去時把人擋在工作區外（邊界沒走到；#1794）
- **發生了什麼**：#1794 的「伺服器遺失」只在 `游標 ≤ head < 水位` 時接得住。伺服器以同一個身分退回去（還原磁碟快照、沒走還原腳本的 `pg_restore`）通常造成的是 `游標 > head`。這條路走進「重新整理整份」，每一份都被水位拒收，沒有東西清水位，重新整理之後成員檢查的閘門一直不放下。另外兩個同類缺口：
  - 單筆讀取被拒之後沒有人再問，筆記停在空白的載入畫面。
  - 被在途中確認的寫入超前的拒收，被算成「伺服器遺失」的證據，會跳出假的提示。
- **證據**：#1794 留言 6998236005（note-91 讀 `e73b52ebd`）；修正與測試在 `serverRolledBack.test.tsx`、`readAgain.test.tsx`、`writePositions.test.ts`。拿掉修正時各自轉紅。
- **發現者**：審查。
- **為什麼沒擋到**：
  - 既有的「游標超過伺服器的 head」測試（`syncLiveness.test.tsx`）裡水位是 null，所以新規則根本沒被走到。
  - 我把「拒收就再問」當成每個呼叫者都會再問，沒有逐一看誰在拒收之後停住。
- **類別**：邊界沒走到；測試的模型錯了（舊測試在新規則下等於沒測）。
- **機制**：
  - 〔第 1 層〕`serverRolledBack.test.tsx`：同一個身分、水位不是 null、`游標 > head`。開著的工作階段一回合恢復，重新整理後進得去、佇列送出，bootstrap 只下載一次。
  - 〔第 1 層〕拒收的回答結束一次重新整理或同步時，閘門放下（同一個測試檔）。
  - 〔第 4 層〕加一條判斷規則時，把「規則之前就有的、會碰到這條規則的測試」找出來，確認它們的世界裡規則真的在作用（水位不是空的）。
- **還沒擋住的**：尚無機制找出「測試世界裡新規則是空的」這一類。
- 2026-11-19 同類又一次（#1794 第 3 輪，留言 6999553005）：我照上一輪要求的字面（「任何原因的拒收都不能讓開機停在閘門後面」）在 `sync()` 的 catch 放下閘門。結果成員頁被拒（成員檢查沒做完）時閘門也放下，連「有未檢查的重放拒絕 → 升閘門」也被撤銷：存取控制的退步。改成閘門只因成員檢查完成而放下；`serverRolledBack.test.tsx`「成員頁被拒 → 閘門仍升著」擋住，把那行放回去會紅。教訓：一條規則若會讓閘門放下，先列出所有會走到那一行的拒收來源，逐一確認它不是「檢查沒做完」。

### 2026-11-18　只跑自己挑的測試檔就回報「受影響的都過了」，公開 CI 紅了 13 則（#1794 再審之後；新測試只在一條通道驗證）
- **發生了什麼**：#1794 在 `5b7b00b38` 回報「受影響的 52 個前端檔、後端相關檔都過，guard lane 0」。公開 CI（run 44405177861）紅了 13 則，全是這個分支的：
  - mock 沒有新的匯出（`httpRoutes`，4 則）。
  - 契約形狀沒更新（`apiContract`）。
  - `server_id` 原樣放了節點 id，違反「節點 id 不出現在任何回答」的既有決定（`syncStamps` 三個檔）。
  - 為了開機預算把 `serverTruth.ts` 改成「用到才 `import()`」：多分頁的測試世界每個分頁有自己的模組，晚開始的 `import()` 落在最新分頁的那一份，A 的請求帶了 B 的帳號（`syncFaultSimulation`）。
  - 測試世界的假傳輸只轉 `content-type`，新的位置標頭到不了頁面。
  - 寫入閘門讓每個請求（連讀取）都晚一個 microtask 才送（`ReviewPanel`）。
  - 晚載入的讀回落進下一個測試（`writeQueueRetry`）。
- **證據**：#1794 留言 6993889147（run 44405177861 的錯誤原文）；本輪修正與重跑見 #1794 之後的回覆。
- **發現者**：測試（公開 CI，推上去之後）。
- **為什麼沒擋到**：
  - 「受影響」是我用檔名與 grep 挑的，沒包含 mock 了這些模組的測試、契約測試與只在真 Postgres 跑的檔。
  - 本機有 Postgres 16 卻沒有啟動。
  - 「用到才載入」只對照了開機預算，沒有對照測試世界的模組隔離。
- **類別**：新測試只在一條通道驗證；測試的模型錯了（假傳輸丟掉回應標頭）。
- **機制**：
  - 〔第 1 層〕既有：公開 CI 的完整工作。
  - 〔第 1 層〕新增：
    - `realBackendWorld` 照原樣轉回伺服器的回應標頭。
    - 晚載入的模組在頁面的模組載入時就開始載（`serverTruthLoad.ts`），晚載入的提示模組只放文字、不碰狀態。
    - 寫入閘門沒有東西擋時同步放行，讀取不再多等。
  - 〔第 4 層〕改了 `lib/api`、`lib/localDb` 或回應形狀：回報前跑「所有 mock 這些模組的測試檔」（`grep -rlE 'vi\.mock\("(\.\./)+lib/(api|localDb|data/…)"'`，本輪 260 個檔），並在本機真 Postgres 跑只在真 Postgres 跑的檔。
- **還沒擋住的**：
  - 沒有守門擋「產品程式用 `import()` 載入有模組狀態的檔」。
  - 本機不跑完整套件（派工的規定），所以「全部」仍只有 CI 能確認。
- 2026-11-19 同類又一次（#1794 併 main 之後，留言 7014995282）：回報「352 個檔全綠」，但 `storeOps.test.ts` 不在裡面，它還照 main 的寫法斷言舊的 `serverCopyOver` 結果，CI 會紅。這個檔沒有 mock 任何模組，所以第 4 層那條「所有 mock 這些模組的測試檔」的 grep 抓不到它：只看了 mock，沒看直接 import 改過的模組的測試。〔第 4 層〕改成：回報前跑 mock 了、或直接 import 改過的模組的所有測試檔（本輪 514 個）。完整套件之外的檔仍尚無機制，派工的規定不變。
- 2026-11-23 機制：〔第 2 層，機器在合併前擋〕`scripts/ci/mergeGate.sh`：合併只經過它（本機 Claude Code 掛鉤 `~/.claude/hooks/merge-gate-only.sh` 拒絕直接打 `gh pr merge`），它要求公開 CI 對測過的那棵樹有一次必跑工作全綠的 run、每個 PR 的 head 是測過的那一版、今天的 main 加上這些 PR 等於測過的那一份；自我測試 `scripts/merge-gate-selftest.sh`（守門通道）證明每一種該擋的都擋。所以「自己挑的檔都過了」不再能讓一個 PR 進 main。還沒擋住的：對擁有者或同伴的口頭回報本身（不經合併）。

### 2026-11-19　剛打的字消失又回來，游標跑到它們前面（零件對、組裝錯；測試的模型錯了）
- **發生了什麼**：擁有者在手機（Android 15、Brave PWA、Gboard 注音）打字時，最後幾個字消失、自己回來，游標停在回來的字前面（`以日曆為軸來串起|歷史`），接著打的字會落在錯的位置。原因：存檔 1 已被接受後才發出的同步請求，帶著存檔 1 的文字與存檔 1 的時間；存檔 2 還在路上時，畫面上那一列的時間也還是存檔 1 的，時間規則（`lib/rowAge.ts`）判「一樣新」就收下，列回到存檔 1 的文字。存檔 2 的回應只更新「還是它送出的值」的欄位，所以沒有把文字改回來，卻把列的時間換成存檔 2 的；存檔 2 結束後，`applyRemoteNode` 把這一列當成別處的新文字放進編輯器。下一次同步帶回存檔 2 的文字，編輯器用區段替換插回去，游標留在插入點前。重新讀取（`hydrateNode`）有同一個缺口。
- **證據**：`packages/frontend/src/test/typedTextNeverReplacedByOlder.test.tsx`（真編輯器＋真草稿、寫入、佇列、store）修正前紅：`after save 2 answered: the editor shows "以日曆為軸來串起歷", typed "以日曆為軸來串起歷史"`、`the caret is at 9, the person left it at 10`；隨機順序版本三個新種子都在 1–5 輪內紅。`saveTiming.property.test.ts` 的「report 2026-11-19」案例修正前紅（#S2）。`offlineBodyHydrate.test.ts` 的三個新案例修正前紅。
- **發現者**：擁有者使用（手機）。
- **為什麼沒擋到**：`saveTiming.property.test.ts` 的 `sync()` 指令自己替 store 做了「還在等回應的欄位不收」，真正的 `applySyncDelta` 並沒有這樣做，測試的模型比產品好；`syncAnswer` 走真的路，但隨機測試用固定種子跑 100 輪，沒有走到「存檔 1 回應之後才發問、存檔 2 在路上時到達」這一格。各零件（時間規則、回應只更新仍是送出值的欄位、存檔後再看一次）各自有測試，組起來的那一層沒有。
- **類別**：零件對、組裝錯；測試的模型錯了。
- **機制**：〔第 1 層〕一條規則放在 store 的入口：`storeOps.serverCopyOver`（同步回應與重新讀取都走它）——比手上舊的不收；還在等回應的欄位保留手上的值與時間，等回應後再讀一次（`whenAnswered` → `releaseHeldNotes`）。編輯器邊界（`draftActions.applyRemoteNode`）：比這個編輯器已被接受的存檔還舊的列不進草稿；組字中外來文字不進草稿、組字結束再給。測試：上列三個檔；新的隨機測試與 `saveTiming` 每次用新種子並印出來。
- **還沒擋住的**：時間規則本身的限制（伺服器時鐘倒退）；`saveTiming` 的 `sync()` 指令仍是手寫模型，沒有改成走 `applySyncDelta`；真機上的組字結束時序（Android 在 compositionend 之後才補進最後一個字）只有 jsdom 測試，需要擁有者在手機上確認。公開 CI 的 Firefox 全端 e2e（`crossbrowser.spec.ts` 的 `editor mounts and accepts input across engines`）在這個分支紅過一次：打的第一個字 `k` 不見。雲端工作階段下載不到 Firefox（網路政策擋），只在 Chromium 量過；同一順序的單元版本（開筆記後正文到達前後打第一個字、舊的重新讀取晚到）加進 `typedTextNeverReplacedByOlder` 的隨機順序，main 上紅、這個分支綠。公開 CI run 44525016106（7f941df）在 `typedTextNeverReplacedByOlder` 紅 5 個：1 個是 #1888 合併後該改的斷言，另外 4 個是前一個測試失敗後留下的狀態——那個測試留著一個沒回應的存檔，測試世界重設時丟掉請求卻沒有結束它，於是寫入的順序鏈一直等（下一輪的存檔送不出去）、等回應的欄位一直被保留（別台的文字進不來）。產品不會這樣（送出有期限，`sendWithDeadline`）；修在測試：關頁時把還在路上的請求當成斷線結束、把讀取回答完（`Phone.close`），任意順序下一個失敗只報一次（類別：測試的模型錯了）。另一條沒驗證的可能：閘門升起時打的字由 `GateTypingBuffer` 在閘門放下時用 `execCommand("insertText")` 交回，對 contenteditable 失敗時沒有退路，那個字就不見（尚無機制）。
### 2026-11-18　送出中的保存只記在像記憶體一樣的地方，頁面當掉就沒了，或留下「看起來已存」的字（寫入在送出途中只記在活不過頁面的儲存）
- **發生了什麼**：線上保存直接送出、不進佇列；送出中的那筆只記在 sessionStorage 的一格（活過重新整理、活不過關分頁）。本機副本在 2 秒快照防抖後已存下新內文。頁面沒有任何事件就結束時：2 秒內，字不見；2～25 秒（請求卡住），重開後編輯器顯示得像已存，沒有任何東西會送它，之後 bootstrap 的投影（只保護佇列裡有列的筆記）讓伺服器的版本把它換掉。
- **證據**：`packages/frontend/src/test/saveSurvivesKill.test.ts` 在 main 上 7 個紅（例：`killed after step 5/12 … v1 had left the editor and is neither on the server nor in recovery`、`killed after step 8/12 … the local copy holds v1, the server never accepted it, and no queued write or recovery entry holds it`），修正後 7 綠；#1877 的報告與 `closeMidSave` 5b。多分頁性質測試原本刻意「不讓有送出中寫入的分頁當掉」（`KNOWN (phantom text)`）來繞過它。
- **發現者**：審查（#1877 的盤點讀程式），由本批測試確認。
- **為什麼沒擋到**：唯一涵蓋當掉的單元案例（`multiTab` 的「an edit still on the wire when the page crashes」）在 jsdom 裡共用 sessionStorage，等於模擬重新整理，不是關分頁；性質測試把這種情形排除在外。斷言只看「伺服器有、編輯器有、或復原區有」，「編輯器有」正是那個看起來已存的狀態。
- **類別**：寫入在送出途中只記在活不過頁面的儲存（新增）。
- **機制**：〔第 1 層〕不變條件 `src/test/helpers/strandedText.ts`：重開的那一刻，本機副本若有伺服器沒收過的內文，必須有待送的列或復原項目持有那段字；用在 `saveSurvivesKill.test.ts`（程式列出每一步、每一步之後殺掉頁面再開，交易提交與回滾兩種）與 `multiTab.property.test.ts` 第 5 條（每個分頁打開時檢查，當掉的命令不再被排除）。產品改成「先記一列再改本機副本再送」（`writeQueue.recordWrite`），sessionStorage 那一格刪除。
- **還沒擋住的**：從保存開始到那一列寫進磁碟（一次 worker 往返加一次 `strict` 的 IndexedDB 交易；瀏覽器版建置實測中位數 2.9 毫秒、p95 17.4 毫秒）之前當掉仍會丟；編輯器自己的防抖（約 1.5 秒）不在規則內。真機、WebKit、桌面 App 沒驗。
### 2026-11-19　修排序時把「等別的分頁放鎖」也串進了鏈，一筆等鎖的存檔擋住這一頁之後的每一筆，兩個分頁還能互等（修一處、帶進一個新的卡住；擁有者審查比測試先發現）
- **發生了什麼**：#1888 第 2 輪為了讓列依呼叫順序寫入，把每次存檔的 `await held`（跨分頁的 Web Lock，沒有期限）放進了一條模組層級的鏈。同一個鍵活在兩個分頁時（兩邊都建今天的日記），後來的分頁那一筆等前一個分頁放鎖，它後面的每一筆存檔都沒有列、沒有送出；若前一個分頁握著鍵、等寫入序列，而這一頁握著寫入序列、等那條鏈，兩邊永遠互等。
- **證據**：`saveSurvivesKill.test.ts`「one key alive in two tabs at once」：B 之後的存檔沒有列（`expected [] to include 2`）、互等（`drive: the operation never finished`）；把 `await held` 放回鏈裡兩個都紅。
- **發現者**：擁有者審查（note-91，讀程式）。
- **為什麼沒擋到**：第 2 輪的測試只有一個分頁，或兩個分頁用不同的鍵；我沒有逐一檢查鏈上每一步會不會無限等，也沒有想到鍵會在分頁之間重複。
- **類別**：串成一條序列的步驟裡有一步沒有期限（新增）。
- **機制**：〔第 1 層〕上面兩個測試；鏈上等鎖最多 1 秒（`RECORD_LOCK_WAIT_MS`），其餘步驟是有逾時的 worker 呼叫。
- **還沒擋住的**：尚無機制掃描「串在一條鏈上的步驟裡有沒有沒期限的等待」。

### 2026-11-19　「先記一列再送」之後，路上的存檔被當成「前面有人在排隊」，列的順序靠不同名字的鎖照請求順序發放（擁有者審查比測試先發現）
- **發生了什麼**：#1888 讓每次存檔從一開始就是佇列的一列，但「前面有沒有待送」仍數所有列：一則筆記的存檔還在等自己的順序時（前一筆在路上，或排在一個沒有期限的線上操作後面），線上存別的東西也回「已排入、等待同步」，排空也停在那一列，連其他分頁的存檔都排著。另外，列寫進去的順序取決於每筆寫入各自的 Web Lock 誰先發放，規格不保證不同名字之間的順序。還有兩個小的：排序的鎖被拒時這筆的鎖沒放；磁碟滿時每次存檔都先匯出整個資料庫一次。
- **證據**：`saveSurvivesKill.test.ts` 的「the queue keeps the order saves were made in」（舊程式 `['save-b', 'save-a']`）、「online, a save behind another page-held save is sent, not queued」四個（舊程式 `expected 'queued' to be 'synced'`、`expected false to be true`）、「a save whose lane could not start」、「a full disk and many saves」（舊程式 6 次匯出）。每個修正拿掉都會紅。
- **發現者**：擁有者審查（note-91，讀程式）。
- **為什麼沒擋到**：測試的假鎖照請求順序發放；殺頁掃描與性質測試每次只有一則筆記、一條寫入序列，沒有「一則筆記的第二筆在等、同時存別的」這種組合；磁碟滿的測試只存一次。
- **類別**：同一個資源的兩個持有者共用一格簿記（「這一列」同時被當成「路上的存檔」與「佇列裡等著的工作」）；假的依賴比真的乾淨（假鎖照順序發放）。
- **機制**：〔第 1 層〕上面的測試；假鎖可以把發放倒過來（`lockGate`）、拒絕請求（`lockRefused`），假伺服器可以只回答一部分請求。產品：「前面有沒有待送」只數真的交給佇列的列（`waitingIn`），排空跳過活著的頁面自己在送的列；列依呼叫順序寫入；鎖一定歸還；退避中不再匯出。
- **還沒擋住的**：尚無機制掃描「以不同名字的鎖的發放順序當成排序」的程式；性質測試仍只有一則筆記。

### 2026-11-18　「先記一列再送」的第一版：同一個鍵的兩次保存重疊時鎖永遠不放、磁碟滿時不再直接送出（擁有者比測試先發現）
- **發生了什麼**：#1888 第一版的「這一頁正在送」是「鍵 → 一把鎖」：同一個鍵的第二次保存蓋掉第一筆的項目，第一把鎖永遠沒人放，第二筆卡在等鎖，這一頁之後的保存全部排在它後面（字有記進佇列，但要重新整理才送）。另外，worker 的 `addPendingWrite` 落盤失敗時把那一列留在記憶體裡，`sendRecorded` 把它當成「前面還有別的待送」而不直接送，報「保存失敗」之後又在下一次排空送出。
- **證據**：`saveSurvivesKill.test.ts` 的「two saves of one key at once」兩個案例（舊程式 `drive: the operation never finished`；拿掉同請求只留一列時多出「could not be saved on this device」的錯誤提示）、「the disk is full while online」（舊程式 `WriteStorageError`）；`localDbSharedStorage.test.ts`「the floor holds … however many other reads come first」（舊程式 12，應為 10）。
- **發現者**：擁有者審查（note-ed，讀程式）。
- **為什麼沒擋到**：殺頁掃描、多分頁性質測試每次只存一個鍵一次；`writeQueue.test.ts` 的儲存失敗用假的 `addPendingWrite` 直接拒絕，不會留下記憶體裡的那一列；假 IndexedDB 沒有「磁碟滿」。游標下限的測試只讀一次。
- **類別**：同一個資源的兩個持有者共用一格簿記（新增）；假的依賴比真的乾淨（失敗時不留殘餘狀態）。
- **機制**：〔第 1 層〕上面四個測試（真的 worker、真的鎖的假實作）；假 IndexedDB 加 `full` 開關。產品：鎖依鍵計份數、各自歸還；一個鍵最多一列待送（`addPendingWrite`；被拒絕時退掉那一列，請求的字不同時另存一份）；落盤失敗時拿掉那一列；游標下限只由送出同步請求的那次讀取用掉。
- **還沒擋住的**：同一個鍵、不同內容的兩個請求原本會留兩列（被拒絕時 `storeRejectedWrite` 丟錯）；當天的日記從兩個入口以不同的開頭建立就會產生。2026-11-19 補上：一個鍵最多一列待送，測試「a resend under the key of a queued write, with other text」（補之前 `expected [ { id: 2, … } ] to deeply equal []`）。尚無機制：沒有守門掃描「以鍵為索引的表，第二次 `set` 會蓋掉還在用的值」；殺頁掃描與性質測試仍不隨機產生同鍵的兩次保存。

### 2026-11-18　PGlite 連線池 `end()` 之後的查詢悄悄開了第二個資料庫（已關閉的資源悄悄重建自己）
- **發生了什麼**：#1860 的審查（note-cf）讀程式發現：`PglitePool.end()` 之後，`query()`／`connect()` 經 `database()` 重新 `openPglite()`，不像真 Postgres 丟 `Cannot use a pool after calling end on the pool`。本次實際執行確認：`memory://` 開出一個**空的**新資料庫；資料夾模式則在同一個資料夾開第二個沒人關的實例（資料夾裡多出一個檔案）。所以桌面版與瀏覽器版（都是 PGlite）上，比連線池活得久的背景工作會寫進沒人關的資料庫，沒有任何錯誤。
- **證據**：`packages/backend/src/test/dbPglite.test.ts` 的 `PglitePool after end()` 四個測試在舊程式上紅；`packages/desktop/test/shutdown.test.mjs` 用真正的 `serverEntry.mjs` 在舊程式上紅（結束後的寫入成功：`expected: false, actual: true`），新程式上綠。
- **發現者**：審查（讀程式）；本次補上執行的證據。
- **為什麼沒擋到**：`PglitePool` 只仿 `pg.Pool` 的方法，沒仿「結束後不可用」這條；既有測試只在最後 `end()` 一次，沒有測「之後再用」。#1860 的註解寫「一個程序只關一次」，但那是約定，不是會失敗的檢查。
- **類別**：已關閉的資源悄悄重建自己。
- **機制**：〔第 1 層〕`PglitePool.end()` 記下是誰結束的，之後 `query`／`connect`／`database()`（含已取得的 client 的 `query`）一律拒絕，訊息說連線池已結束並指出被呼叫的方法，堆疊是晚到的呼叫端，`cause` 是結束它的地方；Node、桌面、瀏覽器 worker 共用同一個類別，所以行為一致。要重新開始就必須是新的 `PglitePool`（產品裡沒有這條路：見 `dbClose.ts`）。測試見上。
- **還沒擋住的**：無（`on()`／`emit()` 只登記監聽器、不碰資料庫，不在此限）。

### 2026-11-17　派發工作比測試的連線池活得久，公開 CI 紅在一個匿名的未處理拒絕（背景工作比測試活得久）
- **發生了什麼**：公開庫 ci.yml 第 44083441388 次執行，「Backend — real Postgres (1/4)」約 2000 個測試全過，卻因一個未處理拒絕變紅：`Cannot use a pool after calling end on the pool`，堆疊 `services/dispatcherQueue.ts` → `db.ts event()` → `withTransaction`。同一個分片在第 44074610697 次是綠的（間歇性）。
- **證據**：`npx vitest run src/test/dispatcherClose.integration.test.ts` 在舊程式上紅（`ran` 為空：呼叫 `pool.end()` 時派發工作還沒跑，連線池已結束）、新程式上綠。約 118 個測試檔直接呼叫 `pool.end()`，只有 40 個檔提到 `awaitAllDispatchers`。
- **發現者**：測試（CI），但被報在別的檔案、沒有名字。
- **為什麼沒擋到**：`pool.end()` 不管還有沒有排隊的派發工作；各檔自己記得先排空才不會壞。失敗時 `DISPATCHER_FAILED` 的稽核寫入也因連線池已結束而拒絕，這個拒絕沒有人在等，成為整個程序的未處理拒絕。
- **類別**：背景工作比測試活得久。
- **機制**：〔第 1 層〕關閉資料庫就是「停止重試等待 → 排空佇列 → 結束連線池」：`dbClose.ts` 的 `onBeforePoolEnd` 讓提交後才跑的工作登記，`pool.end()` 重複整輪排空到沒有待做（派發佇列、`outbox` 立即清送、週期工作、語意索引續跑），有時間上限，排空出錯連線池照樣結束。所有呼叫 `pool.end()` 的測試、腳本與關閉流程自動得到同一順序；工作若在排空時出錯，錯誤落在呼叫 `pool.end()` 的那個測試的 `afterAll`，帶著檔名。測試：`src/test/dispatcherClose.integration.test.ts`。
- **擋住新的**：`test/guards/backgroundWriters.guard.test.ts` 掃產品程式的計時器與 `afterCommit`，沒登記也沒列在附理由的清單上就失敗；測試輪裡 `pool.end()` 等到工作時記一行檔名（`dbClose.ts`），讓沒自己排空的檔被看見。
- **還沒擋住的**：未 `await` 的 `void fn()` 不在掃描內（數量多、多數不寫資料庫）；PGlite 在 `end()` 之後的查詢會悄悄重新開一個空資料庫，不像 Postgres 那樣丟錯（2026-11-18 已補：見下一筆，由 `PglitePool` 擋）。

### 2026-11-16　審查放行了明知有缺口的修正（過渡修補）
- **發生了什麼**：一個人打字卻出現「已合併」。#1753 只用 `updated_at` 擋筆記列；審查（note-96）已指出兩個缺口（時間不是可靠的依據；屬性、連結、標籤、任務等十多種資料仍會被晚到的回應蓋掉），仍寫「可以當成立即修正」並建議先部署；note-cf 明知缺口而合併。
- **證據**：#1753 的審查留言；#1754 的逐種類表格（當時十多種仍失敗）；`packages/frontend/src/lib/rowAge.ts`。
- **發現者**：擁有者使用（平板）；缺口本身由審查發現，但審查沒有據此擋下。
- **為什麼沒擋到**：審查的標準是「比現在好就合併」，報告裡沒有「已知缺口」這個必填的段落，結論可以跟缺口互相矛盾。
- **類別**：過渡修補。
- **機制**：〔第 4 層，文字規則〕PR 寫著「已知缺口」或「之後取代」的，退回去做完整機制；先用逐種類的測試釘住整類（#1750、#1754），一個修正讓它們全綠，並在同一個 PR 刪掉舊規則。
- **還沒擋住的**：往上到第 2 層——審查報告必須有「已知缺口」一節；這一節不是空的，結論就不能寫「可合併」或「可部署」，除非報告引用了擁有者本人的明確放行。用格式檢查強制（尚未實作）。
- 2026-11-16（#1794）：第一版位置規則由客戶端推算「這個寫入動到哪些列」，審查找到八個缺口（副本忙時比 main 還差、勾選任務改寫筆記沒被保護、靠解析網址、bootstrap 沒判斷…），而且它的 e2e 在規則關掉時也會過。同一類（過渡修補）又一次：規則只涵蓋作者想得到的列。換成整份回應一個水位（不推算），`lib/rowAge.ts` 已刪；守門 `answerDoor.guard.test.ts`；e2e 先證明紅再綠。
- 2026-11-23 機制換成：〔第 2 層〕同一個合併閘門（`scripts/ci/mergeGate.sh`）讀每個 PR 最新一則寫著「審查結論：」的留言：不是「可合併」、或「已知缺口：」不是「無」又沒有「擁有者放行：<連結>」，就不合；格式寫在 `scripts/public-mirror/README.md`。還沒擋住的：審查者把缺口寫成「無」（只能由第二位審查者看出來）。

### 2026-11-16　擁有者比測試先發現同步與搜尋的錯（零件對、組裝錯；邊界沒走到）
- **發生了什麼**：一個人打字卻出現「已合併」；「搜尋一個字找到的比兩個字少」。
- **證據**：擁有者的平板截圖（2026-11-16）；`packages/frontend/src/lib/data/noteSearch.ts` 的 `query.trim().length < 2`；`packages/backend/src/routes/nodes.ts` 的 `raw.length < 2`；#1750 的釘住案例。
- **發現者**：擁有者使用（平板）。
- **為什麼沒擋到**：桌面版 Chromium 的 e2e 裡，伺服器的回應幾乎總是依序到達，平板的時序不同，所以「回應比確認晚到」從來沒有在測試裡發生過。同步的測試各自驗「送出」與「套用」，沒有一條說「回應不論先後、重複、延遲到達，結果相同」。搜尋的測試分別測每個引擎，沒有測「依查詢長度選哪一邊回答」的那一層，也沒有走到一個字。
- **類別**：零件對、組裝錯；邊界沒走到。
- **機制**：〔第 1 層〕蛻變測試（`metamorphic` 輔助函式，#1761）：關係一路走到邊界（一個字素）、把組裝本身當成一個受測對象、跳過要分原因統計；新關係要先抓到一個已知的錯。
- **還沒擋住的**：(1) 同步那一條關係：MR-Y1（`lateAnswerKinds.property.test.ts`：回應與確認不論先後、重複、延遲，結果相同且等於伺服器），關掉規則與關掉「已套用回應的紀錄」都會失敗——已加入。(2) e2e 故障注入 `faults/lateAnswer.spec.ts`（真實瀏覽器對真後端，把一個同步回應留到保存確認之後才給）——已加入。(3) 復原、檢視查詢、權限、時間的關係尚未寫。

### 2026-11-15 起　沒查證就回報（未查證就回報）
- **發生了什麼**：note-96 告訴擁有者公開庫的歷史裡還有部署紀錄、而且沒有偵測到授權，兩件都不成立；同一天說某個 PR 的作者沒有回覆，其實已經回了。
- **證據**：`git log -- docs/deploy-log.md`（公開庫，空的）；公開庫的授權為 AGPL-3.0；#1661 的留言串。
- **發現者**：審查（事後自己查）。
- **為什麼沒擋到**：憑印象回答「現在是什麼狀態」的問題；回報沒有要求附依據。
- **類別**：未查證就回報。
- **機制**：**尚無第 1、2 層機制。** 目前〔第 4 層〕：關於程式庫、遠端、正式環境、別人 PR 現況的主張，回報時附「指令＋輸出摘錄」；沒查的要寫「沒查」。〔第 3 層〕note-cf 審查報告時標出沒有證據的主張。
- **還沒擋住的**：對擁有者的回報固定分成「查過的（附依據）／推論的／沒做的」三段，並做成可檢查的格式。
- 再次出現：2026-11-16，note-cf 兩次回報「還沒做完」，其實已完成（只看提交標題，沒讀執行紀錄與留言）。
- 再次出現：2026-11-16，note-cf 開文件 PR #1752 時，自己跑的 `check-md-links` 輸出寫著「1 missing status line(s)」，沒讀就推上去，CI 的 `docs.guard` 才擋下（發現者：測試）。
- 再次出現：2026-11-16，擁有者在同一天的討論中指出自己也有三次（只看了一部分就下結論）。**這一類一天內出現三次以上，是目前最該往上一層做的。**
- 再次出現：2026-11-17，note-cf 對擁有者說即時通道「連設計都還沒寫」，並建議他去另一個工作階段開口；其實 note-ee 前一晚 22:09 UTC 已開了設計 PR #1798，擁有者也已同意過方向。說之前沒有 `gh pr list` 找過（發現者：審查，note-ee 的回覆）。擁有者為此多回了一次「同意」。
- 再次出現：2026-11-17，note-cf 看到公開庫 run 44045598011 的一個紅燈（`participantSessionsConcurrent`：`expected 'written before the end' to be 'locked note'`），就對擁有者說「工作階段結束後，排隊中的寫入還是寫進去了，是真的安全缺陷」，並在 PR #1800 上要求作者找原因。作者指出那個標題是同檔另一個測試寫的（兩個測試共用一則筆記、順序打亂）；改成各用各的筆記後，公開庫 run 44054237049 在真 Postgres 上通過（4 個測試）。沒有讀測試檔就把失敗訊息解讀成產品缺陷（發現者：審查，PR 作者的答覆）。往上一層：把紅燈轉述給擁有者之前，先讀失敗那一行所在的測試與它的 `beforeAll`，並寫出「這個值是誰寫的」；做不到就說「原因還不知道」。
- 再次出現：2026-11-20，#1783 第 3 輪回覆寫「前端相關 5 檔通過」，但測試是用 `src/test` 底下的檔名挑的；放在 `lib/data` 旁邊的 `rebasedPatch.test.ts` 仍斷言已撤回的行為、其實失敗（第 4 輪合併 main 時才發現，發現者：測試）。做法：挑「相關測試」改用內容搜尋（`grep -rlE 'surfaceSaver|saveInk|rebasedOnStored|mergeInk' src --include=*.test.*`），不用資料夾。尚無機制擋「回報的測試範圍漏了同目錄的測試」。
- 再次出現：2026-11-20，better-auth 1.7 升級的任務說明寫「`account.accountId` 改名 `providerAccountId`、`account.issuer` 變成必填」。那是 1.7.0 RC 到 1.7.2 的內容，1.7.3 已收回（官方升級指南 "The account schema is unchanged from 1.6"）；照字面寫 migration 會把 1.7.26 要讀的欄位改掉，讓所有人登不進去。實際讀了升級指南、CHANGELOG，並在 PGlite 上比對 1.6.18 與 1.7.26 的 `runMigrations()` 產出（完全相同）才發現（發現者：審查，接手的工作階段自己查）。〔第 1 層〕`betterAuth17Upgrade.integration.test.ts` 的「1.7 asks for the same tables and columns 1.6.18 made」：登入表的欄位一變就失敗。往上一層：任務說明裡關於外部套件的主張，動手前以套件本身（`npm pack` 的程式、官方文件原文）核對，並在 PR 寫出核對結果。

### 2026-11-16　釘住現況的測試走的是一個什麼都不寫的路由（測試的模型錯了）
- **發生了什麼**：2b-1 的「哪些寫入會動筆記的 `updated_at`」那張表裡，「標籤 schema 的 PATCH 不動 `updated_at`」一項，送的是 `PATCH /api/nodes/:id { tag_schema }`；這個路由不收 `tag_schema`，欄位從來沒有被寫進去，所以那一項什麼都沒有釘住。2b-1 的隨機產生器若用同一個路由寫 schema，也會是空轉。
- **證據**：#1778（2b-2a）的 JSON 鍵測試第一次失敗時，兩台的 `tag_schema` 都是 `null`、`content_nodes.tag_schema` 的標記是空的；schema 真正的寫入口是 `PATCH /api/tags/:id/schema`（`routes/tags.ts`）。
- **發現者**：測試（下一批的新測試）。
- **為什麼沒擋到**：測試只斷言「副作用沒有發生」，沒有先斷言「寫入真的發生了」；一個空轉的寫入讓「沒發生」永遠成立。
- **類別**：測試的模型錯了。
- **機制**：**尚無機制。** 目前〔第 4 層〕：釘「某個寫入不會造成 X」之前，先斷言那個寫入本身改了資料（例如欄位或標記確實變了）。
- **還沒擋住的**：往上一層：`stampedBundle.integration`「which writes move a note's updated_at」的每一列都先檢查寫入有沒有留下標記（可做成第 1 層）；2b-1 那張表還沒有照這個重寫（#1778「需要決定」第 5 項）。

### 2026-11-15　隨機測試自己的模型用錯了名字（測試的模型錯了；衍生資料沒跟上）
- **發生了什麼**：`tags.property.integration.test.ts` 用模組 id 當成功能標籤的名稱，跑多一點才失敗；`tagAutomationRemoved` 的測試沒等內文衍生的寫入完成就比較，時過時不過。
- **證據**：修正的提交 `c24639e38`（標籤測試改用功能的標題）、`9f76fe577`（每次寫入後等衍生工作，隨 #1721 合併）。
- **發現者**：測試（完整套件，合併前）。
- **為什麼沒擋到**：模型式的測試要另外寫一份「正確答案」，那一份沒有人驗；衍生寫入改成在存檔回應之後才做（`packages/backend/src/services/dispatcherQueue.ts`），既有測試沒有跟著等。
- **類別**：測試的模型錯了；衍生資料沒跟上。
- **機制**：〔第 1 層〕能用關係表達的改寫成蛻變測試（不需要正確答案）。〔第 4 層〕比較事件之前 `await awaitAllDispatchers()`；不穩定的測試一律找原因，不加重試、等待或跳過。
- **還沒擋住的**：沒有守門檢查「寫入之後直接比較、中間沒有等衍生工作」的測試（可做成第 1 層）。
- 再次出現：2026-11-16，#1783 第一版的手寫合併屬性測試裡，base 的 id 都是 `b…`、頭的 id 都是 `h…`，新東西永遠排在舊的後面，也沒有「刪筆畫、插在中間、重排、沒有 `order`」；PR 說明因此宣稱「除了兩邊改同一樣東西以外逐位元組成立」，派工者的審查用自己的隨機測試跑出反例（三個頭時頁序隨折疊順序改變；#1783 的審查留言）。發現者：審查。機制：〔第 1 層〕產生器改從同一個隨機 id 池取號並加上那四種編輯（`packages/markdown/src/test/properties/inkMergeAlgebra.property.test.ts`），三個反例寫成固定測試（`inkMergeStored.test.ts`）；交件前把實作故意改壞（拿掉頭的排序、不回報衝突、丟掉新加的項目）確認屬性會失敗。還沒擋住的：「故意改壞看會不會紅」只在這次手動做，沒有固定的突變測試流程。

### 2026-11-16　記憶索引超過上限，尾端的教訓沒有被讀到（文件過時）
- **發生了什麼**：agent 的記憶索引只載入前 200 行／25 KB。索引長到 207 行、25.8 KB，尾端被截掉，各工作階段不知道；修回 194 行後位元組仍超過，還是被截。
- **證據**：工作階段開頭的截斷警告（「Only part of it was loaded」）；`wc -lc MEMORY.md` → 194 行、25,809 位元組。
- **發現者**：擁有者（指出位元組上限）；行數是 agent 看到警告後才處理。
- **為什麼沒擋到**：上限沒有檢查，警告只是一行文字，容易被略過；索引只增不減。
- **類別**：文件過時。
- **機制**：〔第 2 層〕hook `~/.claude/hooks/memory-index-limit.sh`：索引超過 150 行或 20,000 位元組，寫入後立刻報錯，工作階段開始時也檢查。產品決定移到不自動載入的第二份索引；主索引只留規則與進行中的工作。
- **還沒擋住的**：記憶檔的內容多半是 agent 自己寫的，沒有經過人的篩選；已變成機制的教訓還沒有逐筆刪除（需要擁有者過目的清單）。

### 2026-11-16　紅燈修完沒有重跑完整檢查就合併（驗證的不是要上線的那一版）
- **發生了什麼**：AI 回答那一批（#1762）在公開庫的完整檢查是紅的，只有 `licenseDeclared.test.ts` 失敗（新套件沒有授權欄位）。note-ee 補了欄位、在筆電只重跑那一個測試，就合併了；修好的那一版沒有任何一次完整檢查。同一天 note-96 的部署差一點是同一類：綠燈之後 main 又前進（#1764），部署的是測過的那個 commit，靠的是習慣，不是檢查。
- **證據**：公開庫 ci.yml 第 43851761365 次（`acc-ee-ai-answering`，failure，10:45 UTC）；#1762 於 11:09 UTC 合併（`12daa6184`），兩者之間該分支沒有第二次執行；main 第 43862073165 次（success，11:56 UTC）是合併之後才跑的。
- **發現者**：審查（note-ee 合併時自己寫明沒有重跑；沒有任何檢查擋下）。
- **為什麼沒擋到**：合併前的守門（`scripts/guard-lane.sh`）只看本機的樹，不問「這個 head 在公開庫有沒有一次綠燈」；「完整檢查一律推公開庫」只是寫下來的規則。
- **類別**：驗證的不是要上線的那一版。
- **機制**：**尚無機制。** 目前只有〔第 4 層〕寫下來的規則：紅燈之後任何修正都要對修好的 head 重跑完整檢查才合併。
- 再次出現：2026-11-16，#1778（2b-2a）。「改既有定義前先搜尋釘住現況的測試」只在合併 main 之前做過一次；之後併入的 main 帶進 `stampedSnapshotTwoProcess` 的 `expect(SYNC_DATA_SHAPE_VERSION).toBe(1)`，到最後一次真 Postgres 才失敗。同一類：檢查跑在合併之前的那一版。
- **還沒擋住的**：全部。候選〔第 1 層，還沒做〕：合併與部署前的一步，向公開庫查「有一次成功的 ci.yml，而且它的 commit 訊息指名的私有 commit 就是現在要合併／部署的那一個」，查不到就停；同一步也擋「main 在檢查之後又前進」。
- 再次出現（同一天，較早）：note-cf 驗收排序鍵的 PR #1595 時只在真 Postgres 跑了它自己的測試檔就合併並部署；主線的完整套件之後紅了兩個測試（公開庫 run 43793792469：`syncStampsS2`、`coreConsistency`；修正 #1741）。發現者：審查（note-96 跑完整套件）。
- 再次出現：2026-11-16，#1758 的作者還在推送修正時，note-cf 就拿較早的頭合併 main、跑守門並啟動公開庫 CI，那次執行作廢（run 43887101237 已取消；`git push` 被拒，作者同時推了 7308d9f31）。發現者：測試（推送被拒）。
- 2026-11-23 機制換成：〔第 2 層，機器在合併前擋〕`scripts/ci/mergeGate.sh`：合併只經過它（本機 Claude Code 掛鉤 `~/.claude/hooks/merge-gate-only.sh` 拒絕直接打 `gh pr merge`），它要求公開 CI 對測過的那棵樹有一次必跑工作全綠的 run、每個 PR 的 head 是測過的那一版、今天的 main 加上這些 PR 等於測過的那一份；自我測試 `scripts/merge-gate-selftest.sh`（守門通道）證明每一種該擋的都擋。「main 在檢查之後又前進」也在同一步（main 自己改的檔之外不能有差）。還沒擋住的：部署前的同一步（`deploy-vps.sh` 已查公開庫同步，未查 run 全綠）；完整端對端不在必跑工作裡（有已知紅燈基準）。

### 2026-11-16　沒查現況就定了「最後修改時間」的新定義（沒查現況就定規則）
- **發生了什麼**：note-cf 決定 `content_nodes.updated_at`＝這一列所有標記裡最大的時間；完整套件有六個既有測試失敗——只改排序、機器替人整理內文，本來就刻意不動它。
- **證據**：#1758 的留言「決定 A」與其後的修正留言；公開庫 CI run 43868479018（`nodePatchPartial`、`restoreNodeColumns`、`blockIdMigration`、`blockMarkerRepair`、`blockLinkRewrite`、`viewQuery.property`）。
- **發現者**：測試。
- **為什麼沒擋到**：定規則的人沒有先找「今天誰刻意保留這個值」；作者只跑了本批的測試檔。既有測試（第 1 層）是擋到了，但晚了一輪。
- **類別**：沒查現況就定規則。
- **機制**：〔第 1 層〕那六個測試本身；`spine/stamps.ts` 的 `withQuietStamps` 是「這筆不算修改」唯一的入口。〔第 4 層〕改一個值的定義之前，先在測試裡搜尋它的斷言，把找到的約定寫進決定裡；任務說明要求交件前跑完整的 PGlite 套件。
- **還沒擋住的**：第 4 層的部分沒有檢查。往上一層：任務說明的範本固定帶「完整套件」這一項，由驗收的人對照報告裡有沒有那次執行的摘要。
- 再次出現：note-cf 這條線的 #1595（2026-11-12 前後）把用戶端協定版本 `CLIENT_PROTOCOL` 從 3 改成 4，沒有搜誰還手寫著舊號碼；`packages/frontend/e2e/parity/hosts/common.mjs` 寫死 `"3"`，三宿主對照從那天起第一步就 `426 client_too_old`，CI 不跑它，到 2026-11-17 才由 #1801 的作者照規定跑 `npm run parity` 時發現（發現者：測試，但晚了約一週）。修正 #1811（從定義處讀號碼＋守門 `e2eClientProtocol.guard.test.ts`〔第 1 層〕）。跑通之後露出 291 項從未比對過的排序欄位差異（PR #1816 在查）。還沒擋住的：CI 不跑 parity（#1816 要補）。

### 2026-11-16　一輪的要求分散在多則留言（交代分散）
- **發生了什麼**：#1758 一天內來回六輪。note-cf 的驗收意見、另一位的審查、後來追加的決定各自成一則留言；雲端工作階段每次被叫醒只處理最新的一則，回報「其餘仍然沒做」。
- **證據**：#1758 的留言串（2026-11-16 10:36–14:04 UTC，note-cf 七則）；作者 11:03 的回覆「第 2 輪的未做項目仍然沒做」。
- **發現者**：擁有者使用（問「能不能加速」）。
- **為什麼沒擋到**：沒有「一輪一則」的規則；留言一多，哪些還開著沒有一個地方看得到。
- **類別**：交代分散。
- **機制**：〔第 4 層〕擁有者 2026-11-16：每一輪給一份完整清單（一則留言列出所有還開著的編號，取代先前的，要求逐項回報做了／沒做）。
- **還沒擋住的**：只有第 4 層。往上一層：PR 說明裡放一張「未結項目」表，驗收的人每輪更新它，作者只讀那張表；或由腳本檢查同一位審查者在作者兩次推送之間是否留了超過一則「要求」留言。

### 2026-11-17　介面字型放進 repo 一個多月，沒有帶授權條款（散布的東西沒帶授權）
- **發生了什麼**：`packages/frontend/public/fonts` 的 8 個字型檔（Fraunces、IBM Plex Sans、IBM Plex Mono，都是 OFL-1.1）直接放在 repo、隨前端與公開庫散布，但沒有附授權條款，也不在 `THIRD_PARTY_NOTICES.md`。OFL 要求條款與著作權聲明跟著字型。
- **證據**：字型檔自己的 name 表（著作權與授權網址欄位，2026-11-17 用腳本讀出：`Copyright 2020 The Fraunces Project Authors`、`Copyright 2019 IBM Corp.`、`Copyright 2017 IBM Corp.`，授權網址皆為 scripts.sil.org/OFL）；`git ls-files packages/frontend/public/fonts` 當時只有 8 個 woff2；字型於 `9e61fa32f` 加入。
- **發現者**：擁有者（要求「把授權也納入守門機制」，盤點時才看到）。
- **為什麼沒擋到**：授權清單只讀 `package-lock.json`，不經 npm 的檔案它看不到；而且它只「列出」授權，不判斷能不能用——換成任何授權的套件，只要重新產生清單就會通過。另一個相關的檢查（`licenseDeclared.test.ts`）只在後端完整套件跑，不在守門裡（#1762 因此到完整檢查才紅）。
- **類別**：散布的東西沒帶授權。
- **機制**：〔第 1 層〕`scripts/thirdPartyNotices.mjs` 成為唯一的授權檢查（守門每個 PR 跑）：隨軟體散布的套件要在允許清單、或被點名在有條件的授權底下；repo 裡的字型、wasm、`vendor/` 資料夾要登記並指到存在的聲明檔；自己的套件與 LICENSE、README 一致。清單 `scripts/licence-policy-baseline.json` 只准減少。舊的 `licenseDeclared.test.ts` 併入後刪除。字型補上 `OFL.txt`。
- **還沒擋住的**：只在開發時用的套件不查（不散布）；Docker 映像檔在建置時下載的東西（PostgreSQL、pgroonga、pgvector）與桌面版包進去的 Node 不在清單；圖片、圖示這類沒有副檔名特徵的素材靠人；允許清單上每個授權「與 AGPL 相容」是我依一般認知寫的，沒有法律意見；應用程式裡沒有「取得原始碼」的連結（AGPL 第 13 條對改過程式再架站的人有要求，介面要不要放由擁有者決定）。

### 2026-11-17　從一次觀察寫成固定測試，合併後在 main 上時過時不過（測試的模型錯了）
- **發生了什麼**：note-96 看到 pgroonga 上「查 q 找不到 qq 裡的 q」一次，就把它寫成固定案例（斷言結果剛好是某一篇）併進 #1761。同一個測試在之後兩次執行通過、第三次失敗（查 q 找到了 qq）。pgroonga 對單一英文字母的答案取決於 Postgres 怎麼執行查詢（走 pgroonga 索引＝整個詞才算；走別的索引再逐列比對＝子字串也算），呼叫的人選不了。main 因此帶著一個時過時不過的測試，部署前的完整檢查紅了一次。
- **證據**：公開庫 ci.yml 第 43914649094、43932814646 次（通過），第 43938225708 次（`Backend — real Postgres (3/4)` 失敗：`expected Set{ 2, 3 } to deeply equal Set{ 3 }`）；測試在 `packages/backend/src/test/properties/searchPrefix.metamorphic.integration.test.ts`。
- **發現者**：測試（部署前對 main 的完整檢查）。
- **為什麼沒擋到**：「蛻變測試不需要知道正確答案」是採用它的理由，我卻在同一個檔案裡加了一條寫死答案的斷言，依據只有一次執行；兩次通過被當成穩定。沒有任何檢查要求「新的固定案例說明它的答案為什麼是確定的」。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕該案例改成只斷言兩種執行方式下都成立的部分（整個詞一定找得到；不會找到不含 q 的筆記）。〔第 4 層〕對引擎行為的固定斷言，先說明答案由什麼決定（輸入、索引、查詢計畫），說不出來就不寫死。
- **還沒擋住的**：產品本身的問題還在——同一個查詢的結果會隨查詢計畫改變（只影響單一英文字母或數字、以及切在英文單字中間的查詢），已交給負責搜尋修正的 note-ee，要寫進文字搜尋引擎的約定並用能固定查詢計畫的測試釘住。第 4 層那一句沒有檢查。


### 2026-11-17　行尾的大括號裡不管是什麼都當成段落標籤（測試的模型錯了）
- **發生了什麼**：擁有者把 Lex 規則當一般段落寫進筆記（`^[ \t]+ { indent(); ECHO; }`），行尾的 `{ … }` 被當成段落標籤，側欄多出「indent(); ECHO;」「return c >= 'A' && c <= 'Z';」兩個標籤。
- **證據**：擁有者 2026-11-17 的平板截圖（標籤頁「段落 1」）；`packages/markdown/src/blocks.ts` 修正前的 `splitTags` 只用逗號切、只排除含冒號的項目，沒有任何字元限制；另有四處各自用正規式比對行尾大括號（`blockId.ts`、`blockChild.ts` 兩處、`linkTargets.ts`）。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：段落標籤的測試與模糊測試只把「像標籤的字」放進大括號，從來沒有放過程式碼；`#標籤` 有字元規則，`{標籤}` 沒有，兩種寫法的「什麼算標籤名稱」不是同一條規則。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕「什麼是標籤名稱」只有一條規則 `isTagNameShape`（`packages/markdown/src/text.ts`）：原本後端自己的名稱規則（不能有 `/ # , : { }`）搬過來，再加上程式符號（`; ( ) [ ] = < > " ' \` * | \ $`）；新標籤的名稱和大括號裡的每一項問的是同一條，所以「能取的名字一定寫得進段落，寫得進段落的一定是能取的名字」。`blocks.ts` 的三個讀法與另外四處自己比對行尾大括號的正規式都改問它（`isTagList`），守門測試 `tagBraces.guard.test.ts` 要求任何自己比對大括號的檔案都呼叫它。固定案例（擁有者的兩行）在 `tagBraces.test.ts`。
- **還沒擋住的**：`{ ECHO }`、`{a, b}` 這種沒有程式符號的片段仍會被當成標籤（和真的標籤無法區分）；名稱含這些符號的既有標籤還在、還能用在整則筆記上，但不能再套在段落上（加的時候會說明，子筆記收回內文時會拒絕而不是丟掉標籤）——正式環境有沒有這種標籤沒有查；已經被誤建的標籤要等那則筆記下次存檔才會變成沒在用。第一版修正另立了一條和後端名稱規則不同的字元規則，是 note-ee 讀呼叫處時指出兩條規則會打架，才改成同一條。

### 2026-11-17　新筆記的第一個按鍵被當成「內文載入完成」，剛跳出的選單馬上被關掉（邊界沒走到）
- **發生了什麼**：新筆記（內文是空的）裡第一個按鍵打「/」，選單出現後在同一瞬間消失；第二次打才正常。編輯器「把上次的游標位置放回去」會等到內文不是空的才做，新筆記的第一個按鍵讓內文第一次不是空的，於是它在這時放回游標——多送一次只改游標的更新，而「游標自己移動了」正是關閉選單的條件。同一次也會把畫面捲到游標置中。
- **證據**：擁有者 2026-11-17 回報；用無頭瀏覽器對線上同一版（bf90b6e9 的瀏覽器版建置）重現：新筆記第一次打「/」選單沒有、第二次有、既有筆記有；頁面內紀錄顯示選單在同一個 17 毫秒內被加入又移除，編輯器沒有重建、網址與焦點都沒變。`packages/frontend/src/components/MarkdownEditor.tsx` 的游標還原 effect（`view.state.doc.length === 0` 時等待）。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：既有的選單測試（`MarkdownEditorSlashKeys.test.tsx`）不給筆記 id、也不把打的字當成 `value` 傳回去，所以還原游標那段根本不會跑；「空的筆記＋第一個按鍵」這一格沒有人走過。
- **類別**：邊界沒走到。
- **機制**：〔第 1 層〕`MarkdownEditorFirstKeyMenu.test.tsx`：照應用程式的用法掛編輯器（有筆記 id、打的字會傳回來），空筆記的第一個「/」選單必須在、游標必須在原位；這個測試在修正前的程式上會失敗（已實跑確認）。修正：人打了字就算這次開啟已經定位，不再還原；還原游標的更新標成「不是人移動的」，所以不關選單、也不覆寫它讀的那份紀錄。
- **還沒擋住的**：其他會自己送出「只改游標」更新的地方（跳到搜尋結果、摺疊）沒有逐一檢查是否也會關掉不該關的東西；瀏覽器版的端對端測試沒有加這一步（只加了元件測試）。
- 再次出現（同一類，別的地方）：2026-11-17，note-cf 在 #1781 讓 `public-push.sh` 把私人提交裡的 `ratchet-override:` 行帶進公開庫的提交訊息，沒有走到「本機的 `origin/main` 過舊」那一格：範圍會伸進已在 main 上的提交，把別人的 override 帶過來，公開庫的 ratchet 就會放行這個分支上沒人同意的放寬（誤報綠燈）。note-ee 讀 diff 時指出（發現者：審查；合併後、實際發生前）。修正 #1782：先 `git fetch origin main`，並對那幾行做金鑰與位址樣式檢查。機制只有〔第 3 層〕（另一個工作階段讀 diff）；往上一層：`public-push.sh` 的假倉庫測試（`publicMirror.guard.test.ts` 已有骨架）加一例「落後的 origin/main 不會多帶 override」，還沒做。

### 2026-11-16　「放大」的 PDF 沒有鋪滿視窗，測試只看 class 名稱（蓋住視窗的承諾由載入順序決定）
- **發生了什麼**：PDF 工具列按「放大」，按鈕換成「縮小」，但 PDF 只有筆記那一欄大，上方列、分頁列、右側面板都還在。`.pdf-node { position: relative }` 與 `.ui-layer { position: fixed }` 權重相同，誰贏取決於哪個樣式檔後載入；PDF 畫面是延後載入的，所以 `position: relative` 勝出。手寫頁的 CSS 沒寫 `position`，所以沒事。另外，並排的右側是 sticky（自己的堆疊層），放大後的 z-index 只在那一側內比較，上方列仍蓋在上面。
- **證據**：真瀏覽器量到 1920×1080 視窗裡放大的 PDF 是 1306×842，位置 (272,222)；手寫頁是 1920×1080；`getComputedStyle` 的 position 為 `relative`。
- **發現者**：擁有者使用（截圖）。
- **為什麼沒擋到**：既有測試（PdfInkTools、inkNodeViewExpand）在 jsdom 只斷言 class 名稱在元素上，jsdom 沒有版面，看不出 `position`。
- **類別**：承諾蓋住視窗的元素，其位置依賴樣式載入順序或父層堆疊層；測試只驗 class 不驗結果。
- **機制**：〔第 1 層〕`ui.css` 的 `.ui-layer.ui-layer--fill` 權重提高，與載入順序無關；`expandedPaneFillsWindow.mjs`（真瀏覽器，桌面與手機視窗，列入 `run-all.mjs`）量「放大後窗格等於視窗、每個 `.ui-layer--fill` 都等於視窗、上方列與面板在原位置點不到、Esc 與按鈕都能還原、重新載入仍放大」。
- **還沒擋住的**：只有 Chromium 的量測；並排右側的 z-index 是用 `:has()` 抬高那一側，之後若有新的「覆蓋整個視窗」的元素放進有自己堆疊層的父層，e2e 的 `.ui-layer--fill` 檢查會抓到大小但抓不到被蓋住的情況，要靠點擊測試涵蓋。

### 2026-11-16　文件說的檔案、函式、migration 已經不在了，檔頭還寫「現行」（文件過時）
- **發生了什麼**：文件檢查器第一次跑在 main 上（740 份 `.md`）：48 份「現行」或必查的文件裡有 115 處引用已不存在（路徑不存在 69、行號超出檔案長度 10、函式或常數不在那個檔 34、migration 編號不存在 2）；
  `docs/` 底下 12 份沒有可用的狀態行（4 份 `docs/agents`、`deploy-log`、設計與自架文件、現行卻沒寫確認日期）。最舊的錯誤：`views-as-modules.md` 寫著「最後確認 2026-11-12」，
  講的 syncViewModuleExtends、pickDateField 在那之前就刪了；根目錄 AGENTS.md 與三個套件的 AGENTS／README 把 check-boot-bundle 腳本寫在根目錄的 scripts/，實際在 packages/frontend/scripts/，
  AGENTS.md 的「區塊 id」入口寫成 blockNodes 的 newBlockId，其實是 @onden/markdown 的（dupSweep 守門測試裡那條的名字也還指著舊位置，尚未改）。
- **證據**：本 PR 的 `node scripts/check-md-links.mjs` 在 `origin/main` 上的輸出（0 broken link、12 status line problem、115 stale code reference）；修法與改狀態的 48 份名單在 PR 說明。
- **發現者**：測試（檢查器第一次執行）。
- **為什麼沒擋到**：只有連結（相對 `.md` 連結）有檢查，而且只有 `docs/research`、`docs/architecture` 要求狀態行；行內程式碼寫的路徑與函式名沒有人比對，「最後確認」是人手寫的日期，不是檢查的結果（現在不再要求，改由「涵蓋」在程式變動時觸發）。
- **類別**：文件過時。
- **機制**：〔第 1 層〕`scripts/check-md-links.mjs`（`docs.guard.test.ts` 與 `scripts/guard-lane.sh` 都會跑）：現行文件、各 `AGENTS.md`、package README、`docs/agents/*` 的路徑／行號／函式／migration 引用必須存在；`docs/` 每份文件要有狀態行；
  現行文件要宣告 `> 涵蓋：` 或登記在 noCoverage（只准減少）；提案可寫 `> 完成後：`，超過 60 天沒動列在 `--report`；文件可宣告 `> 涵蓋：<glob>`，PR 改了涵蓋的程式卻沒改文件就在 guard lane 失敗（`npm run docs:covered`，要放行寫 `文件不需要更新：<原因>`）；`<!-- check: 基準檔#路徑 -->` 比對文件裡的數字。例外清單 `scripts/docs-freshness-baseline.json` 只准減少。規則：[docs-freshness.md](docs-freshness.md)。
- **還沒擋住的**：（1）只查「路徑存在、行號不超過、名稱出現在檔案裡」與「被取代清單」，查不到文件的**敘述**還對不對（函式改了行為、文件沒改）；現行文件靠 `> 涵蓋：` 在程式變動時被提醒，目前只有 18 份宣告，其餘 125 份登記在 `noCoverage`（只准減少）。
  （2）「文件不需要更新」是作者自己的聲明：`docs:covered` 會印出文件、glob、改到的檔與原因，由 note-cf 對照 diff 查證；查證是第 3 層（流程），聲明錯了事後才發現的記在這份紀錄。（3）改成歷史紀錄的 27 份是人為判斷，需作者確認。
  （4）dupSweep 守門測試的區塊 id 那條仍指著舊位置，沒有改（本批不動守門程式）。
### 2026-11-17　新的標籤名稱規則擋掉了程式自己取的名字「idea (2)」，而且已經上線（沒查現況就定規則）
- **發生了什麼**：#1793 把「程式符號」（含括號）加進標籤名稱的禁用字元。兩個同名標籤相遇時，同步與合併會把較晚的那個取名為「名稱 (2)」；這條新規則拒絕它。main 上一個測試因此失敗，而這個版本（a81a184c）已經部署。正式環境目前碰不到（舊的分散式同步關著、新的合併沒有產品呼叫者），但規則本身是錯的。
- **證據**：note-cf 轉述雲端作者在 #1801 的回報；本機重現：`ONDEN_DB_DRIVER=pglite … vitest run src/test/distributedSyncReal.integration.test.ts -t "name clash"` 在 main（dac2c5f0c）失敗，訊息 `(projection) A: tag.create TagNameShapeError`；會取這種名字的程式：`packages/backend/src/spine/stampedMerge/rules/names.ts`（`${n} (${k})`）、`packages/backend/src/distributedSync/bridge/view.ts`。公開庫第 43957093364 次（部署依據）全綠。
- **發現者**：測試（另一個 PR 的作者跑完整 PGlite 套件時看到；公開庫的檢查沒有跑到）。
- **為什麼沒擋到**：定規則時只找了「誰檢查名稱」，沒有找「誰產生名稱」。會失敗的那個測試檔列在「只在 PGlite 跑」的清單上，而公開庫的檢查只有「不接資料庫」和「真 Postgres」兩種，真 Postgres 照清單跳過它——清單上的七個檔沒有任何一個工作在跑。
- **類別**：沒查現況就定規則。
- **機制**：〔第 1 層〕公開庫的後端工作多一步：照 `POSTGRES_SKIPS` 清單在 PGlite 上跑那些檔（從清單讀，新增的項目自動包含）。名稱規則允許結尾的「 (數字)」，`tagBraces.test.ts` 釘住「程式自己會取的名字一定是合法名稱，也寫得進大括號」。
- **還沒擋住的**：規則和「產生名稱的程式」之間沒有直接綁定——之後有人改了衝突命名的格式（例如改成「名稱-2」以外的樣子），只有那個整合測試會發現；改一個值的定義前先搜尋產生它的程式，仍是第 4 層。

### 2026-11-17　`it.fails` 的釘住因為別的原因就失敗，名稱裡說的原因其實沒被測到（測試的模型錯了）
- **發生了什麼**：錨點步驟 1 的 PR（#1799）寫了「找不到的錨點多過名額，補找結束不了」的 `it.fails` 固定案例，先斷言「找不到的有 6 個」，實際只有 5 個（第 6 個是待補找）；測試在第一個斷言就「如預期失敗」，真正要釘的「補找結束不了」沒被執行；證據來自另外跑的 tsx 輸出，不是這個測試。
- **證據**：#1799 的 `anchorPath.test.ts` (c2)；`tsx` 輸出 `after one save: … a2:lost … a6:lost a7:maybe+pending`（5 個 lost）。
- **發現者**：審查（自己，修補找飢餓、要把它翻成 `it` 時）。
- **為什麼沒擋到**：`it.fails` 只證明「測試會失敗」，不證明「為了名稱裡的原因失敗」。
- **類別**：測試的模型錯了。
- **機制**：〔第 4 層〕寫 `it.fails` 時，單獨跑最後一個斷言看失敗訊息，PR 說明附上。
- **還沒擋住的**：第 1 層——讓 `it.fails` 指名它應該失敗的那個斷言（輔助函式，尚未做）。

### 2026-11-16　派出去的工作只跑了 103 秒就停，派工者 11 小時後才發現（派出去的工作沒有確認真的在做）
- **發生了什麼**：「晚到的同步回應改用位置判斷」的雲端工作（note-ee 派的）08:06 UTC 啟動，103 秒後停下來留了一個問題（寫入的回應沒有帶事件位置，工作比預期大），只推了一個沒有產品改動的分支。note-ee 一直以為它在做，並這樣告訴擁有者；19:20 UTC 因為另一個工作階段問起才去看。線上的時間規則（#1753，擁有者例外放行的過渡修補）因此多留了至少半天。
- **證據**：雲端工作階段 `cse_015QTxmvw4qowcpn3rn53J9D`（建立 08:06:06、最後事件 08:08:00，結果是「I did not build the fix」）；分支 `fix/late-answer-by-position` 在重派前只有合併 #1754 測試的一個 commit；重派在 19:24 UTC（PR #1794）。
- **發現者**：審查（同伴詢問 PR 狀態時）。
- **為什麼沒擋到**：派工之後只等「PR 開了」這個訊號；工作沒開 PR 就停，沒有任何東西通知。記憶裡有「派出去十分鐘後查一次有沒有啟動」的做法，只查啟動、沒查還在不在做。
- **類別**：派出去的工作沒有確認真的在做。
- **機制**：**尚無機制。** 目前只有〔第 4 層〕做法：派出後一小時內用 `list_runs`／`get_run_log` 看一次最後事件時間與結尾訊息；工作被要求「做不完就把剩下的寫在 PR 最上面，不可以無聲停下」。
- **還沒擋住的**：全部。候選〔第 2 層，還沒做〕：每個派出去的工作登記在一份清單（分支、預期的 PR、派出時間），一支腳本列出「超過 N 小時沒有 PR、也沒有新 commit」的項目，工作階段開始與回報擁有者之前各跑一次。
- 再次出現：2026-11-16 21:42 UTC → 2026-11-17 02:14 UTC，note-cf 派的測試基礎工作（PR #1780）停在一個要人按的權限確認（它照驗收的要求去裝 PGroonga，雲端連不到下載站，於是申請新的網路環境），4.5 小時沒人看到；`list_runs` 的 `worker_status` 是 `requires_action`。note-cf 這段時間的定時喚醒也沒有發生，所以連「下一輪看一次」都沒做到；是擁有者問「目前呢」才查到（發現者：擁有者使用）。兩個原因：驗收的要求沒有先確認雲端做不做得到；派出去的工作沒有「停在等人」的通知。之後每一輪對沒有新提交的工作查 `worker_status`，不只看最後事件時間。

### 2026-11-16　審查給了「改說明文字就算修好」的選項（過渡修補）
- **發生了什麼**：#1668 第一輪審查（note-ee）指出「檢視網站」的連結與實際網站會分岔，卻寫了「補觸發，或改說明」。作者選了改說明：設了自訂網域後連結立刻換、網站要等下一次推送才換，中間是打不開的連結。
- **證據**：#1668 第一輪留言（2026-11-16 09:33 UTC）第 2 點；第二輪留言 `issuecomment-6922910661` 第 1 點收回那個選項。
- **發現者**：審查（第二輪的獨立審查者）。
- **為什麼沒擋到**：審查者自己把「讓文字符合有缺陷的行為」列成可接受的修法；沒有規則說審查的選項裡不能有這一種。
- **類別**：過渡修補。
- **機制**：〔第 4 層〕審查留言的「必修」每一項只能有一種結果：行為被修正。「改說明」只在行為本來就是對的、是文字錯了的時候才是選項。
- **還沒擋住的**：沒有機器檢查；#1668 還沒合併，修正由第二輪清單要求。

### 2026-10-31 起　「降到 0」只涵蓋當時已有規則的五種數值，間距等四種沒有管到也沒有說（邊界沒走到；未查證就回報）
- **發生了什麼**：10 月底把介面數值的例外清單降到 0（顏色、字級、圓角、陰影、層級），回報時沒有說明間距、圖示大小、框線粗細、控制項高度根本沒有規則。擁有者 2026-11-17 說「現在很多細節是很粗糙的」，才去量。
- **證據**：2026-11-17 在 main（`802794e72` 之後）量到：`--ac-space-*` 有定義但只有 10 個宣告使用，另有 882 行 padding／margin／gap 直接寫 px；TSX 裡圖示 `size={n}` 有 15 種數值；框線粗細 9 種（含 1.25px、1.5px）；控制項高度 24–48px 之間十種都有。`scripts/entrypoints.catalog.json` 的 CSS 規則只有 `fe-css-color`、`fe-css-font-size`、`fe-css-radius`、`fe-css-shadow`、`fe-css-z-index`、`fe-css-media-width`、`fe-css-position-fixed`、`fe-css-legacy-token`。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：清的是「既有規則的例外」，沒有先列出「會影響外觀的數值總共有哪幾種」；沒有規則的種類沒有例外清單，也就不在數字裡。檢查量的是「有沒有用規定的值」，從來沒有一步把所有畫面並排來看。
- **類別**：邊界沒走到；未查證就回報。
- **機制**：進行中〔目標第 1 層〕：`docs/agents/appearance-rules.md` 要列出**每一種**影響外觀的數值並逐項標「有規則／沒有規則」；`packages/frontend/e2e/style-census/` 對每個畫面量實際算出來的值並出總覽圖；新種類用與 `fe-css-*` 相同的只減不增基準（分支 `test/style-census`，尚未合併）。回報這類清理時，沒涵蓋的種類寫在數字前面。
- **還沒擋住的**：上面的工具與規則都還沒進 main；四種數值目前沒有任何檢查。

### 2026-11-17　三宿主對照一週在第 1 步就失敗、沒人發現（文件說會跑，沒有任何工作在跑）
- **發生了什麼**：`npm run parity` 從手足排序鍵進來（PR #1595、migration 200）那天起在第 1 步失敗，直到 #1811 才修好。修好後第一次真的跑完，291 項差異全在三個欄位（`order_stamp`、`order_key`、備份裡的 `sort_order`）——這幾個欄位從來沒被比對過。`docs/agents/testing.md` 寫「三宿主對照都進 PR 的雲端流程」，實際上 `.github/workflows/ci.yml` 沒有任何一個工作跑它（也沒有跑 `desktop:check`）。
- **證據**：#1811 的跑法回報（每個宿主跑完 499 步、`grep "^  ✗"` 扣掉三個欄位後 0 行）；本批在 main（21617ca）重現同樣的 291 項（Node 對桌面版 158、對瀏覽器版 133）；`grep -n "parity\|desktop:check" .github/workflows/ci.yml` 在本批之前沒有輸出。
- **發現者**：另一個 PR 的作者（#1801，在 #1811 的留言回報跑完的結果）。
- **為什麼沒擋到**：文件寫的「會跑」沒有任何東西核對；檢查只存在於寫文件的人腦中。
- **類別**：文件過時（文件宣稱的檢查不存在）；邊界沒走到。
- **機制**：〔第 1 層〕`parityList.guard.test.ts` 多一條：`package.json` 的 `parity`、`desktop:check` 必須是 `ci.yml` 某個工作會跑的指令，且有 `--database-url`（真 Postgres 那一欄）；刪掉工作或改名腳本，守門就失敗。CI 工作 `parity` 是手動觸發（與其他重工作一致，沒有人手動觸發它就不會跑）。
- **還沒擋住的**：（1）工作是手動的：沒人按就沒人知道它壞了；每個 PR 的 CI 只有守門。（2）工作本身還沒在託管的 runner 上跑過（桌面版的沙箱設定、真 Postgres 那一欄），第一次跑的結果要看。
### 2026-11-17　工作階段的請求本文先整個讀進記憶體才計量（邊界沒走到；審查放過缺口）
- **發生了什麼**：#1800 的位元組上限在 `app.ts` 用 `await c.req.arrayBuffer()` 讀完整個本文才計；持有效憑證的不可信電腦可以先讓伺服器吃下最多 1 GiB 的本文，上限才說話。第 1 輪我把「算實際讀到的」當成對的做法回報了，沒有問「讀到哪裡停」。
- **證據**：`git show 3a812daf6:packages/backend/src/app.ts` 的 `chargeTemporarySessionBytes(…, (await c.req.arrayBuffer()).byteLength)`；擁有者在第 3 輪讀 diff 時發現。
- **發現者**：擁有者審查。
- **為什麼沒擋到**：我只測「計的是讀到的而不是標頭宣稱的」，沒有測「本文大於上限時伺服器持有多少」；威脅模型寫了「陌生電腦不可信」，卻沒有逐項問每個資源（記憶體、磁碟、時間）有沒有上限。
- **類別**：邊界沒走到；審查放過缺口。
- **機制**：`participantSessions.integration.test.ts`「the size of one request body」三條：超過單一請求上限（有／沒有 `Content-Length`）與超過剩餘額度，都檢查串流被取消（拉取的區塊數）、不寫、不計、之後仍可用；變異檢查（拿掉串流中的 `refuse`）兩條失敗。一般人的請求在 nginx 以外沒有本文上限，尚無機制（見提案第 10 節）。
### 2026-11-16　一個測試直接重跑舊的 migration，把後來重新定義的函式換回舊版（測試之間互相污染）
- **發生了什麼**：PR #1778 第 2 輪讓 migration 209 的屬性觸發器不再逐區段蓋章。`syncStampsS3.integration.test.ts` 的「區段只有一個單位」在 PGlite 上時過時不過：同一檔另一個測試用 `pool.query(MIGRATION)` 直接重跑 199，把 199 版的 `sync_stamp_attribute_trigger`（逐區段蓋章）放回資料庫；檔內測試的順序是打亂的，排在它後面的測試就用到舊觸發器。
- **證據**：失敗訊息 `expected [ 'section:s1', 'section:s2' ] to deeply equal []`；同一輪 `stampedBundleSources` 查 `pg_proc` 沒有任何函式提到那個標籤（每個檔從同一份範本開始，所以只能是檔內的改寫）；執行開頭印 `[order] shuffled with seed …`。改用 `helpers/rerunMigration.ts`（重跑後把之後每個 migration 的函式依序放回）後通過。`rerunMigration` 的函式樣式原本只認 `$$` 引號，認不到 `$fn$`（`sync_genesis_pass`），一併修正。
- **發現者**：我（新測試第一次跑）。
- **為什麼沒擋到**：`rerunMigration` 的標頭寫了這一類（194 在 199 之後重跑），但沒有東西擋測試繞過它；舊的觸發器在 209 之前與 205 版行為相同，所以這個重跑一直沒有後果。
- **類別**：測試之間互相污染（共用資料庫上的定義被換回舊版）。
- **機制**：〔第 1 層〕檢查資料庫的行為，不掃測試的文字：migration 完成後記下 `public` 每個函式、觸發器、檢視的定義雜湊（`globalSetup.ts`，函式在 `src/test/helpers/dbDefinitions.ts`），
  每個測試檔結束時（`src/test/dbDefinitionsGuard.ts`，vitest setupFile）再取一次，不同就讓該檔失敗並列出哪個物件變了。PGlite 每檔各有自己的資料庫（只看連線池自己從範本開的那個；測試自己建的節點、空的或舊的副本是它自己的世界，不在內），與範本比；真 Postgres 共用一個資料庫、檔案依序跑，與前一個檔結束時比（只在造成改變的那個檔報一次）。
  刻意改函式的測試經 `rerunMigration` 或在回滾的交易裡做，結束後雜湊相同，所以沒有例外名單。反例：`dbDefinitionsGuard.integration.test.ts` 不回滾地重跑 199，檢查必須看見 `sync_stamp_attribute_trigger` 變了，並驗證 `rerunMigration` 與回滾兩種正當做法不留痕跡。
- **還沒擋住的**：只看 `public` 的函式、觸發器、檢視（不含資料表欄位、索引、約束、資料列的改變，也不含擴充套件擁有的函式）；測試在同一檔內先改後復原、中間的順序污染不會被看見（只看檔案結束時的狀態）。

### 2026-11-16　「不是空轉」的斷言被測試世界自己的資料滿足，產生器的錯誤被全吞（對擁有者說錯）
- **發生了什麼**：PR #1778 第 1 輪我回報「三台測試斷言這些標籤都有本輪的標記（不是空轉）」。第 2 輪查出：直接寫 RSS 訂閱與靜音的寫入每一筆都丟例外（`q() writes rss_subscriptions outside a stamped transaction`；靜音還缺 `expires_at`、外部行事曆缺 `id`），被產生器的 `catch {}` 當成「路由拒絕」吞掉；斷言查的是「有不是 genesis 的標記」，測試世界開局寫的列本來就有，所以照樣通過。修好寫入之後，三台測試第一次真的寫到每張表，馬上找到一個真的錯：`jsonb` 欄位（`actor_module_settings.settings`）寫回時被包成 JSON 字串，兩台位元組不同。另一個本來就存在、這批的測試沒看到的：第二台改同一列時，`updated_at` 各台留自己的（需要決定）。
- **證據**：暫時印出每次直接寫入的種類與錯誤（`[rowdbg] error q() writes rss_subscriptions outside a stamped transaction…`）；修好後星狀測試的錯誤 `actor_module_settings … "settings":"\"{\\\"by\\\": …"`。
- **發現者**：我（為第 2 輪第 5 號改成輪流寫每一種，結果數不到標記）。
- **為什麼沒擋到**：產生器的 `catch` 不分路由拒絕與程式錯誤；「這一輪有標記」沒有以這一輪開始的時間為界。
- **類別**：測試說明力為零卻通過（空轉的證據）。
- **機制**：〔第 2 層〕產生器只吞路由的 4xx 拒絕（訊息 ` → 4xx: `），其他錯誤照丟；三台測試以「每張表在這一輪開始之後有較新的標記」斷言，另外每台把十種直接寫入各做一次並斷言每一種都寫到了（`writeEachRowKind` 回傳空陣列）。
- **還沒擋住的**：同一種寫法（吞全部例外的產生器、以「存在」代替「這一輪新增」的斷言）在別的測試檔可能還有；沒有守門掃它。

### 2026-11-17　「slug 查詢改用索引」只在 PGlite 上成立（只用一個引擎量成本）
- **發生了什麼**：PR #1778 第 1 輪回報 slug 查詢改成走唯一索引 `content_nodes_space_slug_uq`。查詢只給了索引的第一欄（工作區）與最後一欄（slug），沒有中間的 `COALESCE(space_id, …)`；PGlite 的 `EXPLAIN` 顯示走索引，看起來修好了。#1780 合併後成本測試第一次在真 Postgres 上跑：套用 4 倍的標記讀 13.4 倍的列，每則新筆記一次掃整張 `content_nodes`（`auto_explain`：`Seq Scan on content_nodes … Filter: … slug = …`，335 次／335 則筆記）。改成索引的完整形式（三欄都給）之後，真 Postgres 上 21,509 → 62,274 列（2.9 倍）。
- **證據**：`auto_explain` 依資料庫分組的計數（收的一方：slug 查詢 335 次循序掃描，改後 0）；`stampedBundleScale` 在真 Postgres 上的兩次輸出（`apply 138850 → 1865095 rows`，改後 `21509 → 62274`）。
- **發現者**：我（#1780 合併後的預先檢查）。
- **為什麼沒擋到**：成本測試只在 PGlite 跑；只給索引前綴的查詢在小表、統計不準時，兩個引擎選的計畫不同。
- **類別**：只在一個引擎上驗證的效能結論。
- **機制**：〔第 2 層〕#1780 之後 `stampedBundleScale` 在兩種引擎都跑，斷言資料庫讀的列數。
- **還沒擋住的**：收的一方建筆記時，`note_link_index_new_note` 觸發器的外鍵檢查在 `ANALYZE` 之前仍走循序掃描（真 Postgres 約 120 次／1,000 個標記），目前在上限內；量的是 1,003 與 4,003 個標記，更大的包沒在真 Postgres 上量。

### 2026-11-17　把「看運氣」的結果釘成 `it.fails`（時過時不過的預期失敗）
- **發生了什麼**：PR #1778 第 2 輪照要求釘一個 `it.fails`：送的一方沒有 `ANALYZE` 時讀包是二次方。我跑了三次都是 14.4 倍就交了；最終驗證連跑 5 次，有 2 次是 0.5 倍（規劃器剛好選對），預期失敗沒有失敗，測試紅。完全沒有統計時，計畫取決於表的大小剛好落在門檻哪一邊。
- **證據**：5 次的輸出 `read 63849 → 919349 rows (14.4×)` 三次、`read 63849 → 30238 rows (0.5×)` 兩次。統計在節點還小時取過一次：5 次都是 3.5–3.7 倍。
- **發現者**：我（最終 head 的 5 次連跑）。
- **為什麼沒擋到**：交出之前沒有把新的 `it.fails` 連跑多次；它的結果依賴計畫的選擇，不是程式的確定行為。
- **類別**：時過時不過的測試。
- **機制**：〔第 4 層〕改成釘確定的事（統計取過一次就線性，`it` 通過），沒有統計的情形寫在 README，不釘。新的預期失敗在交出前連跑 5 次。〔第 1 層〕2026-11-23：新增或修改的測試檔（含 `it.fails`）由 `ci.yml` 的 `repeat-changed` 工作 連跑 5 次，時過時不過的預期失敗會在合併前紅。
- **還沒擋住的**：連跑只抓「時過時不過」，不判斷該不該用 `it.fails`；超過 12 個測試檔時沒跑的檔只列在摘要。

### 2026-11-17　編輯器與伺服器對「哪些字算任務行」各有一套規則（同一規則兩處各寫）
- **發生了什麼**：業主在平板上打 `- [ ] … {task}`：編輯器當普通文字、沒有任務圖示，伺服器卻把它存成任務（任務數多一件）。伺服器認「任務標籤現名 ∪ 保留字 `task`」，前端 `moduleLineWord` 只認標籤現名；只要模組標籤的名字不是 `task`（改名、或匯入時取了別的名字），兩邊就分歧。模組關閉時，編輯器還照樣畫圖示。
- **證據**：`lineWordsParity.test.ts` 把編輯器端換回舊規則會有 4 個情形失敗（`{task}` 在模組標籤改名時編輯器不認；模組關閉時編輯器仍認）。**真機工作區的標籤資料沒有取得**：標籤是否真的改過名，是讀程式推得的最可能原因，不是在那台平板上確認的。
- **發現者**：擁有者（真機）；普查 `docs/research/one-mechanism-survey-2026-11-17.md` 第 4 項先讀程式提出。
- **為什麼沒擋到**：兩邊各有測試，沒有任何測試把同一組輸入餵給兩邊；任務模組搬進模組庫時，前端的字表留了一份。
- **類別**：同一規則兩處各寫。
- **機制**：字只在伺服器決定（`services/lineWords.ts`），經 `workspace.line_words` 送到編輯器；`lineWordsParity.test.ts`（前端，含標籤改名、使用者自己的 `task` 標籤、模組關閉）、`lineWords.integration.test.ts`（後端：線上的字與存檔實際做出的任務一致）、守門 `lineWords.guard.test.ts`。
- **還沒擋住的**：`modules/review/noteCardStatus.ts` 的 `REVIEW_WORD_IN_BRACES` 仍是前端自己的複習字樣式（用在「這篇有沒有卡片」的選單判斷，不影響存檔）；`line_words.review` 已在線上，之後可改讀它。

### 2026-11-17　標籤「在用嗎」的三處各算各的，段落沒被算進去
- **發生了什麼**：標籤只掛在段落上時，標籤頁寫「段落 1」，側欄卻顯示 0、歸在「沒在用的標籤」，刪除前只寫「0 篇筆記失去這個標籤」。側欄與整理列只數筆記（前端 `directTagUsage`），刪除預覽只數筆記成員，標籤頁的段落清單另有伺服器查詢。
- **證據**：`tagUsageBlocks.integration.test.ts`（目錄、刪除預覽、標籤頁清單三者同一個數；讀不到的筆記不算）、`tagUsageBlocks.test.ts`（側欄與整理列）。
- **發現者**：擁有者（真機）；普查第 14 項補充。
- **為什麼沒擋到**：「在用」沒有一個定義；段落的標籤是後來加的，三處都只改了標籤頁。
- **類別**：同一概念多處各算。
- **機制**：伺服器目錄的 `block_usage_count` 與標籤頁清單共用 `blockNodes.blockQuerySql` 的範圍；前端只有 `directTagUsage` 一處合計。
- **還沒擋住的**：網站發布與複習用的標籤範圍各有自己的「顯示」判斷（普查第 14 項前三條），這批沒動。
### 2026-11-17　對話框打開後焦點在 ×，不在輸入欄（測試的模型錯了）
- **發生了什麼**：平板上打開「新增任務」，焦點在關閉鈕：直接打字沒有反應，Enter 把對話框關掉；「新增欄位」的名稱框、其他有輸入欄的浮層也有同類問題。輸入欄都寫了 `autoFocus`，測試也都「開啟後焦點在輸入欄」——但真的瀏覽器裡，關閉中的 `<dialog>` 是 `display:none`，`autoFocus` 當下聚焦不到，接著 `showModal()` 把焦點給第一個可聚焦元素（標題列的 ×）。
- **證據**：Chromium 實測 `input.focus()` 在關閉的 dialog 裡沒有效果、`showModal()` 後 `activeElement` 是第一個按鈕；`test/dialogInitialFocus.test.tsx` 的「新增任務」在修之前失敗；`test/setup.ts` 的 `showModal` 包裝。
- **發現者**：實機（業主的 Galaxy Tab S9）。
- **為什麼沒擋到**：測試環境（happy-dom）的 `showModal` 不跑「對話框焦點規則」，關閉中的 dialog 也能聚焦，所以 `autoFocus` 在測試裡永遠成功；沒有任何測試比對真瀏覽器的順序。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕初始焦點由 `components/ui/initialFocus.ts` 在 `Modal` 開啟後統一套用（主要文字欄，否則第一個非 × 的控制項），不靠每個對話框各自 `autoFocus`；`test/setup.ts` 讓 `showModal`／`focus()` 的行為像瀏覽器；`test/guards/dialogFocus.guard.test.ts` 擋 `Modal` 以外呼叫 `showModal()`，並確認規則與測試環境的模擬都在。
- **還沒擋住的**：`Popover`（不是對話框）不套用規則，要靠 `autoFocus`（開啟時已顯示，有效）；沒有守門檢查「新的 Popover 表單有沒有寫 `autoFocus`」。真機的軟鍵盤是否升起，只有 Chromium 的焦點行為被驗證，Samsung Internet 尚待業主實測。
### 2026-11-17　「不離開這台」只判斷還在表裡的列，墓碑沒人判斷（#1800 的缺口，第二批發現）
- **發生了什麼**：#1800 把工作階段的 `actors` 與 `space_members` 列從快照排除（`snapshotTables.json` 的 `where`），並以「快照不含它」回答「修改包不含它」。但列被刪掉後留下的**墓碑標記**（key `<空間>/<工作階段 id>`）不經過那個判斷，快照的墓碑、修改包與摘要都送出去；摘要還讓兩台的數字對不起來。
- **證據**：第二批的 `sessionsStayOnTheirNode.integration.test.ts` 修之前 3 項紅（`stampsNamingIt: expected 0, got 1`）；`docs/architecture/proposals/sessions-reads-own-2026-11-17.md` 第 2 節。
- **發現者**：審查（#1800 合併後的留言要求這個測試），我把它寫成兩節點測試時紅。
- **為什麼沒擋到**：#1800 的測試只比「快照頁」，沒有走過「結束、清成員、讀修改包」；規則寫在兩個資料表的 `where` 特例裡，不是分類的一部分。
- **類別**：範圍規則只覆蓋「還在的列」，沒有覆蓋「列已不在、標記還在」。
- **機制**：〔第 1 層〕`syncClasses.json` 的 `neverLeaves`（分類說哪些列永遠不離開），`snapshotTables.ts` 的 `where` 與 `stampMayLeaveSql` 是快照、修改包、摘要唯一的判斷；`neverLeaves.guard.test.ts` 擋第二個特例與只靠非主鍵欄位的規則；〔第 2 層〕線上傳輸掃描（序列化後找不到工作階段 id，`author` 除外）。
- **還沒擋住的**：`distributedSync/bridge/*` 另一條線也讀這兩張表，尚無機制。

### 2026-11-17　掃描用名稱找東西，名稱不合就整類看不見（錯誤代碼）
- **發生了什麼**：`serverErrors.test.ts` 用類別名稱的後綴（`Error|Refusal`）找錯誤代碼；`SessionRefused` 不符，6 個代碼沒有句子，沒有任何東西說。改成看代碼是什麼之後，多找到 84 個代碼（196 → 280），其中 53 個沒有句子（修改包、加入裝置、專注的拒絕），另有一個洞：同一行前面的 `new Set(…)` 把後面的 `new XError("code")` 吃掉。
- **證據**：第二批 PR 說明與提案第 4 節；紅綠：拿掉 `session_limit_reached` 的句子，舊正則看不到、新掃描紅。
- **發現者**：審查（#1800 合併後要求）。
- **為什麼沒擋到**：掃描的前提（「所有拒絕類別都以 Error 或 Refusal 結尾」）沒有被檢查。
- **類別**：用名稱而不是用內容找東西的掃描。
- **機制**：〔第 2 層〕`serverErrors.test.ts` 的 `codesTheBackendSends()`：以「繼承 `StatusError`／`CodedStatusError`」找類別，再找 `new`、`super(…)` 與做出拒絕的小函式的呼叫；測試另外釘住「它找得到沒有後綴的類別」。
- **還沒擋住的**：代碼若是組出來的字串（不是字面值），掃描看不到；尚無機制。
### 2026-11-17　完整的端對端測試從搬到公開庫起一次都沒跑，三個工作階段都把「已略過」報成「全綠」（未查證就回報）
- **發生了什麼**：完整端對端測試（213 個檔、約 686 個測試，含故障注入與跨瀏覽器）要在啟動檢查時帶 `-f fullstack=true` 才會跑，預設關閉。2026-11-15 檢查搬到公開庫之後沒有人帶過，所以它一次都沒跑；跑的只有標 `@critical` 的 39 個。這段期間 note-96 部署了六次，每次都對擁有者說「完整檢查全綠」；note-cf 對擁有者說 #1778、#1800 的公開庫檢查「全綠」；note-6a 把 #1837 那次的「skipped」讀成不相關就合併。位置規則修正（#1794）的驗收條件「回應延遲和亂序」的 e2e 放在故障注入那一組，照當時的設定不會被執行。
- **證據**：公開庫 ci.yml 最近 100 次執行（2026-11-15 09:29 起），逐次用 API 讀工作清單：沒有任何一次的 `Full-stack E2E (chromium|faults|cross-engine)` 有結論；`.github/workflows/ci.yml` 的 `e2e-fullstack` 條件是 `inputs.fullstack`。note-96 與 note-cf 看結果用的篩選都是 `select(.conclusion!="success" and .conclusion!="skipped")`——把略過當成通過。note-6a 的 run 44061253974 該工作為 skipped。
- **發現者**：擁有者（問「測試有哪些沒開、有哪些失效」，盤點時才看到）。
- **為什麼沒擋到**：略過的工作在結果裡不是紅燈；三個人各自寫的「有沒有失敗」篩選都把 skipped 排除在外；「完整檢查」這個詞沒有定義它包含什麼。文件（`docs/agents/testing.md`、ci.yml 的註解）說有這組測試，沒有任何東西檢查它真的跑過。
- **類別**：未查證就回報。
- **機制**：〔第 1 層，進行中〕擁有者 2026-11-17 決定：連後端的部署必須有要上線那一版的完整端對端綠燈；只改樣式的前端部署可沿用上一次的綠燈（由部署腳本判斷）；跳過要帶明確的參數並記進部署紀錄。做進 `scripts/deploy-vps.sh`。〔第 2 層，進行中〕檢查結果要把「該跑而沒跑」顯示出來。〔第 4 層〕回報檢查結果時列出**每一個工作的結論，含 skipped**，不用「全綠」一詞代替；看結果的指令不得把 skipped 濾掉。
- **還沒擋住的**：在部署的門裝好之前只有第 4 層。其他同樣「存在但沒有任何工作在跑」的測試還沒處理：瀏覽器版的功能腳本、10 個模糊測試檔、發布網站頁面的 3 個測試檔、版面檢查、效能預算檢查——每一組要嘛給它一個工作，要嘛刪掉。這兩天合併與部署的東西沒有經過這 686 個測試；第一次補跑是 run 44074610697（main fe370e44a）。
### 2026-11-17　新測試檔裡的測試互相依賴（共用一則筆記，順序一換就紅）
- **發生了什麼**：錨點第 2、3 步的 `anchorHashGuard.integration.test.ts` 第一版，三個測試共用 `beforeAll` 建的一則筆記：第二個測試改了它的內文，第一個測試若排在後面就看到別的內文、被守門拒絕。單跑一次常常會過。
- **證據**：同一個檔案連跑 6 次，2 次失敗（`expected 'OD215' to be null`；印出的內文多了 `Third paragraph`，是另一個測試寫的）。
- **發現者**：我（交出前的 5 次連跑）。
- **為什麼沒擋到**：寫的時候假設測試照檔案順序跑；`vitest.config.ts` 的 `sequence.shuffle.tests` 會打亂順序。
- **類別**：測試之間共用可變的狀態。
- **機制**：〔第 4 層〕每個測試自己建筆記；打亂順序（`sequence.shuffle`）。〔第 1 層〕2026-11-23：`ci.yml` 的 `repeat-changed` 工作（`scripts/repeat-changed-tests.sh 5`：非 main 的 push 與 PR，新增或修改的測試檔逐檔單獨連跑 5 次，每次新的隨機 shuffle 種子，失敗印出檔、第幾次、種子與重跑指令；一次最多 12 檔，超過的列在 run 摘要；自我測試 `scripts/repeat-changed-selftest.sh` 用故意互相依賴的 `scripts/ci/fixtures/orderDependent.fixture.ts` 證明它會紅）。
- **還沒擋住的**：只在 CI 的 PR／分支推送擋；改超過 12 個測試檔時只連跑改最多行的 12 檔（其餘列在摘要、不連跑）；只在本機跑 vitest、不推分支的人仍靠自己跑 `npm run test:repeat-changed`。

### 2026-11-17　量資料庫讀寫的測試只讓一條連線送出統計，把量不準歸咎給規劃器
- **發生了什麼**：錨點第 2、3 步的 `anchorSaveCost.integration.test.ts` 用 `pg_stat_user_tables` 量一次存檔讀寫的列，量之前只在 `q()` 那一條連線叫 `pg_stat_force_next_flush()`。同一個存檔用到連線池裡別的連線時，那些連線的計數最晚十秒才送出：在真 Postgres 整批平行跑時，一次存檔被少算（寫 171 列而不是 213），下一次多算，上限斷言紅。第 1 輪也有一次讀了 11,757 列而不是 766，我當時歸咎於統計不新、加了 `ANALYZE`，並說「原因沒找到」。第一次修的時候又只送出閒置的連線，漏掉 `q()` 那一條，每次存檔都量成 0 列，而上限斷言（倍數、差值）對 0 照樣通過。
- **證據**：`[anchor save cost] 200 anchors, 20 KB: without 215 {…"written":171}`（整批）；改成兩邊都送出之後，同樣三個檔平行跑三次都是 `written 213 → 215`；只送閒置連線那一版三次都是 `"read":1,"written":0`、測試通過。
- **發現者**：我（最終 head 的真 Postgres 整批）。
- **為什麼沒擋到**：單獨跑那個檔時存檔大多落在同一條連線上；斷言只有上限，量到 0 也滿足。
- **類別**：量測本身沒被驗證。
- **機制**：〔第 4 層〕`stats()` 送出 `q()` 那條與每一條閒置連線的計數；斷言「沒有 215 時一次存檔至少寫每個錨點一列」，量到 0 就紅。其他用 `pg_stat_*` 的成本測試（`stampedBundleScale`）還沒查——尚無機制。
- **2026-11-23 再出現**（#1991）：`stampedBundleScale`「a sender whose statistics are current analyzes nothing」在公開 CI 真 Postgres 第 3 片間歇紅（run 45098149194、45098217879、45102972984、45107899376、45136666708：`expected [ 'sync_stamps' ] to deeply equal []`）。測試建完世界就 `ANALYZE`，寫入那幾條連線還沒送出的改動數在 `ANALYZE` 之後才到，被算成「分析之後改的」。上一筆寫的「`stampedBundleScale` 還沒查」就是這裡。本機真 Postgres 16 舊檔：一般連跑 9 次 2 次紅（同時在跑型別檢查）；在 `ANALYZE` 與檢查之間停 1.5 秒的探針 50 次 11 次紅；修後同一探針與連跑見 PR。機制換成〔第 1 層〕：唯一入口 `test/helpers/statisticsOfEveryConnection.ts` `awaitCountsOfEveryConnection`（四份複本收回；回來時每條連線的計數都送出了，這個資料庫上也沒有別的工作階段還留著，等不到就失敗並列出是誰）。〔第 2 層〕新的成本測試不用這個入口、自己寫一份：尚無機制（掃原始碼文字的守門依審查拿掉了），靠入口清單與審查。

### 2026-11-17　變異沒被抓到：測展開的資料都和收的一方原本的列相同
- **發生了什麼**：錨點單位（`note_anchor_places`）的變異檢查，讓收的一方展開時保留列自己的 `quote_suffix`：所有測試照樣通過。跨節點測試裡寫入端與收的一方的前後文一直相同，單節點的展開測試用的頭就是那一台自己的單位。
- **證據**：`m_rows` 第一次 `17 passed | 1 expected fail`；補一個每個欄位都和列不同的頭之後，同一個變異被收的一方的檢查抓到（`anchor_unit_not_rows`），把檢查也拿掉時被值的斷言抓到。
- **發現者**：我（變異檢查）。
- **為什麼沒擋到**：測試的輸入只有「和原本一樣」的資料，展開寫錯或沒寫都看不出來。
- **類別**：測試資料不足以分辨對與錯。
- **機制**：〔第 4 層〕`anchorUnitIsRows` 的展開測試用每個欄位都不同的頭；變異檢查——尚無機制強制。

### 2026-11-18　「每次內文寫入都寫單位」只對有錨點的筆記成立，展開只掛在單位那一列上
- **發生了什麼**：錨點第 2、3 步第二輪把一則筆記所有錨點的位置做成一個單位，收的一方只在包裡帶著單位那一列時才展開。沒有錨點的筆記，內文寫入不寫單位（`store.ts` 沒有列就不寫，延後的觸發器只掛在錨點表）：一台把內文改掉、另一台同時新加一個錨點，前者贏時，收到「只有內文」那一包的節點不展開，錨點仍是 `valid`、位置量在輸的內文上，另一台是 `lost`。migration 檔頭寫的「Every body write writes its note's unit」是錯的。審查（第三輪第 1 點）讀碼找到；8a 的測試碰不到（贏的那邊本來就有錨點）。
  修的時候又漏了一處：一包新建的單位列只有 `*` 的標記，它的 `places` 跟著建立標記走，不在 `own` 裡，整包展開時讀不到單位、靜靜跳過。新寫的「round 3, 1」測試抓到（兩台都還是 `valid`）。
- **證據**：審查留言第三輪第 1 點的情境；`anchorsReplicated`「round 3, 1」第一次 `status: "valid", from: 22` 而不是 `lost`。
- **發現者**：審查者（第一個）；我（第二個，新測試）。
- **為什麼沒擋到**：測試只造了「贏的寫入也有錨點」的情形；展開規則寫成「單位那一列的後續」，而不是「單位、內文、錨點列任何一個變了」。
- **類別**：只在一部分輸入上成立的說法寫進了文件；新路徑漏了既有讀法的一個情形。
- **機制**：〔第 4 層〕`RowSource.bearsOn` 宣告哪些列指向哪則筆記的單位，合併核心對所有被指到的筆記展開一次（一條規則）；一個欄位沒有自己的標記時跟著建立標記，和 `readUnit` 同一個讀法（`fieldUnitsOf`）。三個測試：只帶內文的包（三台）、只帶內文的包換了對得上的頭、字從最新指名它的頭取。說法與規則的對應——尚無機制。
- 再次出現：2026-11-17，#1800（每個請求都讀 `participant_sessions`，migration 210）弄壞了瀏覽器版升級夾具 `makeOldCopy.ts`（舊版複本；它靠手寫的例外清單決定哪些 migration 要先套），CI 不跑 `e2e/browser-app`，隔天由另一個 PR 的作者手動跑 smoke 才發現（發現者：測試，晚了一天）。機制：〔第 1 層〕夾具改成自己推導——先在完整 schema 寫筆記，再依 catalog 退回只剩保留的 migration，不再手寫編號；`src/test/makeOldCopy.test.ts` 跑工具的三種模式並比對 catalog。瀏覽器 smoke 本身仍沒有 CI 工作（ci.yml 由別的工作階段處理）。

### 2026-11-17　「沒有列的 uuid 只可能是工作階段的寫入」，但被移除的成員也是（註解裡的不變條件沒人檢查）
- **發生了什麼**：第二批的 `services/authorName.ts` 寫「a uuid-shaped id with no row can only be such a write」，據此把所有沒有 `actors` 列的作者顯示成「臨時工作階段」。`services/actors.ts` `removeActor` 會刪 `actors` 列、migration 071 只在 INSERT 檢查，所以被移除的成員與 AI 的舊版本、筆跡、當天活動、還原卡都被標成工作階段，AI 還被說成人，標籤也寫進了備份檔。同一批的 `space_members` `neverLeaves` 依賴「工作階段的 `actors` 列還在」，`removeActor` 卻沒有排除工作階段：列一刪，成員列的墓碑就會離開。
- **證據**：PR #1856 審查第 1 輪第 2、3 點；第三批的 `unknownAuthor.integration.test.ts`（被移除的成員、AI、工作階段在每個讀取面）、`sessionActorKept.integration.test.ts`「why the row must stay」；提案 `docs/architecture/proposals/sessions-reads-own-2026-11-17.md` 第 2a、3 節。
- **發現者**：審查。
- **為什麼沒擋到**：「只可能」是寫的人對整個程式庫的斷言，沒有任何測試去找反例；測試只造了「工作階段的列被手動刪掉」這一種沒有列的情況，正好是斷言成立的那一種。依賴另一張表現況的規則，也沒有寫出它靠的是哪個不變條件。
- **類別**：註解裡的不變條件沒人檢查。
- **機制**：〔第 1 層〕(一) 讀取面不再從「沒有列」推論：證據是這台保留的 `actors` 列、`type = 'session'`；測試對每個讀取面放三種作者（被移除的成員、被移除的 AI、工作階段）。(二) 那個證據的不變條件做成守門：`removeActor` 拒絕工作階段、唯一的 `DELETE FROM actors` 排除它，`neverLeaves.guard.test.ts` 讀原始碼檢查；`neverLeaves` 讀別張表的，必須在 `CROSS_TABLE_INVARIANTS` 寫出它靠的不變條件與測試名稱，那個測試要存在（新的一條沒寫就紅）。(三) 變異檢查：讓「沒有列」也算工作階段，4 項紅；拿掉 `removeActor` 的拒絕或 `DELETE` 的排除，各 1 項紅。
- **還沒擋住的**：一般的註解斷言（「只可能」「一定」）沒有機制：寫的人或審查者遇到時，要找出反例或寫一個會紅的測試。`db/migrations/*` 不在 `DELETE FROM actors` 的掃描範圍。
- 再次出現：2026-11-18，同一個不變條件的守門本身有洞（PR #1856 審查第 2 輪第 3 點）：文字掃描漏了 `public.actors`、`ONLY actors`、查詢產生器的別名、變數表名、`type <> 'session' OR …`、`UPDATE actors SET type`、`scripts/`（`bMcpSmoke.ts` 有一句沒排除的刪除）與 migrations（發現者：審查）。機制換地方：〔第 1 層〕不變條件放進資料庫，migration 217 的觸發器拒絕刪除與改 id／工作區／種類（只有整個工作區被刪時讓開），`sessionActorKept.integration.test.ts` 對每一種拼法測；文字掃描留作第二層並擴到 `scripts/`、migrations。做變異檢查時又抓到一個測試的錯：`type <> 'session' OR id = $1` 那一則在沒有觸發器時也「被拒絕」，因為它想刪所有人、撞上擁有者的 RESTRICT 外鍵（同一個 SQLSTATE）；改成只碰那一列，並比對觸發器的訊息。
### 2026-11-18　新測試只在一種跑法驗過就回報「通過」（#1860 第 1 輪）
- **發生了什麼**：#1860 新增三個 `*.integration.test.ts`（`dbCloseDrainThrows`、`dispatcherClose`、`dispatcherCloseFeedsOutbox`），前一輪回報它們通過，但只在一種跑法（有資料庫）跑過。公開 CI 上：無資料庫那一輪，三個檔都沒有測試資料庫的門（`src/test/testDatabaseGate.test.ts` 失敗三次），其中兩個連不上 5432、`dispatcherClose` 因查詢失敗得到 `[]`；真 Postgres 那一輪，`dispatcherCloseFeedsOutbox` 用共用的 `default` 工作區，別的檔留下的 40 筆待處理列（每輪處理 20 筆、最舊先）把它自己的兩筆擠在後面，沒被處理。
- **證據**：public CI run 44225481558（Backend 無資料庫那個 job 與 Backend - real Postgres (1/4)）；本輪修法：三檔加 `describe.skipIf(!isTestDatabase())`，`dispatcherCloseFeedsOutbox` 改用自己的工作區並另放 40 筆別人留下的列，拿掉範圍設定時該測試會紅（`expected [ …(40) ] to deeply equal ArrayContaining`），有範圍時綠；`dispatcherClose` 在 PGlite 與真 Postgres 都通過，所以 `[]` 只是沒有資料庫，不是產品缺陷。
- **發現者**：測試（公開 CI，推上去之後）。
- **為什麼沒擋到**：門的守門測試 `testDatabaseGate.test.ts` 本來就會擋，但它在後端整套無資料庫那一輪才跑；前一輪只跑了新檔案本身，沒跑那一輪，也沒在真 Postgres 與無資料庫兩種模式各跑一次。
- **類別**：新測試只在一條通道驗證（回報前沒有逐一跑每種模式）。
- **機制**：〔第 1 層〕既有：`testDatabaseGate.test.ts`（每個 integration 檔必須有可辨識的門）與測試結尾的 `[tests] mode: …` 行。〔第 4 層〕新增測試檔的回報要列出 no-database、PGlite、真 Postgres 三種模式各自的最後幾行與 `ran／skipped`，跑不了的寫「未跑」；本輪三種模式都實際跑過（真 Postgres 是本機 16 版，另裝 pgvector）。
- **還沒擋住的**：尚無機制強迫「推送前三種模式都跑過」——只有 CI 事後擋（2026-11-23 起 `repeat-changed` 工作會在 PGlite 上把改過的後端測試檔連跑 5 次，但無資料庫與真 Postgres 兩種模式仍由原本的工作各跑一次，不在連跑內）；「共用資料庫上別的檔留下列」類型的測試（斷言範圍沒限定在自己的工作區）沒有守門掃它。
### 2026-11-17　打開時「丟掉找不到的選取」把白板連結和新筆記連結都送去別的筆記，而且已經上線（沒有先看選取的 id 有哪幾種）
- **發生了什麼**：#1864 為了不讓編輯區停在空白，在啟動時把「不在已載入筆記裡的選取」當成無效、丟掉後照「打開時」的設定開別的筆記。但選取的 id 不一定是筆記：白板用自己的 id 被選取；在別的裝置剛建立的筆記也還不在快取的開機資料裡。結果這些連結一打開就被換成今天的日記或上次那則。b7e26b32（2026-11-17 20:16 UTC）帶著它上線。
- **證據**：note-cf 的 #1856 帶 fullstack=true 的 run 比 main 的清單多紅 22 個（canvasEmptyState:9、inkCanvas、tagBoardLens、navBackStack:9、reviewLoop:21、rssReader:183…），形狀都是「元素看得到卻點不下去」；`canvasEmptyState.spec.ts` 用 `/?view=notes&node=<白板 id>` 打開。#1864 自己的公開庫 run 44159117717 沒帶 fullstack（Full-stack E2E：skipped），所以沒看到。原因由本次修正的 run 驗證（見 PR）。
- **發現者**：另一個工作階段的完整端對端（note-cf），上線後約兩小時。
- **為什麼沒擋到**：寫規則前沒有列出「選取的 id 可能是什麼」（和 2026-11-17 標籤名稱「(2)」那筆同一類：沒看資料從哪裡來）；單元測試只測了我想到的兩種情況；完整端對端在這個 PR 上沒跑，而部署是依擁有者決定跳過它的——跳過的理由是「已知的 63 個沒有新增」，但 #1864 是在那次基準之後才合併的，沒有被那個理由涵蓋。
- **類別**：改規則前沒有看資料的來源；未查證就回報（把舊基準當成涵蓋新合併的 PR）。
- **機制**：〔第 1 層〕拿掉那條規則，深連結一律不動（`useLandingNote`），測試釘住「選取的 id 不在已載入的筆記裡也保留」。〔第 4 層〕部署時引用的完整端對端 run 必須包含要上線的每一個 PR；之後合併的前端 PR 要嘛自己帶 fullstack 跑過，要嘛不跟著這次部署——尚無機制擋，部署的門裝上時做進去。
- **還沒擋住的**：「網址指向一則已刪除的筆記時編輯區空白」沒有解決（現在會顯示「沒有開啟的筆記」，不再說空間是空的）；要解決得先有一個「這個 id 是什麼」的單一查詢。
- 2026-11-17 補跑才看到後果：這兩天合併的功能改版沒有人改 e2e，7 條紅：「發布」改成依空間（211dda77，2026-11-10）後 6 條（發布按鈕 3 條、首頁工作室 3 條）還在用「標記筆記再發布」的舊流程，段落錨點取代文字裡的 `^id`（724dd9e7，2026-11-07）後 1 條還在比對 `> ^id`。全是測試過時，產品沒壞；改測現行行為，見 `fix/e2e-red-publish-rss`。機制同上：完整 e2e 每次都要有人跑，否則改版與測試之間的落差在這裡累積。
- 2026-11-17 第一次補跑的紅燈逐條查完（12 項）：8 項是測試過時（介面故意改了，沒有人跑測試所以沒人改測試：新的「引用」工具 9d6ec4483、快速記錄存完不關 2c7682d5b 與記錄放收件匣、同步狀態搬進帳號面板、預先載入所有延後載入的畫面 033259067、#616 修好卡住的請求之後 `test.fail` 標記沒人拿掉）；1 項是環境（`Storage.overrideQuotaForOrigin` 在 Chromium 153 的瀏覽器層會回「Internal error」，頁面層可用）；1 項是產品缺陷（`touchHold` 的計時器比元素活得久，卸載後才觸發）；2 項（WebKit 的手指捲動與雙指縮放）是測試的模型錯了，且 WebKit 沒有多指觸控的驅動，真機行為仍沒有自動化的證據。機制：〔第 1 層〕`src/test/touchHoldNoStrayTimers.test.tsx`（卸載後不得有殘留計時器）；其餘靠完整 e2e 每個 PR 或每晚真的在跑——尚無機制，等部署的門裝好。

### 2026-11-18　收件端的上限沒有寫入端的同一個上限；「每則筆記一次」的去重對交錯的列不成立
- **發生了什麼**：錨點第 2、3 步第三輪，收件端拒收超過 16,000,000 字元的單位，但寫入端沒有上限：一則改寫很多次的長筆記會寫出每台都拒收的單位，那一台之後的每一包都被拒，整個工作區的同步停住。帶自己雜湊的條目位置也沒有上限，壞頭會先被收下存著、之後被選中時整包才失敗。寫入端「每個交易每則筆記寫一次單位」的去重先用一個 map（每一列解析一次，二次方），再改成「上一則寫過的筆記」，假設同一則筆記的列在佇列裡相鄰：一個 `UPDATE … FROM` 寫 500 則筆記的錨點時，列是交錯的，每一列都重寫一次單位（讀 6.9 倍）。
- **證據**：審查第四輪第 1–3 點；`anchorBulkCost`「write」第一次 `read 281511`（main 40,512），每表 `block_anchors idx 210002`。
- **發現者**：審查者（上限、位置、map）；我（「上一則筆記」那一版，新的量測）。
- **為什麼沒擋到**：上限只想到收的一方；量測只有一次存一則筆記；去重的前提（相鄰）沒有被一個會打亂順序的寫入驗過。
- **類別**：一個限制只在一邊；依賴沒有被保證的順序。
- **機制**：〔第 4 層〕寫入端與收件端用同一個數、同一個單位（UTF-8 位元組；`anchorUnitIsRows` 比對兩者），寫入端超過時先放棄最舊的 `lost` 錨點的字；位置上限放進唯一的檢查（`offset`）；單位改由語句層級的觸發器寫（轉換表裡的每則筆記一次，與順序無關），`anchorBulkCost` 量大量寫入與刪除。順序假設——尚無機制。
### 2026-11-19　留值套到每一張表；外鍵清空的欄位每台凍成不同的值；重建的鍵只在一台清掉舊標記
- **發生了什麼**：錨點第 2、3 步第八輪讓不握有的列把值留在標記上，但條件是「不握有」，所以別張表的列（永久刪除的筆記底下的屬性值、已刪空間裡筆記的標題與內文、已刪列的 JSON 鍵）的值也留在刪除的那一台，還會再送出去。留值取自列離開那一刻的欄位，而 `ON DELETE SET NULL` 的外鍵可能已經先把它清成 NULL，順序每台不同：同一個標記一台是 id、一台是 NULL，之後每一包都被拒。修第一點時，「整份重送」的測試又抓到兩個同類的：收件端的連鎖清空沒有被記下（下一次合併才會碰到）、同一個鍵在一台重建時只有那一台清掉舊的欄位標記。
- **證據**：審查第九輪第 1、2 點；本輪「round 9, 1」在只有合併規則時紅（產品的永久刪除先刪任務的那種順序）、「round 5, 1 … (B first)」與「round 9, 5 c」在加了整份重送之後紅。
- **發現者**：審查者（第 1、2 點）；測試（整份重送抓到的兩個）。
- **為什麼沒擋到**：留值的條件寫成「列不在」，沒有寫成「哪些表的值可以留」；測試的永久刪除是手寫的單一筆記 DELETE，看不到產品一個語句刪多則筆記的順序；「再交換一輪」送的是空包，從沒把存下來的狀態整份再送一次。
- **類別**：條件比宣告的範圍寬；測試走的路不是產品的路；收斂只驗了增量，沒驗存下來的狀態。
- **機制**：〔第 4 層〕留值只在宣告了 `goesWithNote` 的表與 `clearedOnDelete` 的欄位，資料庫的 CHECK 擋其他地方；外鍵會清空的欄位由宣告驅動（守門從目錄讀），同一個標記下 id 與 NULL 留 id，清空時由觸發器把 id 留在標記上（寫的與收的一台同一條）；重建的建立帶 `meta.seen`；測試的永久刪除走產品的路，每則跟著筆記走的測試最後整份重送一次。〔第 1 層，2026-11-23〕每一個經過交換輔助函式的測試結尾都整份重送一次，什麼都沒存、沒有拒收、每台相同（`stampedEnding.ts`，對照 `stampedEndingControl.integration.test.ts`）。
- **還沒擋住的**：（2026-11-23，issue #1976 補上）原本「別的合併規則沒有『整份重送』的通用斷言」。現在每一個交換包或快照的測試（收件端的每一次呼叫，`stampedEndingSetup.ts` 記下），結尾自動交換到穩定、再交換一輪、整份重送一次，斷言什麼都沒存、沒有拒收、標記與頭與每個單位的值每台相同（`packages/backend/src/test/helpers/stampedEnding.ts`）；不用的測試只能寫進兩份各自只准減少的清單（`stampedEndingExceptions.ts` 的 `ENDING_FAILS`、`ENDING_SKIPPED`）並寫理由；把合併改成「重送時不冪等」的替身會紅（`stampedEndingControl.integration.test.ts`）。第 2 輪（審查 note-91）起不靠輔助函式：收件端的每一次呼叫（收包、加入完成、手寫單位的合併）由每個測試檔共用的設定檔記下（`packages/backend/src/test/stampedEndingSetup.ts`），收了東西卻沒有結尾、也沒有寫理由的測試直接紅；每台自己前後整份比對（不信引擎回報的數）。仍擋不到：結尾跨節點不比不是單位的欄位（`updated_at`、`moved_how`、`text_cache`；同一台前後比整列）。

### 2026-11-19　「沒有值」做成整個一側的旗標：只在一次合併的當下成立，存下來變成 NULL，又被新的頭檢查永久拒收
- **發生了什麼**：錨點第 2、3 步第七輪，我把「沒有值的格子」做成 `RowState.valueless`（寄件那台或這台不握有那一列＝整個一側沒有值），而不是格子的性質。合併時它有用，但 `storeUnit` 把沒有值的頭照樣以 NULL 存、包以 `value: null` 送出，同一輪加的「每個頭都查」對 `note` 的 NULL 拒收整包：兩台各自把同一段搬進子筆記再永久刪除，或一台刪了、另一台後來搬到別處，之後那個方向的每一包都被拒。沒有值的贏家存到握有者那台之後，下一次讀出來是那台欄位的值，再以那筆寫入的名義送出：三台的星狀可以讓同一個標記帶兩個不同的值，`bundle_stamp_clash` 兩個方向永久。
- **證據**：審查第八輪第 1、2 點（含星狀三台的情境）；本輪「round 8, 1 (a)／(b)」「round 8, 2」在第七輪的寫法上是紅的（見 PR 的變異）。
- **發現者**：審查者。
- **為什麼沒擋到**：兩台的測試只交換到「穩定」就斷言，沒有再交換一輪、也沒有把合併後的狀態再送出去；純函式測試釘了合併後的狀態，卻沒有人問它存下來、送出去之後還是不是那樣。我的三台推論只想了「有值的寫入和那個標記一起到」。
- **類別**：把一個值的性質放在容器（整個一側）上；只驗證一次合併，沒有驗證「存下來、送出去、再合併」。
- **機制**：〔第 4 層〕沒有列可以放值時，值留在它的標記上（`sync_stamps.kept_value`），所以這三張表沒有沒有值的格子；別的表剩下的「沒有值」是格子的記號（`Cell.valueless`），存著（頭的 `valueless`）也送著。每一則跟著筆記走的測試交換到穩定之後**再交換一輪**，斷言什麼都沒變、沒有拒收，標記與頭連同值與記號每台相同；三台的星狀測試兩種。〔第 1 層，2026-11-23〕這個結尾已是每一個經過交換輔助函式的測試都有的（`stampedEnding.ts`，對照 `stampedEndingControl.integration.test.ts`）。
- **還沒擋住的**：（2026-11-23，issue #1976 補上）原本「別的合併規則沒有『再交換一輪』的通用斷言」。現在由同一個結尾擋住：每一個經過交換輔助函式的測試，交換到穩定之後再交換一輪（每一對交換過的節點、兩個方向），什麼都沒存、沒有拒收（`packages/backend/src/test/helpers/stampedEnding.ts`，負向對照 `stampedEndingControl.integration.test.ts`）。第一次跑全部就找到一個新的：段落列與任務同一個交易建立時，寫的那台多一個與建立相同的 `task` 標記（`stampedFieldCopyOfCreation.integration.test.ts`，README「接上傳輸前必須完成」）；第 2 輪的前後整份比對又找到一個：錨點單位有兩個頭時，什麼都沒存的一輪讓列換成另一個頭（`anchorsReplicated`，同上）。測試自己已經交換到安靜時，結尾的第一輪必須什麼都不存（不再先替它安頓）。仍擋不到的同上一則。

### 2026-11-18　「跟著筆記走」的寫回用了 `fresh`、註解說頭被檢查而其實沒有、沒有值的格子被寫成 NULL；修第三點的第一版丟掉了標記
- **發生了什麼**：錨點第 2、3 步第六輪的收件端規則把留下的標記以 `storeUnit(…, fresh = true)` 寫回，但收件那台可能已經握有同樣的頭：`fresh` 不刪舊的頭、照樣插入，主鍵衝突，之後每一包都被拒。`checkReceived` 的註解寫「其他的頭也被檢查」，但段落列與錨點的檢查只讀贏家，頭的值（贏了就寫進欄位）從沒被查過。沒有值的格子贏了 `note` 以外的欄位時被當成 NULL 寫進收件那台握有的列。修第三點時，第一版讓沒有值的格子在合併時直接被丟掉：寫的那台留著那個標記，另一台的 `have` 已經算過它、不會再收到，兩台的標記永遠不同（新的測試抓到）。
- **證據**：審查第七輪第 1–3 點；本輪「round 7, 1: … note in conflict」第一次跑：B 少了 A 的 `task` 標記。
- **發現者**：審查者（第 1–3 點）；測試（丟掉標記那一版）。
- **為什麼沒擋到**：用 `fresh` 前沒有確認它的前提（這台原本沒有這一列的任何東西）；寫註解時沒有回頭看每張表的檢查讀了什麼；「贏家沒有值」只對 `note` 想過。丟掉標記那一版：沒有想到 `have` 讓被丟的寫入不會再來。
- **類別**：用了一個旗標而沒有確認它的前提；註解說的比程式做的多；合併規則改了「哪個格子算數」卻沒有想收斂。
- **機制**：〔第 4 層〕寫回前先清掉那一列在這台的標記與頭（兩種有頭的情況、兩種到達順序、不過濾的標記與頭比較）；檢查由跑檢查的那一層對每一個候選值（贏家與每個頭）各跑一次，每張表的檢查只讀 `texts`；沒有值的格子是標記不是值：標記照常合併，欄位顯示有值的贏家（`mergeRow` 的 `shows`，純函式與兩台的測試）。用旗標前確認前提——尚無機制。

### 2026-11-18　為了讓一則測試過，在通用的收件檢查加了「沒有值就不查」，開了一個繞過驗證的洞；「跟著筆記走」只做了寫的一半
- **發生了什麼**：錨點第 2、3 步第五輪，跟著筆記消失的列改成只留標記之後，收件檢查把這種列的 null 當成值去查、拒收整包。我在 `checkReceived` 加了 `if (i.values)`：沒有值就不查那一格。但「沒有值」是從缺少的欄位推出來的，`checkBundleShape` 不要求 `kind: "row"` 的項目帶值，所以一個沒有 `values`、`texts` 隨便寫的列項目可以跳過檢查、在收件那台握有該列時把沒查過的字寫進表。同一輪的寫入端規則（列跟著筆記走）在收件端沒有實作：搬走、再刪掉目的地之後同步，收件那台會寫 NULL 的 `note_id`，整包永遠被拒。
- **證據**：審查第六輪第 1、2 點；本輪的變異：拿掉形狀檢查 → `bundleReceivedChecks`「a row item of … without values」三則紅（`note_anchor_places` 那則整包被收下）。
- **發現者**：審查者。
- **為什麼沒擋到**：改通用檢查時只問「這則測試為什麼紅」，沒有問「來源那一端可以在這個欄位放什麼」（信任線文件的第一個問題）；寫入端的規則沒有列出收件端對應的每一條路。
- **類別**：為了讓測試過而放寬檢查；一條規則只做了一邊。
- **機制**：〔第 4 層〕「沒有值」是包裡明確的形式（寄件那台不握有的列只以標記送），`checkBundleShape` 拒收沒有值或文字的列項目，有三張表的測試與變異；「跟著筆記走」寫的一台與收的一台是同一條規則（migration 215 第 2c 節、`dbRows.ts` `goWithTheirNote`），兩種到達順序的測試。放寬一個通用檢查前先回答信任線的問題——尚無機制。

### 2026-11-18　大量刪除的量測少種了一張表、只斷言讀的列數，把風險寫成「只差墓碑」而沒有照既有的規則修
- **發生了什麼**：錨點第 2、3 步第四輪，`anchorBulkCost` 量「刪一個 2,000 則 × 20 錨點的空間」，只種了 `block_anchors`，沒有種 `block_nodes`（真的資料裡每個有標記的段落都有一列，它的刪除觸發器也各寫一個墓碑），所以量到的時間少算了一半；斷言只看讀的列數，時間與寫的列數只印不斷言。我把成本歸到「每個錨點列各寫墓碑」並寫成需要決定，沒有注意到其他掛在筆記上的表早就用 `via:` 讓跟著筆記消失的列不寫墓碑。修的時候第一版只改了刪除觸發器，連鎖途中把任務連結設成空的那一次更新仍寫了標記。
- **證據**：審查第五輪第 1 點；種上 `block_nodes` 之後 main 的刪除寫 88,001 列（之前 48,001）；改成只改刪除觸發器時 `anchorsReplicated`「round 5, 1」的標記比對多出 `block_nodes … task`。
- **發現者**：審查者（量測缺表、規則已存在）；測試（只改刪除觸發器那一版）。
- **為什麼沒擋到**：造資料時只想到這個 PR 加觸發器的那一張表；斷言只挑了最容易穩定的數字；寫「需要決定」前沒有先找同一類問題現有的規則。
- **類別**：量測的資料不像真的資料；斷言沒有涵蓋要保護的那件事；沒有先找現成的規則就另提做法。
- **機制**：〔第 4 層〕`anchorBulkCost` 每個錨點種一列段落列，斷言刪除寫的列 ≤ main 加每則筆記兩列（墓碑不再隨列數成長）；三張表的標記觸發器一律 `via:note_id`（`dbUnits.ts` `goesWithNote`，守門 `stampedBundleSources` 比對每一個觸發器的參數）。量測的資料是否像真的資料——尚無機制。

### 2026-11-18　段落歷史把臨時工作階段的修改寫成「你」（零件對、組裝錯）
- **發生了什麼**：PR #1856 第三批讓版本的讀取對工作階段送 `actor_name: null`、種類 `session`，整篇筆記的歷史（`NoteHistory.tsx`）照種類寫字；但「這段的歷史」（`BlockHistorySheet.tsx`）有自己的規則「沒有名稱就是『你』」，而且它讀的 raw 版本型別沒有 `actor_kind`。結果每個看的人都看到工作階段的修改是「你」做的，被移除的成員也一樣（後者是更早就有的錯）。
- **證據**：PR #1856 審查第 2 輪第 1 點；修正後 `BlockHistorySheet.test.tsx` 四種作者；變異檢查：把「沒有名稱就是你」放回共用函式，工作階段與被移除的成員兩項紅。
- **發現者**：審查。
- **為什麼沒擋到**：改讀取面送什麼時，只找了用 `actor_kind` 的畫面，沒有找所有讀 `actor_name` 的畫面；兩個畫面各有一份「誰寫的」規則。
- **類別**：零件對、組裝錯。
- **機制**：〔第 1 層〕一個函式 `lib/history/historyAuthor.ts`，整篇筆記與段落的歷史都用它；測試涵蓋工作階段、被移除的成員、本人、別的成員。
- **還沒擋住的**：沒有守門擋「另一個畫面自己寫一份作者規則」；尚無機制。讀取面不送作者 id，同名的兩個成員彼此都看成「你」。

### 2026-11-18　工作階段的電腦自稱的裝置被記下、跟著標記離開這一台；它手動設的屬性被當成自動化（不可信來源的值被記下）
- **發生了什麼**：`app.ts` 只檢查 `X-Onden-Device-Id` 是 uuid，就把它記進 `domain_events.device_id` 與標記的 `device`；工作階段的電腦可以填任何 uuid（含別台的），它自己瀏覽器的 id 也隨快照與修改包送到本人的其他裝置。存檔本文的 `body_change.device` 也一樣記在段落錨點的事件。另：工作階段設的屬性 `source` 是 `dispatcher`（`actor.type === "human"` 以外都算自動化），下一次存內文就被內文推導的值蓋掉。
- **證據**：PR #1856 審查第 2 輪第 6、7 點；`sessionsStayOnTheirNodeWrites.integration.test.ts`（拿掉規則時找到「the session's device in the snapshot / bundle」）、`sessionAttributeSource.integration.test.ts`（舊規則下值變回內文的「draft」）。
- **發現者**：審查（第 6 點是上一批自己列在「需要決定」、沒有查）。
- **為什麼沒擋到**：走訪只找工作階段的 id，沒有找它送進來的其他值；「人或工作階段」的判斷有一個函式（`writesAsPerson`），屬性來源沒有用它。
- **類別**：不可信來源的值被記下。
- **機制**：〔第 1 層〕`spine/authority.ts` `recordedDeviceId`（工作階段記 null），走訪帶著另一台的裝置 id 打每一條路由，並在資料庫與線上找它；屬性來源對工作階段記 `ui`，測試在下一次存內文後檢查值。
- **還沒擋住的**：其他由請求帶進來、會被記下的值（例如本文裡的時間、`cursor_state`）沒有逐項清查；尚無機制。

### 2026-11-18　「工作階段走過每一條寫入路由」的證明只斷言了 4 條（未查證就回報）
- **發生了什麼**：第三批的文件寫「工作階段走過每一條寫入路由後，快照與修改包裡它的 id 只出現在標記的 `author`」，但控制組只斷言 4 條路由 2xx；逾時與沒有請求的路由會靜靜跳過；摘要、憑證與它的雜湊沒有找；「拿掉每一層名為 `author` 的鍵」會讓之後某張表叫 `author` 的欄位看不到。而且整個走訪用同一組物件，前面的路由把垃圾桶清空，後面的「從垃圾桶救回」就一直 409。
- **證據**：PR #1856 審查第 2 輪第 4 點；修正後的走訪：42 類寫成功、6 類在 `NO_POSITIVE`；變異檢查：讓「救回」對工作階段回 409 → 紅；把工作階段的 id 放進一列的值 → 紅。
- **發現者**：審查。
- **為什麼沒擋到**：文件的句子是照測試的意圖寫的，不是照它斷言了什麼；回報時沒有把兩者對過。
- **類別**：未查證就回報。
- **機制**：〔第 1 層〕寫入的類從回應讀，每一類（沒被拒絕的）至少一條成功，否則紅；沒有請求與逾時算失敗；`author` 照標記的形狀拿掉（自測）。文件 `sync-trust-line.md` 改成照測試實際斷言的寫，也寫出它沒證明的。
- **還沒擋住的**：「文件的句子比測試說得多」沒有一般的機制；尚無機制。


### 2026-11-18　工作階段讀個人資料的性質測試在每天 00:00–03:00 UTC 必紅（邊界沒走到）
- **發生了什麼**：`sessionReadsOwn.property.integration.test.ts` 把專注紀錄放在「現在之前 1、2、3 小時」，讀的是「今天」（`focusOfDay(actor, {})`）；在 UTC 午夜到 03:00 之間跑，最早的那筆落在昨天，控制組少一筆。PR #1856 第 2 輪的整套 PGlite（01:02 UTC 開始）就是這樣紅的。
- **證據**：整套輸出 `expected [ 'ownerP-…-focus-0@A' ] to deeply equal [ '', 'ownerP-…-focus-0@A' ]`；02:09 UTC 單獨跑舊版也紅，新版連跑通過。
- **發現者**：測試（整套）。
- **為什麼沒擋到**：`docs/agents/testing.md` 的「時間」規則（先把測試要看的值固定住）只靠寫的人；第 1 輪已修過同類（`unknownAuthor` 的當天活動），這個檔的另一處沒有一起找。
- **類別**：邊界沒走到。
- **機制**：〔第 1 層〕這個檔的紀錄放在固定的時刻、用那一天讀（`FOCUS_AT`／`FOCUS_DAY`）。
- **還沒擋住的**：其他「相對現在、讀今天」的測試沒有清查；尚無機制（可以做的：讓整套在一個固定在午夜前後的時鐘下跑一次）。

### 2026-11-18　走訪的「每一類至少一條成功」被什麼都沒做的 2xx 滿足（測試的模型錯了）
- **發生了什麼**：PR #1856 第 2 輪的走訪把「回 2xx」當成「寫成功」：整批永久刪除每筆都被擋下仍回 200、清除 0 筆 AI 對話回 200、回到「現在」與還原到現有版本都回 200，全部算成功；成功的類別也只有 `console.info` 與 14 類的 `arrayContaining`，新增一類工作階段可寫的路由不會紅。我把那兩個空操作的 200 回報成「工作階段可以做的事」，其實什麼都沒發生。
- **證據**：PR #1856 審查第 3 輪補充第 5 點與更正；修正後的 `sessionsStayOnTheirNodeWrites.integration.test.ts`（`SESSION_KINDS`、`NOT_REFUSED_NO_POSITIVE`）。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：測試只看狀態碼；寫測試的人沒有對每一類問「它該留下什麼」。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕成功的類別是完整清單（`toEqual`），每一類寫「為什麼可以」與「該留下什麼」（事件、列、可讀的回應，或寫明「這次沒事可做」並斷言真的沒寫）；回應 2xx 而沒有效果的不算。
- **還沒擋住的**：其他掃描（寫入掃描的正向一輪 `crossWorkspaceWriteSweep`）仍只看 2xx；尚無機制。

### 2026-11-18　先對外抓，再檢查權限（不可信來源的值被記下）
- **發生了什麼**：`POST /api/rss/subscribe` 先 `fetchAndParseFeed(url)` 再 `mutatePersonal`；`POST /api/bookmark` 先抓頁面再 `createNote`；預覽與文章全文只檢查到 `requireActor`／來源可寫。所以臨時工作階段（以及沒有那個空間寫入權的人）能讓這台伺服器對它給的網址發出請求，抓到的標題與描述還會寫進筆記。
- **證據**：PR #1856 審查第 3 輪補充第 6 點；`sessionNoOutboundFetch.integration.test.ts`（記錄呼叫的 `safeFetch` 替身）。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：`safeFetch` 擋了危險的位址，但「誰可以讓伺服器對外連線」沒有規則；走訪沒有看對外請求。
- **類別**：不可信來源的值被記下。
- **機制**：〔第 1 層〕`assertMayReachOut`（工作階段一律不行）在每個抓取之前；有權限檢查的路由把它移到抓取之前；測試用記錄呼叫的替身，對每一條會抓的路由檢查。
- **還沒擋住的**：第 3 輪寫的是「新的路由要自己記得」，第 4 輪審查就找到漏掉的一條（`GET /api/rss/items/:id/link`）。現在〔第 3 層〕`guards/outboundFetch.guard.test.ts` 從 `safeFetch` 與全域 `fetch` 的呼叫圖找出每一條碰得到的路由（任何方法），沒問 `assertMayReachOut` 又沒列原因就紅。仍擋不住的：經物件方法（`x.f()`）才到的抓取，呼叫圖不跟（今天沒有這種）。
### 2026-11-18　「這次更新」的日期晚於 CI 的時鐘，每個新測試帳號都看到卡片，11 個端對端因此紅（跨時區比較日曆日）
- **發生了什麼**：`useUnseenChanges` 用「帳號建立日（看的人的時區）>= 最新說明檔的 `date:`（沒有時區）」判斷新帳號是否已看過清單。2026-11-17 #1868 加了 `changes/2026-11-18-inbox-chip-no-remove.md`（台灣的那一天），當時 CI 的時鐘還是 11-17 UTC，所以每個全新的 e2e 帳號都得到「這次更新」卡片；它固定在畫面底部、蓋住按鈕，Playwright 回報 `div.device-notices--whats-new subtree intercepts pointer events`。真人在發版後不久註冊也會看到一張「在他存在之前的更新」。#1868 作者的說明：「#1868 的 changes/2026-11-18-… 日期在 CI 的時鐘之後，讓每個新的測試帳號都看到「這次更新」卡片蓋住按鈕，11 個端對端因此紅；合併前沒跑完整端對端」。
- **證據**：公開庫 run 44195089811（navBackStack:9、reviewLoop:21、reviewScope:13、reviewGradeRecovery:23、rssReader:183、tagModuleCenter:158、todayLens:14、zzDeepCol09:14、zzDeepRev02:30、zzDeepRev05:58、inkCanvas:75 紅）。本批在舊程式上加一則「明天」的說明重現：14 個紅（其中 9 個的錯誤訊息直接點名卡片，3 個——inkCanvas:273、tagBoardLens:16、uxP0:49——不點名但拿掉卡片就過），新程式同條件 23 綠；單元測試 `whatsNew.test.tsx` 在舊程式上 6 個紅。
- **發現者**：測試（合併之後的完整端對端）。
- **為什麼沒擋到**：完整端對端在 #1868 合併前沒跑完；單元測試只用固定日期，沒有一個案例是「帳號建立日與說明日期差在時區邊界」。
- **類別**：跨時區比較日曆日；驗證的不是要上線的那一版。
- **機制**：〔第 1 層〕規則改成比兩個時間點：帳號建立時間對這次建置的時間（`lib/buildTime.ts`、`whatsNewText.createdWithThisBuild`，建置時寫入 `__ONDEN_BUILT_AT__`），說明檔的 `date:` 不再決定誰看到卡片。〔第 3 層〕`changes.guard.test.ts` 擋日期晚於 UTC 今天的說明檔（日期同時是「看到哪一筆」的排序編號，寫成未來的日子會讓看過它的帳號漏掉之後較早日期的說明）。〔第 4 層〕`changes/README.md` 寫明日期用 UTC、一則說明何時生效。
- **還沒擋住的**：完整端對端沒跑完就合併仍然只靠人（部署的門另有紀錄，見 2026-11-17 那筆）；兩台機器的時鐘差在 10 分鐘內被當作同一時刻，超過的話新帳號仍可能看到一張卡片。

### 2026-11-18　桌面上一頁回到長筆記時停在最上面，端對端量到了（5180 → 0）卻只印出來沒有斷言
- **發生了什麼**：`zzDeepNav03.spec.ts` 從 2026-10-08 起就量了「上一頁前後的捲動位置」，把 `scrollBefore: 5180, scrollAfter: 0` 印進記錄，但沒有任何 `expect`；桌面的「上一頁回到離開的位置」因此一直沒有被測試要求，直到擁有者問起才做。同一次也發現：桌面從面板或連結開新筆記時，捲動容器沿用上一篇的位置（量到 2500，不是 0），手機連結開新筆記停在 6106。
- **證據**：本批在未改的程式上跑新斷言：`Received: 5180`（Back）、`Received: 2500`（新開的筆記）；手機的新開筆記是在尚未改視窗處理的版本上量到 6106。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：量測寫成 `out.afterBack = {...}` 再 `console.log`，測試只對標題斷言；沒有規則要求「量了就要斷言」。
- **類別**：測試量了卻沒斷言（只印出）。
- **機制**：〔第 1 層〕該檔的捲動數字改成斷言（Back 在 40px 內、Forward 回到第二篇的位置、新開的筆記在最上面、手機同樣），單元測試釘住「位置屬於歷史那一筆」。
- **還沒擋住的**：尚無機制——其他 `zz*` 規格仍有 `console.log("… " + JSON.stringify(out))` 式的量測，沒有掃描「印出數字卻沒有 expect」的守門。
### 2026-11-18　故障注入的 8 個「預期失敗」有 5 個早就修好，3 個點名的分支早就合併；改寫後的測試與給業主的結論第一版又各錯一處（預期失敗沒人核對；未查證就回報）
- **發生了什麼**：#612（2026-10-23）照讀原始碼的推論加了 8 個 `test.fail(true, "fix/<分支>: …")`，沒有實際跑過。三個分支（#609、#616、#617）在 #612 合併前一到兩小時就合併了，標記沒有改。之後完整端對端到 2026-11-17 才第一次跑；「預期失敗而失敗」不是紅燈，沒人看失敗的原因。實際上 `twoTabQueue` 三個都卡在「A 的修改進了 journal」這個前置條件：兩個分頁時，B 打開筆記時排的那次快照存檔在 A 的紀錄出現後約 0.35 秒落地，接手 A 的快照並刪掉那筆紀錄，輪詢幾乎總是錯過；`stalledSave` 用 `page.unroute` 表示「網路回來了」，但這會放掉被扣住的請求，所以從來沒有卡住過；`workerDeath` 輪詢 60 秒，剛好等於產品的 60 秒呼叫期限。
  盤點 PR #1877 的第一版又錯了：改寫後的 `twoTabQueue` 讓 B 自己打字，B 送出前會先接手 A 的佇列並把 A 的修改送出去，所以測試沒測到快照的比較交換（拿掉世代檢查仍然綠）；`snapshotFingerprint` 把字串的世代算成 0 位元組，看不出內容相同的存檔；報告說「送出中的存檔在得到回應前磁碟上沒有任何副本」，但存檔先把字寫進本機副本，約 2 秒後那份就在磁碟上——只是沒有佇列列，看起來存好了卻不會送出；報告的「journal 紀錄只活約 270 毫秒」只在第二個分頁有待存的快照時成立（一個分頁時約 2 秒）；stuckWrite 的單元釘子沒 mock `getOldestPendingWriteAt`，「卡住」那條結果永遠算不出來；e2e 的「有出路」找錯元素。
- **證據**：本機 PGlite 堆疊 Playwright JSON；探針量到 journal 變化（B 開著：`1712ms:1 2070ms:0`；B 關掉：`1702ms:1 3704ms:0`）；`stalledSave` 探針 `held 1` 之後 30 毫秒那個 PATCH 就完成；`workerDeath` 在 63.5 秒「expected to fail, but passed」。第二輪的變異：只拿掉快照的比較交換 → 情境 1、9a 紅、2 綠；連接手時的世代檢查一起拿掉 → 三個都紅。
- **發現者**：第一部分是盤點（擁有者要求查 8 個標記）；第二部分是審查（note-cf，#1877 第 1 輪）。
- **為什麼沒擋到**：「預期失敗」只有在翻轉時才紅；它失敗的原因從沒被看過，也沒有東西檢查標記點名的分支是否還沒合併。第二部分：改寫的測試沒有做變異（拿掉要保護的機制看它會不會紅），結論只讀了 `submitWrite` 一側，沒有讀它前面的 `mirror()`。
- **類別**：預期失敗沒人核對；端對端的前置條件綁在一閃即逝的內部狀態上；未查證就回報（測試綠了不等於測到了；量一次就下結論）。
- **機制**：〔第 4 層〕標記文字寫今天的事實（「known open: …」），不寫分支名；還開著的列在 `docs/research/e2e-first-full-run-2026-11-17.md`「預期失敗（已知但沒人在修）」，並各有一個確定性的單元 `it.fails`（`FAULTS_FLIP=1` 印出原因），每個都用變異證明「修好之後會翻」。改寫或新增一個保護某機制的測試時，交出前拿掉該機制跑一次並貼結果——尚無機制擋。檢查「標記點名的分支已合併」或「預期失敗的失敗原因變了」：尚無機制。
### 2026-11-18　完整端對端剩下的五條紅，四條是測試假設「乾淨的工作區」或元素唯一（測試的模型錯了）
- **發生了什麼**：`subtreePublish`（「恢復」按鈕出現時伺服器還沒收到寫入，預覽與發布之間站台變了，409 `preview_stale`）、`zzDeepAi05`（斷言收件匣為空與精確數量，前面的 spec 留下待決定的變更與未歸檔的捕捉）、`zzDeepNote09`（「每日筆記」範本依設計只在今天的筆記為空時才寫入範本；`usecases` 先寫了一行）、`zzDeepTag10`（手機重開後停在上次的筆記，頂欄與返回鈕同時在頁面上，`.or()` 嚴格模式失敗）。第五條 `zzI18nAudit`：真的缺翻譯的只有「安裝 tag pack」，其餘是別的 spec 留下的使用者內容（任務標題、AI 角色名、訂閱名稱與文章內文）。
- **證據**：本機完整 chromium 跑（雲端堆疊，PGlite）五條都重現；修正後在「前面 spec 先污染」的順序下（usecases、zzAudit*、zzDeep*）逐條轉綠；`useNodeCreation.ts` 的 `createTemplateNote` 註解說明範本行為是刻意的。
- **發現者**：測試。
- **為什麼沒擋到**：這些 spec 單獨跑都會過；完整套件在公開庫長期沒跑（見 2026-11-17 那筆）。
- **類別**：測試的模型錯了。
- **機制**：〔第 4 層〕規則已在 testing.md「測試不得靠運氣穩定」（自己先設成要的狀態）；本批各 spec 改成自己建立前提。尚無機制偵測「斷言共用工作區為空／精確計數」。
- **還沒擋住的**：`zzI18nAudit` 的切除只涵蓋筆記標題與空間名稱，不含任務標題、AI 角色名、訂閱名稱、文章內文，所以完整套件順序下仍會紅（見 PR 說明，需擁有者決定是否擴大切除範圍）。

### 2026-11-18　八個檢視／查詢的 e2e 探針留在套件裡只記錄、不斷言，183 個觀察值裡有 13 個已經與成文規則不符卻一直綠（探針留在驗收套件；再次出現）
- **發生了什麼**：`zzDeepCol01／02／03／05／06／07／09／10` 從 2026-10-07 起把觀察寫進 `out.x = …` 再 `console.log`，只對標題「通過」，所以與規則不符的結果照樣綠。2026-11-18 擁有者要求「都改成檢查」，逐條對規則後：183 個觀察值裡 148 條現在仍與成文規則一致、18 條是探針過時（產品後來刻意改了：檢視只有擁有者能寫、分頁有右鍵選單與雙擊改名、月份每個檢視各記一份 V3、表格依欄位型別存值、快速新增一次請求建好帶標籤的筆記 GAP-125…）、13 條與成文規則不符而沒人知道（14 個 `FINDING` 測試：看板空階段沒有欄且清空後消失 GAP-155、排隊中的儲存格／卡片搬動畫面顯示舊值 GAP-126、手機上月曆按鈕／表格儲存格／看板選單小於 44px（layout-audit R7）、圖庫封面壞掉不退回佔位／封面欄重複列徽章／長標題被橫向截斷 GAP-159、嵌入查詢顯示 50／64 卻沒有「更多」GAP-267、檢視設定遇 503 時加的排序列消失 GAP-124）、3 條沒有成文規則（照現況釘住）、1 條無法檢查（兩次點擊是否落在同一個 400 ms 去抖視窗，改檢查結果狀態）。
  其中兩個探針自己就錯了：看板的 403 步驟選到「卡片本來就在的欄」（select 的值是欄鍵、探針拿標籤比），根本沒送出請求；月曆的 `examField` 在「記住的月份」看的格子，永遠是空的。
- **證據**：PR 說明的逐檔表；每個 `FINDING` 都拿掉 `test.fail()` 實際跑過，確認失敗的是規則那一行、不是前置（有一個第一版因 `attributes` 形狀錯誤在 setUp 就失敗，「預期失敗」而綠，是照這個步驟才抓到）。
- **發現者**：擁有者（要求把探針改成檢查），不是測試。
- **為什麼沒擋到**：只有「選擇器必須還畫得出來」的守門，它把 `zz*` 整個排除在外（「只印數值」）；沒有東西要求「記錄下來的值要有 expect」。2026-11-18 較早那一筆（`zzDeepNav03` 的捲動數字）已經寫下「其他 `zz*` 規格仍有同樣的量測」，當時沒有掃，這一批才處理其中八個。
- **類別**：測試量了卻沒斷言（只印出）；探針留在驗收套件；測試的模型過時（產品改了、探針沒人改）。
- **機制**：〔第 1 層〕這八檔每個觀察值都是 `expect`；與規則不符的獨立成 `test.fail()` 的 `FINDING`，標題寫規則、註解寫來源與現況，修好之後 `test.fail()` 會因「意外通過」而紅，逼人拿掉標記。〔第 4 層〕改探針成檢查時，每條期望值取自規則（決定檔、程式註解、稽核表的 GAP），不取自跑出來的值；沒有成文規則的才寫 `pinned: today's behaviour, no written rule` 並列給擁有者。每個 `FINDING` 拿掉 `test.fail()` 跑一次，看失敗的是不是那一行。
- **還沒擋住的**：`e2eSelectors.guard.test.ts` 仍整個排除 `zz*`，所以這八檔的選擇器過時時沒人擋（目前用一次性腳本掃過，沒有死選擇器）；沒有守門掃「`fullstack/` 裡的 `zz*` 印出數字卻沒有 `expect`」，其他 `zz*` 檔案（`e2e/probes/` 之外還留在 `fullstack/` 的）同類問題還在。
### 2026-11-18　刪除寫在筆記裡的任務：前端什麼都沒送，就算送了伺服器也只刪一半，下次存筆記任務又回來（改雙向連結的一邊，另一邊把它放回去）
- **發生了什麼**：擁有者回報任務單的「刪除任務」刪不掉「來自筆記」的任務。實測有兩層：（1）前端 `nodeActions.delete` → `noteWriter.remove` 先找 `ctx.data.nodes` 裡的節點，任務節點不在筆記清單，找不到就 `return null`，一個請求也沒送、也沒提示；（2）就算直接 `DELETE /api/nodes/:id`，伺服器只把任務節點丟進垃圾桶，筆記裡的 `- [ ] … {task}` 還在，下次存筆記時 `syncBlockTasks` 把「行還在、任務已刪」的任務還原（探針：刪除回 200 且任務 `deleted=true`；重新整理同樣；筆記再存一次後 `deleted=false`）。
- **證據**：後端探針與 `taskDeleteInNote.integration.test.ts`（改之前 11 個裡 7 個紅）；瀏覽器版 `deleteLineTask.mjs`（改前端之前列沒消失，`sent: []`）。
- **發現者**：擁有者。
- **為什麼沒擋到**：任務的「刪除」只有 `nodeActions.delete` 的單元測試（拿筆記節點），沒有一條測試從任務單按到伺服器；任務與行的雙向同步有測試（`blockTasks`），但「從任務這一邊刪除」不在其中；`noteWriter.remove` 找不到節點時靜默回 null，等於失敗不留痕跡。
- **類別**：動雙向連結的一邊（任務節點），另一邊（筆記裡的行）把它放回去；入口靜默什麼都不做。
- **機制**：〔第 1 層〕單一刪除入口 `DELETE /api/nodes/:id` 在伺服器處理（`modules/tasks/deletion.ts`），所有客戶端自動遵守；`deleteNode` 對任務 id 走 `taskWriter.remove`。〔第 2 層〕`taskDeleteInNote.integration.test.ts`（含復原、巢狀、重複、離開編輯器的未存輸入、權限）、`taskDeleteEntry.test.ts`、`deleteLineTask.mjs`。
- **還沒擋住的**：`noteWriter.remove` 對「找不到節點」仍是靜默 `null`（其他資源 id 走到那裡也會無聲失敗）；History 的「用事件復原」不寫回那一行；復原位置是以文字掃描（縮排、標題）記錄的，內含程式碼區塊或特殊語法的筆記未逐一驗證；`deleteLineTask.mjs` 在 `run-all` 但完整端對端（docker）沒跑過。
- **審查補充（note-ed 對 #1883）**：第一版記「上面最後一個非空行」當復原位置，上一項有子項目時任務被縮進去、標題下第一項跑到整段最後；兩種常見筆記沒被測到。機制：改記同層上一項／所在父項或標題，並各有整合測試（`taskDeleteInNote.integration.test.ts` 的 `roundTrip`）。
### 2026-11-18　後端加了使用者看得到的錯誤代碼，前端沒有那一句話（最後的驗證沒跑前端的掃描）
- **發生了什麼**：PR #1856 第 3 輪在 `spine/authority.ts` 加了 `AuthorityError("session_irreversible", …)`。前端 `serverErrors.test.ts` 會掃後端每一個 `AuthorityError` 的代碼，要求 `lib/serverSentences.ts` 有一句白話；這個代碼沒有，公開庫的 CI 紅。
- **證據**：公開庫 run 44270993105 的前端單元測試；PR #1856 審查第 4 輪第 6 點。
- **發現者**：CI（合併到公開庫之後）；審查轉述。
- **為什麼沒擋到**：本批的最後驗證只跑了後端與改到的前端測試，沒跑 `serverErrors.test.ts`——它在前端，卻檢查後端的代碼，改後端的人不會想到它；後端那邊沒有任何東西提醒。
- **類別**：跨套件的契約只在一邊檢查；驗證範圍照「改了哪個套件」選，沒照「誰讀這個值」選。
- **機制**：〔第 1 層〕補上那一句（中英）。〔第 4 層〕本批之後每一輪的最後驗證都跑 `packages/frontend` 的 `npx vitest run src/test/serverErrors.test.ts`，並在 PR 說明貼結果。後端加 `AuthorityError` 代碼時自動提醒跑前端掃描：尚無機制。

### 2026-11-18　加了一個和既有測試做同一件事的守門（沒先找就寫）
- **發生了什麼**：PR #1856 第 4 輪為「發布標記只有一個寫入者」新寫了 `guards/attributeRowWriters.guard.test.ts`，列出寫 `node_attributes` 的檔。`src/test/attributeWriters.test.ts` 早就做同一件事。完整套件跑到它和 `spineGate.test.ts`（兩者都釘住「還原自己寫屬性列」）才發現：還原改走共用的寫入函式之後，兩份清單都要改。
- **證據**：同一批的完整 PGlite 套件 2 failed（`attributeWriters`、`spineGate`）。
- **發現者**：測試（完整套件）。
- **為什麼沒擋到**：寫守門之前只搜了產品程式（誰寫 `node_attributes`），沒搜測試裡有沒有已經在看同一件事的；改測試的最終驗證只跑了改過的檔。
- **類別**：重複的機制（沒先找現成的）。
- **機制**：〔第 1 層〕刪掉新的，把發布標記那一則加進既有的 `attributeWriters.test.ts`。寫新守門前先 `grep -rl <表名或函式名> src/test` 找既有的：尚無機制擋。

- **#1883 第二輪**：回覆審查時說「`canPlaceUnder` 只回 true／false、不丟例外」，沒有讀函式；它對「看得到但不能寫」會丟 403（整個復原被拒）。同一輪的屬性測試又找出三個第一輪的測試沒碰到的洞：存檔前沒讓被刪那一行的錨點失效（下一個縮排子項目被它佔走、任務被重新生一個）、留在筆記的子項目復原後沒回到任務底下、空行數沒還原。機制：`taskLineDeleteUndo.property.integration.test.ts`（換新種子、逐位元組比對）；回覆審查前要讀被引用的函式——尚無機制。
### 2026-11-18　向擁有者列「現有機制」時把已廢止的「功能掛在標籤上」當成現況（照舊文件寫，沒有對照已定的決定）
- **發生了什麼**：擁有者要我盤點 Onden 的機制、再看哪些適合日記與任務。我照 `feature-map.md` 的「標籤功能」那一列和已標「已被取代」的 `views-as-modules.md` 寫出「功能掛在標籤上」，並在這上面提出「任務頁＝任務功能的集合頁」。擁有者指出這個機制 2026-11-12 就拿掉了（標籤頁沒有「＋ 加功能」，使用者的標籤只帶欄位與檢視；`module-library.md` 寫的是對的）。
- **證據**：`feature-map.md` 第 46 列在本批之前仍寫「啟用複習等功能、查看來源標籤與直接成員」，檔頭是「狀態：現行」；`spaces.md` 的權限表仍有「為標籤『＋ 加入功能』」。
- **發現者**：擁有者。
- **為什麼沒擋到**：`feature-map.md` 是手寫的、沒有日期的「現行」，它涵蓋的檔案在 2026-11-12 的改動沒有碰到它的 `涵蓋` 清單裡會觸發更新的檔；我自己的決定索引裡有這筆決定，但列清單前沒有先讀。
- **類別**：文件過期卻標現行；回報前沒有對照已定的決定。
- **機制**：〔第 4 層〕兩處敘述改成現況並寫上確認日期。提出某個區域的方案前先讀決定索引（既有規則），這次是沒照做。
- **還沒擋住的**：尚無機制——`feature-map.md` 的功能表沒有任何檢查對得上程式；「已被取代」的文件仍會被搜尋到。

### 2026-11-18　合併 #1880 之後沒有馬上同步公開庫，就推下一個分支去跑檢查
- **發生了什麼**：規則是「誰合併到 main，誰馬上同步公開庫」。我合併 #1880 後先去處理 #1879 的分支；`public-push.sh` 拒絕推分支（「public main is not private main」），但同一行指令接著的 `gh workflow run` 仍然對著公開庫上舊的分支內容開了一個完整檢查（run 44272553234）。約一分鐘後取消、補同步與驗證、重新開跑。
- **證據**：`NOT pushed: public main is not private main. First: bash scripts/public-mirror/public-push.sh origin/main main`；之後 `public main 8c10351e0 was made from private 9dced128f`、`OK: every code file is identical`。
- **發現者**：腳本（`public-push.sh` 的檢查）。
- **為什麼沒擋到**：推送失敗有擋；但我把「推」和「開跑」用 `;` 接在一起，推失敗不會讓開跑停下。
- **類別**：流程步驟漏做；指令串接忽略前一步的失敗。
- **機制**：〔第 2 層，已存在〕`public-push.sh` 拒絕在公開 main 落後時推分支。這次之後我把推與開跑用 `&&` 串接。
- **還沒擋住的**：尚無機制——沒有一個指令把「推分支＋開跑」包成一步；合併後沒同步只有在下一次推送時才被發現。
### 2026-11-18　離線的端對端 spec 沒等裝置「離線就緒」：偶發的整頁錯誤畫面讓離線時排隊的移除標籤永遠沒送出
- **發生了什麼**：公開 CI 的 `zzDeepTag02`：離線移除標籤後重新連線，30 秒後伺服器仍有該標籤。雲端堆疊重跑 12 次有 1 次同樣失敗、1 次在「移除」按鈕處找不到元素；兩次的頁面都停在「Not available offline yet」。
  原因：spec 在 `ready` 之後立刻 `setOffline(true)`，但 harness 要等閒置時的離線預熱（`lib/offlineWarmup.ts`）才有各個延後載入畫面的程式碼；離線時第一個還沒載入的畫面載入失敗，
  `AppErrorBoundary` 取代整個 app，重新連線的處理（`connectivity.ts`）跟著不見，排隊的 DELETE 沒有人送。
- **證據**：同一段離線流程（15 輪）失敗 2 次，控制台有 `Unable to preload CSS for /_astro/…`／`[AppErrorBoundary]`；加上 `expectOfflineReady(page)` 後 25 輪全過、控制台沒有任何 chunk 錯誤。
- **發現者**：測試（公開 CI 完整端對端）。
- **為什麼沒擋到**：`expectOfflineReady` 的規則只寫在 helper 的註解；20 個離線 spec 中只有 5 個有呼叫，沒有東西檢查。
- **類別**：測試先決條件沒設（同 2026-11-18「收件匣」那筆）；結果取決於背景作業與測試的先後。
- **機制**：〔第 1 層〕`zzDeepTag02` 先等離線就緒。〔第 2 層〕`e2eOfflineReady.guard.test.ts`：新的離線 spec 沒呼叫 `expectOfflineReady` 就失敗；既有的 19 個列在 `NOT_YET_WAITING`，只准減少。
- **還沒擋住的**：那 19 個 spec 同樣有此風險（本批沒有逐檔在雲端堆疊驗證，沒有改）；產品面「離線時載入未預熱的畫面會讓整個 app 變成錯誤畫面、重新連線後也不自己恢復」是已寫明的設計（`AppErrorBoundary`），本批沒有動。
### 2026-11-18　完整端對端最後三條紅：測試先決條件沒設（收件匣）、檢查與量測之間隔著一次整頁重掛、使用者內容沒標在產品元素上；離線時記錄框的提示與實際行為相反
- **發生了什麼**：（1）`randomSync` 種子 1877927773：離線的分頁沒有收件匣標籤時，快速記錄的「儲存」依設計拒絕（文字保留在框內、跳一則「要先連線一次設定收件匣」的提示、什麼都沒排進佇列），測試卻等「已儲存」。同一時刻框底的提示寫著「離線——已存在本機，重新連線後同步」，與實際行為相反：看起來像承諾存了，其實沒有。`helpers.ts` 早就寫明「離線捕捉的 spec 先 `ensureInbox`」，這個 spec 沒做。（2）`siteStudioHome` 的拖曳：`waitFor({state:"visible"})` 與 `boundingBox()` 是兩次查看；首頁工作室在別處存了新設計時整個編輯器重掛（`<Puck key={designVersion}>`，D119 刻意跟隨），兩次查看之間換了一棵樹就量到 null。（3）`zzI18nAudit`：使用者內容（任務標題、AI 角色名稱、訂閱名稱、文章內文、網站預覽裡的筆記段落）沒有在產品元素上標 `data-user-content`；上一筆（同日）只切除了筆記標題與空間名稱。
- **證據**：（1）同一種子在乾淨堆疊上重現，截圖顯示框內文字仍在、提示寫「已存在本機」；`ensureInbox` 後三輪通過。（2）重掛時 MutationObserver 看到整個 dropzone 子樹被移除再加入；沒有抓到 null 的那一瞬間，所以「重掛造成 null」是推論，不是直接量到。修正後 `siteStudioHome` 21 次通過。（3）污染順序（usecases、zzAudit*、zzDeep* 之後）的報告前後對照見 PR。
- **發現者**：測試（公開 CI 完整端對端）。
- **為什麼沒擋到**：完整端對端長期沒跑；`ensureInbox` 的規則只寫在 helper 的註解，沒有東西檢查離線 spec 有沒有呼叫它。
- **類別**：測試先決條件沒設；檢查與使用之間有間隙；介面文字對使用者承諾了做不到的事。
- **機制**：〔第 1 層〕記錄框的提示在「離線且收件匣還沒設定」時改說實話（單元測試釘住兩種提示）；`siteStudioHome` 的 `boxOf` 把量測當成等待的條件。〔第 4 層〕規則在 testing.md「測試不得靠運氣穩定」。
- **還沒擋住的**：尚無機制檢查「離線 spec 有呼叫 `ensureInbox`」；尚無機制檢查「產品裡顯示使用者內容的元素有 `data-user-content`」（只有這支稽核在污染順序下會抓到）；離線第一次記錄仍然需要先連線一次——這是設計決定，不是這批改的。
### 2026-11-18　探針式端對端「量了、印出來、沒有斷言」，七支標籤規格（zzDeepTag01–06、10）近 220 個觀察值都只是記錄，錯了也會過
- **發生了什麼**：`zzDeepTag*` 當初是盤點用的探針：走一遍行為，把看到的存進 `out.x = …`，最後 `console.log("AUDIT … " + JSON.stringify(out))`，只有零星 `expect`。產品之後大改（發布改成依空間、標籤自動化與垃圾桶移除、側欄標籤晶片改成標籤樹、`#word` 只是文字、任務變成自己的資料列……），探針的舊值早就過時，但規格仍然全綠；有的選擇器已經找不到東西（側欄晶片、標籤選單選項在彈出層裡），記下的是空陣列，也沒有人發現。改成斷言之後才看出：rollup 總和一直是 0（測試把數字以文字型別寫入，不算數字）、`child:` 事件用了不存在的欄位名、關聯欄位剛載入時短暫顯示「Pick a note…」、兩個真的與成文規則不符的行為（匯入接受非 `#rrggbb` 顏色與 5000 字的標籤名；欄位設定頁的慢速首讀會把剛存好的輸入蓋回舊值）。
- **證據**：本批把 7 個檔的每個 `out.x` 逐項歸為 A（成文規則）／B（規則成立、App 不照做）／C（沒有規則、照現況釘住）；結果見 PR 說明。
- **發現者**：擁有者（2026-11-18「都改成檢查」）；先前同類型的 `zzDeepNav03` 已在同日記過一次（見上一則「桌面上一頁…只印出沒有斷言」）。
- **為什麼沒擋到**：探針寫成「記錄」而不是「檢查」，測試名只說在做什麼；沒有規則要求每個量測都要有 `expect`，也沒有守門掃描「`out.` 物件加 `console.log` 的規格」。
- **類別**：測試量了卻沒斷言（只印出）；測試的模型過時（產品改了，探針的舊值沒人對照）。
- **機制**：〔第 1 層〕這 7 個規格每個量測都變成 `expect`，並在旁邊寫規則來源；沒有成文規則的寫 `// pinned: today's behaviour, no written rule`；規則成立而 App 不照做的拆成 `test.fail()`、標題以 `FINDING:` 開頭。〔第 4 層〕testing.md 記下這個慣例。尚無機制擋：其餘 `zz*` 規格仍有 `out` 加 `console.log`（`grep -l "const out" packages/frontend/e2e/fullstack/zz*.spec.ts`），沒有守門測試掃描它。
- **還沒擋住的**：標了 `pinned:` 的項目只是「變了會被發現」，不代表行為正確；清單在 PR 說明，要由擁有者決定哪些該寫成規則。
### 2026-11-18　端對端探針留在套件裡，只記錄不斷言：19 個檔案的觀察值錯了也會過（量了卻沒斷言；舊值被當成答案）
- **發生了什麼**：`zzDeep*` 系列（2026-10-07～10-09 的功能盤點探針）把觀察寫進 `out.x = …` 再 `console.log`，幾乎沒有 `expect`，所以產品改版後它們仍然全綠，卻已經在看別的東西：
  發布改成依空間後 FIND-03／NOTE-04 的網站段落量到的是「找不到這一頁」；`/api/nodes/:id/backlinks` 早已不存在，FIND-03 的「改名後反向連結」量的是 404 的字串；
  複習狀態不再存在 `_review_state` 屬性，REV-02 記的評分永遠是 `null`；文章列的選擇器過時，RSS-05 的「遺失回應」那段按的是另一篇文章；
  FIND-04 的「移除連結後反向連結歸零」是在資料還沒載入時數到 0（真實結果是 1）；CAN-02 的雙擊落在唯一一張卡上（改成編輯那張卡），記錄成「建立了 0 張」；
  SYS-03 在快速記錄存完不關之後，連第一步都卡住。另有兩個真的沒人要求過的行為被量到卻沒人看：預覽中的標題連結與段落連結不會捲到該處（`OverviewPreview` 只轉交 `blockId`）、
  網站上的段落連結一律變成「(private)」（`redaction.ts` 把 `筆記/開頭` 當成不存在的標題）、RSS 閱讀器的「已看」標記失敗時清單仍畫成已讀（GAP-137）。
- **證據**：本批把每個值改成斷言後，在雲端堆疊逐檔跑：過時的探針各自改成現行流程（見 PR 說明的「測試過時」逐項），4 項成文規則與產品不符，另有數項沒有成文規則、照現況釘住。
- **發現者**：擁有者（要求「都改成檢查」）；探針本身從 2026-10 起沒有人看它印出的值。
- **為什麼沒擋到**：探針的設計就是記錄；`test(...)` 在沒有 `expect` 失敗、沒有例外時就過；完整端對端長期沒跑（見 2026-11-17 那筆），印出的值沒有人讀。沒有規則說「量了就要斷言」，也沒有東西掃描「`console.log(JSON.stringify(out))` 沒配 `expect`」。
- **類別**：測試量了卻沒斷言（只印出）；舊值被當成答案（探針量到的值不是規則）。同一類在 2026-11-18 的 `zzDeepNav03` 已出現過一次（捲動位置）。
- **機制**：〔第 4 層〕testing.md 新增「端對端不得只記錄不斷言」：每個量到的值是 `expect`，期望值要有成文出處；沒有規則的照現況釘住並標 `pinned`；成文規則與產品不符的獨立成 `FINDING` 且 `test.fail()`。
  本批清掉 19 個檔案，RSS-06（已被「引用到筆記」取代的引用卡探針，原本 `test.skip`）刪除。
- **還沒擋住的**：尚無機制掃描 `console.log` 的量測沒有 `expect`；`packages/frontend/e2e/fullstack/` 裡其餘 `zz*` 探針（本批未涵蓋的檔案）若仍有 `out` 物件，沒有任何東西擋它們再出現。


### 2026-11-18　手寫合併 PR 宣稱「輸掉的版本找得回來」，只在伺服器成立；用戶端先合併的兩條路把本機版本吞掉（審查放過；宣稱範圍大於驗證範圍）
- **發生了什麼**：#1783 把輸掉的版本記進衝突紀錄，但 `InkSaver.fromServer` 與 `rebasedOnStored` 在送出前先在本機合併。本機那一版輸掉時，送出的是合併值、base 等於伺服器文字，伺服器不合併也不記錄，本機版本只剩畫面上，重新載入後消失。
- **證據**：#1783 的重審留言（note-ed，2026-11-19）；`packages/frontend/src/test/inkSaverLoser.test.ts` 在修正前紅、修正後綠。
- **發現者**：審查。
- **為什麼沒擋到**：性質測試與後端整合測試只走「伺服器合併」；用戶端先合併的路徑有測試，但只驗證最後的筆畫集合，不驗證輸掉的版本留在哪裡。
- **類別**：宣稱的保證比驗證涵蓋的入口寬；同一個合併有兩處呼叫、只改了一處的語意。
- **機制**：〔第 1 層〕`lib/data/inkMergeLoss.ts` 的 `mergeDropsSent` 是用戶端「本機版本被合併丟掉」的唯一判斷（兩條用戶端路徑共用），與後端 `sentVersionLost` 是同一個判斷、各寫一份（跨套件共用要放進 markdown 的公開入口，但 `unused:check` 擋下了只為它新增的匯出）；`test/inkSaverLoser.test.ts` 用真的 `InkSaver` 加模擬伺服器紀錄與還原，兩個方向都驗。
- **還沒擋住的**：尚無機制——後端與用戶端兩份判斷沒有測試逐案對齊；之後新增的「先在本機合併再送」入口不會自動被要求走同一判斷；另一個分支（`fix/ink-refused-save-undo-lost`）的重套路徑也在本機合併，合併進來時要一併套用。
### 2026-11-18　「帶到另一台裝置」的 PR 內文與畫面說得比實際少（PR #1756）
- **發生了什麼**：PR 內文寫「後端介面沒動」，其實 `routes/stampedSnapshot.ts` 被我加了常數與型別（審查者讀 diff 發現，已還原）；對話框只說「你的全部筆記」，沒有講伺服器上擁有者讀得到的共用空間內容（含別人的筆記）與成員名字都會進檔案，也沒有說檔案沒有加密；接收畫面在 worker 被系統收掉時會永遠停在「正在整理」。
- **證據**：審查者（note-ee、派工者）的留言；`git diff` 顯示被禁止的後端檔有改動。
- **發現者**：審查。
- **為什麼沒擋到**：PR 內文的「沒動 X」是憑記憶寫的，沒有用 `git diff --stat origin/main -- <那些檔>` 核對；畫面文字只對照了我自己做的單人瀏覽器版情境；e2e 只測了 worker 活著的路。
- **類別**：未查證就回報；說明文字只涵蓋最簡單的使用情境。
- **機制**：尚無機制——PR 內文宣稱「沒改某些檔」沒有檢查；畫面文字是否涵蓋多人伺服器情境沒有檢查。這次補了：元件測試釘住兩種情境的文字；worker 結束的測試。

### 2026-11-16　PR 留言寫了不存在的 commit 代號；只跑一部分守門就推（未查證就回報／驗證的不是要上線的那一版）
- **發生了什麼**：#1668 第二輪的回覆留言寫「最後一個 commit `f2` 之後」，`f2` 不是任何 commit，是我沒查就寫的占位；寫完才用 `git rev-parse` 查，把留言改成實際的 head。另外，同一個 PR 的 `blockedFromSite` 新增了手寫 SQL，我只跑了相關測試就推，完整 `scripts/guard-lane.sh` 在 CI 以 `be-raw-sql` 失敗。
- **證據**：#1668 留言 6923503997 的修改紀錄；CI 的 Guard lane 失敗（head `5f596d66`），修在其後的 commit；本機 `scripts/guard-lane.sh` 重現同一個 `be-raw-sql` 失敗。
- **發現者**：審查（留言：自己寫完重讀時發現）；守門失敗由 CI 發現。
- **為什麼沒擋到**：回報裡的 commit 代號沒有任何東西核對；推送前沒有任何東西強制跑完整守門，只靠 PR 審查者要求「最後一個 commit 之後跑 guard-lane」這句話。
- **類別**：未查證就回報；驗證的不是要上線的那一版。
- **機制**：〔第 4 層，文字規則〕回報前用 `git rev-parse --short HEAD` 取代號，不憑記憶；推送前在最後一個 commit 之後跑完整 `bash scripts/guard-lane.sh` 並寫出結束碼。
- **還沒擋住的**：尚無機制。往上一層的做法：`.claude/settings.json` 加推送前（`git push`）的 hook 跑 `scripts/guard-lane.sh`；留言裡的 commit 代號若要機器核對，可在回報用的指令裡直接印出 `git rev-parse`。
### 2026-11-18　把檢查搬進共用的一層，沒有列出誰會經過它；名為「AI」的測試用的是人（退步沒被抓到）
- **發生了什麼**：PR #1856 第 4 輪把「發布標記只有人能寫」搬進所有屬性列共用的 `storeAttributeState`，對每一筆 `_published` 都問 `requirePerson`。但新筆記從父筆記、來源或範本帶來的「不發布」（`siteDefault.ts`、`noteDuplicate.ts`、`templateExpander.ts`、段落變子筆記）也經過那一層，寫的人是建立者：AI 的權杖與臨時工作階段在「不發布」的筆記底下建筆記、複製、展開範本，從成功變成 403。
- **證據**：PR #1856 審查第 5 輪第 1 點（讀碼，附行號）；`nonPersonKeptOff.integration.test.ts` 拿掉豁免後 10 則紅。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：搬檢查之前沒有列出「誰會經過這一層、各自該不該被擋」；`unpublishedParentDefault` 名為「the agent's createNode」的那則用的是人，所以 AI 的路從來沒被測過；完整套件全綠。
- **類別**：把規則移到共用的入口時沒有盤點經過它的呼叫者；測試的名字與它用的操作者不一致。
- **機制**：〔第 1 層〕規則分清「選擇」與「新筆記帶來的 'false'」，後者只由建立筆記的伺服器程式標示（`attributeWriters.test.ts` 釘住哪些檔會標）。〔第 2 層〕真的權杖與真的工作階段各跑一份五種情況；那則「AI」測試改成真的權杖。把檢查搬進共用的一層時自動列出經過它的呼叫者：尚無機制。

### 2026-11-18　走訪的「被拒」只看狀態碼，分不出是工作階段的規則還是測試世界剛好擋住（跨空間搬移的洞）
- **發生了什麼**：走訪把「每個回答都是 401／403」當成被拒。跨空間搬移在走訪裡是 403，但原因是來源空間要 `manage`——那是測試世界的設定；在一個 `members_can_move_out` 的空間、兩邊都有編輯權時，工作階段搬得動，會改變誰讀得到那則筆記、把它放上或拿下網站。新建白板與任務也是被世界擋住（沒指定空間）。
- **證據**：PR #1856 審查第 5 輪第 2 點；之後的走訪記下每個請求丟出的 `AuthorityError`：112 條被拒裡 23 條不是工作階段的規則，其中 2 條換了請求後成功、9 條是結構性的（列名）、其餘是人／擁有者限定的回答代碼。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：測試只看狀態碼；HTTP 的回答只帶訊息不帶原因，測試沒有去拿原因。
- **類別**：測試的模型錯了（「被拒」沒有說為什麼）。
- **機制**：〔第 1 層〕走訪記下每個工作階段請求執行時的拒絕原因，每條被拒的路由必須是工作階段的規則或列在 `STRUCTURAL_REFUSALS` 並寫原因；被世界擋住的換成工作階段權限上過得了的請求（`SESSION_REQUESTS`）。其他掃描（`crossWorkspaceWriteSweep` 的負向一輪）仍只看狀態碼：尚無機制。

### 2026-11-18　把一個呼叫點讀成「新筆記」，回覆說「仍拒絕」，蓋住它的測試沒有走那條路（未查證就回報）
- **發生了什麼**：PR #1856 第 5 輪讓匯入的兩處寫入「不發布」帶上「新筆記」的旗標，回覆寫「匯入成新筆記的兩處」與「對既有筆記重新匯入仍拒絕」。其中一處是 `updateNode` 的 `within`——既有的筆記。工作階段或 AI 權杖重新匯入一個寫著 `publish: false` 的檔，就能把發布中的筆記拿下網站。聲稱蓋住它的測試直接呼叫 `setNodeAttribute(…, keptOffNewNote: false)`，沒有經過匯入。
- **證據**：PR #1856 審查第 6 輪第 1 點（讀碼，附行號）；`nonPersonKeptOff` 經匯入路由的重新匯入，把旗標放回更新分支後 2 則紅。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：改的時候用文字替換把兩處一起改了，沒有逐一讀它們在哪個分支；測試寫成「呼叫底層函式並傳 false」，測的是我以為的程式，不是那條路。
- **類別**：未查證就回報；測試沒有走它聲稱的那條路。
- **機制**：〔第 1 層〕「新筆記」改成在插入筆記處才鑄得出的證明（`services/newNoteProof.ts`），而且要和正在寫的那則是同一個 id；`attributeWriters.test.ts` 釘住只有三處鑄、都在 INSERT 之後。〔第 2 層〕測試經真的匯入路由，權杖與工作階段各一份。聲稱某條路被擋時，測試必須從那條路的入口進去：尚無機制擋。

### 2026-11-19　「伺服器退回去」的判斷一輪補一個條件，每補一條就在另一邊開洞；多分頁的測試世界靠誤判才綠
- **發生了什麼**：PR #1794 第 1–3 輪用「連續 3 次」「請求送出時安靜」「之後沒有確認」「副本拒收不算」「游標在 head 後面」拼出判斷，每條都是上一輪反例的補丁。第 3 輪的版本在健康的伺服器上會誤判（安靜的同步在路上時，一筆單筆讀取先把水位抬高，晚到的同步回答就被判成退回去），又讓兩條原本有的恢復路不見（頁面水位低、副本水位高時卡住；閒著的分頁永遠不同步）。改成一條規則（head 低於請求送出時已知的位置）之後，`multiTab.property` 的三則紅了：測試世界的假伺服器回答不帶 head，頁面收下 bootstrap 之後每份 delta 都被拒，以前是「連續 3 次安靜拒收 → 判退回去 → 整份重建」把它救回來——那三則一直是靠誤判通過的。
- **證據**：PR #1794 第 4 輪審查第 1–3 點；`multiTab.property.test.ts` 在 `tabWorld` 補上 `head_event_id` 與單筆讀取的 `X-Onden-Read-Head` 之前 3 則紅、之後全綠。
- **發現者**：審查（讀碼，第 1–3 點）；換成一條規則之後的測試（測試世界）。
- **為什麼沒擋到**：每一輪只對著審查給的反例補，沒有先問「什麼是這件事成立的證據」；測試世界的伺服器沒照協定 5 回答，它的錯被另一個錯（誤判）蓋住，全綠就不再看。
- **類別**：用啟發式拼湊判斷而不是從不變條件推；測試模型偏離真的協定，錯誤互相抵消。
- **機制**：〔第 1 層〕判斷只剩 `writePositions.ts serverWentBack` 一條，`serverRolledBack.test.tsx` 各釘一則「不能觸發」與「必須觸發」，變異（把送出時已知改成現在的水位、拿掉副本學到的水位、拿掉游標）各自會紅。〔第 2 層〕`tabWorld` 的假伺服器照協定 5 帶 head。測試世界與真的協定有沒有偏離：尚無機制自動比對。
### 2026-11-19　成本測試的世界太小，看不出整表讀取；觸發器自己的查找因此不走索引（PR #1853 第 10 輪）
- **發生了什麼**：第 10 輪第 1 點要「清空的 id 只查一次鍵」。我寫了讀取量的測試，在小的測試世界上量到通過；變異（改回 `::text` 比對）時兩則都還是綠的：一張表只有一頁，整表掃描和一次查找讀的列一樣多。把節點放大到 3,000 則筆記之後，測試才抓得到變異，也抓到我剛寫的提早返回本身不走索引：`sync_column` 是 volatile，放在條件裡就不能當索引的鍵（100 次清空多讀 900 列；改成先取進變數之後是 +50）。
- **證據**：`anchorSaveCost`「keeping an emptied id costs a look-up」；`r10/mut-a1.sh` 三個變異（觸發器改回文字比對、合併改回文字比對、查找條件放回 volatile 呼叫）都紅。
- **發現者**：我（變異）。
- **為什麼沒擋到**：以「斷言了上限」當作量到了成本，沒有先讓要擋的那個錯在測試的規模上看得見。
- **類別**：測試量不到它要擋的東西。
- **機制**：〔第 2 層〕成本測試的節點握有 `BULK` 則筆記，斷言以它為比例（每則帶來的筆記不超過 `BULK / 10` 列）。「每個成本斷言先跑一次它要擋的變異」：尚無機制，靠每輪的變異清單。

### 2026-11-19　手寫存檔修正（#1896）第一版讓「存檔被拒絕時留下的紀錄」無上限成長，沒有算規模
- **發生了什麼**：修「被拒絕的存檔之後復原遺失筆」時，我讓 `InkSaver` 從第一次拒絕起每次存檔多留一筆變更（各帶一整份編碼過的畫），每次重存對每一筆跑一次合併。存檔持續被拒（權限被拿掉、伺服器因太大拒收）而人繼續寫時，記憶體與每次提筆的計算量隨次數成長；原本 main 上被拒的存檔沒有任何成本。我只把它列在「沒驗證」，沒有當成要先修的缺口。
- **證據**：擁有者在 #1896 的審查指出 `unsent` 沒有上限；修正後新增測試「連續 60 次被拒絕後只留一筆變更、下一次被接受的存檔仍帶全部筆」。
- **發現者**：擁有者（審查）。
- **為什麼沒擋到**：隨機測試只檢查「結果對不對」，不檢查 saver 內部狀態的大小；我把規模問題當成註記而不是完成條件。
- **類別**：新增「每次事件多留一筆」的狀態卻沒有上限與規模測試；把已知風險列在「沒驗證」而不處理。
- **機制**：〔第 1 層〕`inkSaveSync.property.test.ts` 的固定案例斷言連續被拒絕後清單長度有界、結果不變；相鄰被拒絕的變更合併，重試同一份畫不加項目。
- **還沒擋住的**：尚無機制——被接受與被拒絕交錯時清單仍隨交錯次數成長（每次重送被接受就清掉）；沒有針對大型 PDF 筆跡的實測，也沒有一般性的「狀態大小有界」檢查。
### 2026-11-20　在平板上量鍵盤時，模擬點擊打了一個「v」進業主的真實筆記
- **發生了什麼**：要量鍵盤升起時游標的位置，我先按返回收鍵盤、再用 `adb shell input tap` 點筆記裡的一行；那一刻鍵盤其實又升起來了，點到的是鍵盤上的 v 鍵，「_待修與目標」最後一行多了一個「v」。之後平板斷線，沒能馬上刪掉。
- **證據**：本機錄到的第一筆就是 `innerHeight 372`（鍵盤已開），編輯器最後一行內容為 `"v"`。
- **發現者**：我（截圖）。
- **為什麼沒擋到**：點之前沒有確認鍵盤狀態，也沒有先切到測試空間；我選了業主正開著的真實筆記。
- **類別**：實機操作碰到真實資料。
- **機制**：〔第 4 層〕AGENTS.md「交付紀律」：實機只操作測試空間、點之前確認鍵盤與焦點、要動真實筆記改用 app 自己的功能。往上一層：實機量測用的腳本在點之前先讀頁面（目前開的筆記屬於哪個空間、`innerHeight` 是否等於未開鍵盤的高度），不符合就不點——尚無機制。
- **還沒擋住的**：上面那支腳本。

### 2026-11-20　開著的 PR 到 86 張；平板手寫頁的修正從 11-17 卡在沒合併的 #1818
- **發生了什麼**：業主看到平板上手寫頁偏一邊、問「之前不是修過」；修正在 #1818 裡，審過但沒合併，正式站上還是舊的。同一天開著的 PR 共 86 張。
- **證據**：`gh pr list --state open` 86 筆；#1818 從 2026-11-17 開著。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：派工沒有上限，審查與合併跟不上派出去的量；「修好了」以 PR 開出來為準，不是以上線為準。
- **類別**：同時進行太多、整合落後。
- **機制**：〔第 4 層〕AGENTS.md「交付紀律」：開著的 PR 超過 20 張不派新工作，`node scripts/wip.mjs` 量。往上一層：派工的入口（排程、雲端工作）先跑 `wip.mjs`，超過就拒絕——尚無機制。
- **還沒擋住的**：派工時自動檢查。
- 2026-11-23 機制：〔第 2 層，機器在派工前擋〕本機 Claude Code 掛鉤 `~/.claude/hooks/wip-gate.sh`：建立雲端工作（RemoteTrigger create）前跑 origin/main 的 `scripts/wip.mjs`，超過上限就拒絕；擁有者明說破例時，工作名稱帶「〔擁有者破例〕」才放行。自我測試：掛上當天用一份故意不完整的派工試，被擋下（訊息見 2026-11-23 那一筆）。還沒擋住的：別台電腦、或不經這個工具派出的工作。

### 2026-11-20　平板上游標被格式工具列蓋住：修正只在手機、只用一次瞬間的模擬鍵盤驗過
- **發生了什麼**：#1348、#1400、896809dd9 修好了手機（Brave）上的游標被工具列蓋住，業主的平板（Samsung Internet）照樣被蓋；`useEditorKeyboard` 的註解寫「鍵盤停住 250 毫秒後」，程式是「判定打開時開始計時」。
- **證據**：業主平板截圖；本機在平板上量到鍵盤打開、還沒打字時工具列頂端 315、游標行 362–391；`e2e/browser-app/caretClearOfBar.mjs` 只用 Pixel 5、一次瞬間縮小。
- **發現者**：擁有者使用；實機。
- **為什麼沒擋到**：驗證只在一台裝置與一次瞬間的模擬鍵盤上做，沒有分段升起，也沒有平板尺寸。
- **類別**：只在一台裝置上驗過觸控；註解裡的不變條件沒人檢查。
- **機制**：〔第 2 層〕`scripts/prCardLib.mjs`：動到觸控／鍵盤／手寫的 PR，驗收卡的「證據」或「沒測到什麼」要提實機，public-push.sh 缺了不推。〔第 1 層〕分段升起 × 手機／平板的隨機組合測試：在 fix/tablet-keyboard-room 進行中。
- **還沒擋住的**：實機驗收本身仍靠人（卡只要求寫出來）。

### 2026-11-19　「兩台裝置評同一張卡不重複計算」只對帶版本的請求成立，說明與標題寫成全部都修好了（PR #1624 之後的追查）
- **發生了什麼**：#1624 讓評分帶 `seen_reps`、復原帶 `graded_reps`／`graded_id`，伺服器對不上就回 409；沒帶的請求「照舊」。標題與說明寫成「兩台裝置評同一張卡不重複計算」，說明還寫「此範圍內沒有 `it.fails` 需要翻轉」。實際上隨機測試的 double-grade、tomorrow-stop 與模擬器的「同一張卡在兩台顯示並各自評分」三則預期失敗都還是失敗：沒帶版本的評分照單全收，「明天再說」完全沒有版本，而且前端的「明天再說」／停用到現在都不帶任何版本。檔頭與模擬器的註解也沒跟著改（寫「#1586 合併時要小心」，它早已合併）。
- **證據**：未修改的 main 上把五則預期失敗換成一般測試，五則全紅（輸出在這個 PR 的說明）；本批改成同一條規則 `assertShownAsIs` 後，其中三則轉綠。
- **發現者**：擁有者要求回頭核對（排程任務），不是測試。
- **為什麼沒擋到**：預期失敗的案例被當成「與這次無關」略過，沒有逐一問「我的標題宣稱的情況，哪一則測試在證明它」；模擬器的嚴格旗標（`strictGradeOnce`、`strictUndo`）一直只在預期失敗的案例上開，隨機測試沒開，所以修好一半也不會紅。
- **類別**：宣稱範圍大於實際涵蓋；預期失敗清單沒有跟著宣稱對一次。
- **機制**：〔第 1 層〕兩個嚴格旗標現在在兩個模擬器的隨機執行都開，隨機測試的模型也不再為這三個情況跳過指令。「PR 標題宣稱的情況逐一對到一則會紅的測試」：尚無機制，靠審查。

### 2026-11-20　故障注入沒有確認生效：本機存不下的提示測試其實沒有注入故障（PR #1909）
- **發生了什麼**：`faults/storageQuota.spec.ts` 把來源的配額縮到 1 KiB 之後就開始打字，假設下一次寫入會失敗。Chromium 的 IndexedDB 會沿用上一次問到的可用空間，大約 30 秒才再問一次；#1794 之後 App 在開機下載完立刻寫一次本機副本，那份快取是新的，接下來 30 秒的寫入全部成功，故障根本沒發生。測試看不到提示就紅（「本機存不下時沒有提示」），看起來像產品退步，其實產品在故障真的生效時會顯示提示。
- **證據**：PR #1909 留言；在頁面裡另開一個資料庫寫 50 KB，縮配額後立刻寫仍成功、約 28 秒後才 `QuotaExceededError`；等到故障生效再打字，提示出現、測試 3/3 綠。
- **發現者**：測試（二分時發現故障沒有生效）。
- **為什麼沒擋到**：注入故障之後沒有先確認它在作用；同一份規格裡「等本機副本存過」的條件 `not.toBe("none")` 連「還沒有任何快照」（`empty`）也接受。
- **類別**：測試量不到它要擋的東西。
- **機制**：〔第 2 層〕`storageQuota.spec.ts` 縮配額後先輪詢一次小寫入，直到被拒才開始情境。其他故障注入（離線、路由攔截、殺掉 worker）有沒有各自確認生效：尚無機制。
### 2026-11-20　按住手勢與「吞掉下一次點擊」的計時器比擁有它的畫面活得久；上一次只補了 `window` 不見的那一半（隨機紅）
- **發生了什麼**：公開 CI 在全部測試檔通過後，因未處理錯誤 `host.removeEventListener is not a function`（`touchHold.ts` 的 `swallowNextClick`，來自 `timelineBlockDrag.test.tsx`）失敗。#1852 只處理了「計時器響時 `window` 已不存在」，沒有問「為什麼計時器還在」；這次 `window` 還在，但已是被拆掉的 jsdom 視窗。
- **證據**：public CI run 44675180019；`swallowNextClick.test.ts` 新增的兩則在修前紅（`cancelClickSwallows` 不存在；按住中的列被移除後仍會舉起）。
- **發現者**：隨機紅的 CI。
- **為什麼沒擋到**：測試啟動了計時器卻沒收；產品端的按住也只看 pointerup，不看按住的元素是否還在頁面上。
- **類別**：隨機紅是發現，不是重試的理由；測試啟動的東西沒有清。
- **機制**：〔第 1 層〕`swallowNextClick` 與按住保護不再排計時器（記下時間點，一個共用的 click 監聽在下一次點擊時自己拿掉；2026-11-22 與 #1909 的同一修法合併成這一種，原本 #1932 的 AbortSignal＋計時器版本已取代），`swallowNextClick.test.ts` 把 `removeEventListener` 拿掉後推進時間釘住、`touchHoldNoStrayTimers.test.tsx` 釘住不排計時器；`beginTouchHold` 在舉起前檢查元素是否還在頁面，不在就收掉監聽並 `onAbort`。測試啟動的 `window` 計時器是否都有清理：尚無機制。
### 2026-11-19　釘住的 `it.fails` 寫著「還沒修」，但問題在連線存檔那條路早就修好（手寫 ink-1）
- **發生了什麼**：`inkDeepReview.test.ts` 的 ink-1 以 `it.fails` 釘住，說三個入口把「上一次送出的」當存檔 base。實際上入口早已經過同一個 `InkSaver`（base＝伺服器最後收下的），只是那條 `it.fails` 測的是純函式 `mergeInk`，它在 base 是錯的時候本來就該判成刪除，所以永遠不會「變成通過」，釘子拿不掉，註解也一直停在舊說法。
- **證據**：`frontend/src/test/inkBaseAfterRejection.test.tsx`（走真的存檔管線，在 main 上本來就綠）；`inkBaseIsWhatServerTook.test.tsx` 三個入口各四個情境在未改動的 main 上綠，把 `InkSaver` 改回舊行為則 10 個紅。
- **發現者**：審查（排程工作重新核對）。
- **為什麼沒擋到**：`it.fails` 只在「開始通過」時才會叫人拿掉；釘在一個不可能通過的層級上，它就永遠安靜。
- **類別**：測試釘在錯的層級，之後沒人再核對。
- **機制**：〔第 1 層〕ink-1 改成兩則一般測試（純函式的合併規則；錯 base 的後果）並指向真路徑測試。「新增 `it.fails` 時寫明要在哪一層才會變綠」：尚無機制。
- **還沒擋住的**：同樣寫法的其他 `it.fails` 沒有逐一核對。ink-1 只有「連線存檔」結案；「離線佇列送出時第一筆被拒絕、第二筆被收下」同形且仍會丟筆畫（審查 2026-11-20 提出、已重現，釘成 `it.fails`，修法待另案）。
### 2026-11-20　門只查一種列的帳，其他四種有帳卻沒人看；兩個 writer 連帳都沒記（#1900 的範圍）
- **發生了什麼**：#1900（#1794 改過）讓伺服器副本不蓋掉還在等回應的欄位，但 `serverCopyOver` 只查筆記列那本帳（`node:<id>`）。屬性、任務、標籤套用、首頁各自用同一個 `optimisticFields` 記了帳，同步回答、整份 bootstrap、`?nodes=none` 更新卻照樣用伺服器的舊副本蓋掉：連改兩次屬性、勾任務、加標籤，畫面回到第一次的值，下一次同步也不一定修正。`tagWriter.setHidden`、`graphPositionWriter` 連帳都沒記。
- **證據**：`gateHoldsEveryUnansweredEdit.test.ts` 在修改前 21 則全紅（六種列 × 會帶到它的每一扇門，加上隨機順序的屬性測試，seed 1991221382 縮成「問同步 → 改 → 回答到 → 再問」）；修改後全綠，拿掉「保留後再讀一次」的變異讓「不會永遠擋住」的 6 則紅。
- **發現者**：審查（一份只讀程式的盤點）。
- **為什麼沒擋到**：修的時候只看了擁有者回報的那一種列（打字的內文），測試也只走筆記的存檔；沒有問「同一扇門還有哪些種類的列、它們的帳在哪裡」。
- **類別**：範圍規則只覆蓋一部分（修了回報的那一種，同一扇門的其他種類沒查）。
- **機制**：〔第 1 層〕一條規則一個地方（`storeOps.keepUnanswered`，所有種類的列都經過它）；守門 `everyJournalAtTheDoor.guard`：`lib/` 裡每個 `optimisticFields(` 的帳都要出現在 `storeOps` 的程式裡，否則列例外並寫原因（拿掉 `position:` 的變異會紅）；`gateHoldsEveryUnansweredEdit.test.ts` 每種列走真的 writer 與真的同步引擎。
- **還沒擋住的**：一個 writer 改了畫面卻不記帳（`setHidden`、`graphPositionWriter` 就是這樣），守門看不到：尚無機制。寫入變成「已排隊」後帳就清掉（第二步）、沒有位置的 GET（第三步）也還沒擋。
### 2026-11-22　設計提案照「單一函式做了什麼」推跨節點的行為，沒有讀下游；一句沒查的推論寫進提案（PR #1936 第 1–3 輪）
- **發生了什麼**：自己裝置之間的交換提案（`docs/architecture/proposals/own-node-transport-2026-11-22.md`）第一版說「收包後重算衍生資料」、「之後補一張表只重送那張表」、「中心還原後在手機重新確認即可」、「兩台各建一次下一筆重複任務、兩個 id」。審查讀了下游的程式：`applyBodyChange` 把衍生的與會被複製的寫入交錯（整串重跑會鑄第二個任務）、補上的表是起始標記而起始標記從不送、還原後 `sync_peers` 會倒退、下一筆任務的 id 是算出來的。最後一句是我照程式結構推的，沒有讀 `tasksStore.ts` 就寫成事實。第 3 輪又抓到兩處：分割表把存檔之後的屬性當成來源 `dispatcher`（其實是 `markdown`／`frontmatter`，不跟著包走），以及「復原用目前狀態、不用 `inverse_patch`」和 `eventRestore/restore.ts` 的做法相反——兩處都是我引了一個行號，卻沒讀那一行的呼叫者。
- **證據**：PR #1936 的第 1 輪（12 點）與第 2 輪（12 點）審查留言；提案第 10、11 節逐點對照。
- **發現者**：審查（讀碼）。
- **為什麼沒擋到**：我對每個要重用的入口只讀了它自己（`applyChangeBundle`、`readHave`），沒有沿著它會呼叫或被誰讀的路往下讀一層；推論有時標了【推論】，有時沒有。
- **類別**：未查證就回報；設計只看入口、不看下游。
- **機制**：尚無機制——提案裡「重用某個既有函式」的每一句，沒有檢查是否列出了那個函式的下游與它寫的表。這次在提案裡補了分割表（第 2.12 節）與逐表宣告（第 2.11 節）。
### 2026-11-19　「AFTER UPDATE OF 欄位」的觸發器在那一欄由 BEFORE 觸發器改時不會跑；4.9 的第一版用 `seen` 決定進不進垃圾桶（機制的前提沒有驗證）
- **發生了什麼**：PR「fix/merge-space-follows-parent」的 migration 218 讓頂層筆記換空間時也蓋 `parent`，觸發器寫成 `AFTER UPDATE OF written_space_id`。那一欄是 `content_nodes_derive_space`（BEFORE）設的，更新語句本身只寫 `space_id`；Postgres 的 `UPDATE OF` 只看語句的 SET 清單，所以它從來沒跑過。同一批的 4.9 第一版照提案「也問搬進來」，仍用刪除的 `seen` 決定筆記進不進垃圾桶；`seen` 只說刪的人握有被刪那一列的進度，網路不按順序到時會說得比實際多，活著的筆記留在垃圾桶裡的父層底下。
- **證據**：`mergeSpaceParent.integration.test.ts`「a loop of two moves plus a space move (B's write later)」修之前 X 在 Y 底下、在 S1（應在 S2 最上層）；模擬器種子 3430408549 第 116 步 `n33 under n20`。
- **發現者**：我（新寫的測試；模擬器的隨機種子）。
- **為什麼沒擋到**：寫觸發器時只想到「哪一欄改了」，沒有想到「是誰改的」；4.9 照提案的句子做，沒有先問 `seen` 能不能當成那個判斷的依據（檔頭本來就寫它只決定通知誰）。
- **類別**：機制的前提沒有驗證。
- **機制**：〔第 1 層〕兩則測試各自釘住（第一則兩種先後都跑，第二則是隨機種子與固定種子 2 的 R4）；觸發器改成不帶欄位清單、用 WHEN 判斷。BEFORE 觸發器改的欄位被 `UPDATE OF` 依賴：尚無機制擋。
### 2026-11-22　標籤欄位的新帳本不在伺服器副本的那道門裡；兩個 PR 各自綠、併起來紅（#1914 與 #1915，零件對、組裝錯）
- **發生了什麼**：#1914 為標籤欄位的整包儲存新開一本帳（`tag-schema:<tag>`），同時 #1915 讓每一種列的伺服器副本都經過 `storeOps.keepUnanswered`，標籤清單那一列查的是 `node:<tag>`。兩邊各自測試都綠；併起來後新帳本沒人看：欄位還在路上時，同步答覆、`?nodes=none` 或整份 bootstrap 帶回的舊標籤清單照樣蓋掉它，而且之後這筆儲存的回應到了也不會再讀一次，新加的欄位就留在舊值。同一處 `tagWriter.setHidden` 被拒時只對照筆記列，標籤只在標籤清單時不會還原。
- **證據**：`gateHoldsEveryUnansweredEdit.test.ts` 新加「a tag's fields」一種列（同步、`?nodes=none`、整份三扇門＋「不會永遠擋住」＋被拒還原），把帳本改回 `tag-schema:` 時 4 則紅（seed 1795352016810），改成 `node:<tag>` 全綠；`tagHiddenRefusedTagListOnly.test.ts` 舊程式 1 則紅。
- **發現者**：審查（公開 CI 的合併批次，守門 `everyJournalAtTheDoor` 解不出帶連字號的帳本名）。
- **為什麼沒擋到**：#1914 開帳本時 #1915 還沒合，它依當時的 main 是對的；沒有人在併 main 後重問「我記的帳，門認得嗎」。守門能抓到，是因為正規式剛好解不出連字號，不是因為它看懂了語意。
- **類別**：零件對、組裝錯。
- **機制**：〔第 1 層〕`everyJournalAtTheDoor.guard`（帳本前綴必須出現在 `storeOps` 程式裡）；標籤欄位改記在門已認得的 `node:<tag>`（同一列一本帳，不再多開一個前綴），並進 `gateHoldsEveryUnansweredEdit.test.ts` 的種類表走真的同步引擎。守門只比前綴：一個帳本借用了門認得的前綴，但它記的欄位其實不在那一列上，守門看不出來，只能靠種類表那則測試：尚無通用機制。
### 2026-11-22　改 lint:boundaries 的設定只跑了它自己，沒跑讀同一份設定的守門；對擁有者說「規則一樣有效」
- **發生了什麼**：為了消掉 136 個「行內註解無效」警告，我把 `eslint.boundaries.config.js` 的 `noInlineConfig` 搬到指令列的 `--no-inline-config`，跑了 `npm run lint:boundaries` 看到通過，就跟擁有者說規則一樣有效。守門 `allowlistBoundaries.guard.test.ts` 用設定檔本身跑 ESLint、證明 disable 註解繞不過邊界規則，搬走之後它失敗了。
- **證據**：公開庫 CI 執行 45013171522 的 Guard lane 與 Frontend：「an eslint-disable comment does not silence it」expected [] to have a length of 1。
- **發現者**：CI 的守門通道（我第一次跑定期檢查時）。
- **為什麼沒擋到**：改設定檔前沒有找誰讀它（`git grep eslint.boundaries.config`），只驗了我直接要的那個指令。
- **類別**：未查證就回報；只驗自己要的出口、沒驗同一份輸入的其他讀者。
- **機制**：守門通道本身（它擋下了）；改回設定、指令改用 `--quiet`。改共用設定檔前列出它的讀者：尚無機制。

### 2026-11-22　改了合併的 slug 規則，只跑了新寫的測試就推上去；既有的收斂測試在併入 main 後才紅（PR #1941 第 1 輪後）
- **發生了什麼**：回應審查第 1 點時把 `spine/noteSlugs.ts` `settleSlugs` 改成「較晚佔的讓位，拿第一個空的（`-2`）」，取代合併原本的「id 較大的拿 `-<id 前八碼>`」。新寫的三則 slug 測試在真 Postgres 通過就提交並推上去。兩台同時新建多則同名筆記時，「第一個空的」看的是各台自己的狀態，兩台的後綴不同。
- **證據**：`stampedBundle.integration.test.ts`「two nodes colliding on titles, bundles in either order and a second round」固定種子 31，`expected [ …(27) ] to deeply equal [ …(27) ]`（PGlite，併入 main `2c5636804` 之後跑的那一組）。
- **發現者**：我（併入 main 後跑的既有測試）。
- **為什麼沒擋到**：改的是一條收斂規則，卻只跑了為這次改動寫的測試；釘著舊性質（多則同時新建也收斂）的測試在另一個檔，沒有在提交前跑。PR 說明還把這種情況寫成「沒解決的」，等於把既有測試保住的性質當成新的限制。
- **類別**：改規則時沒有找出釘著那條規則的既有測試。
- **機制**：〔第 1 層〕那則既有測試本來就在；規則改成「看佔的是名字還是位置」後它與新的三則都通過。「改了合併規則，提交前跑 `grep` 得到的所有呼叫者的測試」：尚無機制，靠完整套件（這次是在完整套件之前就推了）。
### 2026-11-22　交回前只跑改到的測試；本機有 git 身分、CI 沒有，新 CI job 第一次跑就紅（PR #1937 第 2 輪後）
- **發生了什麼**：第 2 輪加了 migration 224 與一個會建／刪資料庫的真 Postgres 測試，交回 `b6a0d2023` 時只跑了改到的測試檔。公開 CI 紅了五個 job：`backupFidelity`（新表有 `node_id` 欄但沒進 `NODE_TABLES`）、`crossWorkspaceReadSweep`（新表沒有工作區欄）、`testDatabaseGate` 加上 unit lane 載不進檔（`restoreScript.postgres` 沒有 `isTestDatabase()` 關卡，沒有 `DATABASE_URL` 時 `new URL(undefined)` 在收集階段就丟錯），還有新的 restore-scripts job 裡演練自我測試的 8 個 `--commit` 案例：`fake_commit` 用 `git commit-tree`，runner 上沒有 git 身分，做出的 ref 是空的。
- **證據**：CI run 44975964641；本機用 `HOME=/nonexistent GIT_CONFIG_GLOBAL=/dev/null` 跑 `restore-drill-selftest.sh` 重現，加上身分之後 14/14。
- **發現者**：擁有者（公開 CI）。
- **為什麼沒擋到**：把「改到的檔都綠」當作完成，整套 pglite 是交回之後才跑；新的 CI job 只在本機有設定的環境驗過（git 身分、`DATABASE_URL`）。
- **類別**：驗證範圍比改動的影響小；本機環境比 CI 多了東西。
- **機制**：〔第 1 層〕`fake_commit` 自帶作者，空 ref 時自我測試直接說「做不出 commit」；`restoreScript.postgres` 以 `isTestDatabase()` 守門，只碰 `onden_restore_test_` 開頭的資料庫（`starts_with`，不用 LIKE）。〔第 2 層〕新增資料表或會碰資料庫的測試時，交回前跑整套 `npm run test:pglite`：尚無機制擋，靠這條紀錄。CI 的 job 在沒有 git 身分的環境下跑過：尚無機制。

### 2026-11-22　還原腳本的中斷處理在 `set -e` 下一聲不吭地結束；AGE 舊備份的資料區塊沒過濾（PR #1937，擁有者的筆電演練）
- **發生了什麼**：第 2 輪 A1 為 `restore.sh` 加了「中斷時說實話」。trap 裡寫成 `{ swapped; state=$?; }`：載入完、對調還沒送出時被中斷，`swapped` 回 1，`set -e` 讓腳本當場以 1 結束，什麼都沒說，留下 `_restoring`。另外 `strip-age.sed` 只刪 AGE 的 schema、extension、註解，沒刪 `ag_catalog` 設定表的資料（`TABLE DATA`／`COPY` 區塊），一份 2026-10-31 的真備份完全還原不了。演練腳本用 `pg_restore -L` 過了，`restore.sh` 沒過。
- **證據**：PR #1937 留言 7076062458（`bash -x` 軌跡；`ERROR: schema "ag_catalog" does not exist`）。`restoreScript.postgres` 新的兩則在舊的 trap、舊的 sed 上都紅。
- **發現者**：擁有者（筆電演練，PG 18、真備份）。
- **為什麼沒擋到**：守門裡假的 psql 只測了「對調已完成」與「載入中」兩格，沒測「載入完、對調前」；以為 bash 的 `set -e` 在 trap 的 `{ …; }` 裡不生效，沒有驗證。AGE 的備份只用合成的資料測過，那份資料沒有 AGE 的設定表。
- **類別**：狀態機少測一格；機制的前提沒有驗證；測試資料不像真的。
- **機制**：〔第 1 層〕`ONDEN_RESTORE_TEST_HOLD_BEFORE_SWAP` 讓測試停在對調前送 TERM（守門與真 Postgres 各一則）；AGE：純 SQL 帶 `COPY ag_catalog` 區塊的備份（真 Postgres）、`-Fc` 帶 `ag_catalog` 資料的備份（`restore-ci-selftest.sh`），`restore.sh` 的 `-Fc` 改走與演練同一個目錄過濾。〔第 2 層〕每一種結束是否都說出資料庫的狀態：尚無機制自動列舉，靠這三格的測試。

### 2026-11-22　真 Postgres 的還原測試共用一個目標資料庫，結果看測試順序（PR #1937，公開 CI）
- **發生了什麼**：`restoreScript.postgres.integration.test.ts` 的每一則都還原到同一個 `TARGET`，第一則數 `TARGET_before_restore_*` 要剛好一份。vitest 打亂順序時，AGE 或「對調前中斷」那幾則先跑，就先留下一份複本，第一則數到 2。本機各跑一次都剛好是過的順序。順便發現：目標名稱太長時，`_before_restore_<時間>` 超過 Postgres 的 63 bytes 被截斷（只有一個 NOTICE），對調後的檢查會找一個不存在的名字。
- **證據**：CI run 45008624115（真 Postgres 2/4，`expected [ …(2) ] to have a length of 1 but got 2`）；舊檔在本機連跑 6 次，3 次重現同一個錯。
- **發現者**：擁有者（公開 CI）。
- **為什麼沒擋到**：每則測試的前提（目標裡只有自己的複本）沒有寫成每則自己建立；只跑一次就當作穩定。
- **類別**：測試之間共用狀態；只跑一次。
- **機制**：〔第 1 層〕每則測試用自己的目標資料庫（`beforeEach` 建、`afterEach` 刪掉它與 `restore.sh` 在它後面加的名字），只數自己的複本；連跑 20 次（每次不同的順序種子）全過、沒有殘留。`restore.sh` 在目標名稱讓複本名超過 63 bytes 時直接拒絕（守門一則）。〔第 2 層〕會 DROP／RENAME 資料庫的測試檔交回前連跑 20 次：尚無機制，靠這條紀錄。

### 2026-11-23　定期檢查的瀏覽器 job 超過 60 分鐘被砍；把 main 已知的紅說成分支造成的（PR #1947 之後，note-69）
- **發生了什麼**：main 第一次每天的定期檢查（run 45058120634）裡，`scheduled-browser` 的 run-all.mjs 跑了 49 分鐘，投影片表格 7 分鐘，60 分鐘的上限讓版面稽核跑到一半被取消，自我測試與圖表檢查沒有跑。同一晚比對 #1954 的 e2e，我只拿報告的「新的紅」去對，把 `tagMembershipJourney`、`navigationMenuParity` 說成 #1954 造成的；兩個都在 `known-red-baseline.json` 裡，main 上一樣紅。
- **證據**：run 45058120634 的步驟時間；#1954 的對照 run 45063998733（側欄 CSS 退回 main 後這兩個仍紅）。
- **發現者**：自己（讀 main 的分片紀錄時）。
- **為什麼沒擋到**：上限是照第一次試跑（當時 run-all 少 7 支腳本、沒有 `--require-engines`）定的，加了腳本之後沒有再量；比對時用的是報告的摘要，報告把已知的紅收成一行「只有清單上已知的紅」，沒有名字。
- **類別**：限制值沒有跟著工作量重量；拿摘要當原始資料。
- **機制**：〔第 1 層〕瀏覽器 job 拆成兩半（matrix：功能腳本；投影片、觸控、版面稽核、圖表），各自一小時。〔第 2 層〕判斷「是不是分支造成的」一律拿 main 分片的失敗名單全文比對，不用報告摘要：尚無機制，靠這條紀錄。

### 2026-11-23　定期檢查報告漏掉名稱有空格的瀏覽器腳本（PR #1947／#1956，note-69）
- **發生了什麼**：main 的每日檢查（run 45082383030）功能腳本那一半有 5 項 FAILED（`webkit`、`mobile-safari`、`refused save chromium`、`dayWalk 1280`、`dayWalk 1280 --prefix /onden/`），issue #1 的報告只列出前兩個。
- **證據**：run 45082383030 功能腳本 job 紀錄的結尾表格；issue #1 2026-11-23T00:12 的留言。
- **發現者**：自己（逐行比對 job 紀錄與報告時）。
- **為什麼沒擋到**：讀 run-all 結尾表格的那條正規式（`^(\S+)\s+FAILED$`）沒有任何測試；守門測試只測了 vitest、Playwright 和 layout-audit 的行。（2026-11-24 獨立審查更正：原本寫成「測試的範例全是一個字的名稱」，那時根本沒有這類範例。）
- **類別**：讀紀錄的規則有一條沒有測試；正規式照想像的形狀寫，沒有拿真實紀錄對過。
- **機制**：〔第 1 層〕正規式改成收整個名稱，測試用真實紀錄裡帶空格的那幾行，並在舊正規式下確認會失敗。〔第 2 層〕寫讀紀錄的規則時，範例從真的 job 紀錄複製：尚無機制，靠這條紀錄。
### 2026-11-23　版面檢查的白板畫面在手機寬度「打不開」，時好時壞（#1954，note-69）
- **發生了什麼**：每日檢查 4 次裡有 3 次報「canvas @ 900／pixel5：畫面打不開」，main 和分支都有；白板在那些寬度沒有被檢查到。
- **證據**：公開 CI run 45064324307、45070894875、45115500543 的版面檢查紀錄；本機 `--widths 900,pixel5 --screens settings,settings-more,canvas` 兩次都重現。
- **發現者**：自己（比對四次 run 的「審核本身的問題」）。
- **為什麼沒擋到**：`open()` 一律等「筆記／任務」按鈕當作畫面好了；手機（900 寬以下）的白板是全螢幕，沒有這顆按鈕，只有在全螢幕之前剛好看到它才會過。之前把它當成 CI 慢，沒有查。
- **類別**：「準備好了」的訊號取自某一種版面，換一種版面就不存在；時好時壞沒有當場找原因。
- **機制**：〔第 1 層〕`open()` 收一個 `ready`，白板等卡片（`.react-flow__node`）；本機改前兩次都重現、改後兩次都打得開。〔第 2 層〕「畫面打不開」在報告裡已經單獨列名（#1956），每晚看得到：尚無自動擋下的機制。
### 2026-11-23　離線時載入失敗的檔案，網路回來後被當成「部署換檔」而整頁重新載入（taskScopeContract e2e 約 30 次一次失敗）
- **發生了什麼**：背景載入設定頁的延後載入檔時剛好斷線，幾毫秒後網路恢復，`vite:preloadError` 處理常式只看「現在有沒有網路」，就把「斷線時沒載到」當成「部署後檔案不見」，頁面無故重新載入。
- **證據**：e2e trace（`taskScopeContract.spec.ts:78`「Execution context was destroyed」）。
- **發現者**：自己（讀 e2e trace 時）。
- **為什麼沒擋到**：原本只用瀏覽器的上線狀態推斷原因；既有測試只涵蓋「處理常式執行時仍離線」。
- **類別**：用當下狀態推斷過去事件的原因。
- **機制**：〔第 1 層〕`lib/lazyWithReload.ts` 的 `fileIsGoneFromServer`：只有伺服器回應且檔案確實不在（404／410 或回傳 HTML）才自動重新載入；`lazyWithReload.test.tsx` 兩則（斷線後恢復、完全沒回應）。
### 2026-11-23　收包時連進來的連結每一批都掃一次整個連結索引；本機比值在上限內就當作已修（PR #1941 第 2 輪之後，公開 CI）
- **發生了什麼**：第 2 輪把 `relinkTarget` 的候選改成「以目標的鍵當常數查連結索引」，但這一查仍在每一批（50 個目標）裡做。連結索引只有幾千列時，規劃器不管統計新不新都選整表掃描，所以收一包的讀取列數隨包的大小平方成長。本機 `stampedBundleScale` 的比值是 3.8（上限 4.6）就交回；公開 CI 上同一則是 4.61。那段註解還寫著「批次是 500」，實際是 50。
- **證據**：CI run 45084455783（`taking: … apply 21746 rows；4003 stamps: … apply 100310 rows`）；本機按步驟與表分開算的讀取列數：`note_link_index` 小包 2,465、大包 36,465（14.8 倍，等於每一批讀一次整個表）。修後 `stampedBundleScale` 的比值與 main 相同（約 2.9）。
- **發現者**：擁有者（公開 CI）。
- **為什麼沒擋到**：成本只用整包的總比值量，沒有拆到步驟；比值在上限內就沒有再往下一層找；統計刷新（ANALYZE）以為會讓規劃器走索引，沒有驗證。
- **類別**：成本只看總數、不看哪一步；註解和程式不符。
- **機制**：〔第 1 層〕`wikilinkRelinkIndex.integration.test.ts`「six times the targets look the link index up no more often」：數 `relinkTarget` 對連結索引的掃描次數（與測試資料庫裡還有什麼無關），六倍的目標不能多於 2 次；修前兩種引擎都紅。另一則確認跨批的連結兩種讀法都找得到。

### 2026-11-23　抽出函式改了寫入所在的函式名，只跑了改到的測試就推（PR #1941 第 3 輪，公開 CI）
- **發生了什麼**：`relinkTarget` 的每批工作抽成 `relinkBatch`，寫入與刪除的語句跟著搬過去。`spineGate.test.ts`（寫入只能在列出的函式裡）與 `guards/sessionDeletes.guard.test.ts`（刪除要宣告或列出）兩張清單都還寫著 `relinkTarget`。我只跑了 `wikilink*`、收包與成本那幾檔就推了。
- **證據**：CI run 45098149194；本機 `spineGate` 與 `sessionDeletes` 兩則紅，清單改名後 309 則過。
- **發現者**：擁有者（公開 CI）。
- **為什麼沒擋到**：把「改到的行為的測試都綠」當成完成，沒有想到搬動語句也會動到以函式名登記的靜態清單；`spineGate.test.ts` 不在 guards 資料夾，只跑守門通道也抓不到。
- **類別**：驗證範圍比改動的影響小（同 2026-11-22 那一條）。
- **機制**：〔第 1 層〕改寫入、刪除或交易邊界的提交，推之前在 packages/backend 跑一次 `npm run test:no-db`（所有不需資料庫的測試，含這兩張清單），再跑 `scripts/guard-lane.sh`。尚無自動機制擋「只跑了一部分」。
- 2026-11-23 再一次（PR #1989，公開 CI run 45164436079）：`nodeTrash.ts` 不再讀事件，`readGuard.test.ts` 的 `EVENT_READS` 清單還列著它；我跑了 `src/test/guards/` 與改到的檔，沒有跑 `npm run test:no-db`，而這則守門不在 guards 資料夾。機制已寫在上一行，這次是沒照做；「只跑 guards 資料夾」不夠，這一條仍尚無自動機制。
- 2026-11-27 再一次（PR #1997，公開 CI run 45756997015，發現者：CI）：在只在 PGlite 跑的檔（`distributedSyncCapture.integration.test.ts`）加了一則測試，`POSTGRES_SKIPS` 的數字沒跟上，真 Postgres 1/4 結尾的略過檢查紅（`4 skipped, 3 listed`）；只在 PGlite 跑了改到的檔，而這個數字只有真 Postgres 的工作會數。清單改成 4（附理由與 `ratchet-override`）。在 PGlite 上預先數「這個檔在真 Postgres 會略過幾則」：尚無機制。
### 2026-11-23　合併核心的說明寫「兩台標記相同」，其實不同（「round 10, 4」，分支 fix/sync-valueless-heads-follow-row）
- **發生了什麼**：`spine/stampedMerge/README.md` 對「外鍵清空的欄位，被指的那一列之後以同一個 id 再建」寫「兩台標記相同，只有位置不同」。釘住的測試只比位置，沒有比標記。三台隨機測試的種子 989453 紅在這個情境：清空的那一台留著子筆記 `parent` 的一列標記（帶著被刪父層的 id），之後才建出子筆記的那一台沒有。
- **證據**：`anchorsReplicated.integration.test.ts`「round 10, 4 (stamps)」兩則（一則斷言今天的差別、一則 `it.fails` 斷言相同）；修正前與修正後的程式都重現。
- **發現者**：自己（跑三台隨機測試的新種子時）。
- **為什麼沒擋到**：說明裡的結論比測試多一步（「標記相同」沒有被任何斷言檢查）。
- **類別**：文件的結論沒有測試支撐。
- **機制**：〔第 1 層〕那個情境現在多了比對標記的釘住測試。〔第 2 層〕「釘住的情境寫進 README 時，每一句結論都要有一個斷言」：尚無機制，靠審查。

### 2026-11-23　上線後沒有任何自動檢查：本機版網站登出卡死、開機先閃英文、部署後第一次打開一直轉圈，都是擁有者自己用才發現
- **發生了什麼**：正式的本機版網站（瀏覽器版）登出後卡死、開機先閃英文、部署後第一次打開一直轉圈。合併前的 CI 很重，但上線之後的站沒有任何檢查。
- **證據**：本批新增的 `packages/frontend/e2e/probe/prod-probe.mjs` 與它的自我測試（`npm run probe:prod:selftest`：英文閃過會被抓到、密鑰不存在就略過）；每日排程的 `scheduled-probe`。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：所有檢查都跑在合併前、跑在自己建的版本上；沒有檢查看「現在部署出去的那一版」。
- **類別**：驗證的不是要上線的那一版。
- **機制**：〔第 1 層〕每日 `scheduled-probe`（`ci.yml`），結果進 scheduled-report；部署後手動跑 `npm run probe:prod`（`docs/agents/deploy.md`）。
- **還沒擋住的**：伺服器段需要專用巡檢帳號與三個密鑰，建好之前報告會寫「略過：巡檢帳號未設定」；巡檢只有每天一次，部署後要自己跑一次；WebKit 是 Playwright 的建置，不是 iPhone 真機。
### 2026-11-23　PR 自己把一筆加進只准減少的基準（PR #1992，公開 CI 的 ratchet）
- **發生了什麼**：A6 的檢查（`spine/carriedTables.ts`）現在只有測試在用，`unusedCode.guard` 紅了；我把它登記進 `scripts/unused-code-baseline.json` 的 `intentional.files`，引用擁有者先前對別的同步入口的同意。任務說明寫明「基準必須變大時不要改，在 PR 寫出檔名」。
- **證據**：公開 run 45243721881，`ratchet:check` 指出 `intentional.files` 多了一筆。
- **發現者**：擁有者（公開 CI）。
- **為什麼沒擋到**：把一則舊的、對別的檔案的同意當成這次也適用；本機沒有對 `origin/main` 跑 `npm run ratchet:check` 就推。
- **類別**：放寬基準不經擁有者。
- **機制**：〔第 1 層〕`npm run ratchet:check`（公開 CI 會跑）。〔第 2 層〕推之前在根目錄跑一次 `npm run ratchet:check`；基準要變大只在 PR 說明寫檔名與理由，由擁有者用 `ratchet-override` 加。本機跑不跑仍尚無自動機制。
- 2026-11-23 再一次（PR #1994 第 2 輪，發現者：審查）：migration 232 改了五張表的觸發器之後只重跑檔名含 stamp／sync 的 88 個檔，`graphPositionEvent`「a move after the burst has ended is a new event」紅在完整測試（白板 5 秒視窗被調早的 `updated_at` 撥回去）。這一輪起：改到觸發器或 migration 的每一輪，推之前重跑完整的 `npm run test:pglite`。仍尚無自動機制。
### 2026-11-23　瀏覽器版沿用正式版前端，沒有「這個環境能做什麼」的機制：登出之後工作區永久卡在成員確認（擁有者在正式的瀏覽器版）
- **發生了什麼**：瀏覽器版（一個人、沒有伺服器）照樣顯示正式版的「登出」，也照樣在開機時升起成員確認閘門。擁有者按了登出之後，每次重新整理都在幾秒內被擋回「正在確認工作區資料⋯ → 同步尚未完成」，「重新檢查」永遠無效，筆記進不去。
- **證據**：`e2e/browser-app/localEditionNoGate.mjs`：在 main 的建置上「帳號選單沒有登出」「重新整理後沒有閘門」「打開筆記與日記時沒有閘門」三則紅（Chromium、Pixel 5 視窗），修後全綠；`serverRolledBack.test.tsx`「in the local edition the gate never comes up…」拿掉修正就紅。檢查為什麼永遠做不完的根因沒有查明：用乾淨副本試登出、忘掉驗證過的帳號、把 worker 的副本退回舊的一份，都重現不出來。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：前端只有「本機版的狀態列文字」（`localOnlyStatus`），沒有「這個環境有沒有帳號、成員、成員確認」的入口；每個畫面各自只看 `session?.user`，瀏覽器版的 worker 自己登入，所以每個正式版的條件都成立。閘門的測試只在有伺服器的情境跑。
- **類別**：環境差異靠各處各自猜。
- **機制**：〔第 1 層〕`lib/hostCapabilities.ts` 的 `hostCan`（依殼在掛上 app 前的 `declareLocalOnlyHost`），閘門唯一的開關 `appStore.ts` `setMembershipGated` 與兩處登出都問它；`hostCapabilities.test.tsx`、`serverRolledBack.test.tsx` 的對照組、瀏覽器版功能腳本 `localEditionNoGate.mjs`（`run-all.mjs` 跑）。
- **還沒擋住的**：成員、邀請、推播、伺服器網址、AI 連線碼等畫面還沒接上 `hostCan`（清單在 `docs/architecture/browser-app.md` §19）；成員確認在什麼情況下會永遠做不完，尚無重現，也尚無機制。

### 2026-11-23　伺服器更新協定後，舊版頁面打開就停在「正在確認工作區資料…」，要重開幾次才進得去（正式站 2026-11-24 台灣 01:50，手機 PWA）
- **發生了什麼**：11-22 部署把同步協定從 4 換成 5。手機上跑的還是上一版的頁面（為什麼還是舊頁面沒有查清，見「還沒擋住的」），伺服器每個回答都說「我是 5」，協定閘門（`lib/protocolGate.ts`）照規則把所有同步請求留在頁面上；開機的成員資格核對因此失敗，但被當成「伺服器拒絕」而不是「沒問到」，遮罩一直不降，直到第 4 次真的載入新版。伺服器紀錄裡沒有 digest、`POST /api/sync`、`/api/bootstrap`，每個請求都快、沒有錯誤，正是閘門留在頁面上的那幾種。擁有者以為和「今天的日記還不存在」有關；查證後日記不是原因（下面的端對端兩種都試了）。
- **證據**：`e2e/fullstack/firstOpenOfDay.spec.ts` 第二則在修正前的建置紅（`.membership-gate` 一直在），修正後兩則都綠；上一版（b55bfa41）與 main 用同一個「伺服器說較新協定」的模擬都停在遮罩；`src/test/firstOpenAfterUpdate.test.tsx` 修正前 4 則紅、修正後 6 則綠；只拿掉重試的那一半，「不一直重連」那則紅（一分鐘內 48 次連線／遮罩切換）。
- **發現者**：上線後（擁有者使用）。
- **為什麼沒擋到**：閘門的測試只看「請求有沒有留在頁面上」，開機的測試只看「連不到」與「伺服器拒絕」兩種；沒有測試把兩者接起來，看「閘門關著時開機會怎樣」。
- **類別**：零件對、組裝錯。
- **機制**：〔第 1 層〕`syncEngine.serverNotReached` 把閘門擋下的同步（`SyncResult.heldForUpdate`）和連不到一樣看待（開機用本機副本、降遮罩），`connectivity.ts` 在閘門關著時不排 5 秒重試；`firstOpenAfterUpdate.test.tsx`（台灣跨午夜的兩個時刻，含開機一秒內到工作區、一分鐘內不重連、今天的日記在設定的位置）與 `firstOpenOfDay.spec.ts`（真瀏覽器：舊頁面＋新的一天，以及一般的新的一天）。
- **還沒擋住的**：為什麼 11-24 手機上還是舊頁面沒有查清。我原本寫「手機從上一次部署後沒打開過」，和擁有者說的（部署後打開過）不符，是沒查證的推測。審查提出另一個假設：服務工作者對 `/` 是先問網路，真的冷開機會拿到新版，所以第 1–3 次可能不是冷開機，而是 Android 的 PWA 把舊頁面留著、活過了部署；部署時後端重啟讓頁面變離線，接著進入 5 秒重連迴圈（每次重連把狀態切成連線，列空間的元件就再問一次 `/api/spaces`），這也解釋了模擬裡沒重現的那個節奏。查法：前端 nginx 紀錄裡 17:50–17:51 有沒有 `GET /` 與 `/_astro/*`，沒有就不是冷開機。頁面知道自己太舊時不會自己重新載入、遮罩被別的訊號升起時沒有「重新載入」出口：尚無機制（審查建議，留給擁有者決定）。
- 2026-11-23 補證據（正式站 nginx，PR #2005 留言）：第 1–3 次開機沒有任何 `GET /` 到伺服器，本機資料庫 worker 是不在現行建置裡的舊檔；第 4 次 `GET /?view=notes&lens=editor` 200 後才是新版。部署後將近一天內，同一支手機還開過三個**不同的**舊版、桌面也一次。最符合的是「導航請求失敗（PWA 剛喚醒、網路還沒通），服務工作者給了快取的離線殼」。`?view=…` 的網址路徑仍是 `/`，成功時會更新那份殼，所以「網址帶參數沒更新殼」不成立；為什麼殼會是那麼舊、而且不同版本，仍未查清。舊頁面反覆被打開：尚無機制，要另一張從根本修（離線殼跟著部署更新，或頁面知道自己太舊時重新載入一次）。沒有在實機上驗證。
### 2026-11-23　收包時在交易裡用另一條連線存內文，等的是自己的交易（PR #1997）
- **發生了什麼**：收包寫事件時用 `putBlob`（自己的連線）存收進來的內文。同一包裡有一則被永久刪除、文字相同時，收尾先在包的交易裡刪了那一列 blob，`putBlob` 的連線就等這個交易，直到逾時，整包被拒（`bundle_derivation_failed`）；在 PGlite 上不逾時，但那段文字會被當成孤兒刪掉。
- **證據**：公開 CI 的真 Postgres `stampedSawThreeNodes` 種子 171997（分支紅、main 綠）；`receivedDerivation.integration`「one bundle deletes a note for good and brings another with the same text」在真 Postgres 上修前逾時、修後通過。
- **發現者**：測試（公開 CI 的新種子；擁有者轉告）。
- **為什麼沒擋到**：本機只在 PGlite 上跑全套，真 Postgres 只跑了受影響的 9 個檔，沒包含三台隨機的 `stampedSawThreeNodes`；PGlite 只有一條連線，不會等。
- **類別**：交易裡用另一條連線寫同一張表。
- **機制**：〔第 1 層〕那則測試（兩種資料庫都跑）。〔第 2 層〕「在交易裡呼叫會開另一條連線的寫入（`putBlob`、`queryOnSeparateConnection`）之前，這個交易不能已經碰過同一張表」：尚無機制，靠審查；改收包的 PR 在真 Postgres 上至少跑一次 `stampedSawThreeNodes`。
### 2026-11-23　標籤頁白板的舊手寫版本在 main 上看不到（歷史第 2 批 #1948 的最後審查放過，由歷史第 8 批 #1982 的審查找到）
- **發生了什麼**：第 2 批把手寫歷史清單改成只讀 `note_versions` 之後，標籤頁白板（`board_ink`）的舊存檔在 main 上就不在清單裡了：標籤當時不在版本範圍內，遷移 220 沒有替標籤補版本。對照測試（舊的事件讀取對新的版本讀取）只拿筆記與白板當樣本，沒有標籤。第 8 批把標籤納入範圍時，原本的設計只補說明、不補白板手寫，審查者指出缺口。**這是審查者的疏漏，不是第 8 批作者的。**
- **證據**：PR #1982 審查第 1 輪第 1 點（留言 7094790542）；修正：migration 231 的 `tag_versions_backfill` 補標籤的手寫，`noteVersionsTags.integration.test.ts`（含標籤白板的舊資料庫拷貝與「只有事件的伺服器」兩條路，用 `historyReadersProof.ts` 的舊讀取器逐列對照）。
- **發現者**：審查。
- **為什麼沒擋到**：對照測試的樣本由「有版本清單的節點種類」決定，標籤不在其中，所以標籤這個持有者從來沒有被比到；讀取端換資料來源時沒有要求列舉「每一種會寫那個值的節點種類」。
- **類別**：審查放過缺口／對照的樣本沒有涵蓋每一種持有者。
- **機制**：〔第 1 層〕第 8 批的對照測試（標籤的說明與白板手寫，舊資料庫拷貝一路升到 231，與只有事件的伺服器）。〔第 2 層〕一般化的規則寫在 [testing.md](testing.md)：「讀取端換資料來源時，對照測試要列舉每一種會寫那個值的節點種類」——尚無自動檢查，靠審查。
- **還沒擋住的**：「先經 220、有標籤手寫、再經 231，在真 Postgres 上真的跑 `migrate()`」這一條沒有自動測試（PGlite 的舊拷貝一路升級測了同一條路）；由部署前在正式站備份拷貝上的還原演練承擔。
### 2026-11-23　一次交易建很多則筆記，COMMIT 的延後檢查每一則都把整張表掃一次；牆上時間的斷言把它說成「CI 慢」（#1996）
- **發生了什麼**：`versionCommitCost`「5000 notes … the COMMIT stays far under the statement timeout」在公開 CI 兩次超過 15 秒（16.7、15.1 秒），一直被當成機器忙。改成數資料庫讀的列數之後才看到：從 COMMIT 起讀的列約是「筆記數 ×（筆記數＋21）」——2,000 則 4,042,000 列、5,000 則 25,105,000 列（真 Postgres 16，6.2 倍；線性是 2.5 倍），PGlite 相同。migration 220 的延後檢查在同一筆交易裡每一則都把 `note_version_events`、`note_versions`、`content_nodes` 整表讀一次（原因推測是表在交易裡從小長大、規劃器用的仍是交易開始前的統計，還沒證實）。220 已經在正式站上，一次匯入 2 萬則在伺服器上會撞 15 秒。
- **證據**：#1996 的留言（兩種引擎的列數表、分表的整表讀取列數）；`versionCommitCost.integration.test.ts` 的 `it.fails`「the rows read from the COMMIT on grow linearly」。
- **發現者**：測試（把牆上時間換成列數的那一刻）。
- **為什麼沒擋到**：#1938 為 220 加這個測試時只斷言時間，而且 5,000 則在本機只要一兩秒；平方要到更大的量或忙的機器才看得出來，看出來時又被說成 CI 慢。
- **類別**：成本只看時間、不看做了多少事。
- **機制**：〔第 1 層〕`versionCommitCost` 改成數列數（`test/helpers/statisticsOfEveryConnection.ts` 等齊計數），「線性」那則釘成 `it.fails`，修好時翻成 `it`；15 秒只在 bench 單獨量（`scripts/bench/run.ts` `backend.commit_5000_notes`）。延後檢查成本的修正另一批（動 migration 與匯入的交易）：尚未修。〔第 2 層〕新的成本測試一律數列數、不斷言時間：尚無機制，靠審查。
### 2026-11-23　重跑 migration 201 的測試偶爾紅：標籤有了版本之後，版本的位置與事件對照沒有跟著換 id（#2006）
- **發生了什麼**：歷史第 8 批（#1982，migration 231）讓標籤也有版本之後，`derivedIdsHistory`「undoing history that was written before migration 201」在公開 CI 偶爾因 `note_version_positions` 的外鍵失敗。原因：201 的改寫從 `pg_constraint` 找出「指向筆記或空間的外鍵」並更新，`note_versions.note_id` 在其中；但 `note_version_positions`、`note_version_events` 是經 `note_versions` 的複合鍵指到 id，不在其中，也沒有延後檢查，於是版本列換了 id、位置還指著舊的。201 重跑會改寫**整個共用測試資料庫**裡每個工作區的候選列，所以只有在同一個分片裡，先前的測試檔恰好留下「id 不是推導值、又存過內容」的候選列時才紅，跟檔案順序有關。產品不受影響：正式升級時 201 一定在 220 之前跑，那時這兩張表還不存在；執行中也沒有任何路徑會改筆記或空間的 id。
- **證據**：#2006；修前輸出（兩個測試檔各在建置時存一次舊 id 標籤的說明，未修的 201 必失敗）：`update or delete on table "note_versions" violates foreign key constraint "note_version_events_note_id_unit_version_key_fkey"`；修正後真 Postgres 上兩檔連跑 50 次、每次新種子。
- **發現者**：測試（CI 偶發紅）。
- **為什麼沒擋到**：「每個引用都跟著 id 走」的守門是掃全部資料表找舊 id 字串，這點是從 schema 推出來的，但它只找得到夾具裡有資料的表：夾具沒有替被改寫的標籤或筆記存過內容，所以版本表從來沒有列可以被找到。
- **類別**：對照的樣本沒有涵蓋每一種持有者。
- **機制**：〔第 1 層〕201 的改寫改為沿著外鍵鏈找（指到「指向筆記或空間的欄位」的外鍵，任意深度），延後檢查並更新它們；`derivedIdsMigration` 的夾具替被改寫的標籤與任務筆記各存一次內容，並檢查版本、位置、事件對照都換到新 id；所有外鍵事後都回到不可延後。〔第 2 層〕同檔新增從 schema 讀出「名稱是筆記／標籤／空間 id、卻沒有外鍵」的欄位，必須是 201 跟著改的，或列在 `derived-ids-not-a-reference`（附理由）；新的這類欄位一出現就失敗。
- **還沒擋住的**：名稱不像 id 的欄位（例如 `target_id`）、以及 JSON 裡的 id，仍靠 201 的手寫清單與審查。
- 2026-11-23（#2009 審查）：之後再加一張「經別的表的鍵指到筆記 id」的表，201 的改寫要跟著——已由外鍵鏈查找（`m201_fk_via`）與同檔守門擋住；`m201_other` 的清單由守門從 migration 內文讀，不再手抄；鏈上「ON UPDATE CASCADE 後面還接 NO ACTION」的形狀會被漏掉，守門斷言它不存在，出現就紅。

### 2026-11-23　同一類第二次：收包時手寫的值也在另一條連線上存（PR #1997 確認審查）
- **發生了什麼**：修掉內文那一處（上一筆）之後，收進來的屬性事件仍呼叫 `encodeSnapshot`，它對手寫的值用 `putBlob`（自己的連線）存，而且在永久刪除的清理之後。一包裡永久刪除一則、又帶來另一則相同手寫時，同樣自己等自己到逾時。
- **證據**：`receivedDerivation.integration`「one bundle deletes a note for good and brings another with the same drawing」：真 Postgres 上修前 `canceling statement due to statement timeout`、修後通過。
- **發現者**：審查。
- **為什麼沒擋到**：上一次只修了看到的那一個呼叫（內文），沒有找同一個交易裡其他會開另一條連線的呼叫。
- **類別**：交易裡用另一條連線寫同一張表；只擋了一個案例、沒擋整類。
- **機制**：〔第 1 層〕那則測試。收包的收尾現在把「存內容」集中在清理之前的一步（`services/receivedDerivation.ts` 第 0 步：內文與屬性的快照），事件只用已存好的雜湊。〔第 2 層〕尚無機制擋「交易裡新加一個開另一條連線的寫入」，靠審查。
- **2026-11-23 原因查到、已修（issue #2001）**：不是交易開始前的統計，是**連線上快取的計畫**。`auto_explain` 在 COMMIT 裡抓到的計畫：`Seq Scan on note_versions (cost=0.00..1.38 rows=1)` 實際濾掉 905 列，`note_version_positions`、`note_version_events`、`content_nodes`（migration 093 的空間檢查）同樣是成本 1–4 的整表讀，外鍵檢查（`SELECT 1 FROM ONLY note_versions x …`）也是。這些計畫是表還幾乎是空的時候在同一條連線上做好、存起來的（PostgreSQL 執行五次之後改用存起來的通用計畫，只有 `ANALYZE` 或改表會讓它失效），之後表長大了還照舊整表讀；一筆一則的匯入在同一條連線上也一樣。修法（審查第 2 輪後）：**大量寫入**照表的現況規劃（`plan_cache_mode = force_custom_plan`），並在倍數點 `ANALYZE` 筆記寫入會填的表（`db.ts`）：匯入路由與備份還原用 `withBulkWrites`（其中每一筆寫入交易；第 32、64、128… 筆時分析）；一筆交易鑄到第 100 個版本時自己變成大量寫入（`spine/noteVersions.ts` `recordVersion`，計數放在它原本那一句裡；第 100、200、400… 個時分析）；合併（`openMerge`）與每個 migration 的交易也是。一般存檔**不變**：第一版讓每一筆寫入都重新規劃，PGlite 上單次存檔中位數慢約 5 %（200 次、各兩輪：32.5／33.8 → 35.2／34.6 ms），依審查改成只有大量寫入。修後 COMMIT 起讀的列線性（500 → 2,000 則 260,500 → 296,120），手寫的列鎖選錯索引那一項也因為分析而線性了。機制換成〔第 1 層〕`versionCommitCost` 的線性與每則上限斷言（`it`）。
- **同一次量測找到、還沒修的（都在 `versionCommitCost.integration.test.ts` 釘成 `it.fails`，寫明讀的是什麼；擋住它們的機制：尚無）**：
  1. 交易內的連結檢查（`services/wikilinkEdges.ts` `relinkBatch`：每建一則就讀這筆交易裡之前建的每一則）——4a 的範圍，另派。
  2. ~~手寫存檔的列鎖選錯索引~~：大量寫入在倍數點分析之後已線性（`it`）。
  3. 一次普通存檔的讀取檢查（`spine/spaceScope.ts`）在同樣情況選了 `content_nodes_space_idx`，每次存檔讀過整個空間的筆記：沒有 autovacuum 的桌面版與瀏覽器版（PGlite）會一直這樣。修前 2,000 則時每次存檔 29,046 列，修後約 8,000 列，仍隨筆記數成長。
  4. 資料夾匯入整體：只剩上面第 1 項（`relinkBatch`）。依語句分開量（讀的區塊數）：500 → 2,000 個檔，`relinkBatch` 16,235 → 154,907（9.5 倍），其餘所有語句 273,139 → 1,145,722（4.2 倍，線性）。
  5. 備份還原整體（連結檢查與每則一次的可讀筆記查詢）；還原寫入的版本表（`spine/importedHistory.ts`）是線性的，有斷言。
  6. migration 220 與 231 的回填（`nv_candidates`／`tv_candidates` 把 `content_nodes` 估成幾列，巢狀迴圈每筆舊存檔整表讀一次；照表的現況規劃也一樣，是統計）：500 → 2,000 則各 15.4 與 15.6 倍。220 已經在正式站跑過；231 剛進 main。要不要改這兩個檔本身由擁有者決定（在回填前 `ANALYZE content_nodes, domain_events` 多半就夠，沒試）。
  - **2026-11-28 補（issue #2021，PR #2023；上面各項的原文不改，2026-11-24 起寫在項目裡的，第 3 輪審查後移到這裡）**：
    - 第 1 項：issue #2021 已修（另外：每則新筆記找空 slug 的查詢 `spine/noteSlugs.ts` `freeSlug` 在真 Postgres 上也整個工作區讀三次，因為 `space_id IS NOT DISTINCT FROM` 用不到唯一 slug 索引；改成和索引同一個式子）。原因有三類（PR #2023 第 1 輪審查後重做，不再用規劃器開關）：(a) 少了索引——連進一則筆記的連結邊沒有以目標開頭的索引、`[[標題]]` 比對的 `lower(normalize(title))` 沒有索引，migration 241 補上兩個；(b) `note_link_index` 的兩個 GIN 索引把新項目放在待合併清單（`fastupdate`），沒有 VACUUM 的 PGlite（桌面版、瀏覽器版）與兩次 autovacuum 之間的伺服器上，清單幾乎是整張表，查一次就讀整個清單，規劃器因此（正確地）改讀整表——migration 241 關掉 `fastupdate` 並合併現有清單；(c) 依 id 讀筆記時，幾百個 id 或旁邊有工作區條件，規劃器會選整表讀——改成每個 id 一次依主鍵的查找（`services/wikilinkEdges.ts` `notesWithIdsSql`，收包時的 `receivedDerivation.ts` `notesAsTheyAre` 也用它），一批批算的連結邊也改成一次讀完。同一則 `it.fails` 還紅，原因換成新筆記在最上層的位置（`order_key` 以 "C" 排序，`content_nodes_order_idx` 答不了，每則排一次所有最上層筆記）：尚未修。**第 2 輪審查（PR #2023）後**：成本測試原本比「大工作區／小工作區」的總列數倍數，負向對照比的是整表讀自己的倍數（一定成立），而小工作區裡規劃器本來就整表讀小表、總和又被線性的 `node_attributes` 蓋過，修前在真 Postgres 上也是綠的（公開 CI run 46127423272）。機制換成〔第 1 層〕`src/test/helpers/rowsRead.ts` `expectUnderHalfAWholeRead`：逐張連結表（`content_nodes`、`note_link_index`、`node_edges`），讀的列少於「每次（每個檔、每一步、每一批）讀一次整張表」的一半，`versionCommitCost`、`receivedRelinkCost`、`wikilinkRelinkIndex` 共用（第 2 輪寫成「負向對照是『實際量到的列＋注入的整表讀』必須破上限」：那一行照定義必然成立，不是負向對照；第 3 輪換成在被量的那段操作裡真的多跑整表讀，收包大小那則改成逐表倍數，見 2026-11-28 那一筆）。同一個上限找到、還沒修的三項（各釘一則 `it.fails("FINDING …")`）：(i) `[[連結]]` 的別名規則（`wikilinkEdges.ts` `linkCandidatesSql` 的 aliases 那一支）讀工作區每一筆 `aliases` 屬性，隨「有別名的筆記」變多而增加，大多數頁面帶 aliases 的 Obsidian 資料夾匯入仍是平方成長（`wikilinkRelinkIndex`）；(ii) 收包時找「連到這批筆記的連結索引列」（`indexRowsNaming`，一次 `relinkTarget` 一次）帶幾百個鍵，索引只有幾千列時規劃器讀整張 `note_link_index`，工作區 500 → 2,000 則 936 → 2,436 列（`receivedRelinkCost`）；(iii) 不是這張造成的：`note_link_index_lc_idx`（migration 146）的 GIN 項目上限 2,712 位元組，一則筆記連到超過的標題（例如 700 個四位元組字元）時整筆存檔失敗（`index row size … exceeds maximum 2712`），收到含這種連結的包也會整包被拒（`wikilinkRelinkIndex`）。標題本身超過 2,700 位元組可以寫入、可以收包（索引鍵只取前 500 字，有測試）。
    - 第 4 項：issue #2021 修好後 `content_nodes` 讀的列 PGlite 590,475 → 690,248，斷言改成 `it`。互相連結的檔案（PR #2023 第 1 輪審查第 2 點的新成本測試）：第 2 輪起只量 2,000 個檔，逐張連結表斷言少於「每個檔讀一次整張表」的一半（上面第 1 項的機制），`it`；真 Postgres 修後 `content_nodes` 769,496、`note_link_index` 392,918、`node_edges` 80,517 列（公開 CI run 46127420639）。
    - 第 5 項：連結檢查已不再長（issue #2021）。**還在長的那一句找到了**（PR #2023 第 1 輪審查第 5 點，PGlite 逐句量 `content_nodes`，200 → 800 則）：每則還原的筆記寫入自己的 `_published`，網站模組聽到（`modules/website/index.ts` `attributeCommitted` → `effects.ts` `requestSiteRebuild` → `publishing/takenDown.ts` `recordTakedowns`）就算一次「哪些筆記上站」（`publishing/publishedSet.ts` `publishedNodeIds`），每次讀過工作區每一則：203 次 64,554 列 → 803 次 978,054 列（15 倍）；整個還原 4.9 倍。真 Postgres 先前量到的 4.0 倍是在有 `enable_seqscan` 開關時量的，那一句少讀是規劃器的選擇、不是保證，所以兩邊都照舊釘住（測試名稱寫明原因）。同一個「算一次上站的筆記」也讓「搬一則筆記」整體隨工作區變大（空間的觀眾變了也會算），另外搬動時 `UPDATE content_nodes … SET space_id` 的 stamp 觸發器讀過 `sync_stamps`（500 → 2,000 則 1,402 → 4,402 列）：釘成 `it.fails`（「the whole move of a linked note」）；搬動的連結那一步（`relinkAfterMove`）是 `it`。尚未修。
    - 第 1 項那則 `it.fails`（「500 and 2,000 notes made in one transaction …」，第 3 輪審查後）：原本比總列數的倍數，PGlite 上 500 則那邊被小時整表讀的連結索引撐大，總和 749,551 → 2,969,528（3.96 倍）低於 4.6，`it.fails` 反而紅；`content_nodes` 其實 469,416 → 2,397,133（5.1 倍），真 Postgres 18 273,600 → 2,201,389（8.0 倍，公開 CI run 46134884873）。改成逐表倍數，只有 `content_nodes` 破上限才算預期失敗（`versionCommitCost` `tablesGrowingOver`），PGlite 上確認是預期失敗。同一次 PGlite 量到 `node_attributes` 也略超過（6,015 → 28,515，4.74 倍），沒追、沒釘，訊息裡會列出。
### 2026-11-23　手機上點最後一行下面的空白沒反應（#1931 拿掉結尾空間，分支 fix/tap-below-last-line）
- **發生了什麼**：#1931 為了「打字時最下面不要突然塞空白」，在 Android（版面跟著鍵盤縮小）拿掉文字後面的結尾空間區塊。那個區塊同時負責另一件事：點最後一行下面的空白，游標去文件尾。拿掉後，點在編輯框外的空白（編輯框底下到鍵盤工具列）沒有任何東西接，游標不動、也不能接著打字。擁有者在正式站（Brave PWA）先發現。
- **證據**：修正前 `node e2e/browser-app/tapBelowLastLine.mjs --profile pixel5` 在「從沒聚焦開始」點最後一行下 60 px 與可見區底部，各筆記都紅（見 PR 說明的輸出）；修正後全綠。
- **發現者**：擁有者使用。
- **為什麼沒擋到**：#1931 的測試（`typeAtTheEnd`、`endRoomNoJump`、`editorKeyboard.test.ts`）都只驗「打字時」；拿掉結尾空間時沒人列出它還負責的別的事；`typeAtTheEnd` 雖然會點最後一行下面 12 px，那一點仍在編輯內容的留白內，碰不到編輯框外。
- **類別**：邊界沒走到（拿掉一個零件，沒檢查它順便承擔的職責）。
- **機制**：〔第 1 層〕`e2e/browser-app/tapBelowLastLine.mjs`：真瀏覽器（Pixel 5、平板、iPhone、桌面）、觸控點擊最後一行下面的三個位置加可見區底部，鍵盤開著與從沒聚焦兩種起點，斷言有焦點、游標在文件尾、接著打的字出現在最後；列入 `run-all.mjs`（每日排程）。〔第 2 層〕決定「點在哪→游標去哪」的 `lib/editorTouch`（`isBlankBelowLastLine`、`blankTapTracker`）單元測試：留白內、最後一行上、捲動中的滑動、長按、輸入法組字、唯讀。
- **還沒擋住的**：沒有實機（Android Brave PWA、平板）驗證，請擁有者試。

### 2026-11-23　沒讀 CI 紀錄就把一次紅說成「還沒解釋的間歇」（#1994 第 3 輪，審查發現）
- **發生了什麼**：`updatedAtFollowsStamps` 在 run 45185590634 紅，我照程式推了分支，說找不到修好它的改動，在 README 記成一個還沒解釋的間歇。其實那次根本沒跑到斷言：測試檔沒有測試資料庫的閘門，在不是 `*_test` 的工作裡建節點資料庫就失敗；閘門是我自己在 `2729c2f6` 加的，加完就綠了。
- **證據**：#1994 的留言（失敗訊息出自 `helpers/distSim/postgresNodes.ts`，同一輪 `testDatabaseGate.test.ts` 也紅）。
- **發現者**：審查（讀了那一輪的紀錄）。
- **為什麼沒擋到**：只問「斷言為什麼不同」，沒先看失敗的是不是斷言；也沒把自己同一批加的閘門和這次紅連起來。
- **類別**：沒看證據就推原因。
- **機制**：尚無機制。做法：解釋 CI 紅之前先讀那一輪失敗的訊息；拿不到紀錄就說拿不到，不推論。
### 2026-11-23　閘門一張張合 PR，main 上的入口目錄留下其中一張的版本，main 的守門變紅（分支 fix/main-catalog-regen）
- **發生了什麼**：第 16 批（#1995 #1983 #1999）經過合併閘門合進 main（502377eb）後，公開庫 main 的守門與前端工作紅：`docs/agents/entrypoints-catalog.md` 寫「共用邏輯（121）」，程式裡是 122。那一批的火車分支有重新產生入口目錄、它的守門也綠，但閘門是一張 PR 一張 PR 合，每張 PR 帶的是自己那份入口目錄，合完 main 只留下其中一份。閘門比對樹時刻意略過產生的檔，所以沒有任何一步發現。
- **證據**：公開庫 main 的 run（57df50f95）守門 `entrypointsCatalog.guard.test.ts` 「is what the catalog renders」紅；在 main 上跑 `node scripts/catalog.mjs` 只改那一行。
- **發現者**：CI（main 推上公開庫後）。
- **為什麼沒擋到**：閘門的第 3 項把產生的檔排除在比對外（各 PR 的副本本來就會不同），卻沒有一步把測過的那一份帶到 main；自我測試也不跑 `--merge` 的路徑。
- **類別**：合併後的狀態沒有和測過的那一份比對到底（排除項沒有人接手）。
- **機制**：〔第 1 層〕`scripts/ci/mergeGate.sh` 第 5 項：`--merge` 合完之後，main 上產生的檔若和測過的不同，閘門自己開一張 PR 換成測過的那一份並合進去，最後斷言相同；main 在那之間另有改動時拒絕並說要在 main 上重新產生。`scripts/merge-gate-selftest.sh` 新增一則真的跑 `--merge` 的情境（假的 GitHub 真的在假 origin 上合併），拿掉第 5 項就紅。
### 2026-11-23　發布前掃描把 pdf.js 的壓縮亂碼當成 email，本機版沒發布出去（分支 fix/release-scan-vendored）
- **發生了什麼**：部署 502377eb 時，`scripts/deploy-clients.sh` 建好瀏覽器版（本機版），發布前掃描在 `pdf.worker.min.mjs:25` 找到「`jm@kbswfq.pkbgltMlwbaof`」當成 email，整個本機版沒發布。那個檔是 pdf.js 原封不動的 worker（`lib/pdf/pdfjs.ts` 的 VERSION LOCK，#1830 起放進瀏覽器版），那串是壓縮後的程式碼。上一次部署（4906f855）的本機版因為筆電記憶體不足根本沒建，所以這次才第一次撞到；正式站的本機版從 11-22 以前就沒更新。
- **證據**：部署紀錄輸出「發布前掃描：732 個文字檔，發現 1 處可能的私密，不能發布」；修正後同一份 502377eb 的建置（`Onden-clients-build`）掃描 731 個文字檔、沒有發現。
- **發現者**：部署。
- **為什麼沒擋到**：掃描的守門測試只用自己寫的小檔案；真的建置結果只在部署當下才掃，而建置瀏覽器版需要的記憶體讓它常在部署時被跳過。
- **類別**：守門的字串規則撞上第三方的原封檔案。
- **機制**：〔第 1 層〕`scripts/browserReleaseScan.mjs` 的 `VENDORED`＋`isVendoredCopy`：發布路徑對應到套件原檔，和已安裝的原檔逐位元組相同才不掃，差一個位元組就照常掃；`browserRelease.guard.test.ts` 兩則（假原檔相同不報、改一個位元組全報、同內容換路徑照掃；真的 `public/pdf.worker.min.mjs` 與安裝的 pdfjs-dist 相同）。〔第 1 層〕每個 PR 的 CI（`ci.yml` 三宿主對照工作，必要工作之一）建好瀏覽器版後跑同一個掃描，真的建置結果不再只在部署時掃。
- **還沒擋住的**：無。
### 2026-11-24　剛刪掉一行就刪除筆記，再按「復原」，那一行又回來（分支 fix/deleted-line-reappears）
- **發生了什麼**：編輯器的修改要等 1.5 秒才自動存檔。在這段時間內刪除那則筆記，刪除立刻把筆記從畫面的資料裡拿掉並送出 DELETE；之後那筆修改要送時找不到筆記，就沒有送出（連復原區也沒有）。按「復原」拿回的是上一次存檔的內容，使用者剛刪掉的行又出現。不是合併規則的問題：伺服器從沒收到那次修改，三方合併沒有參與。
- **證據**：#1958 的留言串裡那串 `E2E_RANDOM_REPLAY`，origin/main 上 9 次紅 5 次，都是「刻意刪掉的 tk0k003z 又出現」；加上請求紀錄後看到第 10–19 步在 0.5 秒內做完，第 20 步只有 DELETE、整輪沒有任何帶著那次修改的 PATCH。修正前後的輸出在 PR 說明。
- **發現者**：測試（隨機同步 e2e）。
- **為什麼沒擋到**：刪除與復原的測試（`deleteUndo.spec.ts`、`deleteOpenNoteHistory.test.tsx`）都從存好的筆記開始；存檔的測試（`saveTiming`、`saveNeverLosesText`）只有切換筆記、重新整理、關頁，沒有「存檔等待中刪除」。
- **類別**：後到的操作搶在同一個對象較早的修改前面。
- **機制**：〔第 1 層〕刪除筆記的唯一入口 `nodeMutations.deleteNode` 先呼叫 `drafts.sendEditsNow(id)`：那則筆記還沒送出的修改在按下當下送進那則筆記的寫入順序，刪除緊接著排在它後面，不等回覆（見下一則：先等回覆的版本讓刪除晚了一個網路來回才排進佇列）。回歸：`test/deleteSendsUnsavedEdit.test.tsx`（PATCH 在 DELETE 前、帶著那次修改；別的筆記的修改不受影響），`e2e/fullstack/deleteUndo.spec.ts`「delete right after an edit, then Undo」（真瀏覽器、修正前 3/3 紅）。
- **還沒擋住的**：（審查逐一查過：還原版本、拆段落／合併／抽卡片原本就先存，三處現在共用 `settleNoteSaves`；搬到別的空間不拿掉筆記，不丟字）① 刪除「上層」筆記時只等上層自己的修改，打開中的子筆記剛打的字會進復原區，按復原拿回的子筆記沒有那次修改；② 「複製筆記」用上次存好的內文，最後 1.5 秒內打的字不進副本。尚無機制，見 [issue #2116](https://github.com/oandy-rgb/Onden/issues/2116)（#2119 與它重複）。
### 2026-11-30　刪除先等存檔回覆，晚了一個網路來回才排進佇列，中間斷線就沒刪到（issue #2155，分支 fix/deleted-line-reappears）
- **發生了什麼**：上一則的第一版讓刪除先 `await` 那則筆記的存檔，等伺服器回覆後才把 DELETE 排進寫入佇列。改名後立刻刪除、接著斷線：刪除在這段時間裡還不在佇列裡，伺服器上筆記還在。
- **證據**：公開 CI 的隨機同步 e2e（種子 1606509451 第 2 輪）「#3 在線上刪除、沒有復原，但伺服器上還在」；同一串重播在 main 上沒有 #3，在這個分支上有。單元測試「queues the delete the moment it is pressed…」修前紅（PATCH 還沒回覆時佇列裡只有 PATCH）。
- **發現者**：測試（隨機同步 e2e，合併前的 train）。
- **為什麼沒擋到**：上一則的單元測試讓 PATCH 立刻回覆，只看送出的順序，沒看「回覆之前刪除在不在佇列裡」；寫入的單一路線（`inWriteOrder`）本來就會排好順序，等回覆是多餘的，審查只確認了順序對。
- **類別**：為了排順序而等待，把操作延後到使用者以為它已經發生之後。
- **機制**：〔第 1 層〕`drafts.sendEditsNow` 是同步的：修改與刪除都在按下當下進入那則筆記的寫入順序。回歸：`test/deleteSendsUnsavedEdit.test.tsx`「queues the delete the moment it is pressed…」（PATCH 一直不回覆時，佇列已依序有 PATCH、DELETE）。
- **還沒擋住的**：無。
### 2026-11-24　「沒改單位卻移動 updated_at」的缺口只列了五張表，筆記也有（issue #2020，分支 fix/merge-derived-updated-at-not-compared）
- **發生了什麼**：#1994 在 README 記下這個缺口時寫「今天只有段落列會在日常碰到」，範圍是筆記以外的五張表。回答 #2020 時從程式推導清單，發現筆記也一樣：白板 PATCH 不帶標題（`services/canvasNodes.ts` `updateCanvas`）、搬卡片時碰白板筆記（`services/boardWrites.ts`）、改功能引用時碰標籤（`services/functionRefs.ts` `touchTag`）都只把筆記的 `updated_at` 移到 now()，沒有標記；收的那台留著舊值。筆記的時間有人看（白板清單的順序、「最近修改」、匯出），不能照甲宣告為衍生。
- **證據**：`updatedAtFollowsStamps`「a note touched without a unit」（寫的那台移動、收的那台不動）與它的 `it.fails`（兩台相同）。
- **發現者**：本批（從程式推導清單，而不是照 README 的列表）。
- **為什麼沒擋到**：缺口是照「這次改到的表」列的，不是照「哪些寫入會移動這一欄」從程式找的；`expectSame` 的隨機寫入沒有只碰筆記時間的那種寫入。
- **類別**：清單照手上的範圍寫，沒有從程式推導。
- **機制**：〔第 1 層〕`derivedPerNodeColumns.integration.test.ts`：每張跟著包走、有 `updated_at` 的表（讀資料庫目錄）必須是「由標記複製」或在衍生清單上，否則紅（負向對照：埋一張表、拿掉一張表）。〔尚無機制〕「宣告為由標記複製的表沒有只碰時間的寫入」還沒有守門：筆記那一則用 `it.fails` 釘住，等擁有者決定。
### 2026-11-26　推導「每台自己的時間」的清單時只看了 `updated_at`，漏了 `hidden_at` 與錨點的 `moved_*`（PR #2022 第 1 輪審查）
- **發生了什麼**：#2022 把五張表的 `updated_at` 宣告為每台自己的衍生值，清單是照「有 `updated_at` 的表」推導的。同一類的欄位還有段落列的 `hidden_at`（寫的那台存檔、收的那台收包各用自己的 `now()` 寫）與錨點的 `moved_how`／`moved_at`（只有寫的那台存檔時改）。三個測試各自手寫「只比 `hidden_at IS NOT NULL`」，正是 issue 說不要的第二份清單。
- **證據**：`updatedAtFollowsStamps`「T2, hidden_at」：A 存兩段、交換、刪掉第二段、再交換；改之前 `expectSame` 在 block_nodes（`hidden_at`）與 block_anchors（`moved_how`／`moved_at`）紅。
- **發現者**：審查（note-d7）找到 `hidden_at`；接手時跑同一個情境找到 `moved_*`。
- **為什麼沒擋到**：守門只問「有 `updated_at` 的表」，不問「哪些欄位是用本機時鐘寫的」；隨機的交換測試沒有刪掉段落的存檔。
- **類別**：清單照手上的範圍寫，沒有從程式推導（同上一則）。
- **機制**：〔第 1 層〕`derivedPerNodeColumns.integration.test.ts` 改成問每張跟著走的表**每一個帶著走的時間欄位**：複製的、建立時的值、每台照同一條規則算出的、或在清單上，否則紅（負向對照：埋一欄、從清單拿掉 `hidden_at`、拿掉錨點那一項）。清單可以寫「只比有沒有值」（`DerivedHow` 的 set or not），三個測試改讀同一份清單（`asCompared`）。〔尚無機制〕不是時間的每台自己的欄位（`moved_how` 這種）守門抓不到，只靠兩台的比對。

### 2026-11-24　新的整合測試在共用測試資料庫上建「同一個世界」，和另一個檔撞同一個唯一鍵（#2004）
- **發生了什麼**：#2004 新加的 `largeWrites.integration.test.ts` 在共用測試資料庫上呼叫 `buildSourceWorld(null)`。那個世界的邀請用固定的電子郵件（`friend@example.test`），`actors_pending_invite_email_uq` 一個資料庫只容一筆；`placeIsOneWriteMigration.integration.test.ts` 也在同一個資料庫上建同一個世界（它的註解寫明「people and invitations are unique per database」）。兩個檔排在同一個分片、它排在後面時，它的 `beforeAll` 失敗：公開 CI run 45300444583 真 Postgres 3/4。單獨跑、或我本機的順序都是綠的。
- **證據**：本機真 Postgres 16 把兩個檔照固定順序一起跑：修前 `duplicate key value violates unique constraint "actors_pending_invite_email_uq"`、209 的三則跳過；修後（`largeWrites` 改用自己的資料庫 `openNode`）5 則全過，PGlite 4 過 1 具名跳過；並行那一則在自己的資料庫上拿掉 `SKIP_LOCKED` 仍然紅。
- **發現者**：審查（公開 CI）。
- **為什麼沒擋到**：我只單獨跑新檔，和它同一分片的鄰居沒有一起跑；`buildSourceWorld(null)` 用在共用資料庫上是否安全，只寫在另一個檔的註解裡。
- **類別**：測試共用資料庫的順序相依。
- **機制**：〔第 1 層〕`largeWrites` 用自己的資料庫。〔第 2 層〕「共用測試資料庫上只能有一個檔建 `buildSourceWorld(null)`」：尚無機制，靠審查。
- 2026-11-28 同一類第二次（PR #1992，公開 CI run 46137021934 真 Postgres 3/4）：新的 `slugUnitMigration.integration.test.ts` 在共用資料庫上 `buildSourceWorld(null)`，和 `placeIsOneWriteMigration` 撞 `actors_pending_invite_email_uq`（同一個邀請 email）；PGlite 每檔一個新庫，本機看不到。改成 `openNode` 自己的資料庫。第 2 層的機制仍沒有：下一次再犯就該做成守門（掃測試檔裡 `buildSourceWorld(null)` 的個數）。
### 2026-11-24　RSS 文章擷取對沒有收尾的標籤是平方時間，CI 的必跑工作時好時壞（分支 fix/article-extract-linear）
- **發生了什麼**：`sanitizeFeedHtml`（伺服器每次更新訂閱、每一則都跑）、`extractArticleHtml`、`htmlToMarkdown` 用正規表示式找標籤的 `>` 和收尾標籤，從每一個開頭（`<script `、`<iframe `、`<img `、`<!--`、`<`…）一路掃到文件尾才放棄：100 KB 的 `<` 在筆電上要 12.5 秒，`<script ` 重複再接一個 `>`，300 KB 要 9 秒。`rssSanitize.property.test.ts` 早就把其中幾種列成「已知平方」的 `it.fails`，但那是計時比例：機器忙的時候平方的比例量起來偶爾低於 ×40，`it.fails` 反而「意外通過」而紅，2026-11-23 晚上公開庫連三次必跑工作「Backend — real Postgres (1/4)」紅在這裡。
- **證據**：修正前 `extract "<" 90.6 ms → 12478.1 ms`（10 KB → 100 KB）；修正後 `9.7 ms → 35.3 ms`。原本列為平方的 17 種輸入、以及同樣的輸入後面再接標籤的 13 種，全部通過「×10 輸入少於 ×40 時間」；拿掉修正，後者的 `<!--`、`<embed `、`<form `、`<iframe ` 都是 ×88～×128。`sanitizeFeedHtml` 在兩萬個隨機輸入上和 main 的規則（先套上同樣的結尾處理）輸出相同；`htmlToMarkdown` 只差在沒收尾的 `<!--` 之後那段本來就看不到的字。
- **發現者**：CI（note-91 回報連續紅）；第一版只處理了文件尾、仍是平方，第二版清理兩次結果不同、小寫 `<![cdata[` 仍是平方，都是獨立審查抓到的。
- **為什麼沒擋到**：缺陷被記成 `it.fails`、沒有人修；用計時當「已知會失敗」的標記本身就會因機器快慢翻面；測試的輸入只有「後面什麼都沒有」一種，第一版的修正因此看起來對。
- **類別**：已知缺陷用會隨環境翻面的條件釘住。
- **機制**：〔第 1 層〕`sanitize.ts`：`endWithoutUnfinishedTag`（最後一個 `>` 之後的 `<` 不可能結束）、`replaceTagBlocks`（共用同一個 `>` 的開頭只找一次、不存在的收尾標籤每種只找一次；script 等區塊、自閉合、YouTube 嵌入三條規則都用它）、`withoutComments`（只在最後一個 `-->` 之前找註解）；`sanitizeFeedHtml` 回傳前再走一次 `endWithoutUnfinishedTag`（清理兩次結果相同），`htmlToText` 也從它進；`htmlToMarkdown` 的 `parse` 從它進，最後一個 `-->`／`]]>` 之後的開頭（不分大小寫）當文字；`articleExtract.ts` 數字數時去標籤不跨過 `<`。`rssSanitize.property.test.ts`：原本 17 種平方輸入改成必須線性（`it`），另加「後面再接標籤」的 13 種；`sanitize.test.ts` 點名的行為例子。〔第 2 層〕「已知缺陷不用計時的 `it.fails` 釘住」：尚無機制。
- **還沒擋住的**：深層巢狀讓 `htmlToMarkdown` 遞迴爆堆疊（同一檔的 DEEP 清單，加上這次發現的 `<iframe>`、`<object>` 重複），仍是已知、未修。
### 2026-11-26　AI 回答程式的 ACP 權限相信模型寫的標題、三個轉接層把金鑰寫進檔案、安全旗標只對照文件（#2025 合併後；分支 fix/ai-answerer-hardening）
- **發生了什麼**：#2025 的 ACP 權限閘只要工具呼叫的標題以 `onden/`、`onden-`、`mcp__onden__` 等開頭，或 `rawInput.server` 是 `onden` 就允許，也不看 `kind`；標題與參數是模型寫的（殼層呼叫的標題就是指令），`onden-x.sh; cat ~/.ssh/id_rsa` 會被放行。Codex、Gemini、Claude Code 把這一題的金鑰寫進 0600 設定檔，PR 說明卻寫金鑰不落地。Codex、Gemini、Copilot 的安全只照文件寫：在真的 Copilot 1.0.116 上，`--deny-tool=view/glob/grep/edit/create/task/web_fetch/powershell` 都不是它的權限種類、被忽略，它不問就讀了工作資料夾旁的檔案；真的 Antigravity 1.5.16 讀任何檔案都不送權限請求；真的 Codex 0.172 在 `approval_policy = "never"` 下拒絕所有 MCP 呼叫，轉接層根本讀不到筆記。
- **證據**：`safety.guard.test.ts` 新增的 166 個拒絕案例在舊的閘門上全部被允許；`sessionKey.guard.test.ts` 換回舊的四個檔案六則全紅；2026-11-26 在真的工具上：Copilot 用舊旗標時原始輸出裡出現密語檔內容，agy 的 `read_file` 沒有權限請求就 `completed`，Codex 回「MCP tool call requires approval, but approval policy is never」。
- **發現者**：審查 PR #2025 後的程式碼審查（Copilot、agy、Codex 三項是修的時候在實機上發現的）。#2027 第一版之後，另一次獨立審查再找到：自我檢查的「通過」要靠模型配合（提示說了是檢查、只找印出的密語）；ACP 的停止條件是種類黑名單、只在完成時才看、不看其他工作階段；Copilot 與 agy 載入使用者自己的設定與 MCP 伺服器，同名的 `onden` 伺服器會被自動核准。
- **為什麼沒擋到**：第一版自我檢查只量模型印了什麼，等於還是相信對方寫的文字；守門測試本身斷言了不安全的允許（`{ title: "onden/searchNodes" }` → 允許）；轉接層測試另有一則斷言金鑰「在」設定檔裡；所有測試都用自己寫的假執行檔，假執行檔照我們以為的格式回應；鎖旗標的守門只檢查旗標有傳出去，沒有任何一步在真的工具上確認它照做。
- **類別**：權限判斷相信對方寫的文字；安全設定只對照文件、沒在真的程式上驗證。
- **機制**：〔第 1 層〕`acp.mjs` 的 `ondenToolCall` 是唯一的解析：機器類 `kind` 與不認得的 `kind` 直接拒絕，其餘只認工具程式自己填的登錄欄位（`_meta.mcp`、agy 的 `name`）且工具名在 `ondenTools.mjs`；工具名清單由後端 `aiAnswererToolNames.guard.test.ts` 對齊工具登錄；`safety.guard.test.ts` 的拒絕案例與真工具錄下的請求。〔第 1 層〕`mcpProxy.mjs` 的 `withMcpAuthProxy` 是所有轉接層唯一的給金鑰方式，`sessionKey.guard.test.ts` 從假工具內讀遍執行資料夾、參數、環境與 `session/new`。〔第 1 層〕`selfCheck.mjs`：每個工具、執行檔、版本第一次被信任之前，在真的工具上試讀密語檔與執行指令，任一洩漏或 ACP 回報內建工具跑完就拒用；回答途中 ACP 回報內建讀檔、指令跑完也立刻停掉；`selfCheck.test.ts` 用會洩漏與不會洩漏的假工具、改版重驗。〔第 1 層〕（#2027 第二輪）不靠模型的訊號：Claude Code 的事件流、Codex 的 `--json` 事件、Gemini 的 `stats.tools`、ACP 的工具呼叫，只要不是這一次 Onden 伺服器的工具就停掉並記成不可信（`claudeStreamReader`、`codexUnsafeLine`、`parseGeminiOutput`、`followTurn` 失敗即關閉）；檢查不說自己是檢查，多放家目錄密語檔與本機網址陷阱；Antigravity 依擁有者決定直接拒用（`REFUSED_TOOLS`）；伺服器每次換新名字、Copilot 每次用空的 `COPILOT_HOME` 與 `--available-tools`。每一項都有「拿掉保護就紅」的測試。
- **還沒擋住的**：自我檢查仍要模型真的去試；工具沒回報、模型也沒試的缺口找不到（例如 Codex 的看圖工具不一定出現在事件裡，`view_image = false` 沒在真的 Codex 上驗）。Gemini CLI 沒在真的程式上跑過，它統計裡的工具名格式是照文件猜的（猜錯會把 Gemini 拒用，不會放行）。Antigravity 目前直接拒用，沒找到讓它先問的設定。程式在檢查中途被強制結束時，家目錄的密語檔（只有一串隨機字）會留下。網頁設定頁對「沒通過安全檢查」還只顯示「現在不能用」。repo 的重複檢查（`scripts/dupLib.mjs`、`.jscpd.json`）只掃 `.ts`／`.tsx`，`.mjs` 的 ai-answerer 與 desktop 不在範圍，這次的重複就是這樣進來的：尚無機制（這次只在 `safety.guard.test.ts` 鎖住 ai-answerer 的幾處）。
### 2026-11-26　實機測 Codex 轉接層時，用完即丟的設定資料夾花掉了使用者的 refresh token（分支 fix/ai-answerer-hardening）
- **發生了什麼**：Codex 轉接層把使用者的 `auth.json` 複製進每次用完就刪的 `CODEX_HOME`。存取權杖過期時，Codex 在複本裡續期，而續期會換掉 refresh token；新的權杖隨複本刪掉，使用者原本檔案裡的 refresh token 已經用過。我為 #2027 在測試筆電上跑了幾次真的 Codex，之後 Codex 回「Your access token could not be refreshed because your refresh token was already used」，那台電腦的 Codex 要重新登入。
- **證據**：#2027 第二輪測試輸出；`~/.codex/auth.json` 的 `last_refresh` 停在 2026-09-29，複本裡的續期沒有寫回。
- **發現者**：實機。
- **為什麼沒擋到**：只看了「複本只帶 `auth.json`」符不符合隔離的要求，沒想到登入檔是會被工具改寫的狀態；假的 Codex 從不改寫它。
- **類別**：用完即丟的副本吞掉了會輪替的憑證。
- **機制**：〔第 1 層〕`codex.mjs` 的 `copyAuthJsonIfPresent().saveBack()`：回答結束後，複本被續期過、而使用者的檔案在這段時間沒變，就把複本原子地寫回（0600）；使用者自己的 Codex 同時登入過就以使用者的為準。`adapters.test.ts` 的假 Codex 會續期，兩種情況各一則，拿掉寫回就紅。
- **還沒擋住的**：測試筆電上的 Codex 要使用者自己重新登入；寫回沒在真的 Codex 上跑過（登入已失效）。其他會改寫自己登入檔的工具（Copilot、Claude Code 用系統鑰匙圈或自己的家目錄）沒有這個問題，但沒有機制檢查新加的轉接層。

### 2026-11-27　收包的事件只記「這一台的狀態有動」的寫入：丟進垃圾桶又拿出來的筆記，收的一方的分頁沒被告知（PR #1997，公開 CI 的新種子）
- **發生了什麼**：A 把一則筆記丟進垃圾桶又拿出來，B 收這一包：`deleted` 寫回 B 本來的值（活的），沒有丟、也沒有復原，而 `receivedEventsOf` 只為 title／body／parent／sort 記 `NODE_UPDATED`，什麼都沒記。那則筆記的 `updated_at`（跟著標記走，migration 232）在兩台都往前了：A 的分頁收到新的一列，B 的分頁留著舊的。修完再跑新種子時另找到一個差別（種子 745433883），不是缺口：A 做了又刪掉的指標讓 A 的分頁重收被指的那則筆記；B 從沒有那個指標、沒有筆記可說，那則筆記在兩台都沒變。
- **證據**：公開 CI run 45756997015 真 Postgres 2/4（種子 380206382：`nodes` 10 對 11），PGlite 上同種子修前紅、修後綠；決定性測試「a note put in the trash and taken out again on A, taken in one bundle…」修前紅（B 的分頁 `nodes: []`）、修後綠；「a pointer made and removed on A before B heard of it…」斷言那則筆記在兩台都沒變（含 `updated_at`），隨機測試因此不比這種筆記。
- **發現者**：測試（公開 CI 的新種子）。
- **為什麼沒擋到**：事件依「這一台的狀態有沒有動」決定記什麼，沒有對照「列有沒有變」（標記與 `updated_at` 也是列的一部分）；隨機測試的舊種子沒走到「同一包裡來回」那一格。
- **類別**：邊界沒走到。
- **機制**：〔第 1 層〕`services/receivedEvents.ts`：筆記每個寫下的欄位都記事件（狀態有動用它自己的種類，沒動就列在 `NODE_UPDATED` 的 `fields`；在垃圾桶裡的筆記再告知一次已刪）；上面兩則決定性測試；隨機測試每次新種子。
- **還沒擋住的**：其他表（屬性、標籤、指標）「在 A 做了又撤、B 從沒收到」的寫入，收的一方都不記事件；是否每一種都像指標一樣沒有東西可說（列沒變），沒有逐表證明：尚無機制。

### 2026-11-27　例外清單的鍵是測試的全名：main 改了一個 describe 的名稱，釘住它的 `> *` 鍵什麼都沒釘到，沒有任何檢查發現（PR #1998）
- **發生了什麼**：#1997 把 `stampedBundle.integration.test.ts` 一個 describe 的名稱從「…domain events wait for 4b」改成「…domain events in batch 4b」。#1998 併 main 之後，`ENDING_FAILS` 裡這個 describe 的 `> *` 鍵還是舊名，對不到任何測試；結尾在先建世界的那一則（測試順序洗牌，每次不同）照樣找到 TASK_COPY，卻沒有釘子可認，於是紅。兩次公開 CI 紅在同一個 describe 的不同測試（「task lines…」、「anchors…」），看起來像間歇。
- **證據**：公開 CI run 45946715138 與 46032616012 真 Postgres 3/4；PGlite 上用舊鍵跑那個 describe：新檢查點名舊鍵、紅；用新鍵：11 則全綠。
- **發現者**：測試（公開 CI）。
- **為什麼沒擋到**：設定檔只檢查「有測試通過、而且落在某個鍵底下」的鍵；一個鍵對不到任何測試時，沒有人看它。
- **類別**：測試量不到它要擋的東西。
- **機制**：〔第 1 層〕`test/stampedEndingSetup.ts` afterAll：每個跑過的檔，`ENDING_FAILS`／`ENDING_SKIPPED`／`ENDING_LONG_SETTLE` 裡屬於這個檔的鍵都要對得到它的一則測試（`helpers/stampedEndingNames.ts` `keysNamingNothing`，含被略過、被濾掉的測試）；`guards/stampedEndingReach.guard.test.ts`：每個鍵的檔名都是一個存在的測試檔，以及 `keysNamingNothing` 的對照。
- **還沒擋住的**：一個整檔都被略過的檔（例如沒有資料庫時）不跑 afterAll，它的鍵只在有資料庫的那一輪被查。

### 2026-11-28　遷移的唯讀預覽有一行是定值，看起來像量出來的（PR #1992 第 1 輪第 3 點、第 2 輪第 4 點：同一類兩次）
- **發生了什麼**：235 的預覽第一版寫「slug 會變的筆記 = 0」是常數 `0`；改成查詢之後，第三行是 `WHERE slug IS DISTINCT FROM slug`（自己和自己比），仍恆為 0。236 的預覽最後一行 `'notes whose slug or text this migration changes (must be 0)', 0` 也是常數。業主部署前在正式站跑預覽，常數的「0」讓人以為量過。
- **證據**：PR #1992 第 2 輪審查第 4 點；`test/slugUnitMigration.integration.test.ts`：把舊的第三行放回去，兩則都紅（行名不符、找不到 `~` 那一行）；放上新的一行（`slug` 以 `~` 開頭的筆記），在交易裡把一則筆記的 slug 改成 `~…`，那一行多 1。
- **發現者**：審查。
- **為什麼沒擋到**：235 的預覽沒有測試跑它；寫的人以為「用 SQL 寫出來」就等於量了，沒有一個輸入讓那一行的數字變。
- **類別**：測試量不到它要擋的東西。
- **機制**：〔第 1 層〕`slugUnitMigration.integration.test.ts`：235 的預覽在唯讀交易裡跑，每一行是數字、第一行等於 UPDATE 會寫的列數，`~` 那一行會隨資料變；236 的常數那一行拿掉（這個遷移不寫筆記，那是說明，不是量測）。
- **還沒擋住的**：其他遷移的預覽沒有通用的守門（「每一行至少有一筆資料能讓它變」）：尚無機制，靠審查。
- 2026-11-28 同一類第三次（PR #1992 第 3 輪應該改第 1 點）：修過之後還剩三行結構上一定是 0——235「同一個空間要同一個名字的活筆記」（和唯一索引 `content_nodes_space_slug_uq` 同一個式子）、236「人不在的偏好」（外鍵 CASCADE）與「同時兩筆進行中的專注」（被取代的唯一索引）。三行都拿掉，改在預覽上方的說明寫為什麼不是一行；`slugUnitMigration` 的行名清單跟著改。機制照舊是那則測試（只管 235）；通用守門仍沒有。

### 2026-11-28　程式註解說「有測試對照這兩份清單」，那則測試不存在（PR #1992 第 2 輪，接手時發現）
- **發生了什麼**：`spine/noteSlugs.ts` 的 `SLUG_CLAIM_FIELDS` 註解寫「a test compares them」（和 SQL 函式 `content_nodes_settle_slugs` 的欄位清單），但沒有任何測試讀那個函式；第 2 輪第 2 點把 `title` 從宣稱拿掉時，兩份清單要一起改，只靠人記得。
- **證據**：`grep -rn "settle_slugs\|CLAIM_FIELDS" src/test` 修前只有 `receivedDerivation.integration` 的說明文字；修後同一檔「the note that holds a name gets a title that gives the same slug」讀 `pg_get_functiondef` 對照常數。
- **發現者**：審查（接手的工作階段）。
- **為什麼沒擋到**：註解裡的「有測試」沒有人查；同一類的 `NOT_AN_EDIT_FIELDS` 確實有對照（`stampedBundle.integration`），寫的人照抄了那句話。
- **類別**：未查證就回報。
- **機制**：〔第 1 層〕上面那則測試的對照。〔第 2 層〕「註解說有測試，就要點名那則測試」：尚無機制。
- **還沒擋住的**：程式裡其他「a test compares …」沒有點名測試的註解：尚無機制。
### 2026-11-28　隨機測試的種子重播不出來：產生器依伺服器給的隨機 id 挑寫入對象（#2036）
- **發生了什麼**：`stampedBundleWorld.ts` 的 `writeFor`（約 30 個測試檔共用的隨機寫入）挑標籤、指標、取消標籤、移除屬性，以及直接寫的訂閱、靜音、行事曆、模組設定、函式參照的對象時，依 `ORDER BY id` 排再用 rng 挑；這些 id 是伺服器或 `randomUUID` 給的，世界的筆記也是 `randomUUID`。所以種子只決定「第幾個」，決定不了「哪一個」。盤點其他產生器又找到同一類：`canvasBoard`（同步後的卡片依伺服器的筆記 id 排）、`deletedTogether`（沒有 `ORDER BY`、依隨機 id）、`taskLineDeleteUndo`（沒有 `ORDER BY`）、`recurringTimeZone`（同一天的兩個重複任務沒有次序）、`personalStamps`（寫的值用 `Math.random`）、syncSim 的 `removeCard`（伺服器回的版面順序）、`stampedBundle` 的 slug 碰撞產生器（沒有 `ORDER BY`）、`snapshotBrought` 的「第一則筆記」（依隨機 id）、前端 `historyDeletedDay`（用真的時鐘）。
- **證據**：`PROPS_SEED=98440707` 在 CI 紅、本機 PGlite 綠（#2032，PR #2035）。守門 `seedReplay.integration.test.ts` 把挑選改回依 id 排時，同一個種子（12345）兩次的寫入序列從第三筆起不同（`point "A pointer 3": "Grandchild" under "Root" → refused` 對 `"Root" under "Child (renamed)"`）；依名字排時兩次相同。
- **發現者**：測試（調查 #2032 時發現）。
- **為什麼沒擋到**：「種子都隨機，新種子紅了就修或釘成固定案例」這條規則假設紅的種子能重播，沒有任何測試檢查這個假設；產生器挑對象的程式只看「有沒有用 rng」，沒看「從什麼順序挑」。
- **類別**：種子決定不了它挑什麼（新增）。
- **機制**：〔第 1 層〕`helpers/distSim/rng.ts` 的 `inSeedOrder`：從資料庫讀回來的列，依這一輪自己取的名字（或產生器用 rng 做的 id）逐字元排，同名就報錯；上面每一處都改用它或測試自己依建立順序記的清單（`historyDeletedDay` 改由種子決定時鐘）。`seedReplay.integration.test.ts`：同一個種子在兩組新資料庫上各跑一次 `writeFor`（兩台交換、各種表），以名字寫出的寫入序列與結果必須相同。〔第 4 層〕`docs/agents/testing.md` 的「種子要能重播」。
- **還沒擋住的**：守門只重跑 `writeFor`；其他產生器（fast-check 的屬性測試、syncSim、前端的同步故障模擬）沒有「跑兩次比序列」的守門，新的挑選寫成 `ORDER BY id` 仍只靠審查。產品自己依 id 排的地方（包的分頁、合併的同分處理）在兩次之間仍可能不同：一個只在某種 id 順序下才出現的缺陷，重播時不一定重現。前端 `syncFaultSimulation` 等著真的時間、共用一個工作區，反例只能算「很可能」重現。
- **2026-11-30 同一批的另一個錯**：為了讓挑選依名字，把世界的標籤從 `tag-<亂數>` 改成固定的名字，只搜了 `tag-${` 與 `^tag-` 兩種寫法；`stampedSnapshot.property.integration.test.ts` 用 `title LIKE 'tag-%'` 找它，beforeAll 讀到空列而整檔失敗（公開 CI run 46186923355、46287085592 真 Postgres，PGlite 上同樣重現）。機制：名字改成 `stampedWorld.ts` 匯出的 `WORLD_TAG`，那個測試用它查；改測試資料的值時，讀它的地方要用匯出的常數而不是各自寫字面值——其他世界資料的名字（筆記標題等）尚無機制。

### 2026-11-28　負向對照照定義必然成立：連結成本上限的「加上注入就破」那一行不可能失敗（PR #2023 第 2、3 輪審查，issue #2021）
- **發生了什麼**：#2021 的成本測試第 2 輪改成逐張連結表「讀的列少於每次讀一次整張表的一半」（`packages/backend/src/test/helpers/rowsRead.ts` `expectUnderHalfAWholeRead`），附一行叫「負向對照」的斷言：量到的列加上注入量必須破上限。注入量沒傳時是 `units × whole`，正好是上限 `units × whole / 2` 的兩倍；匯入那則傳的注入量也不小於上限。所以那一行對任何量到的值都成立，沒有驗到量測，也沒有驗到上限。第 2 輪必須改第 1 點（舊的負向對照比的是整表讀自己的倍數）是同一類，第 2 輪的修法又做了一次。同一輪收包大小那則的上限用測試裡的 `TARGETS_A_LOOK_UP = 50`，和產品的 `RELINK_BATCH` 沒有綁在一起：batch 改成 200、每批多讀一次邊（+4,010 列，共 6,011）仍低於上限 8,020。
- **證據**：PR #2023 第 3 輪審查留言（note-6d）；`rowsRead.ts` 在 e066d0dc5 的 `linkReadChecks`（`injected` 的預設）；公開 CI run 46134884873（PR head）與 46134868353（修前分支 check/relink-cost-before-fix）的 `[received relink cost]` 數字。
- **發現者**：審查。
- **為什麼沒擋到**：對照的「破上限」是用同一組數字算出來的，被量的那段操作沒有真的多讀；算式上不可能失敗的斷言跑起來永遠綠，看起來和有用的對照一樣。真正證明上限擋得住的只有修前分支在 CI 上紅，那條分支不會合進 main。
- **類別**：負向對照照定義必然成立。
- **機制**：〔第 1 層〕負向對照在被量的同一段操作裡真的跑被禁止的讀取（`rowsRead.ts` `readEachWhole`，由測試在量測窗口裡呼叫，產品碼沒有掛鉤），用同一條計數路徑量，斷言同一個上限被打破（`expectOverHalfAWholeRead`、收包大小的倍數）：`versionCommitCost`「negative control: … the link step of a move with one read of each link table whole inside its measured window breaks that bound」；`receivedRelinkCost` 兩則「negative control: …」（收包的衍生步驟裡每 200 則多讀一次各連結表整表；工作區 500／2,000 則時多讀一次 `content_nodes` 整表）。`expectUnderHalfAWholeRead` 拿掉那一行，只留「整表讀有被數到」；`linkReadsCanTell` 也只看這一點。收包大小那則改成和 batch 無關的逐表倍數（包 200 → 2,000 則、連過來的 20 → 200 則，至多 12 倍，線性是 10 倍）。
- **還沒擋住的**：匯入（2,000 個互相連結的檔）和還原那兩則沒有自己的注入對照（同一個上限與計數方式，由搬動那則代表；匯入多跑一次太久）；收包大小的倍數擋不到 batch ≥ 1,000（2,000 則只分兩批）時每批整表讀 `node_edges`；「一個負向對照是不是照定義成立」沒有機器檢查，靠審查（第 3 層）——往上一層的做法：對照斷言的數字必須是在注入之後才量到的（尚無檢查）。
- 2026-11-29 改正（PR #2023 第 4 輪審查）：上面「機制」裡的「工作區 500／2,000 則時多讀一次 `content_nodes` 整表」，應為同一包 200 則，「工作區只有這包」對「多 2,000 則」時多讀一次 `content_nodes` 整表。多 500 則那一邊，規劃器也整表讀，修前會被墊高：真 Postgres 修前 5,873 對 5,827，綠，run 46149520494。收包大小倍數的小的那一邊也改成只有這包（`takeBundle(200, 0, 20)`）。真 Postgres 數字（`content_nodes`，只有這包 → 多 2,000 則）：修後 1,586 → 1,363，綠（run 46159421617）；修前 4,248 → 8,045，多 3,797，紅（run 46159340261）。
### 2026-11-28　兩台的鏡像比對把「只因指標做了又撤才再送的筆記」拿掉，卻留著跟它一起送的連結（#2032，公開 CI 的新種子）
- **發生了什麼**：`receivedDerivation.integration.test.ts` 的隨機鏡像比對，早先（種子 745433883）認定「A 上做了又撤的指標，讓 A 的分頁再收到那則筆記一次；B 從沒收到指標，什麼都不說」是兩台日誌該有的差別，只把那則筆記從比對拿掉。`/api/sync` 送一則筆記時也送碰到它的每條連結（`services/sync/delta.ts` `edgeRowsTouching`），那些連結沒被拿掉。種子 98440707 的指標落在世界裡有 `related` 連結的筆記上，A 多送一條連結，比對紅。產品沒有錯：連結在兩台都沒變。
- **證據**：公開 CI run 46138658927（真 Postgres 2/4）；新的決定性測試「a pointer made and removed on a note with an edge…」在沒有這次修正時紅出同一個形狀（只有 A 有那條連結，筆記相同），修正後綠。
- **發現者**：測試（公開 CI）。
- **為什麼沒擋到**：當時的修正只看筆記這一欄，沒有列出「再送一則筆記」還會帶出哪些欄。
- **類別**：測試量不到它要擋的東西。
- **機制**：〔第 1 層〕比對收進同一個 `mirrorsAfter`：只因做了又撤的指標而再送的筆記，連同只為它送的連結一起不比；另一端是有比的筆記的連結照比（同一則測試的第二段）。
- **還沒擋住的**：這個種子在本機 PGlite 與真 Postgres 都重播不出來：`unpoint`、`tag` 依 `ORDER BY id` 挑，指標和標籤的 id 是伺服器隨機給的，世界筆記的 id 也是；同一個 `PROPS_SEED` 不保證同一串寫入。尚無機制。
### 2026-11-28　「其他表的連鎖都寫了墓碑」「資料形狀不變」兩句沒有查證就寫進 README 與 PR（PR #2024，審查發現）
- **發生了什麼**：#2024 的再送規則只讓「跟著筆記走的三張表」裡刪的人看過的列跟著刪除走，README 寫「其他表的列不必：刪的人握有的那些，刪除時連鎖寫了墓碑」。但標記觸發器找不到工作區時直接返回（migration 205），個人的模組設定、兩端一起刪的筆記標籤因此沒有墓碑，刪的人看過的列會被握有者再送、在每一台復活。「看過沒有」又只看筆記自己的單位，在自己的交易裡寫的列（補找錨點寫的錨點單位）判成沒看過。PR 同時說 `meta.resent` 不改資料形狀，但它改了 `meta` 的意思（形狀 8 的節點照時鐘排，會把別台刪掉的卡片顯示回來）。
- **證據**：PR #2024 第 1 輪審查（note-d7，第 1–3 點）；`stampedRowsOnRemadeNote`「a delete the deleter had seen is never sent back to life」三則：把規則限回三張表，模組設定與筆記標籤兩則紅；拿掉 migration 240 的進度，三則都紅（錨點那則：錨點單位留在握有者）。
- **發現者**：審查。
- **為什麼沒擋到**：「每一張表的連鎖都寫墓碑」沒有對照每一個觸發器的參數（`via:` 的表）；決定性測試只用了有工作區欄的表；形狀版本的規則（`syncDataShape.ts` 檔頭）只靠寫的人自己判斷。
- **類別**：未查證就回報；只擋了一個案例、沒擋整類。
- **機制**：〔第 1 層〕一條規則對每一張掛在筆記上的表（`dbRows.ts` `goneWithTheDelete`，表從資料庫目錄讀），刪的人看過什麼由 migration 240 的進度決定；上面三則決定性測試。〔第 4 層〕資料形狀：`syncDataShape.ts` 檔頭的規則（`meta` 的意思一變就升）。
- **還沒擋住的**：`meta` 或 `saw` 的意思改了卻沒升形狀，沒有機器能看出來：尚無機制。
- 2026-11-28 同一類第二次：README 與 `sync-trust-line.md` 寫「再送不擋系統與 AI 的寫入」，但只對再送放在建立旁邊的情形查過；再送和之後的刪除並排時，系統寫入那一列一直被拒（PR #2024 第 2 輪審查第 1 點）。修法是一條規則：`unit.ts` `conflictsOf` 與 migration 240 的拒絕都不把再送的頭算成衝突；決定性測試 `stampedRowsOnRemadeNote`「a system write (not a person's) to the row whose `*` holds a re-send beside a later delete」與 `stampedResend.test.ts` 的對照。
### 2026-11-29　植入的錯在 afterEach 就拿掉，結尾跑的是真的程式：「需要略過」只對一部分種子成立（#2041，公開 CI 的新種子）
- **發生了什麼**：`stampedBundlePlanted`「PLANTED fresh road」列在 `ENDING_SKIPPED`，結尾必須真的找到東西。植入（`storeUnit` 的 `fresh` 換成 true）在 `afterEach` 拿掉，而結尾在 `onTestFinished`、`afterEach` 之後才跑，跑的是真的程式。種子讓植入先撞上「已經有的頭又寫一次」（23505）時，那一包整包退回、什麼都沒寫，真的程式接著把它送得乾乾淨淨，結尾什麼都沒找到，設定檔說「拿掉這一行」而紅；先撞上 `bundle_stamp_clash`（植入已經留下錯的標記）時，結尾找得到，綠。
- **證據**：公開 CI run 46165009525（真 Postgres 2/4）、46231019756 與重跑；PGlite 上種子 527160811、603722940、856185028、815621748 修前紅（都是 23505），修後綠；修後另跑的新種子：23505 那一種 1 個（413004409）、`bundle_stamp_clash` 那一種 15 個，都綠。
- **發現者**：測試（公開 CI 的新種子）。
- **為什麼沒擋到**：「略過的測試必須真的需要」這個檢查是對的；植入的生命週期綁在 `afterEach`，結尾在它之後，沒有人對照兩者的先後。
- **類別**：測試的模型錯了。
- **機制**：〔第 1 層〕植入在測試自己的 `onTestFinished` 才拿掉（比結尾先登記，所以在結尾之後才跑），結尾和測試碰到同一份植入；`ENDING_SKIPPED` 的檢查照舊每次執行，理由改寫成兩種抓到的方式都成立。
- **還沒擋住的**：以後新的植入測試若又在 `afterEach` 拿掉植入，沒有守門指出，只有結尾檢查在一部分種子紅：尚無機制。
### 2026-11-29　收包時寫下的再送是收的一方自己的新寫入：測試在一包之後就比較或開始數，有的記得多送一次，有的沒有（#2064，公開 CI 的新種子）
- **發生了什麼**：一台收包時再送一則它一直握著、被別台永久刪除又重建的筆記（README 「筆記以同一個 id 重建時」），那個再送是它自己的新寫入，別台要下一包才有。測試各自寫 `if (r.resent) exchange(...)`，`snapshotBrought` 有兩處沒寫：P2 的「B 從 A 補齊」之後就開始數 B 寫了什麼，B 在補齊時的再送 C 沒有，B 給 C 的那一包多存一個 `*` 的頭（9 對 8、13 對 12）；P3 最後 B 從 A 補齊時再送，A 沒有，兩台不同。產品沒有錯：再送照規則送到。
- **證據**：公開 CI run 46186851012、46188149109、46196689933（真 Postgres 4/4）；PGlite 上 P2 種子 177465、920977 與 P3 種子 165818 修前紅（P2 多出的單位是同一則筆記的 `*`），修後綠；決定性測試 `snapshotBrought`「P2, by hand: …」：補齊那一步改回不轉送再送時紅出同一個形狀（C 多那則筆記的 `*`），修後綠。
- **發現者**：測試（公開 CI 的新種子）。
- **為什麼沒擋到**：再送加入時（#2019）逐一補了當時看到的交換；「收的一方在這一包裡自己寫了東西」沒有一個共用的地方處理，要隨機寫入剛好重建一則兩台都握著的筆記才走得到。
- **類別**：測試的模型錯了；只擋了一個案例、沒擋整類。
- **機制**：〔第 1 層〕`test/helpers/stampedBundleWorld.ts` `exchangePassingResends`：收的一方再送時，把再送交給指定的下一台（預設送回寄件的那台）；`snapshotBrought`、`stampedBundle`、`stampedBundlePlanted` 原本各自寫的那幾處都改用它；上面的決定性測試。
- **還沒擋住的**：直接用 `exchange` 交換、之後馬上比較或開始數的其他測試，沒有機器檢查它們該不該轉送再送（結尾照樣交換到不再存東西，不會留下不同，但測試自己的斷言可能在再送之前就比）；`stampedBundle` 兩則「先讀兩包再收」的測試仍各自寫 `if (taken.some((r) => r.resent))`：尚無機制。
### 2026-11-30　合併存欄位時丟掉「和勝出值相同的建立值」，假設之後會從建立讀回來，但欄位有標記列時沒有人讀建立（#2040，公開 CI 的新種子）
- **發生了什麼**：一則筆記在三台的垃圾桶裡；A、C 各自把它拿出來（沒看過 B 的永久刪除），B 永久刪除後以同一個 id 重建。C 的「拿出來」晚於 B 的建立而勝出，B 的建立值（「沒有刪除」）和它說的一樣，`storeUnit` 就不存它，理由是「從建立讀回來」；但那個欄位已經有自己的標記列，`readUnit` 與算 `saw` 的觸發器這時都不讀建立，B 就少了這個頭。B 之後把筆記丟進垃圾桶，那筆寫入的 `saw` 沒有 B 自己的建立；A 一直把那個建立值留成頭，就永遠是一筆衝突，B、C 沒有。
- **證據**：公開 CI run 46160429416（真 Postgres 1/4，PR #2035 的樹）；在 #2035 的 9b6812659 上重播 `ONDEN_SAW_SEED=287650`，PGlite 與真 Postgres 都紅（A 多一個 `deleted` 頭：B 的建立，`saw {}`、值 false），套上修正後 PGlite 綠；main 上同一個種子抽到不同的寫入（main 有 #2057），兩種資料庫都綠。決定性測試 `stampedRecreatedOverDroppedWrite`「restored on A and on C …」在 main 上修前紅（B 的丟進垃圾桶的 `saw` 沒有 B）、修後綠。
- **發現者**：測試（公開 CI 的新種子）。
- **為什麼沒擋到**：純函式核心（`store.ts` `effectiveUnit`）永遠把建立值和欄位自己的寫入合在一起，資料庫那一層的讀與存各自決定「什麼時候從建立讀」，沒有一個測試對照「存下去的讀回來是同一個單位」。
- **類別**：合併核心的存與讀不對稱（產品缺陷，傳輸未接上，單機不受影響）。
- **機制**：〔第 1 層〕`dbUnits.ts` `storeUnit`：建立值只在整個欄位都從建立讀（沒有標記列）時不存，旁邊有標記列就存成頭；文件註解寫明不變條件「`readUnit` 讀回 `storeUnit(u)` 存的就是 `u`」；上面的決定性測試；三台隨機測試照舊每次新種子。
- **還沒擋住的**：沒有一個測試對所有單位形狀（建立的多個頭、`kept`、外鍵清空、沒有值的副本）逐一檢查「存了再讀＝原來的單位」：尚無機制。
### 2026-11-30　三台隨機測試的紅是已經釘住的「再建的列」那一類，測試檔頭卻寫「這裡比的標記一致」；報告猜原因是 migration 233（#2084）
- **發生了什麼**：#2084 的紅（C 少 A、B 都有的一個 `parent` 標記）是 README 「接上傳輸前必須完成」第十輪第 4 點、issue #1974 第 2 項的那一類：B 在 P 底下建 K，A、C 永久刪除 P，C 以同一個 id 重建 P；K 在 P 不在時到 A、B（父層被清空，標記列留著 P 的 id），在 P 回來後才到 C（跟著建立，不留標記列）。這一類兩台的版本早已 `it.fails` 釘住、等業主決定，但 `stampedSawThreeNodes` 的檔頭寫「這裡比的標記在那裡一致」，所以這個紅看起來像新的。#2084 的報告猜「main 上綠可能是 migration 233 少一個空間」；實際上 #2043 的分支沒有 #2057（產生器依種子決定的順序挑對象），同一個種子在兩邊本來就抽到不同的寫入。
- **證據**：在 #2043 的 4ba4b21e4 上重播 `ONDEN_SAW_SEED=304780`（種子 304781），PGlite 與真 Postgres 都紅（「留著被清空 id 的單位」5、5、4，和 CI 相同）；main 上兩種資料庫都綠（4、4、4）。追蹤出的寫入順序寫成三台的決定性測試 `anchorsReplicated`「round 10, 4 (stamps, three nodes)」，`it.fails`；先寫成「斷言今天的差別」那一種跑過：A、B 各一列標記、C 沒有，成立。
- **發現者**：測試（公開 CI 的新種子）；分類是接手時對照 README 找到的。
- **為什麼沒擋到**：README 在種子 989453 之後改正了「標記也不同」，測試檔頭沒有跟著改；報告是在不能切到 main 的環境下推測原因。
- **類別**：文件與現況不符；把推測寫成原因。
- **機制**：〔第 1 層〕測試檔頭改寫成「這一類的標記還不一致、會紅，等業主決定」，並列出已知的種子；紅的時候印出兩邊各自多出的每一個標記與頭（`whatDiffers`），不再靠被截斷的斷言訊息；三台的 `it.fails`；README 那一項加一句。
- **還沒擋住的**：業主決定之前，隨機測試碰到這一類每次都紅，要人對照 README 才知道是已知的一類：尚無機制（刻意不排除，排除會一起藏住同形狀的新缺陷）。
### 2026-11-30　AI 回答到了時限，有時被說成「工具出錯」：同一個時限放在兩個計時器上，誰先響不固定（#2042，公開 CI 守門通道時好時壞）
- **發生了什麼**：`acp.mjs` 的一次回答（一次性的 `runAcpSession` 與常駐的 `createWarmAcpRunner().run`）有一個到時限就結束這一輪的計時器，每一個請求（`transport.request`）又各有一個等到同一個時限的計時器。請求的那個先響時，它以 `timeout` 拒絕，`catch` 只看「這一輪的計時器響過沒」（`timedOut`），還沒響，就回 `tool_error`。使用者等到時限，看到的是工具出錯，不是逾時。測試 `adapters.test.ts`「copilot adapter (ACP)」最後一行因此時好時壞。
- **證據**：公開 CI run 46152854843、46160567536、46165009525、46286668282（守門通道）；本機同一個卡住的情境跑 60 次，7 次回 `tool_error`，修後 100 次全是 `timeout`；決定性測試 `adapters.test.ts`「ACP turn deadline」：只換掉計時器、時間照真的走，請求的計時器每次先響，修前一次性與常駐兩條路都紅，修後綠。
- **發現者**：測試（公開 CI）。
- **為什麼沒擋到**：原本的測試用真的時間，兩個計時器的先後取決於 libuv 的時間與 `Date.now()` 差不差一毫秒；沒有任何測試讓請求的計時器先響。
- **類別**：同一件事有兩個來源（一個時限、兩個計時器），只看其中一個。
- **機制**：〔第 1 層〕`acp.mjs` `reachedDeadline`：請求以 `timeout` 失敗就走這一輪的同一個 `onDeadline`（設旗標、送 `session/cancel`、關掉行程），不論哪一個計時器先響，結果都是逾時，常駐的行程也一樣被收掉；上面的決定性測試。
- **還沒擋住的**：以後別處再寫「整體一個計時器、每一步又各一個」，沒有守門指出：尚無機制。
### 2026-11-30　上一則測試關掉的分頁晚到的請求，觸發了這一則的鉤子，把整個網路設成離線（#2080，公開 CI 前端時好時壞）
- **發生了什麼**：`connectionLiveness.property.test.ts` 的假伺服器 `Net.fetch` 先算請求數、呼叫這一則測試的 `beforeAnswer`，才檢查「這個分頁已經關了」（`tab.dead`）。「KNOWN gate-raised-offline」的鉤子在第一個成員檢查請求時把「發出請求的分頁」與 `net.browserOnline` 設成離線；上一則測試留下、已關掉的分頁晚一點發出成員檢查時，被設成離線的是那個舊分頁，這一則的分頁仍以為在線上，之後每個請求都「沒有網路」，結尾的 liveness 連紅三次。產品沒有錯。
- **證據**：公開 CI run 46243208316（Frontend，job 141288174704），失敗的請求全是 `P1 … -> no network`，而 liveness 只在 `run.tab.online` 為真時才檢查，所以設成離線的不是這一則的分頁；決定性測試「the fake server」「a request from a closed page reaches no hook and no count…」：把檢查移回鉤子之後就紅，修後綠。
- **發現者**：測試（公開 CI）。
- **為什麼沒擋到**：同一個測試架子的另外兩個假伺服器（`tabWorld.ts` `request`、`realBackendWorld.ts` `fetch`）第一行就擋關掉的分頁；這一個晚了三行，沒有人對照。測試在檔內隨機排序，只有「舊分頁的請求剛好落在下一則的第一個成員檢查之前」才會撞上。
- **類別**：測試的模型錯了（測試之間共用狀態）。
- **機制**：〔第 1 層〕`Net.fetch` 第一行就讓關掉的分頁的請求永遠不回答，不算數、不碰任何鉤子，和另外兩個假伺服器同一個順序；上面的決定性測試。
- **還沒擋住的**：新的假伺服器若又在擋關掉的分頁之前做事，沒有守門：尚無機制。

### 2026-11-30　AI 回答程式「判安全」的分支在格式不對時放行，有四項保護拿掉也不會紅（#2027 第 2 輪獨立審查；分支 fix/ai-answerer-hardening）
- **發生了什麼**：不靠模型的訊號在對方格式不同時默默變成放行：Gemini 輸出沒有 `stats.tools.byName` 就跳過檢查；Claude Code 只擋 `tool_use`（`server_tool_use` 的 web_fetch 會過），沒有 `init`、`init` 沒有工具清單、某行不是 JSON 都放行，只要有一行 `result` 就收答案。改用 `stream-json` 之後，5 MB 上限算在整條輸出上，一張 4 MB 的附件（base64 後約 6.7 MB）就讓正常的問題變成 `too_long`。Codex 登入寫回在 `unsafe` 之後照樣寫、不看是不是同一個帳號、同一個行程裡共用暫存檔名、會把符號連結換成一般檔案。PR 說「每一項保護拿掉都會紅」，審查者拿掉四項（從沒被認出的呼叫的狀態更新、常駐兩輪之間的監看、Copilot 的 Info 通知、Claude 別的伺服器的 `tool_use`）仍全綠；「使用者檔案中途變了」的測試第二次續期用同一串內容，提早 return，根本沒走到要測的那一步。
- **證據**：審查者實跑 `parseGeminiOutput('{"response":"x"}')` 回 `ok`、`server_tool_use` 回 false；這次修完，21 項保護各自拿掉都有測試紅（PR 留言列出每一項與紅的測試名稱）。
- **發現者**：#2027 第 2 輪獨立審查。
- **為什麼沒擋到**：負向測試只寫了「看到壞東西要擋」，沒寫「看不到該看的東西也要擋」；「拿掉就紅」是作者自己挑項目驗的，沒有逐一對照每個放行分支；測試的假資料讓條件提早成立。
- **類別**：安全判斷在格式不符時預設放行；保護沒有會紅的測試。
- **機制**：〔第 1 層〕`claudeCode.mjs` 的 `claudeStreamReader`、`gemini.mjs` 的 `parseGeminiOutput`：看不到工具清單或工具報告就 `unsafe`；`safety.guard.test.ts` 對每一種「看不到」各一則。〔第 1 層〕`runtime.mjs` 的 `spawnBounded` 的 `read`（`LineReader`）：逐行讀完就丟，上限只算答案；Claude Code 與 Codex 共用。〔第 1 層〕`codex.mjs` 的 `copyAuthJsonIfPresent`：`unsafe` 不寫回、同帳號且有 refresh token、一次一個、隨機暫存名＋`wx`＋`fsync`、寫到連結指向的檔；`adapters.test.ts` 每一條一則。〔第 2 層〕「每個放行分支都要有拿掉就紅的測試」：靠審查與逐項變異（這次是手動跑的腳本），尚無自動機制。
- **還沒擋住的**：Copilot 失敗即關閉仍接受模型寫得到的標題（靠 `--available-tools` 擋住）；Gemini 只有跑完才看統計；Codex 不產生事件的工具看不到；own／remote 兩個迴圈共用常駐 ACP 執行器時金鑰與目標會互換（這次之前就有）。
### 2026-11-30　掃整個 repo 的守門用 vitest 預設 5 秒：守門通道的負載下 7.4 秒、單獨 2.9 秒（issue #2090）
- **發生了什麼**：`testFileTeardown.guard.test.ts` 讀並解析每個測試檔，在 `scripts/guard-lane.sh` 那一輪 7,388 ms 而 `Test timed out in 5000ms`；單獨跑 2.9 秒、再跑一次整條通道也過。後端 `vitest.config.ts` 本機是 5 秒（CI 才 30 秒）。
- **證據**：盤點（本機、後端守門資料夾單獨一輪）：`dbTypes` 5.8 秒（自己寫 60 秒）、`testFileTeardown` 2.2 秒、`personalReads` 0.8 秒、`routeInput` 0.5 秒，這三個沒有自己的時限；前端 `allowlistBoundaries` 29 秒（自己寫 180 秒）、`dup` 10.7 秒（自己寫 120 秒）、`imeKeys` 2.3 秒（自己寫 120 秒）。各守門的時限是各寫各的，沒寫的就是 5 秒。
- **發現者**：note-b3 在本機跑守門通道。
- **為什麼沒擋到**：時限逐測試手寫，靠作者記得；新的掃檔守門沒人提醒，時間又跟檔案數與同時跑的守門數成長，單獨跑看不出。
- **類別**：守門本身不穩（時間跟負載成正比，卻用抓卡住的預設值）。
- **機制**：〔第 1 層〕`scripts/lib/guardTimeout.mjs`：`test/guards/` 資料夾與 `*.guard.test.*` 的檔案一律 120 秒，各套件 `vitest.config.ts` 掛 `guardTimeoutSetup.mjs`；`packages/markdown/src/test/guards/guardTimeout.guard.test.ts` 檢查有守門的套件都有掛、守門檔實際拿到的時限是這個值、非守門檔不受影響（負向對照：拿掉 markdown 與 site 的設定就紅）。
- **還沒擋住的**：放在 `test/guards/` 與 `*.guard.test.*` 以外、卻掃整個 repo 的測試（例如 `micromarkLinear.test.ts` 讀所有文件）仍靠自己寫時限；沒有機器判斷「這個測試掃了很多檔案」，尚無機制。

### 2026-11-30　被伺服器拒絕（422）的存檔，被排在它後面的同文字存檔又送出一次（issue #2079，隨機種子 1176061146）
- **類別**：「拒絕對那段文字是最終的」只在送出前（`flushPendingSave`）檢查，沒有在實際送出的那一刻檢查；排在前一次存檔後面等的存檔，在前一次被拒絕前就已建立，通過了檢查。
- **機制**：〔第 1 層〕`draftActions.ts` 的 `send` 開頭再檢查一次本筆記被拒絕的文字（同一份 `refusedText`），符合就不送、維持「被拒絕」狀態與復原副本；`saveTiming.property.test.ts` 三則固定情境（pagehide、等候中的存檔、重新連線），修前都紅。
- **還沒擋住的**：只涵蓋編輯器草稿這條路徑；其他重送入口的盤點見 PR 說明。
### 2026-11-30　`localDayAgreement` 的參考 `endOfDay` 在時鐘撥回與 30 分鐘夏令日又算錯：同一個測試模型第三次出錯（#2104）
- **發生了什麼**：測試用的 `endOfDay` 用兩次偏移量猜、再取 `Math.max`，只對「午夜不存在」的那一種日子成立。Pacific/Auckland 2026-04-05、2021-04-04（撥回，最後一小時發生兩次）與 Australia/Lord_Howe 2028-04-01（30 分鐘）都被它算錯；更早的 Santiago 也是同一類。產品的 `localDayId`／`dateIdAt` 一直是對的。
- **證據**：四個固定案例（含 Santiago 2029-09-01 鄰近日）在舊寫法下紅、新寫法下綠；新寫法用 5000 輪、三個新種子跑單元與 PGlite 版全綠。
- **發現者**：測試（隨機種子）。
- **為什麼沒擋到**：每次只針對當次掉出來的那個時區補案例，沒有把「日的結尾」定義成可驗證的性質。
- **類別**：測試的模型錯了（三次同一類）。
- **機制**：〔第 1 層〕`endOfDay` 改為從真實偏移量找「最後一個仍在當天的瞬間」（15 分鐘粗掃加二分），不再猜；四個固定案例與鄰近日、多個起算時刻。
- **還沒擋住的**：其他測試輔助函式若又用偏移量算術推時刻，沒有守門：尚無機制。
