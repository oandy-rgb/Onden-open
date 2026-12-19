// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/stickerPanel.mjs [--shots <dir>]
// 貼紙面板：手寫頁工具列的「貼紙」按鈕 → 面板打開 → 點一下放三個（面板不關、放下的保持選取）→ 桌面把貼紙拖到頁面 → 右鍵改名 → 刪掉再放回。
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
    await page.getByRole("button", { name: "小貓（測試）" }).click();
    await page.waitForTimeout(500);
  }
  check(await until(async () => (await strokes()) === before + 3), "three taps placed three copies", `${before} → ${await strokes()}`);
  check(await panel.isVisible(), "the panel stays open after placing");
  await shot("2-placed");

  if (name === "desktop") {
    const surface = page.locator(".page-ink-surface").first().locator("canvas").first();
    const sb = await surface.boundingBox();
    const from = await page.getByRole("button", { name: "小狗（測試）" }).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    // The panel sits over the right of the page: let go on the left part of the page.
    await page.mouse.move(sb.x + 150, sb.y + 200, { steps: 10 });
    await page.mouse.up();
    check(await until(async () => (await strokes()) === before + 4), "dragging a sticker onto the page placed it", `${await strokes()}`);
  }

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
  const attrs = async () => JSON.stringify(await call("GET", `/api/nodes/${A}/attributes?keys=ink_data`));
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
