> 狀態：現行草案（2026-11-17，等業主看過）
> 涵蓋：packages/frontend/e2e/style-census/scale.mjs, packages/frontend/src/styles/tokens.css, packages/frontend/scripts/appearanceLook.mjs, packages/frontend/scripts/appearanceTokens.mjs

# 外觀規則：方向 A「安靜」

這份文件回答一件事：**畫面上每一種「會影響長相的值」，允許幾個層級、各用在哪裡、今天有沒有守門。**
它是方向 A 的規則草案；業主看過之前，數字都可以改。機器可讀的同一份刻度在
`packages/frontend/e2e/style-census/scale.mjs`，普查工具（[README](../../packages/frontend/e2e/style-census/README.md)）用它判定
「在刻度上／不在刻度上」；`selftest.mjs` 會檢查下面每一種都有一列，文件與工具不會悄悄分家。
實際量到的數字見 [style-census-2026-11-17.md](../research/style-census-2026-11-17.md)。

**這份文件與它對應的守門不改任何產品畫面。** 守門只擋「數量變多」（今天的違規數記成只減不增的基準，見 §三、§五）；把現有的值搬上刻度的工作之後分批做（每一批會讓版面位移，所以一次只動一種屬性）。

## 一、方向 A 的一句話

安靜：幾乎沒有框線，層次靠**留白與字級**，不靠框。

- 底色近白 `#fbfbfa`、字 `#1f1f1e`、次要字 `#6b6a67`、細線 `#ebeae7`（1px，只用來分區，**不圍在按鈕外面**）。
- 強調色（今天的酒紅）只用在少數地方：使用中分頁的 2px 底線、連結、送出鈕、提示框左邊 3px 的線。
- 分頁：文字＋2px 底線；**筆記的分頁與側欄的分頁是同一個元件**；分頁列高 42px。頂列 48px。
- 圖示按鈕靜止時沒有框、沒有底色。小標籤（chip）：膠囊形、淡色底、12px 字。AI 面板的提問：靠右、淡色底的方塊。
- 內文 16px／行高 1.8，欄寬上限約 640px；標題 34px 粗體；二級標題 20px。
- 觸控目標：手機與平板 44px（基準裡的 12 個畫面現況：手機 1 處、平板 28 處未達，原因見 §4.11；基準以外的畫面只量不守）。
- 深色：底 `#171716`、字 `#f1f0ec`、細線 `#2c2c2a`、強調色調亮。

**相對於業主看過的示意圖，我調整或補充的地方**（每一條都有理由，業主可以推翻）：

| 項目 | 示意圖 | 這份草案 | 理由 |
| --- | --- | --- | --- |
| 圓角 | 沒說 | 4／8／12／膠囊 | 已做（第二十七批，2026-12-01）：原本 6 種（2、4、6、12、16、膠囊），現在 4 種；`md` 6→8 讓安靜的版面柔一點，每個框變大 2px |
| 欄位的框 | 「幾乎沒有框」 | 輸入欄用 1px、**比細線深**的 `--ac-field-line`（淺色 `#878580`，對頁面底 3.36:1、對側欄 3.13:1） | 細線 `#ebeae7` 對底色只有 1.16:1，欄位會看不出在哪裡；WCAG 1.4.11 要求控制項邊界至少 3:1。2026-12-01 擁有者接受新增這個顏色，第二十九批已做 |
| 圖示線寬 | 沒說 | 一律 1.5 | 今天大多數是預設 2，少數 1.5；安靜的版面用細一點的線，且只留一種 |
| 觸控判斷 | 「手機與平板 44px」 | 依 `(pointer: coarse)`，用**實際可點大小**（含看不見的擴大範圍）判定，不依寬度、不要求畫出來的框變高 | 1280×800 的平板橫放是桌面版面，但仍是手指在點；業主真機數字要求這樣量 |
| 頂列高度 | 48px | 48px（今天是 `--ac-topbar-h: 52px`） | 照示意圖；要連動檢查 sticky 的偏移 |
| 次要字（深色） | 沒說 | `#a8a7a2`（7.4:1） | 補上深色的值 |

對比（WCAG）：淺色 字／底 15.9:1、次要字／底 5.2:1、強調色／底 6.5:1、白字／強調色底 6.5:1；深色 字／底 15.7:1、次要字／底 7.4:1、強調色／底 7.5:1。

### 手機最上面一排（擁有者 2026-12-29，只在 ≤900px；電腦版面不動）

元件是 `components/phone/PhonePageHead`，由頁面放在自己內容的最上面；高度只由它和 `styles/chrome-heights.css` 知道。

1. 最上面只有一排，高 52px，固定不動、不自動隱藏。
2. 左邊：有分頁的頁面放分頁；沒有分頁的放頁名（17px、600）。頁名在一個畫面只出現一次。
3. 右邊：最多兩個圖示加一個實心按鈕。搜尋在，少用的收進「⋯」。
4. 分頁一律是文字＋2px 強調色底線，不用膠囊、不用灰底。放不下就左右滑，右緣淡出。
5. 每一頁左右留 24px（`--ac-phone-gutter`），標題、清單、分組字、按鈕的左緣對齊同一條線，最上面那排也停在這條線上。手機各頁的樣子只有一份（`components/phone/phonePage.css`）：分組標題用 `.phone-section-heading`（跟列名同一種無襯線字、13px、半粗、`--ac-muted`；業主 2026-12-31：襯線的「只有我」「看起來不太對」），會捲動的清單底部用 `.phone-page-fade` 漸淡。版面檢查 R30 逐頁量這四件事。
   筆記清單分資料夾與筆記靠明暗：兩者都是一般字重，資料夾用 `--ac-ink`，筆記用暗一階（`--ac-ink` 30% 混 `--ac-muted`，對底色至少 4.5:1）；不畫縮排直線。資料夾旁的筆記數預設不顯示，由「設定 › 外觀」決定（`:root[data-folder-counts]`，手機與電腦同一個開關）。
   空間名是分組標題，靠近自己的筆記（第一列緊接在下面），和上一個空間隔 24px。底部導覽列上方不畫線，中間的 ＋ 收在列裡（44px、淡強調色底）。
6. 一頁最多一個實心按鈕（底部的「＋」不算）。能用間距分開就不畫線、不加框。
7. 點擊高度 44px，字級、間距、顏色只用現有 token。說明文字對比至少 4.5。
8. 打開一篇筆記時的那排（返回、AI、側欄、⋯）照舊。

## 二、怎麼讀下面的表

- 「層級」是**算出來的值**（px，基礎字級 14px 時），所以 `em`、`calc()`、`clamp()` 寫出來的東西，算出來也必須落在層級上。
- 「守門」：規則 id 與**起始基準**（今天寫死的宣告數／檔案數，只准減）。規則只擋「寫死的字面值」；「token 有幾個」由 §七 的凍結名單擋。**守門不改變任何值**：基準以內的舊寫法照舊，只是不准再多。
- 「來源」欄的數字是原始碼靜態掃描的結果（`style-census` 的 `static.mjs`），不是畫面上的次數。

## 三、總表：每一種值

