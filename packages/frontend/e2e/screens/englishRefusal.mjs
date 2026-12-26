// 英文介面被伺服器拒絕時的提示。試用版沒有會拒絕的伺服器，所以讓改標題那一次回固定的拒絕（形狀同 backend httpError.ts 的 { error, detail }）；
// 畫面、資料層與提示那一段是真的。
const refuseTitle = (page) => page.evaluate(() => {
  const real = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if ((init?.method ?? input.method) === "PATCH" && url.pathname.startsWith("/api/nodes/")) {
      return new Response(JSON.stringify({ error: "parent_kind_mismatch", detail: "a note's parent cannot be a tag" }), { status: 409, headers: { "content-type": "application/json" } });
    }
    return real(input, init);
  };
});

export default {
  name: "英文介面的拒絕訊息",
  open: "?view=notes",
  steps: [
    ["切到英文，打開一則筆記", async (page, { ids, base }) => {
      await page.evaluate(() => localStorage.setItem("onden.locale", "en"));
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await page.locator(".note-heading").first().waitFor();
    }],
    ["改標題，伺服器拒絕", async (page) => {
      await refuseTitle(page);
      // 手機上標題捲在頂列底下，點它會點到別的按鈕：直接填標題欄
      await page.locator(".note-heading").first().locator("textarea, input").first().fill("子筆記甲 2");
      await page.getByText("This change was rejected").first().waitFor();
    }],
  ],
};
