import { IDS } from "../layout-audit/seed.mjs";

// 打開一則筆記、點進內文、打字：編輯器照常拿到焦點。
export default {
  name: "點進內文打字",
  open: `?view=notes&node=${IDS.long}`,
  steps: [
    ["點進內文", async (page) => {
      await page.locator(".cm-content").first().click({ position: { x: 8, y: 8 } });
    }],
    ["打字", (page) => page.keyboard.type("多打一句。")],
  ],
};
