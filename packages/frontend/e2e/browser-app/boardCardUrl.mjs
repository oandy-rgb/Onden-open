// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/boardCardUrl.mjs
// A note's whiteboard keeps the note in its address while a card is picked or the empty board is clicked, so a reload
// (or the phone closing the app and reopening it) lands on the same board, and picking cards adds no history entry.
// Real Chromium, 1280 wide, mouse clicks. Exit code 1 when a check fails.
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";

const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };
const vp = VIEWPORTS.find((v) => v.id === "1280");
const BOARD = "00000000-0000-4000-8000-0000000b0a4d";
const CARDS = [1, 2].map((n) => `00000000-0000-4000-8000-0000000b0a5${n}`);

const browser = await launch();
const site = await startSite("dist-browser");
const { page } = await openApp(browser, site, vp);
await page.evaluate(async ({ BOARD, CARDS }) => {
  const call = async (method, path, body) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300 && r.status !== 409) throw new Error(`${method} ${path} → ${r.status}`);
  };
  await call("POST", "/api/nodes", { id: BOARD, title: "網址測試板", markdown: "" });
  for (const [i, id] of CARDS.entries()) await call("POST", "/api/nodes", { id, title: `卡片 ${i + 1}`, markdown: "" });
  await call("PATCH", `/api/boards/${BOARD}`, { cards: { upsert: CARDS.map((nodeId, i) => ({ nodeId, x: 500 + i * 340, y: 0, width: 260 })) } });
}, { BOARD, CARDS });
await waitSaved(page);

const search = () => new URL(page.url()).searchParams;
await page.goto(`${site.base}?view=notes&node=${BOARD}&lens=canvas`);
await page.waitForSelector(".react-flow__node-card", { timeout: 60_000 });
await page.waitForTimeout(1500);

const depth = () => page.evaluate(() => history.length);
const before = await depth();
await page.locator(`.react-flow__node-card[data-id="${CARDS[0]}"]`).click({ position: { x: 20, y: 20 } });
await page.waitForTimeout(500);
check(search().get("node") === BOARD && search().get("lens") === "canvas", "a picked card leaves the address on the board's note", page.url());
await page.locator(".react-flow__pane").click({ position: { x: 20, y: 500 } });
await page.waitForTimeout(500);
check(search().get("node") === BOARD && search().get("lens") === "canvas", "a click on the empty board leaves the address on the board's note", page.url());
check((await depth()) === before, "picking a card and clicking empty space add no history entry", `${before} → ${await depth()}`);

await page.reload();
await page.waitForSelector(".react-flow__node-card", { timeout: 60_000 });
check(search().get("node") === BOARD && search().get("lens") === "canvas", "after a reload the same note's board is shown", page.url());
check((await page.$$(".react-flow__node-card")).length >= 2, "the board's cards are on screen after the reload");

await browser.close();
site.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
