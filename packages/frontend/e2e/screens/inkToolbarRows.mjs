// The pen toolbar under a handwriting page: the Select tool, then the pen again. On a phone the bar is in rows with every
// button in view; on a desktop it stays one row. What each button's reach and size are is checked by
// e2e/browser-app/inkToolbarPhone.mjs.
const NOTE = "00000000-0000-4000-8000-0000000d0f31";
const STROKE = { id: "a", color: "#15130d", size: 6, toolId: "pen", points: [[200, 160, 0.5], [260, 190, 0.5], [330, 170, 0.5]] };

export default {
  name: "手寫工具列",
  open: "?view=notes",
  steps: [
    ["打開手寫頁", async (page, { base }) => {
      await page.evaluate(async ({ id, value }) => {
        const send = (method, path, body) => fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        await send("POST", "/api/nodes", { id, title: "手寫工具列（測試）", markdown: "" });
        await send("PUT", `/api/nodes/${id}/attributes/ink_data`, { value, value_type: "text" });
      }, { id: NOTE, value: JSON.stringify({ version: 1, strokes: [STROKE], erased: {}, page: { width: 1000 } }) });
      await page.waitForTimeout(800);
      await page.goto(`${base}?view=notes&node=${NOTE}&lens=editor`);
      await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
      await page.waitForTimeout(1500);
    }],
    ["用「選取」", (page) => page.locator('.ink-note-toolbar [data-ink-tool="select"]').click()],
    ["換回筆", (page) => page.locator('.ink-note-toolbar [data-ink-tool="pen"]').click()],
  ],
};
