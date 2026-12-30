// 筆記裡從自己的 PDF 剪下來的圖：在別處打字、存檔之後，圖還是原來那一個，沒有拆掉重畫。
import { makePdfPages } from "../layout-audit/seed.mjs";

const TITLE = "剪下來的圖";
const PICTURE = ".md-editor-cm .md-drawing-picture--region svg image";
const saved = async (page) => { for (let i = 0; i < 100; i++) { if (await page.evaluate(() => fetch("/api/browser-app/state").then((r) => r.json()).then((s) => !s.unsaved))) return; await page.waitForTimeout(200); } };

export default {
  name: "PDF 剪下來的圖不重畫",
  open: "?view=notes",
  steps: [
    ["打開有剪下來的圖的筆記", async (page, { base }) => {
      const id = await page.evaluate(async ([pdf, title]) => {
        const send = async (path, method, body) => (await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
        const form = new FormData();
        form.append("file", new File([await (await fetch(pdf)).blob()], "a.pdf", { type: "application/pdf" }));
        const { url } = await (await fetch("/api/media", { method: "POST", body: form })).json();
        const note = await send("/api/nodes", "POST", { title, markdown: `開場段落。\n\n![[${title}|ink=r1:1@50,50,600,300]]\n\n最後一段。` });
        await send(`/api/nodes/${note.id}/attributes/note_pages`, "PUT", { value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: url, from: 1, to: null }] }), value_type: "text" });
        return note.id;
      }, [`data:application/pdf;base64,${makePdfPages(1).toString("base64")}`, TITLE]);
      await saved(page);
      await page.goto(`${base}?view=notes&node=${id}&lens=editor`);
      await page.locator(PICTURE).waitFor();
    }],
    ["在最後一段打字、存檔：圖沒有換掉", async (page) => {
      await page.waitForTimeout(3_000); // the first save after opening is behind it
      await page.locator(PICTURE).evaluate((el) => { window.pictureBefore = el; });
      await page.locator(".md-editor-cm .cm-line", { hasText: "最後一段" }).click();
      await page.keyboard.press("End");
      await page.keyboard.type("再打幾個字");
      await page.waitForTimeout(3_000);
      if (!await page.evaluate((selector) => window.pictureBefore === document.querySelector(selector), PICTURE)) throw new Error("存檔後圖被拆掉重畫了");
    }],
  ],
};
