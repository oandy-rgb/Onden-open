// 拖兩個文件進共用空間的筆記（新筆記要在同一個空間，最後說放了幾個、在哪裡）；`[[` 清單開著按 Tab；
// 全域圖譜超過 400 點時「顯示」選單怎麼說沒有連結的筆記。
const post = (page, path, body) => page.evaluate(async ({ path, body }) => {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`POST ${path} → ${r.status}`);
  return r.json();
}, { path, body });

export default {
  name: "拖檔案、Tab 補全、大圖譜",
  open: "?view=notes",
  steps: [
    ["打開共用空間裡的筆記", async (page, { base }) => {
      const space = await post(page, "/api/spaces", { name: "專題組" });
      const note = await post(page, "/api/nodes", { title: "專題的會議紀錄", markdown: "附件：", space_id: space.id });
      await page.goto(`${base}?view=notes&node=${note.id}`);
      await page.locator(".md-editor-cm .cm-content", { hasText: "附件" }).waitFor();
    }],
    ["一次拖兩個文件進內文", async (page) => {
      const host = page.url();
      await page.locator(".md-editor-cm .cm-content").evaluate((el) => {
        const dataTransfer = new DataTransfer();
        for (const name of ["分工表.txt", "預算.txt"]) dataTransfer.items.add(new File(["x"], name));
        const box = el.getBoundingClientRect();
        el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer, clientX: box.x + 5, clientY: box.y + 5 }));
      });
      // The app goes to the last note made.
      await page.waitForURL((url) => String(url) !== host);
    }],
    ["在內文打 [[版面", async (page) => {
      await page.locator(".md-editor-cm .cm-content").first().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type("\n[[版面檢查", { delay: 70 });
      await page.getByRole("group", { name: "候選項目" }).waitFor();
    }],
    ["按 Tab", (page) => page.keyboard.press("Tab")],
    ["打開超過 400 個點的全域圖譜", async (page, { base }) => {
      await page.evaluate(async () => {
        for (let i = 0; i < 420; i++) {
          const title = i < 400 ? `連著的筆記 ${i}` : `沒有連結的筆記 ${i}`;
          const markdown = i > 0 && i < 400 ? `[[連著的筆記 ${i - 1}]]` : "內文。";
          const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, markdown }) });
          if (!r.ok) throw new Error(`POST /api/nodes → ${r.status}`);
        }
      });
      await page.goto(`${base}?view=graph`);
      await page.locator(".all-cards-graph-cap-notice").waitFor();
    }],
    ["打開「顯示」", async (page) => {
      await page.getByRole("button", { name: "顯示", exact: true }).click();
      await page.getByRole("menuitemradio").first().waitFor();
    }],
    ["關掉選單，左下角的總數沒被底部列蓋住", async (page) => {
      await page.keyboard.press("Escape");
      await page.getByRole("menuitemradio").first().waitFor({ state: "detached" });
      const covered = await page.locator(".all-cards-graph-cap-notice").evaluate((el) => {
        const bar = document.querySelector(".mobile-bottom-nav")?.getBoundingClientRect();
        return !!bar && bar.height > 0 && el.getBoundingClientRect().bottom > bar.top;
      });
      if (covered) throw new Error("底部列蓋住了總數提示");
    }],
  ],
};
