// 編輯器：打 {{ 選功能，功能在行尾顯示成小圖示；打 { 只列主題。
const line = async (page) => {
  await page.locator(".md-editor-cm .cm-content").first().click();
  await page.keyboard.press("Control+End");
};

export default {
  name: "功能寫法 {{task}}",
  open: "?view=notes&node=00000000-0000-4000-8000-000000000105",
  steps: [
    ["打 {{ 看功能清單", async (page) => {
      await line(page);
      await page.keyboard.type("\n\n交期末報告 {{", { delay: 70 });
    }],
    ["選任務，再換一行", async (page) => {
      await page.locator(".slash-menu-item", { hasText: "{{task}}" }).click();
      await page.keyboard.type("\n\n光合作用把光變成化學能 {{review}}\n\n下一段", { delay: 70 });
    }],
    ["打 { 只列主題", async (page) => {
      await page.keyboard.type(" {版", { delay: 70 });
    }],
  ],
};
