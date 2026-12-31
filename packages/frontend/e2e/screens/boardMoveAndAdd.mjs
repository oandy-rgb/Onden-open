import { IDS } from "../layout-audit/seed.mjs";

// 白板：拖一張卡片、從「加入既有筆記」放一則筆記上去、重新整理後兩者都還在。
const card = (page, words) => page.locator(".react-flow__node", { hasText: words });

export default {
  name: "白板搬卡片與加筆記",
  open: `?view=notes&node=${IDS.parent}&lens=canvas`,
  steps: [
    ["拖「子筆記甲」卡片", async (page) => {
      const header = card(page, "子筆記甲的內文").locator(".card-node-header");
      const box = await header.boundingBox();
      await page.mouse.move(box.x + 12, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 52, box.y + box.height / 2 + 60, { steps: 8 });
      await page.mouse.up();
    }],
    ["打開「加入既有筆記」", async (page) => {
      await page.locator('button[title="加入既有筆記"]').click();
      await page.locator(".canvas-add-popover").waitFor();
    }],
    ["加入「簡報用筆記」", (page) => page.locator(".canvas-add-item", { hasText: "簡報用筆記" }).click()],
    ["重新整理", async (page) => {
      await page.reload();
      await card(page, "子筆記甲的內文").waitFor();
      await card(page, "第一頁").waitFor();
      await page.waitForTimeout(1500);
    }, { still: "重新整理後和重新整理前一樣，才表示位置和卡片都存住了" }],
  ],
};
