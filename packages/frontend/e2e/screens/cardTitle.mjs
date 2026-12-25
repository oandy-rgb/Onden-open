import { IDS } from "../layout-audit/seed.mjs";

// 卡片標題打到一半，把白板縮到只剩標題（沒有離開欄位），重新整理後新標題要還在。
const card = (page) => page.locator(".react-flow__node", { hasText: "子筆記甲的內文" });

export default {
  name: "白板卡片標題",
  open: `?view=notes&node=${IDS.parent}&lens=canvas`,
  steps: [
    ["點「子筆記甲」卡片的標題，在後面打字", async (page, { phone }) => {
      const header = card(page).locator(".card-node-header");
      // 觸控時第一下只選取卡片，第二下才進標題。
      if (phone) await header.click({ position: { x: 24, y: 8 } });
      await (phone ? header.click({ position: { x: 24, y: 8 } }) : card(page).locator(".card-node-title-input").click());
      await card(page).locator(".card-node-title-input:focus").waitFor();
      await page.keyboard.press("End");
      await page.keyboard.type("改名");
    }],
    ["用滾輪把白板縮到只剩標題", async (page) => {
      const box = await page.locator(".react-flow__pane").boundingBox();
      // 指著下半部的空白處；按住 Control 的滾輪在手機寬度也是縮放。
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.7);
      await page.keyboard.down("Control");
      for (let i = 0; i < 20 && !(await page.locator(".card-node-title-only").count()); i++) {
        await page.mouse.wheel(0, 200);
        await page.waitForTimeout(250);
      }
      await page.keyboard.up("Control");
      await page.locator(".card-node-title-only").first().waitFor();
    }],
    ["重新整理", async (page) => {
      await page.reload();
      await page.locator(".react-flow__node").first().waitFor();
      await page.waitForTimeout(1500);
    }],
  ],
};
