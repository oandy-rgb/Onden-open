// 刪除有子筆記的筆記：訊息和「最近刪除」說底下幾則一起刪了，按「復原」訊息就收掉。筆記是編的假資料。
import { IDS } from "../layout-audit/seed.mjs";
import { noteMore } from "../browser-app/helpers/phoneShell.mjs";

/** A note with two under it, saved through the app's own API. */
const seed = (page) => page.evaluate(async () => {
  const id = (n) => `00000000-0000-4000-8000-0000000e000${n}`;
  for (const [n, title, parent] of [[1, "期末報告", null], [2, "大綱", 1], [3, "參考資料", 1]]) {
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": id(n + 3) },
      body: JSON.stringify({ id: id(n), title, markdown: "", ...(parent ? { parent_id: id(parent) } : {}) }) });
    if (r.status >= 300) throw new Error(`note ${r.status}`);
  }
});

export default {
  name: "刪除有子筆記的筆記",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [
    ["打開有兩則子筆記的筆記", async (page) => {
      await seed(page);
      const url = new URL(page.url());
      url.searchParams.set("node", "00000000-0000-4000-8000-0000000e0001");
      await page.goto(url.href);
    }],
    ["打開更多動作", (page) => noteMore(page).click()],
    ["刪除", (page) => page.getByRole("menuitem", { name: /刪除/ }).click()],
    ["按復原", (page) => page.getByRole("button", { name: "復原" }).click()],
  ],
};
