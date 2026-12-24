// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/pageSelection.mjs [--dir <dist>] [--shots <dir>]
// The selection walk of e2e/screens/pageSelection.mjs on the phone and the tablet, light and dark, plus two fingers on the
// frame: they zoom the page and move nothing. Phone and tablet are Chromium emulations. Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, playwright } from "../layout-audit/env.mjs";
import walk, { starts } from "../screens/pageSelection.mjs";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const dir = process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : undefined;
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

const phone = { mobile: true, device: "Pixel 5", width: 390, height: 844 };
const tablet = { width: 1204, height: 714, deviceScaleFactor: 2, touch: true };
const browser = await launch();
const site = await startSite(dir);
for (const [name, vp] of [["phone", phone], ["phone-dark", { ...phone, dark: true }], ["tablet", tablet], ["tablet-dark", { ...tablet, dark: true }]]) {
  console.log(`\n== ${name}${name.startsWith("phone") ? ` (${playwright.devices["Pixel 5"].deviceScaleFactor}x)` : ""}`);
  const { context, page, errors } = await openApp(browser, site, vp, { seed: false });
  let i = 0;
  for (const [step, run] of walk.steps) {
    i += 1;
    try { await run(page, { base: site.base }); check(true, step); } catch (e) { check(false, `${step} — ${String(e.message).split("\n")[0]}`); }
    if (shots) await page.screenshot({ path: join(shots, `${name}-${String(i).padStart(2, "0")}.png`) });
  }
  // Two fingers, one of them on the frame. The frame is scrolled into the left half first: at a device pixel ratio of 2,
  // Chromium's emulation sends touches in the right half as uncancelable, on main too and on empty paper too.
  await page.evaluate(() => {
    const view = document.querySelector(".pagebook-scroll"), v = view.getBoundingClientRect(), f = document.querySelector(".ink-region-frame").getBoundingClientRect();
    view.scrollTop += f.top + f.height / 2 - (v.top + v.height * 0.35);
    view.scrollLeft += f.left + f.width / 2 - (v.left + v.width * 0.3);
  });
  await page.waitForTimeout(400);
  const frame = await page.locator(".ink-region-frame").boundingBox();
  const before = await starts(page), zoom = () => page.locator(".pagebook").getAttribute("data-pagebook-zoom").then(Number);
  const z = await zoom();
  const cdp = await context.newCDPSession(page);
  const a = [frame.x + frame.width / 2, frame.y + frame.height / 2], b = [a[0] + 60, a[1] + 160];
  const touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id: id + 1 })) });
  await touch("touchStart", [a]);
  await touch("touchStart", [a, b]);
  for (let k = 1; k <= 8; k++) await touch("touchMove", [[a[0] - k * 3, a[1] - k * 6], [b[0] + k * 3, b[1] + k * 6]]);
  await touch("touchEnd", []);
  await page.waitForTimeout(1500);
  check((await zoom()) > z * 1.1, "two fingers on the selection zoom the page");
  check(JSON.stringify(await starts(page)) === JSON.stringify(before), "two fingers on the selection move nothing");
  check(errors.length === 0, `no page errors${errors.length ? `: ${errors[0]}` : ""}`);
  await context.close();
}
await browser.close();
site.close();
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
