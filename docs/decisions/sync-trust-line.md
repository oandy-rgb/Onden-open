# 同步的信任界線：收到的一律檢查；不被信任的電腦只當工作階段；不防「已接納的節點說謊」

> 狀態：現行（最後確認 2026-12-12）
> 主題：共編（以 [coediting-phase-2.md](coediting-phase-2.md) 為準）
> 涵蓋：packages/backend/src/spine/stampedImport.ts, packages/backend/src/services/stampedSnapshot.ts
> 驗證：packages/backend/src/test/bundleReceivedChecks.integration.test.ts#a paragraph row's key that is not a uuid, a two-column key in one part, a field's write that is a tombstone: bundle_malformed, nothing written；packages/backend/src/test/participantSessions.integration.test.ts#take the workspace away: the export, the backup, the snapshot, a fresh-confirmation ticket

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-11-17（業主決定：「好」） |
| 實作狀態 | **部分實作**（第一層逐個入口在補，見備註；第二層的後端核心已合併；第三層是明確不做） |

## 決定

> （2026-12-08 起以 [coediting-phase-2.md](coediting-phase-2.md) 為準：第 3 題：手機連不到時，訪客把修改包丟進擁有者的雲端硬碟信箱，由手機之後收、合併。下面第 2、3 層的「不被信任的電腦拿不到快照與修改包」「交換修改包的都是自己的裝置」沒有涵蓋這條入口。）

節點之間的同步分三層看，各層做法不同：

1. **第一層——收到的東西一律先檢查（要做足）。** 快照、修改包、以及來源自己報的任何清單（例如還原過的伺服器報的舊編號），進資料庫之前檢查格式、範圍、數量上限、前後一致，並且和實際送來的內容對得上。不合就整份拒收，什麼都不寫。假設的對象是**壞掉**的節點（還原錯的備份、有錯的舊版、損毀的檔案），不是惡意的；但檢查的寫法不依賴「對方是善意的」。
2. **第二層——每個參與者只能做它被允許的事（要做足）。** 不被信任的電腦**永遠不會成為節點**：它只能是臨時工作階段，走受空間限制的入口，拿不到快照與修改包。
3. **第三層——已被接納的完整節點故意說謊（明確不做）。** 不做逐筆簽章、不做金鑰管理、不做共識節點、不偵測「對不同節點說不同的話」。會互相交換修改包的節點都是同一個人自己的裝置。

裝置遺失或被偷：從接納名單移除那一台。被控制的裝置在移除之前弄亂的資料，靠備份與歷史救回。

## 為什麼

- 能讓一台完整節點說謊的人，已經完全控制那台裝置（已解鎖、已登入），或騙過本人親手接納它；他本來就能直接讀寫所有筆記。防住「說謊」幾乎沒有多擋到什麼。
- 做得到第三層的產品（Anytype 的 any-sync：每筆修改簽章、修改用內容雜湊串成圖、權限由共識節點排序、全部加密）前提是伺服器不可信且多人協作，代價是復原金鑰、多種伺服器、伺服器端不能讀內容。Onden 的搜尋、發布網站、AI 都在伺服器上讀明文，伺服器是使用者自己的。
- 即使做了簽章，一台有寫入權的裝置寫入「內容合法但惡意」的修改（例如清空筆記），任何系統都分不出是不是本人。
- 壞掉的節點比惡意的常見，而且一台壞掉會把錯誤傳給每一台：所以第一層不能省。

## 例外／之後要重看的時候

