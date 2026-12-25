// 閱讀：打開一篇訂閱文章按「存成筆記」，這台算好的筆記 id 已被別的筆記占用（伺服器回 409）。
// 瀏覽器版沒有抓訂閱的伺服器，所以把訂閱、文章與存檔三個請求換成假的（和 aiPanel.mjs 同一個做法：包住 window.fetch，
// 只在這支腳本的瀏覽器裡換）：帶 id 的存檔回 409，不帶 id 的回新筆記。
const SOURCE = { id: "11111111-1111-4111-8111-111111111111", title: "每日新聞", url: "https://example.com/feed.xml", fetch_interval_minutes: 60,
  last_fetched_at: null, last_error: null, auto_tag: null, embed: false, unseen: 1, created_at: "2026-10-01T00:00:00Z" };
const ITEM = { id: "22222222-2222-4222-8222-222222222222", title: "一篇長文章", source_id: SOURCE.id, guid: "g1", url: "https://example.com/1",
  published_at: "2026-10-17T00:00:00Z", fetched_at: "2026-10-17T00:00:00Z", seen: false, saved_node_id: null, excerpt: "摘要", image: null };

export default {
  name: "訂閱文章存檔",
  open: "?view=notes",
  steps: [
    ["打開一篇訂閱文章", async (page, { base }) => {
      await page.evaluate(async () => {
        const r = await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "rss", imported: true }) });
        if (!r.ok) throw new Error(`開啟訂閱模組失敗：${r.status}`);
      });
      await page.addInitScript(([source, item]) => {
        let current = window.fetch.bind(window);
        const answer = (body, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
        Object.defineProperty(window, "fetch", {
          configurable: true,
          set: (next) => { current = next; },
          get: () => {
            const below = current;
            return (input, init) => {
              const request = input instanceof Request ? input : null;
              const url = new URL(request ? request.url : String(input), location.href);
              const path = url.pathname;
              if (path === "/api/rss/sources") return answer({ sources: [source], total_unseen: 1, module_default: null });
              if (path === "/api/rss/items") return answer({ items: [item], next_cursor: null });
              if (path === `/api/rss/items/${item.id}`) return answer({ ...item, body: `<p>${"這是文章的內文。".repeat(60)}</p>` });
              if (path === `/api/rss/items/${item.id}/seen`) return answer({ id: item.id });
              if (path === `/api/rss/items/${item.id}/save`) {
                return "node_id" in JSON.parse(String(init?.body ?? "{}"))
                  ? answer({ error: "node id is taken; mint a new one" }, 409)
                  : answer({ id: item.id, node_id: "33333333-3333-4333-8333-333333333333" }, 201);
              }
              return below(input, init);
            };
          },
        });
      }, [SOURCE, ITEM]);
      await page.goto(`${base}?view=rss`);
      await page.getByRole("button", { name: /一篇長文章/ }).click();
    }],
    ["按「存成筆記」", (page) => page.getByRole("button", { name: /存成筆記/ }).first().click()],
  ],
};
