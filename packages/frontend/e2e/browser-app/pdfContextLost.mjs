// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pdfContextLost.mjs [chromium|mobile-chrome] [--dir dist-browser]
// The browser takes the pixels of a canvas away while the app is in the background or the graphics process restarts
// (the phone report: switch to another app and back, every PDF page white, the sheets and the zoom still there; zooming
// brought the pictures back). Chromium can do the same on demand: CDP Browser.crashGpuProcess fires `contextlost`, then
// `contextrestored`, on every canvas, which keep their size and are blank. This opens a PDF note, takes the pixels away
// that way, and checks that every page on screen has its picture again with no scroll and no zoom, and that a page that
// left and came back is drawn again too. "Has a picture" is read from the canvas's pixels, not from what the app remembers.
// Emulation, not a phone. Exit code 1 when a check fails.
import { makePdf, openPdfNote } from "../probes/pdfScrollEnv.mjs";

const engine = process.argv[2] === "mobile-chrome" ? "mobile-chrome" : "chromium";
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} [${engine}] ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };
const dirFlag = process.argv.indexOf("--dir");
const dir = dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser";
const LIMIT_MS = 30_000;

const env = await openPdfNote({ pdf: makePdf({ pages: 6, weight: 4 }), dir, cpu: 2, engine });
const { page, browser } = env;
/** For each page on screen: its canvases, and whether any of them has drawn pixels (not white, not empty). */
const READ = () => {
  const root = document.querySelector(".pagebook-scroll").getBoundingClientRect();
  return [...document.querySelectorAll(".pdf-page-bg")].filter((bg) => { const r = bg.getBoundingClientRect(); return r.bottom > root.top && r.top < root.bottom; }).map((bg) => {
    const canvases = [...bg.querySelectorAll(".pdf-page-canvas > canvas")];
    const drawn = canvases.some((c) => {
      try { const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4 * 61) if (d[i + 3] && (d[i] < 250 || d[i + 1] < 250)) return true; } catch { /* a lost context cannot be read */ }
      return false;
    });
    return { n: Number(bg.dataset.pdfPage), canvases: canvases.length, drawn };
  });
};
const allDrawn = () => page.waitForFunction(`(() => { const read = ${READ.toString()}; const pages = read(); return pages.length > 0 && pages.every((p) => p.drawn); })()`, null, { timeout: LIMIT_MS });
const read = () => page.evaluate(`(${READ.toString()})()`);
const label = (pages) => pages.map((p) => `p${p.n}:${p.canvases}${p.drawn ? "✓" : "·"}`).join(",");

try {
  await allDrawn();
  check(true, "every page on screen has drawn pixels to begin with", label(await read()));

  // The pixels go; the canvases stay with their size, as the phone report says.
  await page.evaluate(() => { window.__lost = 0; for (const c of document.querySelectorAll(".pdf-page-canvas > canvas")) c.addEventListener("contextlost", () => { window.__lost++; }); });
  const gone = await browser.newBrowserCDPSession();
  await gone.send("Browser.crashGpuProcess");
  await page.waitForFunction(() => window.__lost > 0, null, { timeout: LIMIT_MS });
  check(true, "the browser took the canvas pixels away (contextlost fired)", `${await page.evaluate(() => window.__lost)} canvases`);

  try { await allDrawn(); check(true, "every page on screen is drawn again, with no scroll and no zoom", label(await read())); }
  catch { check(false, "every page on screen is drawn again, with no scroll and no zoom", label(await read())); }

  // The same for the pages that were not on screen when it happened: they are drawn when they come.
  await page.evaluate(() => { document.querySelector(".pagebook-scroll").scrollTop += 2 * 800; });
  try { await allDrawn(); check(true, "a page scrolled to afterwards is drawn", label(await read())); }
  catch { check(false, "a page scrolled to afterwards is drawn", label(await read())); }
  check(env.errors.length === 0, "no page errors", env.errors.join(" | "));
} catch (error) {
  check(false, "the context-loss test ran to the end", String(error).slice(0, 300));
} finally { await env.close(); }
process.exit(failures.length ? 1 : 0);
