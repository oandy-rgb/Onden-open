# 工作區查詢：一份規格，SQL 執行

> 狀態：現行（第 1 步 2026-12-08；查詢區塊 2026-12-24）
> 涵蓋：packages/markdown/src/workspaceQuery.ts, packages/backend/src/services/collectionViewQuery.ts, packages/backend/src/services/baseBlockQuery.ts, packages/backend/src/services/filter/matchSql.ts, packages/backend/src/services/filter/sqlClauses.ts, packages/backend/src/services/agentTools/queryView.ts

何時讀：要讓一個畫面、區塊或 AI 工具「列出符合條件的筆記」之前；改檢視的篩選、排序、分頁、日期或讀取範圍之前。
來由：查詢統一提案第 2 節（分支 docs/query-components-proposal；調查報告在分支 docs/search-query-unification-report，PR #2516；業主 2026-12-08「按建議」）；這份文件是第 1 步做完的契約。

## 契約

規格是資料，放在 `@onden/markdown/contract`（`packages/markdown/src/workspaceQuery.ts`，由 `sharedContract.ts` 對外提供），前後端與 AI 都讀得懂；執行只有後端 SQL 一個：

```ts
import { queryFromView, type WorkspaceQuery } from "@onden/markdown/contract";

const query: WorkspaceQuery = {
  source: { kind: "tag", tagId },                       // 或 tagNamed／subtree／workspace
  filters: [{ field: "updated_at", op: "eq", value: "2026-11-14" }],
  sorts: [{ field: "due", dir: "asc" }],
  page: { limit: 50, offset: 0 },
};
const { rows, total, next } = await runWorkspaceQuery(actor, workspaceId, query, { columns: ["due"] });
```

- **來源**（`source`）：一個標籤的成員（`tag`，含子標籤與延伸它的標籤）、名字是其中之一的標籤的成員（`tagNamed`，不分大小寫，查詢區塊用）、一則筆記底下（`subtree`，`children` 只到子頁、`all` 到所有後代）、整個工作區（`workspace`）。
- **篩選**：`filters` 全部同時成立（AND）；`match` 是另外要成立的篩選樹（and／or／not，`onden-base` 用）；運算是 `FILTER_OP_NAMES`（eq ne contains empty nempty gt gte lt lte）；欄位是內建欄位（`BUILT_IN_FIELDS`）或屬性名稱。
- **排序**：依序；沒有排序就是標題再 id。最後一定以 id 收尾，所以翻頁不重複也不漏。
- **分頁**：每次回 `total`（全部符合的列數）與 `next`（下一頁的 offset，最後一頁是 `null`），`limit` 最多 `QUERY_PAGE_MAX`（500）。
- **只會縮小**：結果永遠是「規格 ∩ 這個操作者讀得到的」。`within` 只能再縮小（發布凍結只列已發布頁），不能放大。
- **驗證**：`parseWorkspaceQuery` 拒絕不認得的鍵與值，不忽略：被忽略的鍵會讓查詢變寬（2026-10 的 `{ tag: "x" }` 列出全部筆記就是這樣來的）。

### 今天的兩種形狀翻成規格

| 從哪裡來 | 函式 | 對應 |
| --- | --- | --- |
| 已存檢視的設定（標籤或筆記上） | `queryFromView(source, view, page)` | 標籤的檢視 → `tag`；筆記的檢視 → `subtree children`；`filters`／`sorts` 原樣 |
| `onden-query` 區塊 | `queryFromQueryBlock(body)` | `tags` → `tagNamed`，沒寫 → `workspace`；`where` 的單一值 → `eq`；`sort: -x` → x 遞減；`limit` 預設 50 |

翻譯沒有遺失伺服器讀的東西（`packages/markdown/src/workspaceQuery.test.ts` 來回對照；後端 `workspaceQuery.integration.test.ts` 對照 `runNodeQuery` 的結果）。
區塊裡伺服器本來就不讀的兩樣不帶過去：`include_blocks`（2026-11-09 起忽略）與 `_` 開頭的 `where` 鍵。
查詢區塊會不會連區塊節點一起列，由規格本身決定（標籤來源且沒有篩選），不需要另一個欄位。

