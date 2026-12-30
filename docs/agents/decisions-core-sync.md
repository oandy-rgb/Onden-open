# 邊界決定：核心寫入、標籤同名、冪等、同步與 membership（第 10–15、17 批，2026-09-13）

> 狀態：現行（最後確認 2026-12-24）
> 涵蓋：packages/backend/src/services/nodeUpdate.ts, packages/backend/src/services/orderKeys.ts, packages/backend/src/services/actorPrefs.ts, packages/backend/src/services/actorReadSnapshot.ts, packages/backend/src/spine/txHooks.ts, packages/backend/src/services/sync/membership.ts, packages/backend/src/services/eventLog/bodyMerge*.ts, packages/frontend/src/lib/data/syncEngine.ts, packages/frontend/src/lib/ownWrites.ts, packages/frontend/src/lib/data/membershipReconcile.ts, packages/frontend/src/lib/pendingNoteProjection.ts, packages/frontend/src/lib/localCopyState.ts, packages/frontend/src/lib/accountPrefStore.ts, packages/frontend/src/lib/accountPrefCore.ts, packages/frontend/src/lib/spacesState.ts, packages/frontend/src/lib/data/spaceList.ts

何時讀：改 `updateNode`、標籤改名、交易／冪等、sync、membership、待同步文字之前。
原文自 2026-10-22 之前的 AGENTS.md 逐字搬入，只調整相對連結與標題層級。

## 第十批：核心寫入時序與工作版本（2026-09-13）

- **一般筆記編輯由完整操作擁有。** 比較每個入口自行在交易內組裝與共用領域操作，選擇
  `services/nodeUpdate.ts` 的 `updateNode(workspaceId, id, changes, { actor, baseMarkdown, ... })`。
  REST PATCH 與 agent updateNode 共用目前狀態、授權、合併、slug、父層守衛、逆向歷史、索引與 outbox。
  `source` 只表達追蹤來源，不切換保存保證；agent 也會建立 backup／embed 意圖，並保存完整版本標題。
  dry-run 只預覽，不能保留權限或狀態；正式操作會重新判定。領域拒絕由 `NodeUpdateError` 經共用 HTTP 邊界映射。
- **授權與判斷在鎖內觀察。** 比較 CAS 重算與既有事件鎖後，選擇先取得工作區事件鎖，再讀目前狀態、
  查政策、計算 merge／inverse、驗證父層及保存。`mutate` 自身也在取得鎖後查授權，不能沿用等待前的節點政策。
  不改不重疊文字三方合併、重疊文字的最後寫入與 BODY_CONFLICT／版本保留契約。
  筆記同時有兩個版本時，存檔只結束字在畫面上的版本（migration 325，規則在資料庫那一處；見 stampedMerge 的 README「一次存檔結束哪些版本」）。
  版本保留包括寫的人送出的原文：合併後存下別的文字、歷史裡又沒有原文時，原文另存一個版本，排在存出來的版本之前。
  這不代表 ActorCtx 的角色／token 快照已即時刷新，也不表示所有直接 SQL／外部 cascade 都已遷移。
- **普通編輯不能關閉標籤政策身分。** 比較普通 PATCH 加管理 gate 與禁止一般轉換後，選擇後者：
  普通 PATCH 將 class_tag 改成 content 回 422，包括管理員；一般標題／正文仍照原權限保存。
  不增加未使用的轉換 API。舊 NODE_UPDATED 的逆向操作若實際進出 class_tag，須 `principal_admin`，
  `force` 不能繞過，成功仍由既有復原流程增加 membership epoch；建立內容副本維持原契約。
- **確認只涵蓋觀察到的版本。** 同步空頁回傳輸入 since，非空頁回傳最後掃描事件；不能另外查 MAX 後
  確認沒掃描到的事件。outbox 的成功、重試、dead 都核對選取時的 xmin；舊結果不能改動新 payload 的
  狀態、重試次數或排程。版本不符保持 pending，由既有 drain 再執行；不新增 worker 平台。
- **交易後工作沿用既有機制。** 保存操作的冪等 wrapper 包住它自己的事件交易；dispatcher 啟動交由
  `afterCommit`，回滾不送出通知。當批另列更外層晚回滾的 GAP-06；後續第十二批已修正共用交易邊界，
  原批次的測試不能單獨當作這項修正的證據。

實際回歸、相容影響與手機 viewport 限制見 [核心修復紀錄](../archive/core-design-fixes-2026-09-13.md)。

## 第十一批：標籤同名與改名確認（2026-09-13）

- **同名是可修正的領域衝突。** 比較各入口捕捉 SQL 例外與共用標籤身分檢查後，選擇
  `tagHierarchy.assertTagNameAvailable(ws, id, { title, parentId })`：一般 node PATCH、tag PATCH
  與 agent dry-run 共用，真實 agent 寫入沿用 `nodeUpdate`。檢查在適用的授權之後，不能當作
  名稱預約；資料庫仍裁決競態。維持同 workspace／父層／live class_tag 的精確大小寫規則，
  不限制一般筆記，不自動改名，也不返回衝突節點的資訊。
- **共用 HTTP 邊界識別已知衝突。** `TagNameConflictError` 與精確的同名 unique constraint
  映射為 `409 tag_name_conflict`；其他 23505／未知儲存例外不能冒充同名。
  交易回滾後才回應。MCP 保留 scope、authority、rate-limit 和參數的既有專用回應，
  其餘向共用邊界傳遞；未知錯誤由原本帶內部 detail 的 `tool_error` 改為 `500 internal`。
  已有復原／匯入的明確衝突結果維持原契約，不在這批統改所有領域。
- **改名表單依確認關閉。** 比較把 UI 改成接住例外與沿用 writer 回報後返回結果，選擇
  `renameNode(id, title): Promise<boolean>`：true 表示伺服器或持久佇列已接受，false 保留表單。
  `useNodeLifecycle` 防止 Enter／blur 重複提交；只在目前仍是同一節點、同一份輸入時關閉。
  409 使用既有 rejected 分類與單次繁中提示，不進自動離線重試；離線接受仍只代表待同步。
- **標籤名稱是節點標題的顯示資料。** `storeOps.patchNode` 同步既有 tag.name；writer 的
  樂觀更新、伺服器調和與拒絕回滾都沿用它。schema pack 名稱保持獨立，不以整頁刷新掩蓋
  本次更新的漏項。這不代表所有 tag/schema 同步與離線投影都已完成盤點。

驗證與手機 viewport 限制見 [標籤同名修復紀錄](../archive/tag-name-conflict-fixes-2026-09-13.md)。

## 第十二批：外層回滾與請求冪等（2026-09-13）

- **冪等快取跟隨取得它的 SQL 單位。** 比較每次 claim 重查 DB／要求每個 caller 重設快取，
  與共用交易結果通知後，選擇既有 `txHooks` 承擔後者。claim 實際 INSERT 成功時登記
  `afterRollback`，使 root transaction 或任一包住它的 savepoint 失敗後失效；不再把任意
  callback 拋錯當成已經 SQL 回滾。失敗 child 不能清除它建立前就存在的 parent claim。
- **savepoint 成功不是提交。** `withTxHookScope` 的 callback 必須包含 SQL 完成與錯誤清理；
  child release 將成功與回滾 callbacks 一起交給 parent。root 確認 COMMIT 才發成功通知，
  失敗於清理嘗試後逆序執行本單位的失效通知，再往 caller 傳遞。這項機制由 `db.ts` 使用，
  領域仍只選 `withTransaction`／`withSavepoint`／`withEventTransaction`，不自行管理通知堆疊。
- **回滾通知只失效本機判斷。** COMMIT 回應遺失時，DB 可能已提交；將 cached claim 清掉後，
  同鍵重試仍由 INSERT／unique key 裁決，不推論可以重做。`afterRollback` 只供同步記憶體失效，
  不做補償 SQL 或外部副作用；callback 例外記錄後繼續，不覆蓋原始交易結果。
- **保存確認必須是實際 COMMIT。** PostgreSQL 若因先前被吞掉的 SQL 錯誤，使 COMMIT 回覆
  `ROLLBACK`，共用交易層拋錯並丟棄成功通知；不能返回保存成功。未知清理失敗保留原有
  connection eviction／AggregateError 行為，不把損壞 client 放回可用連線。
- **本批不改整個請求的原子範圍。** 同一請求循序操作沿用同一 claim，已提交的前一交易不因
  後一交易失敗失效；需要全有全無的複合操作仍須共用外層交易。共用 PG client 的 savepoint
  與同一 ambient request 的寫入仍須依序等待，不宣稱支援平行分支、手寫交易 SQL 或跨重載 writer。

GAP-06 的重現、領域入口與故障驗證見 [外層回滾與冪等修復](../archive/idempotency-rollback-fixes-2026-09-13.md)。

## 第十三批：同步回應的資料快照（2026-09-13）

- **一次回應的讀取共用快照。** 比較讀完後核對 epoch／event cursor 並整組重試，與資料庫
  `REPEATABLE READ READ ONLY` 後，選擇 `withReadSnapshot(() => ...)`。GET／POST sync、
  membership 單頁及 by-id projection 的角色政策、標籤關聯、事件、epoch、內容與任務查詢均用
  `q()`，不可穿插 `pool.query` 讀取較新的版本。傳入的 ActorCtx 仍是可信任入口先前取得的值。
- **快照不加入既有交易。** 沿用 `db.ts` 的同一連線、提交確認、回滾和失敗連線清理；
  `withReadSnapshot` 若已在任何交易內就拒絕，不能默默加入 READ COMMITTED 後宣稱快照一致，
  也不另取連線造成巢狀連線耗盡。snapshot 內各通道依序 await，領域 helper 不傳 client／isolation 旗標。
- **一致不等於取消已開始的讀取。** 撤權與正文更新若在快照之後提交，正在進行的回應可帶舊內容
  和舊 epoch；不可拿舊可讀集合送新內容。下一次請求重新核對，舊 `expected_epoch` 保留明確的
  `retry_required`，不能用空集合暗示全部撤權。事件游標仍只確認已掃描事件。
- **本批只保證單次回應中的資料庫讀取。** 不更換角色、祖先政策或 token ∩ human scope 語意；
  不把登入前取得的 ActorCtx 自動刷新，也不讓多頁 HTTP、bootstrap、SSE 或本機 mirror 共用交易。
  角色／scope 取值新鮮度、跨頁建立刪除與重連清除仍屬 GAP-04 的未完成部分。

交錯重現、允許／拒絕與剩餘範圍見 [同步快照修復](../archive/sync-snapshot-fixes-2026-09-13.md)。

## 第十四批：同步快照內的操作者授權（2026-09-13）

- **驗證身分與使用目前授權分開。** 比較各入口在 `withReadSnapshot` 內自行 reload actor／token，
  與共同操作後，選擇 `withActorReadSnapshot(authenticated, workspaceId, current => ...)`。
  只把可信任驗證情境的 actor ID／token ID 當身分線索；角色、名稱、類型、human scope 和 token
  allowlist 在第一個快照查詢重新取得。呼叫者必須使用 callback 的 current，不能再讀較早的 ActorCtx。
- **核對必須保持憑證歸屬。** actor 須仍在要求的 workspace；有 token 時須仍屬於該 actor、
  未刪除／撤銷／到期。缺失或不符沿用 `UnauthorizedError` → 401；未知 DB 錯誤向上傳成 500，
  不降成 anonymous，也不退回快取權限。原來的角色政策與 token ∩ human scope 仍由 readPolicy 決定。
- **快照先後是保證的界線。** 降權、縮 scope 或 token 撤銷在身分核對前提交，本次就套用；
  之後提交，正在進行的回應仍可使用同一快照的舊授權和舊內容，下一請求重讀。
  角色提升、scope 放寬同樣讀目前值，不將舊的較低權限永久保留。沒有宣稱取消所有進行中的請求。
- **本批完整範圍是同步讀取。** GET／POST sync、membership、by-id、空 ids 及 known 超限回應
  都走此邊界。既有 native 快取可用來辨識 ID，不能再決定這些回應的 role／scope；正式 bearer
  仍只可進 MCP。沒有重做 cookie 驗證、actor 自動建立、bootstrap、一般讀取、寫入或 cascade 的身分刷新。
