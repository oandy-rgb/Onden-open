# 快速捕捉是內建模組；未分類進收件匣；待審合進「等你決定」

> 狀態：現行（最後確認 2026-12-30）
> 涵蓋：packages/frontend/src/modules/capture/index.tsx, packages/frontend/src/modules/capture/DecideSection.tsx, packages/backend/src/modules/capture/index.ts
> 驗證：packages/frontend/src/test/captureModule.test.tsx#is a built-in module with a backend twin, not a library module；packages/frontend/src/test/notesHomeInbox.test.tsx#the inbox tab shows the inbox page itself, 「等你決定」 section and the captures

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-29、10-30（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

快速捕捉是內建模組，記下的未分類內容進收件匣。AI 的待審建議合併到收件匣的「等你決定」區。

收件匣有兩個看法：筆記旁那一頁列出所有看得到的捕捉；空間的頁只列那個空間的（2026-12-29）。

## 為什麼

捕捉無摩擦（見產品原則），整理與審核集中在一個地方。

## 例外

—

## 相關檔案與狀態備註

- packages/frontend/src/modules/capture/
- [AI 協作的決定](../agents/decisions-ai-collaboration.md)
