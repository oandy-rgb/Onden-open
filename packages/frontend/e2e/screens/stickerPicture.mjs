// 手寫頁的貼紙是一張圖片：打開有手寫的筆記 → 放大（手機約 200%）→ 打開貼紙面板 → 點一下放上 → 拖曳中 → 拉角放大 → 轉 45° → 在旁邊寫字。
const NOTE = "00000000-0000-4000-8000-0000000f0201";
const line = (id, points, color = "#15130d") => ({ id, points, color, size: 6, toolId: "pen" });
/** A small drawn face with a coloured tick beside it. */
const sticker = {
  v: 1, box: { w: 220, h: 160 }, texts: [], images: [],
  ink: {
    strokes: [line("m", [[55, 105], [85, 128], [120, 132], [150, 108]]), line("t", [[165, 40], [183, 68], [215, 8]], "#b4232c")],
    shapes: [
      { id: "f", kind: "ellipse", color: "#15130d", size: 6, fill: "none", start: [10, 10], end: [190, 155] },
      { id: "l", kind: "ellipse", color: "#1d4ed8", size: 6, fill: "solid", start: [60, 55], end: [78, 75] },
      { id: "r", kind: "ellipse", color: "#1d4ed8", size: 6, fill: "solid", start: [120, 55], end: [138, 75] },
    ],
  },
};

/** A write to the app's local server, tried again while it is still starting (404 from the static host). */
const post = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  for (let tries = 0; ; tries++) {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status < 300) return;
    if (r.status !== 404 || tries >= 40) throw new Error(`${method} ${path} → ${r.status}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}, { method, path, body });

const selected = (page) => page.locator(".page-image-box--selected");
/** Press in the middle of `locator` and drag by (dx, dy); `hold` leaves the button down (the picture mid-drag). */
async function drag(page, locator, dx, dy, hold = false) {
  const box = await locator.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 8 });
  if (!hold) await page.mouse.up();
}

export default {
  name: "手寫頁的貼紙",
  open: "?view=notes",
  steps: [
    ["打開有手寫的筆記", async (page) => {
      await post(page, "POST", "/api/nodes", { id: NOTE, title: "貼紙（假資料）", markdown: "" });
      const ink = { version: 1, erased: {}, page: { width: 1000 }, strokes: [
        line("a", [[380, 250], [430, 215], [470, 265], [520, 220]]), line("b", [[380, 320], [650, 312]]), line("c", [[380, 380], [580, 388]]),
        line("d", [[300, 760], [420, 730], [500, 775], [640, 740]]), line("e", [[300, 830], [620, 822]]),
      ] };
      await post(page, "PUT", `/api/nodes/${NOTE}/attributes/ink_data`, { value: JSON.stringify(ink), value_type: "text" });
      await post(page, "POST", "/api/stickers", { id: "11111111-2222-4333-8444-0000000000f1", name: "笑臉", set_name: "表情", content: sticker });
      await page.goto(`${page.url().split("?")[0]}?view=notes&node=${NOTE}&lens=editor`);
      await page.locator(".page-ink-surface").first().waitFor();
    }],
    ["放大（手機約 200%）", async (page, { phone }) => {
      for (let i = 0; i < (phone ? 4 : 1); i++) {
        await page.locator("[data-pdf-more]").first().click();
        await page.getByRole("menuitem", { name: "放大" }).click();
      }
      await page.keyboard.press("Escape");
    }],
    ["打開貼紙面板", async (page) => {
      await page.locator("[data-sticker-panel-button]").first().click();
      await page.getByRole("button", { name: "笑臉" }).waitFor();
    }],
    ["點一下放上", async (page) => {
      await page.getByRole("button", { name: "笑臉" }).click();
      await selected(page).waitFor();
    }],
    ["拖曳中", (page) => drag(page, selected(page), -30, -25, true)],
    ["放開", (page) => page.mouse.up(), { still: "貼紙停在拖到的地方" }],
    ["拉角放大", (page) => drag(page, page.locator('[data-page-image-handle="se"]'), 24, 18)],
    ["轉 45°", async (page) => {
      const box = await selected(page).boundingBox();
      const turn = await page.locator("[data-page-image-turn]").boundingBox();
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
      await page.mouse.move(turn.x + turn.width / 2, turn.y + turn.height / 2);
      await page.mouse.down();
      await page.mouse.move(cx - 60, cy + 60, { steps: 8 });
      await page.mouse.up();
    }],
    ["按別處，在旁邊寫字", async (page) => {
      const sheet = await page.locator(".page-ink-surface").first().boundingBox();
      const view = page.viewportSize();
      const x = Math.max(sheet.x, 0) + 40, y = Math.min(sheet.y + sheet.height, view.height - 190);
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 60, y - 30, { steps: 6 });
      await page.mouse.move(x + 110, y, { steps: 6 });
      await page.mouse.up();
    }],
  ],
};
