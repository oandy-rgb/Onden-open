# 自動配色：兩個種子色產生全部 app 顏色

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：packages/frontend/src/lib/appColors.ts, packages/frontend/src/styles/tokens.css
> 驗證：packages/frontend/src/test/appColors.test.ts#stores the computed CSS and page colours, and the default seed stores nothing；packages/frontend/src/test/appColors.test.ts#THEME_COLORS are the default page colours

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-30（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

使用者只選兩個種子色（強調色與底色），其餘 app 顏色由公式算出；預設使用者不存任何東西。
淺色畫面的內文字對紙達不到 4.5 的底色不存、不套用（`@onden/site` 的 `textReads`，網站的自訂顏色同一條）。

## 為什麼

手選每個顏色容易失衡，也無法保證對比。

## 例外

CSS 只准讀 `var(--ac-*)`。

## 相關檔案與狀態備註

- packages/frontend/src/lib/appColors.ts
- packages/frontend/src/styles/tokens.css
