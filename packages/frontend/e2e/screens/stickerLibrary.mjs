// 匯入 Excalidraw 貼紙庫：手寫頁打開貼紙面板 → 「匯入…」選一個庫檔 → 預覽（每個項目、帶不進來的）→ 匯入 → 面板打開那一集 → 壞掉的檔案；
// 最後換深色再看一次預覽與面板。庫檔是這裡自己寫的小資料（不是任何人的作品）。
const NOTE = "00000000-0000-4000-8000-0000000f0c01";
const line = (id, points, extra = {}) => ({ id, type: "line", x: 0, y: 0, width: 100, height: 100, strokeColor: "#1e1e1e", strokeWidth: 2, points, ...extra });
const shape = (id, type, extra = {}) => ({ id, type, x: 0, y: 0, width: 100, height: 70, strokeColor: "#1971c2", backgroundColor: "transparent", strokeWidth: 2, ...extra });
const word = (id, text, extra = {}) => ({ id, type: "text", x: 20, y: 24, width: 60, height: 25, text, fontSize: 22, strokeColor: "#1e1e1e", ...extra });
const library = JSON.stringify({
  type: "excalidrawlib", version: 2, source: "https://excalidraw.com",
  libraryItems: [
    { id: "house", name: "房子", elements: [line("a", [[0, 50], [50, 0], [100, 50], [100, 110], [0, 110], [0, 50], [100, 50]])] },
    { id: "bubble", name: "對話框", elements: [shape("b", "ellipse"), word("c", "嗨")] },
    { id: "warn", name: "注意", elements: [shape("d", "diamond", { strokeColor: "#e03131", backgroundColor: "#ffc9c9", fillStyle: "solid" }), word("e", "!", { x: 44, y: 22, width: 12 })] },
    { id: "tilted", name: "歪的框", elements: [shape("f", "rectangle", { angle: 0.4 }), word("g", "歪", { angle: 0.4 })] },
    { id: "photo", name: "照片", elements: [{ id: "h", type: "image", x: 0, y: 0, width: 50, height: 50, fileId: "gone" }] },
  ],
});
const choose = async (page, text, name) => {
  await page.getByLabel("貼紙庫檔案").setInputFiles({ name, mimeType: "application/json", buffer: Buffer.from(text) });
};
const openPanel = async (page, base) => {
  await page.goto(`${base}?view=notes&node=${NOTE}&lens=editor`);
  await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
  await page.waitForTimeout(1200);
  await page.locator("[data-sticker-panel-button]").first().click();
  await page.locator("[data-sticker-panel]").waitFor();
};
const preview = async (page) => {
  await choose(page, library, "小圖示.excalidrawlib");
  await page.locator("[data-sticker-import-item]").first().waitFor();
};
const toLeftOut = (page) => page.locator("[data-sticker-import-leftout]").scrollIntoViewIfNeeded();

export default {
  name: "匯入貼紙庫",
  open: "?view=notes",
  steps: [
    ["手寫頁打開貼紙面板", async (page, { base }) => {
      await page.evaluate(async (id) => {
        const send = (method, path, body) => fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        await send("POST", "/api/nodes", { id, title: "貼紙庫匯入（測試）", markdown: "" });
        await send("PUT", `/api/nodes/${id}/attributes/ink_data`, { value: JSON.stringify({ version: 1, strokes: [{ id: "s", points: [[200, 400], [300, 460]], color: "#15130d", size: 5, toolId: "pen" }], erased: {}, page: { width: 1000 } }), value_type: "text" });
      }, NOTE);
      await openPanel(page, base);
    }],
    ["選一個庫檔，看到預覽", preview],
    ["帶不進來的東西和授權", toLeftOut, { still: "預覽不長時，整個對話框本來就看得到" }],
    ["按匯入，面板打開那一集", async (page) => {
      await page.getByRole("button", { name: /^匯入 \d+ 張$/ }).click();
      await page.getByRole("tab", { name: "小圖示" }).waitFor();
      await page.locator("[data-sticker-tile]").first().waitFor();
    }],
    ["按「復原」，整批收起來", async (page) => {
      await page.locator("[data-sticker-imported]").getByRole("button", { name: "復原" }).click();
      await page.getByRole("tab", { name: "小圖示" }).waitFor({ state: "detached" });
    }],
    ["再選同一個檔：它們在最近刪除裡", preview],
    ["勾「放回來」再匯入", async (page) => {
      await page.getByRole("checkbox", { name: /放回來/ }).check();
      await page.getByRole("button", { name: /^匯入 \d+ 張$/ }).click();
      await page.locator("[data-sticker-tile]").first().waitFor();
    }],
    ["點一張放到頁面上", async (page) => {
      await page.getByRole("button", { name: "房子", exact: true }).click();
    }],
    ["同一個檔再選一次：說匯入過了", async (page) => {
      await preview(page);
      await page.locator("[data-sticker-import-nothing]").waitFor();
    }],
    ["壞掉的檔案", async (page) => {
      await page.getByTestId("sticker-import-dialog").getByRole("button", { name: "取消" }).click();
      await choose(page, "{ this is not json", "壞的.excalidrawlib");
      await page.locator("[data-sticker-import-problem]").waitFor();
    }],
    ["深色：面板裡的那一集", async (page, { base }) => {
      await page.getByRole("button", { name: "關閉" }).last().click();
      await page.emulateMedia({ colorScheme: "dark" });
      await openPanel(page, base);
      await page.getByRole("tab", { name: "小圖示" }).click();
    }],
    ["深色：預覽", preview],
    ["深色：帶不進來的東西", toLeftOut, { still: "預覽不長時，整個對話框本來就看得到" }],
    ["深色：壞掉的檔案", async (page) => {
      await page.getByTestId("sticker-import-dialog").getByRole("button", { name: "取消" }).click();
      await choose(page, "{ this is not json", "壞的.excalidrawlib");
      await page.locator("[data-sticker-import-problem]").waitFor();
    }],
  ],
};