- 如果開放**別人的伺服器**作為對等節點互相同步（不是訪客、不是工作階段），這條線要重畫，那時才需要第三層。
- 2026-11-19 業主另外決定了「幾個人各有伺服器、共用幾個空間」的做法（[共用空間的主場](shared-space-home.md)，尚未實作）：別人的伺服器是**成員**，不是對等節點——它只和那個空間的主場交換，主場把它送來的每一筆都當成不可信的來檢查（第一層），並用當下的權限判斷（第二層）；仍然不做第三層。所以那個做法不需要重畫這條線；要讓成員的伺服器之間直接交換時才需要。
- **分段收修改包時「不合就整份拒收，什麼都不寫」的放寬（業主 2026-11-24 同意：「按建議」，note-91 轉達；PR #1987）。** 大的修改包分成幾段收（每段自己的交易，不讓寫入被鎖住幾十秒）。寫第一段之前，每一段先試跑一次並回滾，查得到的拒收仍然是整份不寫。只有真的寫到後面才會出現的拒收，可以留下前面**各自通過全部檢查**的段，條件是四項都成立而且各有測試：留下的狀態等於收完一個合法的較小的包；`have` 不推進，同一包再送不會越收越多；使用者被明白告知這次沒有收完與下一步；這台自己的寫入與之後別的包不被卡住的包擋住。還會留下前面的段的情形要列舉在 `spine/stampedMerge/README.md`。一次收完的小包與快照不變：仍然整份不寫。
- 可以之後做、不需要金鑰的一小塊：事件紀錄用雜湊串起來，讓損毀或被改過的歷史能被發現。現在不排。

## 審查怎麼用這份文件

- 每個新的同步入口，審查逐項問：「來源那一端可以在這個欄位放什麼？放了之後這台會記下什麼、之後又會把什麼傳給別台？」
- 來源自己報的數字（「我有到第幾號」）不得高於它實際送來的。
- 節點編號只接受產生時的形式；不得和內部保留字相同。
- 每一種拒絕都要有測試；拒絕之後資料庫沒有變。
- 安全邊界的批次（工作階段、通道、配對、憑證、決定什麼能離開這一台的程式）用較強的模型寫（業主 2026-11-17）。

## 相關檔案與狀態備註

