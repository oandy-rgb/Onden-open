import { IDS } from "../layout-audit/seed.mjs";

// 白板拖到別的地方後重新整理，要停在原地：白板自己的筆記也是上面的一張卡片，鏡頭不能把它拉回正中間。
export default {
  name: "白板重新整理後的位置",
  open: `?view=notes&node=${IDS.parent}&lens=canvas`,
  steps: [
    ["用滑鼠中鍵把白板往右下拖", async (page, { phone }) => {
      await page.locator(".react-flow__node").first().waitFor();
      await page.waitForTimeout(1500); // 打開時的鏡頭移動做完
      // 桌面打開時的縮放隨卡片排好的時機而不同：先按「顯示全部」，改前改後從同一個畫面開始。
      if (!phone) await page.getByRole("button", { name: "顯示全部" }).click();
      await page.waitForTimeout(800);
      const box = await page.locator(".react-flow__pane").boundingBox();
      const x = box.x + box.width / 2, y = box.y + box.height * 0.75;
      await page.mouse.move(x, y);
      await page.mouse.down({ button: "middle" });
      await page.mouse.move(x + 90, y + 120, { steps: 10 });
      await page.waitForTimeout(300); // 停住再放開，不帶滑行
      await page.mouse.up({ button: "middle" });
      await page.waitForTimeout(500);
    }],
    ["重新整理", async (page) => {
      await page.reload();
      await page.locator(".react-flow__node").first().waitFor();
      await page.waitForTimeout(2000);
    }, { still: "修好後重新整理前後的畫面相同" }],
  ],
};
