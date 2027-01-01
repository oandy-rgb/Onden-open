// 「AI」頁：工作分頁（沒有工作、正在回答、今天做完有待決定的修改）與技能分頁。第一步先打開 AI 模組。
import { enableModules, fakeAiWork } from "../browser-app/helpers/aiWork.mjs";

export default {
  name: "AI 頁",
  open: "?view=notes",
  steps: [
    ["打開 AI 模組，看沒有工作時的 AI 頁", async (page, { base }) => {
      await enableModules(page, ["ai", "skills"]);
      await page.goto(`${base}?view=ai`);
      await page.getByText("現在沒有 AI 在工作").waitFor();
    }],
    ["有正在回答和今天做完的", async (page) => {
      await fakeAiWork(page);
      await page.reload();
      await page.getByText("3 處修改等你決定").waitFor();
    }],
    ["切到技能分頁", async (page) => {
      await page.getByRole("tab", { name: "技能" }).click();
      await page.getByText("你的技能", { exact: false }).waitFor();
    }],
    ["從技能分頁新增技能，打開那則筆記", async (page) => {
      await page.getByRole("button", { name: "新增技能" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("技能名稱").fill("摘要講義");
      await dialog.getByLabel("給 AI 的指示").fill("把重點列出來");
      await dialog.getByRole("button", { name: "建立" }).click();
      await page.waitForURL(/view=notes/);
      await page.getByText("把重點列出來").first().waitFor();
    }],
    ["按返回，回到技能分頁", async (page) => {
      await page.goBack();
      await page.getByRole("tab", { name: "技能", selected: true }).waitFor();
    }],
    ["深色的工作分頁", async (page) => {
      await page.emulateMedia({ colorScheme: "dark" });
      await page.getByRole("tab", { name: "工作" }).click();
      await page.getByText("3 處修改等你決定").waitFor();
    }],
  ],
};
