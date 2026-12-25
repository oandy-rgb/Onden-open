// 從 `/` 選單新增手寫頁：頁面建好後，連結寫回打 `/` 的那一則、那一處（這條路要等建立完成才寫入）。
const NOTE = "00000000-0000-4000-8000-000000000105";

export default {
  name: "斜線選單的插入",
  open: `?view=notes&node=${NOTE}`,
  steps: [
    ["在文末打 /", async (page) => {
      await page.locator(".md-editor-cm .cm-content").first().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type("\n/hand", { delay: 70 });
    }],
    ["選「手寫頁」，打開新的手寫頁", async (page) => {
      await page.getByRole("button", { name: /手寫頁/ }).first().click();
      await page.waitForURL((url) => url.searchParams.get("node") !== NOTE);
    }],
    ["回到原筆記，連結在打 / 的地方", async (page) => {
      await page.goBack();
      await page.locator(".md-editor-cm .cm-content", { hasText: "手寫頁" }).waitFor();
    }],
  ],
};
