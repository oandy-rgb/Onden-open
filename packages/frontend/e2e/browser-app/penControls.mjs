// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/penControls.mjs [--dir <dist>]
// A stylus on the controls that lie on a handwriting page: each one gets its click. What a browser does for a pen is
// a pen pointerdown, then a touchstart; a cancelled touchstart means no click. The pointerdown here is dispatched by the
// script (CDP has no pen touch), the touch is CDP's own trusted one, so whether a click follows is Chromium's decision.
// This is an emulation: it does not prove what a real S Pen on the owner's phone sends. Exit code 1 when a check fails.
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";
import { pressInk } from "./lib/inkBar.mjs";

const dir = process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : undefined;
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

const NOTE = "00000000-0000-4000-8000-0000000e0003";
const BOX = { id: "t1", x: 80, y: 420, w: 300, text: "example", size: 24, color: "#15130d", align: "left", at: 1 };
const PICTURE = { id: "i1", x: 450, y: 560, w: 300, h: 200, src: "/api/media/0123456789abcdef0123456789abcdef.png", alt: "example", at: 1 };
const stroke = { id: "s1", color: "#15130d", size: 6, toolId: "pen", points: [[200, 160], [260, 190], [330, 170]] };

/** Count the clicks the page gets, and whether the last touchstart was cancelled. */
const watch = (page) => page.evaluate(() => {
  window.__seen = { clicks: 0, cancelled: null };
  addEventListener("click", () => { window.__seen.clicks += 1; }, true);
  addEventListener("touchstart", (e) => { window.__seen.cancelled = e.defaultPrevented; });
});

/** A pen tap on the middle of `target`: whether it is on top there, whether the browser made a click, whether the touch was cancelled. */
const penTapper = (page, cdp) => async (target) => {
  await target.scrollIntoViewIfNeeded();
  const b = await target.boundingBox();
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  const hit = await target.evaluate((el, [x, y]) => {
    const top = document.elementFromPoint(x, y);
    if (!top || !(el === top || el.contains(top))) return false;
    window.__seen = { clicks: 0, cancelled: null };
    top.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "pen", pointerId: 77, clientX: x, clientY: y, buttons: 1 }));
    return true;
  }, [x, y]);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(250);
  return { hit, ...(await page.evaluate(() => window.__seen)) };
};
const pressWith = (penTap) => async (target, what) => {
  const r = await penTap(target);
  check(r.hit && r.clicks > 0, `pen clicks ${what}${r.hit ? "" : " (something lies over it)"}`);
};

const browser = await launch();
const site = await startSite(dir);

