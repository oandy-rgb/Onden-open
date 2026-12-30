// 空間與成員：「X 裡的筆記」的開關直接列出（沒有「AI 可以讀」、沒有「更多設定」、開關旁沒有小字）；AI 不在空間裡時，那一列寫「不在」。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

const post = (page, path, body) => page.evaluate(async ([p, b]) => {
  const r = await fetch(p, { method: b.method ?? "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b.body) });
  if (!r.ok) throw new Error(`${p}：${r.status} ${await r.text()}`);
  return r.json();
}, [path, body]);

export default {
  name: "空間的開關",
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
    ["看讀書會的開關", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: /^空間/ }).first().click();
      await page.getByText("讀書會", { exact: true }).last().click();
      await page.getByRole("switch", { name: /包含在備份/ }).scrollIntoViewIfNeeded();
    }],
  ],
};
