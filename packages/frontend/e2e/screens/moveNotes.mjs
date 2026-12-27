// 兩台裝置都搬了同一段：筆記上方的提示行、清單、段落旁的小記號、「知道了」。兩台裝置各搬過的狀態在一份建置上做不出來，所以同步回應多帶的那一欄是固定的假資料；
// 畫面、資料層與同步那一段是真的。
const TEXT = "## 讀書計畫\n\n週三做習題 1 到 5。\n\n週一讀第一章。\n\n週五整理筆記，把這週不懂的地方列出來。\n\n考前一天只看清單。\n";
const NOTES = [
  { key: `${"0123456789abcdef".repeat(4)}:0`, kind: "moved_twice", preview: "週一讀第一章。" },
  { key: `${"0123456789abcdef".repeat(4)}:1`, kind: "join_lost", preview: "週五整理筆記，把這週不懂的地方列出來。" },
];
const line = (n) => `有 ${n} 處搬動照較晚的一次放`;

export default {
  name: "兩台裝置都搬了同一段",
  open: "?view=notes",
  steps: [
    ["打開合併過的筆記", async (page, { ids, base }) => {
      await page.evaluate(async ({ id, text }) => {
        const r = await fetch(`/api/nodes/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "讀書計畫", markdown: text }) });
        if (!r.ok) throw new Error(`PATCH → ${r.status}`);
      }, { id: ids.childA, text: TEXT });
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await page.locator(".note-heading").first().waitFor();
      await page.evaluate(({ id, notes }) => {
        const real = window.fetch.bind(window);
        window.fetch = async (input, init) => {
          const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
          const answer = await real(input, init);
          if (url.pathname !== "/api/sync" || !answer.ok) return answer;
          return new Response(JSON.stringify({ ...(await answer.json()), move_notes: [{ note_id: id, notes }] }), { status: 200, headers: { "content-type": "application/json" } });
        };
        window.dispatchEvent(new Event("online"));
      }, { id: ids.childA, notes: NOTES });
      await page.getByText(line(2)).waitFor();
      if (await page.locator(".cm-content").count()) await page.locator(".cm-move-mark").nth(1).waitFor(); // 手機先開成閱讀，記號在編輯時才有
    }],
    ["按段落旁的記號（手機按提示行），清單打開", async (page) => {
      const mark = page.locator(".cm-move-mark").first();
      await (await mark.count() ? mark : page.getByText(line(2))).click();
      await page.getByText("這一段在兩台裝置上被搬到不同地方，照較晚搬的放。").waitFor();
    }],
    ["深色", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["按第一則的知道了", async (page) => {
      await page.emulateMedia({ colorScheme: "light" });
      await page.getByRole("button", { name: "知道了" }).first().click();
      await page.getByText(line(1)).waitFor();
    }],
    ["按完最後一則，提示行和記號都不見", async (page) => {
      await page.getByRole("button", { name: "知道了" }).click();
      await page.getByText(line(1)).waitFor({ state: "detached" });
      await page.locator(".cm-move-mark").waitFor({ state: "detached" });
    }],
  ],
};
