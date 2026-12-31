// The reading page's data for the layout audit: the browser app cannot fetch feeds, so the page's /api/rss/* reads are answered here
// (one unread and one read article; made-up text). Used as `context.addInitScript(RSS_STAND_IN)`, before the app starts, like aiStandIn.mjs.
export const RSS_STAND_IN = () => {
  const day = new Date(Date.now() - 3600_000).toISOString();
  const item = (n, seen) => ({ id: `item-${n}`, title: seen ? "讀過的那一篇文章" : "還沒讀的那一篇文章", source_id: "feed-1", published_at: day, fetched_at: day, seen,
    excerpt: "摘要是一段固定的文字，用來看清單裡的排版、顏色和標點在手機上的樣子。" });
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  let real = window.fetch;
  Object.defineProperty(window, "fetch", {
    configurable: true,
    set(next) { real = next; },
    get() {
      return (input, init) => {
        const url = new URL(new Request(input, init).url, location.href);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (method === "GET" && url.pathname === "/api/rss/sources") return Promise.resolve(json({ sources: [{ id: "feed-1", title: "範例訂閱", url: "https://example.com/feed", unseen: 1 }], total_unseen: 1, latest_unseen_at: day }));
        if (method === "GET" && url.pathname === "/api/rss/items") return Promise.resolve(json({ items: [item(1, false), item(2, true)], next_cursor: null }));
        return real(input, init);
      };
    },
  });
};
