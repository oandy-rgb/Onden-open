// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/inkToolbarPhone.mjs [--dir <dist>] [--shots <dir>]
// The pen toolbar of a handwriting note (its content tab and its 「手寫」 tab), of a note's PDF pages and of an older PDF
// note, on a phone (360×800, 360×640, 390×844) and on a phone on its side (844×390), at the standard and the largest text
// size. Each tool in the bar is pressed by a finger or by a pen; after it the chosen button is wholly in view, no button
// is cut off and each is at least 44×44; switching tools moves nothing. Upright the bar is two rows: the drawing tools,
// then colour, insert, undo, redo, stickers, more, enlarge; what else there is (pen presets, paste, quote, mark) is in
// 「更多」, with its icon and words, and a tool chosen there shows on 「更多」. The chosen button's colour stays clear of
// the bar's edges, and 「+ Add page」 can be reached and pressed. On a screen too short for title, page and toolbar (the
// content tab of a note or a PDF), the toolbar is in reach before and after scrolling, a finger on the title scrolls it
// away until the page has its floor, a finger on the page still draws, and the toolbar drags the title back. With the
// keyboard up, text typed low on the page (「文字」) is scrolled into view above the toolbar, not under it. --shots takes each size with the pen, with Select, with
// 「更多」 open and with a tool from it in use. The pen is CDP's mouse event with pointerType "pen": not a real stylus.
// Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";
import { makePdfPages } from "../layout-audit/seed.mjs";

const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const shots = arg("--shots");
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const NOTE = "00000000-0000-4000-8000-0000000d0f21";
const PDF = "00000000-0000-4000-8000-0000000d0f22";
const TAB = "00000000-0000-4000-8000-0000000d0f23";
const PAGES = "00000000-0000-4000-8000-0000000d0f24";

const DRAW = ["pen", "highlighter", "eraser", "shape", "hand", "text", "select"];
const ACTIONS = ["color", "insert", "復原", "重做", "貼紙", "more", "expand"];
/** Upright: the two rows each host's bar has, and what its 「更多」 holds for it. */
const HOSTS = {
  note: { node: NOTE, rows: [DRAW, ACTIONS], tucked: ["preset", "paste", "quote"] },
  tab: { node: TAB, rows: [DRAW, ACTIONS], tucked: ["preset", "paste"] },
  pages: { node: PAGES, rows: [DRAW, ACTIONS], tucked: ["preset", "paste", "quote", "mark"] },
  pdf: { node: PDF, rows: [["select", ...DRAW.slice(0, -1)], ["color", "復原", "重做", "more", "expand"]], tucked: ["preset"] },
};

/** The least of the page to be seen once the title is scrolled away, by the screen's height (short screens only). At 390
 *  the header, the view tabs and the bottom nav leave the note column about 225px: the toolbar takes its part, ~155 is left. */
const PAGE_FLOOR = { 390: 150, 640: 250 };
/** The software keyboard's height, by the window's height (upright phones). */
const KEYBOARD = { 844: 330, 640: 280 };

