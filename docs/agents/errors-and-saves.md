# 一致的錯誤與保存契約

> 狀態：現行（最後確認 2026-12-13）
> 涵蓋：packages/backend/src/httpError.ts, packages/frontend/src/lib/data/writeLifecycle.ts, packages/frontend/src/lib/data/writeQueue.ts, packages/frontend/src/lib/data/writeErrors.ts, packages/frontend/src/lib/data/backgroundWrite.ts, packages/frontend/src/lib/data/storageSteps.ts

何時讀：改前端保存／離線佇列／錯誤處理、依成功才關閉的表單，或後端 HTTP 錯誤映射之前。
原文自 2026-10-22 之前的 AGENTS.md 逐字搬入，只調整相對連結與標題層級。

## 一致的錯誤與保存契約

- 設計操作時先考慮能否消除不必要的失敗情形。例如契約是「確保關聯不存在」，在完成必要授權後，
  關聯本來就不存在可以是正常結果；這與保證刪掉一筆既有資料的操作不同，不得擅自改變既有 API 語意。
- 將錯誤按處理方式集中：能在擁有完整資訊的層安全恢復就恢復，需要呼叫者選擇的情形則明確回傳或拋出。
  「消除錯誤」不能用來吞掉授權失敗、儲存失敗、資料損壞或未知例外；恢復必須保有原本的行為保證。
- 後端共用錯誤由 `packages/backend/src/httpError.ts` 映射為 API 回應。
  路由只捕捉自己確實能處理的清理、衝突或部分成功情形，其他錯誤向上傳遞。
- 前端沿用領域 writer、`writeLifecycle.ts`、`writeQueue.ts` 與 `writeErrors.ts`。
  新功能不得各自發明 HTTP 分類、通知、重試或離線成功的定義。
  載入畫面檔案的錯誤不能用來判定伺服器離線。一般連線失敗與讀取逾時仍沿用共用判斷。
