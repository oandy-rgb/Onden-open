#!/usr/bin/env node
// The 日程 page's calendar, in the browser app (a real engine): the time grid, 待辦, the week and the month.
//   node e2e/browser-app/tasksCalendar.mjs [desktop|tablet|phone] [--dir dist-browser] [--shots <dir>]
// desktop: Chromium 1440×900 with a mouse — carry a 待辦 row onto tomorrow 14:00 of the week (the task is drawn
//   where it would land, no card beside the pointer), move a planned block to another day and hour, drop a row on a day of the month.
// tablet: Chromium emulating a Galaxy Tab S4 held sideways (touch) — hold a 待辦 row, then carry it onto an hour.
// phone: Chromium emulating a Pixel 5 at 390×844 (touch) — 行事曆｜日記, the menu 天／週／月, the filter, the 待辦 panel (one line, half, full; Esc down
//   a height at a time; a row dropped onto 18:00; picking one up at full), a swipe to the next week, the narrow week
//   (counts, a drop plans the day only), turned sideways (wide week). Emulation, not a device: real fingers, inertia and Samsung Internet are not covered.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { serve } from "./serve.mjs";
import { closeFilter, filterSheet, openFilter, otherDay, showSpan, shownSpan, spanButton } from "./helpers/schedulePhone.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const mode = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "desktop";
const flag = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const root = resolve(here, "../..", flag("--dir", "dist-browser"));
const shots = flag("--shots", null);
if (shots) mkdirSync(shots, { recursive: true });
const device = {
  desktop: { ...playwright.devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
  tablet: playwright.devices["Galaxy Tab S4 landscape"],
  phone: { ...playwright.devices["Pixel 5"], viewport: { width: 390, height: 844 } },
}[mode];
const site = await serve(root);
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...device, locale: "zh-TW", timezoneId: "Asia/Taipei", deviceScaleFactor: shots ? 2 : device.deviceScaleFactor });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
const shot = (name) => (shots ? page.screenshot({ path: join(shots, `${mode}-${name}.png`) }) : Promise.resolve());
const welcome = () => page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });

