// 閱讀清單頁：訂閱很少、畫面裝得下時，往上滑不該動。
export default {
  name: "閱讀清單",
  open: "?view=rss",
  steps: [
    ["打開閱讀功能", async (page) => {
      await page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "rss", imported: true }) }));
      for (let i = 0; i < 100; i++) { if (await page.evaluate(() => fetch("/api/browser-app/state").then((r) => r.json()).then((s) => !s.unsaved))) break; await page.waitForTimeout(200); }
      await page.reload();
      await page.locator(".reading-hub .rss-reader").waitFor();
    }],
    ["往下捲到底", (page) => page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)), { still: "改好後清單頁裝得下，捲不動；改前會多捲 64px" }],
  ],
};
