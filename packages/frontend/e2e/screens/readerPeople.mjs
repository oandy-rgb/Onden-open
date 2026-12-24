// 閱讀：來源列的「個人」標籤只看個人寫作者的來源。訂閱與文章是這裡編的（瀏覽器版不抓網路上的來源）。
const FEEDS = () => {
  const source = (id, title, voice) => ({ id, title, url: `https://example.com/${id}.xml`, fetch_interval_minutes: 60, last_fetched_at: null, last_error: null, auto_tag: null, embed: false, unseen: 1, created_at: "2026-10-01T00:00:00Z", voice });
  const sources = [source("s1", "每日新聞", "media"), source("s2", "小林的部落格", "person")];
  const item = (id, source_id, title, excerpt) => ({ id, source_id, title, excerpt, guid: id, url: `https://example.com/${id}`, published_at: "2026-10-02T00:00:00Z", fetched_at: "2026-10-02T00:00:00Z", seen: false, saved_node_id: null, image: null, media: null });
  const items = [item("i1", "s1", "今天的頭條", "一則編出來的新聞。"), item("i2", "s2", "週末讀的書", "“A Declaration” 是一篇編出來的摘要。")];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  let real = window.fetch;
  const answer = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === "/api/rss/sources") return Promise.resolve(json({ sources, total_unseen: 2 }));
    if (url.pathname === "/api/rss/items") return Promise.resolve(json({ items: url.searchParams.get("voice") === "person" ? items.slice(1) : items, next_cursor: null }));
    return real(input, init);
  };
  Object.defineProperty(window, "fetch", { configurable: true, get: () => answer, set: (next) => { real = next; } });
};

export default {
  name: "閱讀的「個人」標籤",
  open: "?view=notes",
  steps: [
    ["打開閱讀", async (page, { base }) => {
      await page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "rss", imported: true }) }));
      await page.waitForTimeout(1500);
      await page.addInitScript(FEEDS);
      await page.goto(`${base}?view=rss`);
      await page.getByText("今天的頭條").first().waitFor();
    }],
    // 改前的建置叫「聲音」，同一支腳本要兩邊都能跑。
    ["只看個人寫作者", (page) => page.getByRole("button", { name: /^(個人|聲音)$/ }).click()],
  ],
};