| 種類（普查 id） | 層級（A） | 守門規則與起始基準 | 今天的層級數（原始碼寫死的值有幾種） |
| --- | --- | --- | --- |
| 顏色 `colour` | 見 §4.1：約 20 個 token | `fe-css-color`（只擋字面顏色，基準 0） | `--ac-*` 共 154 個名字（顏色只是一部分，另含尺寸與字體）；寫死 3 處 |
| 字級 `font-size` | 12、13、14、16、20、24、34 | `fe-css-font-size`（只擋寫死的 px，`em`／`%` 放行，基準 0） | 13 種 token 與 `em` |
| 字重 `font-weight` | 400、600、700 | `fe-css-font-weight`：**1 條／1 檔**（2026-11-30 第十五批從 279 降下來；剩與已發布網站共用的 `MarkdownRenderer.css`，網站外觀凍結；500 已全部併入 400 或 600，也不再用 `--ac-fw-medium`／`--onden-weight-medium`） | 6 種（100、400、500、600、700、900）；寫死 300 處 |
| 行高 `line-height` | 1、1.3、1.5、1.8 | `fe-css-line-height`：**7 條／7 檔**（2026-12-01 第二十八批從 25 降下來；token 的值已對齊：`--ac-lh-title` 1.3、`--ac-lh-ui` 1.5、`--ac-lh-quote` 1.8，單行按鈕與徽章用新的 `--ac-lh-tight`＝1，`--ac-lh-prose` 沒人用、已刪；筆記標題也換成 `--ac-lh-title`（1.25 → 1.3，跑過 `navigationProportions.spec.ts`，「內文離標題不超過 200px」仍成立）；剩下的：固定 px 的小圓徽章與折疊標記（行高就是徽章高度，換成比值會讓數字上下位移）；投影片的大數字 1.1；與已發布網站共用的 `MarkdownRenderer.css` 1 處）| 21 種；寫死 171 處，第二十八批後 7 處 |
| 字距 `letter-spacing` | 0、0.04em、-0.02em | `fe-css-letter-spacing`：**1 條／1 檔**（2026-11-29 第十二批從 35 降下來；剩與已發布網站共用的 `MarkdownRenderer.css`） | 1 種 |
| 字體 `font-family` | sans、serif、mono、kai（都經 token） | `fe-css-font-family`：**嚴格（0 條）**（2026-11-29 第十一批清完，已從 `RATCHET_RULES` 拿掉） | 無 |
| 間距 `spacing`（padding／margin／gap） | 2、4、8、12、16、24、32、48 | `fe-css-spacing`：**125 條／41 檔**（2026-11-30 第二十一至二十五批從 2265 降下來，五批依檔案分，同時進行；剩下的：與已發布網站共用的 `MarkdownRenderer.css`、`StepsFigure.css` 共 28 條；負的外距（擴大點擊範圍、抵消邊框、分裂按鈕兩半重疊）；簡報畫布與手寫頁圖層的版型尺寸；固定高度的列裡的對齊微調。逐條理由在 #2187–#2190、#2193 的說明） | 原本 95 種 px；現在只剩 2、4、8、12、16、24、32、48 的 `--ac-space-*`（`--ac-space-3`、`--ac-space-7` 已沒人用，之後取消） |
| 圓角 `radius` | 4、8、12、膠囊 | `fe-css-radius`（只擋寫死，基準 0） | 4 種 token（4、8、12、膠囊） |
| 邊框粗細 `border-width` | 1、2、3 | `fe-css-border-width`：**13 條／3 檔**（2026-11-30 第十九批從 575 降下來；粗細字面值換成 `--ac-border-thin`／`medium`／`thick`，1.25、1.5 → thin，4 → thick。剩下的：與已發布網站共用的 `MarkdownRenderer.css`、`StepsFigure.css` 共 10 條，網站外觀凍結；簡報畫面 `slideView.css` 3 條〔引言左線 6、10px 與步驟左線 4px〕，簡報畫布整個等比縮放，這幾條是簡報版型的設計尺寸，換成 3px 會讓大引言的線看起來太細） | 10 種（含 1.25、1.5、0.55rem）；第十九批後只剩上面三個檔 |
| 邊框樣式 `border-style` | solid、dashed | **沒有規則**：只有三種值、21 處寫死，沒有列入這一批；偵測寫法與其他規則相同，要加時再加 | solid、dashed、dotted |
| 邊框出現的位置 `border-where` | 見 §4.8 | **沒有規則，也不能有**：要知道元素是按鈕還是輸入欄、有幾邊有框，靜態掃描做不到，只能由普查看到 | — |
| 陰影 `shadow` | 無、float、modal、sheet ＋ 狀態標記 | `fe-css-shadow`（只擋寫死，基準 0） | 33 個陰影／光圈／邊條 token |
| 控制項高度 `control-height`（畫出來的） | 桌面 28、32；觸控 44 | `fe-css-control-height`：**11 條／10 檔**（2026-11-30 第十八批從 157 降下來；只看「選擇器像控制項」的 height／min-height，見 §五。剩下的是核取方塊與開關的圖形本身（14–22px，小於任何控制項高度）、色票與子白板按鈕的小方塊（18px）、手機底部列的項目（56px，刻意比觸控 44 高，等手機導覽列另外決定），以及與已發布網站共用的 `StepsFigure.css`） | 24、26、28、30、32、34、36、40、44、48… 都有 |
| 觸控目標 `tap-target`（實際可點的大小） | 觸控螢幕（`pointer: coarse`）：可點的範圍寬與高**都** ≥ 44 | `scripts/tap-target-baseline.json`：只減不增（`npm run style:census -- --check-taps`，手動，需要瀏覽器） | 真機（業主的平板）：每個畫面 60–90% 的控制項不到 44 |
| 圖示尺寸 `icon-size` | 12、16、20、24 | `fe-icon-size`：**0 處**（2026-11-30 第二十批從 336 降到 0，已轉嚴格模式；圖示元素的 `size={n}` 字面值（含 `x ? 18 : 15` 每個分支）不是這四個數字就失敗，沒有保留的例外；圖示元素＝lucide 匯入的名字、名字以 `Icon` 結尾的元件（`<Icon>`、`<k.Icon>`、`<ToolIcon>`）、指到圖示的區域名字（`const Chevron = a ? B : C`、型別 `LucideIcon`）；`size={n}` 是變數、沒寫 `size` 的預設 24 只能由普查看到，見 §五。2026-11-30 補漏洞：舊偵測器只看 lucide 匯入的字面值，漏掉動態圖示與運算式，實際還有 35 處不在四個尺寸上，已全部歸位） | `size={n}` 15 種（13、14、15、16 就占約 380 處） |
| 圖示線寬 `icon-stroke` | 1.5 | `fe-icon-stroke`：**0 處**（2026-11-30 第十七批清到 0，已轉嚴格模式；lucide 圖示的 `strokeWidth={n}` 不是 1.5 就失敗）；沒寫 `strokeWidth` 的預設 2 只能由普查看到 | 預設 2＋少數 1.5、3 |
| 層級 `z-index` | 14 個命名層（§4.13） | `fe-css-z-index`（只擋寫死，基準 0） | 27 個 `--z-*` 名字（含 `--z-local-1..7`；2026-11-19 對過 main） |
| 最大寬度 `max-width` | 320、400、560、640、720 | `fe-css-max-width`：**63 條／41 檔**（2026-11-30 第十七批從 82 降下來；所有 `max-width`，分不出是不是文字欄，見 §五。剩下的不是那五種：視窗邊距的 `calc(100vw - n)`、`calc(100% - n)`、`min(…ch, …vw)` 護欄；頭像名稱、麵包屑、標籤膠囊、縮圖、選單說明、空狀態文字等小元件的截斷寬度；`ch`／`em` 限制一行字數的說明；寬於 720 的外框〔860、56rem、48rem、1200、1320〕） | 53 種 |
| 透明度 `opacity` | 0、0.5、0.7（1 是預設） | `fe-css-opacity`：**8 條／4 檔**（2026-11-30 第十四批從 149 降下來；剩下 3 條是動畫中途的一格：`rss-enter-*` 進場的 0.4 與 `phone-ai-pulse` 呼吸的 0.35，換成 0.5 會讓動畫幾乎看不出變化；另 5 條在與已發布網站共用的 `MarkdownRenderer.css`、`StepsFigure.css`，網站外觀凍結） | 15 種（0.25–0.96）；剩 0.35、0.4（只在動畫裡） |
| 動畫時間 `transition-ms` | 120、200（0 即無動畫）；一種緩動 | `fe-css-duration`：**10 條／7 檔**；緩動 `fe-css-easing`：**11 條／8 檔**（2026-11-30 第十三批從 66、29 降下來；剩下的是刻意拉長的提示：找到的字閃一下 1.8 秒、手寫範圍標記 2.4 秒、新加的行亮 1 秒、畫布樹淡出前停 4.6 秒、登入遮罩延遲 1.5 秒出現、側欄彈開的進度線用等速，以及與已發布網站共用的 `MarkdownRenderer.css`、`StepsFigure.css`） | 原本 21 種時間；現在互動一律 `--onden-motion-fast`，面板與展開 `--ac-duration-panel`，緩動 `--onden-motion-ease` |
| 焦點框 `focus-ring` | `--ac-focus-outline`：2px 實線，外距 2（會被裁切的列用內距 -2） | `fe-css-focus-ring`：**8 條／4 檔**（2026-11-29 第十批從 44 降下來；剩下的是選取與滑過的框，以及提示訊息上跟著文字顏色的焦點框，因為提示的底色會變）（outline 的字面值，以及 `:focus` 規則裡不是焦點 token 的 box-shadow） | 8 處寫死的 outline／outline-offset（選取、滑過的框，提示訊息的焦點框） |
| 選取與滑過 `state-look` | 每種角色一種樣子（§4.19）：清單列 `--ac-selected`、分段選擇 `--ac-accent`＋`--ac-accent-ink`、分頁 `--ac-bar-bottom`、內容 `--ac-shadow-card-selected`；滑過只有 `--ac-overlay-hover` | `fe-css-state-look`：**嚴格（0 條）**（2026-12-06 第三十二批從 95 清到 0；沒有基準。例外共 21 處，都用 `appearance-ok` 逐條寫理由：實心按鈕滑過加深自己的底色 13 處、亮著的白板工具 1 處、白板卡片／連線把手／頁面文字框／歷史時間軸的內容 4 處、錄音中的危險色、色票、提示的深色底各 1 處；已發布網站的 `siteFrame.css` 凍結不管） | 選取長相 42 種、滑過 49 種；選取與滑過同色（`--ac-overlay-hover`）3 處 |
| 斷點 `breakpoint` | 600、900、1280 | `fe-css-media-width`（只擋**寬度**條件） | 3 個；`height`、`orientation` 等沒人管 |
| 容器寬度 `container-width`（`@container` 的寬度條件） | 暫沿用 600、900、1280；**容器刻度待擁有者決定** | `fe-css-container-width`：**5 條／5 檔**（凍住現況，只准減；偵測與 `@media` 是同一個函式，只是規則 id 分開，因為 `@media` 那條是嚴格模式，而容器量的是面板、卡片、對話框，不是視窗；目前 13 處 `@container`，8 處已在三個刻度上，5 處不在：1180、719、480、560、440） | 寬度條件 8 種（440、480、560、600、719、900、1180、1280） |
| 固定位置 `position-fixed` | 只准 `components/ui` | `fe-css-position-fixed` | — |
| 打開的東西的外框 `surface-frame`（第三十三批） | 彈出選單、下拉、提示泡泡、日期選擇、提示訊息卡＝一種 `float`；對話框＝一種 `modal`；底部面板＝一種 `sheet`。陰影、底、框、圓角只在 `components/ui/ui.css` 寫一次 | `fe-css-surface-frame`：**0 處**（`--ac-shadow-float`／`-modal`／`-sheet` 只准出現在 `components/ui/`；不是「打開的東西」的用法逐條用 `appearance-ok` 寫理由，見 §4.10） | 每個彈出、對話框、面板檔各寫一份，圓角 md／lg 與底色 surface／elevated 混用 |

