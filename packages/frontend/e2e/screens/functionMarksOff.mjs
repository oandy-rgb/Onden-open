// 複習模組關著時，行尾的 {{review}} 照字面顯示（和任務模組關著時的 {{task}} 一樣）。
export default {
  name: "複習關著時的 {{review}}",
  open: "?view=notes&node=00000000-0000-4000-8000-000000000105",
  steps: [
    ["打一段複習卡", async (page) => {
      await page.locator(".md-editor-cm .cm-content").first().click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type("\n\n光合作用把光變成化學能 {{review}}\n\n下一段", { delay: 70 });
    }],
    ["關掉複習功能", async (page) => {
      await page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "review", imported: false }) }));
      await page.reload();
      await page.locator(".md-editor-cm .cm-content", { hasText: "{{review}}" }).waitFor();
    }],
  ],
};
