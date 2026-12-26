// 「這週讀到的」卡片：PDF 劃線的頁碼照介面語言顯示，筆記裡存的是不分語言的「p. 3」。
const MARK = "> 版面檢查用的一句劃線。\n>\n> — [講義](/api/media/0123456789abcdef0123456789abcdef.pdf#page=3) · p. 3\n";
export default {
  name: "PDF 劃線的頁碼",
  open: "?view=rss",
  steps: [
    ["劃過線的筆記出現在這週讀到的", async (page) => {
      const call = (path, method, body) => page.evaluate(([p, m, b]) => fetch(p, { method: m, headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.status), [path, method, body]);
      await call("/api/workspace/modules", "PATCH", { module: "rss", imported: true });
      await call("/api/nodes", "POST", { title: "讀講義", markdown: MARK });
      for (let i = 0; i < 100; i++) { if (await page.evaluate(() => fetch("/api/browser-app/state").then((r) => r.json()).then((s) => !s.unsaved))) break; await page.waitForTimeout(200); }
      await page.reload();
      await page.locator(".rss-week-from").waitFor();
    }],
  ],
};
