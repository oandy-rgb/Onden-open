// 閱讀清單：今天、昨天、更早各有文章，讀過和沒讀過各有；淺色、深色，再打開管理來源。
// 訂閱與文章是這裡編的（瀏覽器版不抓網路上的來源）。
const FEEDS = () => {
  const source = (id, title, voice, unseen) => ({ id, title, url: `https://example.com/${id}.xml`, fetch_interval_minutes: 60, last_fetched_at: null, last_error: null, auto_tag: null, embed: false, unseen, created_at: "2026-10-01T00:00:00Z", voice });
  const sources = [source("s1", "每日新聞", "media", 2), source("s2", "小林的部落格", "person", 1), source("s3", "系統程式週報", "media", 0), source("s4", "資料庫筆記", "media", 0)];
  const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const item = (id, source_id, title, days, seen) => ({ id, source_id, title, guid: id, url: `https://example.com/${id}`, excerpt: "一段編出來的摘要，用來看它和來源那一行誰比較淡、讀過之後還看不看得清楚。", published_at: ago(days), fetched_at: ago(days), seen, saved_node_id: null, image: null, media: null });
  const items = [item("i1", "s1", "今天的頭條", 0, false), item("i2", "s2", "週末讀的書", 0, true), item("i3", "s1", "昨天沒看完的那一篇", 1, false), item("i4", "s3", "排程器怎麼挑下一個行程", 6, false), item("i5", "s4", "索引為什麼沒有被用到", 9, false)];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  let real = window.fetch;
  const answer = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === "/api/rss/sources") return Promise.resolve(json({ sources, total_unseen: 3 }));
    if (url.pathname === "/api/rss/items") {
      const only = url.searchParams.get("source");
      return Promise.resolve(json({ items: only ? items.filter((i) => i.source_id === only) : items, next_cursor: null }));
    }
    const [, one, mark] = url.pathname.match(/^\/api\/rss\/items\/(i\d)(\/seen)?$/) ?? [];
    if (one) return Promise.resolve(json(mark ? {} : { ...items.find((i) => i.id === one), body: "<p>一篇編出來的文章。</p>" }));
    return real(input, init);
  };
  Object.defineProperty(window, "fetch", { configurable: true, get: () => answer, set: (next) => { real = next; } });
};

export default {
  name: "閱讀清單頁",
  open: "?view=notes",
  steps: [
    ["打開閱讀", async (page, { base }) => {
      await page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "rss", imported: true }) }));
      await page.waitForTimeout(1500);
      await page.addInitScript(FEEDS);
      await page.goto(`${base}?view=rss`);
      await page.getByText("今天的頭條").first().waitFor();
      // 頁面重開後本機副本還在開的那條提示收掉了才拍。
      await page.getByText(/正在開啟/).first().waitFor({ state: "hidden" });
    }],
    ["深色", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["打開管理來源", async (page, { phone }) => {
      await page.emulateMedia({ colorScheme: "light" });
      if (phone) {
        await page.locator(".rss-source-head").getByRole("button", { name: "更多動作" }).click();
        await page.getByRole("menuitem", { name: "管理來源" }).click();
      } else await page.getByRole("button", { name: "管理來源" }).click();
      await page.getByRole("dialog").waitFor();
    }],
    ["讀完最後一個來源的文章，回到清單", async (page, { phone }) => {
      await page.keyboard.press("Escape");
      await page.locator(".rss-source-head, .rss-source-bar").getByText("資料庫筆記").filter({ visible: true }).click();
      await page.getByText("索引為什麼沒有被用到").first().click();
      await page.getByText("一篇編出來的文章。").waitFor();
      if (phone) {
        await page.locator(".rss-article-back").click();
        await page.locator(".rss-item-list").waitFor();
      }
    }],
  ],
};