- **測試分清控制的邊界。** 原有 mini-router 測試繼續注入 ActorCtx，透過測試專用 helper 保留
  真實 SQL 快照與政策查詢；不把這些案例當作 actor／token 查表的證據。
  `actorSnapshot.integration.test.ts` 用真實 actor、token、actor PATCH 和完整 app 解析路徑驗證刷新，
  僅控制登入票據辨識與交錯排程；正式程式不能引用測試 helper 或以缺少 fixture 為由略過查表。

驗證及仍未收尾的 GAP-04 範圍見 [操作者快照修復](../archive/actor-snapshot-fixes-2026-09-13.md)。

## 第十五批：membership 分頁、補資料與事件交接（2026-09-13）

- **跨請求核對版本，不保留伺服器讀取 session。** 比較長時間持有交易／exported snapshot 與版本核對，
  選擇每頁及 by-id 回傳同一資料庫快照中的 `epoch`＋`event_cursor`，後續請求帶 expected 值。
  前者需要連線、到期與清理契約；目前以有界重試處理漂移即可。epoch 涵蓋政策集合，event position
  補上有領域事件的建立、刪除與內容變更；未遵循事件交易的直接 SQL 不在這項保證內。
- **補資料也屬於核對操作。** `reconcileMembership` 擁有分頁、每 1,000 個 ID 的補資料、版本檢查，
  以及套用後的最後核對。呼叫者只提供 HTTP、完整投影套用與本機保存；不能自行省略某一 channel。
  超過 by-id 原有 50,000 個 ID 上限明確回 413，不再靜默截斷。新前端缺少版本時停止核對，
  分開更新時先更新後端；舊前端只享有原有契約，不能宣稱混版也有完整跨頁保證。
- **部分套用不等於已核對。** 先隔離撤權，再套用各批；重試從當下本機集合重新計算，所有批次與最後
  核對成功才保存 epoch。中途例外或持續變動保留 gate，不回報完成；唯一例外：連不上伺服器，而且沒有任何已知未確認的內容（epoch 與本機確認過的相同、摘要沒顯示差異、沒有待檢查的被拒寫入）時放下 gate，顯示上次確認過的副本（與開機離線同一個限制；`maybeReconcileMembership`）。每次嘗試開始時取得 local IDs，
  避免把該次分頁期間才在本機建立的 ID 當成撤權；既有未提交草稿／佇列與跨嘗試的完整協調仍待盤。
- **集合相同仍可能要補讀。** 離線更新任務遭拒時，不會有新事件。核對可見項目時只分批補讀仍能讀、沒有後續待送修改的目標，沿用相同的版本檢查與事件交接。
- **membership 的事件位置只供交接。** `done.eventCursor` 表示同步還須實際讀過哪些事件，不能直接
  寫入 `last_event_id`。sync 沿原 since 繼續讀 delta，讀到該位置才解除 gate；補資料沿用已確認游標。
  本批不更改 bootstrap、事件游標 bigint 的既有 number 表示、cookie 驗證或真機離線保存契約。

實際重現、前後端整合與瀏覽器範圍見 [membership 跨請求修復](../archive/membership-pages-fixes-2026-09-13.md)。

## 第十七批：既有筆記的待同步文字與遠端載入（2026-09-13）

並排編輯採 `const leave = drafts.join(node)`，卸載時 `leave()`。若用窗格各自持有草稿，同篇就得協調兩個存檔期限和基準；按筆記加入則共用輸入、基準和重試，最後一個編輯器離開才提前送出。單頁的 `drafts.reset(node)` 負責換掉自己的加入關係。登出及重載檢查所有筆記。

（2026-12-19 補）草稿的離線入列結果按筆記記錄，切換筆記、重新載入同篇資料、沒有文字差異的手動存檔都不是伺服器確認。即使離開筆記後才收到入列結果，也只記到原筆記。這筆紀錄在佇列第一次清空時就定案：當時沒有屬於該筆記的新拒絕就刪掉（之後再回到該筆記是「已保存」，之後才被拒的別的寫入不算在它頭上）；被拒就留著顯示「被拒」，直到該筆記再被伺服器直接收下。測試用的頁面狀態重設會清掉紀錄，重設前發出的回應不得補回（正式環境換帳號是重新載入頁面）。

- **遠端載入回傳實際套用的投影。** 比較每個畫面在 GET 後自行查 queue、重套文字，與由現有
  SQLite 接收操作統一調和後，選後者。`persistBootstrap`、`applySync`、`persistRemoteNode`
  在同一 worker 工作序列中讀目前 pending，保存調和後的快取並回傳該投影；畫面使用回傳值。
  不把「快取接受」宣稱為新寫入已持久化，原 pending 請求才是已確認的本機輸入。
  `loadBootstrap` 也從 durable queue 投影文字，涵蓋請求已保存但樂觀快取尚未寫完的離線冷啟動。
- **只在仍可讀的節點上投影待送文字。** `pendingNoteProjection` 擁有既有 node PATCH 的
  title／markdown 解讀，依 queue 順序取最後值，空字串是有效編輯；base_markdown 不是待送正文。
  不因請求參照某 ID 就保留已撤權副本，也不把整份本機節點蓋回遠端的政策、父層與其他資料。
  slim bootstrap 只沿用明確 POST `/api/nodes` 建立 ID 的既有暫存例外，移除任意文字包含 ID 的保護。
- **待送的屬性值照同一條規則（2026-12-26）。** `pendingNoteProjection` 也解讀 queue 裡屬性的 PUT／DELETE（一次存兩個欄位的請求也算；一筆請求動到哪些欄位由 `queuedFieldWrites` 回答），蓋在每一種伺服器
  回答上（bootstrap 的 `attrs` 與屬性列、delta 的屬性列、單筆讀取），被蓋過的筆記同樣記著、送完再讀一次。手寫與 PDF 文字那幾個
  清單不帶的屬性（`UNLISTED_ATTRS`）不蓋：它們的畫面自己讀、自己合併。
- **這不是通用離線重播器。** 不解讀每個領域的內部格式；任務、標籤成員的樂觀投影，
  pending 建立在 full bootstrap／membership 的存續，與未入列草稿另批處理。
  這次核對的是套用時仍 pending 的請求；跨遠端讀取的已提交新編輯、跨分頁副本與完整備份置換另驗。