**寫在程式裡的樣式（2026-12-06，外觀守門一）**：同一批種類也管 `.ts`／`.tsx` 裡的樣式物件，規則 id 是 `fe-ts-*`（把 `fe-css-*` 的 `css` 換成 `ts`：`fe-ts-spacing`、`fe-ts-color`…，含顏色、圓角、陰影、字級、層級、`position: fixed`）。**今天凍結 109 處／24 檔**（間距 21、圓角 13、字重 12、透明度 12、邊框粗細 10、行高 10、字體 6、字級 4、陰影 4、焦點框 2、動畫時間 1、緩動 1、顏色字面值 13），逐檔計數、只准減；其中 `fe-ts-control-height`、`fe-ts-letter-spacing`、`fe-ts-max-width`、`fe-ts-z-index`、`fe-ts-position-fixed` 今天是 0，維持嚴格模式（任何一處就失敗）。下一批「搬到統一數值」的清單就是 `scripts/allowlist-baseline.json` 裡的 `fe-ts-*`。

**這 14 條基準是待清的存量，不是許可**（擁有者 2026-11-20 決定接受「凍住現況、只准減不准增」，不算違反「例外清單全部清空」）：每一條都要有往下減的負責人或批次，搬完一種就把基準降到 0 並從 `RATCHET_RULES` 拿掉。**目前還沒有指派負責人或批次**——14 條都是空缺，由擁有者排定第一批時填在這裡（規則 → 批次 → 負責人）。

**進度（2026-12-01，外觀第十至二十五批）**：14 條裡 `fe-css-font-family`、`fe-icon-stroke`、`fe-icon-size` 清到 0，已從 `RATCHET_RULES` 拿掉、變成嚴格模式，剩 11 條還在逐檔計數；`fe-css-max-width` 82 → 63（第十七批；對話框、小對話框、頁面欄、文字欄換成 `--ac-width-*`、`--ac-list-max`、`--ac-prose-max`，不屬於五種的保留）、`fe-icon-stroke` 1 → 0（待辦勾選框的勾從 3 改 1.5）；其中 `fe-css-focus-ring` 已從 44 降到 8（剩下的理由見上表），`fe-css-letter-spacing` 35 → 1（第十二批），`fe-css-duration` 66 → 10、`fe-css-easing` 29 → 11（第十三批，剩下的理由見上表），`fe-css-opacity` 149 → 8（第十四批；其餘都換成 `--ac-opacity-disabled`／`--ac-opacity-dim`），`fe-css-font-weight` 279 → 1（第十五批，剩 `MarkdownRenderer.css` 與網站共用），`fe-css-line-height` 159 → 25（第十六批，寫死的行高換成 `--ac-lh-*`，剩下的理由見上表；第二十八批把 token 的值對齊 §4.4，加 `--ac-lh-tight`，25 → 7），`fe-css-control-height` 157 → 11（第十八批：24–30 → `--ac-control-sm`、32–38 → `--ac-control-md`、觸控與手機版面的 40／44／48 → `--ac-tap`；無條件的 44 是手機面板與觸控優先的控制項，只換成 token、像素不變；名字像控制項的容器與多行文字欄的內容高度用 `appearance-ok` 放過 3 處）；`fe-icon-size` 336 → 0（第二十批：10、11→12；13、14、15、17→16；18、22→20；26、28→24，28 是空狀態的小插圖，併入 24，沒有保留的例外），已轉嚴格模式；`fe-css-border-width` 575 → 13（第十九批：細線與欄位 → `--ac-border-thin`、焦點與使用中底線 → `--ac-border-medium`、狀態條與提示左線 → `--ac-border-thick`；只改粗細，框出現的位置不動），`fe-css-spacing` 2265 → 125（第二十一至二十五批：padding、margin、gap 換成 `--ac-space-*`，6→8、10→12 最多；剩下的理由見上表）；14 條都已開始。「減少動態」的規則原本在 `global.css` 寫了兩次（第二份誤落在手機版的 `@media` 裡），現在只有一份，和 app 自己的「減少動態」開關一起放在 `theme-tokens.css`。字體也不再讀 Tailwind 的 `--font-*` 別名（app 裡有些根本沒定義，會落到 Georgia 或繼承），一律用 `--ac-font-*`；只有與已發布網站共用的 `MarkdownRenderer.css` 照舊。

基準的數法：**一條宣告算一條**（`padding: 6px 10px` 是一條，不是兩個值），逐檔計數，記在 `scripts/allowlist-baseline.json`，只准減不准增（與 `be-raw-sql` 同一種棘輪）。新加的規則共 14 條（12 條 CSS、2 條 TSX）；`border-style`、`border-where` 沒有規則（原因見表）。**這 14 條都是「今天的數量不准再多」，不是「今天已經乾淨」**：基準以內的舊寫法照舊，要靠後續的分批搬到刻度上，每搬一批把基準降下來，降到 0 時從 `scripts/allowlistLib.mjs` 的 `RATCHET_RULES` 拿掉，變成和 `fe-css-color` 一樣的嚴格模式。

## 四、各種類的層級、用途與舊值對應

舊值 → 新值的對應是**起點**，修的批次裡逐處看（例如 6px 的間距在密集的列是 4，在卡片是 8）。

### 4.1 顏色 `colour`

今天：`tokens.css` 的 `--ac-*`；`fe-css-color` 擋字面顏色；`fe-css-legacy-token` 擋舊別名。**守門沒有管「token 夠不夠少」。**
A 的做法：保留的名字少於今天；其餘併入。

| token | 淺色 | 深色 | 用在 |
| --- | --- | --- | --- |
| `--ac-bg` | `#fbfbfa` | `#171716` | 頁面底 |
| `--ac-surface`（併入 `--ac-raised`、`--ac-code-bg`） | `#f3f2ef` | `#222220` | 淡色底：小標籤、AI 提問框、程式碼區塊、輸入欄底、側欄 |
| `--ac-elevated` | `#ffffff` | `#262624` | 選單、對話框、浮層（靠陰影分開） |
| `--ac-line` | `#ebeae7` | `#2c2c2a` | 細線：只分區 |
| `--ac-field-line`（2026-12-01 接受，第二十九批已做） | `#878580` | `#77766f` | 輸入欄的框（各底色上 3:1 以上；淺色最低 3.07:1 在輸入欄底 `--ac-raised`，深色最低 3.39:1） |
| `--ac-ink` | `#1f1f1e` | `#f1f0ec` | 內文、標題 |
| `--ac-muted`（併入 `--ac-ink-2`、`--ac-faint`） | `#6b6a67` | `#a8a7a2` | 次要字、未使用的分頁 |
| `--ac-accent`、`--ac-link` | `#9c3a48` | `#d9969a` | 強調（只有第一節那幾處）、連結 |
| `--ac-accent-ink` | `#fcfaf5` | `#221012` | 強調色底上的字 |
| `--ac-accent-soft` | `#f6e0e1` | `#3e2a2c` | 選取、使用中的淡色底 |
| `--ac-focus` | `#ae5962` | `#e5a8ac` | 焦點框 |
| `--ac-hover`、`--ac-selected`、`--ac-overlay-*` | 現有 | 現有 | 懸停、選取、按下的疊色 |
| `--ac-danger`、`-soft`；`--ac-warning`；`--ac-success`；`--ac-info` | 現有 | 現有 | 狀態（要在新底色上重驗對比，今天對 `#f8f4ec` 設計） |
| `--ac-selection`、`--ac-scrim` | 現有 | 現有 | 選取文字、遮罩 |
| `--ac-hl-*`、`--ac-pdf-*`、`--ac-pure-*` | 現有 | 現有 | **使用者內容**（螢光筆、PDF 頁面、照片），不算介面 |

取消或併入：`--ac-accent-tint-*`（7 個）、`--ac-accent-wash`／`-muted`／`-border`、`--ac-success-wash`、`--ac-purple`、
`--ac-callout-*`、`--ac-info-soft`／`warning-soft`／`success-soft`（併入 `--ac-surface` 加狀態色字）。
「半透明疊色」（同一個 token 加透明度，普查標成 `alpha:`）只允許 `--ac-overlay-*` 與 `--ac-scrim`。

**只能由普查看到**：`color-mix()` 與透明度疊出來的顏色、繼承來的顏色、編輯器（CodeMirror）自己注入的樣式、使用者內容（螢光筆、PDF、照片）。

### 4.2 字級 `font-size`

| 層級 | 用在 | 舊值 → 新值 |
| --- | --- | --- |
| 12 | 小標籤、計數、中繼資料、說明 | 11（`--ac-fs-xs`）→12；12.5（`caption`）→12；12（`--onden-text-sm`）→12 |
| 13 | 次要文字、麵包屑 | 13（`small`）→13 |
| 14 | 介面（導覽、清單、選單）、行內程式碼 | 14（`ui`）→14；`0.85em`／`0.9em` 的行內程式碼→ 14（寫成 `0.875em` 在 16px 內文裡） |
| 16 | **內文**、輸入欄（iOS 要求 ≥16）、手機的介面字、三級標題 | 15（`ui-touch`）→16；17（`prose`）→16；`--ac-fs-input` 本來就是 16 |
| 20 | 二級標題、卡片標題 | 18（`lg`）→20；20（`h3`）→20；22→20 |
| 24 | 手機筆記標題、標籤頁標題 | 24→24 |
| 34 | 筆記標題 | 32→34 |