## 日期：一律是工作區日

純日期（`YYYY-MM-DD`）拿來跟日期比（`updated_at`、`created_at`、日期屬性）時，指的是**工作區的那一天**：工作區時區、加上換日時間（`localDay.ts`；例如台北、4 點換日，台北 11/14 凌晨 3:59 還算 11/13）。

| 運算 | 內建時間欄位 | 日期屬性 |
| --- | --- | --- |
| eq d | `[d 的開始, d+1 的開始)` | 那一天（純日期就是自己那天；沒時區的時刻照工作區時區與換日；有時區的時刻換成工作區日）；也保留舊的「文字完全相同」 |
| ne d | eq 的反面 | eq 的反面（沒有這個屬性的筆記也算「不等於」，照舊） |
| lt／lte／gt／gte d | `< d 開始`／`< d+1 開始`／`≥ d+1 開始`／`≥ d 開始` | 以日比較 |

- 內建欄位用欄位本身的區間比較，索引照樣用得上；兩個邊界由 `localDay.ts` 的 `dayStartInstant` 算（夏令時間安全），以參數帶入。
- 帶時刻的值（`2026-11-14T10:00Z`）照舊當成那一瞬間比較。
- 筆記裡的 `onden-base` 區塊在前端篩選（`@onden/markdown` 的 `compareAttribute`，經 `basesEval` 的 `dayReading` 帶入工作區時區與換日時間；發布時後端用 `dayClock()`），照同一條規則：純日期就是工作區日。
  兩邊由同一份對照 fixture（`packages/frontend/src/test/fixtures/attributeCompareParity.json` 的 `when` 欄，含帶時刻的日期值對純日期的 lte／eq／ne／gt）固定。
- **行為改變**：以前「更新時間是某天」比的是那天 UTC 午夜的那一瞬間，所以永遠是空的；現在有結果。日期屬性的範圍篩選（例如「截止 ≤ 11/13」）也會多出當天稍晚時刻的筆記。業主 2026-12-08 定案「改，等於修錯」。

## 讀取範圍：寫進 SQL

`runWorkspaceQuery` 把 `services/readPolicy.ts` 的 `readableScopeSql` 放進同一個查詢，`LIMIT`／`OFFSET`／`total` 只算讀得到的列。
以前檢視先用 `readableNodeIdSet` 取出全部可讀 id 再 `id = ANY(...)`（一萬則筆記就帶一萬個 id）；已拿掉。
對照測試（`packages/backend/src/test/workspaceQuery.integration.test.ts`）：擁有者、成員、臨時工作階段、AI、不在任何空間的人、未登入，新舊兩種算法在每一種來源、篩選與頁上都相同；另外逐一檢查「看不到的一定看不到」（列、總數、用標題指名都不行）、AI 不讀沒開外部 AI 的空間、撤權後下一次查詢就看不到。

## 為什麼這樣切（比較過的兩種）

| | A：規格＋SQL 唯一執行器（採用） | B：規格＋`@onden/markdown` 的 TS 評估器 |
| --- | --- | --- |
| 呼叫 | `runWorkspaceQuery(actor, ws, spec)` | `evaluate(spec, notes)` |
| 權限 | 在 SQL 裡，跟分頁同一個查詢 | 呼叫端要先取出可讀筆記，又回到「先全取再篩」 |
| 日期、排序、屬性型別 | 沿用 `sqlClauses.ts`、`attributeSortSql`，一套 | 要在 TS 再寫一套並對齊 |
| 裝置 | PGlite 跑同一份 SQL（要等節點化） | 要把筆記全載進記憶體 |

選 A：零件都在、不需要第二個編譯器；TS 端只留規格與翻譯。

## 兩種查詢區塊（第 2 步）

兩種都經 `runWorkspaceQuery`，同一個路由 `POST /api/query`；發布凍結也走這裡（`within`＝已發布頁，`published: true`）。

