// 設定 › 書寫：預覽與文字大小、手寫那一組、打開「觸控筆」的選項、我的貼紙那一頁。貼紙是編的假資料。
// 手機從筆記列表右上的帳號鈕進設定，桌面用頂列的齒輪。
const openSettings = async (page, { phone }) => {
  if (!phone) { await page.locator(".app-topbar .topbar-settings").click(); return; }
  await page.getByRole("button", { name: "返回筆記列表" }).click();
  await page.getByRole("button", { name: /^我/ }).first().click();
  const settings = page.getByRole("button", { name: "設定", exact: true });
  await settings.click();
};

/** Two made-up stickers, saved through the app's own API. */
const seedStickers = (page) => page.evaluate(async () => {
  const stroke = (id, points) => ({ id, points, color: "#15130d", size: 8, toolId: "pen" });
  const make = async (n, name, set, points) => {
    const r = await fetch("/api/stickers", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": `00000000-0000-4000-8000-0000000d000${n}` },
      body: JSON.stringify({ id: `00000000-0000-4000-8000-0000000d000${n}`, name, set_name: set, content: { box: { w: 200, h: 160 }, ink: { strokes: [stroke(`s${n}`, points)], shapes: [] }, texts: [], images: [] } }) });
    if (r.status >= 300) throw new Error(`sticker ${r.status}`);
  };
  const ring = (cx, cy, r) => Array.from({ length: 33 }, (_, i) => [cx + r * Math.cos(i / 16 * Math.PI), cy + r * Math.sin(i / 16 * Math.PI), 0.5]);
  const line = (from, to) => Array.from({ length: 12 }, (_, i) => [from[0] + (to[0] - from[0]) * i / 11, from[1] + (to[1] - from[1]) * i / 11, 0.5]);
  await make(1, "圓圈", "記號", ring(100, 80, 65));
  await make(2, "打勾", "", [...line([30, 90], [80, 135]), ...line([80, 135], [175, 35])]);
});

export default {
  name: "設定的書寫頁",
  open: "?view=notes",
  steps: [
    ["打開設定的書寫頁", async (page, ctx) => {
      await seedStickers(page);
      await openSettings(page, ctx);
      await page.locator('[data-tab="notes"]').first().click();
    }],
    ["捲到手寫那一組", async (page) => {
      await page.locator('[data-setting-id="handwriting.stickers"]').scrollIntoViewIfNeeded();
    }],
    // 原生選單彈出的清單不在截圖裡：畫面不會變，清單的標題由元件測試驗。
    ["聚焦觸控筆的選單", async (page) => {
      await page.getByRole("combobox", { name: "觸控筆" }).focus();
    }, { still: "原生選單的清單截圖拍不到" }],
    ["打開我的貼紙", async (page) => {
      await page.locator('[data-setting-id="handwriting.stickers"]').getByRole("button", { name: /我的貼紙/ }).click();
    }],
    ["按一張貼紙", async (page) => {
      await page.getByRole("button", { name: "圓圈" }).click();
    }],
  ],
};
