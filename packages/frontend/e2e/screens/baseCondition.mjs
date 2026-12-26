// onden-base 的條件看不懂時，預覽裡區塊上面寫出是哪一條（改前：清單空著或照列，一個字都沒有）。

const BASE = [
  "```onden-base",
  "filters:",
  "  and:",
  '    - file.inFolder("作業")',
  "views:",
  "  - type: list",
  "```",
].join("\n");

export default {
  name: "onden-base 看不懂的條件",
  open: "?view=notes",
  steps: [
    ["打開有查詢區塊的筆記", async (page, { base }) => {
      const id = await page.evaluate(async (markdown) => {
        const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "查詢區塊示範", markdown }) });
        return (await r.json()).id;
      }, `查詢：\n\n${BASE}\n\n結尾。`);
      for (let i = 0; i < 60; i++) {
        const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
        if (!state.unsaved && state.lastSavedAt !== null) break;
        await page.waitForTimeout(400);
      }
      await page.goto(`${base}?view=notes&node=${id}`);
      await page.getByText("結尾。").waitFor({ timeout: 60_000 });
    }],
    ["切到預覽，看查詢區塊", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: /更多/ }).first().click();
      await page.getByRole(phone ? "menuitem" : "radio", { name: "預覽" }).click();
      await page.getByText("結尾。").waitFor();
    }],
  ],
};
