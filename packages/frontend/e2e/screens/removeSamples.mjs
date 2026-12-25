// 本機版移除範例筆記，其中一則範例底下放了自己的筆記：那一則要留著，畫面要說有幾則沒清，不能說「已經移除」。
export default {
  name: "移除範例筆記（底下有自己的筆記）",
  open: "?view=notes",
  steps: [
    ["在「快速上手」底下加一則自己的筆記", (page) => page.evaluate(async () => {
      const json = async (path, init) => (await fetch(path, init)).json();
      const found = await json(`/api/nodes/search?q=${encodeURIComponent("快速上手")}`);
      const rows = Array.isArray(found) ? found : found.results ?? found.nodes ?? [];
      const host = rows.find((row) => row.title === "快速上手");
      const made = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "我自己的筆記", markdown: "不能跟著範例被刪掉", parent_id: host.id }) });
      if (!made.ok) throw new Error(`加筆記失敗 ${made.status}`);
    }), { still: "只放資料，畫面不一定馬上變" }],
    ["打開本機版面板", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await page.getByRole("button", { name: /^我/ }).first().click();
      } else await page.locator(".user-chip").first().click();
      await page.getByRole("button", { name: /只存在這個瀏覽器/ }).first().click();
    }],
    ["按「移除範例筆記」", (page) => page.getByRole("button", { name: "移除範例筆記" }).click()],
    ["確認移除", async (page) => {
      await page.getByRole("button", { name: "移除", exact: true }).click();
      await page.getByText(/(所以留著沒清|範例筆記已經移除)/).first().waitFor();
    }],
  ],
};
