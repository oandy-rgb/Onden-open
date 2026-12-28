// 選取手寫頁上的圖片或貼紙，看按鈕站在哪：直的、轉 33°、轉 45°、靠四邊、小貼紙兩顆鈕，再看 1204 寬與深色。
// 每一步都檢查按鈕整顆在畫面上、按得到（沒有被把手或別的東西蓋住）。
const NOTE = "00000000-0000-4000-8000-00000000276a";

const post = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  for (let tries = 0; ; tries++) {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status < 300) return;
    if (r.status !== 404 || tries >= 40) throw new Error(`${method} ${path} → ${r.status}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}, { method, path, body });

const picture = (id, x, y, w, h, rot) => ({ id, x, y, w, h, rot, alt: id, updated_at: "" });
const PICTURES = [
  picture("直的", 330, 120, 340, 220), picture("轉 33°", 420, 470, 400, 260, -33), picture("轉 45°", 140, 500, 220, 160, 45),
  picture("靠左上角", 0, 0, 220, 160), picture("靠右邊", 760, 880, 240, 170), picture("靠左邊", 0, 900, 240, 170), picture("靠下邊", 330, 1180, 300, 180),
];
/** A flat blue picture, uploaded to the app's own store; its address. */
const upload = (page) => page.evaluate(async () => {
  const canvas = Object.assign(document.createElement("canvas"), { width: 40, height: 30 });
  const paint = canvas.getContext("2d");
  paint.fillStyle = "#7aa2d6";
  paint.fillRect(0, 0, 40, 30);
  const form = new FormData();
  form.append("file", await new Promise((done) => canvas.toBlob(done)), "blue.png");
  return (await (await fetch("/api/media", { method: "POST", body: form })).json()).url;
});
const line = (id, points) => ({ id, points, color: "#15130d", size: 6, toolId: "pen" });
const STICKER = {
  id: "小貼紙", x: 700, y: 150, w: 90, h: 70, src: "", alt: "小貼紙", updated_at: "",
  art: { v: 1, box: { w: 90, h: 70 }, texts: [], images: [], ink: { strokes: [line("s", [[5, 60], [45, 8], [85, 60]])], shapes: [] } },
};

/** Select the picture, then make sure every button can be taken: nothing lies over its middle or its corners. */
const select = async (page, name) => {
  const box = page.locator(`.page-image-box[aria-label="${name}"]`);
  await box.evaluate((el) => { el.scrollIntoView({ block: "center" }); el.focus(); });
  await page.waitForTimeout(400);
  const covered = await page.locator(".page-image-action").evaluateAll((buttons) => buttons.flatMap((button) => {
    const r = button.getBoundingClientRect();
    const points = [[0.5, 0.5], [0.15, 0.15], [0.85, 0.15], [0.15, 0.85], [0.85, 0.85]];
    return points.filter(([x, y]) => !button.contains(document.elementFromPoint(r.left + r.width * x, r.top + r.height * y)))
      .map(([x, y]) => `${button.getAttribute("aria-label")} (${x}, ${y})`);
  }));
  if (covered.length) throw new Error(`${name}：按不到 ${covered.join("、")}`);
};

export default {
  name: "圖片的刪除鈕站在哪",
  open: "?view=notes",
  steps: [
    ["打開手寫頁，選直的圖", async (page) => {
      await post(page, "POST", "/api/nodes", { id: NOTE, title: "圖片按鈕（假資料）", markdown: "" });
      const src = await upload(page);
      const ink = { version: 1, erased: {}, page: { width: 1000 }, strokes: [line("a", [[100, 1420], [500, 1440]])] };
      await post(page, "PUT", `/api/nodes/${NOTE}/attributes/ink_data`, { value: JSON.stringify(ink), value_type: "text" });
      await post(page, "PUT", `/api/nodes/${NOTE}/attributes/page_images`, { value: JSON.stringify({ v: 1, pages: { page: { images: PICTURES.map((p) => ({ ...p, src })) } } }), value_type: "text" });
      await post(page, "PUT", `/api/nodes/${NOTE}/attributes/page_stickers`, { value: JSON.stringify({ v: 1, pages: { page: { images: [STICKER] } } }), value_type: "text" });
      await page.goto(`${page.url().split("?")[0]}?view=notes&node=${NOTE}&lens=editor`);
      await page.locator(".page-ink-surface").first().waitFor();
      await page.locator('button[aria-label^="手（"]').first().click();
      await select(page, "直的");
    }],
    ["轉 33°", (page) => select(page, "轉 33°")],
    ["轉 45°", (page) => select(page, "轉 45°")],
    ["靠左上角", (page) => select(page, "靠左上角")],
    ["靠右邊", (page) => select(page, "靠右邊")],
    ["靠左邊", (page) => select(page, "靠左邊")],
    ["靠下邊", (page) => select(page, "靠下邊")],
    ["小貼紙，兩顆鈕", (page) => select(page, "小貼紙")],
    ["深色", async (page) => { await page.emulateMedia({ colorScheme: "dark" }); await select(page, "轉 33°"); }],
    ["1204 寬（手機維持原寬）", async (page, { phone }) => {
      if (!phone) await page.setViewportSize({ width: 1204, height: 800 });
      await select(page, "靠右邊");
    }],
  ],
};