手機版面（≤900px）的這幾種角色各只有一個來源（[global.css](../../packages/frontend/src/styles/global.css) 的 `.phone-*`），新畫面加 class、不自己挑字級：`.phone-page-title`（頁面標題：`--ac-fs-prose`＋semibold，含設定各頁與「更多」）、`.phone-list-text`（清單、樹與選單列的列名：`--ac-fs-ui-touch`＋regular，有子筆記的列也不加粗）、`.phone-small-label`（日期、來源，以及清單列裡的一行摘要；分組標題與空間名不在此，用上面的 `.phone-section-heading`：`--ac-fs-small`，照原大小寫）、`.phone-control-text`（分頁與次要按鈕：`--ac-fs-ui`；加在容器上時管裡面的按鈕）。`--ac-fs-prose` 在 ≤600px 是 16，601–900px 是 17。所以預設字級下，標題是 16 粗體（601–900px 是 17）、清單是 15 一般（擁有者 2026-12-25 在實機看過 16 覺得太大）。15 不在上表七級裡，是清單列名唯一的例外；它是既有 token，跟著「介面大小」一起放大。內文、卡片（含卡片裡的摘要）、表格、計數徽章不屬於這幾種角色。設定列右側的下拉值和列名同大：原生 `select` 仍是 16px（iOS 聚焦不放大），看得到的字由 `settings/DataRow.tsx` 的 `RowSelect` 照列名畫在上面，設定列的下拉一律用它。每一頁列了什麼記在 [phoneScreens.json](../../packages/frontend/e2e/browser-app/phoneScreens.json)，`phoneTypeSizes.mjs` 照它量；新頁面沒登記由 `phoneScreens.guard.test.ts` 擋下（頁面裡新增的清單不會被擋，要自己加進去）。手機版面的樹狀展開箭頭 ▸／▾ 用 `--ac-icon-sm`（16px）與 `--ac-ink`（同在 global.css 的手機區塊）。

13 種 → 7 種。使用者的「基礎字級」與「內文大小」設定仍然縮放整套（`--ac-fs-base` 乘數）；層級以預設 14／16 為準。

**只能由普查看到**：`em`、`%`、`calc()` 算出來的字級（`fe-css-font-size` 放行相對值）、`font:` 簡寫裡的字級、使用者設定的「基礎字級」造成的實際 px。

### 4.3 字重 `font-weight`

400（內文）、600（標籤、使用中的分頁、三級標題、二級標題）、700（筆記標題、粗體）。500→ 內文性質的用 400、標籤用 600（逐處看）；`--ac-fw-medium`、`--onden-weight-medium`（500）已淘汰（2026-12-01 第三十批，沒有引用）；100／300／900 只准出現在 `@font-face` 的可變範圍宣告。

**只能由普查看到**：`font:` 簡寫裡的字重、`<b>`／`<strong>`／`<th>` 瀏覽器預設的粗體、編輯器注入的粗體。

### 4.4 行高 `line-height`（與自己字級的比值）

1（單行的圖示按鈕、徽章）、1.3（標題）、1.5（介面）、1.8（內文、引用）。舊：1.2／1.25／1.35→1.3；1.4／1.45／1.55／1.6→1.5；1.65／1.7／1.75／1.85／1.9→1.8；`18px` 之類固定 px 改成比值。舊名 `--onden-leading-*` 已淘汰（2026-12-01 第三十批，tight→`--ac-lh-title`、snug／normal→`--ac-lh-ui`、relaxed→`--ac-lh-quote`）；只有已發布網站的 `site-tokens.css` 還留著自己的一份。

**只能由普查看到**：`font:` 簡寫裡的行高、繼承來的行高、`calc()` 算出的行高；行高是比值，實際 px 要看字級。

### 4.5 字距 `letter-spacing`

0（預設，`--onden-tracking-normal`）、0.04em（全大寫或極小的標籤，`--onden-tracking-wide`；原本是 0.06em，第十二批改成這份文件定的 0.04em）、-0.02em（標題，`--onden-tracking-tight`）。其他 0.01–0.06em、0.5px 併入這三個：第十二批把 0.03em 以上或全大寫的併入 wide，負值併入 tight，0.01–0.02em 的小寫字拿掉（回到 0）。

**只能由普查看到**：繼承來的字距、`calc()` 算出的字距。

### 4.6 字體 `font-family`

只有四個名字，且都經 token：`sans`（`--ac-font-ui`，介面）、`serif`（`--ac-font-prose`／`display`，內文與標題）、`mono`（`--ac-font-mono`）、`kai`（使用者選的楷體）。寫死的 `IBM Plex Sans`、`Fraunces` 等是舊殘留（已發布網站的樣式表用的另當別論）。

**只能由普查看到**：`font:` 簡寫裡的字體、token 的**內容**（`--ac-font-ui` 實際排出哪一個字體）、使用者選的楷體。

### 4.7 間距 `spacing`（padding、margin、gap 的每一邊）

| 層級 | 用在 |
| --- | --- |
| 2 | 圖示與文字之間的微距、列與列的細縫 |
| 4 | 緊密元件內（小標籤的上下、按鈕內圖示與字） |
| 8 | 元件內的預設、相鄰元件的預設間距 |
| 12 | 卡片與列的內距、區塊內的段距 |
| 16 | 頁面與面板的邊距（手機 gutter 也是 16）、區塊與區塊 |
| 24 | 段落群組、頁面欄的左右邊距 |
| 32 | 大區塊之間 |
| 48 | 頁面頂部／底部留白 |

舊 → 新（起點）：1→2、3→4、5→4、**6→8**（今天最多的第二名，約 450 處）、7→8、9→8、**10→12**（約 300 處）、11→12、13→12、14→16、15→16、18→16、20→24（`--ac-phone-gutter: 20` 改 16）、22→24、28→24、36→32、40→48。
`--ac-space-1..10`（2、4、6、8、12、16、20、24、32、48）改為（2、4、8、12、16、24、32、48）八級，`--ac-space-3`（6）與 `--ac-space-7`（20）取消。**已淘汰**（2026-12-01 第三十批：引用改為 `--ac-space-4`（8）與 `--ac-space-8`（24），定義已刪；其餘編號不重排）。
自動置中的外距（`margin: 0 auto`）不算。

**只能由普查看到**：`calc()` 與 `clamp()` 算出來的間距（規則看得到裡面的字面值，看不到結果）、`gap` 在 grid 的實際行距、`em` 造成的實際 px、行內 `style={{ padding }}`（TSX 沒掃）、編輯器注入的間距。

### 4.8 邊框：粗細、樣式、位置

- **粗細** `border-width`：1（細線、欄位）、2（使用中分頁的底線、焦點）、3（提示框左邊的線）。1.25／1.5→1；4、6→3 或 2（逐處看）。
- **樣式** `border-style`：`solid`；`dashed` 只給「可以放檔案」的區域。`dotted` 取消。
- **位置** `border-where`（今天沒有任何規則在談「框可以出現在哪裡」）：
  - 允許：單邊 1px 的**分隔線**；輸入欄／文字區／下拉的四邊框（`--ac-field-line`，第二十九批已換）；表格格線；`dashed` 的放置區；使用中分頁的 2px 底線；提示框左邊 3px 的線。
  - **不允許**：按鈕外面一圈框、卡片外面一圈框（改用淡色底或留白）、兩到三邊有框的盒子。
  - 例外要寫理由。**擁有者 2026-11-29 決定保留、寫成例外的兩個框**（普查的 `FRAME_EXCEPTIONS` 逐一列名，算 `ok:exception-*`，不算違規）：
    - 白板卡片的外框（`.card-node`）：卡片是內容本身，浮在白板上，拿掉框就和白板底色分不開。
    - 任務「還沒排時間」的虛線框（`.tk-unscheduled`）：虛線表示它不是時間軸上的一塊；虛線原本只給放檔案的區域，這是第二個用途。
  - **第三批（2026-11-28）已做的**：共用按鈕 `ui-btn--ghost` 與 `ui-btn--icon` 靜止時框線透明、沒有底色（框的寬度留著，版面不位移），按下的切換鈕改用 `--ac-accent` 字＋`--ac-accent-soft` 底；普查不再把**透明的框**算成框（`collect.mjs`，有自我測試）。之後幾批（2026-11-28）：第四批是側欄頂端的「＋ 排序 展開」與筆記的 ⋯；第六批是 `secondary` 按鈕與分段切換（淡色底 `--ac-overlay-hover`、選中 `--ac-overlay-selected`，擁有者選的樣子）；第七批是不走共用按鈕的自製按鈕（表格的「編輯」、提及卡片、內容衝突的還原／略過、提示訊息的動作、第三方登入、寫作模式切換）；第八批是任務的提醒按鈕與選項膠囊、帳號面板的按鈕、標籤頁的隱藏提示按鈕，以及「可以排進今天的」卡片（留底色、拿掉框）。做法都一樣：框寬留著、顏色透明，所以版面不位移。刻意留著的框：上面列的兩個例外、浮在內容上的選單與對話框。還沒處理：標籤與連結的膠囊（標籤顏色另有決定）。設定的危險操作區已在第九批改成淡紅底。

**只能由普查看到**：「邊框可以出現在哪裡」（`border-where`）——按鈕外面一圈框、卡片外面一圈框、兩到三邊有框的盒子；要知道元素的角色與哪幾邊有框，只有畫面上算出來才知道。`fe-css-border-width` 只管寫出來的粗細字面值；`border-style` 沒有規則，只能由普查看到。

### 4.9 圓角 `radius`

| 層級 | 用在 | 舊 → 新 |
| --- | --- | --- |
| 4 | 小標記、鍵盤鍵、螢光標示、核取方塊 | 2、3、4（`xs`、`sm`）→4 |
| 8 | 按鈕、輸入欄、卡片、選單項目（預設） | 6（`md`）→8；10→8 |
| 12 | 對話框、底部面板、大卡片 | 12（`lg`）、16（`xl`）→12 |
| 膠囊 | 小標籤、頭像、圓點、開關 | 999、50%→膠囊 |

6 種 → 4 種（`--ac-radius-xs` 取消，`xl` 併入 `lg`，`md` 的值 6→8）。**已做（2026-12-01，第二十七批）**；已發布網站的樣式表用自己的 `--onden-radius-*`，不動。

**只能由普查看到**：`50%`、`calc()` 與繼承的圓角（`fe-css-radius` 只擋字面值）、`overflow: hidden` 時被父層裁出的視覺圓角。

