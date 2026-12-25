// 「＋」的選單：每一種檢視一次全部列出，「手寫」不比別列慢。讀筆記資料的回答故意晚 3 秒，慢的那列就看得到。
export default {
  name: "加檢視的選單一次列齊",
  open: "?view=notes",
  steps: [
    ["打開筆記，按「＋」", async (page, { ids, base }) => {
      await page.goto(`${base}?view=notes&node=${ids.childA}&lens=editor`);
      const add = page.getByRole("button", { name: "新增檢視" }).first();
      await add.waitFor();
      await page.evaluate(() => {
        const answer = globalThis.fetch;
        globalThis.answerAtOnce = () => { globalThis.fetch = answer; };
        globalThis.fetch = async (...args) => {
          const url = String(args[0]?.url ?? args[0]);
          if (url.includes("ink_data")) await new Promise((done) => globalThis.setTimeout(done, 3000));
          return answer(...args);
        };
      });
      await add.click();
      await page.locator(".cv-add-view-option").first().waitFor();
    }],
    ["按「手寫」，開出手寫分頁", async (page) => {
      await page.evaluate(() => globalThis.answerAtOnce());
      await page.locator(".cv-add-view-option", { hasText: "手寫" }).click();
      await page.getByRole("tab", { name: /手寫/ }).waitFor();
    }],
  ],
};