/** Every button of the toolbar: how much of it can be seen (all clipping ancestors and the window), and its size. */
const measure = (page) => page.evaluate(() => {
  const bar = document.querySelector(".ink-note-toolbar");
  const edge = (bar.closest(".pdf-node-bar") ?? bar).getBoundingClientRect();
  return [...bar.querySelectorAll("button")].map((el) => {
    const r = el.getBoundingClientRect();
    let left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
    // Ancestors clip, up to a fixed one (the enlarged page), which escapes what lies above it.
    for (let a = el.parentElement; a; a = getComputedStyle(a).position === "fixed" ? null : a.parentElement) {
      const s = getComputedStyle(a);
      if (s.display === "contents" || (s.overflowX === "visible" && s.overflowY === "visible")) continue;
      const c = a.getBoundingClientRect();
      left = Math.max(left, c.left); right = Math.min(right, c.right); top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
    }
    const whole = right - left >= r.width - 0.5 && bottom - top >= r.height - 0.5;
    const hit = whole && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    const fixed = el.closest(".ink-toolbar-group--history") !== null || (el.closest(".ink-toolbar-group--trailing") !== null && !el.hasAttribute("data-page-paste"));
    // The colour a chosen button shows is its box without its own (see-through) border.
    const border = parseFloat(getComputedStyle(el).borderLeftWidth);
    const inset = Math.min(r.left + border - edge.left, edge.right - r.right + border, r.top + border - edge.top, edge.bottom - r.bottom + border);
    const tool = el.getAttribute("data-ink-tool") ?? el.getAttribute("data-pdf-tool");
    const key = [["data-ink-compact-trigger", "color"], ["data-ink-insert", "insert"], ["data-pdf-more", "more"], ["data-pdf-expand", "expand"], ["data-ink-presets", "preset"], ["data-page-paste", "paste"]].find(([a]) => el.hasAttribute(a))?.[1]
      ?? tool ?? (el.getAttribute("aria-label") ?? "").split("（")[0];
    // An icon squeezed by its button's padding shows smaller than the rest.
    const icon = el.querySelector("svg:not([aria-hidden=false])")?.getBoundingClientRect().width;
    return { key, inset, icon, x: Math.round(r.x), y: Math.round(r.y), fixed, name: el.getAttribute("aria-label") ?? el.textContent, tool, pressed: el.getAttribute("aria-pressed") === "true", whole, shown: Math.max(0, Math.round(right - left)), width: r.width, height: r.height, hit };
  });
});

// The PDF's own tools carry their id in another attribute.
const toolButton = (id) => `.ink-note-toolbar :is([data-ink-tool="${id}"], [data-pdf-tool="${id}"])`;

