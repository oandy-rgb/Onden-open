// 把貼紙從面板拖到頁面：按住貼紙浮起 → 移動（面板收成「拖回這裡取消」）→ 在頁面上放手；拖回那一條＝取消；原地放手＝選單。
// 手指用 CDP 的觸控事件（真的觸控手勢，不是滑鼠）。寬螢幕那一欄改成平板直向（834×1112）。
import { steps as builtin } from "./builtinStickers.mjs";

const panel = (page) => page.locator("[data-sticker-panel]");
const middle = async (locator) => { const b = await locator.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
const fingers = new WeakMap();
const finger = async (page, type, at) => {
  if (!fingers.has(page)) fingers.set(page, await page.context().newCDPSession(page));
  await fingers.get(page).send("Input.dispatchTouchEvent", { type, touchPoints: at ? [{ x: at.x, y: at.y, id: 1 }] : [] });
};
const tile = (page, name) => panel(page).getByRole("button", { name, exact: true });
const hold = async (page, name) => { const at = await middle(tile(page, name)); await finger(page, "touchStart", at); await page.waitForTimeout(450); return at; };
const slide = async (page, from, to) => { for (let i = 1; i <= 10; i++) { await finger(page, "touchMove", { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 }); await page.waitForTimeout(16); } await page.waitForTimeout(350); };
const onPage = async (page) => { const b = await page.locator(".page-ink-surface").first().boundingBox(); return { x: b.x + Math.min(b.width, 400) * 0.45, y: Math.max(b.y, 0) + 330 }; };

let from;
export default { name: "把貼紙拖到頁面", open: "?view=notes", steps: [
  builtin("light")[0],
  ["打開貼紙面板（內建）", async (page) => { await page.locator("[data-sticker-panel-button]").first().click(); await panel(page).locator("[data-sticker-tile]").first().waitFor(); }],
  ["按住一張：它浮起來", async (page) => { from = await hold(page, "大笑"); }],
  ["拖到頁面上：面板讓開", async (page) => { await slide(page, from, await onPage(page)); await page.locator("[data-sticker-home]").waitFor(); }],
  ["放手：留在手指的位置，已選取", async (page) => { await finger(page, "touchEnd"); await page.locator(".page-image-box--selected").waitFor(); }],
  ["再拖一張，拖回那一條", async (page) => {
    if (await panel(page).count() === 0) await page.locator("[data-sticker-panel-button]").first().click();
    await panel(page).locator("[data-sticker-tile]").first().waitFor();
    await page.waitForTimeout(400);
    const start = await hold(page, "大笑");
    const over = await onPage(page);
    await slide(page, start, over);
    const strip = await page.locator("[data-sticker-home]").boundingBox();
    await slide(page, over, { x: strip.x + strip.width / 2, y: strip.y + 24 });
    await page.locator(".sticker-home--over").waitFor();
  }],
  ["放手：沒有放上去，面板回來", async (page) => { await finger(page, "touchEnd"); await page.locator("[data-sticker-home]").waitFor({ state: "detached" }); if (await page.locator(".page-image-box").count() !== 1) throw new Error("取消卻多放了一張"); }],
  ["很快拖一小段就放手（面板還在滑下去）：照樣放上去", async (page) => {
    await page.waitForTimeout(400);
    const at = await hold(page, "大笑");
    const to = { x: at.x + 14, y: at.y - 40 };
    await finger(page, "touchMove", { x: at.x + 7, y: at.y - 20 });
    await finger(page, "touchMove", to);
    await finger(page, "touchEnd");
    await page.locator("[data-page-images-part='art'] .sticker-art").nth(1).waitFor({ timeout: 5000 });
  }],
] };
