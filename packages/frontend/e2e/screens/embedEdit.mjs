// 點嵌入的小節直接改：停筆存檔後文字框要留著新字，接著改第二次，來源筆記的下一節還在。
const make = (page, title, markdown) => page.evaluate(async (body) => {
  const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`POST /api/nodes → ${r.status}`);
  return (await r.json()).id;
}, { title, markdown });

const box = (page) => page.getByRole("textbox", { name: "來源內容" });
const saved = async (page) => {
  await page.waitForTimeout(2_500);
  await page.locator(".embed-edit-status").waitFor({ state: "detached" });
};

export default {
  name: "修改嵌入的小節",
  open: "?view=notes",
  steps: [
    ["打開嵌入別篇小節的筆記", async (page, { base }) => {
      await make(page, "嵌入來源", "## 本週目標\n\n讀完第一章。\n\n## 下一節\n\n這一節要留著。");
      const host = await make(page, "嵌入的筆記", "![[嵌入來源#本週目標]]\n\n結尾。");
      await page.goto(`${base}?view=notes&node=${host}`);
      await page.locator(".cm-embed .md-transclusion-body", { hasText: "讀完第一章" }).waitFor();
    }],
    ["點嵌入的內容", async (page) => {
      await page.locator(".cm-embed .md-transclusion-body").click();
      await box(page).waitFor();
    }],
    ["改標題和內文，停筆等它存", async (page) => {
      await box(page).fill("## 本週進度\n\n讀完第二章。");
      await saved(page);
    }],
    ["再改一次", async (page) => {
      await box(page).press("Control+End");
      await page.keyboard.type("也做了習題。");
      await saved(page);
    }],
    ["打開來源筆記", async (page) => {
      await page.getByRole("button", { name: "開啟來源筆記" }).click();
      await page.locator(".md-editor-cm .cm-content", { hasText: "這一節要留著" }).waitFor();
    }],
  ],
};