### 4.10 陰影 `shadow`

A 幾乎沒有陰影：層次靠留白與細線。

| 層級 | 用在 | 舊 → 新 |
| --- | --- | --- |
| 無 | 預設，包含卡片與按鈕 | `--ac-shadow-sm`、`--ac-shadow-bar-up` → 無（或 `--ac-edge-up` 一條細線）；`--ac-shadow-card-*`（4 個）→ 無＋`--ac-ring`（選取）＋`float`（拖動中） |
| `float` | 選單、浮層、懸浮面板 | `--ac-shadow-float`、`--shadow`→float |
| `modal` | 對話框 | `--ac-shadow-modal` |
| `sheet` | 手機底部面板 | `--ac-shadow-sheet` |
| 狀態標記 | `--ac-ring`（選取）、`--ac-bar-start`（提示框左線 3px）、`--ac-bar-bottom`（分頁底線 2px）、`--ac-edge-up` | 其餘 `--ac-ring-*`、`--ac-inset-ring*`、`--ac-bar-top`、`--ac-shadow-swatch-*`、`--ac-shadow-picker-thumb`（取色器專用，不算介面陰影，歸「使用者內容」）取消或併入 |

**打開的東西的外框（第三十三批）**：每一種只留一種，寫在 `components/ui/ui.css`，各處不再自己畫底、框、圓角、陰影：

| 種類 | 外框 | 怎麼用 |
| --- | --- | --- |
| 浮動（選單、下拉、提示泡泡、日期選擇、提示訊息卡） | `--ac-elevated` 底、細框、`--ac-radius-md`、`float` | `Popover`／`Menu` 自己帶；不是 `Popover` 的浮動物件加 `ui-surface--float` |
| 對話框 | `--ac-surface` 底、細框、`--ac-radius-lg`、`modal` | `Modal` 裡的卡片加 `ui-surface--modal`；`Sheet` 在寬螢幕的置中卡片自己帶 |
| 底部面板 | `--ac-elevated` 底、只有上框、上方 16px 圓角、`sheet` | `Sheet`（手機）、`DockedSheet`、選單改成面板時自己帶 |

選色的理由：浮動的選 `--ac-elevated`，因為所有選單（`Popover`）本來就是它，也是 `tokens.css` 註解寫的「選單、浮層」；對話框選 `--ac-surface`（現在最多的寫法）；底部面板也選 `--ac-elevated`：面板裡的格子與列用 `--ac-raised`，面板若用 `--ac-surface`，淺色只差 2、深色格子反而比面板亮，按鈕邊界就看不見（審查截圖）。內距不統一：對話框內容的內距各不相同（6 或 8），由內容自己決定；浮動的 `Popover` 本來就是 `--ac-space-2`。
提示訊息（toast）的底色跟著種類變，所以只有它保留自己的陰影宣告（`appearance-ok`）；其他提示卡（寫入失敗、新裝置、時區詢問）用浮動的一種。
`appearance-ok css-surface-frame` 只給「不是打開的東西」：畫布上的卡片與章節、小地圖、被拖起來的分頁、投影片本體、圓形按鈕、跟著文字顏色反轉的泡泡。

**只能由普查看到**：`filter: drop-shadow()`、疊出來的 `outline` 假陰影、編輯器注入的陰影。

### 4.11 控制項高度 `control-height` 與觸控目標 `tap-target`

**觸控目標用「實際量到的可點大小」判定**（業主 2026-11-17 的要求）：在 `pointer: coarse` 的裝置上，每個 button、連結、tab、輸入框、可點的列，**可點的範圍寬與高都要 ≥ 44 CSS px**；不必把畫出來的框變高，可以用看不見的擴大點擊範圍（`.tap-target` 的偽元素、外包的可點容器）達成。普查在觸控模擬下用 `elementFromPoint` 從四邊往外量，擴大的範圍算進去，所以第一批改完可以用同一個數字比前後（`tap-target`）。判斷依 `(pointer: coarse)`，不依寬度：1280×800 的平板橫放是桌面版面，仍然是手指在點。

**第一批（觸控目標）已做的**：共用零件在 `pointer: coarse` 下改——`global.css` 的擴大點擊範圍清單、`.ui-btn--icon.ui-btn--sm` 與 `.ui-segment` 的 44、側欄的列與展開箭頭（`OverviewSidebar.css`）、頂列的控制項（`AppTopbar.css`）、設定清單與搜尋框；面板拖曳邊（`.pane-resizer`）在觸控裝置上可抓範圍 24px（線仍是 2px）。守門：`scripts/tap-target-baseline.json`（Tab S9 尺寸 1204×714 與手機 390 的各畫面「不到 44」數量，只減不增；`npm run style:census -- --check-taps`，手動）。普查的量法用二分逼近邊界，所以剛好 44 的擴大範圍讀作 44，不是 43。**第三十一批（2026-12-01）已做的**：麵包屑的上層筆記名在觸控裝置上用「內距加等量負外距」補到 44 高（名字會被 `overflow` 切成 …，偽元素會被切掉；列高不變）；白板頁本子的縮放鈕、首頁歡迎橫幅的按鈕與關閉、快速記錄的「儲存」加進 `global.css` 的擴大清單。 **第三十四批（2026-12-06）已做的**：普查的量法把「不會被按到的東西」排除（`pointer-events: none`、`inert` 的預覽）；基準裡的 12 個畫面：平板 50 → 28、手機 7 → 1。基準仍只有這 12 個畫面（手機 390、平板 1204×714 各 12）：擁有者 2026-12-06 同意把基準以外量到的畫面納入基準，但併入 main 後普查跑不起來（第一次開啟已改為空白，`layout-audit/env.mjs` 的 `READY_TEXT` 等不到歡迎筆記），沒有重量，所以那些畫面還沒寫進基準，仍待 `--write-taps` 補寫；先前量到的「平板 87、手機 13 處」是併入 main 之前的數字，沒有重驗。改法一律在 `pointer: coarse` 下：圖示鈕與關閉鈕、搜尋框與設定欄位、清單列（上層選單、近旁筆記、AI 來源）長到 44；筆記頂列的「移到…」與上層名稱補高；簡報縮圖與「新增投影片」。**還沒做、留在基準的**：筆記右緣的標題小橫線（`note-edge-line`，一條 20 高，做成 44 會變成很長的條）、側欄展開箭頭（左邊貼側欄邊、右邊是標題，只有 32 寬）、白板卡片上的控制項（跟著畫布縮放，100% 縮放時是 44）、文字行內的 `[[連結]]` 與任務核取方塊（擴大會蓋到上下行）、日記時間軸上的「開始專注」。
還沒到 44 的（逐條理由）：「移到…」字（麵包屑旁，緊貼標題，向下再擴會蓋住標題的字，只向上長到 37）；標題旁的標籤與「＋」、灰字行的空間標籤（那一行刻意只留 44 高，字之間 12px，再擴會互蓋）；筆記邊緣的標題刻度（每條高 20、間隔 4，上下相鄰，高度補不到 44 又不重疊）；日記的行內筆記連結（WCAG 行內例外）；白板卡片上的小按鈕與卡片標題輸入（卡片本身會被拖動，擴大範圍會吃掉拖動區）。

真機基準（業主的 Galaxy Tab S9，`pointer: coarse`，視窗 1204×714，寬或高任一邊 <44 算不到）：

| 畫面 | 控制項 | 不到 44 |
| --- | ---: | ---: |
| 筆記（三欄，AI 分頁） | 66 | 60 |
| 筆記（功能／標籤／關係分頁） | 87–90 | 81–82 |
| 日記 | 27 | 13 |
| 任務 | 30 | 18 |
| 閱讀 | 21 | 16 |
| 設定 | 61 | 40 |

2026-12-01 第三十一批後的瀏覽器模擬量測（1204×714 與手機 390，**不是真機**，只量改到的畫面；「不到 44」前 → 後）：手機 筆記 8→5、日記 3→1、標籤頁 1→0、任務 1→0、收件匣 1→0；平板 筆記（功能／標籤／關係分頁）9→8、選了上層的樹 6→5、收件匣 8→7。上面的真機表是第一批前的數字，等業主下次在 Tab S9 重量。

最小的一批（高 24–26）：側欄頂端的「筆記／收件匣／排序／展開／＋」、日記的「還有 N 篇」、任務的「到期時提醒我」、設定的「顯示進階設定」；側欄樹的列高 32–34，展開箭頭 20×34。**這是第一批的目標**（見 PR 說明的順序）。真機另量到：九個畫面都沒有橫向捲動、沒有超出視窗的元素、沒有被硬切的文字；筆記畫面上 app 自己的字級有 7 種（11、11.05、12、12.5、13、14、15）；有框線的按鈕每個畫面 14–20 個（A 是不加框）。

**畫出來的高度 `control-height`**（桌面，`pointer: fine`）：

| 層級 | 用在 |
| --- | --- |
| 28 | 工具列、選單項目、密集的列 |
| 32 | 預設的按鈕、輸入欄 |

觸控螢幕上畫出來的高度不另設層級（只要可點範圍 ≥ 44，畫出來的可以是 32）。24、26、30、34、36、40、48 取消。
不是控制項、各自有高度的區域：頂列 48、分頁列 42、手機底部列 56（沿用，另議）。
`--ac-control-sm/md`（28／32）與 `--onden-control-sm/md`（30／36）併成前者；`--ac-row` 系列（28／32／36）併入。`--onden-control-sm/md` 已淘汰（2026-12-01 第三十批，沒有引用，定義已刪）。

