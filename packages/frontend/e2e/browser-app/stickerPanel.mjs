// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/stickerPanel.mjs [--shots <dir>]
// 貼紙面板：手寫頁工具列的「貼紙」按鈕 → 面板打開 → 點一下放三個（各是一張圖片、不重疊、放下的保持選取；桌面面板不關、手機抽屜收起來）→
// 不換工具就拖得動、轉得動 → 桌面把貼紙拖到頁面 → 右鍵改名 → 刪掉再放回。
// 放下＝複製的證明：放下之後把那張貼紙永久刪除，這則筆記的內容（整份回應）逐字不變。真實 Chromium，桌面與手機尺寸（手機只是 viewport 模擬，不是真機；
// 手機的長按用右鍵代替）。Exit code 1 when a check fails.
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
const cat = { v: 1, box: { w: 120, h: 80 }, ink: { strokes: [{ id: "c1", points: [[0, 0], [60, 40], [120, 80]], color: "#15130d", size: 4, toolId: "pen" }], shapes: [] }, texts: [], images: [] };

for (const { name, vp } of RUNS) {
  console.log(`\n== ${name}`);
  const { page, errors } = await openApp(browser, site, vp, { seed: false });
  const A = "00000000-0000-4000-8000-0000000f0101";
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  await call("POST", "/api/nodes", { id: A, title: "貼紙面板（測試）", markdown: "" });
  await call("PUT", `/api/nodes/${A}/attributes/ink_data`, { value: JSON.stringify({ version: 1, strokes: [{ id: "seed1", points: [[220, 420], [300, 470], [380, 440]], color: "#15130d", size: 6, toolId: "pen" }], erased: {}, page: { width: 1000 } }), value_type: "text" });
  const made = await call("POST", "/api/stickers", { id: "11111111-2222-4333-8444-000000000001", name: "小貓（測試）", set_name: "動物", content: cat });
  await call("POST", "/api/stickers", { id: "11111111-2222-4333-8444-000000000002", name: "小狗（測試）", set_name: "動物", content: cat });
  await waitSaved(page);
  const stickers = async (deleted = false) => (await call("GET", `/api/stickers${deleted ? "?deleted=1" : ""}`)).stickers;
  const strokes = async () => JSON.parse((await call("GET", `/api/nodes/${A}/attributes?keys=ink_data`)).find((a) => a.key === "ink_data").value).strokes.length;
  const placed = async () => { try { const a = (await call("GET", `/api/nodes/${A}/attributes?keys=page_stickers`)).find((x) => x.key === "page_stickers"); return JSON.parse(a.value).pages.page?.images ?? []; } catch { return []; } };
  const reopen = async () => {
    if (await panel.isVisible().catch(() => false)) return;
    await button.click();
    await panel.waitFor({ timeout: 15_000 });
  };
  const until = async (probe, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(400); } return false; };
  const shot = (label) => shots ? page.screenshot({ path: join(shots, `${name}-${label}.png`) }) : Promise.resolve();
  check(!!made.sticker, "two stickers were made on the server");

  await page.goto(`${site.base}?view=notes&node=${A}&lens=editor`);
  await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
  await page.waitForTimeout(1200);

  const button = page.locator("[data-sticker-panel-button]").first();
  check(await button.isVisible().catch(() => false), "the toolbar has a visible 「貼紙」 button");
  await button.click();
  const panel = page.locator("[data-sticker-panel]");
  check(await panel.waitFor({ timeout: 15_000 }).then(() => true, () => false), "the panel opens");
  await page.getByRole("tab", { name: "動物" }).waitFor({ timeout: 15_000 });
  await shot("1-panel");
  const text = await panel.innerText();
  check(!/[0-9a-f]{8}-[0-9a-f]{4}|json|sticker_/i.test(text), "the panel shows no id or technical words", text.replace(/\s+/g, " ").slice(0, 80));
  const tiles = panel.locator("[data-sticker-tile]");
  check((await tiles.count()) === 2, "the set shows both stickers", `${await tiles.count()}`);
  const tileBox = await tiles.first().boundingBox();
  check(!!tileBox && tileBox.width >= 64 && tileBox.height >= 64, "a tile is at least 64px", tileBox ? `${Math.round(tileBox.width)}×${Math.round(tileBox.height)}` : "");

  const before = await strokes();
  for (let i = 1; i <= 3; i++) {
    await reopen();
    await page.getByRole("button", { name: "小貓（測試）" }).click();
    await page.waitForTimeout(700);
    if (name === "phone") check(await panel.isHidden(), `the sheet got out of the way after tap ${i}`);
    else check(await panel.isVisible(), `the panel stays open after tap ${i}`);
  }
  check(await until(async () => (await placed()).length === 3), "three taps placed three stickers", `${(await placed()).length}`);
  check((await strokes()) === before, "no stroke was added: each is one picture", `${before} → ${await strokes()}`);
  check(new Set((await placed()).map((s) => `${s.x},${s.y}`)).size === 3, "they do not lie exactly on each other");
  await shot("2-placed");

  // The last one is selected: drag it at once, then turn it, without choosing a tool.
  const last = async () => (await placed())[2];
  const selected = page.locator(".page-image-box--selected");
  check(await selected.isVisible(), "the sticker just placed is selected");
  // The pointer over the selected sticker (on a phone, the hover a tap leaves behind) must not fade its outline.
  const outline = async (x, y) => { await page.mouse.move(x, y); await page.waitForTimeout(400); return selected.evaluate((el) => getComputedStyle(el).borderTopColor); };
  const away = await outline(1, 1);
  const on = await selected.boundingBox();
  const over = await outline(on.x + on.width / 2, on.y + on.height / 2);
  check(over === away, "the selected outline keeps its colour under the pointer", `${away} → ${over}`);
  const b0 = await last();
  const bb = await selected.boundingBox();
  await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
  await page.mouse.down();
  await page.mouse.move(bb.x + bb.width / 2 - 40, bb.y + bb.height / 2 - 20, { steps: 6 });
  await page.mouse.up();
  check(await until(async () => (await last()).x !== b0.x), "it can be dragged at once");
  const turn = await page.locator("[data-page-image-turn]").boundingBox();
  const now = await selected.boundingBox();
  await page.mouse.move(turn.x + turn.width / 2, turn.y + turn.height / 2);
  await page.mouse.down();
  await page.mouse.move(now.x - 60, now.y + now.height / 2, { steps: 8 });
  await page.mouse.up();
  check(await until(async () => (await last()).rot === 90), "the handle turns it", `${(await last()).rot}`);
  check((await page.locator(".ink-note--pen").count()) === 1, "the pen is still the tool");
  check(name === "phone" || await panel.isVisible(), "moving a sticker does not close the panel");
  await shot("2b-turned");

  if (name === "desktop") {
    await reopen();
    const surface = page.locator(".page-ink-surface").first().locator("canvas").first();
    const sb = await surface.boundingBox();
    const from = await page.getByRole("button", { name: "小狗（測試）" }).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    // The panel sits over the right of the page: let go on the left part of the page.
    await page.mouse.move(sb.x + 150, sb.y + 200, { steps: 10 });
    await page.mouse.up();
    check(await until(async () => (await placed()).length === 4), "dragging a sticker onto the page placed it", `${(await placed()).length}`);
  }
  await reopen();

  // Rename (right click → 重新命名).
  await page.getByRole("button", { name: "小狗（測試）" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "重新命名" }).click();
  await page.getByRole("textbox", { name: "名稱" }).fill("大狗（測試）");
  await page.getByRole("button", { name: "儲存" }).click();
  check(await until(async () => (await stickers()).some((s) => s.name === "大狗（測試）")), "renaming from the menu renames the sticker");
  await shot("3-renamed");

  // Delete, then put back from 「最近刪除的貼紙」.
  await page.getByRole("button", { name: "大狗（測試）" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "刪除" }).click();
  check(await until(async () => (await stickers(true)).some((s) => s.name === "大狗（測試）")), "delete moves it to recently deleted");
  await page.getByRole("tab", { name: "最近刪除的貼紙" }).click();
  await page.getByRole("button", { name: "大狗（測試）" }).click();
  await page.getByRole("menuitem", { name: "放回" }).click();
  check(await until(async () => (await stickers()).some((s) => s.name === "大狗（測試）")), "put back brings it back");
  await shot("4-put-back");

  // Placing is a copy: the sticker deleted for good changes nothing on the page.
  await waitSaved(page);
  const node = async () => JSON.stringify(await call("GET", `/api/nodes/${A}`));
  const attrs = async () => JSON.stringify(await call("GET", `/api/nodes/${A}/attributes?keys=ink_data,page_stickers`));
  const pageBefore = { node: await node(), attrs: await attrs() };
  for (const s of await stickers()) await call("POST", `/api/stickers/${s.id}/delete`);
  for (const s of await stickers(true)) await call("DELETE", `/api/stickers/${s.id}`);
  check((await stickers()).length === 0 && (await stickers(true)).length === 0, "both stickers are deleted for good");
  check((await node()) === pageBefore.node && (await attrs()) === pageBefore.attrs, "the page is byte for byte the same after the stickers are gone");
  check(errors.length === 0, "no script error on the page", errors.join(" | "));
  await page.context().close();
}

await browser.close();
site.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
