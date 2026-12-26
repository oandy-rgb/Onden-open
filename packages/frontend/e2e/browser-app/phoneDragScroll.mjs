// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/phoneDragScroll.mjs [--shots <dir>]
// A phone (390×844) holding a row and dragging it to the edge of the screen, with real touch events in real Chromium.
// The page is what scrolls there, under a fixed top bar and bottom bar, so:
//   notes   from the middle of a long list, a finger held near the top bar scrolls to the very top, near the bottom bar to the
//           very bottom; the drop line follows while it scrolls; let go, the note lands where the line was; nothing keeps scrolling
//   tags    the tag list (the same page scroll) does both directions too
//   fingers a second finger neither moves nor drops the held row, and the page neither scrolls nor zooms under it
// Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite();
const vp = { ...VIEWPORTS.find((v) => v.id === "pixel5"), width: 390, height: 844 };
const { page, context, errors } = await openApp(browser, site, vp);

await page.evaluate(async () => {
  const create = async (body) => {
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`POST /api/nodes → ${r.status}`);
  };
  for (let i = 0; i < 70; i++) await create({ title: `拖動 ${String(i).padStart(2, "0")}`, markdown: "x" });
  for (let i = 0; i < 40; i++) {
    const r = await fetch("/api/tags", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: `標籤${String(i).padStart(2, "0")}` }) });
    if (r.status >= 300) throw new Error(`POST /api/tags → ${r.status}`);
  }
});
await waitSaved(page);
await page.goto(site.base);
await page.locator(".mobile-bottom-nav button").first().click();
const rows = page.locator(".obsidian-page-list [data-sb-id]");
await rows.nth(60).waitFor({ state: "attached", timeout: 60_000 });
await page.waitForTimeout(1500);

const cdp = await context.newCDPSession(page);
const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" || type === "touchCancel" ? [] : [{ x, y }] });
const shot = (name) => shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : Promise.resolve();
const scrollY = () => page.evaluate(() => Math.round(window.scrollY));
const maxScroll = () => page.evaluate(() => document.scrollingElement.scrollHeight - window.innerHeight);
const bars = await page.evaluate(() => ({
  top: document.querySelector("[data-top-bar]").getBoundingClientRect().bottom,
  bottom: document.querySelector(".mobile-bottom-nav").getBoundingClientRect().top,
}));
const scrollTo = async (y) => { await page.evaluate((top) => window.scrollTo(0, top), y); await page.waitForTimeout(400); };
/** The first element matching `selector` whose middle is near the middle of the screen. */
const middleRow = (selector) => page.evaluate((s) => {
  for (const el of document.querySelectorAll(s)) {
    const r = el.getBoundingClientRect();
    if (r.top > 360 && r.bottom < 520) return { id: el.dataset.sbId ?? el.dataset.sbTagId, x: 140, y: r.top + r.height / 2 };
  }
  return null;
}, selector);
/** Which row shows the drop line or highlight, and how. */
const dropMark = () => page.evaluate(() => {
  const el = document.querySelector(".sb-drop-above, .sb-drop-below, .sb-drop-into");
  const row = el?.closest("[data-sb-id]") ?? el?.querySelector("[data-sb-id]");
  return el ? { id: row?.dataset.sbId ?? null, pos: el.className.match(/sb-drop-(above|below|into)/)[1] } : null;
});
const order = () => rows.evaluateAll((els) => els.map((el) => el.dataset.sbId));
/** Hold the row, slide the finger to `y`, and wait until the page has stood still there. */
async function holdAndGo(row, y) {
  await touch("touchStart", row.x, row.y);
  await page.waitForTimeout(450);
  for (let i = 1; i <= 8; i++) { await touch("touchMove", row.x, row.y + ((y - row.y) * i) / 8); await page.waitForTimeout(20); }
}
async function untilStill() {
  for (let still = 0, last = -1; still < 3;) {
    await page.waitForTimeout(200);
    const now = await scrollY();
    still = now === last ? still + 1 : 0;
    last = now;
  }
}

// The edge zones hang from the bars' real edges: 64px inside them.
for (const [name, y, scrolls] of [["under the top bar", bars.top + 56, true], ["clear of the top bar", bars.top + 74, false], ["over the bottom bar", bars.bottom - 56, true], ["clear of the bottom bar", bars.bottom - 74, false]]) {
  const start = Math.round((await maxScroll()) / 2);
  await scrollTo(start);
  const row = await middleRow(".obsidian-page-list [data-sb-id]");
  await holdAndGo(row, y);
  await page.waitForTimeout(250);
  const moved = (await scrollY()) !== start;
  await touch("touchCancel");
  check(moved === scrolls, `notes: a finger ${name} (y=${Math.round(y)}) ${scrolls ? "scrolls" : "does not scroll"}`, `bars ${bars.top}–${bars.bottom}`);
  await page.waitForTimeout(300);
}

