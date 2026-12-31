// 拿掉表格、看板、卡片、月曆四種檢視：原本存著表格檢視的標籤頁和筆記、筆記分頁列的「＋」、設定 › 功能、檢視清單還在讀的舊分頁。
// 檢視照舊版頁面的寫法存進去；改後的版本收下紀錄但不畫。
import { openSettings } from "../browser-app/helpers/phoneShell.mjs";

// 之後的每一次載入，讀檢視清單的回應都晚一分鐘到。App 自己會換掉 window.fetch，所以連換上去的也包一層。
const slowViewLists = (page) => page.addInitScript(() => {
  const slow = (inner) => async (input, init) => {
    if (/\/views$/.test(String(input?.url ?? input)) && !init?.method) await new Promise((done) => setTimeout(done, 60_000));
    return inner.call(window, input, init);
  };
  let current = slow(window.fetch);
  Object.defineProperty(window, "fetch", { configurable: true, get: () => current, set: (inner) => { current = slow(inner); } });
});

const addTableView = (page, path) => page.evaluate(async (path) => {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "表格", layout: "table", visible_fields: ["title"] }) });
  if (!r.ok) throw new Error(`${path} → ${r.status}`);
  return (await (await fetch(path)).json()).views.at(-1).id;
}, path);

export default {
  name: "拿掉四種檢視",
  open: "?view=notes",
  steps: [
    ["打開原本有表格檢視的標籤頁", async (page, { ids, base }) => {
      await addTableView(page, `/api/tags/${ids.projectTag}/views`);
      await addTableView(page, `/api/nodes/${ids.parent}/views`);
      await page.goto(`${base}?view=notes&node=${ids.projectTag}&lens=editor`);
      await page.locator(".schema-lens-title").waitFor();
      await page.waitForTimeout(1000);
    }],
    ["打開原本有表格檢視的筆記，按分頁列的「＋」", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.parent}&lens=editor`);
      await page.getByRole("button", { name: "新增檢視" }).first().click();
      await page.locator(".cv-add-view-option").first().waitFor();
    }],
    ["打開設定 › 功能", async (page, { phone, base }) => {
      await page.goto(`${base}?view=notes`);
      if (phone) await openSettings(page);
      else await page.locator(".app-topbar .topbar-settings").click();
      await page.locator('[data-tab="modules"]').first().click();
      await page.waitForTimeout(1000);
    }],
    // 這一步之後的載入都慢，所以放最後。
    ["打開舊分頁的網址，檢視清單還在讀", async (page, { ids, base }) => {
      const view = await addTableView(page, `/api/nodes/${ids.childA}/views`);
      await slowViewLists(page);
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor&tab=${view}`);
      await page.locator(".cm-content").first().waitFor();
      await page.waitForTimeout(1000);
    }],
  ],
};