- 第一層，修改包補到合併底稿時（2026-12-19）。整包與分段接收沿用相同的內容檢查與筆記關聯。只有本工作區仍持有、且目前版本指名該底稿的筆記才會重新判斷。若版本沒有共同底稿，仍保留待判斷狀態。收到底稿不代表收到新編輯，重算不會增加版本、同步標記或領域事件。見 `noteConflictsShown.integration.test.ts`。
- 第一層：`packages/backend/src/spine/stampedImport.ts`（快照與修改包的入口）。PR #1801（2026-11-17）起：節點編號只收產生時的形式（`isNodeId`；快照的來源與舊編號、修改包的 `sender` 與 `upTo`／`base` 的來源），還原過的來源報的舊編號最多 32 個、每一頁都要和開頭報的相同，舊編號的標記不得超過它報的號碼（`join_stamp_beyond_former`）；每一種拒絕在 `nodeRenewal.integration.test.ts` 有測試。PR #1853（2026-11-18）起：修改包裡的列（`kind: "row"`）一定帶著值與每個單位的文字，兩者都是物件；寄件那一台不握有的列只以它的標記送（`kind: "tombstone"`），收件檢查只對這一種形式不查值——「沒有值」是包裡明確的形式，不是從缺少的欄位推出來的（`checkBundleShape`；`bundleReceivedChecks`「a row item of … without values」三張表各一則）。錨點、段落列、錨點單位的值另有收件檢查（`dbUnits.ts` `check`），列的工作區必須是它筆記的（migration 215 `sync_rows_in_their_notes_workspace`）。PR「fix/merge-space-follows-parent」（2026-11-19）起：修改包的標頭多一個 `holds`（寄件那台在切點握有的，標記不得超過它），`upTo` 不得超過 `holds`；COMMIT 時才檢查的錯誤在收件時提前跑，不合是有代碼的拒收（`bundle_malformed`／`bundle_unique_clash`），不是資料庫的原始錯誤。傳輸提案第 1 批（2026-11-22，PR「fix/merge-core-before-transport-1」）起：**每一張帶走的表**都有收件檢查，同一個機制（`dbUnits.ts` `RowSource.check`，型別上必填）：每個值——贏家與每一個頭——是它的欄位放得下的（型別、NOT NULL、表自己只讀那個欄位的 CHECK，從資料庫目錄讀），新建的列帶來的值等於單位文字；檢查只能和誠實的節點握得住的一樣寬，所以資料庫沒擋的寫入端上限（標題、內文長度、排序鍵）不查，那會讓舊資料的每一包永遠被拒（PR #1940 第 1 輪第 2 點）；之前只有錨點那三張表，別的表的頭完全沒查（`bundleReceivedChecks`「a received value of any carried table」）。
- 第一層，加密空間的位置（2026-12-03，加密個人空間預留提案批 A，issue #2342，資料形狀 14）：快照、修改包、快照串流第一行與備份 manifest 都說「裡面有哪些加密空間」（外層 `sealing`，今天只准 `{}`）；空間的 `sealing` 只准 `none` 而且只能由建立那一筆寫入帶；值寫成信封形狀一律拒收。每一種拒收只看那一份、那一筆寫入，不看這台已經收過什麼，拒收後什麼都不寫（`packages/backend/src/spine/spaceSealing.ts`；`spaceSealing.integration.test.ts`）。在這之前，快照列的值放一個物件進文字欄會被當成那段 JSON 的明文收下。
- 第一層，舊版本與基底的內容（2026-12-15，歷史同步第 3、4 批，PR #1988、#2327）：
  - **內容要跟著來**：收到的版本用雜湊指它的內容，但 `blobs` 是整台伺服器共用的一張表（不分工作區、不分筆記），所以「這台有那段字」不代表那段字是這則筆記的。一個版本只有在下面兩種情況才存，否則整份拒收（`bundle_history_shape`／`join_history_shape`）：
    - 它的內容是同一次傳送帶來的：修改包的任一頁（分段收時寫在收件匣的標頭），或快照歷史部分的任一頁 `blobs`（`sync_join.history_brought`，migration 313）；
    - 這台本來就把那段內容算在同一則筆記上：同一則筆記同一單位已有這段內容的版本、`note_base_links`，或同一則筆記的手寫 manifest。
    誠實的送出端每個版本都帶內容（`readHistoryItems`、`readBundleHistory`），所以這條不會擋到誠實的傳送。修改包在寫任何一列之前就查（`checkBundleAgainstNode` → `assertContentCameWithIt`），存版本時再查一次（`storeVersions`）。規則與理由在 `spine/historyLayer.ts` CONTENT CAME WITH IT。
    快照分頁之間若清理掉已收過的手寫清單，依這次加入記下的筆記編號與清單雜湊回報 `join_history_content_gone`，可重送原頁。這份記錄只決定拒收的原因，不能用來接受缺少內容的版本。
  - **基底要有來歷才送**：頭的 `meta.base` 是寫的那台自己填的；這台只把和那則筆記有來歷的字當基底送出（`spine/historyLayer.ts` TIED TO ITS NOTE）。
  - **長度**：舊版本與基底的內文不受一則筆記的長度限制（合起來的字、編輯器送的基底、上限之前的筆記都可能更長，誠實的節點握得住），只受每段內容的上限 `MAX_HISTORY_VALUE_CHARS`。
  - 測試：`bundleHistory`「each check」與「a version whose content is a text this node holds for someone else」（一次收、分段收）、`snapshotHistory`「a page that breaks a rule」、`bodyShownView`「a head whose base names an unrelated text」。
  自己的裝置之間的交換第 2 批（2026-11-22，migration 222）起：快照的來源可以握有別台的修改，第一行與每一頁帶「來源握有的其他來源」（`brought`：每個標籤、每個來源握有到第幾號，最多 32 個來源，和舊編號同一個上限）；握有到 0 的不列，一筆都沒握有的來源整個不出現，
  每一頁要和第一行相同、節點編號只收小寫、不得含來源自己、舊編號或 genesis（含這台自己：`join_origin_is_this_node`）、舊的「每個來源一個數字」形狀不被讀成標籤（`join_bad_brought`、`join_wrong_brought`），帶來的來源的標記不得超過它那個標籤報的號碼（`join_stamp_beyond_brought`），
  來源自己的標記不得超過切點（`join_stamp_beyond_cut`）；來源那一端在讀之前先確認自己擔保得了握有的每一個標記（`snapshot_foreign_origin`、`snapshot_source_unsettled`、`snapshot_source_joining`、`snapshot_too_many_origins`；2026-12-14 起也查一筆寫入〔同一個來源與序號〕的標記與頭說的是同一個時鐘、作者與裝置，說兩種的回 `snapshot_stamp_conflict`，和加入最後一步的 `join_stamp_conflict` 同一條規則 `spine/stamps.ts` `STAMP_NUMBER_CLASH_SQL`）；收件匣裡還有一包沒收完時先回 `peer_busy`（分段收的中途，標記已收、`have` 還沒推進），收完或放棄後照常。收過一包「對這台的讀者扣住某筆寫入（讀者不在那個空間），又帶了同一來源同一標籤之後的寫入」的節點，握有的標記本來就超過 `have`：在那筆寫入送到之前，它一樣以 `snapshot_source_unsettled` 拒絕當來源，一次收完與分段收相同（`stampedInbox.integration.test.ts` 的種子 1178496157）。自己的裝置之間的交換在第一階段不會送出這種包：工作區有業主讀不到的列就整個拒絕交換（`services/peerExchange.ts` 的 A1）。
  `have` 與包頭的 `base`／`upTo`／`holds` 改成每個標籤一個，舊形狀以 `bundle_have_per_origin` 拒收。每一種拒絕在 `snapshotBrought.integration.test.ts` 有測試，拒絕後資料庫沒有變。
  同步 4a 批（2026-11-22）起：收下的列寫完之後、同一個交易裡，由 `spine/receivedDerivation.ts` 這個插槽（`services/receivedDerivation.ts` 填）算出衍生資料（連結、段落列的顯示欄位、永久刪除的清理、空間與 slug、型別、網站重建、成員 epoch），它不寫任何單位；插槽是空的就整包拒收（`bundle_no_derivation`），所以收包永遠不會只寫了列、沒有衍生。
  同步 4b 收尾（migration 250–251，資料形狀 13）起：`meta` 多一個鍵 `base`（內文寫入的基底，收的那台記成事件的 `base_hash`），門口只收小寫十六進位的 SHA-256 或 `null`（`stampedImport.ts` `isMeta`，`utils.ts` `isSha256Hex`）；屬性列的來源 `import`（匯入的身分）只收 `_import_` 開頭的鍵（`dbUnits.ts` `checkAttribute`）。兩者都在 `stampedBundle.integration`、`bundleReceivedChecks.integration` 有拒收的測試。
  資料形狀 43 起：內文寫入的 `meta.tag_rewrite`（這次存檔只是跟著標籤改名改寫，不是誰確認過內文）門口只收 `true`（`stampedImport.ts` `isMeta`），不帶任何身分；收的那台記成事件的 `tag_rewrite`。它只能讓技能更少被提供。`tagFollowTwoNodes.integration.test.ts` 有拒收的測試。
  issue #2019（2026-11-24）起曾有 `meta.resent`（握有者再送一列的 `*`，資料形狀 9）；永久刪除重做第 3 批（migration 262，資料形狀 17）拿掉再送：同一個 id 重建是新的一代，沒有任何一台再送上一代的列，門口改成**一律拒收** `resent`（`stampedImport.ts` `isMeta`；包 `bundle_malformed`、快照 `join_stamp_shape`）。
  同一批起每個標記帶它寫在哪一代（`gen`；掛在兩則筆記上的列另帶 `gen_other`）：門口只查形式，`gen` 是至少 1 的整數、`gen_other` 只在掛在兩則筆記上的列是至少 1 的整數、其他列是 null（`stampedImport.ts` `genProblem`，快照與包共用；`bundle_data_shape`／`join_stamp_shape`）；比這台知道的代還新的不拒收（照提案第 2.2 節存下、等）。拒收的測試：`stampGenerationsDoor.test.ts`。
  永久刪除重做第 4 批第一步（migration 264，資料形狀 18）起：標記上「留著的值」（`kept`）門口只收在可以留值的地方（`stampedImport.ts` `keptProblem`，快照與包同一套）：自己一列的（筆記、空間、人…）每個欄位、跟著筆記走的表、外鍵清空的欄位；JSON 欄位的鍵一律不收（不論是哪一種列的）。規則只有一處（`dbUnits.ts` `mayKeepValue`），資料庫的 CHECK（`sync_stamp_may_keep_value`）是同一條，`stampedBundleSources.integration` 對每一個帶走的標籤（含 JSON 鍵）逐一比對，另有寫死的代表案例與負向對照。其他地方帶值是有代碼的拒收（`bundle_malformed`／`join_stamp_shape`），不是資料庫的 23514。
  永久刪除重做第 5 批（migration 265，資料形狀 19）起：指向別列的欄位（筆記的父層、段落行的任務等七欄）不設外鍵、照寫的值存，所以標記旁不再留被清空的 id；上一段「外鍵清空的欄位」那一類拿掉：門口（`stampedImport.ts` `keptProblem`）只准自己一列的與跟著筆記走的表留值，其他一律拒收（包 `bundle_malformed`、快照 `join_stamp_shape`）；規則仍只在 `dbUnits.ts` `mayKeepValue` 一處，migration 265 重寫的 `sync_stamp_may_keep_value` 是同一條（`stampedBundleSources.integration` 比對）。
  永久刪除重做第 3 批之一（migration 260，資料形狀 16）起：每個標記與頭帶 `parts`（那筆寫入一共留下幾個標記）。門口查三件事，快照與修改包同一套（`stampParts.ts` `partsProblem`）：不是創世的寫入一定帶 1 到 2147483647 的整數、創世不帶；同一份包裡同一個（來源, 序號）每處的數字相同；包裡這筆寫入的單位不多於它說的（只複製建立的欄位標記不算單位，但要那列的 `*` 在同一份包裡才認得出來，所以快照的一頁不在「不在表裡的列」的標記中間結束：`stampedSnapshot.ts` `readStampedPages`；之前頁剛好在 `*` 之後結束時，誠實的快照被拒，issue #2591，`snapshotBrought.integration` P7）。另外查這台已經存的（`storedPartsClash`）：同一個（來源, 序號）這台已經存了不同的數字（另一包、快照的前一頁、別的單位），就是同一筆寫入兩種內容（`bundle_stamp_clash`，快照 `join_stamp_conflict`）。這一條看這台已經收過什麼：誠實的節點對一筆寫入只說一個數字，所以兩台收到同樣的包、順序不同，結果仍然一樣；只有說了兩種數字的包，先到的被收、後到的被拒。寄件那台不握有的列改名 `kind: "life"`，帶 `shredded_key`（今天一律 `null`，見上一段加密空間的位置）。每一種拒絕各一則測試，拒絕後資料庫沒有變（`stampParts.test.ts`、`bundleReceivedChecks.integration`、`stampParts.integration`）。
  版本歷史第 3 批（2026-11-23，migration 312，PR #1988，資料形狀 38）起：快照在筆記之後帶「歷史部分」（`packages/backend/src/spine/historyLayer.ts`：先是內容、依雜湊，再是版本與它們的傳送位置）。收件檢查和筆記同一套原則，整頁先查完再寫：只准格式裡有的欄位；內容的 sha256 必須等於它說的雜湊、不超過大小上限，手寫的塊組回來的整份值必須等於清單的雜湊、清單先加總大小（`join_history_hash`、`join_history_shape`）；版本的每一欄是它的種類、時間是合法的時間、時鐘不超前上限、鍵就是它本身算出來的鍵（`s:` 指到它的一個傳送位置，`g:`／`b:` 重算），傳送位置只能是快照擔保的來源而且不超過它握有的、作者是這個工作區的人或這台已經沒有的人、筆記要有版本清單（`join_history_shape`）；指到這台從沒有過的筆記（`join_history_unknown_note`）；這台已經有的版本帶著不同的身分（`join_history_clash`）；頁不照順序（`join_history_order`）；全部到齊後的摘要和來源的不同（`join_history_digest_mismatch`）。筆記已經到了，所以這些拒絕不撤回筆記，回應說明舊版本為什麼沒到。歷史部分還在到的那台不能當快照來源（`snapshot_source_history_incomplete`）。沒有舊版本的那台（299 之前加入的、或不再等的）也不能（`snapshot_source_history_missing`，業主 2026-11-23 的決定：不能帶出不完整的歷史）；它補收時只收同一台來源做的檔案（`join_history_other_source`）、不比當初的檔案舊（`join_history_other_file`），筆記頁不讀；歷史頁的標頭與位置的擔保用那個檔的切點（`sync_join.history_from`），這台沒有的筆記的版本算作略過、不寫。每一種拒絕在 `snapshotHistory.integration.test.ts` 有測試，拒絕後資料庫的每一列都沒有變。每一張歷史頁和筆記頁一樣帶 `sealing`（只從 `spaceSealing.ts` `sealedSpacesOf` 取），沒帶或格式錯是 `join_bad_page`、有加密空間是 `join_sealed_space`（`stampedImport.ts` `checkPageHeader`，兩種頁同一處）；版本的標題寫成信封是 `join_sealed_value`（`spaceSealing.ts` `sealedVersionProblem`）。讀者讀不到的筆記不進歷史部分：朋友私人空間裡有內文與手寫版本的筆記，檔案裡沒有它的任何一項（負向對照：拿掉範圍條件就紅）。
