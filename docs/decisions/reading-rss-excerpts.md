# 閱讀只留 RSS；摘錄模型

> 狀態：現行（最後確認 2026-11-17）
> 涵蓋：packages/markdown/src/excerpt.ts, packages/frontend/src/modules/rss/rssQuote.ts, packages/frontend/src/components/pdf/PdfHighlights.tsx
> 驗證：packages/frontend/src/modules/rss/rssQuote.test.tsx#is an excerpt after the note's last text, with one blank line between；packages/frontend/src/modules/rss/rssQuote.test.tsx#is appended through the note writer with the body it was read from (never an overwrite)

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-18、10-29、11-17（業主決定，2026 年） |
| 實作狀態 | **實作中** |

## 決定

閱讀功能只留 RSS。RSS 劃線是「摘錄」：帶來源的段落。PDF 劃線預設是可引用的 `^id` 段落，可隨時升級成子筆記。

**2026-11-17／18 追加（業主，PR #1833 留言，平板實測後；決定已定、尚未實作）：存的時候不問放哪。**
PDF 的重點放它自己那則筆記的「內容」分頁（沒有就自動加上）；文章（RSS）的重點預設放**收件匣**，設定裡可改成今天的日記（沿用 `captureDestinationPref`）；
不每篇文章開一則筆記，同一篇文章的幾段在收件匣裡收成一組。這**取代**現行的預設順序「今天的日記 → 上次用的筆記 → 最上層」。
設計見[提案 4.5 落點](../architecture/proposals/pdf-highlights-as-excerpts-2026-11-17.md)。

## 為什麼

引用要追得到來源，又不想每段劃線都變一篇筆記。

## 例外

—

## 相關檔案與狀態備註

- **現況（程式還是舊規則）**：`defaultQuoteTarget`／`rememberQuoteTarget`（`modules/rss/rssQuote.ts`）仍是「上次用的筆記，否則來源預設的上層筆記，否則跳選位置」，與上面 11-17 的決定不同；改法在提案 4.5。
- RSS 劃線已實作：`modules/rss/rssQuote.ts` 呼叫共用的 `excerptBlock`（`@onden/markdown`）。
- PDF 劃線：PDF 檢視器有自己的劃線（`components/pdf/PdfHighlights.tsx`，存成 PDF 標註紀錄，座標在 `lib/pdf/coords.ts`），**不是**決定裡說的「可引用的 `^id` 段落」：除了 `rssQuote.ts` 沒有別處呼叫 `excerptBlock`，PDF 劃線也不會升級成子筆記。這一半尚未照決定做（2026-11-17 `grep excerptBlock`）。
- PDF 劃線（2026-12-03）：頁面清單筆記（`note_pages`）的 PDF 頁上，「劃線」已照決定寫成摘錄放進這則筆記的「內容」、可「→ 卡片」升級成子筆記（`modules/handwriting/usePdfMarks.ts`，附加函式 `lib/data/noteBodyEdits.ts`）。上面那一條講的是舊的整篇 PDF 筆記，仍是位置紀錄，搬遷待業主同意。
- 「閱讀頁依網址找出劃線」尚未做：後端沒有「網址 → 摘錄」的索引（`excerpts.md`「之後」仍如此寫）。
- PDF 劃線改成摘錄的提案（2026-11-17，業主「兩種劃線是一個機制」）：[pdf-highlights-as-excerpts-2026-11-17.md](../architecture/proposals/pdf-highlights-as-excerpts-2026-11-17.md)
- [摘錄](../architecture/excerpts.md)
- [段落節點](../architecture/block-nodes.md)
