// 程式有一部分沒有下載到（換網路、主機少了一個檔）：重新整理後說「程式沒有下載完」，不說成更新失敗（components/BrowserAppShell.tsx）。
export default {
  name: "程式沒有下載完",
  open: "?view=notes",
  steps: [
    ["少了一個程式檔，重新整理", async (page) => {
      // 這台已經留著的一份先拿掉，不然不必下載。
      await page.evaluate(async () => {
        for (const kept of await navigator.serviceWorker.getRegistrations()) await kept.unregister();
        for (const name of await caches.keys()) await caches.delete(name);
      });
      // 背景程式載不到；之後頁面自己再問一次「現在拿得到嗎」，這一次一直沒有回答（回 404 會被瀏覽器記成頁面報錯，截圖就不算數）。
      await page.context().route(/\/worker\.js(\?|$)/, (route) => (route.request().resourceType() === "fetch" ? undefined : route.fulfill({ status: 404, body: "" })));
      await page.reload();
      await page.locator(".browser-app-status h1").waitFor({ timeout: 60_000 });
    }],
  ],
};