| 區塊 | 怎麼變成查詢 | 跟其他來源不同的地方 |
| --- | --- | --- |
| `onden-query` | `queryFromQueryBlock` | `blocks: true`：帶標籤、沒有 `where` 時，掛同一個標籤的段落也列出來 |
| `onden-base` | `baseQuery`（`@onden/markdown` 的 `basesEval.ts`，同一份葉子文法給離線評估器用） | `match` 篩選樹（and／or／not）；只列一般筆記、含從樹上隱藏的、不含任務；`order` 依字碼排；`limit` 是整體上限；沒排序或同值時照手動順序 |

- `file.hasLink` 是唯一不在 SQL 裡算的：連結文法與命名規則在 `@onden/markdown`。分批（每批 500）掃筆記，只留下符合的 id。
- 一個 `onden-base` 區塊最多 20,000 字、100 個條件、巢狀 20 層、`file.hasLink` 指 10 個名字（`baseBlockQuery.ts`）；超過就說明原因，不執行。
- App 把回答放在元件外（以區塊文字為鍵）：筆記重畫不會閃回載入中，同一段區塊同時只問一次。
- 發布時的讀法：`file.modifiedBy`／`file.lastActor` 一律不符合、變更時間用 `updated_at`、地點不是屬性。
- App 裡的區塊會跟著變更更新（`components/useBlockQuery.ts`）。離線或還沒拿到回答時，`onden-base` 用這台裝置手上的筆記算（跟以前一樣）。
- 新舊對照：`packages/backend/src/test/queryBlocksOldNew.integration.test.ts`（隨機工作區、三個時區、四種讀者）。

刻意不同的地方：

- `file.eventsSince("YYYY-MM-DD")` 以前從 UTC 午夜算起，現在是工作區的那一天（照「日期」一節）。
- `onden-base` 的範圍與排序讀的是伺服器存的屬性型別（以前 App 依標籤欄位推測，少數自由欄位會不同）；`file.hasLink` 看得到完整內文（以前精簡開機時內文可能是空的）。
- 依 `file.tags` 排序：先類別標籤、再一般標籤，各自照名稱（以前順序不固定）。
- 依 `file.size` 排序：算字元而不是 UTF-16 單位（只有 emoji 等字元多的筆記有差）。

## 還沒做（之後的步驟）

- AI 的 `searchNodes` 改走同一個入口（第 2 步剩下的部分：規格要先能表達全文搜尋、大小寫不分的屬性比對，以及「搜尋也找得到隱藏筆記與標籤」）。`queryView` 第 1 步就走這裡了；兩個工具的讀取範圍由 `aiQueryToolsScope.integration.test.ts` 固定。
- `onden-query` 與 `onden-base` 收成一種寫法（第 3 步）；給 AI 的 `query` 工具（第 4 步）。
- 裝置端（sql.js 鏡像、PGlite 節點化）不動。
- 月曆版面把有時刻的屬性放在哪一天，仍用 `calendarDayOf`（不含換日時間）；篩選與版面在凌晨換日前的時段可能差一天。

## 檔案

- 規格、驗證、翻譯：`packages/markdown/src/workspaceQuery.ts`；`onden-base` 的翻譯在 `packages/markdown/src/basesEval.ts`
- 執行：`packages/backend/src/services/collectionViewQuery.ts` 的 `runWorkspaceQuery`（檔名沿用：手寫 SQL 的基準以檔案計，搬檔會被當成新增）；`executeView` 是「跑一個已存檢視」，`services/nodeQuery.ts`、`services/baseBlockQuery.ts` 是兩種區塊
- 篩選編譯：`packages/backend/src/services/filter/sqlClauses.ts`、`matchSql.ts`；工作區日：`packages/backend/src/localDay.ts`
- AI 的檢視工具：`packages/backend/src/services/agentTools/queryView.ts`（`offset` 進，`total`／`next` 出；`count` 保留，是這一頁的列數）
