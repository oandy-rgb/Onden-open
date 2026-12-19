// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/inkContextLost.mjs [--dir dist-browser]
// A handwriting note's strokes when the browser takes the pixels of every canvas away (the app in the background, the graphics
// process restarting; Chromium does it on demand with CDP Browser.crashGpuProcess): the drawing is intact but the canvas comes back
// blank, so the strokes would look lost. They must be painted again, with no scroll and no edit. Pixels are read from the
// canvas. Emulation, not a phone. Exit code 1 when a check fails.
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";

const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };
const dirFlag = process.argv.indexOf("--dir");
const browser = await launch();
const site = await startSite(dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser");
const { page, errors } = await openApp(browser, site, VIEWPORTS.find((v) => v.id === "1280"), { seed: false });
const ID = "00000000-0000-4000-8000-0000000f0001";
const strokes = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, color: "#000000", size: 4, toolId: "pen", points: Array.from({ length: 30 }, (_, k) => [100 + k * 20, 100 + i * 60 + Math.sin(k / 3) * 25, 0.5]) }));
try {
  await page.evaluate(async ({ ID, strokes }) => {
    const call = (m, p, b) => fetch(p, { method: m, headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
    await call("POST", "/api/nodes", { id: ID, title: "手寫", markdown: "" });
    await call("PUT", `/api/nodes/${ID}/attributes/ink_data`, { value: JSON.stringify({ version: 1, strokes, erased: {}, page: { width: 1000 } }), value_type: "text" });
  }, { ID, strokes });
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${ID}&lens=editor`);
  await page.waitForSelector(".page-ink-canvas", { timeout: 60_000 });
  /** Dark pixels on the page's committed canvas (the first page-ink-canvas). */
  const READ = `(() => { const c = document.querySelector(".page-ink-canvas"); try { const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 92) if (d[i + 3] > 0 && d[i] < 200) n++; return n; } catch { return -1; } })()`;
  await page.waitForFunction(`${READ} > 0`, null, { timeout: 30_000 });
  check(true, "the strokes are on the canvas to begin with", `${await page.evaluate(READ)} dark samples`);
  await page.evaluate(() => { window.__lost = 0; document.querySelector(".page-ink-canvas").addEventListener("contextlost", () => { window.__lost++; }); });
  await (await browser.newBrowserCDPSession()).send("Browser.crashGpuProcess");
  await page.waitForFunction(() => window.__lost > 0, null, { timeout: 30_000 });
  check(true, "the browser took the canvas pixels away (contextlost fired)");
  try { await page.waitForFunction(`${READ} > 0`, null, { timeout: 30_000 }); check(true, "the strokes are painted again with no scroll and no edit", `${await page.evaluate(READ)} dark samples`); }
  catch { check(false, "the strokes are painted again with no scroll and no edit", `${await page.evaluate(READ)} dark samples`); }
  check(errors.length === 0, "no page errors", errors.join(" | "));
} catch (error) { check(false, "the ink context-loss test ran to the end", String(error).slice(0, 300)); }
await browser.close(); site.close();
process.exit(failures.length ? 1 : 0);
