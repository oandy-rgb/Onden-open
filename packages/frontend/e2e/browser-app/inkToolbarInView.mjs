// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/inkToolbarInView.mjs [--shots <dir>]
// A handwriting note (the note's own ink_data page) opens with the pen toolbar already inside the screen — on a tablet
// (1204×714), a phone (390×844) and a desktop (1440×900) — without scrolling anything first. The pen surface keeps its room
// (the page book is still tall enough to draw on), and a point on the sheet reaches the sheet rather than the toolbar.
// It does not draw a stroke or check that one is saved.
// Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };
const NOTE = "00000000-0000-4000-8000-0000000d0f11";
const CASES = [
  { id: "tablet-1204x714", width: 1204, height: 714 },
  { id: "phone-390x844", width: 390, height: 844, mobile: true },
  { id: "desktop-1440x900", width: 1440, height: 900 },
];
const drawing = JSON.stringify({ version: 1, strokes: [], erased: {}, page: { width: 1000 } });

const browser = await launch();
for (const c of CASES) {
  console.log(`\n== ${c.id}`);
  const site = await startSite();
  const { page, context } = await openApp(browser, site, c.mobile ? { id: c.id, device: "Pixel 5", mobile: true } : { id: c.id, width: c.width, height: c.height });
  if (c.mobile) await page.setViewportSize({ width: c.width, height: c.height });
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300 && r.status !== 409) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  await call("POST", "/api/nodes", { id: NOTE, title: "手寫工具列測試", markdown: "" });
  await call("PUT", `/api/nodes/${NOTE}/attributes/ink_data`, { value: drawing, value_type: "text" });
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${NOTE}&lens=editor`);
  await page.waitForSelector(".ink-note-toolbar", { timeout: 60_000 });
  await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
  await page.waitForTimeout(1200);
  const m = await page.evaluate(() => {
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height }; };
    const nav = document.querySelector(".mobile-bottom-nav");
    const navShown = !!nav && getComputedStyle(nav).display !== "none" && nav.getBoundingClientRect().height > 0;
    return { vw: innerWidth, vh: innerHeight, navTop: navShown ? nav.getBoundingClientRect().top : innerHeight, toolbar: box(document.querySelector(".ink-note-toolbar")), book: box(document.querySelector(".pagebook")) };
  });
  if (shots) await page.screenshot({ path: join(shots, `${c.id}.png`) });
  const t = m.toolbar;
  const detail = JSON.stringify({ vh: m.vh, navTop: Math.round(m.navTop), toolbar: t && { top: Math.round(t.top), bottom: Math.round(t.bottom) } });
  check(!!t, "the pen toolbar is on the note");
  if (t) {
    check(t.top >= 0 && t.bottom <= m.vh && t.left >= 0 && t.right <= m.vw, "the toolbar's box is inside the screen without scrolling", detail);
    check(t.bottom <= m.navTop + 1, "the toolbar is not under the bottom navigation", detail);
    check(m.book.height >= 300, "the page book keeps room to draw on", `book height ${Math.round(m.book.height)}`);
    // A point on the sheet reaches the sheet: the toolbar layer does not sit over it.
    const surface = await page.locator(".page-ink-surface").first().boundingBox();
    const x = surface.x + Math.min(120, surface.width / 3), y = Math.max(surface.y + 40, 40);
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.className ?? "", { x, y });
    check(!String(hit).includes("ink-note-toolbar") && !String(hit).includes("ink-toolbar"), "a point on the sheet reaches the sheet, not the toolbar", String(hit));
  }
  await context.close();
  site.close();
}
await browser.close();
if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
