// 手機的標籤頁：空的、用了一陣子（說明、欄位、筆記）、「⋯」打開、看板。桌面寬度同一套步驟，版面應和改前一樣。
import { IDS } from "../layout-audit/seed.mjs";

const send = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok && r.status !== 409) throw new Error(`${method} ${path} → ${r.status}`);
}, { method, path, body });
const EMPTY = "00000000-0000-4000-8000-000000000391";

export default {
  name: "手機標籤頁",
  open: "?view=notes",
  steps: [
    ["打開還沒有筆記的標籤", async (page, { base }) => {
      await send(page, "POST", "/api/tags", { id: EMPTY, name: "書單" });
      await page.goto(`${base}?view=notes&node=${EMPTY}&lens=editor`);
      await page.locator(".schema-lens-title").waitFor();
      await page.waitForTimeout(800);
    }],
    ["打開用了一陣子的標籤", async (page, { base }) => {
      await send(page, "PATCH", `/api/tags/${IDS.projectTag}/schema`, { fields: [{ name: "status", label: "狀態", type: "select", options: ["在讀", "讀完"] }, { name: "year", label: "年份", type: "text" }] });
      await send(page, "PATCH", `/api/nodes/${IDS.projectTag}`, { markdown: "進行中的專案和它們的筆記。" });
      for (const [key, value] of [["status", "在讀"], ["year", "2004"]]) await send(page, "PUT", `/api/nodes/${IDS.parent}/attributes/${key}`, { value, value_type: "text" });
      await page.goto(`${base}?view=notes&node=${IDS.projectTag}&lens=editor`);
      await page.locator(".schema-lens-title").waitFor();
      await page.waitForTimeout(800);
    }],
    ["打開「⋯」", async (page) => { await page.getByRole("button", { name: "標籤動作" }).click(); }],
    ["加一個看板檢視", async (page) => {
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "新增檢視" }).click();
      await page.getByRole("dialog").getByRole("button", { name: /看板/ }).or(page.getByRole("menuitem", { name: /看板/ })).first().click();
      await page.waitForTimeout(1500);
    }],
  ],
};
