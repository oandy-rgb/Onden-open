// 貼紙白邊：手寫、彩色去背圖、照片各一小一大放在手寫頁上 → 從小選單開一張的白邊 → 全部開 → 復原成沒開的那張 → 深色。
const NOTE = "00000000-0000-4000-8000-0000000f0301";
const line = (id, points, color = "#15130d") => ({ id, points, color, size: 6, toolId: "pen" });
/** A face drawn with an outline that is not quite closed, and two words' worth of strokes beside it. */
const ring = Array.from({ length: 33 }, (_, i) => {
  const a = -1.2 + (i / 32) * (2 * Math.PI - 0.22);
  return [Math.round(80 + 70 * Math.cos(a)), Math.round(80 + 70 * Math.sin(a))];
});
const face = {
  v: 1, box: { w: 240, h: 160 }, texts: [], images: [],
  ink: {
    strokes: [line("o", ring), line("m", [[50, 100], [75, 118], [100, 115]]), line("t", [[170, 45], [185, 70], [225, 15]], "#b4232c"), line("u", [[172, 110], [200, 108], [232, 112]])],
    shapes: [
      { id: "l", kind: "ellipse", color: "#1d4ed8", size: 6, fill: "solid", start: [48, 52], end: [66, 72] },
      { id: "r", kind: "ellipse", color: "#1d4ed8", size: 6, fill: "solid", start: [96, 52], end: [114, 72] },
    ],
  },
};
const picture = (w, h, src) => ({ v: 1, box: { w, h }, texts: [], ink: { strokes: [], shapes: [] }, images: [{ x: 0, y: 0, w, h, src, alt: "" }] });

/** A write to the app's local server, tried again while it is still starting (404 from the static host). */
const post = (page, method, path, body) => page.evaluate(async ({ method, path, body }) => {
  for (let tries = 0; ; tries++) {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status < 300) return;
    if (r.status !== 404 || tries >= 40) throw new Error(`${method} ${path} → ${r.status}`);
    await new Promise((done) => setTimeout(done, 250));
  }
}, { method, path, body });

/** A coloured star with nothing behind it, and a 「photo」 with no transparency; their addresses once uploaded. */
const upload = (page) => page.evaluate(async () => {
  const send = async (name, w, h, draw) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: w, height: h });
    draw(canvas.getContext("2d"));
    const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
    const form = new FormData();
    form.append("file", blob, name);
    const r = await fetch("/api/media", { method: "POST", body: form });
    if (!r.ok) throw new Error(`upload → ${r.status}`);
    return (await r.json()).url;
  };
  const star = await send("star.png", 200, 200, (c) => {
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 42 : 96, a = -Math.PI / 2 + (i * Math.PI) / 5;
      c.lineTo(100 + r * Math.cos(a), 104 + r * Math.sin(a));
    }
    c.closePath();
    c.fillStyle = "#f2b01e";
    c.fill();
    c.fillStyle = "#c2410c";
    c.beginPath();
    c.arc(100, 112, 24, 0, 2 * Math.PI);
    c.fill();
  });
  const photo = await send("photo.png", 240, 170, (c) => {
    const sky = c.createLinearGradient(0, 0, 0, 170);
    sky.addColorStop(0, "#7dd3fc");
    sky.addColorStop(1, "#f0f9ff");
    c.fillStyle = sky;
    c.fillRect(0, 0, 240, 170);
    c.fillStyle = "#166534";
    c.beginPath();
    c.moveTo(0, 170);
    c.lineTo(80, 60);
    c.lineTo(150, 130);
    c.lineTo(190, 90);
    c.lineTo(240, 150);
    c.lineTo(240, 170);
    c.fill();
  });
  return { star, photo };
});

const state = { urls: null };
const placed = (edge) => {
  const one = (id, art, x, y, w, h) => ({ id, x, y, w, h, alt: id, updated_at: "2026-12-24T00:00:00.000Z", art, ...(edge ? { fx: { edge: "white" } } : {}) });
  const star = picture(200, 200, state.urls.star), photo = picture(240, 170, state.urls.photo);
  return JSON.stringify({ v: 1, pages: { page: { images: [
    one("face-small", face, 80, 90, 180, 120), one("face-big", face, 400, 50, 480, 320),
    one("star-small", star, 120, 330, 110, 110), one("star-big", star, 480, 420, 340, 340),
    one("photo-small", photo, 80, 560, 140, 99), one("photo-big", photo, 360, 820, 480, 340),
  ] } } });
};
const open = async (page) => {
  await page.goto(`${page.url().split("?")[0]}?view=notes&node=${NOTE}&lens=editor`);
  await page.locator(".page-ink-surface").first().waitFor();
  await page.locator("[data-page-sticker]").first().waitFor();
};
const put = (page, edge) => post(page, "PUT", `/api/nodes/${NOTE}/attributes/page_stickers`, { value: placed(edge), value_type: "text" });
/** Choose the Hand tool and pick the small drawn face. */
const pickFace = async (page) => {
  await page.locator(".ink-note-toolbar").getByRole("button", { name: /^手（/ }).first().click();
  await page.locator('[data-page-image-box="face-small"]').click();
};

export default {
  name: "貼紙白邊",
  open: "?view=notes",
  steps: [
    ["沒有白邊（手寫、彩色圖、照片，各一小一大）", async (page) => {
      await post(page, "POST", "/api/nodes", { id: NOTE, title: "貼紙白邊（假資料）", markdown: "" });
      state.urls = await upload(page);
      await post(page, "PUT", `/api/nodes/${NOTE}/attributes/ink_data`, { value: JSON.stringify({ version: 1, erased: {}, page: { width: 1000 }, strokes: [line("a", [[300, 1230], [500, 1224], [700, 1232]])] }), value_type: "text" });
      await put(page, false);
      await open(page);
    }],
    ["點小笑臉，打開小選單", async (page) => {
      await pickFace(page);
      await page.locator("[data-page-sticker-more]").click();
    }],
    ["按「白邊」", (page) => page.locator("[data-page-sticker-edge]").click()],
    ["復原一步", (page) => page.keyboard.press("Control+z")],
    ["重做一步", (page) => page.keyboard.press("Control+Shift+z")],
    ["全部開白邊", async (page) => { await put(page, true); await open(page); }],
    ["深色", (page) => page.emulateMedia({ colorScheme: "dark" })],
    ["深色，沒開白邊", async (page) => { await put(page, false); await open(page); }],
  ],
};