- 第二層：臨時工作階段的後端核心 `packages/backend/src/services/participantSessions.ts`（PR #1800，2026-11-17 合併）。「工作階段的任何東西不離開這一台」（PR #1856）現在檢查的：
  工作階段的 `actors` 與 `space_members` 列、它們的標記與墓碑不進快照、修改包與摘要（`snapshotTables.ts` `stampMayLeaveSql`；兩節點測試 `sessionsStayOnTheirNode.integration.test.ts`）；
  判斷所靠的工作階段 `actors` 列，在它的工作區還在時，**資料庫**拒絕刪除與改 id、工作區、種類（migration 217 的觸發器；`sessionActorKept.integration.test.ts`），`removeActor` 也拒絕；
  會被帶走的「誰做的」欄位對工作階段記 null（`spine/authority.ts` `carriedActorId`；欄位清單從資料庫目錄讀、每個寫入點從程式碼找，`carriedActorColumns.integration.test.ts`）；
  工作階段寫入時自稱的裝置（`X-Onden-Device-Id`、存檔的 `body_change.device`）不記下（`recordedDeviceId`）；
  走訪（`sessionsStayOnTheirNodeWrites.integration.test.ts`）：工作階段拿自己的憑證、帶著另一台的裝置 id 把寫入掃描的每一條路由打一次；
  它沒被拒絕（401／403／404）的每一類寫入（路由的前兩段）至少一條成功，否則測試紅，只有那一類全都是掃描已知「測試裡不可能成功」（`NO_POSITIVE`，各有理由）的例外；
  然後快照（頁與摘要）與修改包裡找不到它的 actor id（標記的 `author` 除外，照標記的形狀拿掉）、`participant_sessions` 的 id、憑證、憑證雜湊與它自稱的裝置 id。
  工作階段**不得做不可復原的事**（PR #1856 第 3 輪）：永久刪除、清空垃圾桶、刪掉沒有反向操作的東西（檢視、連結、指標）、清除 AI 對話，一律 403，其他人照舊；
  機制是授權種類 `{ kind: "irreversible", of }`／`assertUndoableBy`，「有沒有反向操作」照 `restoreContract.ts` `restoreBlockedReason`；走訪另外從它成功的寫入導出「沒有一個是不可復原的刪除」。
  逐類的表在[第二批提案](../architecture/proposals/sessions-reads-own-2026-11-17.md)第 2d 節。它也不能領取邀請，改成員、空間成員、擁有者、token、另一個工作階段的路由都是 403。
  它**不讓這台伺服器對外抓任何東西**（書籤、訂閱源、文章全文：`assertMayReachOut`，在抓之前；會抓的每一條路由也先檢查自己的權限再抓，所有人都一樣；`sessionNoOutboundFetch.integration.test.ts`）。
  這不是「每一種寫入都證明過」：走訪只走一個世界、一次，每條路由一個請求；寫入的內容不在掃描清單的不會被走到。
  **還沒檢查的**：標記的 `author` 照原樣帶真的 id（是內容雜湊的一部分）；（已刪除的舊分散式同步橋接不再算在內）；值是一個變數物件的查詢產生器寫入（例如 `.set(columns)`），寫入點掃描讀不到。
