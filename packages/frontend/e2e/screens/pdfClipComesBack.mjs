// 筆記裡從 PDF 剪下來的圖，檔案一時讀不到：先是一個到那則筆記的連結，不說「已經刪除了」；連線回來，圖自己出現。
import { makePdfPages } from "../layout-audit/seed.mjs";

const TITLE = "一時讀不到的圖";
const EMBED = ".md-editor-cm .md-embed-block";

export default {
  name: "PDF 剪下來的圖連線回來自己補上",
  open: "?view=notes",
  steps: [
    ["檔案讀不到：一個連結", async (page, { base }) => {
      const id = await page.evaluate(async ([pdf, title]) => {
        const send = async (path, method, body) => (await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
        const form = new FormData();
        form.append("file", new File([await (await fetch(pdf)).blob()], "a.pdf", { type: "application/pdf" }));
        const { url } = await (await fetch("/api/media", { method: "POST", body: form })).json();
        const note = await send("/api/nodes", "POST", { title, markdown: `開場段落。\n\n![[${title}|ink=r1:1@50,50,600,300]]\n\n最後一段。` });
        await send(`/api/nodes/${note.id}/attributes/note_pages`, "PUT", { value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: url, from: 1, to: null }] }), value_type: "text" });
        return note.id;
      }, [`data:application/pdf;base64,${makePdfPages(1).toString("base64")}`, TITLE]);
      for (let i = 0; i < 100 && await page.evaluate(() => fetch("/api/browser-app/state").then((r) => r.json()).then((s) => s.unsaved)); i++) await page.waitForTimeout(200);
      // The browser version answers /api in the page itself (lib/browserAppBridge puts its own `fetch` on the window), so the
      // file is lost there: while `fileLost` is set, whatever `fetch` the page has gives something that is no PDF.
      await page.addInitScript(() => {
        window.fileLost = true;
        let now = window.fetch.bind(window);
        const losing = (ask) => async (input, init) => {
          const lost = window.fileLost && String(input?.url ?? input).includes("/api/media/");
          return lost ? new Response("x", { headers: { "content-type": "application/pdf" } }) : ask(input, init);
        };
        Object.defineProperty(window, "fetch", { configurable: true, get: () => now, set: (own) => { now = losing(own); } });
      });
      await page.goto(`${base}?view=notes&node=${id}&lens=editor`);
      await page.locator(`${EMBED} .md-embed-link`).waitFor();
    }],
    ["連線回來：圖自己出現", async (page) => {
      await page.evaluate(() => { window.fileLost = false; window.dispatchEvent(new Event("online")); });
      await page.locator(`${EMBED} .md-drawing-picture--region svg image`).waitFor();
    }],
  ],
};
