# 沒有功能凍結；每個新功能都是可關閉的模組

> 狀態：現行（最後確認 2026-11-01）
> 涵蓋：無（擁有者的原則，沒有對應的程式）
> 驗證：packages/backend/src/test/moduleOffLeavesNoTrace.integration.test.ts#every module the owner can switch off leaves no trace: writes refused, no longer offered, no background work, nothing sent out (except the listed traces)；packages/backend/src/test/moduleOffNoTrace.test.ts#refuses writes under each route prefix, and serves them when on

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-10-23（11-01 補充）（業主決定，2026 年） |
| 實作狀態 | **實作中** |

## 決定

所有線都重要，不凍結任何功能。新功能是小的或可移除的模組；**每個新功能都必須能關掉，關掉後不留痕跡**。產品特色是廣度與深度的結合。

## 為什麼

避免功能越疊越難拆；使用者只留需要的。

## 例外

核心（筆記、標籤、空間、同步）不是模組，沒有開關。分類見模組決定。

## 相關檔案與狀態備註

- 規則已寫入；既有功能是否都達到「關掉不留痕跡」未逐一驗證。
- [模組分類的決定](../agents/decisions-modules.md)
- [模組庫](../architecture/module-library.md)
- packages/frontend/src/modules/README.md