**只能由普查看到**：規則只看「選擇器像控制項」的 `height`／`min-height`（元素 button／input／select／textarea／summary、`[role=button|tab|…]`、`[type=…]`、class 名含 btn／button／input／field／select／tab／chip／toggle／switch／checkbox／radio／control／pill 等字，且不含 bar／panel／list／group／row／wrap／container 這類容器字）；**看不到**：class 名沒有這些字的控制項、由 `padding` 加 `line-height` 撐出來的高度、`aspect-ratio`、JS 設的行內高度、`em`／`%` 的高度、偽元素。反過來也會誤判（名字像控制項的容器）。控制項畫出來實際多高，只有普查量得到。

### 4.12 圖示 `icon-size`、`icon-stroke`

| 層級 | 用在 | 舊 → 新 |
| --- | --- | --- |
| 12 | 小標籤與中繼資料裡的圖示 | 10、11、12→12 |
| 16 | 預設（列、按鈕、選單） | 13、14、15、16、17→16 |
| 20 | 頂列、工具列、觸控裝置的圖示按鈕 | 18、20、22→20 |
| 24 | 手機底部列、空狀態的小插圖 | 24、26→24 |

線寬一律 1.5。大於 32 的是插圖，不算圖示。

**共用常數（`lib/iconSize.ts`）這批還不建**：規則的契約是「字面值落在四個數字」，常數要等「搬圖示」的一批把數百處 `size={16}` 一起改成常數、規則才能改成「任何字面值」；這批只補偵測漏洞並把剩下 35 處歸位，建了常數也不會有呼叫者用。

**只能由普查看到**：沒有寫 `size` 的圖示（lucide 預設 24）、沒有寫 `strokeWidth` 的預設線寬（2）、`size={n}` 的 n 是變數（運算式裡的數字字面值檢查看得到）、CSS 設的 `width`／`height`、不是 lucide 的 SVG、`currentColor` 以外的繪製細節。**暫時的契約**：圖示常數（`lib/iconSize.ts`）會跟第一批搬圖示的改動一起建立，在那之前規則只擋不在 12／16／20／24（線寬 1.5）上的字面值，常數出現後改成「任何字面值」並重算基準。

### 4.13 層級 `z-index`

保留 14 個命名層（先前寫 13 是我數錯）：`--z-base`(0)、`--z-local-1..4`、`--z-sticky`(10)、`--z-dropdown`(30)、`--z-bar`(100)、`--z-kb-toolbar`(120)、`--z-floating-panel`(300)、`--z-toast`(400)、`--z-popover`(1000)、`--z-drawer`(4000)、`--z-gate`(9999)。
併入：`--z-raised`(20)→sticky；`--z-pane-float`(40)、`--z-pane-overlay`(50)、`--z-pane-top`(60)→dropdown；`--z-local-5..7`→`--z-local-4`；`--z-board-menu`(200)→floating-panel；`--z-notice-low`(350)、`--z-notice-top`(420)→toast；`--z-pane-expand`(900)、`--z-backdrop`(999)→popover；`--z-bubble`(3000)→popover。
**這個併法會改變誰蓋住誰，每併一個要用 layout-audit 的 R1（可點的東西被蓋住）逐畫面驗。**

**只能由普查看到**：實際誰蓋住誰（層疊上下文）、`position: fixed` 之外的堆疊（`isolation`、`transform` 形成的新層）；併層要用 layout-audit 的 R1 驗。

### 4.14 最大寬度 `max-width`

| 層級 | 用在 |
| --- | --- |
| 640 | 內文欄（`--ac-prose-max`） |
| 720 | 頁面欄與清單（今天 `--ac-page-column` 744 與 `--ac-list-max` 720 併成 720；2026-12-01 第三十批已淘汰 `--ac-page-column`，引用改 `--ac-list-max`） |
| 560／400 | 一般對話框／小對話框（確認、重新命名） |
| 320 | 側欄與右側面板的寬度上限、選單 |

`100%`、`100vw`、`none` 不算。

**只能由普查看到**：規則擋所有 `max-width` 的 px／rem／ch／em 字面值，**分不出是不是文字欄**（`%`、`vw`、`none` 不算）；`width`、`flex-basis`、`min()`／`clamp()` 設出的欄寬、元素實際排出來的寬度。

### 4.15 透明度 `opacity`

0／1（淡入淡出的兩端，不算）、0.5（停用）、0.7（拖動中的殘影、已完成而淡化的項目）。優先用顏色 token，不靠透明度做層次。舊：0.25–0.6→0.5；0.65–0.96→0.7。

**只能由普查看到**：`opacity` 以外讓東西變淡的方法（`color-mix`、`rgba` 的 alpha、`filter`）、繼承與疊加的透明度、動畫中途的值。

### 4.16 動畫 `transition-ms`

120ms（懸停、焦點、顏色變化）、200ms（面板、底部面板、展開收合）；緩動只有 `--onden-motion-ease`（進）與 `--onden-ease-leave`（出）。
80／100／150／160／180→120；250→200。無限循環的載入動畫（spinner、進度條）不算。使用者設定「減少動態」時全部歸零（沿用 `html[data-reduce-motion]`）。

**只能由普查看到**：`transition: all` 等沒寫出來的預設緩動（`ease`）、`animation-delay`／`transition-delay`（沒掃）、JS 的 Web Animations、`calc()` 算出的時間；`infinite` 的循環動畫不受限。

### 4.17 焦點框 `focus-ring`

只有一種：`outline: var(--ac-focus-outline)`（2px 實線，焦點色），外距 `--ac-focus-offset`（2px）；會被裁切的列用 `--ac-focus-inset`（-2px）。
全站鍵盤焦點的預設在 `styles/global.css`（按鈕、連結、欄位、`[tabindex]`），元件不用自己寫。**焦點不用 `box-shadow`**：高對比模式（forced-colors）會拿掉陰影。
欄位外面有框的（搜尋框、看板的快速新增）由框畫 `outline`、欄位自己 `outline: none`；**不要只為了「滑鼠點了不要框」寫 `outline: none`**，那會連鍵盤的框一起關掉。
版面檢查 R19 在真的瀏覽器裡按 Tab 走每個畫面，停到的元素不是剛好一圈就失敗。指標點出來的焦點不畫圈：`styles/global.css` 的 `:focus-visible[data-pointer-focus]` 用 `!important`，元件自己的 `:focus-visible` 不用管，也不准用陰影環或 `!important` 的 outline（守門：`dup-b2-ui`）。

**只能由普查看到**：瀏覽器預設的焦點框（沒寫任何規則的元素）、元件庫（CodeMirror、xyflow）自己畫的焦點、`outline` 以外的焦點指示（背景色變化）、`:focus` 規則以外的元素實際有沒有看得見的焦點。

### 4.18 斷點 `breakpoint`

600（手機）、900（以下用手機版面）、1280（桌面）；不新增。觸控大小跟著 `(pointer: coarse)`，不跟寬度。`fe-css-media-width` 只管 `@media` 的 `width` 條件；`@container` 的寬度條件由 `fe-css-container-width` 用同一個函式讀（刻度未決，見 §三；建議：容器沿用 600／900／1280，但允許把 440、480、560 這類「窄面板」併成 600，719 併成 600 或 900，1180 併成 900 或 1280，由擁有者決定每個容器的併法）；`height`、`orientation`、`hover`、`pointer`、`prefers-*` 目前沒有規則（原始碼裡 `pointer: coarse` 40 處、`hover: none` 11 處、`prefers-reduced-motion` 22 處）。

### 4.19 選取與滑過 `state-look`

**每種角色只有一種樣子；選取永遠不能和滑過同一個樣子；已選取的項目被滑過，仍是選取的樣子**（salt.md 的結論：每一種狀態只有一種樣子、滑過≠選取、一個「選中」記號）。

| 角色 | 例子 | 樣子 |
| --- | --- | --- |
| A 列的「目前這一個」 | 樹、清單、選單項目、側欄、結果列、鍵盤游標所在的列；「目前在哪裡／目前的檢視」：頂列模式、編輯／分割／預覽（`Segmented`）、側欄與資訊面板的開關（開著時） | 底色 `--ac-selected`、字 `--ac-ink`；不再另加左邊的色條或框 |
| B 選中／按下 | 工具列裡按下的工具、篩選膠囊、檢視切換按鈕（實心 accent 只留給這些，不用在「目前在哪裡」） | 底色 `--ac-accent`、字 `--ac-accent-ink` |
| C 目前這一頁 | 筆記分頁、面板分頁（同一種） | 字 `--ac-ink`＋底線 `--ac-bar-bottom`，不加底色 |
| D 內容的選取 | 白板卡片、手寫的顏色色票 | `--ac-shadow-card-selected`、`--ac-shadow-swatch-chosen*`（屬於內容，保留） |
| E 滑過 | 以上所有東西 | 只有底色 `--ac-overlay-hover`；字色不變 |

規則看的是選擇器**最後一段**（元素本身；`:not()`、`:has()`、偽元素不算）：含 `[aria-selected=true]`、`[aria-checked=true]`、`[aria-current]`、`[aria-pressed=true]`、`[data-state=active|on|checked]`、`.is-active／.is-selected／.is-current`、`.x--active／--selected／--current`、`.active／.selected／.current` 的是「選取」，含 `:hover` 的是「滑過」。同一條規則兩者都有（`.a:hover, .a.active`）就一定違規，要拆成兩條；被選取的列要滑過時維持選取的樣子，寫成 `.a.active, .a.active:hover`。
`background`、`background-color`、`box-shadow` 只准上表的 token 與 `transparent`／`none`；字面顏色、`color-mix()`、`--ac-accent-soft` 都違規。

**偵測器只擋 token、不分角色**：`--ac-selected` 與 `--ac-accent` 對任何選取規則都放行，清單列該用哪個、工具列按下該用哪個，靠上表與審查，不是守門保證的。偵測器的選取選擇器（`appearanceLook.mjs` 的 `STATE_SELECTOR`）與強制色彩規則（`ui.css`）的選擇器是兩份清單，新增選取記號時要兩邊一起改，以偵測器為準。

