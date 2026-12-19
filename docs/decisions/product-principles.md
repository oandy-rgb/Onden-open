# 產品原則：鼓勵輸出、不鎖住資料；捕捉無摩擦、之後消化

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：無（擁有者的原則，沒有對應的程式）
> 驗證：packages/backend/src/test/exportCompleteness.integration.test.ts#every kind of content a note can hold is in every export, or is a named loss

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-18（業主決定，2026 年） |
| 實作狀態 | **已定案（未逐項對照程式）** |

## 決定

使用者的資料隨時能帶走（匯出、備份、自架）；記下一個想法不該需要先分類，整理留到之後。

## 為什麼

筆記工具的價值在長期累積；鎖住資料或要求先分類都會讓人不敢用。

## 例外

—

## 相關檔案與狀態備註

- [快速捕捉與收件匣](quick-capture-inbox.md)
- 匯出：`useNoteExport`；備份：`docs/agents/deploy.md`
