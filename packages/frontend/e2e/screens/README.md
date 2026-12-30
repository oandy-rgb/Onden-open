# 畫面操作腳本（改畫面的 PR 的證據）

改到畫面的 PR（哪些檔算畫面只在 `scripts/uiChangeLib.mjs`：前端與網站的 `.tsx`、`.css`，會畫東西的 `.ts`；測試不算），
證據不是手貼的截圖，而是這個資料夾裡一支**操作腳本**：打開那個畫面、照人會做的步驟點和打字。CI 用
**改前**（這個分支和 main 的分叉點）與**改後**（這個分支）兩份瀏覽器版建置各跑一次，每一步在手機 390 與桌面 1440 各拍一張，
並排成「改前｜改後｜不一樣的像素（紅）」給人看。資料是固定的假資料（`../layout-audit/seed.mjs`），不碰任何人的筆記；圖會成為公開庫的 artifact。

## 寫一支腳本（約 10 行）

在這裡放 `<名字>.mjs`，預設匯出畫面的名字、要打開的網址（假資料已經放好）、步驟。每一步是 `["給人看的名稱", (page, ctx) => …]`，
`page` 是 Playwright 的頁面，`ctx` 有 `phone`（390 寬時為 true）、`width` 與假資料的 `ids`（`../layout-audit/seed.mjs` 的 `IDS`）。
這個資料夾的 `searchNotes.mjs` 就是例子：

```js
import { listMenu } from "../browser-app/helpers/phoneShell.mjs";

export default {
  name: "搜尋筆記",
  open: "?view=notes",
  steps: [
    ["打開搜尋", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "搜尋筆記");
      } else await page.getByRole("button", { name: "搜尋筆記" }).click();
    }],
    ["打「版面」", (page) => page.keyboard.type("版面")],
    ["點結果裡的長筆記", (page) => page.getByText("版面檢查用的長筆記").first().click()],
  ],
};
```

自己先跑一次（根目錄 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`，再在 `packages/frontend`）：

```sh
npm run screens -- --dir dist-browser --out e2e/screens/out/mine e2e/screens/<名字>.mjs
```

圖在 `e2e/screens/out/mine/<名字>/390|1440/`（`out/` 不進版本庫）。

## 在 PR 說明寫上它

驗收卡後面加一段（`.github/pull_request_template.md` 有空白的）：

```md
## 畫面

- packages/frontend/e2e/screens/searchNotes.mjs
```

改的是**全域樣式**（設計 token、主題、`global.css`、字型：`scripts/uiChangeLib.mjs` 的 `GLOBAL_STYLE`）時不必寫腳本，那一段寫「聯絡表」：
CI 改跑外觀普查（`../style-census/`）的聯絡表，所有普查畫面 × 390／1440 × 淺色／深色，改前改後逐張比。

## 什麼時候會擋

| 在哪裡 | 擋什麼 |
| --- | --- |
| 驗收卡檢查（守門通道、開 PR 前的 hook、`public-push.sh`；2026-12-10 起開的 PR） | 動到畫面卻沒有「## 畫面」、沒列腳本、列的腳本不存在 |
| CI 的「Screens — before/after」（`scripts/ci/screensGate.sh`） | 改後的建置上：某一步做不到（找不到元素，每個動作最多等 10 秒）、某一步之後畫面和前一張一樣（沒反應，或看錯畫面；確實不會變的那步寫 `["名稱", fn, { still: "原因" }]`）、途中有 console 錯誤或沒接住的例外、一趟 3 分鐘還沒走完（頁面卡死）；或**每一張**都和改前一模一樣（腳本看的不是改到的畫面），除非 PR 說明有一行「畫面不變：<原因>」 |
| 合併閘門（`scripts/ci/mergeGate.sh` 第 4b 項） | 上面那個工作不是綠的；或沒有審查留言寫「畫面已看：」並逐點寫通過／不通過（有一點不通過也不行） |

**合併列車**（車班分支自己沒有 PR）：`public-push.sh` 找出車班帶著的每一張開著的 PR（head 在車班裡、還不在 main），每張寫成
「畫面要求：#N 新|舊 <它自己改到什麼>」「畫面腳本：#N <路徑>」「畫面不變：#N <原因>」帶進公開提交訊息（`scripts/uiChangeLib.mjs carry`）。
CI 逐張判斷：新的、改到畫面的那張沒附腳本才擋，2026-12-10 前開的不算；跑所有腳本的聯集；「每張都一樣」也看那張自己的腳本、自己的「畫面不變」。
「Screens — before/after」**不在**合併閘門與已知紅清單的必要工作清單（`scripts/ci/greenRunLib.sh` 的 `GREEN_RUN_REQUIRED`）裡：
合併閘門只在 PR 動到畫面時（第 4b 項）要它綠；沒動到畫面的 PR，它幾秒就過，也不影響合併。

改前的建置跑不了某一步（新畫面在 main 上還不存在）不算失敗，那一步當作「新的」。像素比對容許每個顏色差 4 以內（同一份建置連跑兩次，Chromium 畫圓角邊緣會差 1 到 3；見 `tool/compare.mjs`）。
頁面的時鐘兩邊都從同一刻起跑（當天 09:00 UTC；還沒到 09:00 時用這次開跑的時間，因為筆記的時間是真的時鐘寫的，頁面不能跑在它前面），時間軸的「現在」線、「N 分鐘前」不會因為兩次執行差了一分鐘而不同；同一份建置連跑兩次，每張圖都判為一樣（自我測試的 (c) 就是這樣做的）。

審查留言的寫法：

```md
畫面已看：
- 手機 390 搜尋結果：標題完整、沒有被蓋住，通過
- 桌面 1440 點結果打開筆記：通過
```

## 擋不住什麼

- **實機的手感**：觸控、手寫筆延遲、螢幕鍵盤、三星瀏覽器自己的平移。390 寬是 Chromium 的手機模擬，不是手機；這些仍要在業主的手機和平板各走一次，寫進驗收卡（AGENTS.md「交付紀律」）。
- 畫面「對不對」：機器只判斷有沒有反應、有沒有報錯、是不是看了改到的畫面；好不好看、合不合需求是「畫面已看：」那個人判斷的。
- 腳本沒走到的狀態（錯誤、空資料、很長的標題）：要看就寫進步驟。
- **全域樣式的聯絡表比不準**：外觀普查拍照不等資料載完、時鐘是真的（2026-12-09 實測：同一份建置連拍兩次，任務頁 390 淺色差 18.8%），
  所以聯絡表模式的「每張都一樣」幾乎不會成立、等於不擋；那時靠的是人看並排圖寫「畫面已看：」。要讓它也擋，得先讓普查等資料、固定時鐘（還沒做）。

## 檔案

| 檔案 | 責任 |
| --- | --- |
| `<名字>.mjs`（這一層） | 作者的操作腳本；只有這一層的 `.mjs` 能列在「## 畫面」 |
| `tool/run.mjs` | 在一份建置上跑腳本：開 App、放假資料（`../layout-audit/env.mjs` 的 `openApp`）、每步拍照、記下 console 錯誤（`../browser-app/walk/kit.mjs` 的 `collectProblems`） |
| `tool/compare.mjs` | 改前改後配對、像素比對（在 Chromium 的 canvas 裡，不用圖片函式庫）、並排圖、`index.html`、CI 摘要與判定；聯絡表模式比普查的每張圖 |
| `tool/selftest.mjs`、`tool/fixtures/` | 自己的負向對照：找不到元素、沒反應、console 錯誤、全部一樣沒寫「畫面不變」各自要擋，有改的要過（`npm run screens:selftest`，約 3 分鐘） |
