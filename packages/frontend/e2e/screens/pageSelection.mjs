// The Select tool on a handwriting page, zoomed to about 200%: select, paste, drag the copy away, pull a corner, and the
// bar at each edge of the view. On a touch screen the drags are fingers, with 「手指只捲動」 on (the owner's phone after a
// pen was seen). Each step checks what it shows. Also run over tablet and dark by e2e/browser-app/pageSelection.mjs.
import { pressInk } from "../browser-app/lib/inkBar.mjs";

const NOTE = "00000000-0000-4000-8000-0000000e0004";
const line = (id, y, x0 = 330, x1 = 520) => ({ id, color: "#15130d", size: 5, toolId: "pen", points: Array.from({ length: 13 }, (_, i) => [x0 + ((x1 - x0) * i) / 12, y + (i % 4) * 9, 0.5]) });
// Two handwritten-looking lines to select, and other writing under them that must stay where it is.
const STROKES = [line("a", 200), line("b", 235), line("other", 520, 250, 700)];

const sure = (ok, what) => { if (!ok) throw new Error(what); };
const scroller = ".pagebook-scroll";
const frameBox = (page) => page.locator(".ink-region-frame").boundingBox();
/** The page's drawing as saved: the first point of each stroke. */
export const starts = (page) => page.evaluate(async (id) => {
  const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=ink_data`)).json();
  return JSON.parse(rows.find((a) => a.key === "ink_data").value).strokes.map((s) => [s.id, Math.round(s.points[0][0]), Math.round(s.points[0][1])]);
}, NOTE);

/** A drag as the screen's own pointer: a finger on a touch screen, the mouse otherwise. `hold`: leave it down. */
export async function drag(page, from, to, { hold = false } = {}) {
  if (!(await page.evaluate(() => navigator.maxTouchPoints > 0))) {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 8 });
    if (!hold) await page.mouse.up();
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  const send = (type, at) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [] });
  await send("touchStart", from);
  for (let i = 1; i <= 8; i++) await send("touchMove", [from[0] + ((to[0] - from[0]) * i) / 8, from[1] + ((to[1] - from[1]) * i) / 8]);
  if (!hold) await send("touchEnd");
  page.__lift = () => send("touchEnd");
}

/** The bar is wholly on screen and on top (nothing over it), and does not cover the middle of the frame. */
export async function barReachable(page) {
  const bad = await page.evaluate(() => {
    const view = document.querySelector(".pagebook-scroll").getBoundingClientRect();
    return [...document.querySelectorAll(".ink-region-bar button")].filter((b) => {
      const r = b.getBoundingClientRect();
      const inside = r.left >= view.left - 1 && r.right <= view.right + 1 && r.top >= view.top - 1 && r.bottom <= view.bottom + 1;
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !inside || r.width < 44 || r.height < 44 || !(top === b || b.contains(top));
    }).map((b) => b.getAttribute("aria-label") ?? b.textContent);
  });
  sure(bad.length === 0, `動作列有按不到的按鈕：${bad.join("、")}`);
}

/** Scroll the pages so the frame sits at an edge of the view. */
const frameAt = async (page, edge) => {
  await page.evaluate(({ edge, scroller }) => {
    const view = document.querySelector(scroller), v = view.getBoundingClientRect(), f = document.querySelector(".ink-region-frame").getBoundingClientRect();
    if (edge === "left") view.scrollLeft += f.left - v.left - 2;
    if (edge === "right") view.scrollLeft += f.right - v.right + 2;
    if (edge === "top") view.scrollTop += f.top - v.top - 2;
    if (edge === "bottom") view.scrollTop += f.bottom - v.bottom + 2;
  }, { edge, scroller });
  await page.waitForTimeout(400);
  await barReachable(page);
};

export default {
  name: "手寫頁的選取",
  open: "?view=notes",
  steps: [
    ["打開有筆跡的手寫頁", async (page, { base }) => {
      await page.evaluate(async ({ id, value }) => {
        localStorage.setItem("onden.ink.stylusOnly", "1");
        const send = (method, path, body) => fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        await send("POST", "/api/nodes", { id, title: "選取（測試）", markdown: "" });
        await send("PUT", `/api/nodes/${id}/attributes/ink_data`, { value, value_type: "text" });
      }, { id: NOTE, value: JSON.stringify({ version: 1, strokes: STROKES, erased: {}, page: { width: 1000 } }) });
      await page.waitForTimeout(800);
      await page.goto(`${base}?view=notes&node=${NOTE}&lens=editor`);
      await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
      await page.waitForTimeout(1500);
      await page.locator('[aria-label*="放大畫面"], [title*="放大畫面"]').first().click();
      await page.waitForTimeout(600);
    }],
    ["放大到 200%", async (page) => {
      const view = await page.locator(scroller).boundingBox();
      const sheet = await page.locator(".pagebook-page").first().boundingBox();
      const at = [sheet.x + sheet.width * 0.43, sheet.y + sheet.width * 0.23];
      await page.mouse.move(Math.min(at[0], view.x + view.width - 5), Math.min(at[1], view.y + view.height - 5));
      await page.keyboard.down("Control");
      const zoom = () => page.locator(".pagebook").getAttribute("data-pagebook-zoom").then(Number);
      // In small turns: how much one wheel step zooms depends on the screen's pixel ratio.
      for (let i = 0; i < 40 && (await zoom()) < 1.95; i++) await page.mouse.wheel(0, -20);
      await page.keyboard.up("Control");
      await page.waitForTimeout(800);
      sure((await zoom()) >= 1.95 && (await zoom()) < 2.4, `沒有放大到約 200%：${await zoom()}`);
    }],
    ["用「選取」框住兩行字", async (page) => {
      await page.locator('[data-ink-tool="select"]').first().click();
      // The two lines in the middle of the view.
      await page.evaluate((scroller) => {
        const view = document.querySelector(scroller), v = view.getBoundingClientRect(), s = view.querySelector(".pagebook-page").getBoundingClientRect(), k = s.width / 1000;
        view.scrollLeft += s.left + 425 * k - (v.left + v.width / 2);
        view.scrollTop += s.top + 230 * k - (v.top + v.height * 0.4);
      }, scroller);
      await page.waitForTimeout(500);
      const s = await page.locator(".pagebook-page").first().boundingBox(), k = s.width / 1000;
      // A frame is dragged out with the mouse (a finger that only scrolls would have to hold first).
      await page.mouse.move(s.x + 320 * k, s.y + 180 * k);
      await page.mouse.down();
      await page.mouse.move(s.x + 480 * k, s.y + 290 * k, { steps: 8 });
      await page.mouse.up();
      await page.locator(".ink-region-bar").waitFor();
      await page.waitForTimeout(400);
      if (await page.evaluate(() => navigator.maxTouchPoints > 0)) sure(await page.locator(".ink-region-layer--finger-scrolls.ink-region-layer--selection").count() > 0, "「手指只捲動」沒有開著");
      await barReachable(page);
    }],
    ["複製再貼上：複本在原件旁", async (page) => {
      const before = await frameBox(page);
      await page.locator(".ink-region-bar [data-page-copy]").click();
      await pressInk(page, "paste");
      await page.waitForTimeout(1600);
      const after = await frameBox(page);
      const clear = after.x >= before.x + before.width || after.x + after.width <= before.x || after.y >= before.y + before.height || after.y + after.height <= before.y;
      sure(clear, "貼上的複本蓋在原件上");
      const view = await page.locator(scroller).boundingBox();
      sure(after.x >= view.x - 1 && after.x + after.width <= view.x + view.width + 1 && after.y >= view.y - 1 && after.y + after.height <= view.y + view.height + 1, "貼上的複本不在看得到的地方");
    }],
    ["拖走複本（還沒放開）", async (page) => {
      const b = await frameBox(page);
      await drag(page, [b.x + b.width / 2, b.y + b.height / 2], [b.x + b.width / 2 + 30, b.y + b.height / 2 + 120], { hold: true });
      await page.waitForTimeout(300);
      // The picture that follows the drag has the writing on it, and it is inside the frame.
      const seen = await page.evaluate(() => {
        const c = document.querySelector(".ink-selection-ghost");
        if (!c) return null;
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        let painted = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) painted += 1;
        const g = c.getBoundingClientRect(), f = document.querySelector(".ink-region-frame").getBoundingClientRect();
        return { painted, off: Math.hypot(g.left - f.left, g.top - f.top) };
      });
      sure(seen && seen.painted > 200 && seen.off < 3, `拖動時內容沒有跟著走：${JSON.stringify(seen)}`);
    }],
    ["放開：原件留在原處", async (page) => {
      if (page.__lift) await page.__lift(); else await page.mouse.up();
      await page.waitForTimeout(1600);
      const all = await starts(page);
      sure(all.length === 5, `筆畫數不對：${all.length}`);
      const original = JSON.stringify(all.slice(0, 3));
      sure(original === JSON.stringify([["a", 330, 200], ["b", 330, 235], ["other", 250, 520]]), `原件或旁邊的字被帶走了：${original}`);
      await barReachable(page);
    }],
    ["拉右下角放大", async (page) => {
      // The corner is pulled from the middle of the view (a finger cannot pull what is off screen).
      await page.evaluate((scroller) => {
        const view = document.querySelector(scroller), v = view.getBoundingClientRect(), f = document.querySelector(".ink-region-frame").getBoundingClientRect();
        view.scrollLeft += f.left + f.width / 2 - (v.left + v.width * 0.45);
        view.scrollTop += f.top + f.height / 2 - (v.top + v.height * 0.4);
      }, scroller);
      await page.waitForTimeout(400);
      const before = await frameBox(page);
      const h = await page.locator('[data-ink-region-handle="se"]').boundingBox();
      const from = [h.x + h.width / 2, h.y + h.height / 2];
      await drag(page, from, [from[0] + before.width * 0.3, from[1] + before.height * 0.3]);
      await page.waitForTimeout(1200);
      sure((await frameBox(page)).width > before.width * 1.15, "框沒有變大");
      await barReachable(page);
    }],
    ["框在畫面左邊緣", (page) => frameAt(page, "left")],
    ["框在畫面右邊緣", (page) => frameAt(page, "right")],
    ["框在畫面下邊緣", (page) => frameAt(page, "bottom")],
    ["框在畫面上邊緣", (page) => frameAt(page, "top")],
  ],
};
