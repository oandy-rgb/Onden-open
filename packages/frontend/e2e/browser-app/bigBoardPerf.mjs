// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/bigBoardPerf.mjs [--cards 70]
// A big whiteboard (default 70 cards, 70 dashed lines; generated here, no real data) in real Chromium: how long the
// frames take while the board is panned and zoomed, and how long a click that selects a card and a click that
// clears the selection take. Prints numbers only (it checks nothing): paste the before/after tables in the PR.
// The browser here has no GPU, so only compare runs of this probe with each other, never with a tablet.
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";

const cardCount = Number(process.argv.includes("--cards") ? process.argv[process.argv.indexOf("--cards") + 1] : 70);
const vp = VIEWPORTS.find((v) => v.id === "1280");
const browser = await launch();
const site = await startSite();
const { page } = await openApp(browser, site, vp);
await page.emulateMedia({ reducedMotion: "no-preference" });
const sleep = (ms) => page.waitForTimeout(ms);
const BOARD = "00000000-0000-4000-8000-0000000b1b0a";
const idOf = (i) => `00000000-0000-4000-8000-0000000b1c${String(i).padStart(2, "0")}`;
const ids = Array.from({ length: cardCount }, (_, i) => idOf(i));

await page.evaluate(async ({ BOARD, ids }) => {
  const call = async (method, path, body) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300 && r.status !== 409) throw new Error(`${method} ${path} → ${r.status} ${await r.text()}`);
  };
  await call("POST", "/api/nodes", { id: BOARD, title: "大白板量測", markdown: "" });
  for (const [i, id] of ids.entries()) await call("POST", "/api/nodes", { id, title: `卡片 ${i + 1}`, markdown: `**卡片 ${i + 1}**\n\n一些內容，用來讓卡片有點高度。\n\n- 項目 A\n- 項目 B` });
  await call("PATCH", `/api/boards/${BOARD}`, { cards: { upsert: ids.map((nodeId, i) => ({ nodeId, x: (i % 10) * 330, y: Math.floor(i / 10) * 260, width: 280, height: 200 })) } });
  for (let i = 1; i < ids.length; i++) await call("POST", "/api/edges", { source_node_id: ids[i - 1], target_node_id: ids[i], edge_type: "knowledge_link" });
}, { BOARD, ids });
await waitSaved(page);
await page.goto(`${site.base}?view=notes&node=${BOARD}&lens=canvas`);
await page.waitForSelector(".react-flow__node-card", { state: "attached", timeout: 60_000 });
await sleep(2500);
await page.evaluate(() => document.querySelector('button[aria-label="顯示全部"]')?.click());
await sleep(1200);
console.log(`cards ${await page.$$eval(".react-flow__node-card", (e) => e.length)}, lines ${await page.$$eval(".react-flow__edge", (e) => e.length)}`);

/** Frame gaps (ms) between animation frames while `act` runs, plus the longest event handler and task. */
async function measure(act) {
  await page.evaluate(() => {
    const m = window.__m = { frames: [], longest: 0, longTask: 0, last: performance.now(), on: true };
    const tick = (t) => { if (!m.on) return; m.frames.push(t - m.last); m.last = t; requestAnimationFrame(tick); };
    requestAnimationFrame((t) => { m.last = t; requestAnimationFrame(tick); });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) m.longest = Math.max(m.longest, e.duration); }).observe({ type: "event", durationThreshold: 16, buffered: false });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) m.longTask = Math.max(m.longTask, e.duration); }).observe({ type: "longtask" });
  });
  await act();
  await sleep(400);
  return page.evaluate(() => {
    const m = window.__m; m.on = false;
    const f = m.frames.slice(1).sort((a, b) => a - b);
    const p = (q) => f[Math.min(f.length - 1, Math.floor(f.length * q))] ?? 0;
    return { frames: f.length, p50: +p(0.5).toFixed(1), p95: +p(0.95).toFixed(1), worst: +(f.at(-1) ?? 0).toFixed(1), over50: f.filter((x) => x > 50).length, event: Math.round(m.longest), task: Math.round(m.longTask) };
  });
}
const center = { x: 640, y: 420 };
const pan = async () => { await page.mouse.move(center.x, center.y); await page.mouse.down(); for (let i = 1; i <= 40; i++) { await page.mouse.move(center.x - i * 8, center.y - i * 3); await sleep(16); } await page.mouse.up(); };
const zoom = async () => { await page.mouse.move(center.x, center.y); for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 120); await sleep(30); } await sleep(300); for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -120); await sleep(30); } };
const rows = {};
rows["pan (40 drag steps)"] = await measure(pan);
rows["zoom out then in (wheel)"] = await measure(zoom);
// Far enough out that every card switches to titles only (below 30%), then back: the longest task is the switch.
const zoomFar = async () => { await page.mouse.move(center.x, center.y); for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 120); await sleep(30); } await sleep(500); };
rows["zoom out to titles only (wheel)"] = await measure(zoomFar);
const zoomBack = async () => { await page.mouse.move(center.x, center.y); for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, -120); await sleep(30); } await sleep(500); };
rows["zoom back to full cards (wheel)"] = await measure(zoomBack);
await page.evaluate(() => document.querySelector('button[aria-label="顯示全部"]')?.click());
await sleep(1200);
const firstCard = async () => page.$eval(".react-flow__node-card", (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 14 }; });
const at = await page.evaluate(() => { const el = [...document.querySelectorAll(".react-flow__node-card")].find((e) => { const r = e.getBoundingClientRect(); return r.x > 200 && r.y > 150 && r.right < 1000 && r.bottom < 700; }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + 12 }; });
const profileClicks = process.argv.includes("--profile");
const cdp = profileClicks ? await page.context().newCDPSession(page) : null;
if (cdp) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp.send("Profiler.start"); }
rows["click a card (select)"] = await measure(async () => { await page.mouse.click(at.x, at.y); });
if (cdp) {
  const { profile } = await cdp.send("Profiler.stop");
  const self = new Map(); const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame; const k = `${f.functionName || "(anon)"} ${f.url.split("/").pop()}:${f.lineNumber}`; self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000); });
  console.log("self time ms, click a card:"); for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(String(Math.round(v)).padStart(6), k);
}
const empty = await page.evaluate(() => { for (let y = 120; y < 760; y += 10) for (let x = 330; x < 1240; x += 10) if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")) return { x, y }; return null; });
rows["click empty (deselect)"] = await measure(async () => { await page.mouse.click(empty.x, empty.y); });
console.table(rows);
await browser.close();
site.close?.();