**例外**（`/* appearance-ok css-state-look: 理由 */`，逐條）：實心按鈕（主要、危險、確認）滑過是加深自己的底色，不能換成淡色；錄音中的危險色；色票滑過要看到自己的顏色；深色底的提示。已發布網站的 `siteFrame.css` 凍結。
`--ac-accent-soft` 還有別處在用（沒有併掉）：標籤、徽章與提示的底色，不是選取；`--ac-selected` 與 `--ac-accent-soft` 幾乎同色的問題，這批只讓選取不再讀 `--ac-accent-soft`，併掉要等其他用途也搬完。
**強制色彩模式**（高對比，#2060）：底色會被系統拿掉，所以 `components/ui/ui.css` 的一條 `@media (forced-colors: active)` 給所有選取／按下／目前的東西加一圈系統選取色（`Highlight`）的內框，A、B、C 共用這一處。

## 五、守門怎麼做

**同一套機制，沒有第二套**：偵測寫在 `packages/frontend/scripts/appearanceLook.mjs`（CSS 用 postcss，TSX 用 TypeScript 的語法樹），
`allowlist/css.ts`、`allowlist/fileRules.ts` 接成 `fe-css-*`／`fe-icon-*` 規則，由 `allowlist.guard.test.ts` 逐檔計數、對 `scripts/allowlist-baseline.json` 比對，
`scripts/checkEditedFile.mjs` 的寫檔即檢查也自動涵蓋；外觀普查的 `static.mjs` 讀**同一個偵測函式**，所以「守門數到的」和「普查說原始碼寫了什麼」不會分家。
錯誤訊息和 `fe-css-color` 一樣來自 `scripts/entrypoints.catalog.json` 的項目（需求、請用、寫法、取代）。

契約和既有規則相同：**一個字面值出現在該用 token 或允許關鍵字的地方**。每條規則的細節：

| 規則 | 什麼算違規 | 放行 | 要改用 |
| --- | --- | --- | --- |
| `fe-css-spacing` | `padding`／`margin`／`gap`（含 `-top`／`-inline-start` 等分邊與邏輯屬性）裡 var() 以外的非 0 長度（px、rem、em、%…，`calc()` 裡的也算） | 0、`auto`、`var()` | `--ac-space-*` |
| `fe-css-line-height` | `line-height` 的數字或長度字面值 | `normal`、`inherit`、`var()` | `--ac-lh-*` |
| `fe-css-font-weight` | `font-weight` 的數字或 `bold` 等字 | `var()`；`@font-face` 內的範圍宣告 | `--ac-fw-*`（regular／semibold／bold） |
| `fe-css-letter-spacing` | `letter-spacing` 的非 0 長度 | 0、`normal`、`var()` | `--onden-tracking-*` |
| `fe-css-font-family` | `font-family` 的字體名（含 `monospace` 等通用名） | `var()`、`inherit`；`@font-face` 內 | `--ac-font-ui`／`prose`／`mono`／`kai` |
| `fe-css-border-width` | `border`、`border-top` 等簡寫與 `border-*-width` 裡的長度或 `thin`／`medium`／`thick`（顏色函式裡的數字不算） | 0、`none`、`var()` | `--ac-border-thin`／`medium`／`thick` |
| `fe-css-opacity` | `opacity` 不是 0、1、100% 的字面值 | 0、1、`var()` | `--ac-opacity-disabled`（0.5）、`--ac-opacity-dim`（0.7） |
| `fe-css-duration` | `transition`、`transition-duration`、`animation`、`animation-duration` 裡非 0 的時間字面值 | 0、`var()`；含 `infinite` 的循環動畫 | `--onden-motion-fast`（120ms）、`--ac-duration-panel`（200ms） |
| `fe-css-easing` | 同上屬性與 `*-timing-function` 裡的 `ease`／`ease-in`／`ease-out`／`ease-in-out`／`linear`／`cubic-bezier()`／`steps()` | `var()`；循環動畫 | `--onden-motion-ease`、`--onden-ease-leave` |
| `fe-css-control-height` | **選擇器像控制項**的 `height`／`min-height`／`block-size` 的 px／rem 字面值（定義與看不到的見 §4.11） | `var()`、`auto`、`%`、`em`、0 | `--ac-control-sm`／`md`（28／32）、`--ac-tap`（44） |
| `fe-css-max-width` | `max-width`／`max-inline-size` 的 px／rem／em／ch 字面值（分不出是不是文字欄） | `%`、`vw`、`none`、`var()` | `--ac-prose-max`（640）、`--ac-list-max`（720）、`--ac-width-sm`／`md`／`lg`（320／400／560） |
| `fe-css-focus-ring` | `outline`、`outline-offset`、`outline-width`、`outline-style` 的長度或線型字面值；`:focus`／`:focus-visible`／`:focus-within` 規則裡沒有引用「名字含 focus 的 token」的 `box-shadow` | `none`、0、`var()`；`box-shadow: none` | `outline: var(--ac-focus-outline)` 加 `--ac-focus-offset`／`--ac-focus-inset` |
| `fe-css-surface-frame` | `box-shadow` 引用 `--ac-shadow-float`、`--ac-shadow-modal`、`--ac-shadow-sheet`（偵測 `surfaceFrameShadows`，寫在 `appearanceLook.mjs`） | `components/ui/`（與 `fe-css-position-fixed` 同一份主人表）；宣告正上方的 `appearance-ok css-surface-frame: <理由>` | `ui-surface--float`／`--modal`，或 `Popover`、`Modal`、`Sheet` 本身 |
| `fe-css-state-look` | 選取規則或 `:hover` 規則（看元素本身）的 `background`／`background-color`／`box-shadow`：滑過用了 `--ac-overlay-hover` 以外的值，或選取用了 `--ac-selected`／`--ac-accent`／`--ac-bar-bottom`／卡片與色票選取 token 以外的值（含 `--ac-overlay-hover`、字面顏色、`color-mix()`） | `transparent`、`none`、繼承類關鍵字；`appearance-ok` 附理由 | 角色表見 §4.19 |
| `fe-icon-size` | 圖示元素（lucide 匯入、`...Icon` 元件、指到圖示的區域名字）的 `size={n}`（或 `size="n"`、`x ? 18 : 15` 的每個數字）字面值，**不是 12、16、20、24** | 變數；不是圖示的元件（`<Background size={1}>`） | 12／16／20／24（常數 `lib/iconSize.ts` 之後建立） |
| `fe-icon-stroke` | 同上的圖示元素的 `strokeWidth` 字面值，**不是 1.5** | 變數 | 1.5 |

**誤判時的例外（只有這一種寫法）**：規則猜錯（例如名字像控制項的容器）時，在那一條宣告正上方寫 `/* appearance-ok <規則 id>: <理由> */`（理由至少 6 個字，沒有理由不算數；只放過那一條規則、那一條宣告）。它留在 diff 裡讓審查看得到；其他放行方式（owners 表、改基準）不適用於這 12 條 CSS 規則。

**寫在程式裡的樣式（`fe-ts-*`）**：`tsStyleLooks`（同在 `appearanceLook.mjs`）找出 CodeMirror 的 `EditorView.theme`／`baseTheme` 與 `HighlightStyle.define` 的參數、任何叫 `style` 或 `*Style` 的屬性與 JSX 屬性（React 的 `style`、@xyflow 的 `handleStyle`、`defaultEdgeOptions.style`…）、型別是 `CSSProperties` 的物件（變數、`as`、回傳型別、`useMemo<CSSProperties>`）；每個屬性把 camelCase 轉成 CSS 名、數字照 React 當 px（`lineHeight`、`fontWeight`、`opacity`、`zIndex` 等不加單位），
交給**同一個** `declarationLooks`／`basicRule` 判斷，不另寫數值規則（顏色、圓角、陰影、字級、層級的判斷原本寫在 `allowlist/css.ts`，現在搬到 `basicRule`，CSS 與 TS 共用）。CodeMirror 主題裡的選擇器（`".cm-button"`）照樣餵給控制項高度的「選擇器像控制項」判斷。
程式裡其他地方的顏色字面值（`#rrggbb`、`rgb()`、`hsl()`…，整個字串就是顏色）也算 `fe-ts-color`；本身就是資料的檔案（墨水調色盤、卡片色、站台設定、匯出 pptx、匯入器…）列在 `owners.ts` 的 `TS_COLOR_DATA_OWNERS`，每檔一句理由，並登記在唯一入口清單的 `data-colours`。
一條宣告一次計數、放行寫法與 CSS 相同：`/* appearance-ok ts-spacing: <理由> */` 寫在該屬性正上方。為什麼用獨立的 id 而不是併進 `fe-css-*`：顏色、圓角、陰影、字級、層級的 CSS 規則已是 0 的嚴格模式，其他的 CSS 基準也在減少中，併進去會讓它們變大、棘輪就擋下來。
**已知缺口**（只能由普查看到）：變數與運算式算出來的值（`padding: gap`）、`style` 以外的名字（xyflow 節點本身的 `zIndex`、`strokeWidth` 沒有規則）、`el.style.x = …` 與 `setProperty` 的賦值、字串拼出來的 CSS（`cssText`）、具名顏色字（`"white"`）只在樣式屬性裡看、程式裡獨立的字串不看。

不受規則管的檔案與既有規則一樣：`CSS_EXEMPT`（token 檔、已發布網站的樣式、列印樣式、`components/siteFrame/`）。
**token 沒有對應 TSX 常數之前**，兩條圖示規則放行落在刻度上的數字（上面表中的「暫時」）；其餘 12 條 CSS 規則的 token 都已存在
（新增的只有定義，沒有任何地方在用，所以不改變任何算出來的樣式：`--ac-fw-semibold`、`--ac-border-*`、`--ac-opacity-*`、`--ac-duration-panel`、`--ac-width-*`、`--ac-icon-*`、`--ac-icon-stroke`）。

