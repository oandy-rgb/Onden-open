// AI 面板的回答裡指向外面的圖片：顯示網址和「載入」按鈕，不自己抓。
import { panelScript } from "./aiPanel.mjs";

export default { ...panelScript("整理好的示意圖：\n\n![示意圖](https://example.invalid/figure.png)\n\n需要的話再展開。"), name: "AI 回答裡的外部圖片" };
