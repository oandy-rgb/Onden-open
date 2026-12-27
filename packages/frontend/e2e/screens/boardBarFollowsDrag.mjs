import { IDS } from "../layout-audit/seed.mjs";

// 點一張卡片、再拖另一張：上面那列的「顏色」要上在剛拖的那張。
const card = (page, text) => page.locator(".react-flow__node", { hasText: text });

export default {
  name: "白板選取列跟著拖過的卡片",
  open: `?view=notes&node=${IDS.parent}&lens=canvas`,
  steps: [
    ["把白板縮小到看得到兩張子筆記", async (page) => {
      const box = await page.locator(".react-flow__pane").boundingBox();
      // 指著下半部的空白處；按住 Control 的滾輪在手機寬度也是縮放。
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.8);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, 70);
      await page.keyboard.up("Control");
      await page.waitForTimeout(800);
    }],
    ["點「子筆記甲」卡片", async (page) => {
      await card(page, "子筆記甲的內文").locator(".card-node-body").click();
      await page.locator(".board-selection-dock").waitFor();
    }],
    // 拖卡片的內文區：標題是可以打字的欄位，按在上面不會拖動卡片。
    ["拖「子筆記乙」卡片", async (page) => {
      const box = await card(page, "子筆記乙的內文").locator(".card-node-body").boundingBox();
      const x = box.x + 20, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 30, y + 30, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(800);
    }],
    ["在上面那列選一個顏色", async (page) => {
      await page.locator(".board-selection-dock").getByRole("button", { name: "顏色" }).click();
      await page.locator(".board-selection-colors .canvas-color-swatch").nth(1).click();
      await page.waitForTimeout(800);
    }],
  ],
};
