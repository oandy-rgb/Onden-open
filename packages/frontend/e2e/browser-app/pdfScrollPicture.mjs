// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pdfScrollPicture.mjs [chromium|mobile-chrome] [--dir dist-browser]
// A PDF note scrolled page by page, then flicked, on a tablet-sized window with its panels closed (large pages) and the CPU slowed 4×.
// What it pins, each as a state the page reaches (it waits on the pictures themselves, never on a clock):
//   - when the scroll comes to rest, every sheet on screen shows a picture, and it is the sharp one;
//   - the pages ahead of the reader in the scroll direction get a cheap picture (data-pdf-picture="cheap", data-pdf-tier="ahead");
//   - scrolling back one page, and a fast flick, end the same way;
//   - the canvas pixels alive never pass the budget (lib/ink/pageDrawPlan.ts PICTURE_BUDGET_PIXELS), and zoomed in, where the pages
//     in reach already fill it, no page gets a cheap picture (the budget's "draw fewer pages ahead" path).
// How long a sheet is blank while it is scrolled to is measured by e2e/probes/measurePdfScroll.mjs, not asserted here: it depends on the machine.
// The order in which pages are drawn (screen first, a running draw giving way) is pinned by src/test/pdfDrawQueue.test.ts.
// It is Chromium emulating a tablet (or, as mobile-chrome, Pixel 5's window), not a device. Exit code 1 when a check fails.
import { makePdf, openPdfNote } from "../probes/pdfScrollEnv.mjs";

const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };
const dirFlag = process.argv.indexOf("--dir");
const dir = dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser";
/** lib/ink/pageDrawPlan.ts PICTURE_BUDGET_PIXELS: 34M canvas pixels. */
const BUDGET = 34_000_000;
/** A limit that only a stuck page can pass: a draw under the 4× throttle takes a few seconds at most. */
const REST_LIMIT_MS = 30_000;

const env = await openPdfNote({ pdf: makePdf({ pages: 10, imageEvery: 3, weight: 40 }), dir, cpu: 4, engine, wide: engine === "chromium" });
const { page, cdp } = env;

/** Pages on screen / ahead / etc., with their picture state, read from the signals the background sets on each page. */
const pages = () => page.evaluate(() => {
  const root = document.querySelector(".pagebook-scroll").getBoundingClientRect();
  return [...document.querySelectorAll(".pdf-page-bg")].map((bg) => {
    const r = bg.getBoundingClientRect();
    return { n: Number(bg.dataset.pdfPage), onScreen: r.bottom > root.top && r.top < root.bottom, tier: bg.dataset.pdfTier, picture: bg.dataset.pdfPicture ?? "", draw: bg.dataset.pdfDraw ?? "" };
  });
});
/** Waits until `rule(pages)` holds in the page; returns the pages then. */
const until = async (rule, what) => {
  const body = `(pages) => (${rule})(pages)`;
  try {
    await page.waitForFunction(({ body }) => {
      const root = document.querySelector(".pagebook-scroll").getBoundingClientRect();
      const pages = [...document.querySelectorAll(".pdf-page-bg")].map((bg) => {
        const r = bg.getBoundingClientRect();
        return { n: Number(bg.dataset.pdfPage), onScreen: r.bottom > root.top && r.top < root.bottom, tier: bg.dataset.pdfTier, picture: bg.dataset.pdfPicture ?? "", draw: bg.dataset.pdfDraw ?? "" };
      });
      return eval(body)(pages);
    }, { body }, { timeout: REST_LIMIT_MS });
  } catch { check(false, `${what} (never reached)`, JSON.stringify(await pages())); return null; }
  return pages();
};
const sharpOnScreen = "(p) => p.filter((x) => x.onScreen).every((x) => x.picture === 'sharp')";
const aheadDrawn = "(p) => p.filter((x) => x.tier === 'ahead').every((x) => x.picture === 'cheap' || x.picture === 'sharp')";
const alivePixels = () => page.evaluate(() => window.__eyes.pixelsAlive());
const scroller = await page.locator(".pagebook-scroll").boundingBox();
const pageHeight = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll(".pdf-page-bg")].slice(0, 2).map((e) => e.getBoundingClientRect()); return b.top - a.top; });
const swipe = (distance, speed) => cdp.send("Input.synthesizeScrollGesture", { x: Math.round(scroller.x + scroller.width / 2), y: Math.round(scroller.y + scroller.height / 2), yDistance: -distance, speed, gestureSourceType: "mouse" });
const label = (list) => list.map((v) => `p${v.n}:${v.picture || "—"}`).join(",");

