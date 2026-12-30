// npm run build:browser (repo root), then: node e2e/browser-app/mapPage.mjs [--dir dist-browser] [--shots <dir>]
// The map page (issue #2511), one walk on a desktop window (1280×800), one on a tablet window (1204×714, touch) and one on a phone's (Pixel 5):
// two notes get a place (the place line under the title, a pasted Google Maps link) → the map page shows two pins →
// a pin opens its card → 「打開」 opens that note → the place is taken off → back on the map, that pin is gone.
// Then the browser takes WebGL away (CDP Browser.crashGpuProcess, as pdfContextLost.mjs) and the map draws again.
// The browser app has no base map (no server): there the page is the list, a card in it, and a line saying why. Then a
// tiny PMTiles archive is given to the page (the places answer says `basemap: true`, the file comes from this script),
// and the map is walked: pins, a card, dragging does not close the card, a click on the map does, a new filter does,
// and a view the person moved to is kept on this device (and an automatic fit is not).
// Emulation, not a tablet or a phone. Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tinyPmtiles } from "./lib/tinyPmtiles.mjs";
import { launch, startSite, openApp, waitSaved, VIEWPORTS, TABLET_PROFILES } from "../layout-audit/env.mjs";

const flag = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const shots = flag("--shots");
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const site = await startSite(flag("--dir") ?? "dist-browser");
const RUNS = [
  { name: "desktop", vp: VIEWPORTS.find((v) => v.id === "1280") },
  { name: "tablet", vp: TABLET_PROFILES.find((v) => v.id === "tablet-1204") },
  { name: "phone", vp: { ...VIEWPORTS.find((v) => v.id === "pixel5"), touch: true } },
];
const NOTES = [
  { id: "00000000-0000-4000-8000-00000000a001", title: "九份（測試）", link: "https://www.google.com/maps/place/%E4%B9%9D%E4%BB%BD%E8%80%81%E8%A1%97/@25.1097,121.8445,17z/data=!8m2!3d25.1097!4d121.8445", place: "九份老街" },
  { id: "00000000-0000-4000-8000-00000000a002", title: "淡水（測試）", link: "淡水老街\nhttps://maps.google.com/?q=25.1697,121.4396", place: "淡水老街" },
];

