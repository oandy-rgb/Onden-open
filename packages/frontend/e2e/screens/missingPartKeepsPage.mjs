import { listMenu } from "../browser-app/helpers/phoneShell.mjs";

// 讓名字開頭是 `name` 的程式檔一執行就失敗，錯誤訊息和瀏覽器載不到時一樣；直接中斷請求會讓瀏覽器自己記 console 錯誤。
const lose = async (page, name) => {
  await page.context().route(new RegExp(`/${name}[^/]*\\.js`), (route) => route.request().method() !== "GET" ? route.continue()
    : route.fulfill({ contentType: "text/javascript", body: 'throw new TypeError("Failed to fetch dynamically imported module");' }));
  // 開著一陣子的 App 已經把它存進離線快取，那一份不經過上面的攔截。
  await page.evaluate(async (name) => {
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      for (const request of await cache.keys()) if (new URL(request.url).pathname.split("/").pop().startsWith(name)) await cache.delete(request);
    }
  }, name);
};
const heightOf = async (locator) => (await locator.boundingBox()).height;

// 工作區開著的時候，某個畫面自己的程式檔沒載到：只有它的位置說打不開，頂列和導覽都留著。用請求攔截讓那個檔載入失敗。
// 浮層（選單、底部面板）沒載到則是一則提示，原本那一列的高度不變；平常什麼都不畫的零件（標題大綱）就不畫。
export default {
  name: "缺一塊畫面不換整頁",
  open: "?view=notes",
  steps: [
    ["打開關係圖，但關係圖的檔沒載到", async (page, { base }) => {
      await lose(page, "LocalGraphLens");
      // App 會把這次刻意的載入失敗記進 console；只濾掉這一種，其他錯誤照樣讓腳本紅。
      await page.addInitScript(() => {
        const report = console.error.bind(console);
        console.error = (...args) => { if (!args.some((a) => String(a?.message ?? a).includes("dynamically imported module"))) report(...args); };
      });
      await page.goto(`${base}?view=graph`);
      await page.getByRole("button", { name: /^(重新載入|重新整理|Reload)$/ }).waitFor();
      await page.waitForTimeout(2_000);
    }],
    ["打開筆記按「新增檢視」，但選單的檔沒載到", async (page, { base, ids }) => {
      await lose(page, "AddViewMenu");
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      const add = page.getByRole("button", { name: "新增檢視" }).first();
      await add.waitFor();
      const row = page.locator(".view-tabs").first();
      const before = await heightOf(row);
      await add.click();
      await page.getByText(/這一塊現在打不開|This part can't be opened/).waitFor();
      if (await heightOf(row) !== before) throw new Error("分頁列的高度變了");
    }],
    ["在筆記列表按「建立」，但面板的檔沒載到", async (page, { base, phone }) => {
      await lose(page, "CreateSheet");
      await page.goto(`${base}?view=notes`);
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await listMenu(page, "建立");
      } else await page.getByRole("button", { name: "建立", exact: true }).first().click();
      await page.getByText(/這一塊現在打不開|This part can't be opened/).waitFor();
    }],
    ["打開筆記，但標題大綱的檔沒載到：什麼都不多", async (page, { base, ids }) => {
      await lose(page, "NoteEdgeOutline");
      const asked = page.waitForRequest(/\/NoteEdgeOutline[^/]*\.js/);
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await asked;
      await page.getByRole("button", { name: "新增檢視" }).first().waitFor();
      await page.waitForTimeout(2_000);
      if (await page.getByText(/這一塊現在打不開|This part can't be opened/).count()) throw new Error("標題大綱缺檔時多出一塊");
    }],
  ],
};