- **待送文字蓋過的筆記，由本機副本記著，送完再讀一次（2026-11-18）。** 每次保存現在都先是佇列的一列（[送出前先記下](../architecture/note-writes.md#送出前先記下2026-11-18)），
  所以 bootstrap、delta、單筆讀取常常遇到「這則筆記還有待送的文字」：照第十七批的規則把待送文字蓋在伺服器較新的那一列上，
  游標同時越過伺服器那一版。送出那筆寫入的常常是**另一個**分頁（或重開之前的那一頁），只靠這一頁記憶體裡的
  頁面記憶體裡的集合不夠：這一頁、它的快照、從快照打開的頁面，都會一直顯示舊字。所以副本自己記
  （`localDbWorker` 的 `noteHeldText`，`sync_state.held_text`，跟著快照走）：投影蓋過伺服器的筆記加進去，
  伺服器那一列真的存進來就拿掉；`syncEngine.releaseHeldNotes` 每輪把「已經沒有待送寫入」的那些（`heldNotesNowSent`）
  併進同一個集合（`serverTruthLoad.readAgain`），`hydrateNode` 一次。單筆讀取被副本拒收時，副本也把那則筆記記進同一份清單
  （#1794 併入 main 之後收成一條：頁面一個集合、副本一份清單）。delta 的 `applied.heldText` 仍餵頁面的集合（沒有本機副本的裝置靠它）。

- **伺服器副本不蓋掉還沒有回應的欄位（2026-11-19，擁有者回報：剛打的字消失又回來、游標跑到它們前面）。**
  一份同步回應或 `GET /api/nodes/:id` 可能是在這台的存檔送到伺服器之前讀的。在確認過的存檔之前讀的回應，頁面的入口
  依位置整份不收（`writePositions.takeAnswer`，見下方「晚到的回應」；#1794 併入後取代原本的時間規則 `lib/rowAge.ts`）；
  還沒有回應的存檔沒有位置可比，所以剩下的一條放在 `storeOps.serverCopyOver`，
  同步回應（`applySyncDelta`）、整份 bootstrap（`syncEngine.setWholeBootstrap`；沒有本機副本的裝置每一回合都是它，沒有佇列的投影）
  與單筆讀取（`serverTruth.readNoteFromServer`）都走它：這台有一筆還沒有回應的編輯的欄位
  （`optimisticFields`）保留手上的值，列也保留手上的時間；被保留過的筆記等那筆編輯有了回應（`whenAnswered`）
  再讀一次（`syncEngine.readAgainWhenAnswered`，與排在佇列後面的筆記同一條 `releaseHeldNotes`），所以別人的較新文字仍會到。
  編輯器的邊界（`draftActions.applyRemoteNode`）：已被接受的存檔，它的回應標頭一到，頁面就不再收在它之前讀的回應（位置，不是伺服器時間），
  所以比它舊的列到不了草稿（`typedTextNeverReplacedByOlder` 的「編輯器自己的防線」那一則經頁面的入口送進來）；
  同篇筆記只要有編輯器還在組字，外來文字就不進草稿。每個編輯器實例用自己的識別傳 `drafts.composing(node.id, on, owner)`，結束或卸載時只解除自己。用識別集合而非計數，重複結束不會提早放行。最後一個結束時再交給同一條路。`MarkdownEditor` 的外來文字同步在組字中不動文件，
  組字結束（compositionend）時用同一個區段替換套用，不用計時器。測試：`test/typedTextNeverReplacedByOlder.test.tsx`（真編輯器、隨機順序）、
  `saveTiming.property.test.ts` 的 2026-11-19 案例、`offlineBodyHydrate.test.ts`。
  時間規則已刪，伺服器時鐘倒退不再影響（`saveTiming` 的時鐘案例照舊通過）。
  已知限制（之後的小 PR 收進門）：區塊的復原與建立（`blockChildWriter`）用沒有經過門的 GET／POST 回答直接換掉 `markdown`，
  而且和筆記的存檔不在同一條寫入通道，那一趟來回裡打字存檔，舊字可能進 store 再進草稿，直到之後的 `refresh()`；
  還原版本（`noteHistoryWriter`）也是沒有經過門的 GET（有值的對照、握著同一條通道，較安全）。守門 `answerDoor.guard`
  只認四個函式名，看不到直接的 `setData`。
  `saveTiming` 的 seed 222、3333 與 #1866（改名後立刻重新整理又遇到 503）在 #1794 之後通過，但當時只證明模擬的重新整理：
  它（`saveTiming` 的 `reload()`）只清草稿，記憶體裡的 store、還沒有回應的欄位、頁面的水位與日誌都留著，所以擋住的是
  `serverCopyOver`。真的重新整理時這些都不在了，靠的是佇列的列蓋在回答上（佇列的投影；`saveSurvivesKill` 測關掉頁面後的存檔）。
  2026-11-19 起 `reload()` 是真的重新整理（重新載入模組，舊頁面的回答沒人收；[note-writes.md](../architecture/note-writes.md#沒有被收下的文字不算數2026-11-19)），
  這三則照樣通過，所以現在證明的是佇列的投影這一條。
- **沒有被收下的文字不算數（2026-11-19）。** 重新整理後的第一次畫面是本機副本加上佇列的投影，編輯器的 base 就可能是一段伺服器
  還沒收下、之後又拒絕的文字。被拒的文字不成為 base（`writeRecovery.withoutRefusedBase`，`writeQueue` 送出的兩處都經過它）；
  救回副本只依伺服器回答的內文丟掉；上一頁沒排進佇列的存檔在 `runBoot` 顯示本機副本之前先排進去（`writeQueue.takeInLeftWrites`）。
  規則、案例與不保證的，見 [note-writes.md](../architecture/note-writes.md#沒有被收下的文字不算數2026-11-19)。

- **門對每一種列都用同一條規則（2026-11-20）。** 上一條只查筆記列自己那本帳（`node:<id>`）；屬性、任務、標籤套用、首頁各自有帳，
  門卻不看，所以「等回應中」時同步回答、整份 bootstrap、`?nodes=none` 的更新會用伺服器的舊副本蓋掉手上的值：連改兩次屬性、
  勾任務、加標籤，畫面回到第一次的值（`gateHoldsEveryUnansweredEdit.test.ts` 在修改前 21 則全紅）。現在只有一條規則、一個地方：
  `storeOps.keepUnanswered(帳, 伺服器那一列, 手上那一列)`——**任何一種列，有還在等回應的欄位就保留手上的值**。
  帳本名：筆記列 `node:<id>`、屬性 `attribute:<筆記>`、標籤套用 `membership:<筆記>`（每個標籤一個欄位，值是在分類標籤或一般標籤裡，
  這一批從 `membership:<筆記>:<標籤>` 改成每則筆記一本）、任務 `task:<id>`、首頁與外框 `workspace:<id>`、網站設定 `workspace:<id>:config`、
  標籤清單裡的一個標籤 `node:<標籤>`、圖譜上手動放的位置 `position:<筆記>`。`tagWriter.setHidden` 與 `graphPositionWriter` 這一批才開始記帳。
  入口：`serverCopyOver`（筆記列、它的屬性與標籤）、`syncDeltaOver`（`applySyncDelta` 是它的 `.state`）、`wholeBootstrapOver`、
  `sharedRowsOver`（首頁、網站設定、標籤清單、圖譜位置；`syncEngine.mergeBootstrapMeta` 用它）。
  保留之後再讀一次，所以別台較新的值仍然會到（`syncEngine.showServerCopy`）：筆記那三本帳都有回應後讀那則筆記（`readAgainWhenAnswered`，
  `GET /api/nodes/:id` 帶著屬性與標籤）；首頁、網站設定、標籤清單、圖譜位置在那筆有回應後做一次 `?nodes=none` 更新；
  任務沒有帶位置的單筆讀取，所以做一次整份 bootstrap（`refresh()`，罕見：要在任務的修改等回應時剛好收到帶著舊值的回答）。
  守門 `everyJournalAtTheDoor.guard`：`lib/` 裡每個 `optimisticFields(` 的帳都要出現在 `storeOps` 的程式裡，否則列進例外並寫原因
  （目前只有白板布局 `canvas:`，它由 `refreshOpenCanvas` 讀回，不經過門）。
  **還沒做（第二步、第三步）**：寫入一變成「已排隊」帳就清掉（`writeLifecycle` 的 `accepted` 對排隊結果也呼叫，各 writer `settle(true)`），
  排隊中的搬移、排序、刪除、屬性在整包 bootstrap 後會退回舊值；`/api/tags`、檢視、檢視查詢、屬性、空間、RSS 的 GET 沒有位置（要後端）。

實測與入口限制見 [待同步文字驗證](../archive/pending-note-text-fixes-2026-09-13.md)。API 完全不可達
時的 LoginGate 冷啟動仍阻擋編輯器，登錄 GAP-20；不能以快取存在取代登入／換帳號隔離的契約。

## 第四十一批：同步存活、離線副本與版本提示（2026-10-24）

來源：同步與離線審查（分支 `review/2026-10-24-sync-offline` 的 `docs/archive/research/review-2026-10-24/sync-offline.md`）的 #5–#8、#10、#13–#20。

- **回到前景、網路恢復、斷線時輪詢都補拉。** 主要同步註冊 `onVisible`、`onOnline`、`pollMs: 60_000`；
  SSE 每 25 秒送 `data:` 心跳（`EventSource` 看不到 `:` 註解），前端 60 秒沒收到任何框就關掉重連。
  心跳 `{"kind":"heartbeat"}` 不算 tick，不帶內容，不改「只有盲 tick」的契約。
- **標籤不改 `membership_epoch`。** 標籤不帶權限（`readPolicy.ts`）；094 已拔掉 `node_tags` 觸發器，但 `schema.sql` 沒重生，
  新資料庫仍有它。130 再拔一次（既有資料庫不受影響）並更正 `schema.sql`。用戶端的 gate 只在「第一次核對、有被拒絕的重放」
  或 digest 顯示本機集合不同時才先升起；核對中途失敗或重啟用盡仍升起。**代價**：epoch 變動但 digest 相同時，
  不再為那一次往返遮住畫面（撤權一定使 digest 不同，會先升起再刪）。
- **核對頁間只釘 epoch。** 事件位置（`event_cursor`）仍回傳，`done.eventCursor` 是第一次讀取時的位置，sync 從該處起讀事件。
  分頁期間的新增／刪除不再讓核對重啟；刪除由接著的事件 delta 套用。後端 `expected_event_cursor` 仍接受（舊前端）。
- **本機副本五種狀態**（`lib/localCopyState.ts`）：`ok`、`restarting`（worker 沒回應或出錯，已終止，下一次呼叫重建並重播快照與 journal）、
  `unresponsive`（開機打開副本時 worker 兩次都沒回應）、`none`（worker 回答打不開：只用伺服器資料，直送寫入，`getPendingWrites()` 為空，`sync()` 即完整 bootstrap）、
  `keptByNode`（2026-12-13：這頁是「本機節點」，`lib/hostCapabilities.ts` 的 `localNode`；筆記由這台的後端保存，頁面不開副本、不載入 sql.js，整頁不變；
  寫入照 `none` 直送給這台的後端，「讓副本跟上」的呼叫直接算做完、只有副本才有的清單是空的、讀筆記的呼叫拒絕；不顯示「這台沒有離線副本」。守門 `localNodeNoSqlJs.guard.test.ts`）。
  介面各一句白話，不阻擋儲存。`none` 時離線不會有佇列：直送失敗就失敗，輸入留在畫面（沿用 `WriteStorageError` 路徑）。重新載入頁面才會再試打開。
- **worker 沒回應不是沒有副本**（#2361，2026-12-04）：等著呼叫時，頁面每 5 秒問 worker 一次執行緒還在不在（`LOCAL_DB_PING_MS`，worker 在佇列之外馬上回答），
  20 秒沒聽到任何回答（`LOCAL_DB_UNRESPONSIVE_MS`）就換掉它；執行緒空著卻一直不結束的呼叫仍由期限收（一般 60 秒、打開副本 45 秒）。
  開機用 `openLocalCopy`：沒回應就換一個新的再試一次，還是沒回應就是 `unresponsive`——呼叫一律立刻拒絕（`local_copy_unresponsive`），
  頁面像 `none` 一樣用伺服器資料運作，但磁碟上的快照與 journal（含待送的修改）不碰；工作區檢查的重試（`recheckWorkspace`）與 `reconnect()`
  先用新 worker 再開一次（`reopenStalledLocalCopy`），開得起來就照常送出佇列；提示請使用者重新載入。只有 worker **回答**打不開才是 `none`。
  例外：最後一次讀得到時佇列裡有寫入（`olderWritesOutOfReach`），新的寫入不直接送（會排到較舊的前面），先再開一次副本，仍開不了就留在復原。
  沒有副本時，伺服器讀回來的白板不寫進副本（`canvasWriter.refreshOpenCanvas`）：以前這一步被拒，整個 refresh 與之後的工作區檢查都失敗。
- **開機不無限等。** 開機等著的每一個讀取都用同一個期限 `readWithDeadline`（15 秒）：第一次 slim bootstrap、沒畫出東西時改下載的完整
  bootstrap（`syncEngine.ts` 的 `fetchBootstrapForBoot`）、工作區重型 chunk 預載（`bootHooks.ts`）。逾時＝失敗＝走既有那條路：bootstrap 是離線開機
  （降下閘門、顯示本機副本，重連再同步），chunk 是「失敗也算 ready、用到時再重試」；開機畫面不等 chunk（只等工作區資料），各欄由自己的 Suspense 先留空位（`lazy-loading-pane`），選中的筆記不必等白板或資訊欄下載完，預載只決定何時開始離線暖機（`useOfflineWarmup`）。slim 是**逾時**失敗時不再改下載更大的完整版
  （慢但正常的連線只會再等一個期限）；其他失敗（連不上）且沒有本機副本才退到完整版。slim 畫好後背景補的完整版沒有期限（沒人在等它）。
  取捨：大型本機副本但沒游標、或沒副本而網路很慢的開機，15 秒後變成離線開機，重連才補齊。
  開機之後打開的畫面在等的讀取也用同一個期限（`lib/data/reads.ts` 的 `timely`）：筆記本身、視角清單與視角的列、空間、版本、段落、屬性與手寫，
  以及 `refreshMeta`（`?nodes=none`）。逾時＝連不到，各自原本的離線路徑接手。視角清單（分頁與白板分頁）每次伺服器回答就存進本機副本
  （`sync_state` 的 `views:<kind>:<id>`，經 `loadKeptList`／`storeKeptList`，空間清單在 Worker 裡也走這兩個），頁面第一次讀某個擁有者的視角時先畫存著的，同時照常問伺服器。
  取捨：存著的清單在伺服器回答前沿用上次的狀態，別台已刪掉的分頁，離線打開時會先看到，伺服器回答後才消失。
  另一個取捨：卡片、表格的列（`views.exec`）與版本列表（`versions`）也套這個期限，伺服器只是慢（很大的表格視角、很長的歷史）、
  超過 15 秒才回答時，現在會先顯示查詢失敗，不再一直等；伺服器每次都要超過 15 秒的視角或歷史，重新打開或重試也一樣會逾時，在伺服器變快之前打不開。
  Service Worker 對 App 的頁面（`/`）也有等待期限（`public/sw.js` 的 `NETWORK_WAIT_MS`，4 秒，和靜態檔同一個），網路沒回答就用快取的外殼。閘道回 502／503／504 時也用快取的外殼與靜態檔（沒有快取才回原本的錯誤；其他錯誤照原樣回）。
  所有開機畫面由 `BootWatchdog` 包住：12 秒沒換畫面就出現「重新載入」卡，發現頁面太舊（協定或 `X-Onden-Build`）會自動重新載入一次
  （`reloadOnceForNewVersion`，和 stale chunk 共用每個版本一次的標記，但伺服器的回應本身就是新版證據，不做檔案探測）。開機後的工作區不自動重新載入，只亮提示，
  見下方「離線殼跟著部署走」。
- **伺服器時間與頭位置。** bootstrap 帶 `server_time`（讀取交易的開始時間），白板鏡像修剪只用它；沒有就不修剪。
  delta 帶 `head_event_id`，游標超過它就重設為它並做完整 bootstrap，且重做冷啟動核對。
- 分塊下載失敗不代表 API 斷線。同步提示與讀取狀態沿用 `connectionForRead`，版本暫停時保留待送數量。伺服器協定太舊時不因建置編號不同要求更新頁面。分塊錯誤頁上的重新載入也經過草稿與斷線檢查。
- **版本提示。** 後端有 `ONDEN_BUILD_ID` 才送 `X-Onden-Build`；前端與之不同顯示「有新版，重新載入」，工作區裡不自動重新載入（見下方「離線殼跟著部署走」），重用 `setBeforeChunkReload`。
  部署須讓 backend 與 frontend 拿到同一個 `ONDEN_BUILD_ID`（`compose.yaml` 已傳）；只部署一邊會讓兩邊不同，
  使用者按過一次「重新載入」（工作區的提示或開機畫面 `BootWatchdog` 的按鈕，都走 `reloadForNewBuild`）後，同一個伺服器版本不再提示、開機也不再停在「有新版本」（`sessionStorage`）。
- **離線殼跟著部署走；頁面太舊時只有開機畫面自己重新載入（2026-11-23；2026-11-30 依 #2007 審查改）。** `public/sw.js` 的頁面請求一律
  `cache: "no-cache"`：上一頁／下一頁與手機還原關掉的 PWA 原本由瀏覽器 HTTP 快取直接回部署前的頁面、不問伺服器，而且那份舊頁面會蓋掉
  離線殼（`e2e/fullstack/offlineShell.spec.ts` 量到）。**離線殼一定是這台裝置跑過的版本**：
  伺服器給的新頁面先放在殼旁邊（`PENDING_SHELL`），等跑起來的頁面回報（`remember` 訊息帶 `ran`，
  `components/workspace/bootHooks.ts`），而且新頁面指名的程式檔都在它載過的清單裡、也在快取裡，才換成殼。
  **回報不晚於這版寫本機副本**：比副本舊的版本不開副本（`localDbSchema.ts` 的 `refuseCopyFromNewerBuild`），協定提高的部署若殼還停在
  舊版，離線就看不到筆記。所以有新頁在等時，工作區掛上之前先載完筆記畫面的程式與本機資料庫 worker（不開副本）、回報、等 sw 回覆
  （`confirmBuildRuns`，上限是讀取期限），不等白板。白板的程式檔沒到時，筆記畫面照常（`BuilderWorkspace` 把它包在 `OptionalPartBoundary`），離線時白板可能開不了。
  筆記畫面程式 15 秒內載不到時仍會掛上工作區，那一次若寫了較新協定的副本又斷線，離線仍打不開。
  兩組畫面程式都載完時再回報一次。新頁面剛到就斷線、
  或慢網路下舊殼已經上場，都不會留下一個指向沒抓過的程式檔的殼。第一個殼（安裝時或第一次打開）沒有可比的，直接存。
  等著換的期間，打開 App 等網路的期限從 4 秒放寬到 `NEW_BUILD_WAIT_MS`（30 秒），只是慢的網路仍能跑到新版。
  代價：沒登入的裝置不會進工作區，殼停在舊版（線上打開仍是新版）。
  **一條規則：頁面比伺服器舊時，只有開機畫面自己重新載入；工作區只亮「有新版，重新載入」讓人自己按。**
  「比伺服器舊」＝ `X-Onden-Build` 不同（每次部署後端都拿前端的版本號重啟，`scripts/deploy-vps.sh`，所以不同就是頁面舊）、
  協定閘門 `page_old`，或 426 `client_too_old`。開機畫面（`BootWatchdog`）還不能輸入，用 `reloadOnceForNewVersion`
  自動重新載入一次（每頁一次；和 stale chunk 共用每個版本一次的標記），之後只留按鈕。工作區（`lib/buildVersion.ts` 的 `offerReload`）
  不自動重新載入：「記一下」、AI 對話框、改名框這類輸入只存在元件 state，草稿與待同步佇列（`prepareEditorForReload`）看不到，
  部署一次就打斷每台開著的裝置也不行（`buildVersion.test.tsx` 的「text typed into 「記一下」 stays…」釘住）。
  下一次打開本來就是新版（頁面請求 `no-cache`），按下提示的重新載入也是一次問伺服器的打開；新版跑起來後殼跟著換。
  這時 `MembershipGate`（工作區核對卡片）給「重新載入頁面」：核對一定被擋，「再檢查一次」結束不了它。
  狀態列在這時仍寫「離線」：分清「網路斷了」與「部署了新版」是前端狀態模型的下一步，留給它。
- **壞掉的 service worker 怎麼自救。** 修法永遠是「部署一份修好的 `public/sw.js`」，不靠使用者清除網站資料，也不在頁面裡另寫一條繞過 worker 的路。
  為什麼一定換得掉：瀏覽器每次打開頁面都自己去伺服器比對 `/sw.js`，這個請求**不經過** worker 的 fetch handler；`index.astro`
  的 `register("/sw.js")` 沒設 `updateViaCache`（預設 `imports`），所以 sw.js 本身也不走 HTTP 快取。worker 再壞（例如 fetch handler
  一直丟錯），只要伺服器上的 sw.js 變了，下一次打開就會裝新的；新的 `skipWaiting`＋`clients.claim`，啟用時刪掉舊的 `onden-v*` 快取。
  舊殼什麼時候被換掉（`serviceWorkerCache.test.ts` 的「after a deploy the offline shell follows the first opening that reaches the server」）：
  不管 sw.js 有沒有變，部署後第一次連得上的打開（連上一頁／下一頁，以及舊頁面自己重新載入）以 `no-cache` 問伺服器，新版跑起來後換掉殼；
  新 worker 安裝、啟用時保留原本的殼（新版的程式檔還沒抓過）。部署時裝置離線 → 舊殼照常可用。
  伺服器回錯誤（例如 502）時不換殼，好的舊殼留著。
  救不了的情況與注意：伺服器上的 `/sw.js` 回 404 或有語法錯誤時，瀏覽器保留舊 worker（不會更新也不會移除），所以**不要刪掉 sw.js**、
  部署前讓 `serviceWorkerCache.test.ts` 先載過一次。worker 不存 sw.js 本身。舊快取裡的東西在新規則下不能再用時，才把 `CACHE` 加一（啟用時會刪掉舊的 `onden-v*`）；只改「之後怎麼放進去」、舊的內容仍可用時不加：例如「殼只在真的問到伺服器時才換」，舊殼是這台跑過的版本，刪掉它會讓下一次離線打開沒有頁面。
  真的要整個拿掉 worker 時，部署一份只做「刪自己的 `onden-v*` 快取（留 `onden-share-inbox`）→ `self.registration.unregister()`
  → 對 `clients.matchAll()` 每個分頁 `navigate(client.url)`」的 sw.js；這段時間沒有離線打開，`index.astro` 下次載入會再註冊。
- **`fallbackData` 換成 `noWorkspaceData`**：`workspace.id` 為空、viewer、非擁有者、不能審核；`workspace.id === ""` 判斷。
- **`blocks` 通道移除**（delta、bootstrap、`/sync/nodes`）：前端不用，`features.block_nodes` 保留給舊 shell。
- **本機鏡像版本**：`sync_state.mirror_schema_version`（`MIRROR_SCHEMA_VERSION`）；改變時清掉 `full_refresh_at`，下次開啟做完整 bootstrap。
  改本機欄位語意時要加一。版本 2（migration 194 把釘選 id 改成由「上層、目標」算出）：舊副本裡的釘選 id 伺服器已不認得，
  所有副本都重新讀一次，不另外保留舊 id 的對照。
  版本 5（2026-11-22）：副本開始存**自己的空間清單**（`sync_state` 的 `spaces`，`lib/spaces.ts`）。版本號一變，這份清單跟
  `full_refresh_at` 一起清掉：空間 id 是伺服器給的、換過（migration 201 → 版本 3），之後再換 id 時升版就不會留下舊的個人空間。
  開機在第一次畫面前讀回（`syncEngine.runBoot` 的 `restoreSpaces`），伺服器每次回答都寫回；只有從沒聽過伺服器的裝置才是「不知道」。
- **同一行並行輸入（F03／F04）**：**2026-12-27 起（合併規則 6）**，兩邊改同一行是衝突：較晚存的那行留著，另一邊的進歷史與收件匣（業主在 #3211 接受「段內不逐字合併」）；
  同一段裡不同的行兩邊都留（`noteMerge/lines.ts`）；兩台存到同一台伺服器時，同一點各加的行照存檔的先後排。下面是退回逐行合併時的規則：`bodyMerge.ts` 的衝突區塊先再試一次字元層級（`mergeChars`）：兩邊都只「加字」
  （沒刪／改任何字元）時兩份都留，同一點的兩段依文字的 code unit 順序排，與先後存檔無關（重播與另一分頁合併結果相同）。
  任一邊刪或改了字元仍是衝突：保留較晚存檔、`BODY_CONFLICT` 帶回被蓋掉的字，不把兩份改寫拼成誰都沒寫的文字。
  版本列表（`GET /:id/versions`）把贏得衝突的存檔當成新 session 的起點，被蓋掉的內文即使同一帳號也是獨立一列；
  輸掉的那個分頁收到「另一邊同時改了同一段文字」提示（`useBodyConflictNotice`）。
- **兩邊都搬同一段、併段對上搬移（2026-12-27，合併規則 8）**：兩邊都有搬移紀錄時照**實際搬的時間**較晚的放；一邊把兩行併起來、另一邊搬走其中一行時搬動贏、不併。
  沒照做的那一項以 `moveNotes` 留在那次合併（`note_shown_bodies`／`note_body_edits`），跟著同步回應給讀得到的每個人（`services/moveNotes.ts`），看過的記在帳號偏好 `moveNotesSeen`。
  做法與理由：[區塊、搬動與衝突 §4.4](../architecture/proposals/blocks-moves-conflicts-2026-12-24.md)。
- **同一點的兩個獨立段落（2026-11-13）**：`bodyMerge.ts` 的 `mergeInsertions`。兩邊在同一點各加一個**獨立段落**
  （前後都是空行或筆記邊緣，且至少有一個真的空行），合併把兩段隔一個空行（用筆記原本的換行；順序仍是文字的 code unit 順序，與誰先存無關）。
  接在清單項目／段落後面、沒有空行的行照舊相連（那是同一個清單或段落的延續）；空筆記裡兩邊各寫一整份內文也照舊相連（沒有任何東西說它們是段落）。
  共同開頭／結尾不會把圍欄式程式碼區塊切成兩半，但只在兩邊的中段都不為空時才退；一邊包含另一邊（例如一邊把程式碼區塊多打了一行）時取較長者整份。
  退的計算是線性的（共同結尾只讀共同行本身，沒關的圍欄最多試 64 行）。已知限制：新增的程式碼區塊緊鄰另一個程式碼區塊時，
  行 diff 可能把鄰居的圍欄當成新區塊的圍欄，兩邊的程式碼落進同一個圍欄（內容不丟）。
  **這條會改變各副本重算出的內文**（每個副本自己呼叫 `threeWayMergeBody`；當時的第一版分散式引擎 `distributedSync/materialize` 已於 2026-12-04 刪除）。同步當時關著，所以可以改；
  **開啟之後再改這類合併規則必須跟協定版本走**（見提案第 4 節）。這個 PR 沒有加版本常數。
  **同一行字元層級的合併規則沒有動**（兩邊只加字就兩份都留，含貼在同一個字上的加字）；是否收緊見
  [提案](../architecture/proposals/body-merge-same-line-2026-11-13.md)，合併規則等於同步協定的一部分，須業主與同步工作階段看過才實作。
- **搬動的段落（2026-11-15，合併規則版本 2）**：（2026-12-27 起寫入、復原、二選一與同步重算都先走段落合併 `noteMerge/`，這裡說的是退回逐行時）寫入、復原與同步重算呼叫 `eventLog/bodyMergeMoves.ts` 的 `mergeBody`，不再直接呼叫行級的 `threeWayMergeBody`
  （它仍是主角，也是 `mergeBody` 的第一步）。兩件事：
  ① 行級合併判衝突、且每個衝突區都由「某一邊逐字搬動的單位」解釋得了時，才把三份文字切成段落／清單項目等單位逐個合併（逐字相同的單位被搬動、另一邊改它，兩邊都留）；
  補救結果必須是乾淨的，且通過 `mergeLossProblems` 的行數檢查（重複、掉字、憑空多出的行），否則仍是行級的衝突。兩邊改同一句仍交給 `threeWayMergeBody`，仍是衝突。
  沒有搬動的衝突不補救：兩邊把短段落改寫成不同的字，單位認不出是同一段，會兩份改寫都留（`coreConsistency.integration.test.ts` 抓到）。
  ② 行級合併說乾淨、但兩邊都搬了逐字相同的單位時，若同一段被搬到不同地方（或拼出兩邊都沒寫過的順序），或行級的結果有重複／掉字，改判衝突：
  合併後的內文留 incoming 整份，`BODY_CONFLICT` 帶 current 整份（`before`／`after` 為空），與其他衝突一樣把沒留下的一邊交還；復原遇到它照舊要 `force` 才覆蓋。
  一邊刪、另一邊搬同一個單位時不套用 ②（順序判斷會隨誰是 incoming 而不同，不屬於這條規則）。
  **合併規則版本**：`CURRENT_BODY_MERGE_RULE`（`bodyMerge.ts`；2026-12-04 前由已刪除的 `distributedSync/types.ts` 以 `BODY_MERGE_RULE_VERSION` 轉公布）當時 = 2（行級合併 = 1）。改變 `mergeBody` 回傳的內文就要加一，並依
  [節點同步提案](../architecture/proposals/node-sync-channels-2026-11-14.md)第 12 項跟著同步協定的版本走。**2026-12-13 起（Eg-walker 第 0 批）**：新規則要升資料形狀，`spine/syncDataShape.ts` 的 `BODY_MERGE_RULE_SINCE_SHAPE` 記「每個規則從哪個資料形狀起每台都用它」（規則 4 → 17）；兩台資料形狀相同才交換，所以規則不同的兩台整包拒收（`bundle_data_shape`／`join_data_shape`），不會各自顯示不同的合併結果。守門 `test/guards/bodyMergeRuleGate.guard.test.ts`：固定語料上 `mergeBody` 的輸出雜湊按規則釘住（改了結果沒加規則就紅）、新規則不在表上或沒升資料形狀就紅。
  數字與限制：[量測報告](../research/body-merge-measurements-2026-11-15.md)。
- **合併規則版本 3（2026-11-19）：合併出來的每一行都有人寫過，沒有一行出現兩次。** `CURRENT_BODY_MERGE_RULE` = 3（數字定在 `bodyMerge.ts`，同步只讀它）；`mergeBody(base, incoming, current, rule)` 的
  `rule` 預設是目前版本，傳 1 或 2 得到當時的結果（`threeWayMergeBody(…, rule)` 同樣只在 3 改變），歷史上的合併可以重算。三件事：
  ① 行級合併的衝突區兩邊都改時，不再把整區當成一串字逐字比對（那會把舊行的字對到另一邊新寫的行，一邊改的字落進另一邊的新段落）。
  `bodyMerge.ts` 的 `mergeLineByLine`：相同的行照行 diff 配對，其餘每一行舊的配上每一邊唯一一行「只加了字」的行；配好之後逐行合（兩邊都改的那一行照 F03 逐字合，同一點各加的行照 `mergeInsertions`）。
  一邊在行中間按了 Enter（拆行）時，那一行舊的配上它被拆成的幾行（`mergeSplitLine`）：每一片都要帶著那一行至少兩個字母／數字／漢字、而且不是另一行舊的（只靠一個「。」或空白不算一片：那正是一邊的字落進另一邊新行的起因），
  從前面讀與從後面讀兩種讀法合出來的文字一樣才採用。配不起來（刪、改寫、拆出只剩標點的一片）或配法不只一種就是衝突。
  ② 行級合併的結果（乾淨或衝突）有一行比三份文字的任何一份都多時（`bodyMergeLoss.ts` 的 `heldTwice`；衝突時兩種先後都看，結果不隨誰是 incoming 而變），
  先試段落層級的合併，否則整份判衝突（內文留 incoming、`BODY_CONFLICT` 帶 current 整份）。這是「一邊搬動、另一邊改原位置，那行出現兩次」（舊的性質測試 4b）在產品入口的修正。
  ③ 段落層級的補救：衝突區由「某一邊把那些段落搬出去」解釋得了時也試（`relocatedOutOf`，跟行 diff 的讀法一致）；補救結果兩種先後要得到同一份文字才採用；
  同一點兩邊各加一串段落時，後面接的空行取兩串中較寬的（以前取 incoming 的，交換寫作者會把段落黏到後面的清單）。
  性質（每次新種子）：`bodyMergeProvenance.property.test.ts`（後端 `src/test/properties/`）；量測：`docs/research/eg-walker-bench/bench/src/paraId/runRules.ts`，數字在[規則 3 的量測](../research/body-merge-rule3-2026-11-19.md)。
  已知未修：同一行兩邊只加字、加字位置有歧義時，一邊的字可能被另一邊的字從中間切開（`bodyMergeMoves.test.ts` 的 `it.fails`）。業主 2026-11-22 決定：維持現狀（選項 A，同一行兩邊只加字就都留），歧義時不改判衝突；一邊在行中間按 Enter、拆出只剩「。」或一個字的一片、另一邊同時改那一行時判衝突（隨機情境約 1.3%），接受。
- **合併規則版本 4（2026-12-06）：配法有兩種時，先看哪一行是舊行「在一處插入一段字」得到的；看不出來就兩種都合，結果一樣才採用。** `CURRENT_BODY_MERGE_RULE` = 4；`rule` 傳 3 得到規則 3 的結果。
  規則 3 的 `mergeLineByLine` 在一行舊的被同一邊兩行「只加了字」的行藏住（從前面找和從後面找配到不同行）時整區判衝突，衝突區留 incoming，另一邊在**別行**打的字也一起離開內文。
  規則 4（`bodyMerge.ts` 的 `pairedReadings`／`oneInsertionReading`）：打字只從一個游標插入，所以兩行裡只有一行是「舊行在一處（開頭、結尾或中間）插入一段字」時，那一行就是被改的、另一行是新寫的
  （`【A0字詞0】【A8字詞8】` 是一處；`【A10字詞10】` 要在兩處插「1」）。只看三份文字決定，結果不隨誰是 incoming 而變。
  兩行都是、或都不是（例如一邊在舊行**中間**打字、又另寫一行開頭相同的新行）就兩種讀法（全從前面配、全從後面配，逐個行 diff 區塊組合，最多 16 種）各合一次，全部一樣才採用，否則照舊衝突、交還另一邊——和 `mergeSplitLine`「兩種讀法一樣才採用」同一做法；超過 16 種也是衝突，不丟字。
  只看「有沒有一段連續留著」不夠：在舊行中間打字也會把它切開，會把另一邊的字默默接到別人新寫的那一行（審查找到的反例，寫成 `bodyMergeMoves.test.ts` 的負向測試）。
  重現：`syncSimulator.integration.test.ts` 的兩個「a save queued offline …」；兩台打字的 property 也會在行中間打字（`at: "middle"`）；單元：`bodyMergeMoves.test.ts` 的「rule 4」。

## 重新載入閘（2026-10-26）

- **問題**：「有新版，重新載入」與 stale chunk 自動重新載入共用 `prepareEditorForExit`（登出用）。它會把伺服器已拒絕、
  已在復原面板的同一份文字再送一次，也要求 `flushLocalDbSync` 成功（`none` 的裝置永遠失敗），失敗一律顯示同一句。
- **重新載入問的是「有沒有文字只存在記憶體」**：`prepareEditorForReload`（`drafts.prepareReload`）回傳 `ReloadGate`：
  `safe`（含 `recovered` 標題）、`memory-only`（筆記標題＋可複製文字）、`local-queue`（本機副本不回應且佇列有待送）、`typing`。
  已拒絕的文字不再重送；由 `writeRecovery.recoveryHolding` 確認復原面板有「完全相同的文字」且重新載入後仍在
  （SQLite 拒絕列，或瀏覽器儲存裡真的讀得到的項目；只在記憶體的備份不算）。沒有才擋。
- **本機副本 `none`／`restarting`**：沒有佇列可失去，`flushLocalDbSync` 失敗只在 `getPendingCount() > 0` 時才擋。
- **復原文字的告知**：重新載入後頁面立刻消失，所以句子存在 `sessionStorage`（`onden.reloadNotice`），載入後由 `DeviceNotices` 顯示一次。
- **登出不變**：`prepareEditorForExit` 仍重送被拒絕的文字並要求本機快照寫入成功。
- 診斷：被擋時 `console.warn("[reload] blocked: …")`，帶筆記 id（只在 console）。
- PDF／手寫：文字編輯器在這兩種表面不掛載，筆跡走 `saveInk`（背景寫入，不進 `activeSaves`、不弄髒草稿）；
  沒有找到會讓草稿在沒打字時變 dirty 的路徑（見測試 `reloadGate.test.tsx` 最後一項）。

## 設定跟著帳號：RSS（帳號偏好）

> 收工（`journalShutdown`、`journalShutdowns`）已於 2026-11-06 退役：後端不再有這兩個 key，migration 178 刪掉既有的列；
> 舊版頁面仍送的寫入回成功但不存（`actorPrefs.ts` 的 `RETIRED_PREF_KEYS`），讀取當作沒有。
> 臨時工作階段讀的是開啟它的人的偏好（`readPref` 問 `personalDataOwnerId`），但內含筆記、標籤、訂閱源或文章 id 的 key 對它讀成「沒設過」
> （`SESSION_MAY_READ_PREF`：每個 key 都要表態，新增 key 時型別會逼人決定）；寫入仍然被拒。

- **並排偏好**：`splitPane` 及手機、桌面分鍵的 `ratio` 是 0 到 1 的左側內容占比。後端只驗比例，螢幕可用寬度由前端判斷，縮放不回寫偏好。
- **四個原本存在本機、現在跟著帳號的偏好**：RSS「顯示未讀數字」（`rssShowCounts`）、每個訂閱的數字開關（`rssFeedCounts`）、
  閱讀位置（`rssReadingPosition`）、上次打開閱讀的時間（`rssLastVisit`）。
  共用 `lib/accountPrefStore.ts` 的 `createAccountPref`（`syncedPrefStore` 加 serverKey、本機副本 `…Copy`、parser、搬遷；
  實作在 `lib/accountPrefCore.ts`，它不 import `lib/data`，資料層自己的偏好 `dayNoteParentStore` 直接用它）；
  後端 key 與形狀在 `services/actorPrefs.ts`（map 最多 500／50 筆、字串長度有限、形狀不對 400）。
- **資料層總入口不在任何循環上**（2026-12-04，守門 `dataEntryCycle.guard.test.ts`）：`lib/data/` 底下的檔案不 import `lib/data/index.ts`，
  也沒有「資料層 → 外面的模組 → 總入口」的路。資料層需要的空間清單載入在 `lib/data/spaceList.ts`、空間清單的記憶體狀態在 `lib/spacesState.ts`
  （不 import 資料層）；總入口的 export 順序因此不再有先後要求。
- **複習頁的「範圍」**（`reviewScope`，頁面位址文字：全部、筆記、標籤或沒有標籤；`reviewScopePref`）同樣走 `createAccountPref`；內含筆記與標籤 id，所以臨時工作階段讀成「沒設過」。
- **在外部 App 開始的打開方式**（`startElsewhere`：空間 id → `{ way, value, at }`，最多 200 筆；`lib/startElsewherePref.ts`）：和 `aiAnswerer` 用同一套按空間合併（`lib/spaceMarks.ts`），關掉的空間留 `way: null` 記號；認不得的 `way` 原樣保留；臨時工作階段讀不到。
- **AI 面板「誰來回答」的選擇**（`aiAnswerer`：空間 id → `{ roleId, runtime?, at }`，最多 200 筆；`components/infoAi/answererPref.ts`）同樣走 `createAccountPref`，`follows: "account"`，
  並用 `merge` 逐空間合併（取較晚的 `at`，忘記寫成 `roleId: null` 的標記）；內含空間與 AI 的 id，臨時工作階段讀成「沒設過」。記的只是心願，什麼時候忘掉見 [decisions-ai-collaboration.md](decisions-ai-collaboration.md)。
- **貼紙面板的「最近用過」**（`recentStickers`，貼紙 id 清單、新的在前、最多 24 個；`lib/stickerRecent.ts`）同樣走 `createAccountPref`，換裝置也跟著走；
  合併時本機清單在前、對方的接在後，所以離線時放過的貼紙不會被蓋掉。後端 `actorPrefs.ts` 驗每個都是 uuid、最多 24 筆；
  內含貼紙 id，臨時工作階段讀成「沒設過」（它沒有本人的貼紙可放）。放貼紙只改這份清單，不動貼紙本身。
- **搬遷**：舊本機值在第一次同步成功後才處理——伺服器沒有值才送上去一次，有值就用伺服器的（上次打開閱讀的時間改比「較新」：
  `isNewer`，相等不算較新）；之後舊 key 刪除（`PREFS` 標 Retired，仍留著讓搬遷讀得到）。同步前頁面先顯示舊值，離線也能用。
- **「較新」**：`rssLastVisit` 儲存時若伺服器的比較新就保留伺服器的，舊裝置不會把時間往回寫。
  其餘是 `syncedPrefStore` 的「最後一次編輯為準」，整張表一起取代（不逐筆合併）。
- **閱讀位置節流**：本機立刻更新（`store.stage`，標 dirty），安靜 2 秒後或頁面隱藏／離開（`visibilitychange`、`pagehide`）才送伺服器；
  只留最近 50 個 view。
- **設定頁**：`ValueSettingFields.subscribe` 讓有自己 `get`／`set` 的帳號設定在另一台裝置的值同步進來後更新；
  模組頁的範圍說明改成「有些是你的、有些是工作區共用」。`accountPrefs.test.tsx` 守門：account／workspace 分頁裡的 value setting 必須自己有 `get`／`set`。

## 第 43 批：打開先能用，背景再整理（2026-10-30）

來源：手機冷開／熱開量測（[perf-open-first-2026-10-30](../archive/research/perf-open-first-2026-10-30/README.md)）。業主要求「每天打開到能打字」的時間。

- **冷開先畫、再寫鏡像。** `paintThenPersist` 先讀佇列、畫面送出後才把 bootstrap 交給 worker。原本佇列讀取排在整份寫入之後，
  worker 一次只答一個請求，所以「先畫」實際上等了整份寫入（20k 筆記手機約 2 秒）。試過再加「等一個 frame、等 worker 安靜 1 秒」，
  量不出比單純換順序更好（誤差內），還讓 `multiTab.property.test.ts` 釘住的 KNOWN 重現序列（對開機時間差很敏感）失效，所以沒留。
- **日誌仍有待送的任務修改。** 首次顯示、完整下載和重開時的第二階段都只對這次讀到的任務套用待送欄位。修改按佇列順序生效，不會把已移除的任務加回來。 下載時把這些任務記入補讀清單。若先前的改名已送達但回覆遺失，重送只會收到確認，清空待送後仍要核對另一台後來改的名稱。
- **剛由伺服器填滿的鏡像，第一次核對不先升起 gate。** 沒有本機副本、整份 bootstrap（伺服器依讀取政策過濾）剛落地時，內容不可能比伺服器剛給的更舊，
  所以 `maybeReconcileMembership` 不再先遮住畫面（`mirrorFilledThisSession`）；核對照跑，digest 顯示集合不同、核對失敗或重試時仍升起（fail-closed）。
  有本機副本的重開不變：仍先升起，核對完才放下。
- **沒有改成「先顯示本機內容、核對在背景」。** 有快取的重開要顯示的是可能已被撤權的內容，前面第十五、四十一批決定的 fail-closed 就是為了不露出；
  要改就是改這個決定，不是效能調整。改做的是縮短 gate：離線內文下載改在開機核對之後才開始（同一個 worker 一次只答一個請求，
  下載的請求排在核對前面）、本機副本的邊／任務／屬性分頁讀取（`loadLocalRest`）改在核對之後（重開時每次合併都重畫整個 store）。
- 沒做：`persistBootstrap` 仍回傳整份 bootstrap（主執行緒反序列化），bootstrap 欄位格式與 API 不動；`localDbWorker` 沒有增加位元組（預算只剩 238 B）。


## 同層排序鍵（2026-11-14，migration 200；上線前格式第 5 項）

設計與撞鍵規則見 [distributed-ready 4.7](../architecture/proposals/distributed-ready-2026-11-12.md)；這裡記取捨：

- **公共介面**：前端 `planSiblingOrder` 算「搬動後哪幾列要新鍵」，PATCH 帶 `order_key`；後端 `services/orderKeys.ts` 是唯一寫入入口，
  `orderKeyWriters.guard.test.ts` 擋新的寫入者。比較過兩種草圖：A 客戶端算鍵（選）、B 客戶端只說「放在誰後面」由伺服器算鍵（沒選：離線時客戶端仍要自己算鍵才能顯示）。
- **舊整數的處理**：伺服器收下 `sort_order` 並翻成鍵（`translateLegacySortOrder`），**同時**把 `CLIENT_PROTOCOL` 升到 4。兩者不是二選一：
  升版保證舊頁面不能再把整數寫進新格式的資料、不能讀沒有整數的同步內容；翻譯讓升版前排在佇列裡的搬動重載後還能送出，不丟使用者的動作。
- **新筆記放同層最後**（以前預設整數 0）。客戶端暫存列沒有鍵，排在最後，等於伺服器的結果。這是唯一刻意的行為對齊。
- **`sort_order` 欄位留一版**，不再讀寫（新列為 NULL），回退走「還原升級前備份＋切回舊映像」。
- **備份**：封存版本 2 → 3；版本 2 的封存還原時依舊整數順序（再依建立時間、id）一則一則放在同層最後；新封存帶 `order_key`。
- **瀏覽器副本**（sql.js）：`MIRROR_SCHEMA_VERSION` 3；舊副本第一次開啟時依舊規則補佔位鍵，隨後整份 bootstrap 換成伺服器的鍵。

## 連不到伺服器＝離線；只有明確拒絕才 fail-closed（業主 2026-11-15，「統一」）

- **規則**：連不到伺服器（網路錯誤、逾時、閘道 502／503／504 且沒有伺服器自己的錯誤碼）一律當離線：不升成員資格遮罩、照常讀寫本機副本（寫入進佇列）、標示離線，稍後照 `connectivity.ts` 的 5 秒節奏再試。伺服器有回答（401／403、`accessRevoked`、成員資格版本一直變而核對沒收斂、其他非閘道的錯誤）則維持 fail-closed。
- **單一判斷**：`writeErrors.isServerUnreachable` → `sync()` 的 `SyncResult.unreachable` → `syncEngine.serverNotReached`。開機（`runBoot`）與恢復連線（`reconnect`）都問這一個；離線的動作（`stayOffline`：標離線＋降遮罩）也是同一個。不另寫第二份。
- **不放鬆**：沒有本機副本（`runsWithoutLocalCopy()`：`none` 或 `unresponsive`）的裝置連不到時仍停在遮罩後；`accessRevoked` 先判斷、不當離線；伺服器有回答時的檢查一字未動。
- **現況**：重新核對的路徑——`reconnect()`（瀏覽器 `online`、伺服器更新後的 `protocolGate`、連不到後的重試）改用這條規則。SSE 成員資格通知（`membershipChanged`／`sync()` 的 `syncDirty` 重跑）是伺服器剛說過成員資格變了，連不到時維持遮罩（明確訊號，不是「連不到」）。
- **恢復連線先確認伺服器在，才升遮罩（2026-12-06，平板實測）**：Wi-Fi 關掉但 VPN 還連著時，瀏覽器說在線，請求卻一直掛著；
  `reconnect()` 以前一開始就升遮罩，等滿讀取期限（15 秒）才降，5 秒後重試又升，「正在確認工作區資料…」每約 20 秒擋住整個 App。
  現在 `reconnect()` 先用同一個期限（`readWithDeadline`）問一次 `/api/me`：沒回答（連不到、只有閘道、逾時）就和
  「這一輪連不到」同一個結局（`stayedOffline`），不升遮罩；有任何回答（含拒絕）才升遮罩、送佇列、同步，之後照舊。
  取捨：回答之前畫面上仍是上次確認過的副本（和離線時一樣），伺服器一回答就升遮罩。開機仍在第一次畫之前升遮罩（快取的內容不在核對前露出），
  連不到時最多等一個讀取期限才降。測試：`src/test/useAppDataSync.test.tsx`「a network that never answers…」。
- 測試：`src/test/properties/connectionLiveness.property.test.ts`（隨機序列含「恢復網路但伺服器不通」、開機與恢復連線參數化對照，對照時間在讀取期限之後）、`src/test/serverUnreachable.test.ts`。
- **協定閘門擋下的同步也算「沒問到」（2026-11-24 正式站）**：頁面和伺服器的同步協定不同時（`lib/protocolGate.ts`），同步請求根本不離開頁面，伺服器沒有回答任何事。`sync()` 在閘門關著時失敗，結果帶 `heldForUpdate`，`serverNotReached` 把它和連不到一樣看待：開機直接用本機副本、降遮罩、寫入進佇列，畫面上的「有新版，重新載入」是出口。`connectivity.ts` 在閘門關著時不排 5 秒重試（每次重試都會把狀態短暫切成連線、再升一次遮罩，畫面上列空間的元件又各問一次 `/api/spaces`）；閘門自己的變化（伺服器更新後 `onProtocolBlockChange(null)`）才開始下一次。頁面太舊時只等重新載入。測試：`src/test/firstOpenAfterUpdate.test.tsx`、`e2e/fullstack/firstOpenOfDay.spec.ts`。

## 晚到的回應不蓋掉已確認的保存：事件位置與水位（2026-11-16，取代 #1753 的 `updated_at` 規則；#1794 審查後定案）

筆記建立（POST）和內文修改（PATCH）附帶的任務集合也走 `takeAnswer`。事件鎖內取得的 `saved_tasks.head` 和 `server_id` 用於判斷回應是否有效。這份集合只含該篇可讀任務，套用時不推進同步游標，其他事件仍由原同步路徑接收。

- **原因**：一個在保存之前送出的同步請求，回應在保存確認之後才到，帶的是保存之前的資料，整份套用就把剛存好的蓋回去（記憶體與本機副本都是）。時間不是可靠的先後（伺服器時鐘會往回調）。
- **伺服器**：`db.ts insertEvent` 在事件鎖下記下這筆 `domain_events.id`，提交之後才算數（`spine/eventPosition.ts`，`afterCommit`）；`eventPositionHeader.ts` 一個中介層把「這個請求最後提交的事件」放進 `X-Onden-Event-Position`。拒絕、沒有事件的寫入、回滾都沒有這個標頭；重送（同一個冪等鍵）回**原本的**位置（migration 212：`idempotency_keys.event_position`，與 claim 同一個交易寫入）。同步回應與 bootstrap 帶 `server_id`：由這台的節點 id 導出的值（`spine/stamps.ts serverIdentityField`，加固定用途字串取 SHA-256），不是節點 id 本身（節點 id 與標記不出現在任何給用戶端的回答裡，`syncStamps.integration`）；還原或 rebase 換了節點 id，它就跟著換，用戶端丟掉所有位置。單筆讀取 `GET /api/nodes/:id` 帶 `X-Onden-Read-Head`（讀列之前的 `MAX(id)`）。修剪事件（`pruneEvents`）不刪工作區最大的那一筆，`MAX(id)` 不會往下掉。`CLIENT_PROTOCOL` 升到 5：不說位置的伺服器與新頁面互相擋住，不會無聲沒有保護。
- **為什麼可比**：事件鎖涵蓋配號與提交，同一工作區 id 的順序＝提交順序；回應在一個 REPEATABLE READ 快照裡讀 `MAX(id)` 與所有列，所以 head ≥ P ⇔ 回應包含寫入 P 動到的每一列（衍生的也算）。一份回應不是在寫入之後、就是不是：**不需要推算寫入動到哪些列**。
- **規則**（`lib/answerPositions.ts isCurrentAnswer`）：每個伺服器身分一個**水位**＝這台裝置知道的最高位置（確認過的寫入、套用過的回應的 head）。任何帶列的回應（delta、成員資格頁、整份／slim／`?nodes=none` 的 bootstrap、單筆讀取）head 低於水位就**整份不套用**，再問一次。
- **兩個地方、一個函式**：本機副本（`localDbWorker` 的 `judgeAnswer`：applySync、persistBootstrap；水位在 `sync_state`，寫進日誌，其他分頁套用回應前先讀進來）與頁面（`lib/data/writePositions.ts takeAnswer`：標頭一到就提高頁面的水位，副本忙的那個空窗由它擋；副本收了而頁面不收時，副本的游標退回去；退不回去時下一輪同步先整份重讀，見 `lib/data/storageSteps.ts` 的 `copyCursor`）。守門 `src/test/guards/answerDoor.guard.test.ts`：把伺服器的列交給副本或 store 的呼叫只出現在 takeAnswer 的回呼裡。
- **活性**：連續 3 次不收後，下一筆寫入等到有一份回應被收下（或這輪同步結束）才送；keepalive 不等。`writePositions.test.ts` 用模型時鐘量上限。
- **伺服器退回去**（#1794 第 4 輪定案，取代之前的「連續 3 次」「安靜」「游標在 head 後面」各條）：一份回答的 head **低於它的請求送出那一刻這台已知的位置**，而且是同一個身分（或回答沒說身分、或這台還不知道身分）⇒ 伺服器退回去了，一次就判（`writePositions.ts serverWentBack`）。送出那一刻已知的每一個位置都在伺服器讀這份回答之前就提交了（各種回答的 head 都是同一工作區的 `MAX(id)`，讀在請求到達之後），健康的伺服器不可能回一個比它小的 head。「已知」＝頁面的水位、副本的水位（頁面最近一次得知的：載入時、每一回合開頭 `getWatermark`、副本拒收時回傳的 `answer_watermark`；其他分頁的確認頁面看不到，學到的值是當時副本已知的下限，判斷只會少、不會錯）、同步請求自己的游標（它來自一份收下的回答）——所以「游標在 head 後面」是這條規則的一種情形。送出之後水位重新開始過（`era`）的請求不再判。只是晚到的回答（`送出時已知 ≤ head < 現在的水位`）只拒收、再問，永遠不會被當成退回去。判出來之後只有一條路（`serverTruth.ts serverLostItsWrites`，同步迴圈與 `takeBootstrap` 呼叫）：副本忘掉水位並記下「還欠一次重建」（`sync_state.rebuild_owed`，`critical` 寫入，失敗就丟出，頁面這時也不忘自己的）→ 頁面忘掉水位 → 提示一次（「伺服器上的資料比這台裝置最後存的還舊，請看一下最近改過的筆記。」；副本說之前已欠就不再提示；沒有副本的裝置每一回合都是整份 bootstrap，每次退回去只會判到一次）→ 整份 bootstrap（游標在 `persistBootstrap` 裡退回）→ 成員檢查從頭做完才放下閘門。bootstrap 失敗或重新整理：每一回合開頭讀副本的 `rebuildOwed`，欠著就先重建；整份 bootstrap 存進副本才清（`?nodes=none` 不算）。bootstrap 也照同一條規則（開機第一份 bootstrap 判出來就照這條路收下，不走離線）；單筆讀取判出來就交給同步（加進「再讀一次」並立刻要一次同步）。成員頁與 `?nodes=none` 不判（沒有 `asked`，只拒收；不判的路不會誤判），它們前後的 delta 會判到。
- **不是退回去的情形**（每一條都有測試）：另一個身分（`sameServer` 為假，空的 delta 也算）走「換了伺服器」：忘掉水位、整份重建、不提示。第一次重建失敗也不會變成退回去：副本自己看到另一個身分時（`applySync`、`?nodes=none` 的 `persistBootstrap`）記下欠重建；頁面先看到時，下一回合開頭發現副本還算在另一份紀錄裡（`startWatermarkFrom` 回 false，不收它的位置），先重建，再拿副本的游標判斷。`?nodes=none` 不是整份狀態（`wholeState` 只給整份）；沒有 head 的回答不判；讀副本（read replica）延遲在這個部署不存在（單一 Postgres、每個回答都讀主庫）——將來若加讀副本，回答的 head 必須讀自主庫，否則這條規則會誤判；修剪不刪工作區最大的事件；一台伺服器只有一個工作區（`services/workspaceId.ts`），預設工作區被換掉等於伺服器的狀態換了，照退回去處理是對的。
- **規則靠的前提**（`writePositions.ts` 檔頭）：一台伺服器一個工作區（水位只以身分為鍵；後端守門 `singleWorkspaceHead.guard`）；帶 head 的回答一律 `Cache-Control: no-store`（`app.ts`，`eventPositionHeader.integration` 釘住），被快取重放的舊回答會被當成退回去；單筆讀取也帶身分（`X-Onden-Read-Server`），換了身分之後的讀取走「換了伺服器」，不會拿舊紀錄的位置來判；副本拒收時附上它的水位與身分，頁面只在同一份紀錄裡學（`startWatermarkFrom`）。
- **在同步迴圈外發現**：bootstrap 判出退回去時同樣把成員檢查設成從頭做（`reconciledRejectionRevision = null`）；單筆讀取判出來時先把證據留下（欠重建、提示）。判出來之後立刻要一回合（`serverLostItsWrites` → `later.again`）：沒有同步在跑就跑一回合，正在跑的（已經過了開頭的檢查）結束後再跑一回合（`markSyncDirty`，它也先把閘門升起來）。
- **被拒之後**：bootstrap 在擋住新寫入的期間重新下載同一種，最多 3 次（`ASK_AGAIN_AT_MOST`，只是重問的上限，不是退回去的判斷）；單筆讀取（`serverTruth.ts readServerNode`）同樣再問，仍被拒就把筆記放進「再讀一次」的清單（`serverTruthLoad.ts readAgain`），2 秒後的同步讀它。閘門**只因成員檢查完成**而放下（本機版——瀏覽器版、一個人、沒有伺服器——不升這個閘門，`setMembershipGated` 問 `hostCan("membershipCheck")`；檢查照跑，做不完時只在 console 留一行，見 [browser-app.md](../architecture/browser-app.md) §19）：被拒的回答（`RefusedAnswer`）不放它，成員頁被拒更不放。退回去之後進得去，靠的是恢復本身成功（清水位 → bootstrap 被收下 → 成員檢查照常跑完）。單筆讀取的重問有讀取期限（`readWithDeadline`，它握著新寫入）；重問逾時也把筆記放進「再讀一次」；一則一直被拒的筆記每一輪間隔加倍（2、4、8、16 秒），四輪後停，等它下一次改變或被打開；伺服器回「不在了／讀不到」（403／404／410）就清掉它的輪數。
- **已知、不擋的（第 4 輪起）**：(1) 兩個分頁可能各提示一次（甲判出、重建、記號清掉之後，乙還握著自己的水位，自己再判出一次）。(2) 這條規則只在 head 仍低於這台已知的位置時發現得了：快照把事件序號也還原，之後別台又寫到超過這台的游標，閒著的這台就分不出來，直到每日的整份更新（要關掉需要紀錄的指紋，另排）；走還原腳本的還原會換身分，不受影響。(3) 真的退回去時，這台的本機副本是遺失存檔唯一的持有者，重建會蓋掉它（main 上本來如此，另排：重建前把不同的本機內文留成救回的副本）。
- **已知、不擋的**：水位寫進日誌是 `critical: false`、頁面不等它。確認之後幾毫秒內重新載入可能少了那一次提升，但同一個 worker 先寫提升、後寫「移除待送」，所以不是提升還在，就是那筆寫入還在佇列裡，重送會回原本的位置。
- **分頁與帳號**：每個分頁一個 worker、一份記憶體副本，共用同一份 IndexedDB 快照與日誌（`localDb.ts` 每頁 `new Worker`；`localDbWorker.ts` `adoptStoredSnapshot`／`catchUpWithOtherTabs`）；水位經日誌在分頁間傳遞。副本依帳號分開（`accountStorage`），頁面一次只綁一個帳號。
- **測試**：`lateAnswerKinds.property.test.ts`（每一種資料、副本忙、勾選任務改寫筆記、隨機序列、MR-Y1）、`saveTiming.property.test.ts`、`answerPositions.test.ts`、`writePositions.test.ts`、`serverRolledBack.test.tsx`（退回去的每一條路與健康伺服器不誤判）、`serverRolledBackRealCopy.test.tsx`（同一條恢復接真的 worker，含重新整理後仍欠重建）、`readAgain.test.tsx`、`localDbSharedStorage.test.ts`（兩個分頁、兩個帳號）、後端 `eventPositionHeader.integration.test.ts`、e2e `faults/lateAnswer.spec.ts`（規則關掉會紅）。

## 模組裡的狀態只有一個清除入口（2026-12-05，`lib/moduleState.ts`）

- **規則**：`lib/` 檔案頂層留著狀態（store、Map、一次性請求），就在檔案裡 `registerModuleState({ name, scope, clear })`；範圍 `workspace`（工作區內容）、`account`（帳號偏好）、`ui`（這一頁的畫面）、`page`（到重載才變、正式程式從不清，例如同步引擎的計時器與寫入鏈）。`createAccountPref` 自動登記。
- **兩個呼叫者**：`src/test/setup.ts` 每個測試後清全部（只清已載入的模組，不強迫匯入）；`syncEngine.forgetWorkspace` 清 `workspace` 範圍（先清，再設「沒有工作區」與撤權旗標）。換帳號、登出仍整頁重載。
- **不變**：同步引擎與寫入佇列只登記「測試後重置」（`page`），正式行為不動；`appStore` 失去權限時只清由工作區內容產生的部分（選中的筆記、草稿、開著的白板、通知），是否上線、是否撤權仍歸同步引擎。
- **守門**：`src/test/guards/moduleState.guard.test.ts`——叫 `…Store` 或頂層有 `let`／Map／Set 的 `lib/` 檔案要登記，未登記清單只減不增。
- 寫測試時：模組狀態每個測試後都是空的，要用的錨點、快取在 `beforeEach` 放入，不要在檔案頂層放一次就指望它一直在。

## 即時共編實驗（2026-11-10；2026-12-13 接回）

來源：業主 2026-11-02 決定、2026-11-11「派出去」。[realtime-collab.md](../architecture/realtime-collab.md) 開頭說 2026-12-13 把它定為即時共編的過渡（長期換 Eg-walker），但那句沒有連到業主的原話；它和[共編第二期](../decisions/coediting-phase-2.md) §2 的關係等業主確認，這裡不當成已定。全文與限制在 [realtime-collab.md](../architecture/realtime-collab.md)；這裡只留之後改草稿、同步或 `applyBodyChange` 的人要知道的接縫。

- **預設關閉，且關著不改任何行為**：`ONDEN_REALTIME_COLLAB=1` 才掛 `/api/collab`、才有監聽者、bootstrap 才帶 `features.realtime_collab`、前端才下載共編程式（`modules/collab/module.test.ts` 守）。
- **內文寫入通知**：`applyBodyChange` 在交易提交後呼叫 `services/bodyCommitted.ts` 的 `announceBodyCommitted`（沒有監聽者就立刻返回）。它不是同步機制也不是事件來源，
  只讓「記憶體裡持有內文副本的東西」（現在只有共編房間）不漏掉**這台伺服器自己**別條路徑的寫入。新增內文寫入路徑不需要另外通知，只要走 `applyBodyChange`。
  **例外**：從別台節點收到的內文（`receivedDerivation.ts`）不經 `applyBodyChange`、不發這個通知；共編房間靠模組的 `contentCommitted` hook 重讀筆記（realtime-collab.md §6）。
- **草稿握持**（`lib/data/draftRoomHold.ts` 的 `holdNoteForRoom`，跟著共編才載入；草稿這一邊在 `draftActions.ts`）：房間握持一則筆記時，草稿只顯示房間的字；不自動存內文、`applyRemoteNode` 略過、標題照存；
  離開時 `release({ stored })`：房間已存＝放手，否則走既有的三方合併路徑。重新載入與登出閘（`prepareEditorForReload`／`prepareEditorForExit`）會等房間存完。
  **「已儲存」只能來自房間的 `saved` 訊框**（伺服器接受並寫入），不是本機更新。
- **不用 `rebaseUpdates`**：伺服器逐筆 rebase、瀏覽器逐筆 `receive`（`modules/collab/engine.ts` 開頭說明原因，隨機測試抓到過）。
- **作者歸屬**：房間按作者分段，每段以那個人現在的身分走 `updateNode`（每段剛好一個版本）；作者存檔前失去權限時不替他存、房間結束、字留在編輯器。
- **筆記進垃圾桶就關房間**：`modules/collab` 的 `lifecycleCommitted` 節點 hook（提交後、也收別台的修改包）；新的刪除路徑只要走 `nodeLifecycleCommitted` 就會關。
- **只在伺服器網頁**：`hostCapabilities` 的 `liveEditing`；試用頁與節點頁不載入。

## 內文的修改紀錄：第 1 批只存（2026-12-13，migration 307；Eg-walker 第 1 步）

- **做什麼**：每個內文版本（`created`、這台第一個版本、收到的除外）在同一筆交易裡多一列 `note_body_edits`：根據的版本（`parent_keys`）、修改（`ops`，UTF-16、以根據版本的文字為座標）、
  `source`（`typed`／`derived`／`system`）、`lands`（`exact`／`merged`）。入口只有 `services/bodyEdits.ts` 的 `recordBodyEdits`，由 `applyBodyChange`（`updateNode`、還原、解衝突、Notion）呼叫；
  白板與任務改名不經 `applyBodyChange`，各自呼叫一次。設計與業主 2026-12-13 的七題答案：[開工計畫](../architecture/proposals/eg-walker-step1-2026-12-13.md)。
- **不讓存檔失敗**：算不出修改、資料庫拒收那一列，都退回 savepoint（一般存檔是 SQL 函式自己的 EXCEPTION 區塊）並只寫 warn；唯一例外是語句被取消（逾時）或連線斷了，那時交易本來就結束了，存檔以那個錯誤失敗、不被吞掉；提交時 `note_versions_have_body_edit` 數出沒記到的版本（`sync_clock.body_edit_misses`，`countBodyEditMisses`），不拒收。
  每條正式路徑的測試斷言它是 0（`bodyEdits.integration.test.ts`、`noteVersions*.integration.test.ts`、`noteConflicts.integration.test.ts`）。
- **找根據的版本**：寫的人若指名版本（`based_on_version`：編輯器送的、共編房間給的）且那版是這則筆記、同一代、文字就是 `base_markdown`、不是 `set_aside`，就採用它（`parent_by = 'editor'`；格式不對或對不上都不拒絕存檔，退回下面的做法；`body_version` 只有單筆讀取與存檔回應帶，讀很多則的路徑不帶，見 [note-writes.md](../architecture/note-writes.md)；指名版本的存檔也走一句 SQL 的快路徑，migration 316）。
  否則先找「寫的人說他從哪份文字開始」（`base_markdown`），再找被取代的文字，以文字雜湊找同一則筆記同一代最新的那個版本（`parent_by = 'hash'`）；
  都不是版本（例如存在兩個頭合起來的檢視上）就接這則筆記最新的版本、從它的文字換算（`latest`）。這台上這則筆記還沒有任何版本（收到時沒帶歷史的筆記、標籤第一次寫描述）時，
  這一版和 `created` 一樣是重播的起點，不寫修改、也不算漏記。
- **換算是純函式**：`deriveBodyEditOps`（`blockAnchors/changes.ts` 的 `deriveChangeSet(…, { joinNear: false })`，相隔幾個字的兩處不合成一處，沒改的字不換身分）；從空白開始直接記成一筆插入。
- **沒動的（第 1 批當時）**：合併規則與結果、修改包、快照、資料形狀（`syncClasses.json` 登記為 `separate`、第 3 批起跟著版本帶，見下一節）。永久刪除靠外鍵連鎖（`note_versions` → `note_body_edits`），不另寫清理。
- **影子模式**（第 2 步第 1、2 批，2026-12-24，migration 322）：背景逐列驗這張表；存檔合併了兩份文字時，`updateNode` 多呼叫一句 `noteSaveMerge`（`services/bodyShadow`），背景用 `services/noteMerge` 的段落合併再算一次比對、只記計數與雜湊。永遠不改存檔結果。記錄那一句自己的錯誤（含等鎖超過 200 毫秒）留在函式裡、存檔照常；語句被取消（逾時、關機）或斷線時，它和存檔裡任何一句一樣會讓存檔失敗。
  第 3 批（migration 323）：兩個頭的檢視也算。`refreshShownBodies` 多呼叫一句 `noteViewMerge`，同樣只記、不能讓收包失敗。

## 內文的修改紀錄：第 3 批跟著版本帶（2026-12-20，資料形狀 40；Eg-walker 第 1 步）

- **做什麼**：一個內文版本在快照的歷史層與修改包的 `history` 裡多一個可有可無的欄位 `edit`（`parents`、`by`、`source`、`lands`、`ops`），就是它那一列 `note_body_edits`。
  沒有自己的標籤、數字、migration：版本到了修改就到了，補送也跟著歷史數字。程式在 `spine/historyLayer.ts`（THE EDITS、`editFits`、`storeEdits`）；
  套修改與檢查形狀的純函式搬到 `spine/bodyEditOps.ts`（`spine/` 不能引用 `services/`）。
- **收件檢查**：形狀不對（多餘欄位、不是內文版本、種類不是 `updated`／`restored`／`set_aside`、根據的不是一個版本編號、修改重疊或插入不完整的代理對）整包拒收（`*_history_shape`）。
  這台握有根據版本的全文時，修改必須套得上，位置不能切開代理對，`exact` 的套完必須等於版本的全文雜湊。驗不過只捨棄那一列修改並記錄筆數，版本全文與其他修改照收。
  這台已有同一個版本的修改、送來的不一樣：`*_history_clash`（409）。已有版本但沒有修改的，補上。
- **根據的版本不在這台時**，先存修改。收到根據版本時，在同一筆交易中先重驗以它為根據的修改，再處理新收到的修改。這樣即使中繼裝置送來套不上的修改，後面的包也能繼續收，日後還可補回正確修改。
- **不在裡面的**：修改不進版本的摘要（`note_version_digest`），所以兩台「歷史相同」的比對不看修改；合併規則與結果沒動。
- **測試**：`bundleHistory.integration.test.ts` 的「a text version carries how it was made」五條，加上原本的性質測試多比每台的修改集合並逐列重播。
- **「內文都在這台裝置上」的標記**（離線搜尋提示用，2026-11-18）：`sync_state.bodies_downloaded`。`downloadBodiesForOffline` 把每一頁都要完才設；完整 bootstrap 設；精簡 bootstrap 只有在留下比之前更多沒有內文的筆記時才收回（每日閒置的精簡更新若沒有新的就不動）。離線搜尋看它決定要不要說「可能不完整」，不再逐列猜。測試 `bodiesDownloadedMark.test.ts`。

## 讀取連線狀態與斷線重載保護（2026-12-19）

- 啟動與重連因版本暫停時仍讓寫入排隊；`heldForUpdate` 只記這次暫停的原因（僅用於讀取狀態判斷；其餘寫入排隊仍看 `online`）。無法連線或收到斷線事件時清除此原因，不能拿常駐的新版提示判斷網路。「有新版」的手動更新在保存前後各確認一次連線，斷線就回 `offline`、畫面說是沒有網路，確定要重載才記下已處理的版本；開機卡住與離線副本沒回應的「重新載入」本身就是補救，斷線也照樣重載（`reloadForNewVersion` 不帶 `newBuild`）。

## 自己剛存的通知併成一次（2026-12-24，#3281）

- **原因**：每次存檔的事件經即時通知回到同一頁，事件清單、收件匣、同步、開著的白板整輪重抓一次。
- **只在一處決定**：`lib/ownWrites.ts` 記哪些事件位置是本頁的「安靜寫入」（內文存檔、白板布局、手寫／畫記屬性：畫面已經有結果、一次一個事件）；
  `lib/liveInvalidation.ts` 收到通知時問它。上一個通知之後的**每一個**事件 id 都是本頁的安靜寫入，才延後：停筆 4 秒後（一直在存就最多 20 秒）
  把所有 `changed` 登記重抓一次。任何一個 id 認不出來（別台裝置、別的分頁、伺服器另外產生的事件）就照舊立刻重抓。
  判斷「是」只會讓重抓變晚，不會取消，所以判錯也不漏。「已存」的判斷沒有動。
- **代價**：別的畫面上由自己存檔推導出的東西（反向連結、查詢區塊、歷史清單）晚幾秒。
- **同步不再多問一次**：差量回應的 `last_event_id` 已到 `head_event_id`，且請求送出後沒有人再呼叫 `sync()`，就不用再問一次空的。
- **沒動的**：`effects`（背景工作狀態）通知讀收件匣、版本清單跟著 `updated_at` 重讀，仍是每次打字存檔一次。
- 測試：`packages/frontend/src/test/ownSaveEchoes.test.ts`。

## 段落合併，已打開（2026-12-27）

- 存檔合併與兩個頭的檢視都經 `services/noteMerge/`；呼叫者不知道用了哪一種演算法。開關在 `services/noteMerge/switches.ts`，都是開的。
- 合併規則 10 起，段落合併答不出來就整篇列成一個衝突，不再退回逐行。只問其中幾段時，合出來的字若會讓一段出現兩次、或少掉兩邊都還有的一段，也改成整篇一個衝突（`lineCheck.ts` 的 `tearsAParagraph`）；存檔、檢視、復原與「另一版」都從這一個入口拿答案。
- 合併規則 11（資料形狀 51）：同樣的字有好幾份、兩邊各改一份時兩邊都留。「至少顯示幾份」只有 `noteMerge/check.ts` 的 `fewestShown` 一條（段落、搬移時的詞、撕裂檢查共用），上一條的「少掉兩邊都還有的一段」以它為準。
  它只數份數，看不出兩邊拿走的是不是同一份，所以兩邊改同一份時這道保底比實際寬；那時靠組合本身只問那一份（`noteMergeRepeated.property.test.ts`）。
- 打開時檢視用合併規則第 6 版（段落合併＋一邊的搬移），資料形狀 45；和「放棄收舊版本的裝置也收合併要讀的版本」同一次升。換回逐行是第 7 版加關存檔開關，見[第 3 步計畫](../architecture/proposals/eg-walker-step3-2026-12-24.md)第 6 節。
- 合併負責人決定打開。它還會藏掉修改：很亂的資料每 59,526 組有幾十組（逐行是上千組），不是 0；擁有者的條件是不藏掉任何修改，這一點還沒做到（[量測](../research/paragraph-merge-rule6-2026-12-27.md)）。
- 伺服器的文字和寫的人的底稿不同時，那次寫入在修改紀錄記 `lands = 'merged'`（寫的人整篇勝出也算）：存檔和兩個頭兩邊看到同一件事。三個以上的頭在共同版本之後又共享版本時不合併。
- 合併規則到過第 5 版的建置啟動時重算已存的檢視（`recomputeShownViews`，不寫版本與事件）。影子報告的「乙」是 `services/noteMerge` 打開時的答案。


## 修改紀錄記合併的兩個父版本（2026-12-24；Eg-walker 第 3 步之後）

`note_body_edits.parent_keys` 第一個照舊是修改內容的底稿；後面幾個是**做出這一版的存檔結束掉的版本**（合併或衝突檢視上的存檔、沒有衝突的伺服器合併、保留顯示版本）。
版面只有 `spine/bodyParents.ts` 知道；要共同版本就問 `services/bodyLineage.ts` 的 `mergeByHistory`，不要自己讀 `parent_keys`。
傳輸時 `edit` 不變，後面幾個放在每頁的 `seenParents`（舊版忽略），不換資料形狀、沒有 migration。規則與缺口：
[eg-walker-step3 提案 §4.1](../architecture/proposals/eg-walker-step3-2026-12-24.md)。

**兩個版本的共同版本（比較與選擇用，2026-12-25）**：只用能證明的：兩邊寫入記的同一段字，或沿所有父版本找到的共同版本（`services/shownBody.ts` `bodyBasesOf`）。
不猜「寫的人最後收到什麼」：比共同版本新的底稿會把只有一邊有的字當成被刪掉。存下的字也帶著沒結束掉那版獨有的段落時，紀錄照記，
但明白標成不完整（`spine/bodyParents.ts` `INCOMPLETE_HOLD`）：只有比較與選擇信它（`mergeByHistory` 的 `partialHolds`），畫面合併不信。
查不出來時兩版的字都留。
選擇（保留、改用、都留）一定留下一筆紀錄，寫明它結束了哪些版本，**選的就是目前這版、一個字都沒改時也一樣**（2026-12-27）。少了它，
共同版本會找到選擇之前，把人選回來的段落讀成「沒有人要的」，之後不通知就離開畫面。

**選項寫出的字（2026-12-25）**：任何一個選項的結果裡，同一段出現的次數不多於它在任一版本裡最多的次數；任何一個選項丟掉的段落與屬性區塊的行，
列在那個選項的說明裡。兩條都在 `services/paragraphUnion.ts`（`withoutRepeats`、`leftOut`），由 `noteConflictRandom.integration.test.ts` 守。
開頭屬性區塊逐鍵合併、一直放最上面，不當段落。

## 選好版本後屬性跟著內文（2026-12-25）

- 唯一入口 `services/bodyAttributeHeads.ts` 的 `attributesFollowText`：自己讀筆記顯示的內文；不是人、讀不到內文時不做任何事。
- 由內文算出＝這個屬性**每一個版本**的戳記來源都是 `TEXT_ATTRIBUTE_SOURCES`（`spine/attributeSource.ts`；SQL 那一份是 `sync_attribute_source_from_text`，
  對照測試在 `stampedAttributeSources.integration.test.ts`）。手動設的、沒有來源的舊戳記、不認得的來源，都不算，也就不會被改。
- 比較畫面選任何一個版本：所有由內文算出的屬性都等於**最後存進去的**內文給的值，內文沒有那個欄位就移除。
  保留的內文有、筆記上沒有的屬性：從沒建立過、或最後一次移除來自內文（移除標記的來源是文字來源），照內文寫回；人手動移除的、移除標記沒說來源的，不寫回。
- 移除的標記和寫值用同一個欄位、同一套來源：寫的人在交易設定 `onden.removal_source` 說出來（`storeAttributeState` 是唯一設它的地方；沒說的路徑就沒有來源，例如復原事件把屬性刪掉，之後按「保留現在這版」不會寫回）。
- 比較畫面的「保留現在這版」是選一個版本，不是重新設值：重寫出的標記帶贏家那個版本的來源。但還留著的版本裡，有給同一個值而不是內文算出的（手動設的、沒說來源的），
  就寫那一個的來源：這個值仍算人設的，之後的內文和「保留現在這版」都不會改掉它。來源寫在建立標記（`*`）上的版本也照算（`writeSources`）。
  收到別台值的那一台，屬性列自己的 `source` 欄由收到的寫入決定（`spine/stampedMerge/dbAttributeSource.ts`）；「保留現在這版」不看它。
  存檔結束版本時只處理仍有兩個版本的屬性；平常的存檔刪掉一行，屬性照舊留著。
- 每個版本的值都等於內文給的值就不重寫：值相同不是衝突、不擋寫入，重寫反而會和別台後來的修改撞成衝突。
- 戳記記來源（`meta.source`，migration 337）的規則：**寫入的值、型別、可繼承或來源有任何一個變了，就是一次新的寫入**；舊戳記的 `meta` 不改。
- 兩台各改而內文自己合好時（一台寫開頭屬性區、一台寫行內；開頭的多行清單兩台各加一項），由內文算的屬性還有兩個版本，
  清單會列出「保留後是…」，屬性面板在那之前顯示較晚寫入的值。
