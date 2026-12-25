# 兩邊在同一點插入時誰在前：FugueMax＋(來源, 交易序號, 第幾個版本, 第幾個字) 升冪

> 狀態：現行（最後確認 2026-12-23）
> 驗證：packages/backend/src/test/bodyReplay.test.ts#the smaller node id stands on the left, whatever the list order and whatever case it is written in；packages/backend/src/test/bodyReplay.test.ts#an insert remembers what stood to its right (FugueMax), not only when both neighbours are the same；packages/backend/src/test/bodyReplay.test.ts#gives the same texts it gave when the rule was fixed
> 涵蓋：packages/backend/src/services/bodyReplay/*.ts, packages/markdown/src/replay/*.ts

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-12-13（業主決定，2026 年） |
| 實作狀態 | **部分實作**：重播引擎照這條規則（第 2 步第 0 批）；預設關閉的[即時共編實驗](../architecture/realtime-collab.md)引擎 B 用同一份程式（來源＝編輯器在房間裡的代號、序號＝它的第幾筆）。使用者看到的合併仍是[逐行三方合併](body-three-way-merge.md) |

## 決定

業主 2026-12-13 對[第 1 步開工計畫](../architecture/proposals/eg-walker-step1-2026-12-13.md)第 7 節七題答「全照建議」。其中第 6 題的建議原文：

> 現在先寫成定案（只寫文件），程式等第 2 步。

該題寫的規則是「FugueMax＋(來源, 交易序號, 第幾個版本, 第幾個字) 升冪」；後果寫的是「第 2 步開始重播之後就不能再改（改了舊歷史重播出來的文字會變）」。

## 規則的定義

照抄自它依據的文件，這裡不新增內容。

- 「字元的身分」＝(來源, 交易序號, 第幾個版本, 第幾個字) 字典序（[第 1 步計畫](../architecture/proposals/eg-walker-step1-2026-12-13.md)第 1.2、2.2 節）。前三項就是版本編號 `s:<來源>:<序號>:<第幾個>`。
- 升冪、小的在左（[第 2 步計畫](../architecture/proposals/eg-walker-step2-2026-12-20.md)第 3.2 節）。
- 右原點用 FugueMax：「一律記插入當下下一個存在的項目」（[同一點插入的先後](../research/eg-walker-bench/tiebreak-findings.md)「推薦規則的精確定義」）。
- 來源是「來源節點 id（字串，一律小寫正規化）」，比較用「字串的碼元順序」；序號是「該節點自己的真實流水號」。「排序鍵只用來源標記，不含任何本機編號」（同上）。

## 為什麼

重播的結果必須只由修改的集合決定。存下的位置是在「當時規則算出的文字」上量的，所以規則一旦開始重播就不能換。

## 和其他實作比

- diamond-types（同一位作者的 Rust 版）：隨機並行歷史逐字相同。
- eg-walker-reference（論文附的參考實作）原樣用的是 Fugue 版右原點（FugueMax 那一行被註解掉），少數輸入會算出不同文字；把那一行打開就逐字相同。
  最短的例子是 4 個版本，定案的這一邊是 `ACDB`、Fugue 版是 `ADCB`（`packages/backend/src/test/helpers/replayHistories.ts` 的 `RIGHT_ORIGIN_CASE`）。

## 相關檔案與狀態備註

- `packages/backend/src/services/bodyReplay/index.ts`（重播入口）、`packages/markdown/src/replay/walker.ts`（走訪與先後規則）
- 比對與量測：`docs/research/eg-walker-bench/bench/src/product/`（在該資料夾跑 `npm run test:product`）。
