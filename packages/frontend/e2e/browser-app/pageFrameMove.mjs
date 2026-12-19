// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pageFrameMove.mjs [--shots <dir>]
// 手寫頁的「選取」框帶著筆跡走：圈一個範圍 → 拖動框（筆跡位置變）→ 拖角（大小變、等比例）→ 復原一次退回一次。
// 真實 Chromium，桌面與手機尺寸（手機只是 viewport 模擬，不是真機）。Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite();
const RUNS = [
  { name: "desktop-light", vp: VIEWPORTS.find((v) => v.id === "1280") },
  { name: "phone", vp: VIEWPORTS.find((v) => v.id === "pixel5") },
];

for (const { name, vp } of RUNS) {
  console.log(`\n== ${name}`);
  const { page } = await openApp(browser, site, vp, { seed: false });
  const A = "00000000-0000-4000-8000-0000000e0001", B = "00000000-0000-4000-8000-0000000e0002";
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  for (const [id, title] of [[A, "搬移（測試）"]]) {
    await call("POST", "/api/nodes", { id, title, markdown: "" });
    await call("PUT", `/api/nodes/${id}/attributes/ink_data`, { value: JSON.stringify({ version: 1, strokes: [], erased: {}, page: { width: 1000 } }), value_type: "text" });
  }
  await waitSaved(page);

  /** The stroke ids saved in a note's drawing. */
  const strokeIds = (id) => page.evaluate(async (id) => {
    const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=ink_data`)).json();
    const value = (Array.isArray(rows) ? rows : []).find((a) => a.key === "ink_data")?.value ?? "";
    return value ? (JSON.parse(value).strokes ?? []).map((s) => s.id) : [];
  }, id);
  const until = async (probe, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(400); } return false; };
  const shot = (label) => shots ? page.screenshot({ path: join(shots, `${name}-${label}.png`) }) : Promise.resolve();
  const open = async (id) => {
    await page.goto(`${site.base}?view=notes&node=${id}&lens=editor`);
    await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
    await page.waitForTimeout(1200);
  };
  // Another note by the app's own navigation: a reload would empty the in-memory clipboard (as on the board).
  const goTo = async (id) => {
    await page.evaluate((id) => { history.pushState({}, "", `?view=notes&node=${id}&lens=editor`); window.dispatchEvent(new PopStateEvent("popstate")); }, id);
    await page.waitForFunction((title) => document.querySelector(".obsidian-title-input")?.value === title, id === B ? "我的手寫（測試）" : "素材（測試）", { timeout: 30_000 });
    await page.waitForSelector(".page-ink-surface", { timeout: 30_000 });
    await page.waitForTimeout(1200);
  };
  const tool = async (id) => { await page.locator(`[data-ink-tool="${id}"]`).first().click(); await page.waitForTimeout(200); };
  const surfaceBox = async () => { const s = page.locator(".page-ink-surface").first(); await s.scrollIntoViewIfNeeded(); return s.boundingBox(); };
  // Fractions of what is visible of the page (a phone shows part of it, under the top bar and above the toolbar).
  const drag = async (box, fx0, fy0, fx1, fy1) => {
    const vh = page.viewportSize().height;
    const top = Math.max(box.y, 90), bottom = Math.min(box.y + box.height, vh - 220);
    const at = (fx, fy) => [box.x + box.width * fx, top + (bottom - top) * fy];
    await page.mouse.move(...at(fx0, fy0));
    await page.mouse.down();
    await page.mouse.move(...at(fx1, fy1), { steps: 8 });
    await page.mouse.up();
  };

  const bounds = async () => page.evaluate(async (id) => {
    const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=ink_data`)).json();
    const value = (Array.isArray(rows) ? rows : []).find((a) => a.key === "ink_data")?.value ?? "";
    const pts = value ? (JSON.parse(value).strokes ?? []).flatMap((s) => s.points) : [];
    if (!pts.length) return null;
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }, A);
  const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

  await open(A);
  let box = await surfaceBox();
  await drag(box, 0.2, 0.1, 0.4, 0.14);
  check(await until(async () => (await strokeIds(A)).length === 1), "a stroke is saved");
  await waitSaved(page);
  const first = await bounds();
  await tool("select");
  box = await surfaceBox();
  // Frame the stroke where it really is (the tool bar changes the layout, so fractions of the screen would miss it on a phone).
  const scale = box.width / 1000;
  const top = 150; // clear of the phone's top bar
  if (box.y + (first.y - 30) * scale < top) { await page.mouse.move(box.x + box.width / 2, 400); await page.mouse.wheel(0, box.y + (first.y - 30) * scale - top); await page.waitForTimeout(600); box = await surfaceBox(); }
  const at = (ux, uy) => [box.x + ux * scale, box.y + uy * scale];
  await page.mouse.move(...at(first.x - 40, first.y - 30));
  await page.mouse.down();
  await page.mouse.move(...at(first.x + first.w + 80, first.y + first.h + 200), { steps: 8 });
  await page.mouse.up();
  await page.locator(".ink-region-frame").waitFor({ timeout: 5000 });
  await page.waitForTimeout(800); // the frame settles on its size
  await shot("1-frame");

  // Move: drag the frame body to the right and down.
  const frame = await page.locator(".ink-region-frame").boundingBox();
  const gx = frame.x + frame.width * 0.35, gy = frame.y + frame.height / 2;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  await page.mouse.move(gx + 60, gy + 30, { steps: 8 });
  await page.mouse.up();
  check(await until(async () => { const b = await bounds(); return b && b.x > first.x + 20 && near(b.w, first.w); }), "dragging the frame moves the stroke and keeps its size");
  await waitSaved(page);
  const moved = await bounds();
  await shot("2-moved");

  // Resize: pull the bottom-right corner outwards; the stroke grows with its proportions.
  const handle = await page.locator('[data-ink-region-handle="se"]').boundingBox();
  const frame2 = await page.locator(".ink-region-frame").boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 + frame2.width * 0.5, handle.y + handle.height / 2 + frame2.height * 0.5, { steps: 8 });
  await page.mouse.up();
  check(await until(async () => { const b = await bounds(); return b && b.w > moved.w * 1.3; }), "pulling a corner makes the stroke larger");
  await waitSaved(page);
  const grown = await bounds();
  check(near(grown.w / Math.max(grown.h, 1), moved.w / Math.max(moved.h, 1), 0.4), "the stroke keeps its proportions", JSON.stringify({ moved, grown }));
  await shot("3-resized");

  // One undo goes back one step: first the resize, then the move.
  await page.keyboard.press("Control+z");
  check(await until(async () => { const b = await bounds(); return b && near(b.w, moved.w) && near(b.x, moved.x); }), "one undo gives back the size, not the move");
  await page.keyboard.press("Control+z");
  check(await until(async () => { const b = await bounds(); return b && near(b.x, first.x) && near(b.y, first.y); }), "the next undo gives back the move");
  await waitSaved(page);
  await page.context().close();
}

await browser.close();
site.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
