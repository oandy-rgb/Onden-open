// 「有兩個版本的筆記」（設定 › 資料與備份）：只在兩台裝置各改過同一則筆記時出現。瀏覽器版是沒有伺服器的試用版，不會有兩個版本，
// 所以最後一步照清單的結構放一列進頁面（套正式樣式），看很長又沒有空格的屬性值會不會超出框。文字內容由元件測試看。
export default {
  name: "資料與備份（試用版沒有兩個版本的筆記）",
  open: "?view=notes",
  steps: [
    ["離開打開著的筆記（手機回列表，桌面切到任務）", async (page, { phone }) => {
      if (phone) await page.getByRole("button", { name: "筆記列表" }).click();
      else await page.locator(".app-topbar").getByRole("button", { name: "任務" }).click();
    }],
    ["打開設定", async (page, { phone }) => {
      if (!phone) await page.locator(".app-topbar .topbar-settings").click();
      else {
        await page.getByRole("button", { name: /^我/ }).or(page.getByRole("button", { name: "帳號" })).click();
        await page.getByRole("button", { name: "設定", exact: true }).click();
      }
    }],
    ["打開「資料與備份」", (page) => page.getByRole("dialog").getByRole("button", { name: /^資料與備份/ }).first().click()],
    ["放一列很長、沒有空格的屬性值", async (page) => {
      // 清單沒有東西時整列不畫，所以插在第一個分組標題前面；它的樣式隨這一頁載入
      const heading = page.getByRole("dialog").getByText("備份與還原", { exact: true });
      await heading.evaluate((el) => {
        const make = (tag, className, text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
        const list = make("ul", "note-conflicts-list");
        const item = make("li", "note-conflicts-item");
        const text = make("div", "note-conflicts-text");
        const long = `https://example.com/${"averylongvaluewithoutanyspace".repeat(5)}`;
        text.append(make("p", "note-conflicts-title", "版面檢查"), make("p", "note-conflicts-parts", `link：保留後是「${long}」，另一個是「${long}2」`));
        const actions = make("div", "note-conflicts-actions");
        actions.append(make("button", "ui-btn", "打開筆記"), make("button", "ui-btn", "保留這個版本"));
        item.append(text, actions);
        list.append(item);
        el.before(list);
      });
      await page.waitForFunction(() => getComputedStyle(document.querySelector(".note-conflicts-list")).display === "flex");
    }],
  ],
};
