# 允許清單嚴格模式；規則全部保留

> 狀態：現行（最後確認 2026-12-14）
> 涵蓋：scripts/allowlist-baseline.json, scripts/allowlistLib.mjs, scripts/allowlist.mjs, scripts/checkEditedFile.mjs
> 驗證：packages/frontend/src/test/guards/allowlistRules.guard.test.ts#lists no file for any rule

| 項目 | 內容 |
| --- | --- |
| 日期 | 2026-11-01（業主決定，2026 年） |
| 實作狀態 | **實作中** |

## 決定

允許清單守門的基準必須為空（2026-11-01 時 `scripts/allowlist-baseline.json` 全部是空物件；現況見下方備註）；規則全部保留（含 import 邊界）。之後清掉各守門的舊例外清單。

## 為什麼

「還沒改」的容身處會讓違規越積越多。

## 例外

—

## 相關檔案與狀態備註

- 嚴格模式已實作：`scripts/allowlistLib.mjs` 對不在 `RATCHET_RULES` 的規則，基準有任何項目就失敗。
- 移除 `fe-app-store-reach` 的例子見 `hooks/useWorkspaceModules.ts`。並排時，工作區已經知道哪一頁在接收命令，直接交入該頁的筆記即可。這樣也避免用整個工作區的選取狀態推測作用頁。
- `SecondaryLensOutlet.tsx` 的選取來自所在頁。第二頁沒有選取時傳入空值，避免沿用第一頁的筆記。
- `NotesCenter.tsx` 不再訂閱整份工作區資料。`PaneEditor` 只比對首頁，移除原本的 `fe-app-store-reach` 和 `fe-store-inline-selector` 各一處。
- **業主 2026-11-17 決定：「例外清單全部清空」**——帶逐檔計數的規則（`RATCHET_RULES`）也要歸零、改成嚴格模式，不是例外該留著。當天的狀況（讀 `scripts/allowlist-baseline.json`）：原有五條，`fe-literal-api-write`（26 檔 61 處）與 `fe-store-write`（1 處）已歸零並移出 `RATCHET_RULES`；還在進行：`fe-app-store-reach`（85 檔 174 處 → 4 檔 4 處：`lib/useAppData.ts` 與三個網站畫面，因為 `useAppData`、`useHomeStudio`、`useSiteSetup` 的簽名收整份 `data`）、`fe-store-inline-selector`（54 檔 94 處 → 同樣 4 檔 4 處）、`be-raw-sql`（194 檔 897 處；RSS 與外部日曆的第 1 批清掉 10 檔 55 處，其餘分批改寫；合併後的檔數與處數只看基準檔，這裡不寫死，做法見 [工作指示](../research/allowlist-empty-brief-2026-11-17.md)）。現在的數字以 `scripts/allowlist-baseline.json` 為準。
- **外觀的 14 條規則是明講的例外（2026-11-17，派工指示「用今天的數量當只減不增的基準」，PR #1832）**：`fe-css-spacing`、`fe-css-line-height`、`fe-css-font-weight`、`fe-css-letter-spacing`、`fe-css-font-family`、`fe-css-border-width`、`fe-css-opacity`、`fe-css-duration`、`fe-css-easing`、`fe-css-control-height`、`fe-css-max-width`、`fe-css-focus-ring`、`fe-icon-size`、`fe-icon-stroke` 在 `RATCHET_RULES` 裡有逐檔計數（約 4,200 條），因為現有值要分很多批才搬得完（每批會讓版面位移），同時數量不能繼續增加。它們**不是**「還沒改」的容身處：搬完一種就把它的基準降到 0 並從 `RATCHET_RULES` 拿掉，與其他規則一樣回到嚴格模式。列表與規則見 [appearance-rules.md](../agents/appearance-rules.md) §三、§五。
  2026-12-06 起同一批種類也管寫在 TS／TSX 樣式物件裡的值（`fe-ts-*`，今天 109 處／24 檔，同樣只減不增；數量為 0 的種類直接是嚴格模式）。
- **`fe-set-state-in-effect` 是新加的逐檔計數規則（業主 2026-12-14 決定）**：React 的 `react-hooks/set-state-in-effect`（`eslint-plugin-react-hooks` 7），在 useEffect／useLayoutEffect 本體裡同步呼叫 setState。當天 90 檔 115 處記在基準、只減不增；不在基準的檔一處都不准（`npm run lint` 就擋），在基準的檔不能超過自己的數（`allowlistSetStateInEffect.guard.test.ts`，不看 eslint-disable）。不限制一個元件有幾個 effect。清到 0 就從 `RATCHET_RULES` 拿掉。
- **寫檔即檢查（`scripts/checkEditedFile.mjs`）在路徑有中文的機器上，2026-12-07 之前從沒擋過任何東西**：主程式判斷用 `file://` 字串比對，`~/桌面/` 會被編碼，所以永遠不相等；改成路徑比對，`prOpenGate.guard.test.ts` 禁止那種寫法（[mistakes/2026-12-07-716da117](../archive/mistakes/2026-12-07-716da117.md)）。所以業主筆電上在那之前寫進的檔，只有完整守門擋過，hook 沒有。
- 舊例外清單還沒清完（2026-11-17）：`packages/frontend/eslint-rules/module-entry-allowlist.json` 仍有項目（後端同名檔已是 `{}`）、`packages/backend/eslint-rules/dup-b2-infra-exceptions.json` 剩 `console` 一項、`packages/backend/eslint-rules/route-input-exceptions.json` 仍有逐檔計數、`scripts/dup-names-baseline.json`、`scripts/dup-near-baseline.json` 仍有內容（`scripts/dup-baseline.json` 只剩 45 位元組）。`packages/*/eslint-rules/*-allowlist.json` 這個樣式只剩 `module-entry-allowlist.json`。
- [AGENTS.md](../../AGENTS.md)「允許清單守門」
