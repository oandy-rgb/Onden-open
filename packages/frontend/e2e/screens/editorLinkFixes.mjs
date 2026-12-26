// 編輯器：用 `/` 插入表格後直接打字；用 `[[` 建一則新筆記（不掛標籤）。
export default {
  name: "插入表格與用 [[ 建新筆記",
  open: "?view=notes&node=00000000-0000-4000-8000-000000000105",
  steps: [
    ["在文末用 / 插入表格，直接打字", async (page) => {
      await page.locator(".md-editor-cm .cm-content").first().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type("\n/table", { delay: 70 });
      await page.getByRole("button", { name: /表格/ }).first().click();
      await page.keyboard.type("甲", { delay: 70 });
    }],
    ["用 [[ 建「新的想法」", async (page) => {
      await page.keyboard.press("Control+End");
      await page.keyboard.type("\n\n[[新的想法", { delay: 70 });
      await page.locator(".slash-menu-item--create").click();
      await page.locator(".md-editor-cm .cm-content", { hasText: "新的想法" }).waitFor();
    }],
  ],
};
