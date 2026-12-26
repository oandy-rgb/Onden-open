// 白板自己的程式那一個檔沒載到：白板的位置要說出原因並給重新載入。用請求攔截讓那個檔載入失敗，再重新整理打開白板。
import { IDS } from "../layout-audit/seed.mjs";

export default {
  name: "白板程式沒載到",
  open: `?view=notes&node=${IDS.parent}&lens=editor`,
  steps: [
    ["打開白板，但白板的檔沒載到", async (page, { base, ids }) => {
      // 回一支一執行就失敗的檔，錯誤訊息和瀏覽器載不到時一樣；直接中斷請求會讓瀏覽器自己記 console 錯誤。
      await page.context().route(/\/BoardController[^/]*\.js/, (route) => route.request().method() !== "GET" ? route.continue()
        : route.fulfill({ contentType: "text/javascript", body: 'throw new TypeError("Failed to fetch dynamically imported module");' }));
      // App 會把這次刻意的載入失敗記進 console；只濾掉這一種，其他錯誤照樣讓腳本紅。
      await page.addInitScript(() => {
        const report = console.error.bind(console);
        console.error = (...args) => { if (!args.some((a) => String(a?.message ?? a).includes("dynamically imported module"))) report(...args); };
      });
      await page.goto(`${base}?view=notes&node=${ids.parent}&lens=canvas`);
      await page.getByRole("button", { name: /^(筆記|任務)$/ }).first().waitFor();
      await page.waitForTimeout(3_000);
    }],
  ],
};
