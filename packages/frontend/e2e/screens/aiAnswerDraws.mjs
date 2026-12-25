// AI 面板裡的回答畫得出什麼：流程圖、逐步圖、表格、公式、提示框，很寬的圖在自己的框裡捲，畫不出的圖附原文。
// 走法和 aiPanel.mjs 一樣：固定資料裡沒有 AI，所以打開模組後把面板讀的兩個請求換成假的（一個可用的 AI、一則編出來的回答）。
// 只在這支腳本的瀏覽器裡換，不寫進任何資料。
import { panelScript } from "./aiPanel.mjs";

const F = "```";
const REPLY = [
  "### 一、流程", "", `${F}mermaid`, "flowchart TD", "  A[開始] --> B{找到了嗎}", "  B -- 是 --> C[回傳位置]", "  B -- 否 --> D[範圍減半]", "  D --> B", F, "",
  "### 二、逐步", "", "````steps", "在排好的陣列裡找 7。", "",
  "## 看中間", `${F}js`, "let lo = 0, hi = 4;", "const mid = (lo + hi) >> 1; // 2，這一行故意寫得很長很長，看它是不是在自己的框裡左右捲動", F,
  "## 找右半邊", `${F}js`, "let lo = 0, hi = 4;", "lo = mid + 1; // 3", F, "````", "",
  "### 三、比較", "", "| 方法 | 時間 | 要先排序 |", "| --- | --- | --- |", "| 線性搜尋 | $O(n)$ | 不用 |", "| 二分搜尋 | $O(\\log n)$ | 要 |", "",
  "$$", "T(n) = T(n/2) + O(1)", "$$", "", "> [!warning]", "> 陣列沒排序時，二分搜尋會給錯答案。", "",
  "### 四、很寬的圖", "", `${F}mermaid`, "flowchart LR", "  A[讀入資料] --> B[檢查格式] --> C[排序資料] --> D[二分搜尋] --> E[整理結果] --> G[回傳給使用者]", F, "",
  "### 五、寫壞的圖", "", `${F}mermaid`, "flowchart LR", "  A -->", F, "",
  "### 六、每步有圖", "", "````steps", "## 開始", `${F}mermaid`, "flowchart LR", "  a[3] --> b[8]", F,
  "## 插入 5", `${F}mermaid`, "flowchart LR", "  a[3] --> n[5] --> b[8]", F, "````", "", "以上。",
].join("\n");

const panel = panelScript(REPLY);
/** Bring the answer's heading to the top of the panel (the same words in both builds). */
const show = (title) => [`捲到「${title}」`, (page) =>
  page.locator(".note-ai-text h3", { hasText: title }).evaluate((el) => el.scrollIntoView({ block: "start" }))];

export default {
  ...panel,
  name: "AI 的回答畫出圖",
  steps: [...panel.steps, show("流程"), show("逐步"), show("比較"), [...show("很寬的圖"), { still: "高的桌面面板在上一步就捲到底了，很寬的圖已經在畫面上" }], [...show("寫壞的圖"), { still: "高的桌面面板在上一步就捲到底了，寫壞的圖已經在畫面上" }],
    [...show("每步有圖"), { still: "高的桌面面板在前面就捲到底了，每步有圖已經在畫面上" }], ["下一步", (page) => page.locator(".md-steps").last().getByRole("button", { name: "下一步" }).click()]],
};
