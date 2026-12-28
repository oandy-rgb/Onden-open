// 嵌入框開著時別處改了同一段：框要換成新字、在新字後面打；打字途中被改，來源筆記要留下「等你決定」，框裡也要說。
const api = (page, method, path, body) => page.evaluate(async ([method, path, body]) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
  return r.json();
}, [method, path, body]);

const box = (page) => page.getByRole("textbox", { name: "來源內容" });
const saved = async (page) => {
  await page.waitForTimeout(2_500);
  await page.getByText(/正在儲存卡片|卡片有未儲存的修改/).waitFor({ state: "detached" });
};
/** Another writer replaces the last paragraph of the source note. */
const rewrite = async (page, id, to) => {
  const { markdown } = await api(page, "GET", `/api/nodes/${id}`);
  await api(page, "PATCH", `/api/nodes/${id}`, { markdown: markdown.replace(/[^\n]*(\n*)$/, `${to}$1`), base_markdown: markdown });
};
let source;

export default {
  name: "嵌入框開著時別處改了同一段",
  open: "?view=notes",
  steps: [
    ["打開嵌入別篇小節的筆記", async (page, { base }) => {
      source = (await api(page, "POST", "/api/nodes", { title: "嵌入來源", markdown: "## 本週目標\n\n讀完第一章。" })).id;
      const host = (await api(page, "POST", "/api/nodes", { title: "嵌入的筆記", markdown: "![[嵌入來源#本週目標]]\n\n結尾。" })).id;
      await page.goto(`${base}?view=notes&node=${host}`);
      await page.locator(".cm-embed .md-transclusion-body", { hasText: "讀完第一章" }).waitFor();
    }],
    ["點嵌入的內容", async (page) => {
      await page.locator(".cm-embed .md-transclusion-body").click();
      await box(page).waitFor();
    }],
    ["別處把那一段改了", async (page) => {
      await rewrite(page, source, "改讀第三章。");
      await page.waitForTimeout(5_000);
    }],
    ["在框裡接著打", async (page) => {
      await box(page).press("Control+End");
      await page.keyboard.type("也做習題。");
      await saved(page);
    }],
    ["打字途中別處又改了同一段", async (page) => {
      await box(page).press("Control+End");
      await page.keyboard.type("還有預習。");
      await rewrite(page, source, "改讀第四章。");
      await saved(page);
      await page.waitForTimeout(10_000);
    }],
    ["打開來源筆記看等你決定的地方", async (page) => {
      // 改前沒有框裡這一行，用標頭的按鈕。
      const line = page.getByRole("button", { name: /處等你決定/ }).last();
      if (await page.locator(".embed-edit-sheet").getByRole("button", { name: /處等你決定/ }).count()) await line.click();
      else await page.getByRole("button", { name: "開啟來源筆記" }).click();
      await page.locator(".md-editor-cm .cm-content", { hasText: "本週目標" }).waitFor();
    }],
  ],
};