try {
  await page.goto(site.base);
  await welcome();
  const { today, tomorrow } = await page.evaluate(() => {
    const day = (offset) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" }).format(new Date(Date.now() + offset * 86_400_000));
    return { today: day(0), tomorrow: day(1) };
  });
  // One note with four task lines: planned today 10:00–11:00, today with no time, due tomorrow, any time.
  const ids = await page.evaluate(async ({ today, tomorrow }) => {
    await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "行事曆測試", markdown: "- [ ] 讀第 8 章 {task}\n- [ ] 買洗衣精 {task}\n- [ ] 作業 3 {task}\n- [ ] 練習題 {task}" }) });
    const boot = await (await fetch("/api/bootstrap")).json();
    const id = (title) => boot.tasks.find((row) => row.title.includes(title)).id;
    const patch = (taskId, body) => fetch(`/api/tasks/${taskId}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const out = { read: id("讀第 8 章"), soap: id("買洗衣精"), hw: id("作業 3"), drill: id("練習題") };
    await patch(out.read, { when_date: today, time: "10:00", until: "11:00" });
    await patch(out.soap, { when_date: today });
    await patch(out.hw, { when_date: null, deadline: tomorrow });
    await patch(out.drill, { when_date: null });
    return out;
  }, { today, tomorrow });
  for (let i = 0; i < 60; i++) {
    const state = await page.evaluate(async () => (await fetch("/api/browser-app/state")).json());
    if (!state.unsaved && state.lastSavedAt !== null) break;
    await page.waitForTimeout(400);
  }
  await page.goto(site.base);
  await welcome();
  const tasksEntry = page.getByRole("button", { name: "日程", exact: true }).or(page.getByRole("link", { name: "日程", exact: true }));
  await (mode === "desktop" ? tasksEntry.first() : tasksEntry.last()).click({ timeout: 20_000 });
  const grid = page.getByTestId("day-timeline");
  await grid.waitFor({ timeout: 30_000 });
  const taskOf = (id) => page.evaluate(async (taskId) => (await (await fetch("/api/bootstrap")).json()).tasks.find((row) => row.id === taskId), id);
  const becomes = async (id, test) => { for (let i = 0; i < 75; i++) { const row = await taskOf(id); if (test(row)) return row; await page.waitForTimeout(200); } return taskOf(id); };
  const column = (date) => page.locator(`[data-grid-day="${date}"]`);
  const hourPx = 48;
  // The trial space has more 隨時 tasks than a group shows at first: open them all.
  const seeAll = async () => { const folded = page.locator(".cal-todo .tk-group-all[aria-expanded=false]"); while (await folded.count()) await folded.first().click(); };
  // The y of a clock time in a column (the column's top is 00:00).
  const yAt = async (date, hour) => (await column(date).boundingBox()).y + hour * hourPx;

  // Tasks whose deadline is today, for the checks of the list above the hours.
  const addDue = (titles) => page.evaluate(async (titles) => {
    const date = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" }).format(new Date()); // the page's day now: a run may cross midnight
    for (const title of titles) await fetch("/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, deadline: date }) });
  }, titles);

  // Common: the grid opens on now, with no folded stretch, and the red line.
  // The grid is drawn before the tasks are read: wait for the planned one.
  await page.locator(".day-block", { hasText: "讀第 8 章" }).waitFor({ timeout: 30_000 }).catch(() => {});
  check("no folded empty stretch: every hour has its line", (await page.locator(".day-hour").count()) === 25);
  check("the red line at now", (await page.getByRole("separator", { name: "現在" }).count()) === 1);
  check("a planned task is a block on the grid", (await page.locator(".day-block", { hasText: "讀第 8 章" }).count()) === 1);
  check("「這天要做」 counts today's task with no time", /這天要做 1/.test(await grid.innerText()));
  await shot("0-day");

  if (mode === "desktop") {
    check("left column: the month and 待辦", (await page.getByRole("complementary", { name: "月曆與待辦" }).count()) === 1);
    await page.getByRole("radio", { name: "週", exact: true }).click();
    await page.waitForTimeout(300);
    const days = await page.locator("[data-grid-day]").count();
    check("週 is the same grid with 7 columns", days === 7, `${days}`);
    // 到期 above the hours: in a week's narrow column an icon marks it on the title's line, and the focus ring is drawn inside (the list clips).
    const long = "交範例作業第一章心得報告";
    await addDue([long]);
    await page.setViewportSize({ width: 1204, height: 800 });
    const due = page.locator(".tg-due-item", { hasText: long });
    await due.waitFor({ timeout: 30_000 }).catch(() => {});
    if ((await due.count()) > 0) {
      await page.waitForTimeout(500);
      const line = await due.evaluate((item) => {
        const mark = item.querySelector(".tg-due-mark").getBoundingClientRect(), title = item.querySelector(".tg-due-title").getBoundingClientRect();
        return { sameLine: title.left >= mark.right - 1 && title.top < mark.bottom && mark.top < title.bottom, titleWidth: Math.round(title.width), name: item.querySelector(".tg-due-mark").getAttribute("aria-label") };
      });
      check("週: an icon named 到期 sits on the title's line, the title is at least 54px", line.sameLine && line.titleWidth >= 54 && line.name === "到期", JSON.stringify(line));
      await page.keyboard.press("Tab");
      await due.focus();
      const ring = await due.evaluate((item) => { const style = getComputedStyle(item); return { style: style.outlineStyle, offset: style.outlineOffset }; });
      check("a focused 到期 item has its ring inside (not cut by the list)", ring.style !== "none" && parseFloat(ring.offset) < 0, JSON.stringify(ring));
      await due.blur();
    } else check("週: the due task is above the hours", false);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(500);
    const nextDay = (await column(tomorrow).count()) > 0 ? tomorrow : today;
    // Carry 練習題 from 待辦 onto 14:00 of that day, with the mouse.
    await seeAll();
    const row = page.locator(".cal-todo .tk-row", { hasText: "練習題" });
    await row.scrollIntoViewIfNeeded();
    await column(nextDay).evaluate((el) => el.closest(".tg").scrollTo({ top: 12 * 48 }));
    const r = await row.boundingBox();
    const c = await column(nextDay).boundingBox();
    const y14 = await yAt(nextDay, 14) + 6;
    await page.mouse.move(r.x + 20, r.y + r.height / 2);
    await page.mouse.down();
    await page.mouse.move(r.x + 60, r.y + r.height / 2, { steps: 4 });
    await page.mouse.move(c.x + c.width / 2, y14, { steps: 10 });
    // A held drag keeps firing dragover in a real browser; here one is sent only per move, and the last step's can be lost.
    await page.mouse.move(c.x + c.width / 2, y14);
    await page.waitForTimeout(150);
    const landing = await page.locator(".day-block-slot--landing").innerText().catch(() => "");
    const tag = await page.getByTestId("drag-tag").count();
    check("while carried over the grid, the task is drawn where it would land (title, 14:00–14:30), no card beside the pointer", /練習題/.test(landing) && /14:00–14:30/.test(landing) && tag === 0, landing.replace(/\s+/g, " "));
    await shot("1-carry");
    await page.mouse.up();
    const drill = await becomes(ids.drill, (t) => t.time === "14:00");
    check("let go on the week at 14:00: planned for that day, 14:00–14:30", drill.when_date?.slice(0, 10) === nextDay && drill.time === "14:00" && drill.until === "14:30", `${drill.when_date} ${drill.time}–${drill.until}`);

    // Move the planned block (讀第 8 章, today 10:00–11:00) to another column at 15:00.
    const other = nextDay === today ? (await page.locator("[data-grid-day]").nth(0).getAttribute("data-grid-day")) : nextDay;
    const block = page.locator(".day-block", { hasText: "讀第 8 章" });
    await column(today).evaluate((el) => el.closest(".tg").scrollTo({ top: 8 * 48 }));
    const b = await block.boundingBox();
    const o = await column(other).boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + 8);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + 30, { steps: 3 });
    await page.mouse.move(o.x + o.width / 2, b.y + 8 + 5 * hourPx, { steps: 10 });
    await shot("2-move-block");
    await page.mouse.up();
    const read = await becomes(ids.read, (t) => t.time === "15:00");
    check("a planned block carried to another day, 5 hours down: that day, 15:00–16:00", read.when_date?.slice(0, 10) === other && read.time === "15:00" && read.until === "16:00", `${read.when_date} ${read.time}–${read.until}`);

    // A drag swallows the click that trails it for half a second (lib/touchHold swallowNextClick); a person's next click comes later.
    await page.waitForTimeout(700);
    // 月: what is due is written in its cell; a row dropped on a day plans it for that day.
    await page.getByRole("radio", { name: "月", exact: true }).click();
    await page.waitForTimeout(300);
    const cell = page.locator(`.month-board [data-day="${tomorrow}"]`);
    check("月: tomorrow's cell says 作業 3 is due", /作業 3/.test(await cell.innerText()));
    await shot("3-month");
    // The top bar's two buttons fold the page's own columns; 「新增任務」 stays, and it is remembered.
    const cell0 = await page.locator(".cal-main").boundingBox();
    const leftCell = page.getByRole("button", { name: "月曆與篩選", exact: true });
    const rightCell = page.getByRole("button", { name: "側邊面板", exact: true });
    await leftCell.click();
    await rightCell.click();
    const folded = await page.locator(".cal-main").boundingBox();
    check("the top bar folds both columns: the calendar takes the width, 「新增任務」 stays",
      (await page.locator(".cal-side, .cal-aside").count()) === 0 && folded.width > cell0.width + 400 && (await page.locator(".cal-head").getByRole("button", { name: "新增任務" }).count()) === 1,
      `${Math.round(cell0.width)} → ${Math.round(folded.width)}`);
    await shot("4-folded");
    await page.keyboard.press("Control+.");
    check("the side panel's shortcut unfolds it", (await page.locator(".cal-aside").count()) === 1);
    await leftCell.click();
    check("the left column comes back", (await page.locator(".cal-side").count()) === 1);
    const soap = page.locator(".cal-todo .tk-row", { hasText: "作業 3" });
    const s = await soap.boundingBox();
    const m = await cell.boundingBox();
    await page.mouse.move(s.x + 20, s.y + s.height / 2);
    await page.mouse.down();
    await page.mouse.move(s.x + 60, s.y + s.height / 2, { steps: 4 });
    await page.mouse.move(m.x + m.width / 2, m.y + m.height / 2, { steps: 10 });
    await page.mouse.up();
    const hw = await becomes(ids.hw, (t) => !!t.when_date);
    check("let go on a day of the month: planned for that day, no time", hw.when_date?.slice(0, 10) === tomorrow && !hw.time, `${hw.when_date} ${hw.time}`);

    // The tasks due today, above one day's hours.
    await addDue(["到期一", "到期二", "到期三", "到期四"]);
    await page.getByRole("button", { name: "今天", exact: true }).click();
    await page.getByRole("radio", { name: "一天", exact: true }).click();
    const list = page.locator(".tg-due-list");
    await list.locator(".tg-due-item").nth(4).waitFor({ timeout: 30_000 });
    // Many deadlines scroll in their own list; the hours stay where they are.
    const scroll = await list.evaluate((el) => {
      const grid = el.closest(".tg");
      const before = grid.scrollTop;
      el.scrollTop = el.scrollHeight;
      const last = el.querySelector("li:last-child").getBoundingClientRect(), box = el.getBoundingClientRect();
      return { height: box.height, more: el.scrollHeight - el.clientHeight, moved: el.scrollTop, lastShown: last.bottom <= box.bottom + 0.5, gridStill: grid.scrollTop === before };
    });
    check("five due tasks: the list is two rows high and scrolls to the last by itself", scroll.height <= 89 && scroll.more > 0 && scroll.moved > 0 && scroll.lastShown && scroll.gridStill, JSON.stringify(scroll));
  } else {
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    /** Hold `from` (past the lift), then carry it to (x, y) and let go. */
    const holdCarry = async (from, x, y, beforeLetGo = async () => {}) => {
      const f = await from.boundingBox();
      const fx = f.x + Math.min(40, f.width / 3), fy = f.y + f.height / 2;
      await touch("touchStart", fx, fy);
      await page.waitForTimeout(450);
      for (let i = 1; i <= 10; i++) await touch("touchMove", fx + ((x - fx) * i) / 10, fy + ((y - fy) * i) / 10);
      await page.waitForTimeout(100);
      await beforeLetGo();
      await touch("touchEnd", x, y);
    };
    if (mode === "tablet") {
      check("a tablet held sideways has the left column (month and 待辦)", (await page.getByRole("complementary", { name: "月曆與待辦" }).count()) === 1);
      await seeAll();
      const row = page.locator(".cal-todo .tk-row", { hasText: "練習題" });
      await row.scrollIntoViewIfNeeded();
      await grid.evaluate((el) => el.scrollTo({ top: 12 * 48 }));
      const c = await column(today).boundingBox();
      let landing = "";
      await holdCarry(row, c.x + c.width / 2, await yAt(today, 14) + 6, async () => { landing = await page.locator(".day-block-slot--landing").innerText().catch(() => ""); await shot("1-carry"); });
      check("held and carried: the task is drawn at 14:00", /練習題/.test(landing) && /14:00–14:30/.test(landing), landing.replace(/\s+/g, " "));
      const drill = await becomes(ids.drill, (t) => t.time === "14:00");
      check("held and carried onto 14:00: planned today 14:00–14:30", drill.when_date?.slice(0, 10) === today && drill.time === "14:00", `${drill.when_date} ${drill.time}`);
      // A swipe over a row (moved before the hold) scrolls; it must not plan anything.
      const soap = page.locator(".cal-todo .tk-row", { hasText: "作業 3" });
      const s = await soap.boundingBox();
      await touch("touchStart", s.x + 40, s.y + s.height / 2);
      for (let i = 1; i <= 6; i++) await touch("touchMove", s.x + 40, s.y + s.height / 2 - i * 15);
      await touch("touchEnd", s.x + 40, s.y + s.height / 2 - 90);
      await page.waitForTimeout(800);
      check("a swipe over a 待辦 row plans nothing", !(await taskOf(ids.hw)).when_date);

      // The box to tick is 18px: on the grid a finger's larger area would lie over the block, the grip and the next
      // half hour's box, so it is only the list rows that answer 44px around it.
      const [first, second] = await page.evaluate(async (date) => {
        await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ title: "相鄰任務", markdown: "- [ ] 早上第一件 {task}\n- [ ] 早上第二件 {task}\n- [ ] 今天另一件 {task}" }) });
        const boot = await (await fetch("/api/bootstrap")).json();
        const ids = ["早上第一件", "早上第二件"].map((title) => boot.tasks.find((row) => row.title.includes(title)).id);
        for (const [i, [time, until]] of [["08:00", "08:30"], ["08:30", "09:00"]].entries())
          await fetch(`/api/tasks/${ids[i]}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ when_date: date, time, until }) });
        // A second row in 「這天要做」: neighbouring rows must not reach into each other.
        const other = boot.tasks.find((row) => row.title.includes("今天另一件")).id;
        await fetch(`/api/tasks/${other}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ when_date: date }) });
        return ids;
      }, today);
      await grid.evaluate((el) => el.scrollTo({ top: 7 * 48 }));
      // Both boxes must be on the grid before the tap, or the second one cannot be hit by mistake.
      const box = page.locator(".day-lanes .day-block-check[aria-label*=早上第一件]");
      await box.waitFor({ timeout: 30_000 });
      await page.locator(".day-lanes .day-block-check[aria-label*=早上第二件]").waitFor({ timeout: 30_000 });
      await page.waitForTimeout(500);
      const at = await box.boundingBox();
      await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2 + 5);
      await page.waitForTimeout(1500);
      const [a, b2] = [await taskOf(first), await taskOf(second)];
      check("a tap just under the 08:00 box does not tick the 08:30 task", !b2.completed_at && b2.status !== "done", `08:00 ${a.status} 08:30 ${b2.status}`);

      // 「這天要做」: the list row's box answers 44px around it, and the title beside it still answers as the title.
      const count = page.locator(".tg-todo-count[aria-expanded=false]");
      if (await count.count()) await count.first().click();
      await grid.evaluate((el) => el.scrollTo({ top: 0 }));
      await page.locator(".tg-todo").nth(1).waitFor({ timeout: 30_000 });
      await grid.evaluate((el) => el.scrollTo({ top: 0 }));
      const reach = await page.locator(".tg-todo .day-block-check").evaluateAll((els) => els.map((el) => {
        const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
        const open = el.parentElement.querySelector(".tg-todo-open").getBoundingClientRect();
        const is = (px, py) => document.elementFromPoint(px, py) === el;
        return { missed: [[-21, 0], [21, 0], [0, -21], [0, 21]].filter(([dx, dy]) => !is(x + dx, y + dy)), onTitle: is(open.x + 1, y) };
      }));
      check("「這天要做」: each box is 44px to a finger and leaves the title alone", reach.length === 2 && reach.every((row) => row.missed.length === 0 && !row.onTitle), JSON.stringify(reach));
      await shot("2-list-and-grid");
    } else {
      check("a phone has the tabs 行事曆 and 日記", (await page.getByRole("tab").allInnerTexts()).join("｜") === "行事曆｜日記");
      check("it starts on 天", (await shownSpan(page)) === "天");
      // The row's controls: one line, none over another, each a full target; 天 has its week row instead of ‹ ›.
      // 「回到今天」 going on and off must not move what a finger aims at.
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const [span, count, away] of [["天", 3, () => otherDay(page)], ["週", 5, () => page.getByRole("button", { name: "下一週" }).click()]]) {
          await showSpan(page, span);
          await away();
          await page.waitForTimeout(300);
          const controls = () => page.locator(".cal-nav button").evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: r.x, right: r.right, y: r.y, w: r.width, h: r.height }; }));
          const boxes = await controls();
          check(`at ${width} ${span}: the row is one line of ${count} full targets`, boxes.length === count && boxes.every((r, i) => r.w >= 43.5 && r.h >= 43.5 && Math.abs(r.y + r.h / 2 - (boxes[0].y + boxes[0].h / 2)) < 2 && r.x >= -0.5 && r.right <= width + 0.5 && (i === 0 || r.x >= boxes[i - 1].right - 0.5)), JSON.stringify(boxes.map((r) => [Math.round(r.x), Math.round(r.w), Math.round(r.h)])));
          const places = (all) => all.map((r) => Math.round(r.x)).join();
          await page.getByRole("button", { name: "回到今天" }).click();
          const home = places(await controls());
          check(`at ${width} ${span}: the row's controls stand still, on today and away`, places(boxes) === home, `another day ${places(boxes)} / today ${home}`);
        }
      }
      await showSpan(page, "天");
      await otherDay(page);
      await page.getByRole("button", { name: "回到今天" }).click();
      const home = page.getByRole("button", { name: "回到今天" });
      const off = async () => (await home.getAttribute("aria-disabled")) === "true";
      const look = await home.evaluate((el) => Number(getComputedStyle(el).opacity));
      check("on today, 「回到今天」 keeps its place, not drawn and announced as off", (await off()) && look === 0, `opacity ${look}`);
      // A tap on it does nothing.
      const shownToday = await page.locator(".cal-nav-label").innerText();
      const homeAt = await home.boundingBox();
      await page.touchscreen.tap(homeAt.x + homeAt.width / 2, homeAt.y + homeAt.height / 2);
      await page.waitForTimeout(300);
      check("tapped while off, nothing changes", (await page.locator(".cal-nav-label").innerText()) === shownToday);
      // Pressed with the keyboard it turns off under the focus, which stays where it is.
      await otherDay(page);
      await home.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      check("pressed by keyboard it turns off and keeps the focus", (await off()) && (await home.evaluate((el) => el === document.activeElement)));
      // › tapped twice on the very spot it had on today goes two on: nothing slides under the finger.
      // And the date is never cut, on today or away, however many digits it has.
      const label = () => page.locator(".cal-nav-label").innerText();
      const cut = () => page.locator(".cal-date").evaluate((button) => {
        const room = button.getBoundingClientRect();
        return [...button.querySelectorAll(".cal-nav-label")].filter((span) => {
          const range = document.createRange(); range.selectNodeContents(span);
          const text = range.getBoundingClientRect();
          return span.scrollWidth > span.clientWidth || text.left < room.left - 0.5 || text.right > room.right + 0.5;
        }).map((span) => `${span.textContent} in ${Math.round(room.width)}`);
      });
      const goHome = async () => { if (!(await off())) await home.click(); };
      for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 844 });
        await showSpan(page, "天");
        await goHome();
        const days = await cut();
        for (const day of await page.locator(".cal-week-day").all()) { await day.click(); days.push(...await cut()); }
        check(`at ${width} 天: the date is never cut`, days.length === 0, days.join("; "));
        await goHome();
        for (const [span, next] of [["週", "下一週"], ["月", "下個月"]]) {
          await showSpan(page, span);
          await goHome();
          const cuts = await cut();
          const forward = page.getByRole("button", { name: next });
          await forward.click(); await forward.click();
          const twoOn = await label();
          await goHome();
          await page.waitForTimeout(300);
          const spot = await forward.boundingBox();
          for (let tap = 0; tap < 2; tap++) { await page.touchscreen.tap(spot.x + spot.width / 2, spot.y + spot.height / 2); await page.waitForTimeout(400); }
          const got = await label();
          check(`at ${width} ${span}: two taps on › where it stood on today go two on`, got === twoOn, `${got.replace("\n", " ")}, want ${twoOn.replace("\n", " ")}`);
          // A year of weeks, or of months, covers every length a date can have.
          for (let i = 0; i < (span === "週" ? 52 : 12); i++) { await forward.click(); cuts.push(...await cut()); }
          check(`at ${width} ${span}: the date is never cut`, cuts.length === 0, [...new Set(cuts)].slice(0, 6).join("; "));
          await goHome();
        }
      }
      await showSpan(page, "天");
      const tickTasks = async () => { await openFilter(page); await filterSheet(page).getByRole("checkbox", { name: "任務" }).click(); await closeFilter(page); };
      await tickTasks();
      check("the filter takes tasks off the grid", (await page.locator(".day-block", { hasText: "讀第 8 章" }).count()) === 0);
      await tickTasks();
      check("ticked again, they are back", (await page.locator(".day-block", { hasText: "讀第 8 章" }).count()) === 1);
      // Narrowed to one space, the page says so under its head, on both tabs, and one tap ends it.
      const onlyLine = page.locator(".space-filter-note");
      const tickShared = async () => { await openFilter(page); await filterSheet(page).getByRole("checkbox", { name: "所有成員" }).click(); await closeFilter(page); };
      await tickShared();
      for (const name of ["行事曆", "日記"]) {
        await page.getByRole("tab", { name }).click();
        const head = await page.locator(".phone-page-head").boundingBox();
        const said = await onlyLine.boundingBox();
        const dates = await page.locator(".cal-nav").boundingBox();
        check(`${name}: 「只看：…」 is under the page's head, over the date`, head.y <= 1 && said.y >= head.y + head.height && said.y + said.height <= dates.y + 1, `head ${head.y}+${head.height}, line ${said.y}+${said.height}, date ${dates.y}`);
      }
      await page.getByRole("tab", { name: "行事曆" }).click();
      await onlyLine.getByRole("button").click();
      check("one tap shows every space again", (await onlyLine.count()) === 0);
      check("the old tabs are gone", (await page.getByRole("tab", { name: /接下來|隨時|某天/ }).count()) === 0);
      const dock = page.locator(".cal-todo-dock");
      const height = () => dock.getAttribute("data-height");
      const box = (locator) => locator.boundingBox();
      // Heights change with a short transition: measure once it has settled.
      const settle = () => page.waitForTimeout(500);
      await settle();
      const bar = { dock: await box(dock), grid: await box(grid), plus: await box(page.locator(".mobile-nav-capture")) };
      check("待辦 is one line above the bottom bar", (await height()) === "bar" && bar.dock.height < 80, `${await height()} ${bar.dock.height}`);
      check("the time grid has the rest of the page, ending where the line starts", bar.grid.height > 540 && bar.grid.y + bar.grid.height <= bar.dock.y + 1, `grid ${bar.grid.height}`);
      const line = await box(page.locator(".cal-todo-bar"));
      check("＋ does not cover the line", line.y + line.height <= bar.plus.y + 1, `${line.y + line.height} ${bar.plus.y}`);
      await page.locator(".cal-todo-bar").click();
      await settle();
      const half = await box(dock);
      check("tapped: about half the screen", (await height()) === "half" && half.height > 380 && half.height < 440, `${half.height}`);
      // A finger scrolling the list leaves the height alone.
      const list = dock.locator(".cal-todo");
      await seeAll();
      const l = await box(list);
      for (const [from, to] of [[l.y + l.height - 20, l.y + 20], [l.y + 20, l.y + l.height - 20]]) {
        await touch("touchStart", l.x + 200, from);
        for (let i = 1; i <= 6; i++) await touch("touchMove", l.x + 200, from + ((to - from) * i) / 6);
        await touch("touchEnd", l.x + 200, to);
        await page.waitForTimeout(400);
      }
      check("scrolling the list does not change the height", (await height()) === "half", await height());
      // Carry 練習題 onto 18:00 of the grid behind.
      await page.waitForTimeout(700);
      const drillRow = page.locator(".cal-todo .tk-row", { hasText: "練習題" });
      await drillRow.scrollIntoViewIfNeeded();
      await grid.evaluate((el) => el.scrollTo({ top: 16.5 * 48 }));
      const shown = await grid.locator("[data-grid-day]").first().getAttribute("data-grid-day"); // today, even past midnight
      const col = await box(column(shown));
      await holdCarry(drillRow, col.x + col.width / 2, await yAt(shown, 18) + 6);
      const planned = await becomes(ids.drill, (t) => t.time === "18:00");
      check("at half, a row carried onto 18:00 is planned there", planned.when_date?.slice(0, 10) === shown && planned.time === "18:00", `${planned.when_date} ${planned.time}`);
      await page.waitForTimeout(700);
      await dock.getByRole("button", { name: "全螢幕" }).click();
      await settle();
      check("the header button opens it full", (await height()) === "full", await height());
      await seeAll();
      // Nothing in the list is drawn below its own box: the box ends above the ＋.
      const end = await box(list);
      const plus = await box(page.locator(".mobile-nav-capture"));
      check("＋ does not cover the list, down to its last row", end.y + end.height <= plus.y + 1, `${end.y + end.height} ${plus.y}`);
      await page.keyboard.press("Escape");
      await settle();
      const afterOne = await height();
      await page.keyboard.press("Escape");
      await settle();
      check("Esc goes down one height at a time", afterOne === "half" && (await height()) === "bar", `${afterOne} → ${await height()}`);
      await page.locator(".cal-todo-bar").click();
      await dock.getByRole("button", { name: "全螢幕" }).click();
      await settle();
      // Picking a row up at full lowers the panel, so there is a calendar to drop on.
      const picked = dock.locator(".tk-row").first();
      await list.evaluate((el) => el.scrollTo({ top: 0 }));
      const pb = await box(picked);
      await touch("touchStart", pb.x + 100, pb.y + 16);
      await page.waitForTimeout(450);
      await settle();
      check("a row picked up at full lowers it to half", (await height()) === "half", await height());
      await touch("touchEnd", pb.x + 100, pb.y + 16);
      await page.waitForTimeout(700);
      await showSpan(page, "週");
      await page.waitForTimeout(300);
      // A flick across the week: the next one, and back.
      const title = () => page.locator(".cal-nav-label").innerText();
      const flick = async (from, to) => {
        const b = await grid.boundingBox();
        const y = b.y + b.height / 2;
        await touch("touchStart", from, y);
        for (let i = 1; i <= 6; i++) await touch("touchMove", from + ((to - from) * i) / 6, y);
        await touch("touchEnd", to, y);
        await page.waitForTimeout(400);
      };
      const thisWeek = await title();
      await flick(300, 80);
      const nextWeek = await title();
      await flick(80, 300);
      check("a swipe on the week goes to the next one and back", nextWeek !== thisWeek && (await title()) === thisWeek, `${thisWeek} → ${nextWeek}`);
      check("held upright, the week is narrow: counts only", (await page.locator(".tg.is-narrow").count()) === 1 && /要做/.test(await page.locator(".tg-head").innerText()));
      await shot("1-week-upright");
      const nextDay = (await column(tomorrow).count()) > 0 ? tomorrow : today;
      await seeAll();
      const row = page.locator(".cal-todo .tk-row", { hasText: "作業 3" });
      await row.scrollIntoViewIfNeeded();
      const c = await column(nextDay).boundingBox();
      const g = await grid.boundingBox();
      let tag = "";
      await holdCarry(row, c.x + c.width / 2, g.y + g.height * 0.6, async () => { tag = await page.getByTestId("drag-tag").innerText().catch(() => ""); await shot("1b-carry-upright"); });
      check("on a narrow column the card says the day only", (nextDay.slice(0, 4) === today.slice(0, 4) ? /作業 3 · \d+\/\d+$/ : /作業 3 · \d{4}\/\d+\/\d+$/).test(tag.trim()), tag);
      const hw = await becomes(ids.hw, (t) => !!t.when_date);
      check("let go on a narrow column: planned for that day, no time", hw.when_date?.slice(0, 10) === nextDay && !hw.time, `${hw.when_date} ${hw.time}`);
      // The click that trails a lifted finger is swallowed for a moment (lib/touchHold): a person's next tap comes later.
      await page.waitForTimeout(700);
      await showSpan(page, "月");
      await page.waitForTimeout(300);
      await shot("2-month");
      await page.locator(`.month-board [data-day="${tomorrow}"]`).click();
      check("a day of the month is shown as 天, still under 行事曆", (await shownSpan(page)) === "天" && (await page.getByRole("tab", { name: "行事曆", selected: true }).count()) === 1);
      await showSpan(page, "週");
      await page.setViewportSize({ width: 851, height: 393 });
      await page.waitForTimeout(400);
      check("turned sideways, the week has hours to drop on (not narrow)", (await page.locator(".tg.is-narrow").count()) === 0 && (await page.locator("[data-grid-day]").count()) === 7);
      // Sideways only the dates stick: 到期, all-day and 這天要做 scroll away with the hours, so the hours keep the box.
      // Measured by what a finger would hit: from the top of the box down, the first point that lands on a day's hours.
      const sideways = await grid.evaluate((box) => {
        const out = [];
        for (const top of [0, 300, box.scrollHeight]) {
          box.scrollTop = top;
          const outer = box.getBoundingClientRect(), x = box.querySelector("[data-grid-day]").getBoundingClientRect();
          let y = outer.top;
          while (y < outer.bottom && !document.elementFromPoint(x.left + x.width / 2, y)?.closest("[data-grid-day]")) y += 2;
          out.push(Math.round(outer.bottom - y));
        }
        return { hoursSeen: out, holds: !!box.querySelector(".tg-due-list") };
      });
      check("turned sideways and scrolled, only the dates stick: the hours keep the box", sideways.holds && sideways.hoursSeen[0] > 0 && sideways.hoursSeen.slice(1).every((px) => px > 100), JSON.stringify(sideways));
      // Opened sideways, the week shows as much above now as where the whole bar sticks (120px, less just after
      // midnight): what a day holds above its hours is scrolled past, not counted as part of the 120.
      await page.getByRole("button", { name: "下一週" }).click();
      // Back to today's week, not to the one left: on a Sunday that one is next week (it holds tomorrow) and has no line at now.
      await page.getByRole("button", { name: "回到今天" }).click();
      await page.waitForTimeout(800);
      const opened = await grid.evaluate((box) => {
        const dates = box.querySelector(".tg-head-dates").getBoundingClientRect(), body = box.querySelector(".tg-body");
        const now = box.querySelector('[role="separator"]').getBoundingClientRect(), top = body.getBoundingClientRect().top;
        return { above: Math.round(now.top - dates.bottom), want: Math.round(Math.min(now.top - top, 120) + parseFloat(getComputedStyle(body).marginTop)), atEnd: box.scrollTop + box.clientHeight >= box.scrollHeight - 1 };
      });
      check("turned sideways, the week opens with now where it would be under a bar that sticks", opened.atEnd ? opened.above >= opened.want - 8 : Math.abs(opened.above - opened.want) <= 8, JSON.stringify(opened));
      const edge = await page.locator(".cal-nav").evaluate((nav) => Math.round(nav.querySelector("button").getBoundingClientRect().left - nav.parentElement.getBoundingClientRect().left));
      check("turned sideways, the date is not pushed into the screen's edge", edge >= 0, `${edge}px inside the panel`);
      await shot("3-week-sideways");
    }
  }
  check("no script errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  check(`run to the end (${String(error.message).split("\n").slice(0, 8).join(" / ")})`, false);
  await page.screenshot({ path: join(shots ?? here, `failed-tasks-calendar-${mode}.png`) }).catch(() => {});
}
await browser.close();
site.close();
console.log(`\n${mode}: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
