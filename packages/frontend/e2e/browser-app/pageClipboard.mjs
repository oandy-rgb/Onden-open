// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pageClipboard.mjs [--shots <dir>]
// 手寫頁的「選取」：圈一個範圍 → 複製 → 在另一則手寫筆記貼上（兩次是兩筆）→ 重新整理後還在；
// 貼上一次、復原一次就整次拿掉。真實 Chromium，桌面與手機尺寸（手機只是 viewport 模擬，不是真機）。Exit code 1 when a check fails.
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
  for (const [id, title] of [[A, "素材（測試）"], [B, "我的手寫（測試）"]]) {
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

  // A: two strokes, far apart. Only the first goes in the frame.
  await open(A);
  let box = await surfaceBox();
  await drag(box, 0.2, 0.1, 0.4, 0.14);
  await drag(box, 0.2, 0.6, 0.4, 0.64);
  check(await until(async () => (await strokeIds(A)).length === 2), "two strokes are saved in the source note");
  await tool("select");
  box = await surfaceBox();
  await drag(box, 0.1, 0.02, 0.6, 0.25);
  await page.waitForTimeout(500);
  check(await page.locator(".ink-region-frame").count() === 1, "a frame is on the page after dragging with the Select tool");
  await shot("1-frame");
  await page.locator(".ink-region-bar").waitFor({ timeout: 5000 }).catch(async () => { await shot("1-no-bar"); });
  await page.locator(".ink-region-bar [data-page-copy]").click();
  await page.waitForTimeout(300);

  // B: paste twice → two new strokes, different ids from each other and from the source's.
  const sourceIds = await strokeIds(A);
  await goTo(B);
  await tool("select");
  await page.locator(".ink-note-toolbar [data-page-paste]").click();
  await page.waitForTimeout(500);
  await page.locator(".ink-note-toolbar [data-page-paste]").click();
  check(await until(async () => (await strokeIds(B)).length === 2), "pasting twice saves two strokes in the other note", JSON.stringify(await strokeIds(B)));
  const pasted = await strokeIds(B);
  check(new Set(pasted).size === 2 && pasted.every((id) => !sourceIds.includes(id)), "the pasted strokes have new, different ids");
  await shot("2-pasted");
  await waitSaved(page);

  // One more paste, then one undo takes that whole paste away; after a reload what was kept is still there.
  await page.locator(".ink-note-toolbar [data-page-paste]").click();
  check(await until(async () => (await strokeIds(B)).length === 3), "a third paste adds one more");
  await page.keyboard.press("Control+z");
  check(await until(async () => (await strokeIds(B)).length === 2), "one undo takes the whole last paste away");
  await waitSaved(page);
  await open(B);
  check((await strokeIds(B)).length === 2, "after a reload the two pasted strokes are still there");
  await page.context().close();
}

await browser.close();
site.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