// The page's fetch, when sessionStorage says so: the places answer claims a base map, and the file is this archive
// (HTTP Range, as the server gives it). Without the flag the browser app is as it is: no base map.
const ARCHIVE_B64 = tinyPmtiles([119.9, 21.9, 122.1, 25.4]).toString("base64");
const FAKE_BASEMAP = (b64) => {
  const real = window.fetch.bind(window);
  const bytes = () => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (!sessionStorage.getItem("fakeBasemap")) return real(input, init);
    if (url.pathname === "/api/map/places") {
      const res = await real(input, init);
      return new Response(JSON.stringify({ ...(await res.json()), basemap: true }), { status: res.status, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/api/map/basemap.pmtiles") {
      const all = bytes();
      window.mapRanges = (window.mapRanges ?? 0) + 1;
      const m = /bytes=(\d+)-(\d+)?/.exec(new Headers(init?.headers).get("range") ?? "");
      const start = m ? Number(m[1]) : 0;
      const end = m ? Math.min(all.length - 1, m[2] ? Number(m[2]) : all.length - 1) : all.length - 1;
      return new Response(all.slice(start, end + 1), { status: m ? 206 : 200, headers: { "content-range": `bytes ${start}-${end}/${all.length}`, etag: '"tiny"' } });
    }
    return real(input, init);
  };
};

for (const { name, vp } of RUNS) {
  console.log(`\n== ${name}`);
  // A browser of its own for each window: Chromium stops giving WebGL after its GPU process has crashed a few times, and each walk crashes it once.
  const browser = await launch();
  const { page, errors } = await openApp(browser, site, vp, { seed: false });
  const mapErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error" && /Worker failed to load|Bad response code|base map part:/.test(message.text())) mapErrors.push(message.text());
  });
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  const shot = (label) => (shots ? page.screenshot({ path: join(shots, `${name}-${label}.png`) }) : Promise.resolve());
  const tap = (locator) => (vp.touch ? locator.tap() : locator.click());

  // The owner turns the map on (it is off in a new workspace: decisions-modules.md).
  await call("PATCH", "/api/workspace/modules", { module: "map", imported: true });
  // No place yet: the page is the screen between the bars, and says so in its middle (a phone's page was 0 tall, and the title sat under the top bar).
  const between = () => page.evaluate(() => {
    const box = (s) => { const r = [...document.querySelectorAll(s)].map((el) => el.getBoundingClientRect()).find((b) => b.height > 0); return r ? { top: r.top, bottom: r.bottom } : null; };
    return { screen: box(".map-screen"), bar: box(".app-topbar, .phone-page-head"), nav: box(".mobile-bottom-nav"), text: box(".map-screen .onden-empty-state-title"), height: innerHeight, scrolls: document.documentElement.scrollHeight - innerHeight };
  });
  const fills = (at) => !!at.screen && Math.abs(at.screen.top - at.bar.bottom) <= 1 && Math.abs(at.screen.bottom - (at.nav?.top ?? at.height)) <= 2 && at.scrolls <= 1;
  await page.goto(`${site.base}?view=map`);
  await page.locator(".map-screen .onden-empty-state-title").waitFor({ timeout: 60_000 });
  const none = await between();
  check(fills(none), "no place yet: the page is the screen between the bars", JSON.stringify(none));
  check(none.text.top > none.screen.top + 40 && none.text.bottom < none.screen.bottom - 40, "no place yet: its words are in the middle, clear of the bars");
  await shot("0-empty");
  for (const n of NOTES) await call("POST", "/api/nodes", { id: n.id, title: n.title, markdown: `${n.title}\n\n那天去了${n.place}。` });
  await waitSaved(page);

  // Each note gets its place the way a person gives it one: 「＋ 地點」 under the title, paste the link, save.
  for (const n of NOTES) {
    await page.goto(`${site.base}?view=notes&node=${n.id}`);
    const add = page.locator(".note-place-add").first();
    await add.waitFor({ state: "attached", timeout: 60_000 });
    await page.locator(".note-heading").first().hover().catch(() => {});
    await tap(add);
    const dialog = page.getByTestId("note-place-dialog");
    await dialog.waitFor({ timeout: 10_000 });
    const field = page.locator("[data-place-link]");
    await field.focus();
    await page.evaluate((text) => {
      const data = new DataTransfer(); data.setData("text", text);
      document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, n.link);
    const named = await page.locator("[data-place-name]").waitFor({ timeout: 10_000 }).then(() => true, () => false);
    check(named, `${n.title}: the pasted link is read and a name is offered`);
    check(await page.locator("[data-place-name]").inputValue().catch(() => "") === n.place, `${n.title}: the name is the place's (${n.place})`);
    await tap(dialog.getByRole("button", { name: "儲存" }));
    check(await dialog.waitFor({ state: "hidden", timeout: 10_000 }).then(() => true, () => false), `${n.title}: the dialog closes once saved`);
    check(await page.locator(".note-place-name").first().innerText().then((t) => t.includes(n.place), () => false), `${n.title}: the line under the title shows ${n.place}`);
  }
  await waitSaved(page);
  if (name === "desktop") await shot("1-note-place");

  // The map page. First as the browser app is: no base map on this "server", so no map — the list, a line saying why, a card in the list.
  const openMap = async (withMap = true) => {
    if (withMap) {
      // The page's own fetch answers /api/ from the local database before any network, so the base map is put in front of
      // it once the app is up, and the map page is reached inside the app (no reload).
      // Start on a known note. A restored day view may create today's note between the two counts.
      await page.goto(`${site.base}?view=notes&node=${NOTES[1].id}`);
      await page.locator(".note-place-name").first().waitFor({ timeout: 60_000 });
      await call("GET", "/api/browser-app/state");
      await page.evaluate(FAKE_BASEMAP, ARCHIVE_B64);
      await page.evaluate(() => { history.pushState(null, "", "?view=map"); dispatchEvent(new PopStateEvent("popstate")); });
    } else await page.goto(`${site.base}?view=map`);
    await page.locator(".map-screen").first().waitFor({ timeout: 60_000 });
    await call("GET", "/api/browser-app/state");
    if (withMap) {
      await page.locator(".map-canvas-gl canvas").first().waitFor({ timeout: 60_000 });
      await page.locator("[data-map-pin]").first().waitFor({ timeout: 30_000 });
      check(await page.waitForFunction(() => window.mapRanges > 0, undefined, { timeout: 10_000 }).then(() => true, () => false), "the map reads the PMTiles archive through the app");
      check(page.workers().some((w) => w.url().includes("maplibre-gl-worker")), "the built page started its map worker");
    }
    else await page.locator("[data-map-row]").first().waitFor({ timeout: 30_000 });
  };
  const missingNow = async () => Number((await page.locator(".map-list-missing").first().innerText().catch(() => "0")).match(/\d+/)?.[0] ?? 0);
  await openMap(false);
  check(await page.locator(".map-canvas").count() === 0, "no base map: no map is drawn");
  check(await page.locator("[data-map-row]").count() === 2, "no base map: the list has the two notes");
  check(await page.getByText("地圖需要連上伺服器").count() > 0, "no base map: the page says the map needs the server");
  check(await page.locator("[data-map-pin]").count() === 0, "no base map: no pins");
  await shot("2a-list-only");
  await tap(page.locator(`[data-map-row="${NOTES[1].id}"]`));
  check(await page.getByTestId("map-card").waitFor({ timeout: 5_000 }).then(() => true, () => false), "no base map: a row opens its card in the list");
  await tap(page.getByTestId("map-card").getByRole("button", { name: "關閉" }));
  check(await page.getByTestId("map-card").count() === 0, "no base map: 「關閉」 closes the card");

  // Now with a (tiny) base map: the map, two pins, the list beside it.
  await page.evaluate(() => sessionStorage.setItem("fakeBasemap", "1"));
  await page.evaluate(() => localStorage.removeItem("onden.map.view"));
  await openMap();
  // Close together on a wide map they could be one circle: zoomed to fit them both, they stand apart (cameraFor, padding 56).
  const pins = () => page.locator("[data-map-pin]").count();
  await page.locator("[data-map-pin]").nth(1).waitFor({ timeout: 10_000 });
  check(await pins() === 2, "the map shows two pins", `${await pins()} pins, ${await page.locator("[data-map-cluster]").count()} circles`);
  check(await page.locator("[data-map-row]").count() === 2, "the list beside it has the two notes");
  check(await page.getByText("地圖需要連上伺服器").count() === 0, "with a base map the page does not say the map is missing");
  check(await page.evaluate(() => localStorage.getItem("onden.map.view")) === null, "the automatic fit is not remembered as a view");
  const full = await between();
  check(fills(full), "the map page is the screen between the bars", JSON.stringify(full));
  await shot("2-map");
  const missingBefore = await missingNow();

  // A pin opens its card; 「打開」 opens the note.
  await tap(page.locator(`[data-map-pin="${NOTES[0].id}"]`));
  const card = page.getByTestId("map-card");
  check(await card.waitFor({ timeout: 5_000 }).then(() => true, () => false), "a pin opens a small card first");
  check(await card.innerText().then((t) => t.includes("九份（測試）") && t.includes("九份老街")), "the card has the title and the place");
  const text = await card.innerText();
  check(!/[0-9a-f]{8}-[0-9a-f]{4}|json|_place/i.test(text), "the card shows no id or technical words", text);
  await shot("3-card");
  // Dragging the map (the mouse goes down on it, moves a little down, so a narrow window keeps both pins, and is let go) does not close the card; a click on it does.
  const box = await page.locator(".map-canvas-gl canvas").first().boundingBox();
  const at = { x: box.x + box.width * 0.5, y: box.y + box.height * 0.25 };
  check(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches(".map-canvas-gl canvas"), at), "the drag starts on the map, clear of the update notice");
  await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 10, at.y + 40, { steps: 8 }); await page.mouse.up();
  // The map persists a user move on moveend, after any inertial motion.
  await page.waitForFunction(() => localStorage.getItem("onden.map.view") !== null, undefined, { timeout: 10_000 });
  check(await card.count() === 1, "dragging the map keeps the card open");
  const kept = await page.evaluate(() => localStorage.getItem("onden.map.view"));
  check(!!kept && Number.isFinite(JSON.parse(kept).zoom), "a view the person moved to is kept on this device", String(kept));
  // High on the map: a phone's card lies over the bottom of it.
  const bare = { x: box.x + box.width * 0.3, y: box.y + box.height * 0.06 };
  check(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.matches(".map-canvas-gl canvas"), bare), "the click is on the bare map");
  await page.mouse.click(bare.x, bare.y);
  check(await card.waitFor({ state: "detached", timeout: 3_000 }).then(() => true, () => false), "a click on the map itself closes the card");
  // A new filter closes the card too.
  await tap(page.locator(`[data-map-pin="${NOTES[0].id}"]`));
  await card.waitFor({ timeout: 5_000 });
  await tap(page.getByRole("button", { name: "今年", exact: true }));
  check(await card.waitFor({ state: "detached", timeout: 3_000 }).then(() => true, () => false), "a new filter closes the card");
  await tap(page.getByRole("button", { name: "全部", exact: true }));
  await tap(page.locator(`[data-map-pin="${NOTES[0].id}"]`));
  await card.waitFor({ timeout: 5_000 });
  await tap(card.getByRole("button", { name: "打開" }));
  check(await page.waitForURL((u) => u.searchParams.get("node") === NOTES[0].id, { timeout: 10_000 }).then(() => true, () => false), "「打開」 opens that note");

  // Take the place off that note (its line → 拿掉地點), and the map has one pin left.
  await tap(page.locator(".note-place-name").first());
  const dialog = page.getByTestId("note-place-dialog");
  await dialog.waitFor({ timeout: 10_000 });
  await tap(dialog.getByRole("button", { name: "拿掉地點" }));
  check(await dialog.waitFor({ state: "hidden", timeout: 10_000 }).then(() => true, () => false), "「拿掉地點」 closes once the place is off");
  await waitSaved(page);
  await openMap();
  check(await pins() === 1 && await page.locator(`[data-map-pin="${NOTES[0].id}"]`).count() === 0, "back on the map, that pin is gone", `${await pins()} pins`);
  // The browser app starts with its own intro notes, none with a place: the count goes up by the one taken off.
  const missingAfter = await missingNow();
  check(missingAfter === missingBefore + 1, "「還有 N 則沒有地點」 counts the note whose place was taken off", `${missingBefore} → ${missingAfter}`);

  // WebGL taken away (a tablet that switched apps): the map comes back on its own — MapLibre restores the context, or
  // MapCanvas makes the map again with a new canvas. A WebGL canvas's pixels cannot be read back from outside (no
  // preserveDrawingBuffer), so "drawn again" is read as: the canvas on the page has a live context, and the pins are
  // placed on it again.
  check(await page.waitForFunction(() => !!document.querySelector(".map-canvas-gl canvas"), null, { timeout: 10_000 }).then(() => true, () => false), "the map canvas is there");
  await page.evaluate(() => {
    window.__mapLost = 0; window.__mapRestored = 0;
    const c = document.querySelector(".map-canvas-gl canvas");
    window.__mapCanvas = c;
    c.addEventListener("webglcontextlost", () => { window.__mapLost++; });
    c.addEventListener("webglcontextrestored", () => { window.__mapRestored++; });
  });
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send("Browser.crashGpuProcess").catch(() => {});
  const lost = await page.waitForFunction(() => window.__mapLost > 0, null, { timeout: 15_000 }).then(() => true, () => false);
  check(lost, "the browser took the map's WebGL away (webglcontextlost fired)");
  const live = () => page.evaluate(() => {
    const c = document.querySelector(".map-canvas-gl canvas");
    const gl = c && (c.getContext("webgl2") || c.getContext("webgl"));
    return !!gl && !gl.isContextLost() && (window.__mapRestored > 0 || c !== window.__mapCanvas);
  });
  const back = await (async () => { const end = Date.now() + 20_000; while (Date.now() < end) { if (await live()) return true; await page.waitForTimeout(500); } return false; })();
  check(back, "the map has a live WebGL context again with no touch", await page.evaluate(() => `restored ${window.__mapRestored}, new canvas ${document.querySelector(".map-canvas-gl canvas") !== window.__mapCanvas}`));
  check(await pins() === 1, "the pin is still there after the map came back");
  await shot("4-after-context-lost");
  check(mapErrors.length === 0, "the worker and base map loaded without errors", mapErrors.join(", "));
  check(errors.length === 0, "no page errors", errors.join(" | "));
  await browser.close();
}

await site.close?.();
process.exit(failures.length ? 1 : 0);
