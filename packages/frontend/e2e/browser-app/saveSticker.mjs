// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/saveSticker.mjs [--shots <dir>]
// 「存成貼紙」：手寫頁畫一筆 → 選取框 → 框下的「存成貼紙」→ 一按就存好（自動取名、不跳對話框）→ 通知上的「重新命名」改名；重新整理後還在；桌面在設定 › 書寫 › 我的貼紙看得到它，
// 改名、刪掉（進最近刪除）、放回都對。真實 Chromium，桌面與手機尺寸（手機只是 viewport 模擬，不是真機）。Exit code 1 when a check fails.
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
  { name: "desktop", vp: VIEWPORTS.find((v) => v.id === "1280") },
  { name: "phone", vp: VIEWPORTS.find((v) => v.id === "pixel5") },
];

for (const { name, vp } of RUNS) {
  console.log(`\n== ${name}`);
  const { page } = await openApp(browser, site, vp, { seed: false });
  const A = "00000000-0000-4000-8000-0000000f0001";
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  await call("POST", "/api/nodes", { id: A, title: "貼紙素材（測試）", markdown: "" });
  await call("PUT", `/api/nodes/${A}/attributes/ink_data`, { value: JSON.stringify({ version: 1, strokes: [{ id: "seed1", points: [[220, 420], [300, 470], [380, 440]], color: "#15130d", size: 6, toolId: "pen" }], erased: {}, page: { width: 1000 } }), value_type: "text" });
  await waitSaved(page);
  const stickers = async (deleted = false) => (await call("GET", `/api/stickers${deleted ? "?deleted=1" : ""}`)).stickers;
  const until = async (probe, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(400); } return false; };
  const shot = (label) => shots ? page.screenshot({ path: join(shots, `${name}-${label}.png`) }) : Promise.resolve();
  const open = async () => {
    await page.goto(`${site.base}?view=notes&node=${A}&lens=editor`);
    await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
    await page.waitForTimeout(1200);
  };
  const surfaceBox = async () => { const s = page.locator(".page-ink-surface").first(); await s.scrollIntoViewIfNeeded(); return s.boundingBox(); };
  const drag = async (box, fx0, fy0, fx1, fy1) => {
    const vh = page.viewportSize().height;
    const top = Math.max(box.y, 90), bottom = Math.min(box.y + box.height, vh - 220);
    const at = (fx, fy) => [box.x + box.width * fx, top + (bottom - top) * fy];
    await page.mouse.move(...at(fx0, fy0)); await page.mouse.down();
    await page.mouse.move(...at(fx1, fy1), { steps: 8 }); await page.mouse.up();
  };

  await open();
  let box;
  await page.locator('[data-ink-tool="select"]').first().click();
  box = await surfaceBox();
  await drag(box, 0.02, 0.01, 0.9, 0.97);
  await page.waitForTimeout(500);
  const button = page.locator(".ink-region-bar [data-save-sticker]");
  check(await button.isVisible().catch(() => false), "the frame's bar has 「存成貼紙」 beside 「複製」");
  await button.click();
  check(await until(async () => (await stickers()).length === 1), "one tap: the server has the sticker");
  check((await page.getByRole("dialog").count()) === 0, "no dialog is in the way");
  check(/^貼紙 /.test((await stickers())[0].name), "it has an automatic name", (await stickers())[0].name);
  await shot("1-saved");
  await page.locator(".toast-action", { hasText: "改名" }).click();
  const dialog = page.getByTestId("sticker-edit-dialog");
  await dialog.waitFor({ timeout: 10_000 });
  await page.locator("[data-sticker-edit-field]").fill("小貓（測試）");
  const text = await dialog.innerText();
  check(!/[0-9a-f]{8}-[0-9a-f]{4}|json|sticker_/i.test(text), "the dialog shows no id or technical words", text);
  await dialog.getByRole("button", { name: "儲存" }).click();
  check(await until(async () => (await stickers()).some((s) => s.name === "小貓（測試）")), "renaming from the notice renames it");
  check(await until(async () => dialog.isHidden().catch(() => true), 10_000), "the dialog closed after the save was confirmed");
  const saved = (await stickers()).find((s) => s.name === "小貓（測試）");
  check((saved?.content.ink.strokes.length ?? 0) >= 1, "the sticker holds the stroke");
  await shot("2-saved");
  await open();
  check((await stickers()).length === 1, "after a reload the sticker is still there");

  if (name === "desktop") {
    await page.locator(".app-topbar .topbar-settings").click();
    await page.locator('[data-tab="notes"]').first().click(); // 「書寫」, whose 手寫 card opens the stickers
    await page.locator('[data-setting-id="handwriting.stickers"]').getByRole("button", { name: /我的貼紙/ }).click();
    const list = page.getByTestId("stickers-setting");
    check(await list.waitFor({ timeout: 15_000 }).then(() => true, () => false), "Settings › 書寫 opens 「我的貼紙」 as a page of its own");
    check(/小貓（測試）/.test(await list.innerText()), "the grid shows the name");
    check(await list.locator("[data-sticker-row] img").count() === 1, "and the sticker's picture");
    await shot("3-settings");
    // Pressing a sticker opens its menu.
    const choose = async (where, item) => {
      await list.locator(where).first().getByRole("button").click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    await choose("[data-sticker-row]", "重新命名");
    const editor = page.getByTestId("sticker-edit-dialog");
    await editor.getByRole("textbox", { name: "名稱" }).fill("大貓（測試）");
    await editor.getByRole("button", { name: "儲存" }).click();
    check(await until(async () => (await stickers()).some((s) => s.name === "大貓（測試）")), "renaming renames the sticker");
    await choose("[data-sticker-row]", "刪除");
    check(await until(async () => (await stickers()).length === 0 && (await stickers(true)).length === 1), "delete moves it to recently deleted");
    check(await list.locator("[data-sticker-deleted]").waitFor({ timeout: 10_000 }).then(() => true, () => false), "the page shows 「最近刪除的貼紙」");
    await shot("4-deleted");
    await choose("[data-sticker-deleted]", "放回");
    check(await until(async () => (await stickers()).length === 1), "put back brings it back");
    // A phone held sideways: the preview's box must not stay over the page it scrolls with.
    await page.setViewportSize({ width: 844, height: 390 });
    // At this width Settings is the phone layout, on its list.
    await page.locator('[data-tab="notes"]').first().click();
    const pen = page.locator('[data-setting-id="handwriting.pen"]');
    await pen.waitFor({ timeout: 15_000 });
    const room = await pen.evaluate((row) => {
      row.scrollIntoView({ block: "end" });
      let scroller = row.parentElement;
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      const view = scroller.getBoundingClientRect();
      const box = scroller.querySelector(".settings-preview").getBoundingClientRect();
      return { view: Math.round(view.height), covered: Math.round(Math.max(0, Math.min(box.bottom, view.bottom) - view.top)), row: Math.round(row.getBoundingClientRect().height) };
    });
    await shot("5-sideways");
    check(room.covered < room.view / 2, "on a short window the preview leaves room for the rows", JSON.stringify(room));
  }
  await page.context().close();
}

await browser.close();
site.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
