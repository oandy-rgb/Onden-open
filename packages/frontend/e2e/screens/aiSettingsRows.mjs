// 設定 › AI：一個 AI 一列、一句狀況、最多一顆按鈕；點進去是它的頁，再裡面是連線與名字。
// 六種狀況：可以用、沒開回答程式、沒有連線、不在任何空間、暫停、兩條連線。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

const post = (page, path, body) => page.evaluate(async ([p, b]) => {
  const r = await fetch(p, { method: b.method ?? "POST", headers: { "content-type": "application/json", ...(b.headers ?? {}) }, body: b.body && JSON.stringify(b.body) });
  if (!r.ok) throw new Error(`${p}：${r.status} ${await r.text()}`);
  return r.json();
}, [path, body]);

const openAiPage = async (page, { phone }) => {
  if (phone) {
    await page.getByRole("button", { name: "返回筆記列表" }).click();
    await openSettings(page);
  } else await page.locator(".app-topbar .topbar-settings").click();
  await page.getByRole("dialog").getByRole("button", { name: "AI", exact: true }).first().click();
};

export default {
  name: "設定的 AI 頁：一個 AI 一列",
  open: "?view=notes",
  steps: [
    ["準備幾個 AI", async (page) => {
      await post(page, "/api/workspace/modules", { method: "PATCH", body: { module: "ai", imported: true } });
      const made = await post(page, "/api/spaces", { body: { name: "讀書會" } });
      const space = made.space ?? made;
      await post(page, `/api/spaces/${space.id}`, { method: "PATCH", body: { capabilities: { external_ai: true } } });
      const make = (name) => post(page, "/api/ai/roles", { body: { name, connection: { kind: "mcp", key_name: "筆電" } } });
      const join = async (id) => {
        await post(page, `/api/spaces/${space.id}/members/${id}`, { method: "PUT", body: { permission: "edit" } });
        const role = (await post(page, "/api/ai/roles", { method: "GET" })).roles.find((r) => r.actor_id === id);
        if (!role.spaces[space.id]) throw new Error(`${role.name} 沒有進空間：${JSON.stringify(role.spaces)}`);
      };
      await make("不在任何空間");
      // 回答程式來領過一次題，這個 AI 就「可以用」。
      const ready = await make("可以用");
      await join(ready.actor_id);
      await post(page, "/api/mcp/sessions/pending?wait=0", { method: "GET", headers: { authorization: `Bearer ${ready.token}` } });
      const noProgram = await make("沒開回答程式");
      await join(noProgram.actor_id);
      const paused = await make("暫停中");
      await join(paused.actor_id);
      await post(page, `/api/agent-sessions/runners/${paused.actor_id}/enabled`, { body: { enabled: false } });
      const two = await make("兩條連線");
      await join(two.actor_id);
      await post(page, `/api/actors/${two.actor_id}/tokens`, { body: { name: "桌機", access: "write" } });
      const none = await make("沒有連線");
      await join(none.actor_id);
      const tokens = await post(page, `/api/actors/${none.actor_id}/tokens`, { method: "GET" });
      for (const k of tokens) await post(page, `/api/actors/${none.actor_id}/tokens/${k.id}/revoke`, {});
      // No reload: the browser build saves in the background, and reloading at once could drop the last writes.
    }, { still: "資料是在背景做好的，筆記畫面不變" }],
    ["打開設定的 AI 頁", openAiPage],
    ["點一個 AI 進它的頁", (page) => page.getByRole("button", { name: /沒開回答程式/ }).first().click()],
    ["打開連線", (page) => page.getByRole("button", { name: "連線", exact: true }).click()],
    ["回到它的頁，打開名字", async (page) => {
      await page.getByRole("button", { name: "回到 沒開回答程式" }).click();
      await page.getByRole("button", { name: "名稱", exact: true }).click();
    }],
    ["深色：回到清單", async (page) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.getByRole("button", { name: "回到 沒開回答程式" }).click();
      await page.getByRole("button", { name: "回到 AI" }).click();
    }],
    ["深色：它的頁", (page) => page.getByRole("button", { name: /沒開回答程式/ }).first().click()],
    ["深色：連線", (page) => page.getByRole("button", { name: "連線", exact: true }).click()],
  ],
};
