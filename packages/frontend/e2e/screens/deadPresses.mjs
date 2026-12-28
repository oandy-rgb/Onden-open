// 按了沒反應的兩個地方：已經是任務的行不再提供「轉成待辦任務」；歷史裡連到不存在筆記的連結，和閱讀時一樣按了就建立那一篇；「最近刪除」裡的只打開、不建立。
// 歷史的版本清單是固定的假資料（瀏覽器版做不出這種舊版本）；畫面與資料層是真的。
const oldVersion = (page, id) => page.evaluate((id) => {
  const real = window.fetch.bind(window);
  const d = new Date(); d.setDate(d.getDate() - 2); d.setHours(10, 0, 0, 0);
  const versions = [{ id: "v1", title: "子筆記甲", markdown: "看 [[沒有這一篇]]", changed_at: d.toISOString(), actor_name: null, actor_type: "user" }];
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === `/api/nodes/${id}/versions`) return new Response(JSON.stringify(versions), { status: 200, headers: { "content-type": "application/json" } });
    return real(input, init);
  };
}, id);

// 「最近刪除」同樣是假資料：一則刪掉的筆記，裡面一個連到不存在筆記的連結。
const deletedNote = (page) => page.evaluate(() => {
  const real = window.fetch.bind(window);
  const note = { id: "d1", title: "刪掉的筆記", deleted_at: new Date().toISOString(), space_id: null, blank: false, under: 0 };
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input), location.href);
    if (url.pathname === "/api/history/deleted") return json({ notes: [note], older_cursor: null });
    if (url.pathname === "/api/history/deleted/d1") return json({ ...note, markdown: "看 [[跟醫生談的事]]" });
    return real(input, init);
  };
});

export default {
  name: "按了沒反應的兩個地方",
  open: "?view=notes",
  steps: [
    ["游標放在已經是任務的行（工具列或段落選單）", async (page, { ids, base, phone }) => {
      await page.goto(`${base}?view=notes&node=${ids.taskNote}&lens=editor`);
      const line = page.locator(".md-editor-cm .cm-content[contenteditable=true] .cm-line").first();
      await page.waitForTimeout(2000);
      await line.click();
      if (!phone) {
        await line.hover();
        await page.locator(".md-paragraph-handle").click();
      }
      await page.waitForTimeout(800);
    }],
    ["打開有舊版本的筆記歷史", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      await page.locator(".note-history-link").first().waitFor();
      await oldVersion(page, ids.childA);
      await page.locator(".note-history-link").first().click();
      await page.locator(".nh-paper").getByText("沒有這一篇").first().waitFor();
    }],
    ["按那個連到不存在筆記的連結", async (page) => {
      await page.locator(".nh-paper").getByRole("button", { name: "沒有這一篇" }).first().click();
      await page.waitForTimeout(1500);
    }],
    ["「最近刪除」：連到不存在筆記的連結是不能按的字（手機只有清單，沒有內容欄）", async (page, { base, phone }) => {
      await page.goto(`${base}?view=timeline`);
      await page.getByRole("tab", { name: "最近刪除" }).waitFor();
      await deletedNote(page);
      await page.getByRole("tab", { name: "最近刪除" }).click();
      await page.getByText("刪掉的筆記").first().waitFor();
      if (!phone) await page.locator(".wh-deleted-detail-body .wikilink-token--unavailable").waitFor();
    }],
  ],
};