- 每次保存先寫成佇列的一列（`writeQueue.recordWrite`），之後才更新本機副本、才送出；頁面沒有任何事件就結束，
  重開時寫入不是在伺服器就是在會送出或看得到的地方（[筆記寫入：送出前先記下](../architecture/note-writes.md#送出前先記下2026-11-18)）。
- 筆跡更早：抬筆當下就把剛畫的筆畫記成一列（`writeQueue.keepUnsentWrite`，這一頁自己不送，鍵就是之後存檔的鍵），停筆後才送真正的存檔；頁面沒有事件就結束時下一頁送那一列
  （[筆跡：抬筆就記下](../architecture/note-writes.md#筆跡抬筆就記下2026-11-22)）。
- 讀取伺服器來核對另一台裝置的手寫筆跡與頁序時（`reads.notes.listedInk`），`isWritingNode` 也要涵蓋本機寫入剛開始、佇列還沒寫完的時間；查不到待傳狀態就維持畫面，查證成功也不代表本機保存完成。
- 保存確認只有三種，在 UI 上須能區分；只有記憶體更新不能顯示已保存，待同步也不能顯示已同步。
  - 伺服器接受：`submitWrite` 回 `{ status: "accepted", where: "server" }`。
  - 離線佇列已持久化：回 `{ status: "queued" }`，畫面說「已存在這台裝置，連上伺服器後會同步」（`writeErrors.queuedWriteMessage`）。
  - 本機後端提交（[業主 2026-12-13 同意](https://github.com/oandy-rgb/Onden/pull/2639#issuecomment-7670193482)）：頁面是業主的一台裝置
    （`lib/hostCapabilities.ts` 的 `localNode`，後端就在這個瀏覽器），回 `{ status: "accepted", where: "thisDevice" }`，沒有佇列、不會回 `queued`。
    它只在 `hostCan("keepsSavesHere")` 時算保存確認：瀏覽器對 `navigator.storage.persist()` 回答 true（殼在掛上 app 前以 `declareStorageKept` 宣告）；
    沒拿到保存承諾的頁面不說「已存在這台」（`browserApp/nodeLine.ts`），之後由「只能連線」的頁面接手（設計第 7 節、5e）。
    畫面要說「已建立／已存成…」之前一律問 `writeQueue.savedFor`（或用 `writeAckMessage` 選句子），不直接比 `status === "accepted"`；
    不成立又不是 `queued` 時只說 `writeErrors.notKeptWriteMessage` 那一句。
    每筆寫入安靜；「已送到伺服器」是整台的狀態（`browserApp/NodeNotice.tsx`），不是每筆寫入的，兩句不互相代替。
    本機後端拒絕時照一般拒絕處理：輸入保留在這個瀏覽器的儲存（`writeRecovery.preserveDirectRejection`），不自動重送；
    本機後端沒回答就是沒存到這台（`WriteStorageError`），請求留在救回清單、沿用原冪等鍵。
    設計：[本機節點＋帳號模式](../architecture/proposals/local-node-account-mode-2026-12-07.md) 第 3.2、5 節。
- 區分永久拒絕、登入失效、可重試失敗與本機儲存失敗，採用既有對應策略。
  回復只影響本次操作，保留較新的修改及可恢復輸入。
- 儲存步驟（寫本機副本、清佇列、倒回同步游標、寫使用者的資料夾）失敗不吞：走 `lib/data/storageSteps.ts` 的 `storageStep`，失敗的步驟「欠著」直到同一步成功，讀它的地方寫明欠著時守住什麼（告訴使用者，或改走整份重讀、不再重送）。吃掉是對的只限已有冪等鍵或只是快取的步驟，並在那一行寫理由。
- 伺服器拒絕的建立（上層筆記已刪、沒有權限…）和被拒絕的刪除、移動一樣，照伺服器現在的那一列收掉畫面與本機副本（`writeQueue` → `serverTruth.settleNodeToServer`）；打的字留在復原面板，可「另存成新筆記」。細節見[筆記寫入](../architecture/note-writes.md)。
- 直接送出的寫入被伺服器拒絕時，`writeLifecycle` 退回畫面與本機副本後，隨即開始存整份本機副本（不等它、也不等 2 秒的延後）。這只處理一種情形：請求在途時剛好存過一份帶著被拒值的副本。存完之前就關頁仍會留下；佇列重送才被拒的寫入不走這裡（[#2031](https://github.com/oandy-rgb/Onden/issues/2031)）。
- 被拒收的值不留在畫面上當成已存的：佇列裡被拒的欄位由 `writeQueue` 讀回伺服器的值（`serverTruth.settleFieldToServer`）；內文因沒有權限（403）被拒就重讀該筆記。只能看的人，被拒的草稿在復原區確實收著後由 `draftActions` 放掉（存檔收尾、佇列清空、權限或筆記變動時各判斷一次；權限規則由 `lib/capabilities` 放進 `lib/noteEditRule`）。還能寫的人，被拒的內文照舊留在畫面上、可重試。
- 直接被拒絕的文字先抄進瀏覽器儲存，本機資料庫那一列隨後寫。瀏覽器儲存拒收（文字太大、空間滿、被封鎖）而那一列還沒寫好時，只有這個頁面有這段字：離開頁面前瀏覽器會先問（`writeRecovery.preserveDirectRejection`）。
- 佇列裡不能讓一項永遠送不出去的修改擋住後面的：資料本身的錯回 400（`unstorable_text`），不是 500；建立被拒絕時相依的寫入直接進復原區；
  同一屬性的整份寫入只送最新的（[筆記寫入：送不出去的修改不擋後面](../architecture/note-writes.md#送不出去的修改不擋後面2026-12-24)）。
- 復原清單把一般欄位的連續拒絕合成最新值。手寫、圖片與文字框用 `patchedBody.routeOf` 辨認可合併的屬性。較新的快照含有較舊快照的每個筆跡、文字框與圖片編號時併成一份（持續書寫後再被拒絕仍是一張）；較舊的有新的沒有的項目就各留一份，避免移除最近的副本時連另一份獨有的筆跡都移除。
- 被伺服器拒絕的文字（手寫等屬性的值也是）不算伺服器有的：它不成為下一次存檔的合併 base（`writeRecovery.withoutRefusedBase`，`writeQueue` 送出時套用），
  它的救回副本只在伺服器回答的內文就是那段文字時才丟（只進佇列不算；[筆記寫入：沒有被收下的文字不算數](../architecture/note-writes.md#沒有被收下的文字不算數2026-11-19)）。
  需要知道排隊的寫入後來被收下還是被拒絕的 writer（手寫：下一次存檔的 base），在寫入之前在 `writeQueue.replayWaiters` 以 idemKey 登記，
  不自己讀佇列；只有這個分頁的排空會回報（[手寫屬性：存檔的 base](../architecture/ink-attributes.md#存檔的-base只有伺服器收下的才算)）。
- 手動將卡住的任務修改移到復原區時，同一任務的不同修改可能有相同的路徑與原因。只有可複製的文字也相同，才能合併成一張卡。移除勾選紀錄不得刪除另一張卡上的新名稱。
- 離線勾選任務只提示已存到本機。重送遭拒時，單純勾選仍只顯示錯誤，含輸入文字的修改沿用復原卡。待辦清單依補讀到的狀態更新，不能再用畫面保留的勾選紀錄判斷是否完成。
- 已收到提交確認後，本機副本更新失敗不能把整次寫入改判成未提交，或誘發重複建立。
  重送建立或修改筆記的請求時，伺服器接受後先清除該列，再核對回傳的筆記編號和後續待送修改，符合條件才套用回傳的任務。若更新本機副本失敗，顯示保存成功但副本未更新的訊息，由一般同步補齊。
- 已收到提交確認後，確認之前讀的伺服器回答不能把它蓋掉：寫入回應帶事件位置，任何帶資料列的回答讀的位置低於
  這台裝置確認過的最高位置，就整份不套用、再問一次（`lib/data/writePositions.ts` 的 `takeAnswer`，見
  [decisions-core-sync.md](decisions-core-sync.md)）。回答連續被拒時，下一筆寫入會先等一份回答被收下或同步回合結束
  才送；寫入已在本機佇列，不算保存失敗，頁面關閉時的 keepalive 不等。
- 依賴成功才能關閉、清空或跳頁的表單必須等待結果；失敗保留輸入。同一錯誤避免重複通知。
  `backgroundWrite` 僅用於不依賴成功後續動作的事件處理。
- 手機、桌面、快捷操作與不同資料檢視共用保存和錯誤契約；布局可以不同。

錯誤設計依據：作者的 [Exception Handling](https://web.stanford.edu/~ouster/cgi-bin/cs190-spring16/lecture.php?topic=exceptions)
講義；具體保存與授權語意以 Onden 的契約為準。
