# 提案：圖片編輯怎麼做

> 狀態：提案（2026-11-30）。**只寫文件，不含程式**；唯一已實作的是「點圖片不再移動游標」與「點一下選取這張圖」（框起來），其餘都是建議。
> 其他 App 的行為出自各自說明文件與搜尋摘要，沒有逐一在實機驗證；Craft 查無官方資料，標為「未查證」。

## 1. 現況與問題

筆記裡獨占一行的 `![alt](url)` 由 `ImageWidget`（CodeMirror block replace widget）畫成圖片。
它原本 `ignoreEvent() { return true; }`：編輯器不處理事件，瀏覽器就在 contenteditable 裡自己放游標，
實測在平板上落到文件最後一行，鍵盤跳出、畫面捲走。現在改成按下時不交給瀏覽器放游標，點圖片只「選取」（外框）。

目前對圖片能做的事：長按或點圖片右側空白，顯示原始 `![..](..)`。沒有看大圖、縮放、標題、換圖、刪除。

## 2. 其他產品：點圖片會怎樣

| 產品 | 點／觸控 | 能做的操作 | 來源 |
|---|---|---|---|
| Notion | 懸停顯示工具列；選取後可按空白鍵全螢幕 | 拖兩側邊縮放、對齊（左中右）、說明文字、全螢幕、取代、行動版「檢視原圖」 | [Notion 說明](https://www.notion.com/help/images-files-and-media) |
| Bear | Mac 懸停出現右下角把手；iOS 長按選單 | 拖把手縮放（會對齊同篇其他圖寬）、iOS 選單有標註、裁切、分享、複製、改名、刪除 | [Bear FAQ](https://bear.app/faq/working-with-photos-gifs-pdfs-and-other-attachments/)、[Bear 部落格](https://blog.bear.app/2026/04/bear-beyond-text-working-with-images-pdfs-and-more/) |
| Obsidian（內建） | 點圖片進入原始碼；縮放寫在語法 `![[a.png\|300]]`、`\|640x480` | 寬度（語法）、拖曳選取；沒有內建看大圖 | [討論串：縮放](https://forum.obsidian.md/t/resize-embedded-content-ii/107645/2)、[Resizer 外掛](https://community.obsidian.md/plugins/resizer) |
| Obsidian 外掛 | Image Toolkit：點圖片開預覽 | 縮放、平移、旋轉、翻轉、反相、複製；已有外掛自稱取代它因其不再維護；Image Embed Kit／Resizer 加拖曳把手並把大小寫回語法 | [Image Toolkit](https://community.obsidian.md/plugins/obsidian-image-toolkit)、[Image Zoom](https://community.obsidian.md/plugins/image-zoom)、[Image Embed Kit](https://community.obsidian.md/plugins/image-embed-kit) |
| Apple 備忘錄 | iPad 點照片出標記圖示 | 標記（手寫／Apple Pencil 畫在圖上）、Mac 可裁切；預覽大小是「小／大圖片」的整體設定，不是單張縮放 | [Mac：標記附件](https://support.apple.com/guide/notes/apdef7f74190/mac)、[iPad 使用手冊](https://support.apple.com/en-au/guide/ipad/ipad48c80318/ios) |
| Google 文件 | 點選出圖片工具列 | 文繞圖、裁切、取代、替代文字（Ctrl+Alt+Y）、旋轉、大小 | [Google 說明](https://support.google.com/docs/answer/97447?hl=en)、[裁切／旋轉](https://www.howtogeek.com/781076/how-to-crop-rotate-and-adjust-images-in-google-docs/) |
| Craft | 未查證（搜尋沒有官方文件） | — | — |

共通模式：
1. **點一下＝選取**（出框、出工具列），不是進入文字編輯；要看原始碼是另一個明確動作。
2. 縮放的主流做法是拖把手，觸控版常改成選單。Obsidian 把大小**存在語法裡**，所以純文字可攜。
3. 看大圖是獨立的全螢幕檢視（縮放、平移）；標註與裁切多半是另一個編輯畫面，不是直接改在筆記裡。
4. 沒有一家把「在圖片上方／下方插入文字」做成圖片工具；這靠選取後按方向鍵或點圖片旁的空白。

## 3. 對 Onden 的建議

原則：觸控優先（平板為主）、Markdown 檔案仍是真相、每個操作都走既有領域寫入與復原。

### 3.1 能存在 markdown 裡的屬性

| 屬性 | 建議表示 | 理由 |
|---|---|---|
| 替代文字／標題 | 沿用 `![標題](url)` 的方括號 | 已是標準語法，其他 Markdown 工具讀得到 |
| 寬度 | `![標題\|300](url)`（Obsidian 慣例，與 `\|640x480` 相容） | 匯入匯出 Obsidian 筆記不必轉換；解析在 `@onden/markdown`，前後端同一份 |
| 對齊 | 先不做 | 現在圖片是單獨成行的區塊，對齊價值低；等有圖文並排需求再議 |
| 裁切 | 不存在語法；產生新的媒體檔，並把 url 換成新檔 | 裁切是破壞性資料，原圖保留在媒體庫 |

### 3.2 與手寫層、標註的關係

手寫層是白板／頁面上獨立的向量筆跡。**不把筆跡烤進圖片**：標註（標記）建議做成圖片上方的一層墨水，
以圖片為座標原點存放，圖片縮放時同比例縮放；圖片本身不變、可隨時移除標註。
這與白板的 `InkEngine` 共用，不另寫第二套（見 [decisions-canvas.md](../../agents/decisions-canvas.md)）。
第一版只做看大圖，標註留到第三階段，先確認儲存格式。

### 3.3 分階段與驗收條件

**階段 0（本批已做）：點圖片不跳走**
- 驗收：筆記中間的圖片，觸控點一下，游標不動、鍵盤不出現、畫面不捲、圖片仍是圖片、圖片出外框。
  `e2e/browser-app/imageTap.mjs`（桌機與手機模擬）；平板實機待補。

**階段 1：選取後的工具列＋看大圖＋刪除＋原始碼**
- 選取後在圖片旁出現工具列：看大圖、編輯原始碼、刪除。看大圖為全螢幕，可雙指縮放、平移，返回鍵關閉。
- 驗收：每個按鈕單手可點（點擊目標足夠大）；刪除只刪那一行並可用既有復原救回；
  離線與已保存的回饋走既有保存契約；鍵盤彈出時工具列不被蓋住；選取狀態在撤銷、同步重畫後不殘留。

**階段 2：寬度與標題**
- 觸控用預設尺寸選單（小／中／大／原寬）加數字；桌機另有拖把手。寫成 `|寬度`；標題直接編輯方括號文字。
- 驗收：往返（編輯→存檔→重載→匯出 Markdown）寬度不變；Obsidian 匯入的 `|300` 正確顯示；
  舊版客戶端看到的只是帶 `|300` 的標題，不壞；高度估算（`estimateImageLineHeight`）跟著寬度，捲動不跳。

**階段 3：換圖、標註、裁切**
- 換圖保留寬度與標題；裁切與標註先出各自的小設計草圖（資料格式、復原、與手寫層的座標），再實作。
- 驗收：換圖後原圖不從媒體庫消失（可復原）；標註可整層移除；筆記匯出時標註行為有明寫（只匯出原圖，或烤進另存的圖）。

### 3.4 未決定、需要業主回答

1. 看大圖要不要允許從筆記外（閱讀模式、分享頁）也能用？
2. 寬度用 Obsidian 的 `|300`（像素）還是百分比？像素在手機與桌機顯示不同，建議階段 2 時以「不超過欄寬」為準。
3. 標註要不要進階段 3，或獨立成白板的功能？

### 3.5 這份提案沒做的事

沒有在實機上操作其他 App；未實作階段 1 以後任何功能；未評估大圖在離線時的載入。
