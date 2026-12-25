# 側欄與指令面板共用同一套搜尋

> 狀態：現行（最後確認 2026-12-25）
> 涵蓋：packages/frontend/src/lib/data/noteSearch.ts
> 驗證：packages/frontend/src/test/guards/noteSearch.guard.test.ts#only noteSearch.ts asks the server's search or the local index for notes；packages/frontend/src/test/noteSearch.test.tsx#asks the server first

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-29（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

搜尋筆記只有一個入口：伺服器優先、離線退回本機、最後錯字容忍。伺服器超過讀取期限沒回答也算離線；語意搜尋在精確結果回來後最多再等 1.5 秒；離線時 `#標籤` 在本機索引取 50 筆之前就先篩。**沒有「太短就不問」**：伺服器回答任何一個字以上的文字，本機索引只在離線備援；離線且內文還沒全部下載完時，結果旁說「可能不完整」（`NoteSearchOutcome.bodiesMayBeMissing`，看 `sync_state.bodies_downloaded`），`@`、`((` 選擇器用同一個結果。只有排除詞的查詢（`-java`）什麼都不回，任何來源都不拿它比對（`parseTextQuery`，`@onden/markdown/contract`）。模糊與語意結果在精確結果之後；語意搜尋（要花一次模型）自己有「至少 2 個字」的門檻（`SEMANTIC_QUERY_MIN_GRAPHEMES`，伺服器與客戶端共用）。

## 為什麼

兩套搜尋會給出不同結果，使用者無法預期。

## 例外

—

## 相關檔案與狀態備註

- packages/frontend/src/lib/data/noteSearch.ts（`reads.notes.search`）
- 查詢語法 `parseSearchQuery`（`@onden/markdown`）
- 伺服器的結果（`services/nodeSearch.ts`）多兩種（2026-12-07，#2497）：命中 PDF 文字時帶 `pdf_hit`（頁與行，打開時「手寫」分頁捲到那一行，`lib/findInNote.ts` 的 `setPendingPdfSpot`）；
  引用一塊 PDF 頁的筆記也找得到（`quoted`，框裡的字由 `services/regionQuotes.ts` 算），排在正文命中之後。離線的本機搜尋不讀 PDF 文字，這兩種都只有伺服器有。
