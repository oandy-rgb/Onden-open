// 右側「標籤」面板的欄位：打開、打字、按 Enter 存，標題下的欄位格跟著顯示同一個值。
const send = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
}, { method, path, body });

export default {
  name: "標籤面板的欄位",
  open: "?view=notes",
  steps: [
    ["打開有欄位的筆記和它的標籤面板", async (page, { ids, base, phone }) => {
      await send(page, "PATCH", `/api/tags/${ids.projectTag}/schema`, { fields: [{ name: "author", label: "作者", type: "text" }] });
      await page.goto(`${base}?view=notes&node=${ids.parent}&lens=editor`);
      const panel = page.locator(".info-panel");
      await page.locator(".ff-cell", { hasText: "作者" }).waitFor();
      // 手機要按標題列的「資訊」；桌面寬度右側欄本來就開著。
      if (phone) await page.getByRole("button", { name: "資訊", exact: true }).click();
      await panel.getByRole("tab", { name: "標籤" }).click();
      await panel.getByRole("textbox", { name: "作者" }).waitFor();
    }],
    ["在面板打作者", async (page) => {
      await page.locator(".info-panel").getByRole("textbox", { name: "作者" }).fill("王小明");
    }],
    ["按 Enter 存", async (page) => {
      const box = page.locator(".info-panel").getByRole("textbox", { name: "作者" });
      await box.press("Enter");
      await box.blur();
      await page.locator(".featured-fields", { hasText: "王小明" }).waitFor({ state: "attached" });
    }],
  ],
};
