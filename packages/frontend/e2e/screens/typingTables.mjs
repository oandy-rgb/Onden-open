// 手打表格，以及「新增任務」的提示：在一則筆記末尾一個字一個字打出表格（字要留在打的地方），再打開新增任務看提示。
export default {
  name: "手打表格與新增任務提示",
  open: "?view=notes&node=00000000-0000-4000-8000-000000000105",
  steps: [
    ["在內文末尾打一張表格", async (page) => {
      await page.locator(".md-editor-cm .cm-content").first().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type("\n| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n後面", { delay: 70 });
    }],
    ["打開新增任務，看提示文字", async (page, { phone }) => {
      await (phone ? page.goto(new URL("?view=tasks", page.url()).href) : page.getByRole("button", { name: "任務", exact: true }).first().click());
      await page.getByRole("button", { name: "新增任務" }).first().click();
    }],
  ],
};