for (const [name, edgeY] of [["up", bars.top + 14], ["down", bars.bottom - 14]]) {
  const max = await maxScroll();
  const start = Math.round(max / 2);
  await scrollTo(start);
  const row = await middleRow(".obsidian-page-list [data-sb-id]");
  const before = await order();
  await holdAndGo(row, edgeY);
  await page.waitForTimeout(120);
  const early = await dropMark();
  await shot(`notes-${name}-scrolling`);
  await page.waitForTimeout(400);
  const late = await dropMark(); // the finger has not moved since: only the scrolling changes what is under it
  await untilStill();
  const end = await scrollY();
  const want = name === "up" ? 0 : max;
  check(Math.abs(end - want) <= 1, `notes ${name}: from the middle the page scrolls all the way`, `${start} → ${end}, want ${want}`);
  check(early && late && early.id !== late.id, `notes ${name}: the drop line follows the scrolling`, JSON.stringify({ early, late }));
  // Let go between rows: a row near the edge that was out of reach before, on its upper (going up) or lower quarter.
  const target = await page.evaluate(({ from, dir }) => {
    const all = [...document.querySelectorAll(".obsidian-page-list [data-sb-id]")];
    const seen = all.filter((el) => { const r = el.getBoundingClientRect(); return el.dataset.sbId !== from && r.top >= 120 && r.bottom <= window.innerHeight - 70; });
    const el = dir === "up" ? seen[0] : seen[seen.length - 1];
    const r = el.getBoundingClientRect();
    return { id: el.dataset.sbId, y: dir === "up" ? r.top + 4 : r.bottom - 4 };
  }, { from: row.id, dir: name });
  await touch("touchMove", row.x, target.y);
  await page.waitForTimeout(150);
  await untilStill(); // the target may sit inside the edge zone; at the end of the page there is nothing left to scroll
  const mark = await dropMark();
  const pos = name === "up" ? "above" : "below";
  check(mark?.id === target.id && mark?.pos === pos, `notes ${name}: the line is on the row under the finger`, JSON.stringify({ target, mark }));
  await touch("touchEnd");
  const stopped = await scrollY();
  await page.waitForTimeout(1200);
  const after = await order();
  const at = after.indexOf(row.id);
  check(after.indexOf(target.id) === at + (name === "up" ? 1 : -1), `notes ${name}: the note landed where the line was`, `${before.indexOf(row.id)} → ${at}, target ${after.indexOf(target.id)}`);
  check(Math.abs((await scrollY()) - stopped) <= 1, `notes ${name}: nothing keeps scrolling after the release`);
}

// A cancelled touch stops the scroll at once.
{
  await scrollTo(Math.round((await maxScroll()) / 2));
  const row = await middleRow(".obsidian-page-list [data-sb-id]");
  await holdAndGo(row, bars.bottom - 14);
  await page.waitForTimeout(150);
  await touch("touchCancel");
  await page.waitForTimeout(100);
  const at = await scrollY();
  await page.waitForTimeout(600);
  check((await scrollY()) === at, "notes: a cancelled touch stops the scrolling");
}

// A second finger while a row is held: it moves and lifts, and the drag stays with the first one.
{
  await scrollTo(Math.round((await maxScroll()) / 2));
  const row = await middleRow(".obsidian-page-list [data-sb-id]");
  const fingers = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points });
  const first = { x: row.x, y: row.y + 60, id: 0 };
  const overlayTop = () => page.evaluate(() => Math.round(document.querySelector(".sb-pointer-overlay")?.getBoundingClientRect().top ?? -1));
  await fingers("touchStart", [{ x: row.x, y: row.y, id: 0 }]);
  await page.waitForTimeout(450);
  await fingers("touchMove", [first]);
  await page.waitForTimeout(100);
  const at = { scroll: await scrollY(), overlay: await overlayTop() };
  await fingers("touchStart", [first, { x: 260, y: 600, id: 1 }]);
  for (let i = 1; i <= 6; i++) { await fingers("touchMove", [first, { x: 260, y: 600 - i * 80, id: 1 }]); await page.waitForTimeout(30); }
  await page.waitForTimeout(450); // long enough for a hold of its own, had it started one
  await fingers("touchMove", [first]); // the second finger is gone
  await page.waitForTimeout(300);
  const now = { scroll: await scrollY(), overlay: await overlayTop(), scale: await page.evaluate(() => window.visualViewport.scale) };
  check(at.overlay >= 0 && now.overlay === at.overlay && now.scroll === at.scroll && now.scale === 1, "second finger: the held row stays put, the page neither scrolls nor zooms", JSON.stringify({ at, now }));
  await fingers("touchMove", [{ ...first, y: first.y + 40 }]);
  await page.waitForTimeout(100);
  check((await overlayTop()) > at.overlay, "second finger: the first one still drags after it");
  await fingers("touchCancel", []);
  await page.waitForTimeout(300);
}

// The tag tab of the same list.
await scrollTo(0);
await page.locator(".sidebar-tab", { hasText: "標籤" }).click();
await page.locator(".sb-tagtree-item").nth(30).waitFor({ state: "attached", timeout: 30_000 });
await page.waitForTimeout(800);
for (const [name, edgeY] of [["up", bars.top + 14], ["down", bars.bottom - 14]]) {
  const max = await maxScroll();
  const start = Math.round(max / 2);
  await scrollTo(start);
  const row = await middleRow(".sb-tagtree-item[data-sb-tag-id]");
  await holdAndGo(row, edgeY);
  await untilStill();
  const end = await scrollY();
  const want = name === "up" ? 0 : max;
  check(Math.abs(end - want) <= 1, `tags ${name}: from the middle the page scrolls all the way`, `${start} → ${end}, want ${want}`);
  await shot(`tags-${name}`);
  await touch("touchCancel"); // no move: the tags stay as they were
  await page.waitForTimeout(400);
}

check(errors.length === 0, "no page errors", errors.join(" | "));
await browser.close();
await site.close?.();
process.exit(failures.length ? 1 : 0);
