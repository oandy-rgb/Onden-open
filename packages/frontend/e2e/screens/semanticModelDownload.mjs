// 語意搜尋的模型下載：打開功能 → 設定 › 功能 › 語意搜尋 裡看到「下載模型」→ 按下去看到進度。
// 瀏覽器版的本機後端不跑模型，所以狀態由這支腳本代答（和伺服器回的形狀相同）；按鈕、按下之後的畫面是真的。

const fakeServer = (page) => page.evaluate(() => {
  const real = window.fetch;
  let state = "absent";
  const model = () => ({ state, received: state === "downloading" ? 40_000_000 : 0, total: 233_712_076 });
  window.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    if (pathname === "/api/semantic/model") state = "downloading";
    else if (pathname !== "/api/semantic/status") return real(input, init);
    return Response.json({ ready: 0, total: 3, working: false, searching: false, model: model() }, { status: request.method === "POST" ? 202 : 200 });
  };
});

export default {
  name: "語意搜尋模型下載",
  open: "?view=notes",
  steps: [
    ["打開語意搜尋", async (page) => {
      await page.evaluate(async () => {
        const r = await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "semantic", imported: true }) });
        if (!r.ok) throw new Error(`開啟語意搜尋失敗：${r.status}`);
      });
      await page.reload();
      await page.getByRole("button", { name: "筆記列表" }).or(page.getByRole("button", { name: "搜尋筆記" })).first().waitFor();
    }, { still: "模組是在背景打開的，重新載入後畫面不變；下一步才看得到它的設定" }],
    ["打開設定的功能頁", async (page, { phone }) => {
      await fakeServer(page);
      if (phone) {
        await page.getByRole("button", { name: "筆記列表" }).click();
        await page.getByRole("button", { name: /^我/ }).or(page.getByRole("button", { name: "帳號" })).first().click();
        await page.getByRole("button", { name: "設定", exact: true }).first().click();
      } else {
        await page.locator(".app-topbar .topbar-settings").click();
      }
      await page.getByRole("dialog").getByRole("button", { name: "功能", exact: true }).click();
    }],
    ["打開語意搜尋的詳細設定", async (page) => {
      await page.getByRole("dialog").getByText("用意思找筆記，不只比對字").click();
    }],
    ["按下載模型", async (page) => {
      const button = page.getByRole("button", { name: "下載模型（234 MB）" });
      await button.scrollIntoViewIfNeeded();
      await button.click();
      await page.getByRole("progressbar", { name: "正在下載模型" }).scrollIntoViewIfNeeded();
    }],
  ],
};
