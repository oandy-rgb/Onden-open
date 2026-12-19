# 簡報是筆記的一種檢視

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：packages/frontend/src/modules/slides/index.tsx
> 驗證：packages/backend/src/test/storedViewLayouts.test.ts#the slides' 「簡報」 is a stored layout of a note's views, not a view module (no module tag)；packages/frontend/src/test/noteAddView.test.tsx#Slides is added as a stored view of layout slides

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-31（業主決定，2026 年） |
| 實作狀態 | **已定案（未逐項對照程式）** |

## 決定

簡報不是另一種筆記，而是同一篇筆記的檢視（和白板、表格同一類）。

## 為什麼

同一份內容多種看法，不複製內容。

## 例外

—

## 相關檔案與狀態備註

- packages/frontend/src/modules/slides/
- [簡報](../architecture/presentation.md)
- [白板是筆記的視角](../architecture/canvas-as-view.md)