- 接納名單的移除畫面（傳輸第 10 批，2026-12-07，當時開關預設關；2026-12-19 起預設開，見 [deploy.md](../agents/deploy.md)「環境」）：伺服器網頁的設定 › 我的裝置 › 「移除…」（`services/peerAdmission.ts` `removeMyDevice`，只有工作區擁有者）。移除寫 `revoked_at`、把憑證雜湊換成沒人握有的值，並把那台在 `sync_origins` 的列改成 `'revoked'`（`spine/stampedImport.ts` `revokeSyncNode`：`applyChangeBundle` 只收 `'snapshot'`／`'admitted'`，所以不論從哪條路送來的包都被拒）；在工作區的事件鎖下做，和收包互斥（第 9 批收尾起交換的推走分段收包：中心在放頁之前與「計畫寫完、接受這一包」的交易裡各查一次那台的紀錄，同一把事件鎖；移除在接受之前提交就整包拒絕、什麼都不收，在接受之後提交，接受了的那一包照樣收完，證明：`peerExchange.integration`「a device removed while its pages wait」）。同一個編號不會再被接納（`admitSyncNode` 不把 `'revoked'` 改回來），找回的裝置要清空、換新編號重新加入。證明：`peerExchange.integration`「removing a device」「a removed device joins again as a new node」。移除前那台已經送進來的寫入照舊留著。
- 接納一台裝置（傳輸第 8 批，2026-11-28，當時開關 `ONDEN_PEER_TRANSPORT` 預設關；2026-12-19 起預設開，只有 `0`／`off` 才關）：`services/peerAdmission.ts`。裝置的憑證解析成 `PeerCtx`，**不是**操作者：在 `/api/peer/` 以外一律 401，任何讀 `actor` 的路由都收不下它（`peerPairing.integration`「the route matrix」對每一條掛上的路由各打一次）。
  只有業主在登入的頁面上、再輸入一次密碼（`admit_node`）才接納；QR 只帶請求編號，領憑證要裝置自己的祕密 `S`；請求 10 分鐘到期；每一種拒絕之後資料庫沒有變（同一個測試檔）。加入前中心查 A6 與 A1（`peer_assumption_tables`、`peer_assumption_scope`）。
- 加入只收空的資料庫，「空」的判斷不為了 app 自己產生的東西放寬（2026-12-05，`fix/join-fresh-desktop`）：伺服器分不出第一次打開自動建的日記和人自己建的，所以改成「等著加入的時候什麼都不自動產生」——提供加入的那一層登記自己（`services/joinOffers.ts` `offerJoinHere`，`services/stampedJoin.ts` 的 readiness 回 `waiting`），`GET /api/snapshot/readiness` 回 `waiting`，前端與瀏覽器殼看它決定要不要自動建日記、記「這次更新」、做範例筆記。人寫過的任何一筆（日記裡一個字、自己改的設定）仍然 `join_not_empty`（`joinWaiting.integration.test.ts`；兩個行程從第一次打開走到加入：`peerJoinTwoProcess.integration.test.ts`）。
- 相關決定：[身分只有擁有者與成員](identity-owner-member.md)、[不做點對點同步](no-p2p-intermittent-server.md)、[共用空間的主場](shared-space-home.md)。
