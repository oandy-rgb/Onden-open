// 手機的複習頁（沒有卡片、翻開前、翻開後、深色）與地圖空白頁。
const call = (page, method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
  if (r.status >= 300) throw new Error(`${m} ${p} → ${r.status}`);
}, [method, path, body]);

const visit = (page, search) => page.evaluate((s) => { history.pushState(null, "", s); dispatchEvent(new PopStateEvent("popstate")); }, search);

const CARD = "行程和執行緒差在哪裡？\n行程有自己的位址空間；同一個行程的執行緒共用位址空間，各有自己的堆疊與暫存器。 {複習}";

export default {
  name: "手機複習與地圖",
  open: "?view=notes",
  steps: [
    ["打開複習（沒有卡片）", async (page) => {
      await visit(page, "?view=review");
      await page.locator(".review-empty").waitFor();
    }],
    ["深色，沒有卡片", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["深色，有卡片，翻開前", async (page) => {
      await call(page, "POST", "/api/nodes", { id: "00000000-0000-4000-8000-000000000901", title: "作業系統", markdown: `${CARD}\n` });
      // 換到別頁再回來：佇列重讀一次。
      await visit(page, "?view=notes");
      await visit(page, "?view=review");
      await page.locator(".review-card-front").first().waitFor({ timeout: 60_000 });
    }],
    ["淺色，翻開前", (page) => page.emulateMedia({ colorScheme: "light" })],
    ["按「顯示答案」", async (page) => {
      await page.getByRole("button", { name: /顯示答案/ }).click();
      await page.locator(".review-card-body").waitFor();
    }],
    ["深色，翻開後", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["深色，評分後沒有卡片了", async (page) => {
      await page.locator(".review-grade--3").click();
      await page.locator(".review-done").waitFor();
    }],
    ["兩張新卡，按「明天」", async (page) => {
      for (const n of [2, 3]) {
        await call(page, "POST", "/api/nodes", { id: `00000000-0000-4000-8000-00000000090${n}`, title: `複習 ${n}`, markdown: `第 ${n} 題\n答案 ${n} {複習}\n` });
      }
      await visit(page, "?view=notes");
      await visit(page, "?view=review");
      await page.getByRole("button", { name: /顯示答案/ }).click({ timeout: 60_000 });
      await page.getByRole("button", { name: "明天" }).click();
      await page.getByRole("button", { name: "放回來" }).waitFor();
    }],
    ["點「放回來」", async (page) => {
      await page.getByRole("button", { name: "放回來" }).click();
      await page.getByRole("button", { name: "放回來" }).waitFor({ state: "detached" });
    }],
    ["深色，打開沒有地點的地圖", async (page) => {
      await call(page, "PATCH", "/api/workspace/modules", { module: "map", imported: true });
      await visit(page, "?view=map");
      await page.locator(".map-screen .onden-empty-state-title").waitFor();
    }],
    ["淺色地圖", (page) => page.emulateMedia({ colorScheme: "light" })],
  ],
};
