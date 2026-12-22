# 公開網站的白板範圍與量測

> 狀態：現行（最後確認 2026-12-20）
> 涵蓋：packages/frontend/src/test/measure/siteBoard.measure.test.tsx

2026-12-20，[網站改版第 6 步](../architecture/proposals/site-as-app-2026-12-13.md#6-分步)的白板部分。這次只做量測與發布邊界測試，沒有改發布內容或新增讀者頁面。

## 結論

**保留網站現有的筆記樹作為完整導覽。** 公開快照足以從一篇文章排出子筆記示意圖，無法重建作者的白板。即使只畫標題，一篇下有八個分支、各有八篇子筆記，排兩層就需要 980 × 4,580 的空間。若把整張圖縮進 390px 的寬度，44px 高的標題卡只剩約 18px 高，還未扣掉頁面留白。

若後續要做示意圖，建議從讀者正在看的文章開始，標為「公開子筆記」，每張卡只連回原文。保留不需要 JavaScript 的完整筆記樹，不把互動展開當成讀到其他文章的唯一途徑。這是待定建議。關係圖、自由排版、拖曳與縮放不在本次量測內。

## 可以使用的資料

- [白板資料模型](../architecture/canvas-as-view.md)把白板當作筆記的一個檢視。作者可手動放入其他筆記，也能用子筆記自動排樹。卡片成員和父子關係可能不同。
- [網站呈現模型](../architecture/site-render-model.md)以發布時的快照扣除下架內容。[發布查詢](../../packages/backend/src/modules/website/publishing/snapshot.ts)提供公開文章的識別碼、標題、網址末段、上層與內文編輯時間等欄位。[讀者端資料](../../packages/backend/src/modules/website/publishing/servedSite.ts)會再次過濾下架項目，清掉已不公開的上層識別碼。量測從這個邊界開始，不讀工作區目前的筆記、白板或設定。
- 手動卡片位置、分區、白板分頁設定和 `board_ink` 都不作輸入。公開文章的普通連結也不能證明兩篇筆記同在一張白板。[手寫頁與白板筆層](../architecture/ink-attributes.md)分開，網站既有的手寫圖片規則不適用於白板筆層。
- [後端整合測試](../../packages/backend/src/test/publishFrozenLeaks.integration.test.ts)在拋棄式 PGlite 建立公開筆記、白板分頁、分區、筆跡、手動放入的不發布卡片和另一篇公開子筆記。經正式發布與讀取，核對分頁名稱與識別碼、手動卡片的識別碼及文字、分區標題和筆跡標記均沒有出現在公開資料。下架父篇後，子篇仍公開，上層為空，公開資料不再含父篇識別碼。

## 五組結果

[量測案例](../../packages/frontend/src/test/measure/siteBoard.measure.test.tsx)對同一份固定公開資料做兩種計算。下表「篇」含起點，另列的「提示」是尚有子筆記的卡片，不算文章。HTML 與 gzip 單位為位元組。

| 公開筆記排列 | 桌面初始卡片 | 桌面範圍 | 手機初始卡片 | 手機範圍 | 靜態樹連結 | HTML | gzip |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 單篇 | 1 篇 | 260 × 44 | 1 篇 | 260 × 44 | 1 | 138 | 144 |
| 一篇下有八篇 | 9 篇 | 620 × 548 | 9 篇 | 620 × 548 | 9 | 699 | 245 |
| 一篇下有 999 篇 | 9 篇＋1 提示 | 620 × 620 | 9 篇＋1 提示 | 620 × 620 | 1,000 | 60,966 | 5,525 |
| 千篇，每篇最多八個分支 | 73 篇 | 980 × 4,580 | 29 篇＋1 提示 | 980 × 1,700 | 1,000 | 73,274 | 6,881 |
| 千篇，逐篇往下接 | 3 篇 | 980 × 44 | 3 篇 | 980 × 44 | 1,000 | 61,645 | 5,588 |

- **輸入**用廣度優先編號，從 0 起。標題為「課堂筆記第0篇」等，網址末段為 `lesson-0` 等。編輯時間從 2026-12-01 00:00 UTC 每篇加一秒。每組皆從第 0 篇開始。
- **自動樹**沿用 [computeBoardTree 與 boardTreePositions](../../packages/frontend/src/lib/boardTree.ts) 的預設兩層、每篇八個子項、桌面 100 張及手機 30 張上限。沒有手動展開、收合或載入下一批。為了比較各組，統一用 260 × 44 的標題卡格子，提示也預留一格。取所有格子的最小外接矩形，單位為縮放前的 CSS 像素，不含外圍留白與工具列。這是排版計算，未在實機繪製。
- **靜態樹**用網站預設設計開啟唯讀空間，透過正式 `ArticleFrame` 伺服器渲染起點文章。只計該頁 `nav.s-tree` 的 UTF-8 與單獨 gzip 大小，逐一比對所有公開網址。數字不含正文、CSS、附件或其他頁面，也不代表將來圖形的下載量。千篇單鏈的起點是第一篇，與網站提案從最後一篇開啟時的展開狀態不同。

## 重跑

在已裝好工作區相依套件的儲存庫根目錄依序執行。量測環境為 Node.js 22.23.1、zlib 1.3.1.zlib-ng。前端每組輸出一行 JSON，壓縮大小可能隨版本略變。後端使用本機記憶體資料庫。

```sh
(cd packages/frontend && npm test -- --maxWorkers=1 src/test/measure/siteBoard.measure.test.tsx)
(cd packages/backend && ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test ../../node_modules/.bin/vitest run --maxWorkers=1 src/test/publishFrozenLeaks.integration.test.ts)
```
