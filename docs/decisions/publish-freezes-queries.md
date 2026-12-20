# 發布時查詢／資料庫區塊凍結成快照

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：packages/backend/src/modules/website/publishing/queryBlocks.ts, packages/backend/src/modules/website/publishing/snapshot.ts
> 驗證：packages/backend/src/test/publishQueryBlocks.integration.test.ts#the payload carries each block's result, listing published notes only

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-19（業主決定，2026 年） |
| 實作狀態 | **已定案（未逐項對照程式）** |

## 決定

發布出去的頁面裡，查詢或資料庫區塊在發布當下凍結成快照，不隨之後的資料變動。

## 為什麼

公開頁面不該因私人資料的改動而洩漏或變形。

## 例外

- 筆記的地點（`_place`，2026-12-07，#2511）永遠不進快照：資料庫區塊（`onden-base`）的表格即使列了 `_place` 這一欄，
  凍結時也讀不到它（`queryBlocks.ts` 的 `loadBaseData` 在查詢裡就排除）。

## 相關檔案與狀態備註

- [發布改版](../architecture/proposals/publish-redesign-2026-10-24.md)
- [網站呈現模型](../architecture/site-render-model.md)
- packages/backend/src/modules/website/publishing/
