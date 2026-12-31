# 「隱藏」只用在標籤

> 狀態：現行（最後確認 2026-12-30）
> 涵蓋：packages/backend/src/routes/nodes.ts, packages/backend/src/services/nodeUpdate.ts, packages/frontend/src/lib/sidebarTidy.ts, packages/frontend/src/lib/hiddenFromTree.ts
> 驗證：packages/backend/src/test/hiddenTags.integration.test.ts#refuses to hide a note (400 only_tags_can_be_hidden) and changes nothing；packages/frontend/src/test/nodeActions.test.ts#has no hide: only tags can be hidden (D104)

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-19（業主決定，2026 年） |
| 實作狀態 | **已實作**（2026-11-17 對照程式：見「相關檔案」） |

## 決定

有「隱藏」的是標籤，以及使用者自己從樹上隱藏的筆記（下一段）。`content_nodes.hidden` 只給標籤。app 自動建的節點（例如任務、段落節點）不靠隱藏旗標，而由側欄整理規則排除。建立或修改筆記時能回傳哪些任務，取決於使用者能否讀取該筆記和任務，與側欄是否顯示無關。

## 從自己的樹上隱藏（2026-12-29）

擁有者 2026-12-24：「我認為隱藏任何筆記應該是內建的功能／然後掛在每個空間底下」；2026-12-29：「然後使用者能在樹上隱藏特定資料夾」。

- 任何筆記的選單有「從樹上隱藏」；被選的那一則和底下的子筆記不列在**自己的**樹上，跟著帳號到每台裝置（偏好 `hiddenFromTree`，不改筆記）。
- 一定分得出是被藏還是被刪：隱藏時說收到哪裡、可復原；那個空間的頁有「隱藏的筆記」與數量；搜尋結果標「已隱藏」；打開後 ⋯ 可以放回。
- 只是樹上不列：搜尋、連結、麵包屑、任務與行事曆、權限、發布、歷史、同步、其他成員都不變。「列不列在樹上」只由 `lib/featureNotes` 的 `listedInTreeOf` 回答。

## 為什麼

隱藏若到處都有，使用者分不清「不見了」是被刪還是被藏。

## 例外

—

## 相關檔案與狀態備註

- packages/frontend/src/lib/sidebarTidy.ts
- 標籤和筆記是同一張表（`content_nodes`）的列，所以那張表有 `hidden` 欄；它是標籤的隱藏。寫入這一側擋住筆記：建立時 `packages/backend/src/routes/nodes.ts` 回 `only_tags_can_be_hidden`，修改時 `packages/backend/src/services/nodeUpdate.ts` 只允許標籤設成隱藏（已經是隱藏的系統列，例如任務節點、網站設定，可以維持；把筆記重新顯示永遠允許）。
- [段落節點](../architecture/block-nodes.md)
