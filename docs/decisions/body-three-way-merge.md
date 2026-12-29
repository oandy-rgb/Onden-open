# 內文合併是以行為單位的三方合併

> 狀態：現行（最後確認 2026-12-13）
> 主題：共編（以 [coediting-phase-2.md](coediting-phase-2.md) 為準）
> 涵蓋：packages/backend/src/services/eventLog/bodyMerge.ts
> 驗證：packages/backend/src/test/bodyMerge.test.ts#edits on different lines both land；packages/backend/src/test/bodyMerge.test.ts#two different changes to one sentence conflict

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-17（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

> （2026-12-08 起以 [coediting-phase-2.md](coediting-phase-2.md) 為準：第 2 題：即時與非同步用同一個引擎（Eg-walker）；彼此即時看得到的修改直接合併，各自離線改的才顯示成衝突。換引擎之前，程式的行為仍是下面的逐行 diff3。）

兩邊同時改同一篇內文時，用逐行 diff3；同一行兩邊改得不同才是衝突，不做模糊比對。

## 為什麼

模糊比對可能把修改套到沒看過的文字上；逐行精確比對可預期。

## 例外

- **兩邊都只是在同一行加字**（沒有刪、沒有改寫那一行原本的字）：不算衝突，逐字合併，兩邊加的字都留下；兩邊加的開頭或結尾相同的部分只留一次。
  只要有一邊刪掉或改寫了那一行的字，就照上面的決定算衝突（較晚存的留下，另一邊的交還給使用者）。
  擁有者 2026-11-17 確認這是要的行為（原本文件沒寫，程式是後來為了「繼續打字能合併」加的：`bodyMerge.ts` 的 `mergeChars`）。
  **合併規則 3（2026-11-19）起，逐字合併只在「同一行」裡做**：先把每一行舊的配上每一邊「只加了字」的那一行（`mergeLineByLine`），再逐行合字。
  以前整個衝突區當成一串字比對，一邊改的字可能落進另一邊新寫的段落（`段落。` 兩邊各改、一邊又加一段 `新增。`，結果出現誰都沒寫過的 `新增（我）。`）。
  配不起來（一邊把那一行拆成兩行、刪掉或改寫）時，照上面的決定算衝突。
  **合併規則 4（2026-12-06）**：有兩種配法時（舊的 `【A0】` 同時藏在一邊接著打的 `【A0】【A8】` 和新寫的 `【A10】` 裡），只有一行是舊行「在一處插入一段字」得到的就配那一行（`oneInsertionReading`；打字只從一個游標插入）；
  看不出來就兩種配法各合一次，結果一樣才採用，不一樣才算衝突（`pairedReadings`）。
  規則 3 一律算衝突、留較晚存的一邊，另一台在別行打的字因此離開內文（兩台同時打字、一台離線，模擬器重現）。
  **合併規則 6（2026-12-27）**：兩邊在同一行加字改成衝突，不再逐字合併（擁有者 2026-12-24 接受「段內不逐字合併」，[#3211 的回答](https://github.com/oandy-rgb/Onden/pull/3211#issuecomment-8031656210)）；
  不同的行兩邊都留。上面規則 3、4 只剩退回逐行的開關用得到。2026-12-27 起復原一次修改和「二選一」也走同一個段落合併（`mergeSavedText`），不再自己走逐行；規則 10 起，段落合併算不出來、或只問幾段會讓別的段落重複或不見時，就整篇列成衝突，不退回逐行。見[第 3 步計畫](../architecture/proposals/eg-walker-step3-2026-12-24.md)第 8 節。
  **合併規則 11**：同樣的字有好幾份、兩邊各改一份時兩邊都留，不算衝突（`noteMerge/check.ts` 的 `fewestShown`）。有一邊搬過段落時分不出拿走的是哪一份，照舊整篇請人選。
- **規則是同步的一部分（2026-12-13）**：每台顯示的內文是自己算的合併，規則不同的兩台會各顯示不同的文字。所以改了 `mergeBody` 的結果就要加一個規則（`CURRENT_BODY_MERGE_RULE`），
  新規則要升同步的資料形狀（`spine/syncDataShape.ts` 的 `BODY_MERGE_RULE_SINCE_SHAPE`）：兩台資料形狀相同才交換，規則不同就整包拒收、請使用者先更新。
  守門：`packages/backend/src/test/guards/bodyMergeRuleGate.guard.test.ts`（固定語料上每個規則的輸出雜湊、規則要在表上且升了資料形狀）。
- 兩邊在同一個位置各加了整行：兩邊都留下；兩個各自的段落之間隔一個空行。
- 更完整的「同一行」規則（以修改歷史為主的合併）還是提案，沒有做：見 [內文的合併要不要改成以修改歷史為主](../architecture/proposals/body-history-merge-2026-11-14.md)。

## 相關檔案與狀態備註

- packages/backend/src/services/eventLog/bodyMerge.ts
- [只送差異的寫入](../architecture/patch-writes.md)
- [同步協定](../architecture/sync-protocol.md)
