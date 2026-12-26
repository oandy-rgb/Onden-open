// 歷史頁：月曆取代長條圖；點一天看那天動過的筆記；那一天底下一個「那天的樣子」入口。
// 假資料都是今天寫的，所以先把頁面的時鐘撥到明天：昨天就是有修改、可以回頭看的一天。
export default {
  name: "歷史月曆",
  open: "?view=timeline",
  steps: [
    ["隔天打開歷史：月曆上昨天有點，列出那天的筆記", async (page) => {
      await page.clock.setSystemTime(new Date((await page.evaluate(() => Date.now())) + 86_400_000));
      await page.reload();
      await page.locator(".wh-note-link").first().waitFor();
    }],
    ["捲到那一天底下的「那天的樣子」", async (page) => {
      await page.getByRole("button", { name: "那天的樣子" }).first().scrollIntoViewIfNeeded();
    }, { still: "清單夠短時一個畫面就放得下，不用捲" }],
    ["打開「那天的樣子」", async (page) => {
      await page.getByRole("button", { name: "那天的樣子" }).first().click();
      await page.getByText("跟現在比", { exact: false }).waitFor();
    }],
    ["關掉，切成深色", async (page) => {
      await page.locator(".wh-rewind-head button").click();
      await page.emulateMedia({ colorScheme: "dark" });
      await page.locator(".wh-month").scrollIntoViewIfNeeded();
    }],
  ],
};
