// iPhone 那一類瀏覽器（鍵盤只縮可視區、不縮版面）打字：正在打的那一行要在格式列上面。
// 鍵盤是假的：把 visualViewport 的高度縮 300px，再蓋一塊灰色代表鍵盤（只在手機寬度）。模擬，不是實機。
const KEYBOARD = 300;

export default {
  name: "鍵盤上面打字",
  open: "?view=notes",
  steps: [
    ["打開長筆記", async (page, { ids }) => {
      const url = new URL(page.url());
      url.searchParams.set("node", ids.long);
      await page.goto(url.href);
      await page.locator(".md-editor-cm .cm-content[contenteditable='true']").first().waitFor();
    }],
    ["點最後一行", async (page) => {
      await page.evaluate(() => (document.querySelector(".obsidian-main") ?? document.scrollingElement).scrollTo(0, 1e6));
      await page.waitForTimeout(500);
      await page.evaluate(() => [...document.querySelectorAll(".md-editor-cm .cm-line")].at(-1).scrollIntoView({ block: "center" }));
      await page.locator(".md-editor-cm .cm-line").last().click();
    }],
    ["鍵盤升起後接著打", async (page, { phone }) => {
      if (phone) {
        await page.evaluate((keyboard) => {
          const full = window.innerHeight;
          Object.defineProperty(window.visualViewport, "height", { get: () => full - keyboard, configurable: true });
          window.visualViewport.dispatchEvent(new Event("resize"));
          const cover = document.body.appendChild(document.createElement("div"));
          cover.textContent = "（模擬的鍵盤）";
          cover.style.cssText = `position:fixed;left:0;right:0;bottom:0;height:${keyboard}px;background:#bbb;z-index:9999;text-align:center;pointer-events:none`;
        }, KEYBOARD);
        await page.waitForTimeout(1500);
      }
      await page.keyboard.press("Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("鍵盤開著時接著打的這一行");
      await page.waitForTimeout(800);
    }],
  ],
};
