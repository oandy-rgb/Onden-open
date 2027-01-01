// 「AI」頁的「記憶」分頁：三個分頁、沒有記憶、有記憶、忘記、復原。AI 是新工作區預設關閉的模組，第一步先打開。
import { enableModules } from "../browser-app/helpers/aiWork.mjs";

const addNote = (page) => page.evaluate(async () => {
  const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "作業規定", markdown: "作業一律交 PDF 檔，檔名寫學號 {{memory}}\n\n這一段不用記。\n\n報告用繁體中文寫 {{記憶}}\n" }) });
  if (!r.ok) throw new Error(`建立筆記失敗：${r.status}`);
});

export default {
  name: "AI 頁的記憶",
  open: "?view=notes",
  steps: [
    ["打開 AI 模組，看沒有記憶時的記憶分頁", async (page, { base }) => {
      await enableModules(page, ["ai", "skills"]);
      await page.goto(`${base}?view=ai`);
      await page.getByRole("tab", { name: "記憶" }).click();
      await page.getByText("AI 就會記得那一段", { exact: false }).waitFor();
    }],
    ["筆記裡寫了兩段 {{memory}}", async (page) => {
      await addNote(page);
      await page.reload();
      await page.getByText("報告用繁體中文寫").waitFor();
    }],
    ["忘記第一段", async (page) => {
      await page.getByRole("button", { name: "忘記" }).first().click();
      await page.getByText("已忘記，文字還留在筆記裡。").waitFor();
    }],
    ["復原", async (page) => {
      await page.getByRole("button", { name: "復原" }).click();
      await page.getByText("作業一律交 PDF 檔，檔名寫學號").waitFor();
    }],
    ["深色", async (page) => {
      await page.emulateMedia({ colorScheme: "dark" });
    }],
  ],
};
