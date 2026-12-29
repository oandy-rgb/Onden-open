// 手機關係圖：資料夾（有子筆記的筆記）先收成一個點、點了展開；圖例收進「顯示」；從筆記過來時它的資料夾是開的。
export default {
  name: "關係圖的資料夾",
  open: "?view=graph",
  steps: [
    ["打開關係圖", async (page) => {
      await page.locator(".all-cards-graph-wrap canvas").waitFor();
      await page.waitForTimeout(9000);
    }, { still: "打開網址就已經在關係圖上" }],
    ["展開資料夾", async (page, { phone }) => {
      // A canvas point has no element; its button in the list for screen readers does the same.
      if (phone) await page.getByRole("button", { name: /^展開有子筆記的父筆記/ }).dispatchEvent("click");
      await page.waitForTimeout(9000);
    }, { still: "電腦版面沒有收合" }],
    ["打開「顯示」", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "顯示", exact: true }).click();
    }, { still: "電腦版面的圖例本來就在圖上" }],
    ["看孫筆記的關係圖（資料夾自動打開）", async (page, { base, ids }) => {
      await page.keyboard.press("Escape");
      await page.goto(`${base}?view=graph&node=${ids.deepChild}`);
      await page.locator(".all-cards-graph-wrap canvas").waitFor();
      await page.waitForTimeout(9000);
    }],
  ],
};
