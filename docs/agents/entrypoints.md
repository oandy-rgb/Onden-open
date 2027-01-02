# 現有入口與設計資料

> 狀態：現行
> 涵蓋：packages/frontend/src/lib/appStore.ts, packages/contract/src/**, packages/backend/src/routes/sync.ts, scripts/allowlist-baseline.json

何時讀：不知道某個責任在哪個檔案，或需要找架構／研究文件時。已完成的審核報告在 [docs/archive/](../archive/README.md)。

## 現有入口與設計資料

以下是找責任的起點；文件可能落後於程式，涉及的行為須查實作與測試。唯一入口的清單另成 [entrypoints-catalog.md](entrypoints-catalog.md)（資料檔產生）。

- 「這件事該用哪個元件、函式、模組接口」：查 [entrypoints-catalog.md](entrypoints-catalog.md)（依需求分類；由 `scripts/entrypoints.catalog.json` 產生，以資料檔為準，不在這裡重複列）。
- 工作區功能命令用 `useWorkspaceModules`。由 `BuilderWorkspace` 交入作用窗格的筆記和開啟函式。設定頁可用 `requestOpenFeature` 交給同一入口，頁面自身還原位置時沿用自己的導覽。
- 並排頁的關係圖選取由所在頁交給 `SecondaryLensOutlet`，不從全域選取推測第二頁的位置。
- 首頁區塊用 `useHomeNoteId(paneNode)`。傳入窗格筆記時只比對該篇，省略時比對工作區選取。回傳空值時不用訂閱首頁的清單。
- 前端讀全域 store（`lib/appStore.ts`）：新程式用 appStore 匯出的**具名** hook／selector／動作（`useNode(id)`、`getNode(id)`、捷徑的 `usePointers()`、`addToast`、`setSelectedId`…）。
  `addToast` 的 `id`（同一個 id 取代上一則）與 `sticky`（不自動消失，按下或關掉才走）給要等使用者決定的通知用，例如改名後的別名提議。
  寬入口 `getAppState`、`useAppSelector`、`setAppState`、`setData`、`subscribeApp` 由規則 `fe-app-store-reach` 管：`lib/appStore.ts` 與 `lib/data/**`（資料寫入層，擁有 store 的寫入）以外，
  既有檔案記在 `scripts/allowlist-baseline.json`（逐檔計數，只准減不准增，與 `be-raw-sql` 同為 `RATCHET_RULES`；外觀的 14 條 CSS／圖示規則與寫在 TS 樣式物件裡的 `fe-ts-*` 也在其中，見 [appearance-rules.md](appearance-rules.md)；effect 本體裡同步呼叫 setState 的 `fe-set-state-in-effect`（2026-12-14）也是，見 [allowlist-strict.md](../decisions/allowlist-strict.md)），新檔案不能出現。
  需要的讀法沒有具名入口時，在 appStore 加一個**具名**窄 hook（如 `useSelectedId()`、`useHoldsNotes(id)`、`useNoteIdMarked(key, value)`），不要在新檔案寫 `useAppSelector((s) => …)`。
  判斷筆記是否已無法開啟，導覽用 `isNoteGone(id)`，畫面用 `useWorkspaceChecked()` 確認清單已可判讀。首次讀取失敗且沒有副本時，兩者都回傳 `false`，保留原本的筆記網址。
  成員確認閘門只由 `setMembershipGated` 設定；它問 `lib/hostCapabilities.ts` 的 `hostCan("membershipCheck")`，瀏覽器說沒網路、後端又不在本機時（`backendReachable`）也不升，呼叫處不自己判斷；本機版（瀏覽器版）一律不升（[browser-app.md](../architecture/browser-app.md) §19）。
  把內容交出 app 的工作（匯出、下載、複製）遇到閘門用 `madeBetweenChecks`：等檢查完、用最新內容重做，不安靜丟掉。
  目的：之後 `data.nodes` 的形狀（例如改成 `{ byId, order }`）只改 appStore 一處。降基準：改完後跑 `npm run allowlist:baseline`。
- 任務畫面讀 `useTasksRead` 或 `useWorkspaceTasksRead` 的狀態。資料層用 `useWaitingFacts()` 取得連線與未確認寫入，`readStatusOf` 判斷是否影響這份資料。不要直接以 `online` 判斷離線，它也用在版本不相容時暫停送出。
- 同步路由：`packages/backend/src/routes/sync.ts`（寫入、讀取政策、復原、前端領域寫入的入口在清單的「後端」「共用邏輯」）。
- 前後端共用的資料形狀（API 契約）：`packages/contract`（`@onden/contract`，zod 與純型別；用法與守門見 `packages/contract/AGENTS.md`）。
  - 只有 `src/node.ts` 有執行期的 zod 結構：`ServerNode`（bootstrap、同步增量、`GET /api/nodes/:id` 送出的筆記）、`ServerNodeRow`（`POST`／`PATCH /api/nodes` 回的資料列，沒有標籤與事件欄位）、
    `DraftNode`（建立／修改筆記的請求內容，後端用它驗證），以及從 `ServerNode` 推導的 `ContentNode`（前端持有的筆記：只有核心欄位必有）。
    欄位新增或移除先改 `packages/contract/src/node.ts`；`packages/backend/src/test/nodeContract.integration.test.ts` 用 `.strict()` 解析真實回應，兩邊漂移就失敗。
  - 其他主題（AI 設定、備份還原、段落與引用、白板、bootstrap、即時共編（`src/collab.ts`：房間的訊框與請求）、歷史、匯入來源、分頁、發布預覽、複習、網站設定、空間、標籤、任務專注、垃圾桶、檢視列、筆記的頁面清單）一檔一個主題，**只有型別**，兩邊都用 `import type`，不在執行期解析。
    API 回應的實際形狀由 `packages/backend/src/test/apiContract.integration.test.ts` 記到 `packages/markdown/contract/api-shapes.json`，前端 `packages/frontend/src/test/apiContract.test.ts` 核對。
  - 後端的節點查詢以 `ServerNode`／`ServerNodeRow` 當型別（只在型別層級，不對每個請求 `parse`）；前端**只准 `import type`**（zod 不進開機包，`packages/frontend/scripts/check-boot-bundle.mjs` 會擋）。
- 功能地圖：[feature-map.md](../architecture/feature-map.md)。
- 全功能盤點：[full-feature-audit.md](../research/full-feature-audit.md)。後續盤點沿用案例 ID，更新證據、狀態與缺口；測試檔存在不等於已驗證。
- 發布後端屬於 website 模組：`packages/backend/src/modules/website/`（`publishing/` 為其內部；核心經 `services/publicSite.ts` 取用，不 import 模組）。
- 寫入契約：[note-writes.md](../architecture/note-writes.md)、[domain-writes.md](../architecture/domain-writes.md)、[website-writes.md](../architecture/website-writes.md)。
- 摘錄（帶來源的引用段落；RSS 劃線，之後 PDF）：[excerpts.md](../architecture/excerpts.md)；格式與解析只在 `packages/markdown/src/excerpt.ts`。
- 同步與權限集合：[sync-protocol.md](../architecture/sync-protocol.md)、[membership-and-permission-epoch.md](../architecture/membership-and-permission-epoch.md)。
- 修改功能模組前閱讀：[後端模組](../../packages/backend/src/modules/README.md)、[前端模組](../../packages/frontend/src/modules/README.md)。

### 2026-09-13　核心設計實測（歷史）

原文自 2026-10-22 之前的 AGENTS.md 逐字搬入，只調整相對連結與標題層級；下面這條是當時的審查紀錄指標：

- 核心設計實測：[core-design-review-2026-09-13.md](../archive/core-design-review-2026-09-13.md)。
  已重現 node_type 政策旁路、鎖外授權／狀態判斷、空頁同步游標與 outbox 舊失敗結算問題；
  原審查保留缺陷證據；第十批已修復這五組問題，驗證及仍有限制見
  [core-design-fixes-2026-09-13.md](../archive/core-design-fixes-2026-09-13.md)。
