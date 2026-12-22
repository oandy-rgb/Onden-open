# 介面不放技術細節

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：packages/frontend/src/lib/serverErrors.ts, packages/frontend/src/lib/data/writeErrors.ts, packages/frontend/src/lib/eventKinds.ts, packages/frontend/src/lib/effectKinds.ts
> 驗證：packages/frontend/src/test/serverErrors.test.ts#never shows a raw body, an unmapped code or a proxy page；packages/frontend/src/lib/eventKinds.test.ts#in Traditional Chinese every event the server can write has a verb and a sentence that is not its code in words；packages/frontend/src/lib/effectKinds.test.ts#never shows a kind it has no name for

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-23（業主決定，2026 年） |
| 實作狀態 | **已實作** |

## 決定

介面不顯示 JSON、id（含截短）、token id、錯誤代碼、事件常數、毫秒耗時、堆疊與伺服器原文錯誤，也不放在收合的「技術細節」。改用一句白話。
載入畫面失敗時，只有確認頁面過舊才提示更新。原因未明時請使用者檢查連線，隱藏檔名與原始錯誤。手動重載前也要確認草稿已保存。

## 為什麼

業主：「JSON 這類技術細節不應該給使用者看」。

## 例外

使用者自己設定的內容（MCP token 名稱與工具清單、輸入的網址、一次性顯示的 token 明文）。

加入裝置時的配對連結（業主 2026-12-14）：QR 碼裡那條 `…/?pair=<要求的 id>` 也以文字顯示，附「複製連結」與「在瀏覽器開啟」，
讓手邊沒有手機時能在任何已登入伺服器的瀏覽器打開。它和一次性 token 一樣是要帶到另一台裝置的東西，不是給人讀的技術細節；畫面上其餘文字照樣不含 id
（`settings/PairingCode.tsx`；`test/peerPairingScreens.test.tsx` 把連結以外的文字套同一個檢查）。

## 相關檔案與狀態備註

- `lib/serverErrors.ts`、`writeErrors.message`、`eventTypeLabel`、`effectKindLabel`
- ESLint 擋 JSX 子節點的 `JSON.stringify`
- [AGENTS.md](../../AGENTS.md)「使用者介面文字」

> 2026-11-18：新增錯誤碼 `module_tag` 的白話訊息（`lib/serverErrors.ts`；中英文，不含代碼或標籤 id）；標籤頁選單對鎖住的標籤顯示一句白話說明，不顯示技術細節。
