import { IDS } from "../layout-audit/seed.mjs";

// 白板：按「整理」，再按復原與重做。
const card = (page, words) => page.locator(".react-flow__node", { hasText: words });

export default {
  name: "白板整理後復原",
  open: `?view=notes&node=${IDS.parent}&lens=canvas`,
  steps: [
    ["拖「子筆記甲」卡片", async (page) => {
      const box = await card(page, "子筆記甲的內文").locator(".card-node-header").boundingBox();
      await page.mouse.move(box.x + 12, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 52, box.y + box.height / 2 + 120, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(800);
    }],
    ["按「整理」", async (page) => {
      await page.getByRole("button", { name: "更多工具", exact: true }).click();
      await page.getByRole("menuitem", { name: "整理", exact: true }).click();
      await page.waitForTimeout(1200);
    }],
    ["按復原", async (page) => {
      await page.getByRole("button", { name: "復原", exact: true }).click();
      await page.waitForTimeout(1200);
    }],
    ["按重做", async (page) => {
      await page.getByRole("button", { name: "重做", exact: true }).click();
      await page.waitForTimeout(1200);
    }],
  ],
};