const browser = await launch();
for (const [width, height] of [[360, 800], [360, 640], [390, 844], [844, 390]]) {
  const site = await startSite(arg("--dir") ?? undefined);
  const { page, context, errors } = await openApp(browser, site, { id: `${width}`, device: "Pixel 5", mobile: true, width, height }, { seed: false });
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
  }, { method, path, body });
  await call("POST", "/api/nodes", { id: NOTE, title: "手寫工具列測試", markdown: "" });
  await call("PUT", `/api/nodes/${NOTE}/attributes/ink_data`, { value: JSON.stringify({ version: 1, strokes: [{ id: "s1", color: "#15130d", size: 6, toolId: "pen", points: [[200, 160], [260, 190], [330, 170]] }], erased: {}, page: { width: 1000 } }), value_type: "text" });
  await call("POST", "/api/nodes", { id: PDF, title: "PDF 工具列測試", markdown: "" });
  await call("PUT", `/api/nodes/${PDF}/attributes/pdf_url`, { value: `data:application/pdf;base64,${makePdfPages().toString("base64")}`, value_type: "text" });
  await call("POST", "/api/nodes", { id: TAB, title: "手寫分頁測試", markdown: "" });
  const tab = await page.evaluate(async (id) => (await (await fetch(`/api/nodes/${id}/views`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ layout: "handwriting", name: "手寫" }) })).json()).id, TAB);
  // A note's PDF pages: the file uploaded and listed, as a dropped PDF makes one.
  await context.route("**/pdf.worker.min.mjs", (route) => route.fulfill({ path: new URL("../../public/pdf.worker.min.mjs", import.meta.url).pathname, contentType: "text/javascript" }));
  const file = await page.evaluate(async (base64) => {
    const form = new FormData(); form.append("file", new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], "pages.pdf", { type: "application/pdf" }));
    return (await (await fetch("/api/media", { method: "POST", body: form })).json()).url;
  }, makePdfPages().toString("base64"));
  await call("POST", "/api/nodes", { id: PAGES, title: "PDF 分頁工具列測試", markdown: "" });
  await call("PUT", `/api/nodes/${PAGES}/attributes/note_pages`, { value: JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file, from: 1, to: 1 }] }), value_type: "text" });
  const pagesTab = await page.evaluate(async (id) => (await (await fetch(`/api/nodes/${id}/views`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ layout: "handwriting", name: "手寫" }) })).json()).id, PAGES);
  await waitSaved(page);
  const cdp = await context.newCDPSession(page);
  const press = async (locator, pointer) => {
    const b = await locator.boundingBox();
    const x = b.x + b.width / 2, y = b.y + b.height / 2;
    if (pointer === "finger") await page.touchscreen.tap(x, y);
    else for (const type of ["mousePressed", "mouseReleased"]) await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, pointerType: "pen" });
    await page.waitForTimeout(350);
  };

  const more = page.locator(".ink-note-toolbar [data-pdf-more]");
  const item = (id) => page.locator(`.ui-popover [data-ink-more-item="${id}"]`);
  const openMore = async () => { await more.tap(); await page.waitForTimeout(300); };
  const closeMore = async () => { await page.keyboard.press("Escape"); await page.waitForTimeout(300); };
  for (const [host, { node, rows, tucked }] of Object.entries(HOSTS)) {
    for (const size of ["standard", "largest"]) {
      console.log(`\n== ${width}×${height} ${host} ${size}`);
      await page.goto(`${site.base}?view=notes&node=${node}&lens=editor${host === "tab" ? `&tab=${tab}` : host === "pages" ? `&tab=${pagesTab}` : ""}`);
      await page.waitForSelector(".ink-note-toolbar [data-ink-tool]", { timeout: 60_000 });
      await page.waitForSelector(host === "pdf" ? ".pdf-node-content canvas" : ".page-ink-surface", { timeout: 60_000 });
      // The browser edition's own 「本機版」 pill and the 「這次更新」 card float over corners; the real app has no such pill.
      await page.addStyleTag({ content: "[class*='trial-notice'], .device-notices--whats-new { display: none !important; }" });
      if (size === "largest") await page.evaluate(() => {
        const root = document.documentElement;
        root.style.setProperty("--onden-ui-font-size-base", "16px");
        root.style.setProperty("--onden-note-text-scale", "1.3");
        root.setAttribute("data-density", "spacious");
      });
      await page.waitForTimeout(1200);
      const ids = await page.locator(".ink-note-toolbar :is([data-ink-tool], [data-pdf-tool])").evaluateAll((els) => els.map((el) => el.getAttribute("data-ink-tool") ?? el.getAttribute("data-pdf-tool")));
      const wrong = { chosen: [], cut: new Set(), small: new Set(), unhit: new Set(), rows: new Set(), edge: new Set(), icon: new Set() };
      const upright = width <= 600;
      const places = new Set(), heights = new Set();
      for (const pointer of ["finger", "pen"]) {
        // Starting from the last tool, so the first press changes the tool too.
        for (const id of ids) {
          const button = page.locator(toolButton(id));
          if ((await measure(page)).find((b) => b.tool === id)?.whole) await press(button, pointer);
          else await button.dispatchEvent("click"); // cut off: nothing to aim at; the selected state is still measured
          if (await page.locator(".ui-popover").count()) { await page.keyboard.press("Escape"); await page.waitForTimeout(200); }
          const all = await measure(page);
          const chosen = all.find((b) => b.tool === id);
          places.add(JSON.stringify(all.filter((b) => b.fixed).map((b) => [b.name.split("（")[0], b.x, b.y])));
          heights.add(await page.evaluate(() => Math.round(document.querySelector(".ink-note-toolbar").getBoundingClientRect().height)));
          if (upright) {
            const ys = [...new Set(all.map((b) => b.y))].sort((p, q) => p - q);
            const shown = ys.map((y) => all.filter((b) => b.y === y).sort((p, q) => p.x - q.x).map((b) => b.key).join(","));
            if (shown.join(" / ") !== rows.map((r) => r.join(",")).join(" / ")) wrong.rows.add(shown.join(" / "));
            if (chosen && chosen.inset < 4) wrong.edge.add(`${id} ${Math.round(chosen.inset)}px`);
          }
          if (!chosen?.pressed || !chosen.whole || !chosen.hit) wrong.chosen.push(`${pointer}:${id} ${chosen?.pressed ? `${chosen.shown}/${Math.round(chosen.width)}px` : "not selected"}`);
          for (const b of all) {
            if (!b.whole) wrong.cut.add(`${b.name} ${b.shown}/${Math.round(b.width)}px`);
            else if (!b.hit) wrong.unhit.add(b.name);
            if (b.icon !== undefined && b.icon < 15.5) wrong.icon.add(`${b.name} ${Math.round(b.icon)}px`);
            if (b.width < 44 || b.height < 44) wrong.small.add(`${b.name} ${Math.round(b.width)}×${Math.round(b.height)}`);
          }
        }
      }
      check(ids.length >= 5 && !wrong.chosen.length, "each tool, chosen by finger and by pen, is wholly in view", wrong.chosen.join("; "));
      check(!wrong.cut.size, "no button of the toolbar is cut off or out of view", [...wrong.cut].join("; "));
      check(!wrong.unhit.size, "nothing lies over a button", [...wrong.unhit].join("; "));
      // Undo and redo are greyed out here (nothing was drawn), so their names, not their state, are compared.
      check(heights.size === 1, "switching tools keeps the toolbar's height", [...heights].join(", "));
      check(places.size === 1, "switching tools moves neither undo, redo, stickers, more nor enlarge", [...places].join(" / "));
      if (upright) {
        check(!wrong.rows.size, "upright: two rows, the drawing tools then the actions", [...wrong.rows].join(" | "));
        check(!wrong.edge.size, "the chosen button's colour stays 4px clear of the bar's edges", [...wrong.edge].join("; "));
      }
      check(!wrong.small.size, "every button is at least 44×44", [...wrong.small].join("; "));
      check(!wrong.icon.size, "every icon keeps its 16px", [...wrong.icon].join("; "));
      const m = await page.evaluate(() => {
        const bar = document.querySelector(".ink-note-toolbar").getBoundingClientRect();
        const book = (document.querySelector(".pagebook") ?? document.querySelector(".pdf-node-content")).getBoundingClientRect();
        return { bar: Math.round(bar.height), book: Math.round(book.height), buttons: document.querySelectorAll(".ink-note-toolbar button").length };
      });
      console.log(`     ${m.buttons} buttons, toolbar ${m.bar}px high, page ${m.book}px high`);
      const shoot = async (name) => {
        if (!shots || size !== "standard") return;
        for (const scheme of ["dark", "light"]) {
          await page.emulateMedia({ colorScheme: scheme });
          await page.evaluate(() => { if (!document.querySelector(".ui-popover")) document.activeElement?.blur(); });
          await page.mouse.move(0, 0);
          await page.waitForTimeout(500);
          await page.screenshot({ path: join(shots, `${width}x${height}-${host}-${name}-${scheme}.png`) });
        }
      };
      for (const tool of ["pen", "select"]) {
        await page.locator(toolButton(tool)).dispatchEvent("click");
        await shoot(tool);
      }
      if (upright) {
        await page.locator(toolButton("pen")).dispatchEvent("click");
        await openMore();
        const entries = await page.locator(".ui-popover [data-ink-more-item]").evaluateAll((els) => els.map((el) => ({ id: el.getAttribute("data-ink-more-item"), worded: !!el.querySelector("svg") && el.textContent.trim().length > 0 })));
        check(entries.map((e) => e.id).sort().join() === [...tucked].sort().join() && entries.every((e) => e.worded), "「更多」 holds what is not in the bar, with icon and words", JSON.stringify(entries));
        await shoot("more");
        await closeMore();
        if (entries.some((e) => e.id === "paste")) {
          await openMore(); await item("paste").tap(); await page.waitForTimeout(400);
          check(await page.getByText("還沒有複製任何東西").count() > 0, "「貼上」 with nothing copied says so, as before");
          // The message lies over the bar while it shows, and stays while the pointer rests on it.
          await page.mouse.move(0, 0);
          await page.locator(".toast-message").first().waitFor({ state: "detached", timeout: 20_000 });
          await page.locator(toolButton("pen")).dispatchEvent("click");
          // Copy the stored stroke, go back to the pen, and paste from 「更多」.
          if (host === "note" && size === "standard") {
            const strokes = () => page.evaluate(async (id) => {
              const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=ink_data`)).json();
              return (rows.find((a) => a.key === "ink_data").value.match(/"toolId"/g) ?? []).length;
            }, node);
            await page.locator(toolButton("select")).dispatchEvent("click");
            const s = await page.locator(".page-ink-surface").first().boundingBox(), k = s.width / 1000;
            await page.mouse.move(s.x + 150 * k, s.y + 120 * k);
            await page.mouse.down();
            await page.mouse.move(s.x + 380 * k, s.y + 230 * k, { steps: 6 });
            await page.mouse.up();
            await page.locator(".ink-region-bar [data-page-copy]").tap();
            await page.locator(toolButton("pen")).dispatchEvent("click");
            const before = await strokes();
            await openMore(); await item("paste").tap(); await page.waitForTimeout(2500);
            const chosen = await page.locator(toolButton("select")).getAttribute("aria-pressed");
            check(chosen === "true" && await strokes() === before + 1, "「貼上」 from 「更多」 with the pen in hand pastes and switches to Select", JSON.stringify({ chosen, before, after: await strokes() }));
            await page.locator('.ink-note-toolbar button[aria-label^="復原"]').tap(); await page.waitForTimeout(1500);
            await page.locator(toolButton("pen")).dispatchEvent("click");
          }
        }
        if (entries.some((e) => e.id === "preset")) {
          await openMore(); await item("preset").tap(); await page.waitForTimeout(500);
          check(await page.locator(".ink-preset-panel").count() === 1 && await page.locator(".ui-popover").count() === 1 && await page.locator("[data-ink-preset-save]").isVisible(), "「更多」 closes and the pen presets panel opens");
          // Save one and rename it in place: the field has the focus and is on screen (no software keyboard here).
          // The presets follow the account, so one saved for the first size is there for the rest.
          if (await page.locator(".ink-preset-row").count() === 0) await page.locator("[data-ink-preset-save]").tap();
          await page.getByRole("button", { name: "改名或刪除預設" }).first().tap();
          await page.waitForTimeout(300);
          const field = await page.locator(".ink-preset-name").evaluate((el) => { const r = el.getBoundingClientRect(); return el === document.activeElement && r.top >= 0 && r.bottom <= innerHeight; });
          check(field, "a preset is renamed in the panel, with the field in view");
          await page.keyboard.press("Escape"); // ends the renaming; the panel stays
          await page.waitForTimeout(300);
          await closeMore();
          check(await page.locator(".ink-preset-panel").count() === 0 && await more.evaluate((el) => el === document.activeElement), "closing the presets gives the focus back to 「更多」");
        }
        for (const id of entries.map((e) => e.id).filter((e) => e !== "preset" && e !== "paste")) {
          await openMore(); await item(id).tap(); await page.waitForTimeout(400);
          const on = await more.getAttribute("aria-pressed") === "true" && (await more.getAttribute("class")).includes("active");
          await shoot(id);
          await openMore();
          const ticked = await item(id).getAttribute("aria-checked") === "true";
          await closeMore();
          await page.locator(toolButton("pen")).tap(); await page.waitForTimeout(300);
          check(on && ticked && await more.getAttribute("aria-pressed") !== "true", `「${id}」 chosen from 「更多」 shows on it and is ticked, and another tool leaves it`, JSON.stringify({ on, ticked }));
        }
        const add = page.locator(".pagebook-add");
        if (await add.count()) {
          await page.locator(".pagebook-scroll").evaluate((el) => { el.scrollTop = el.scrollHeight; });
          await page.evaluate(() => { const column = document.querySelector(".obsidian-main"); if (column) column.scrollTop = column.scrollHeight; });
          await page.waitForTimeout(500);
          const reached = await add.evaluate((el) => {
            const r = el.getBoundingClientRect(), view = el.closest(".pagebook-scroll").getBoundingClientRect();
            // The corners are rounded: the points are inside the curve.
            const points = [[r.left + r.height / 2, r.top + 2], [r.right - r.height / 2, r.bottom - 2], [r.left + r.width / 2, r.top + r.height / 2]];
            const over = points.map(([x, y]) => document.elementFromPoint(x, y)).filter((hit) => !el.contains(hit)).map((hit) => hit?.getAttribute("class") ?? String(hit));
            const inside = r.top >= view.top - 0.5 && r.bottom <= Math.min(view.bottom, innerHeight) + 0.5;
            return { ok: inside && !over.length, button: [Math.round(r.top), Math.round(r.bottom)], view: [Math.round(view.top), Math.round(view.bottom)], over };
          });
          check(reached.ok, "scrolled to the end, 「+ Add page」 is wholly in view and nothing lies over it", reached.ok ? "" : JSON.stringify(reached));
          await page.locator(".pagebook-scroll").evaluate((el) => { el.scrollTop = 0; });
        }
      }
      // A short screen, the page under the note's title: the toolbar is there from the start, the title can be scrolled
      // away, and then the page has its floor.
      const floor = PAGE_FLOOR[height];
      if (floor && (host === "note" || host === "pdf")) {
        // Real touch events: Input.synthesizeScrollGesture sends no touchmove here, so nothing would scroll.
        const gesture = async (x, y, distance) => {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
          for (let i = 1; i <= 8; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + distance * i / 8 }] }); await page.waitForTimeout(16); }
          await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
          await page.waitForTimeout(700);
        };
        const seen = () => page.evaluate(() => {
          const v = document.querySelector(".pagebook-scroll").getBoundingClientRect();
          let n = 0;
          for (let y = Math.max(0, v.top) + 0.5; y < Math.min(v.bottom, innerHeight); y += 1) if (document.elementFromPoint(v.left + 20, y)?.closest(".pagebook-scroll")) n++;
          return n;
        });
        const barOut = async () => (await measure(page)).filter((b) => !b.whole || !b.hit).map((b) => b.name);
        const titleTop = () => page.locator(".obsidian-title-input").evaluate((el) => Math.round(el.getBoundingClientRect().top));
        await page.locator(toolButton("pen")).dispatchEvent("click");
        await page.locator(".obsidian-main").evaluate((el) => { el.scrollTop = 0; });
        await page.waitForTimeout(400);
        const start = { out: await barOut(), title: await titleTop(), seen: await seen() };
        await shoot("scroll-0");
        for (let i = 0; i < 3; i++) await gesture(width / 2, start.title + 10, -200);
        const scrolled = { out: await barOut(), title: await titleTop(), seen: await seen() };
        await shoot("scroll-end");
        check(!start.out.length && !scrolled.out.length, "short screen: the whole toolbar is in reach before and after scrolling", JSON.stringify({ start: start.out.length, scrolled: scrolled.out.length }));
        check(scrolled.title < start.title && scrolled.seen >= floor, `short screen: a finger scrolls the title away and at least ${floor}px of the page is seen`, JSON.stringify({ start, scrolled: { ...scrolled, out: scrolled.out.length } }));
        if (host === "note") {
          // A finger on the page draws (「手指也能畫」) and moves nothing.
          const strokes = () => page.evaluate(async (id) => (await (await fetch(`/api/nodes/${id}/attributes?keys=ink_data`)).json()).find((a) => a.key === "ink_data").value.match(/"toolId"/g)?.length ?? 0, node);
          // The last size's undo is saved after a moment: count once that has landed.
          await page.waitForTimeout(2500);
          const before = await strokes(), column = await page.locator(".obsidian-main").evaluate((el) => el.scrollTop);
          const v = await page.locator(".pagebook-scroll").boundingBox();
          await gesture(v.x + v.width / 2, v.y + v.height * 0.6, -60);
          await page.waitForTimeout(2500);
          const after = { strokes: await strokes(), column: await page.locator(".obsidian-main").evaluate((el) => el.scrollTop) };
          check(after.strokes === before + 1 && after.column === column, "short screen: a finger on the page draws and does not scroll the column", JSON.stringify({ before, column, after }));
          // Dispatched, not tapped: a build without the floor has the toolbar off the screen, and the run must go on.
          await page.locator('.ink-note-toolbar button[aria-label^="復原"]').dispatchEvent("click");
          await page.waitForTimeout(1500);
        }
        const bar = await page.locator(".ink-note-toolbar").boundingBox();
        if (bar.y + 4 < height) await gesture(bar.x + 4, bar.y + 4, 300);
        check(await titleTop() > scrolled.title, "short screen: dragging on the toolbar brings the title back");
      }
      // Upright, a raised keyboard: the window loses its height (a keyboard that resizes, as Chrome on Android does), and
      // text typed with 「文字」 low on the page is scrolled into view above the stuck toolbar, not under it.
      const keyboard = KEYBOARD[height];
      if (keyboard && upright && size === "standard" && (host === "note" || host === "pdf")) {
        // Each tap starts from the unscrolled page: typing scrolls the pages too, and the last box would lie where the next tap goes.
        const unscroll = () => page.evaluate(() => { for (const el of document.querySelectorAll(".obsidian-main, .pagebook-scroll, .pdf-node-content")) el.scrollTop = 0; });
        for (const above of [14, 60, 120]) {
          await unscroll();
          await page.locator(toolButton("text")).dispatchEvent("click");
          await page.waitForTimeout(300);
          const at = await page.evaluate((above) => {
            const v = (document.querySelector(".pagebook-scroll") ?? document.querySelector(".pdf-node-content")).getBoundingClientRect();
            const column = document.querySelector(".obsidian-main").getBoundingClientRect();
            const toolbar = document.querySelector(".ink-note-toolbar"), bar = (toolbar.closest(".pdf-node-bar") ?? toolbar).getBoundingClientRect();
            const top = Math.max(v.top, column.top), bottom = Math.min(v.bottom, bar.top, innerHeight);
            return bottom - above > top + 10 ? { x: v.left + v.width / 3, y: bottom - above } : null;
          }, above);
          // A height with no place to tap is a height not checked: that fails.
          if (!at) { check(false, `keyboard up: there is page ${above}px above the visible page's foot to tap`); continue; }
          await page.touchscreen.tap(at.x, at.y);
          const opened = await page.locator(".page-text-input").first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
          check(opened, `「文字」 tapped ${above}px above the visible page's foot opens a text box`);
          if (!opened) continue;
          await page.setViewportSize({ width, height: height - keyboard });
          await page.waitForTimeout(400);
          await page.keyboard.type("hello 1234", { delay: 20 });
          await page.waitForTimeout(400);
          const typed = await page.evaluate(() => {
            const input = document.activeElement?.closest(".page-text-input") ?? document.querySelector(".page-text-input");
            const toolbar = document.querySelector(".ink-note-toolbar"), r = input.getBoundingClientRect(), bar = (toolbar.closest(".pdf-node-bar") ?? toolbar).getBoundingClientRect();
            const y = r.top + Math.min(r.height, 20) / 2;
            const hit = document.elementFromPoint(r.left + Math.min(r.width, 40) / 2, y);
            return { ok: !!hit && input.contains(hit) && y < bar.top && y < innerHeight, line: Math.round(y), bar: [Math.round(bar.top), Math.round(bar.bottom)], over: hit?.getAttribute("class") ?? String(hit) };
          });
          check(typed.ok, `keyboard up: text typed ${above}px above the visible page's foot is in view, not under the toolbar`, typed.ok ? "" : JSON.stringify(typed));
          await page.keyboard.press("Escape");
          await page.setViewportSize({ width, height });
          await page.locator(toolButton("pen")).dispatchEvent("click");
          await page.waitForTimeout(600);
        }
        await page.locator(toolButton("pen")).dispatchEvent("click");
      }
      // The enlarged page: the same toolbar, over the whole window.
      await page.locator(".ink-note-toolbar [data-pdf-expand]").dispatchEvent("click");
      await page.waitForTimeout(600);
      await page.locator('.ink-note-toolbar [data-ink-tool="pen"]').dispatchEvent("click");
      await page.waitForTimeout(300);
      const enlarged = await measure(page);
      const cut = enlarged.filter((b) => !b.whole || !b.hit).map((b) => `${b.name} ${b.shown}/${Math.round(b.width)}px`);
      check(await page.locator(".pane--expanded").count() === 1 && !cut.length, "enlarged: every button is wholly in view", cut.join("; "));
      // Back again: the PDF view remembers being enlarged, and the next size must start from the small page.
      await page.locator(".ink-note-toolbar [data-pdf-expand]").dispatchEvent("click");
      await page.waitForTimeout(400);
    }
  }
  check(!errors.length, `no page errors at ${width}`, errors.join("; "));
  await context.close();
  site.close();
}
await browser.close();
if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
