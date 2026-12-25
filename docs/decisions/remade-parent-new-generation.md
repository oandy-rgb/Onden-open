# 重建的父層是新的一代：底下的筆記每一台都留在最上層

> 狀態：現行（最後確認 2026-12-09）
> 驗證：packages/backend/src/test/anchorsReplicatedPurge.integration.test.ts##2547: B makes K under P offline, A deletes P for good and makes it again, then K travels: K at the top of its space on both, the same stamps
> 涵蓋：packages/backend/db/migrations/297_parent_names_a_generation.sql

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-12-09（業主決定，issue #2547；取代 2026-11-30 issue #1974 第 2 項選甲、永久刪除重做提案第 4 題甲之中「筆記的父層」那一部分） |
| 實作狀態 | **已實作**（migration 297；決定性情境 `anchorsReplicated`「round 10, 4」三則與「#2547」兩則） |

## 決定

B 離線時在筆記 P 底下建了 K；A 永久刪除 P，之後又用同一個 id 重建 P（例如重開同一天的日記）；K 之後才傳到各台。這時 **K 在每一台都留在最上層**，仍在原本的空間，不自動搬回重建的 P 底下。每一台的標記和值都相同。

重建之後才在新的 P 底下建的筆記、或之後被人搬進新的 P 的筆記，照常在 P 底下。

## 為什麼

- 重建是新的一代。K 的父層指的是已經結束的那一代，和永久刪除的分代規則一致（掛在兩則筆記上的列，任一端重建就不再顯示，也是同一條）。
- 不會因為別人重建一則筆記，就改掉 K 的網址（2026-11-23 的規則）。

## 例外

- 只改筆記的父層。其他指向別列的欄位（任務行的任務、獨立出去的段落、專注紀錄的任務、RSS 的標籤與預設位置、空間的擁有者）照 2026-11-30 的甲：被指的那一列以新的一代回來就讀得到。
- 單機看不到差別：永久刪除整棵子樹一起刪，在同一台重開同一天的日記時，底下沒有筆記可以接回。

## 相關檔案

- `packages/backend/db/migrations/297_parent_names_a_generation.sql`（寫的父層 `written_parent_id`、顯示的父層 `parent_id`、`sync_parent_shown`）
- `packages/backend/src/spine/stampedMerge/README.md`「指向別列的欄位」
- [同步的合併只能是 join](sync-merge-is-join.md)：顯示的父層是由同步狀態算出的檢視
