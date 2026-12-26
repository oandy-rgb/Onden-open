// 表格檢視的兩處會自動存檔的設定：排序（檢視）與欄位（標籤）。瀏覽器版的存檔當場收下，不會出現「待同步」那行。
const send = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
  return r.json();
}, { method, path, body });

export default {
  name: "檢視排序與欄位設定",
  open: "?view=notes",
  steps: [
    ["打開標籤的表格檢視", async (page, { ids, base }) => {
      await send(page, "PATCH", `/api/tags/${ids.projectTag}/schema`, { fields: [{ name: "author", label: "作者", type: "text" }] });
      const view = await send(page, "POST", `/api/tags/${ids.projectTag}/views`, { name: "專案表", layout: "table", visible_fields: ["title", "author"] });
      await page.goto(`${base}?view=notes&node=${ids.projectTag}&lens=editor`);
      await page.locator(`[data-tab-key="${view.id}"]`).click();
      await page.locator(".view-pane-title").waitFor();
    }],
    ["打開篩選、排序與分組", async (page) => {
      await page.getByRole("button", { name: "檢視選項" }).click();
      await page.getByRole("menuitem", { name: "篩選、排序與分組這個檢視" }).click();
      await page.getByRole("button", { name: "新增排序" }).waitFor();
    }],
    ["新增排序", async (page) => {
      await page.getByRole("button", { name: "新增排序" }).click();
      await page.getByRole("button", { name: "移除排序" }).waitFor();
    }],
    ["按欄名打開欄位設定", async (page) => {
      await page.locator(".view-pane").getByRole("button", { name: /author/ }).first().click();
      await page.getByRole("dialog").waitFor();
    }],
  ],
};
