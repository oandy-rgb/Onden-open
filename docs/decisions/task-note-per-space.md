# 每個空間一篇任務筆記

> 狀態：現行（最後確認 2026-12-29）
> 涵蓋：packages/frontend/src/lib/featureNotes.ts, packages/frontend/src/lib/sidebarTidy.ts, packages/frontend/src/lib/data/dayNotes.ts
> 驗證：packages/frontend/src/test/dailyModule.test.tsx#starts a shared space's 任務 note only when asked, at that space's top level, and finds it again；packages/frontend/src/test/dailyModule.test.tsx#does not take another space's 任務 note for the shared one

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-31（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

每個空間有一篇任務筆記（不在筆記樹裡）。

「日記與 RSS 維持個人」這一半已由 2026-12-29 業主的話取代：「先讓每個空間擁有各自的隱藏功能筆記」。
現在共用空間可以有自己的日記（一天一篇，id 由空間與日期推出）；「今天」與快速記下照舊寫自己的。

## 為什麼

任務要跟著空間的成員共享。

## 例外

—

## 個人空間不知道時（2026-11-22）

沒指定筆記的任務放哪由 `dayNotes.openTaskHome` 一處決定（個人空間 → 今天的日記或個人的「任務」，共享空間 → 該空間的「任務」）。
個人空間的 id 跟著本機副本保存，離線也知道；只有從沒聽過伺服器的裝置不知道，這時不建任何一篇、說一句白話、保留輸入，
不再用隨機 id 建出第二篇「任務」或把個人空間當成共享空間。

## 相關檔案與狀態備註

- changes/2026-10-31-tasks-note-per-space.md、2026-10-31-tasks-note-out-of-tree.md
- [任務模組](../architecture/tasks-module.md)
