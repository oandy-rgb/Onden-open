// 嵌入編輯框存不了時（來源筆記在別處被刪掉）：留著輸入，可以把字複製走再關掉。
const call = (page, path, method, body) => page.evaluate(async ({ path, method, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${path} → ${r.status}`);
  return r.status === 204 ? null : r.json();
}, { path, method, body });

const box = (page) => page.getByRole("textbox", { name: "來源內容" });
let source;

export default {
  name: "存不了的嵌入修改：複製後關閉",
  open: "?view=notes",
  steps: [
    ["打開嵌入別篇小節的筆記並點嵌入的內容", async (page, { base }) => {
      await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
      source = (await call(page, "/api/nodes", "POST", { title: "嵌入來源", markdown: "## 本週目標\n\n讀完第一章。" })).id;
      const host = (await call(page, "/api/nodes", "POST", { title: "嵌入的筆記", markdown: "![[嵌入來源#本週目標]]\n\n結尾。" })).id;
      await page.goto(`${base}?view=notes&node=${host}`);
      await page.locator(".cm-embed .md-transclusion-body", { hasText: "讀完第一章" }).click();
      await box(page).waitFor();
    }],
    ["來源在別處被刪掉後改字，停筆等它存", async (page) => {
      await call(page, `/api/nodes/${source}`, "DELETE");
      await box(page).fill("## 本週目標\n\n讀完第二章。");
      await page.getByText("卡片修改尚未儲存").waitFor();
    }],
    ["按「複製我的字並關閉」", async (page) => {
      // 這個拒絕同時會打開復原面板；手機上它蓋在編輯框上面，先收起來。
      const collapse = page.getByRole("button", { name: "收合復原面板" });
      if (await collapse.isVisible()) await collapse.click();
      await page.getByRole("button", { name: "複製我的字並關閉" }).click();
      await box(page).waitFor({ state: "detached" });
    }],
  ],
};