try {
  let worst = 0;
  const sample = async () => { worst = Math.max(worst, await alivePixels()); };
  let now = await until(sharpOnScreen, "the first screen shows sharp pictures");
  if (now) check(true, "the first screen shows sharp pictures", label(now.filter((v) => v.onScreen)));

  for (let step = 1; step <= 4; step++) {
    await swipe(pageHeight, 700);
    now = await until(sharpOnScreen, `after ${step} page(s) every sheet on screen shows its sharp picture`);
    if (now) check(true, `after ${step} page(s) every sheet on screen shows its sharp picture`, label(now.filter((v) => v.onScreen)));
    now = await until(aheadDrawn, `after ${step} page(s) the pages ahead have a picture`);
    if (now) {
      const ahead = now.filter((v) => v.tier === "ahead");
      check(ahead.length > 0 && ahead.length <= 3, `after ${step} page(s) one to three pages ahead are in the plan`, label(ahead));
    }
    await sample();
  }
  const ahead = (await pages()).filter((v) => v.tier === "ahead");
  check(ahead.some((v) => v.picture === "cheap"), "a page ahead holds the cheap picture, not a sharp one", label(ahead));

  await swipe(-pageHeight, 700);
  now = await until(sharpOnScreen, "scrolling back one page ends with every sheet on screen sharp");
  if (now) check(true, "scrolling back one page ends with every sheet on screen sharp", label(now.filter((v) => v.onScreen)));
  now = await until(aheadDrawn, "after turning back, the pages now ahead (above) have a picture");
  if (now) check(now.filter((v) => v.tier === "ahead").every((v) => v.n < Math.min(...now.filter((x) => x.onScreen).map((x) => x.n))), "after turning back, the look-ahead is on the other side", label(now.filter((v) => v.tier === "ahead")));
  await sample();

  await swipe(pageHeight * 4, 5000);
  // The queue's rule at rest: a page on screen has a picture or is the one being drawn / the first waiting, never behind a less wanted draw.
  now = await until("(p) => p.filter((x) => x.onScreen).every((x) => x.picture === 'sharp' || x.draw === 'drawing' || x.draw === 'queued') && p.filter((x) => x.draw === 'drawing').every((d) => p.filter((q) => q.draw === 'queued' && q.onScreen && !q.picture).length === 0 || d.onScreen)", "after a fast flick, a sheet on screen waiting for a picture is not behind a less wanted draw");
  if (now) check(true, "after a fast flick, a sheet on screen waiting for a picture is not behind a less wanted draw");
  now = await until(sharpOnScreen, "after a fast flick, once the view stops, every sheet on screen shows its sharp picture");
  if (now) check(true, "after a fast flick, once the view stops, every sheet on screen shows its sharp picture", label(now.filter((v) => v.onScreen)));
  await sample();
  worst = Math.max(worst, await page.evaluate(() => window.__eyes.peakPixels));
  check(worst <= BUDGET, "canvas pixels alive stay inside the budget", `${worst.toLocaleString("en")} of ${BUDGET.toLocaleString("en")}`);

  if (engine === "chromium") {
    // Zoomed in, the pages in reach fill the budget on their own: nothing is drawn ahead (the budget's path of "fewer pages ahead").
    await page.mouse.move(scroller.x + scroller.width / 2, scroller.y + scroller.height / 2);
    await page.keyboard.down("Control");
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -400);
    await page.keyboard.up("Control");
    await page.waitForFunction(() => Number(document.querySelector(".pagebook").dataset.pagebookZoom) >= 1.8, null, { timeout: REST_LIMIT_MS });
    now = await until(sharpOnScreen, "zoomed in, every sheet on screen shows its sharp picture");
    if (now) {
      check(now.every((v) => v.tier !== "ahead") && now.every((v) => v.picture !== "cheap"), "zoomed in, where the pages in reach fill the budget, no page gets a cheap picture", label(now.filter((v) => v.tier !== "far")));
      const held = await alivePixels();
      check(held <= BUDGET + 16_777_216 * 1.0001, "zoomed in, the canvas pixels alive are no more than the pages in reach need", `${held.toLocaleString("en")}`);
    }
  }
  check(env.errors.length === 0, "no page errors", env.errors.join(" | "));
} catch (error) {
  check(false, "the scroll test ran to the end", String(error).slice(0, 300));
} finally { await env.close(); }
process.exit(failures.length ? 1 : 0);
