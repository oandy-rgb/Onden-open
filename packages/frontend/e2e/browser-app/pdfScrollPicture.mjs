// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pdfScrollPicture.mjs [chromium|mobile-chrome] [--dir dist-browser]
// A PDF note scrolled page by page, then flicked, on a tablet-sized window with its panels closed (large pages) and the CPU slowed 4×.
// What it pins, each as a state the page reaches (it waits on the pictures themselves, never on a clock):
//   - when the scroll comes to rest, every sheet on screen shows a picture, and it is the sharp one;
//   - every page of the document ends up with a preview, and a preview once drawn stays the same canvas (it is not drawn again);
//   - no sheet on screen is left with nothing on it after a flick;
//   - scrolling back one page, and a fast flick, end the same way;
//   - the previews stay inside their budget (components/pdf/pagePreviews.ts PREVIEW_BUDGET_PIXELS), and the sharp canvases are
//     only on the sheets of the pages in reach, zoomed in too (those kept off the page are sharpPictures.ts's budget).
// How long a sheet is blank while it is scrolled to is measured by e2e/probes/measurePdfScroll.mjs, not asserted here: it depends on the machine.
// The order in which pages are drawn (screen first, a running draw giving way) is pinned by src/test/pdfDrawQueue.test.ts.
// It is Chromium emulating a tablet (or, as mobile-chrome, Pixel 5's window), not a device. Exit code 1 when a check fails.
import { makePdf, openPdfNote } from "../probes/pdfScrollEnv.mjs";

const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };
const dirFlag = process.argv.indexOf("--dir");
const dir = dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser";
/** components/pdf/pagePreviews.ts PREVIEW_BUDGET_PIXELS. */
const PREVIEW_BUDGET = 8_000_000;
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
const alivePixels = () => page.evaluate(() => window.__eyes.pixelsAlive());
/** Sheets far from the view hold no sharp canvas. */
const sharpOnlyInReach = () => page.evaluate(() => [...document.querySelectorAll(".pdf-page-bg[data-pdf-tier='far']")].every((bg) => !bg.querySelector(".pdf-page-canvas > canvas")));
const previews = () => page.evaluate(() => {
  const all = [...document.querySelectorAll(".pdf-page-preview > canvas")];
  return { pages: all.length, pixels: all.reduce((n, c) => n + c.width * c.height, 0), kept: all.filter((c) => c.__seen).length };
});
const scroller = await page.locator(".pagebook-scroll").boundingBox();
const pageHeight = await page.evaluate(() => { const [a, b] = [...document.querySelectorAll(".pdf-page-bg")].slice(0, 2).map((e) => e.getBoundingClientRect()); return b.top - a.top; });
const swipe = (distance, speed) => cdp.send("Input.synthesizeScrollGesture", { x: Math.round(scroller.x + scroller.width / 2), y: Math.round(scroller.y + scroller.height / 2), yDistance: -distance, speed, gestureSourceType: "mouse" });
const label = (list) => list.map((v) => `p${v.n}:${v.picture || "—"}`).join(",");

try {
  let now = await until(sharpOnScreen, "the first screen shows sharp pictures");
  if (now) check(true, "the first screen shows sharp pictures", label(now.filter((v) => v.onScreen)));
  await page.waitForFunction(() => document.querySelectorAll(".pdf-page-preview > canvas").length === 10, null, { timeout: REST_LIMIT_MS * 2 });
  check(true, "every page of the document has a preview", JSON.stringify(await previews()));
  await page.evaluate(() => { for (const c of document.querySelectorAll(".pdf-page-preview > canvas")) c.__seen = true; });

  for (let step = 1; step <= 4; step++) {
    await swipe(pageHeight, 700);
    now = await until(sharpOnScreen, `after ${step} page(s) every sheet on screen shows its sharp picture`);
    if (now) check(true, `after ${step} page(s) every sheet on screen shows its sharp picture`, label(now.filter((v) => v.onScreen)));
  }

  await swipe(-pageHeight, 700);
  now = await until(sharpOnScreen, "scrolling back one page ends with every sheet on screen sharp");
  if (now) check(true, "scrolling back one page ends with every sheet on screen sharp", label(now.filter((v) => v.onScreen)));

  await swipe(pageHeight * 4, 5000);
  check(await page.evaluate(() => [...document.querySelectorAll(".pdf-page-bg")].every((bg) => bg.querySelector("canvas"))), "after a fast flick no sheet is left with nothing on it");
  now = await until(sharpOnScreen, "after a fast flick, once the view stops, every sheet on screen shows its sharp picture");
  if (now) check(true, "after a fast flick, once the view stops, every sheet on screen shows its sharp picture", label(now.filter((v) => v.onScreen)));
  const end = await previews();
  check(end.kept === 10 && end.pages === 10, "the previews are the ones first drawn", JSON.stringify(end));
  check(end.pixels <= PREVIEW_BUDGET, "the previews stay inside their budget", `${end.pixels.toLocaleString("en")} of ${PREVIEW_BUDGET.toLocaleString("en")}`);
  check(await sharpOnlyInReach(), "only the sheets in reach carry a sharp canvas");

  if (engine === "chromium") {
    // Zoomed in, the sharp canvases are as large as they get: still only the sheets in reach carry one.
    await page.mouse.move(scroller.x + scroller.width / 2, scroller.y + scroller.height / 2);
    await page.keyboard.down("Control");
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -400);
    await page.keyboard.up("Control");
    await page.waitForFunction(() => Number(document.querySelector(".pagebook").dataset.pagebookZoom) >= 1.8, null, { timeout: REST_LIMIT_MS });
    now = await until(sharpOnScreen, "zoomed in, every sheet on screen shows its sharp picture");
    if (now) {
      check(await sharpOnlyInReach(), "zoomed in, only the sheets in reach carry a sharp canvas", `${(await alivePixels()).toLocaleString("en")} pixels`);
    }
  }
  check(env.errors.length === 0, "no page errors", env.errors.join(" | "));
} catch (error) {
  check(false, "the scroll test ran to the end", String(error).slice(0, 300));
} finally { await env.close(); }
process.exit(failures.length ? 1 : 0);