**還沒做**：對已有規則的五種（顏色、字級、圓角、陰影、層級）把「只准 token」升級成「只准刻度內的 token」——這需要先決定 A 的值（§六），§七 的凍結名單先擋住 token 變多。

**普查的比對模式**（擋守門看不到的）：`node e2e/style-census/run.mjs --compare <舊的 report.json>` 在量完之後比對每一種的「不在刻度上」次數，任何一種變多就結束碼 1；
加 `--against <新的 report.json>` 只比兩份檔案、不開瀏覽器。報告裡的 `summary` 是機器可讀的摘要（量測範圍與每種的 `total`／`off`／`offDistinct`）。
**不接 CI**：要先 `ONDEN_PEER_TRANSPORT=0 npm run build:browser`（和 CI 一樣），完整跑約 19 分鐘、需要瀏覽器；範圍（寬度×主題）不同的兩份報告不能比，只比兩邊都量到的畫面。建議在每一批搬刻度的改動前後各跑一次。

## 六、還要業主決定的

1. ~~圓角 `md` 6→8 是否接受~~：2026-12-01 擁有者接受（都按建議），第二十七批已做。
2. 手機底部列高度（56）與密度設定（compact／spacious 目前改的是列高 24／36）要不要保留。
3. 欄位框 `--ac-field-line` 是否接受多一個顏色：2026-12-01 擁有者接受（都按建議），第二十九批已做。
4. 已發布網站的樣式表（`published-site.css`、`site-tokens.css` 與共用的 `MarkdownRenderer.css`）不跟著 A，這點是否維持。

## 七、token 名單（凍結）

守門擋「寫死的值」，不擋「token 變多」：字級曾有 13 種、圓角 6 種、層級 22 個，每個都合法。`appearanceTokens.guard.test.ts` 補上這一半：
`tokens.css` 與 `theme-tokens.css` 定義的每一個自訂屬性必須在下面的名單裡（依種類），**新增一個名字就失敗**。
名單只有一份來源：`scripts/appearance-token-baseline.json`（棘輪檔，新增名字需要擁有者的 `ratchet-override`）；下面這段由 `npm run appearance:tokens` 從它產生，測試比對兩者相同。
要新增層級：先在這份文件決定它是哪一種的第幾級，再改 JSON、跑指令，並說明為什麼既有的不能用。名單可以變短（刪掉的 token 不會讓守門失敗）。
種類由名稱前綴決定（`--z-*`＝層級、`--ac-fs-*`＝字級…），其餘依值：含顏色的是顏色，指向顏色名字的也是；剩下的是 `other`（版面尺寸）。

<!-- appearance-tokens:begin（由 npm run appearance:tokens 從 scripts/appearance-token-baseline.json 產生，不要手改） -->

- `border-width`（3）：`--ac-border-medium`、`--ac-border-thick`、`--ac-border-thin`
- `colour`（64）：`--ac-accent`、`--ac-accent-border`、`--ac-accent-hover`、`--ac-accent-ink`、`--ac-accent-muted`、`--ac-accent-soft`、`--ac-accent-tint-24`、`--ac-accent-tint-3`、`--ac-accent-tint-38`、`--ac-accent-tint-54`、`--ac-accent-tint-7`、`--ac-accent-tint-70`、`--ac-accent-tint-85`、`--ac-accent-wash`、`--ac-bg`、`--ac-callout-example`、`--ac-callout-quote`、`--ac-code-bg`、`--ac-danger`、`--ac-danger-soft`、`--ac-elevated`、`--ac-faint`、`--ac-field-line`、`--ac-focus`、`--ac-hint-color`、`--ac-hl-blue`、`--ac-hl-green`、`--ac-hl-orange`、`--ac-hl-purple`、`--ac-hl-red`、`--ac-hl-yellow`、`--ac-hover`、`--ac-hue-red`、`--ac-hue-spectrum`、`--ac-info`、`--ac-info-soft`、`--ac-ink`、`--ac-ink-2`、`--ac-line`、`--ac-link`、`--ac-link-deep`、`--ac-muted`、`--ac-overlay-hover`、`--ac-overlay-press`、`--ac-overlay-selected`、`--ac-overlay-subtle`、`--ac-pdf-area-edge`、`--ac-pdf-area-fill`、`--ac-pdf-highlight`、`--ac-pdf-highlight-solid`、`--ac-pure-black`、`--ac-pure-white`、`--ac-purple`、`--ac-raised`、`--ac-scrim`、`--ac-selected`、`--ac-selection`、`--ac-success`、`--ac-success-soft`、`--ac-success-wash`、`--ac-surface`、`--ac-warning`、`--ac-warning-soft`、`--accent`
- `control-height`（7）：`--ac-control-md`、`--ac-control-sm`、`--ac-row`、`--ac-row-compact`、`--ac-row-touch`、`--ac-tap`、`--onden-tap`
- `easing`（2）：`--onden-ease-leave`、`--onden-motion-ease`
- `focus-ring`（3）：`--ac-focus-inset`、`--ac-focus-offset`、`--ac-focus-outline`
- `font-family`（15）：`--ac-font-display`、`--ac-font-kai`、`--ac-font-mono`、`--ac-font-prose`、`--ac-font-sans`、`--ac-font-serif`、`--ac-font-ui`、`--font-display`、`--font-ui`、`--onden-font-body`、`--onden-font-display`、`--onden-font-mono`、`--onden-font-ui`、`--onden-ui-font-family-editor`、`--onden-ui-font-size-base`
- `font-size`（17）：`--ac-fs-base`、`--ac-fs-caption`、`--ac-fs-h3`、`--ac-fs-input`、`--ac-fs-lg`、`--ac-fs-prose`、`--ac-fs-slide-body`、`--ac-fs-small`、`--ac-fs-title`、`--ac-fs-title-sm`、`--ac-fs-ui`、`--ac-fs-ui-touch`、`--ac-fs-xs`、`--onden-text-base`、`--onden-text-sm`、`--onden-text-sm2`、`--onden-text-xs`
- `font-weight`（6）：`--ac-fw-bold`、`--ac-fw-regular`、`--ac-fw-semibold`、`--onden-weight-bold`、`--onden-weight-normal`、`--onden-weight-semibold`
- `icon`（5）：`--ac-icon-lg`、`--ac-icon-md`、`--ac-icon-sm`、`--ac-icon-stroke`、`--ac-icon-xs`
- `letter-spacing`（4）：`--onden-tracking-normal`、`--onden-tracking-snug`、`--onden-tracking-tight`、`--onden-tracking-wide`
- `line-height`（4）：`--ac-lh-quote`、`--ac-lh-tight`、`--ac-lh-title`、`--ac-lh-ui`
- `max-width`（5）：`--ac-list-max`、`--ac-prose-max`、`--ac-width-lg`、`--ac-width-md`、`--ac-width-sm`
- `opacity`（2）：`--ac-opacity-dim`、`--ac-opacity-disabled`
- `other`（11）：`--ac-hint-style`、`--ac-page-gutter`、`--ac-panel-w`、`--ac-phone-gutter`、`--ac-topbar-h`、`--ac-tree-w`、`--onden-note-font`、`--onden-note-font-min`、`--onden-note-title-scale`、`--onden-ui-density-row-pad`、`--onden-ui-density-scale`
- `radius`（4）：`--ac-radius-full`、`--ac-radius-lg`、`--ac-radius-md`、`--ac-radius-sm`
- `shadow`（31）：`--ac-bar-bottom`、`--ac-bar-start`、`--ac-bar-start-thin`、`--ac-bar-top`、`--ac-edge-up`、`--ac-inset-ring`、`--ac-inset-ring-drop`、`--ac-inset-ring-thin`、`--ac-ring`、`--ac-ring-focus`、`--ac-ring-halo`、`--ac-ring-halo-wide`、`--ac-ring-soft`、`--ac-ring-thin`、`--ac-ring-wide`、`--ac-shadow-bar-up`、`--ac-shadow-card-editing`、`--ac-shadow-card-hover`、`--ac-shadow-card-lifted`、`--ac-shadow-card-selected`、`--ac-shadow-float`、`--ac-shadow-modal`、`--ac-shadow-picker-thumb`、`--ac-shadow-sheet`、`--ac-shadow-sm`、`--ac-shadow-swatch-chosen`、`--ac-shadow-swatch-chosen-panel`、`--ac-shadow-swatch-gloss`、`--ac-shadow-swatch-rim`、`--ac-shadow-thumb`、`--shadow`
- `spacing`（8）：`--ac-space-1`、`--ac-space-10`、`--ac-space-2`、`--ac-space-4`、`--ac-space-5`、`--ac-space-6`、`--ac-space-8`、`--ac-space-9`
- `transition-ms`（4）：`--ac-duration-panel`、`--onden-motion-base`、`--onden-motion-fast`、`--onden-motion-instant`
- `z-index`（27）：`--z-backdrop`、`--z-bar`、`--z-base`、`--z-board-menu`、`--z-bubble`、`--z-drawer`、`--z-dropdown`、`--z-floating-panel`、`--z-gate`、`--z-kb-toolbar`、`--z-local-1`、`--z-local-2`、`--z-local-3`、`--z-local-4`、`--z-local-5`、`--z-local-6`、`--z-local-7`、`--z-notice-low`、`--z-notice-top`、`--z-pane-expand`、`--z-pane-float`、`--z-pane-overlay`、`--z-pane-top`、`--z-popover`、`--z-raised`、`--z-sticky`、`--z-toast`

<!-- appearance-tokens:end -->
