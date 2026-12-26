import assert from "node:assert/strict";
import fc from "fast-check";
import { PROPS_SEED } from "../../../../scripts/lib/testSeed.mjs";
import { installHelpers, launch, openApp, startSite } from "./env.mjs";
import paneRule from "./rules/r11-split-pane-clip.mjs";

// The random widths' seed: fresh each run (scripts/lib/testSeed.mjs prints it); PROPS_SEED=<n> replays one.
const seed = PROPS_SEED;
const sample = (min, max, numRuns) => fc.sample(fc.integer({ min, max }), { seed, numRuns });

async function addBooking(page) {
  await page.evaluate(async () => {
    const res = await fetch("/api/tasks", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "讀書", when_date: new Date().toISOString().slice(0, 10), time: "10:00", until: "11:00" }),
    });
    if (!res.ok) throw new Error(await res.text());
  });
}

const browser = await launch(), site = await startSite();
try {
  // A single drag covers two widths. The divider takes another 6 CSS pixels.
  const total = 360 + 1920;
  const { page, errors } = await openApp(browser, site, {
    width: total + 6, height: 900, storage: { "onden.inspectorOpen": "0" },
  }, { extraSeed: addBooking });
  await page.goto(site.base + "?view=tasks&right=page:tasks");
  await installHelpers(page);
  for (const side of ["A", "B"]) {
    const booking = page.locator(`[data-pane-id=${side}] .day-block`).filter({ hasText: "讀書" });
    await booking.waitFor();
    await booking.evaluate(el => el.scrollIntoView({ block: "center" }));
    assert.match(await booking.getAttribute("title"), /10:00.*11:00.*讀書/);
  }
  await page.evaluate(() => document.fonts.ready);
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const boundaries = [360, 520, 550, 880, 900, 932, 933, 945, 974, 1179, 1180, 1280, 1310, 1920];
  for (const width of new Set([...boundaries, ...boundaries.map(w => total - w), ...sample(360, 1920, 32)])) {
    const divider = await page.locator(".split-divider").boundingBox();
    await page.mouse.move(divider.x + divider.width / 2, 300);
    await page.mouse.down();
    await page.mouse.move(width + divider.width / 2, 300);
    await page.mouse.up();
    await settle();
    if (width === 360 || width === 1920) {
      assert.equal(await page.getByRole("button", { name: /10:00.*11:00.*讀書/ }).count(), 2);
    }
    const metrics = await page.locator(".tasks-page").evaluateAll(pages => pages.map(tasks => {
      const title = tasks.querySelector(".day-block-title");
      const visible = window.__audit.visibleRect(title);
      return { width: tasks.clientWidth, title: title.clientWidth,
        readable: window.__audit.isShown(title) && title.textContent === "讀書" && title.scrollWidth <= title.clientWidth && visible
          && visible.width + 1 >= title.clientWidth && visible.height + 1 >= title.clientHeight };
    }));
    console.log("split", width, JSON.stringify(metrics));
    if (process.env.SHOTS && boundaries.includes(width)) await page.screenshot({ path: `${process.env.SHOTS}-${width}.png` });
    assert.deepEqual(metrics.map(m => m.width), [width, total - width]);
    assert.deepEqual(await paneRule.run(page, { checkWeek: true }), []);
    assert(metrics.every(m => m.readable && m.title > 24));
  }

  // Phone viewports use a single calendar with their own navigation.
  for (const width of new Set([320, 359, ...sample(320, 359, 6)])) {
    await page.setViewportSize({ width, height: 900 });
    if (width === 320) {
      await page.locator("#cal-tab-calendar").click();
      await page.locator(".cal-spans [data-value=week]").click();
    }
    await page.locator(".tg-day-name").first().waitFor();
    await settle();
    console.log("phone", width);
    assert.equal(await page.locator(".split-pane").count(), 0);
    assert.equal(await page.locator(".tg-day-name:visible").count(), 7);
    assert.equal(await page.locator(".cal-nav button:visible").count(), 8); // ‹ date › 回到今天 天 週 月 filter
    assert.equal(await page.locator(".cal-spans [role=radio]:visible").count(), 3);
    assert(await page.locator(".tasks-page, .tg").evaluateAll(els => els.length === 2 && els.every(el => el.scrollWidth <= el.clientWidth)));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  site.close();
}
