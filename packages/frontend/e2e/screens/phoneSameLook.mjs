// 手機的筆記清單和閱讀清單、日程、日記並排看：左右緣、分組標題、底部淡出、讀過與沒讀的標題。淺色和深色都走。
// 筆記清單應該和改前一模一樣；電腦（1440）也不該變。閱讀的訂閱和文章是這裡編的（瀏覽器版不抓網路上的來源）。
const FEEDS = () => {
  const source = (id, title, unseen) => ({ id, title, url: `https://example.com/${id}.xml`, fetch_interval_minutes: 60, last_fetched_at: null, last_error: null, auto_tag: null, embed: false, unseen, created_at: "2026-10-01T00:00:00Z", voice: "media" });
  const sources = [source("s1", "每日新聞", 8), source("s2", "系統程式週報", 0)];
  const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
  const titles = ["今天的頭條", "週末讀的書", "昨天沒看完的那一篇", "排程器怎麼挑下一個行程", "索引為什麼沒有被用到", "虛擬記憶體的分頁表", "讀寫鎖什麼時候比較慢", "一次當機的追查紀錄", "編譯器的暫存器配置", "快取一致性的小例子"];
  const items = titles.map((title, i) => ({ id: `i${i}`, source_id: i % 2 ? "s2" : "s1", title, guid: `i${i}`, url: `https://example.com/i${i}`, excerpt: "一段編出來的摘要，用來看它和來源那一行誰比較淡、讀過之後還看不看得清楚。", published_at: ago(i < 2 ? 0 : i < 4 ? 1 : 6), fetched_at: ago(i < 2 ? 0 : i < 4 ? 1 : 6), seen: i % 3 === 1, saved_node_id: null, image: null, media: null }));
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  let real = window.fetch;
  const answer = (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === "/api/rss/sources") return Promise.resolve(json({ sources, total_unseen: 8 }));
    if (url.pathname === "/api/rss/items") return Promise.resolve(json({ items, next_cursor: null }));
    return real(input, init);
  };
  Object.defineProperty(window, "fetch", { configurable: true, get: () => answer, set: (next) => { real = next; } });
};

const notes = async (page, phone) => {
  if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
};

export default {
  name: "手機各頁同一個樣子",
  open: "?view=notes",
  steps: [
    ["淺色：筆記清單", (page, { phone }) => notes(page, phone), { still: "手機上要先打開清單；清單本身和改前一樣" }],
    ["深色：筆記清單", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["深色：閱讀清單", async (page, { base }) => {
      await page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "rss", imported: true }) }));
      await page.waitForTimeout(1500);
      await page.addInitScript(FEEDS);
      await page.goto(`${base}?view=rss`);
      await page.getByText("今天的頭條").first().waitFor();
      await page.getByText(/正在開啟/).first().waitFor({ state: "hidden" });
    }],
    ["淺色：閱讀清單", (page) => page.emulateMedia({ colorScheme: "light" })],
    ["淺色：日程", async (page, { base }) => { await page.goto(`${base}?view=tasks`); await page.getByRole("region", { name: "任務行事曆" }).waitFor(); }],
    ["淺色：日記", (page) => page.getByRole("tab", { name: "日記" }).click()],
  ],
};
