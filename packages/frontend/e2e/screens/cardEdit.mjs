import { IDS } from "../layout-audit/seed.mjs";

// 在白板上編輯一張卡片：雙擊進編輯、打字、按別的地方存起來。
export default {
  name: "白板卡片編輯",
  open: `?view=notes&node=${IDS.parent}&lens=canvas`,
  steps: [
    ["雙擊「子筆記甲」卡片的內文", async (page) => {
      await page.locator(".react-flow__node", { hasText: "子筆記甲的內文" }).locator(".card-node-preview").dblclick();
      await page.locator(".card-node .cm-content").waitFor();
    }],
    ["打字", (page) => page.keyboard.type("多打一句。")],
    ["按白板空白處，回到預覽", (page) => page.locator(".react-flow__pane").click({ position: { x: 8, y: 8 } })],
  ],
};