for (const vp of [VIEWPORTS.find((v) => v.id === "pixel5"), VIEWPORTS.find((v) => v.id === "1204")]) {
  console.log(`\n== ${vp.id}`);
  const { context, page } = await openApp(browser, site, vp, { seed: false });
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
  }, { method, path, body });
  await call("POST", "/api/nodes", { id: NOTE, title: "筆按鈕（測試）", markdown: "" });
  const put = (key, value) => call("PUT", `/api/nodes/${NOTE}/attributes/${key}`, { value: JSON.stringify(value), value_type: "text" });
  await put("ink_data", { version: 1, strokes: [stroke], erased: {}, page: { width: 1000 } });
  await put("page_text", { version: 1, pages: { page: { boxes: [BOX] } } });
  await put("page_images", { version: 1, pages: { page: { images: [PICTURE] } } });
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${NOTE}&lens=editor`);
  await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
  await page.waitForTimeout(1500);
  const cdp = await context.newCDPSession(page);
  await watch(page);
  const press = pressWith(penTapper(page, cdp));
  // The tools are switched and the views reset by script: what is under test is the controls on the page.
  const tool = async (id) => {
    await pressInk(page, id, (button) => button.dispatchEvent("click"));
    await page.evaluate(() => { for (const el of document.querySelectorAll("*")) if (el.scrollTop) el.scrollTop = 0; });
    await page.waitForTimeout(300);
  };
  const frame = async () => {
    const s = await page.locator(".page-ink-surface").first().boundingBox();
    const k = s.width / 1000;
    await page.mouse.move(s.x + 150 * k, s.y + 110 * k);
    await page.mouse.down();
    await page.mouse.move(s.x + 400 * k, s.y + 240 * k, { steps: 6 });
    await page.mouse.up();
    await page.locator(".ink-region-bar").first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(300);
  };
  const bar = page.locator(".ink-region-bar button");

  for (const name of ["select", "quote"]) {
    await tool(name);
    await frame();
    const count = await bar.count();
    for (let i = 0; i < count; i++) {
      if (!(await bar.count())) await frame();
      const button = bar.nth(i);
      await press(button, `${name}: ${(await button.getAttribute("aria-label")) ?? (await button.innerText())}`);
      await page.keyboard.press("Escape"); // whatever the button opened or left is put away
      const undo = page.locator('.ink-note-toolbar button[aria-label^="復原"]');
      if (await undo.isEnabled()) await undo.dispatchEvent("click"); // 刪除 took the stroke: put it back
      await page.waitForTimeout(200);
    }
  }

  await tool("hand");
  await page.locator("[data-page-image-box]").focus();
  await press(page.locator(".page-image-delete"), "a picture's delete button");
  await tool("text");
  await page.locator("[data-page-text-box]").dblclick();
  await press(page.locator(".page-text-input"), "a text box's typing area");
  await page.locator("[data-page-text-box]").dblclick();
  await press(page.locator(".page-text-size--large"), "the text box bar");

  await tool("pen");
  await press(page.locator(".pagebook-add"), "「Add page」");

  // Everywhere else the pen still draws: a stroke that starts beside a button is kept from scrolling and is saved.
  await page.locator(".pagebook-add").scrollIntoViewIfNeeded();
  const sheet = await page.locator(".pagebook-page").last().boundingBox();
  const add = await page.locator(".pagebook-add").boundingBox();
  const y = Math.min(add.y - 30, sheet.y + sheet.height - 30), x = sheet.x + sheet.width / 2;
  const strokes = () => page.evaluate(async (id) => {
    const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=ink_data`)).json();
    const doc = JSON.parse(rows.find((a) => a.key === "ink_data").value);
    return (JSON.stringify(doc).match(/"toolId"/g) ?? []).length; // every page's strokes
  }, NOTE);
  const before = await strokes();
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1, pointerType: "pen" });
  for (let i = 1; i <= 6; i++) await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x + i * 8, y: y + i * 2, button: "left", buttons: 1, pointerType: "pen" });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x + 48, y: y + 12, button: "left", buttons: 0, clickCount: 1, pointerType: "pen" });
  await page.waitForTimeout(2500);
  check((await strokes()) > before, "a pen stroke beside a button still draws");
  await context.close();
}

// The whiteboard: what lies over its ink layer (the pen's toolbar, the buttons of an ink selection, a selected card's).
{
  console.log("\n== whiteboard 1204");
  const { context, page } = await openApp(browser, site, VIEWPORTS.find((v) => v.id === "1204"), { seed: false });
  await page.evaluate(async ({ id, value }) => {
    const send = async (method, path, body) => {
      const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (r.status >= 300) throw new Error(`${path} → ${r.status} ${await r.text()}`);
    };
    await send("POST", "/api/nodes", { id, title: "白板筆按鈕（測試）", markdown: "" });
    await send("PUT", `/api/nodes/${id}/attributes/board_ink`, { value, value_type: "text" });
  }, { id: NOTE, value: JSON.stringify({ version: 1, strokes: [{ ...stroke, points: [[200, 200], [260, 230], [320, 200]] }], erased: {}, page: { width: 1000 } }) });
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${NOTE}&lens=canvas`);
  await page.locator(".react-flow__pane").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  const cdp = await context.newCDPSession(page);
  const penTap = penTapper(page, cdp);
  await watch(page);
  const press = pressWith(penTap);
  const pane = await page.locator(".react-flow__pane").boundingBox();
  await page.keyboard.down("Shift"); // box-select the whole board
  await page.mouse.move(pane.x + 4, pane.y + 60);
  await page.mouse.down();
  await page.mouse.move(pane.x + pane.width - 8, pane.y + pane.height - 100, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.locator('[data-testid="ink-selection"]').waitFor({ timeout: 5000 });
  await press(page.locator(".canvas-ink-selection-actions button"), "the board's ink selection: 存成貼紙");
  await page.keyboard.press("Escape");
  await context.close();
}

await browser.close();
site.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
