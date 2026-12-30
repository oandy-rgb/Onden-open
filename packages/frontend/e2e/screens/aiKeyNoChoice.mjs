// AI 的金鑰不再問「唯讀／可寫」：成員清單上這個 AI 的金鑰表單只剩名稱和發行；新增 AI 角色的設定那一步也沒有這一題。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

const send = (page, path, method, body) => page.evaluate(async ([p, m, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  if (!r.ok) throw new Error(`${p}：${r.status} ${await r.text()}`);
  return r.json();
}, [path, method, body]);

export default {
  name: "AI 的金鑰",
  open: "?view=notes",
  steps: [
    ["做一個空間和一個在裡面的 AI", async (page) => {
      await send(page, "/api/workspace/modules", "PATCH", { module: "ai", imported: true });
      const space = await send(page, "/api/spaces", "POST", { name: "讀書會" });
      const ai = await send(page, "/api/ai/roles", "POST", { name: "小幫手", connection: { kind: "mcp", key_name: "筆電" } });
      await send(page, `/api/spaces/${space.id}/members/${ai.actor_id}`, "PUT", { permission: "edit" });
    }, { still: "資料是在背景做好的，筆記畫面不變" }],
    ["打開空間與成員", async (page, { phone }) => {
      if (phone) {
        await page.getByRole("button", { name: "返回筆記列表" }).click();
        await openSettings(page);
      } else await page.locator(".app-topbar .topbar-settings").click();
      await page.locator('[data-tab="spaces"]').first().click();
    }],
    ["看小幫手的金鑰", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: /^空間/ }).first().click();
      const screen = phone ? page : page.getByRole("dialog"); // 桌面的側欄也寫著空間名
      await screen.getByText("讀書會", { exact: true }).last().click();
      await screen.getByText("小幫手", { exact: true }).last().click();
      await screen.getByRole("button", { name: "角色「小幫手」的設定" }).first().click();
      await screen.getByRole("button", { name: "發行金鑰" }).scrollIntoViewIfNeeded();
    }],
  ],
};
