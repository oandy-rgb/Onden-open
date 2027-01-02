// 先選 {{task}} 再打標題：字落在方框和任務圖示之間、這一行是任務；`/` 清單裡只做方框的那一項叫「核取清單」。
export default {
  name: "先選任務再打標題",
  open: "?view=notes",
  steps: [
    ["打開筆記，在新的一行打 {{ 選任務", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.childB}&lens=editor`);
      const editor = page.locator(".cm-content[contenteditable='true']").first();
      await editor.waitFor();
      await editor.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("{{");
      await page.locator(".slash-menu-item").first().waitFor();
      await page.keyboard.press("Enter");
    }],
    ["打標題", (page) => page.keyboard.type("買牛奶")],
    ["在另一則打 /清單，看只有方框的那一項叫什麼", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      const editor = page.locator(".cm-content[contenteditable='true']").first();
      await editor.waitFor();
      await editor.click();
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      await page.locator(".slash-menu-item", { hasText: /清單/ }).first().waitFor();
    }],
  ],
};
