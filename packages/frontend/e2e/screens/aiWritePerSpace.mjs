// AI 在每個空間的權限：空間與成員裡點 AI，打開它在某個空間的選單，有「直接寫／建議／只能看」；選直接寫會先問。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

const post = (page, path, body) => page.evaluate(async ([p, b]) => {
  const r = await fetch(p, { method: b.method ?? "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b.body) });
  if (!r.ok) throw new Error(`${p}：${r.status} ${await r.text()}`);
  return r.json();
}, [path, body]);

export default {
  name: "AI 在每個空間的權限",
  open: "?view=notes",
  steps: [
    ["做一個空間和一個 AI", async (page) => {
      await post(page, "/api/workspace/modules", { method: "PATCH", body: { module: "ai", imported: true } });
      await post(page, "/api/spaces", { body: { name: "讀書會" } });
      await post(page, "/api/ai/roles", { body: { name: "小幫手", connection: { kind: "mcp", key_name: "筆電" } } });
      await page.reload();
    }, { still: "資料是在背景做好的，重新載入後筆記畫面不變" }],
    ["打開空間與成員", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await openSettings(page);
      } else await page.locator(".app-topbar .topbar-settings").click();
      await page.locator('[data-tab="spaces"]').first().click();
    }],
    ["點 AI 看它在哪些空間", (page) => page.getByText("小幫手", { exact: true }).first().click()],
    ["把它加進讀書會", (page) => page.getByRole("button", { name: /(新增|把).*小幫手.*讀書會|小幫手.*讀書會/ }).first().click()],
    ["打開它在讀書會的選單", (page) => page.getByRole("button", { name: /^小幫手 在 ?「?讀書會」?.*只能看/ }).or(page.getByRole("button", { name: /讀書會.*只能看/ })).first().click()],
    ["選直接寫，先問一次", (page) => page.getByRole("menuitemradio", { name: /直接寫/ }).or(page.getByRole("menuitem", { name: /直接寫/ })).first().click()],
  ],
};
