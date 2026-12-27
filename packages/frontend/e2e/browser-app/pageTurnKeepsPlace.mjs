// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pageTurnKeepsPlace.mjs [--dir <dist>]
// A tablet turned from upright to on its side and back (753×1204, 768×1024), which crosses the 900px breakpoint of the
// layout: a handwriting note and a PDF note of five pages, left on page 4, are on page 4 after each turn. Run with
// 減少動態, where every property has a 0.01ms transition and the first frame after the turn mixes old and new values:
// the page area once grew to all its pages in that frame and the page book went back to page 1. Emulation, not a device.
// Exit code 1 when a check fails.
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";
import { makePdfPages } from "../layout-audit/seed.mjs";

const NOTE = "00000000-0000-4000-8000-0000000d0f31";
const PDF = "00000000-0000-4000-8000-0000000d0f32";
const dir = process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : undefined;
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
for (const [width, height] of [[753, 1204], [768, 1024]]) {
  const site = await startSite(dir);
  const { page, context, errors } = await openApp(browser, site, { id: `${width}`, device: "Pixel 5", mobile: true, width, height }, { seed: false });
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
  }, { method, path, body });
  await call("POST", "/api/nodes", { id: NOTE, title: "轉向手寫", markdown: "" });
  await call("PUT", `/api/nodes/${NOTE}/attributes/ink_data`, { value: JSON.stringify({ version: 1, strokes: [{ id: "s1", color: "#15130d", size: 6, toolId: "pen", points: [[200, 160], [260, 190]] }], erased: {}, page: { width: 1000 } }), value_type: "text" });
  await call("POST", "/api/nodes", { id: PDF, title: "轉向 PDF", markdown: "" });
  await call("PUT", `/api/nodes/${PDF}/attributes/pdf_url`, { value: `data:application/pdf;base64,${makePdfPages(5).toString("base64")}`, value_type: "text" });
  await waitSaved(page);
  for (const [host, node] of [["note", NOTE], ["pdf", PDF]]) {
    console.log(`\n== ${width}×${height} ${host}`);
    await page.setViewportSize({ width, height });
    await page.goto(`${site.base}?view=notes&node=${node}&lens=editor`);
    await page.waitForSelector("[data-page-key]", { timeout: 60_000 });
    await page.waitForTimeout(1500);
    if (host === "note") {
      for (let i = 0; i < 4; i++) { await page.locator(".pagebook-add").dispatchEvent("click"); await page.waitForTimeout(500); }
      await waitSaved(page);
    }
    // The page at the top of the view (the first of which more than a strip is still to be seen).
    const at = () => page.evaluate(() => {
      const view = document.querySelector(".pagebook-scroll").getBoundingClientRect();
      const pages = [...document.querySelectorAll(".pagebook-scroll [data-page-key]")];
      return { page: pages.findIndex((p) => p.getBoundingClientRect().bottom > view.top + 40) + 1, of: pages.length };
    });
    await page.locator(".pagebook-scroll").evaluate((s) => { s.scrollTop += s.querySelectorAll("[data-page-key]")[3].getBoundingClientRect().top - s.getBoundingClientRect().top; });
    await page.waitForTimeout(800);
    const start = await at();
    check(start.page === 4 && start.of === 5, "five pages, on page 4", JSON.stringify(start));
    for (const [turned, w, h] of [["on its side", height, width], ["upright again", width, height]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(1500);
      const now = await at();
      check(now.page === 4, `turned ${turned}: still on page 4`, JSON.stringify(now));
    }
  }
  check(!errors.length, `no page errors at ${width}`, errors.join("; "));
  await context.close();
  site.close();
}
await browser.close();
if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
