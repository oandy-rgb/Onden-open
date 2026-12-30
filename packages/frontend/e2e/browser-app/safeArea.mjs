#!/usr/bin/env node
// A window whose edges the system covers (an installed web app drawn edge to edge under the status bar, a phone's notch and home bar, a
// tablet's cut-out sideways): nothing the user can press may sit in those bands, and with no insets the layout is what it always was.
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/safeArea.mjs [--dir dist-browser] [--shots <dir>]
// Chromium cannot make `env(safe-area-inset-*)` non-zero, so the test sets the four properties styles/chrome-heights.css turns the insets into
// (--onden-safe-top / -right / -bottom / -left; the guard src/test/guards/safeArea.guard.test.ts keeps every stylesheet reading those and
// not env() itself). A build that does not read them shows the bar under the "status bar" and fails here.
// Three windows (desktop, a tablet held sideways, a phone) × the screens each has; Chromium emulation, not a device.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, installHelpers, waitSaved, VIEWPORTS, TABLET_PROFILES } from "../layout-audit/env.mjs";
import { IDS } from "../layout-audit/seed.mjs";

const dirFlag = process.argv.indexOf("--dir");
const onlyFlag = process.argv.indexOf("--only"); // --only reading: just that screen
const only = onlyFlag > 0 ? process.argv[onlyFlag + 1] : null;
const shotsFlag = process.argv.indexOf("--shots");
const shots = shotsFlag > 0 ? process.argv[shotsFlag + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };

// What an edge-to-edge Android tablet or an iPhone in landscape reports (CSS px): a status bar, a home bar, a side cut-out.
const INSETS = { top: 36, right: 20, bottom: 28, left: 44 };
const PROFILES = [
  { vp: VIEWPORTS.find((v) => v.id === "1280"), screens: ["notes", "tasks", "reading", "focus"] },
  { vp: TABLET_PROFILES[0], screens: ["notes", "tasks", "reading", "focus"] },
  { vp: VIEWPORTS.find((v) => v.id === "pixel5"), screens: ["notes", "note", "tasks", "readingOff", "reading", "focus"] },
];
const address = { notes: `?view=notes&node=${IDS.long}&lens=editor`, note: `?view=notes&node=${IDS.long}&lens=editor`, tasks: "?view=tasks", reading: "?view=rss", readingOff: "?view=rss", focus: "?view=tasks" }; // readingOff: the notice a module screen shows while its module is off (a short page: nothing but the bars to fill the window)

// A screen that is a fixed window tall (the reader, tasks, the notes of a tablet) must stay that tall: what it gave the insets it takes from its own
// height. A page whose length is its text (a phone's note, its list) grows when the side insets narrow the lines, so it is not asked to. A screen
// already taller than the window by more than FITS is reported as SKIP, not passed. A phone's reader list is held to the window: its own
// short page scrolls only when something (the bottom bar's room) is counted twice.
const FITS = 12;
const browser = await launch();
const site = await startSite(dirFlag > 0 ? process.argv[dirFlag + 1] : "dist-browser");
/** The four properties set on <html> itself (an inline style beats the :root rule in chrome-heights.css whatever order the sheets load in); null puts them back. */
const setInsets = (page, i) => page.evaluate((i) => {
  const root = document.documentElement.style;
  for (const side of ["top", "right", "bottom", "left"]) { if (i) root.setProperty(`--onden-safe-${side}`, `${i[side]}px`); else root.removeProperty(`--onden-safe-${side}`); }
}, i);

/** Pressable things whose box reaches into a covered band and which are what is drawn at their middle (so the user could press them). The whole
 *  box counts, not its centre: a bar that grew by the status bar's height but did not pad its buttons down has the centres below the band and a
 *  third of every button inside it. Backdrops and canvases (over 60% of the window in both directions) are not buttons in that sense. */
const inBands = (page, i) => page.evaluate((i) => {
  const out = [];
  for (const el of window.__audit.clickables(document.body)) {
    const r = window.__audit.visibleRect(el);
    if (r.width > innerWidth * 0.6 && r.height > innerHeight * 0.6) continue;
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) continue;
    const where = [r.top < i.top - 0.5 && "top", r.bottom > innerHeight - i.bottom + 0.5 && "bottom", r.left < i.left - 0.5 && "left", r.right > innerWidth - i.right + 0.5 && "right"].filter(Boolean);
    if (where.length) out.push(`${where.join("+")}: ${window.__audit.selector(el)} [${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}]`);
  }
  return out;
}, i);

/** How far the document is taller / wider than the window: a screen that did not subtract an inset it gave away scrolls by exactly that much. */
/** What the page is showing, for the message of a check that did not come true (a boot or recovery screen, the "module is off" notice, ...). */
const where = (page) => page.evaluate(() => `body.${document.body.className || "-"} shell.${document.querySelector(".app-shell")?.className ?? "none"} url ${location.search} "${document.body.innerText.slice(0, 60).replace(/\n/g, " ")}"`);
/** Waits (at most `ms`) until `probe` is true in the page. A page that does not get there FAILS the check and says what it is showing; waiting longer is not
 *  an answer and neither is carrying on, since what is measured next would be the boot screen. Returns whether it got there. */
const ready = async (page, what, probe, arg = null, ms = 60_000) => {
  const ok = await page.waitForFunction(probe, arg, { timeout: ms, polling: 250 }).then(() => true, () => false);
  check(ok, what, ok ? "" : `not there after ${ms / 1000}s: ${await where(page).catch(() => "page gone")}`);
  return ok;
};
/** The page's height once it has stopped changing (a list that is still loading makes the first reading too small). */
const settle = async (page) => { let last = -1; for (let n = 0; n < 40; n++) { const h = await page.evaluate(() => document.documentElement.scrollHeight); if (h === last) return; last = h; await page.waitForTimeout(400); } };
const overflow = (page) => page.evaluate(() => ({ y: document.documentElement.scrollHeight - innerHeight, x: document.documentElement.scrollWidth - innerWidth }));

/** Things that only exist while something is going on (a toast, the phone's typing bar, a dialog, a bottom sheet, the login page) are put on the page by
 *  their own class names, each with a button in it, and every button must sit inside the insets. The real ones use the same classes (components/ToastStack,
 *  MarkdownEditor, ui/Modal, ui/Sheet, ui/Menu, the login gate); what this does not cover is anything they do on their own, such as when they appear. The device notices and the travel question are not here: their
 *  stylesheets load with the component, which no screen mounts without the event that shows it. */
const FIXTURES = [
  ["toast", '<div class="ui-layer toast-stack" role="status"><div class="toast"><button type="button" style="width:32px;height:32px">x</button></div></div>'],
  ["phone typing bar", '<div class="ui-layer md-mobile-toolbar"><button type="button" style="width:40px;height:40px">x</button><button type="button" style="width:40px;height:40px;margin-left:auto">y</button></div>', true],
  // The whole of the layer's room is one button, so the button's rectangle is exactly what the layer leaves the card.
  ["dialog layer", '<dialog class="ui-modal" open><button type="button" style="flex:1;align-self:stretch">x</button></dialog>'],
  ["phone bottom sheet", '<dialog class="ui-modal ui-sheet-layer ui-sheet-layer--bottom" open><div class="ui-sheet"><button type="button" style="width:100%;height:48px">x</button></div></dialog>', true],
  ["phone menu sheet", '<div class="ui-popover ui-menu--sheet"><button type="button" style="width:100%;height:48px">x</button></div>', true],
  ["login page", '<div class="login-gate" style="position:fixed;inset:0"><div class="login-card" data-measure><button type="button" style="width:100%;height:48px">x</button></div></div>'],
];
const fixtureBands = (page, i, mobile) => page.evaluate(({ i, fixtures, mobile }) => {
  const out = [];
  for (const [name, html, phoneOnly] of fixtures) {
    if (phoneOnly && !mobile) continue;
    const host = document.createElement("div"); host.innerHTML = html; const root = host.firstElementChild; document.body.append(root);
    if (getComputedStyle(root).position !== "fixed") out.push(`${name}: its stylesheet is not loaded here, so nothing was measured`);
    for (const b of root.querySelectorAll("button, [data-measure]")) {
      const r = b.getBoundingClientRect();
      if (!r.width || !r.height) out.push(`${name}: what is measured has no size, so nothing was measured`);
      const where = [r.top < i.top - 0.5 && "top", r.bottom > innerHeight - i.bottom + 0.5 && "bottom", r.left < i.left - 0.5 && "left", r.right > innerWidth - i.right + 0.5 && "right"].filter(Boolean);
      if (where.length) out.push(`${name}: ${where.join("+")} [${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}]`);
    }
    root.remove();
  }
  return out;
}, { i, fixtures: FIXTURES, mobile });

try {
  for (const { vp, screens } of PROFILES) {
    const { page, errors, context } = await openApp(browser, site, vp, { seed: true });
    for (const screen of screens) {
      if (only && screen !== only) continue;
      const label = `${vp.id} ${screen}`;
      if (screen === "reading") { // the seed leaves the reading module off, and off it shows a notice page with none of the reader's stylesheets
        const status = await page.evaluate(async () => (await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "rss", imported: true }) })).status);
        check(status === 200, `${label}: the reading module is switched on for the test`, `status ${status}`);
        // The write has to reach the store before the page is loaded again: a reload replays what is not saved yet (a "restoring your last edits" screen
        // that, on a busy machine, lasts long enough for the measurements below to be taken of it).
        check(await waitSaved(page, 60_000).then(() => true, () => false), `${label}: the module switch is saved before the page is loaded again`);
      }
      await page.goto(site.base + (vp.mobile && screen === "notes" ? "?view=notes" : address[screen])); // a phone's notes screen is the list: never open a note first, or the app brings it back later
      await page.getByRole("button", { name: /^(筆記|任務)$/ }).first().waitFor({ timeout: 60_000 }).catch(() => {});
      await installHelpers(page);
      if (vp.mobile && screen === "notes") { // on a phone the notes screen is the list: leave the note the app brought back, if it did
        const back = page.locator(".overview-mobile-tabs .omt-back").first();
        if (await back.waitFor({ timeout: 4000 }).then(() => true, () => false)) await back.click();
      }
      if (vp.mobile && screen === "focus") { // a phone's 「待辦」 starts folded: its rows carry the focus button
        const todo = page.getByRole("button", { name: /^待辦/, expanded: false });
        if (await todo.waitFor({ timeout: 60_000 }).then(() => true, () => false)) await todo.click();
      }
      // The bar at the top: a computer's app top bar (48px); a phone has none, each page draws its own head (52px, components/phone).
      const BAR = vp.mobile ? { q: ".phone-page-head", h: 52 } : { q: ".app-topbar", h: 48 };
      // The screen is the one the check is about, not the app still starting up, restoring, or showing the module-off notice.
      const SCREEN_IS = {
        notes: [`the notes screen's bars (and, from a tablet up, its note) are on the page`, (bar) => !document.body.innerText.includes("正在恢復") && [...document.querySelectorAll(bar)].some((e) => e.getClientRects().length > 0) && (innerWidth < 900 || !!document.querySelector(".obsidian-title-input, .note-document, .obsidian-main"))],
        note: [`the long note is on the page (its text is what makes the page long)`, () => !document.body.innerText.includes("正在恢復") && !!document.querySelector(".overview-mobile-tabs, .app-topbar") && document.documentElement.scrollHeight > innerHeight * 1.2],
        tasks: [`the tasks screen's bar is on the page`, (bar) => !document.body.innerText.includes("正在恢復") && !!document.querySelector(bar) && !!document.querySelector(".tasks-page, .workspace-grid")],
        focus: [`the tasks screen is on the page`, (bar) => !document.body.innerText.includes("正在恢復") && !!document.querySelector(bar) && !!document.querySelector(".tk-focus")],
        readingOff: [`the "module is off" notice is on the page`, (bar) => !!document.querySelector(".module-not-imported") && !!document.querySelector(bar)],
        reading: [`the reader (.reading-hub with its .rss-reader) is on the page`, (bar) => !!document.querySelector(".reading-hub .rss-reader") && !!document.querySelector(bar)],
      };
      const [needText, needProbe] = SCREEN_IS[screen];
      let there = await ready(page, `${label}: ${needText}`, needProbe, BAR.q);
      if (there && vp.mobile && screen === "notes") { // the app may still bring the note it last had open back, late on a slow machine: stay on the list until five quiet seconds
        for (let quiet = 0, tries = 0; quiet < 5 && tries < 60; tries++) {
          await page.waitForTimeout(1000);
          const back = page.locator(".overview-mobile-tabs .omt-back").first();
          if (await back.isVisible().catch(() => false)) { await back.click(); quiet = 0; } else quiet++;
        }
        there = await ready(page, `${label}: still the list after the app has settled`, needProbe, BAR.q, 30_000);
      }
      if (!there) { await page.close().catch(() => {}); break; }
      await page.waitForTimeout(300); await installHelpers(page);

      if (screen === "focus") { // a focus running: its start sheet, its full screen (desktop), the little mark that brings it back (desktop) and the bar (phone)
        await setInsets(page, INSETS); await page.waitForTimeout(300);
        await page.locator(".tk-focus").first().click();
        if (await ready(page, `${label}: the start-focus sheet opens`, () => !!document.querySelector(".focus-sheet"), null, 30_000)) {
          const sheet = await inBands(page, INSETS);
          check(sheet.length === 0, `${label}: the start-focus sheet is inside the insets`, sheet.slice(0, 4).join(" | "));
          await page.locator(".focus-sheet").getByRole("button", { name: "開始專注" }).click();
          if (await ready(page, `${label}: the focus is running`, () => !!document.querySelector(".focus-full-layer, .focus-bar, .focus-sheet--running, .focus-sheet .focus-big"), null, 30_000)) {
            await page.waitForTimeout(800);
            const open = await inBands(page, INSETS);
            check(open.length === 0, `${label}: the running focus (full screen or sheet) is inside the insets`, open.slice(0, 4).join(" | "));
            await page.keyboard.press("Escape"); await page.waitForTimeout(600);
            const rest = vp.mobile ? ".focus-bar" : ".focus-mark";
            if (await ready(page, `${label}: with the focus screen tucked away ${vp.mobile ? "the bar above the bottom nav" : "the mark that brings it back"} is on the page`, (q) => { const e = document.querySelector(q); return !!e && e.getBoundingClientRect().height > 0; }, rest, 20_000)) {
              const mark = await page.evaluate((q) => { const r = document.querySelector(q).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; }, rest);
              check(mark.top >= INSETS.top - 0.5 && mark.bottom <= mark.h - INSETS.bottom + 0.5, `${label}: ${rest} is inside the insets`, `top ${mark.top}, bottom ${mark.bottom} of ${mark.h}`);
              const tucked = await inBands(page, INSETS);
              check(tucked.length === 0, `${label}: nothing pressable under the status bar or the home bar while a focus runs`, tucked.slice(0, 4).join(" | "));
            }
          }
        }
        continue;
      }

      // 1. No insets: the layout is what it was.
      const plain = await page.evaluate((q) => { const shown = (q) => [...document.querySelectorAll(q)].find((e) => getComputedStyle(e).display !== "none" && e.getBoundingClientRect().height > 0); const bar = shown(q); return {
        bar: bar ? bar.getBoundingClientRect().height : null,
        barTop: bar ? bar.getBoundingClientRect().top : null,
        nav: shown(".mobile-bottom-nav")?.getBoundingClientRect().height ?? null,
        scrollW: document.documentElement.scrollWidth, w: innerWidth,
      }; }, BAR.q);
      // Every screen but a phone's note page has the top bar (that page has its strip), and a phone has the bottom bar everywhere.
      if (screen !== "note") check(plain.bar !== null, `${label}: the top bar is on the page`, plain.bar === null ? await where(page) : "");
      else console.log(`SKIP  ${label}: no top bar here: a phone's note page has its strip instead`);
      if (vp.mobile) check(plain.nav !== null, `${label}: the phone's bottom bar is on the page`, plain.nav === null ? await where(page) : "");
      else console.log(`SKIP  ${label}: no bottom bar at this width (a phone's only)`);
      if (plain.bar !== null) check(plain.bar === BAR.h && plain.barTop === 0, `${label}: with no insets the top bar is the same ${BAR.h}px at the top edge`, `height ${plain.bar}, top ${plain.barTop}`);
      if (plain.nav !== null) check(plain.nav === 57 || plain.nav === 56, `${label}: with no insets the phone's bottom bar is its own height`, `height ${plain.nav}`);
      check(plain.scrollW <= plain.w, `${label}: no sideways scroll without insets`);
      await settle(page);
      const plainOverflow = await overflow(page);

      if (screen === "reading" && vp.mobile) { // the head is inside the hub, so the hub reaches the bottom bar: no more, no less
        const gap = await page.evaluate(() => document.querySelector(".mobile-bottom-nav").getBoundingClientRect().top - document.querySelector(".reading-hub").getBoundingClientRect().bottom);
        check(Math.abs(gap) <= 2, `${label}: with no insets the reading page ends at the bottom bar`, `${gap}px short of it`);
      }
      // 2. With insets.
      await setInsets(page, INSETS);
      await page.waitForTimeout(500); await settle(page);
      const withInsets = await overflow(page);
      if (screen === "reading") check(plainOverflow.y <= 0.5, `${label}: with no insets the reader list is not taller than the window`, `${plainOverflow.y}px past it`);
      const heldToHeight = plainOverflow.y <= FITS;
      if (!heldToHeight) console.log(`SKIP  ${label}: the insets add nothing to how far the page scrolls: the page is ${plainOverflow.y}px taller than the window to begin with`);
      if (heldToHeight) check(withInsets.y <= plainOverflow.y + 0.5, `${label}: the insets add nothing to how far the page scrolls`, `${plainOverflow.y} → ${withInsets.y}`);
      const pressables = await page.evaluate(() => window.__audit.clickables(document.body).length);
      check(pressables >= 3, `${label}: the sweep for pressable things found some to look at`, `found ${pressables}`);
      const clash = await inBands(page, INSETS);
      check(clash.length === 0, `${label}: nothing pressable sits under the status bar, home bar or side cut-outs`, clash.slice(0, 6).join(" | "));
      if (screen !== "note") { const fx = await fixtureBands(page, INSETS, vp.mobile); check(fx.length === 0, `${label}: toasts, the typing bar, dialogs, sheets and the login page stay inside the insets`, fx.join(" | ")); }
      const bar = await page.evaluate((q) => { const b = [...document.querySelectorAll(q)].find((e) => getComputedStyle(e).display !== "none" && e.getBoundingClientRect().height); if (!b) return null;
        const r = b.getBoundingClientRect(); // a phone's head is inside its page: what follows it is the rest of that page
        const next = q === ".phone-page-head" ? b.nextElementSibling : document.querySelector(".overview-workspace, .tasks-page, .workspace-grid > :not(header)");
        return { top: r.top, bottom: r.bottom, nextTop: next?.getClientRects().length ? next.getBoundingClientRect().top : null }; }, BAR.q);
      if (!bar && screen !== "note") check(false, `${label}: the top bar is still on the page when the insets are measured`, await where(page));
      if (bar) {
        check(bar.top === 0 && Math.round(bar.bottom) === BAR.h + INSETS.top, `${label}: the top bar starts at the window's edge and is ${BAR.h}px plus the status bar tall`, `top ${bar.top}, bottom ${bar.bottom}`);
        if (bar.nextTop !== null) check(bar.nextTop >= bar.bottom - 0.5, `${label}: the page starts below the top bar`, `page ${bar.nextTop}, bar bottom ${bar.bottom}`);
      }
      const nav = await page.evaluate(() => { const n = document.querySelector(".mobile-bottom-nav"); if (!n || getComputedStyle(n).display === "none" || !n.getBoundingClientRect().height) return null;
        const r = n.getBoundingClientRect(); const b = [...n.querySelectorAll("button")].map((e) => e.getBoundingClientRect());
        return { bottom: r.bottom, lowest: Math.max(...b.map((x) => x.bottom)), leftmost: Math.min(...b.map((x) => x.left)), rightmost: Math.max(...b.map((x) => x.right)), h: innerHeight, w: innerWidth }; });
      if (nav) {
        check(nav.lowest <= nav.h - INSETS.bottom + 0.5, `${label}: the bottom bar's buttons end above the home bar`, `lowest ${nav.lowest}, limit ${nav.h - INSETS.bottom}`);
        check(nav.leftmost >= INSETS.left - 0.5 && nav.rightmost <= nav.w - INSETS.right + 0.5, `${label}: the bottom bar's buttons stay between the side cut-outs`, `${nav.leftmost}…${nav.rightmost} of ${nav.w}`);
      }
      const scroll = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, w: innerWidth }));
      check(scroll.sw <= scroll.w, `${label}: no sideways scroll with insets`, `${scroll.sw} > ${scroll.w}`);
      // 3. The modes that take the top bar away or give the page the whole window: the page itself starts below the status bar (zen; typing with
      // the keyboard up; a phone's reader), and none of them is taller than the window by what it gave away.
      const MODES = {
        notes: [
          ["zen", () => { document.body.classList.add("onden-zen"); return []; }, () => document.body.classList.remove("onden-zen"), "strict"],
          ["typing with the keyboard up", () => { document.documentElement.setAttribute("data-typing-short", ""); return []; }, () => document.documentElement.removeAttribute("data-typing-short")],
        ],
        reading: [
          // What an open article does on a phone: the bars step aside and the reader fills the window (BuilderWorkspace puts rss-reading on the shell;
          // ReadingScreen / RssReaderPanel size the hub and the reader). The classes are put on the real screen; opening a real article needs a feed.
          ["an article open", () => {
            const shell = document.querySelector(".app-shell"), hub = document.querySelector(".reading-hub"), rdr = document.querySelector(".rss-reader");
            const missing = [!shell && ".app-shell", !hub && ".reading-hub", !rdr && ".rss-reader"].filter(Boolean);
            shell?.classList.add("rss-reading"); hub?.setAttribute("data-immersive", "1"); rdr?.setAttribute("data-reading", "1");
            // An immersive reader draws no page head (ReadingScreen): take it out the same way, to be put back after.
            window.__heads = [...document.querySelectorAll(".reading-hub .phone-page-head")].map((head) => [head, head.parentNode, head.nextSibling]);
            for (const [head] of window.__heads) head.remove();
            return missing;
          }, () => { document.querySelector(".app-shell")?.classList.remove("rss-reading"); document.querySelector(".reading-hub")?.setAttribute("data-immersive", "0"); document.querySelector(".rss-reader")?.removeAttribute("data-reading"); for (const [head, parent, next] of window.__heads ?? []) parent.insertBefore(head, next); }, "strict"],
        ],
      };
      for (const [mode, on, off, strict] of MODES[screen === "note" ? "notes" : screen] ?? []) {
        if (screen === "reading" && !vp.mobile) { console.log(`SKIP  ${label}: ${mode}: an article takes the whole window only on a phone`); continue; }
        const missing = await page.evaluate(on); await page.waitForTimeout(400);
        check(missing.length === 0, `${label}: ${mode}: the screen has the elements this mode is about`, `missing ${missing.join(", ")}`);
        if (missing.length) { await page.evaluate(off); continue; }
        await setInsets(page, null); await page.waitForTimeout(200);
        // With no insets the mode's own rules put the workspace's padding-top at 0 (the plain grid keeps the 48px of the bar): wait for that, or the baseline
        // below is of a page whose rules have not arrived (a stylesheet that loads with the screen, a slow machine).
        if (strict && !(await ready(page, `${label}: ${mode}: the mode's rules are in force before anything is measured`, () => getComputedStyle(document.querySelector(".workspace-grid")).paddingTop === "0px", null, 20_000))) { await page.evaluate(off); continue; }
        await settle(page);
        const base = await overflow(page);
        await setInsets(page, INSETS); await page.waitForTimeout(300);
        // Where the workspace starts: at the status bar's edge; at the window's when the phone's page head is there and covers that strip itself.
        const startTop = await page.evaluate(({ t, zen }) => !zen && document.querySelector(".workspace-grid .phone-page-head") && innerWidth <= 900 ? "0px" : `${t}px`, { t: INSETS.top, zen: mode === "zen" }); // zen puts the strip back itself
        if (strict) await page.waitForFunction((t) => getComputedStyle(document.querySelector(".workspace-grid")).paddingTop === t, startTop, { timeout: 5000 }).catch(() => {}); // the check below reports it if it never comes
        await settle(page);
        const now = await overflow(page);
        // The mode's own rules must be in force, or everything below measures a page that is not in the mode (the reading module's stylesheets load with
        // its screen; a mode that did not take hold used to pass for want of anything to fail).
        const gridTop = await page.evaluate(() => { const g = document.querySelector(".workspace-grid"); return g ? getComputedStyle(g).paddingTop : null; });
        if (mode === "an article open") { // the reader's own rule: the window less the status bar
          const rdr = await page.evaluate(() => { const r = document.querySelector(".rss-reader[data-reading='1']"); return r ? { min: parseFloat(getComputedStyle(r).minHeight), h: innerHeight } : null; });
          check(!!rdr && Math.abs(rdr.min - (rdr.h - INSETS.top)) <= 1, `${label}: ${mode}: the reader is the window's height less the status bar`, rdr ? `min-height ${rdr.min}, window ${rdr.h}` : "no reader");
        }
        if (strict) check(gridTop === startTop, `${label}: ${mode}: the workspace starts at the status bar's edge (the mode's rules are loaded and apply)`, `padding-top ${gridTop}`);
        else if (gridTop !== startTop) console.log(`SKIP  ${label}: ${mode}: the workspace's padding-top is ${gridTop} here, so this mode does not take the top bar away on this layout`);
        if (base.y > FITS) console.log(`SKIP  ${label}: ${mode}: the page is ${base.y}px taller than the window to begin with`);
        if (base.y <= FITS) check(now.y <= base.y + 0.5, `${label}: ${mode}: the insets add nothing to how far the page scrolls`, `${base.y} → ${now.y}`);
        const t = await page.evaluate(() => { const first = document.querySelector(".obsidian-title-input, .note-document, .obsidian-main, .rss-reader"); return { first: first ? first.getBoundingClientRect().top : null }; });
        const inner = await inBands(page, INSETS);
        check(inner.length === 0, `${label}: ${mode}: nothing pressable under the status bar or the side cut-outs`, inner.slice(0, 4).join(" | "));
        if (!vp.mobile) check(t.first !== null, `${label}: ${mode}: the note's first element is on the page to be measured`);
        if (t.first !== null && !vp.mobile) check(t.first >= INSETS.top - 0.5, `${label}: ${mode}: the page starts below the status bar`, `starts at ${t.first}`);
        await page.evaluate(off); await page.waitForTimeout(200);
      }
      // 4. A phone's note page: its strip is the top of the screen. It begins where the screen's content does (the side inset is the shell's, once).
      if (vp.mobile && screen === "note") {
        const strip = await page.evaluate(() => { const b = document.querySelector(".overview-mobile-tabs .omt-back"); const sh = document.querySelector(".app-shell"); return b ? { left: b.getBoundingClientRect().left, shell: sh ? sh.getBoundingClientRect().left + parseFloat(getComputedStyle(sh).paddingLeft) : null } : null; });
        check(!!strip, `${label}: the note page has its strip`);
        if (strip) check(Math.abs(strip.left - strip.shell) <= 1, `${label}: the note strip's first button starts at the shell's side inset, not twice that`, `button at ${strip.left}, inset edge ${strip.shell}`);
      }
      // 5. A note's history (the real dialog: a centred card from 900px up, the whole window on a phone).
      if (screen === "note" || (screen === "notes" && !vp.mobile)) { // (a phone's notes screen is the list, which has no note to open the history of)
        const link = page.locator(".note-history-link").first();
        const opened = await link.click({ timeout: 8000 }).then(() => true, () => false);
        check(opened, `${label}: the note's history opens from its "edited" line`);
        if (opened) {
          const seen = await page.locator(".nh").first().waitFor({ timeout: 15000 }).then(() => true, () => false);
          check(seen, `${label}: the history dialog is on the page`);
          if (seen) {
            await page.waitForTimeout(600);
            const h = await page.evaluate(() => { const n = document.querySelector(".nh"), c = getComputedStyle(n), r = n.getBoundingClientRect();
              const first = n.querySelector("button")?.getBoundingClientRect();
              return { pad: [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft], card: [r.left, r.top, r.right, r.bottom], first: first ? [first.left, first.top] : null, w: innerWidth, h: innerHeight }; });
            if (h.w >= 900) {
              check(h.pad.every((x) => x === "0px"), `${label}: the history card (clear of the screen's edge) takes no inset of its own`, `padding ${h.pad.join(" ")}`);
              check(h.card[0] >= INSETS.left - 0.5 && h.card[1] >= INSETS.top - 0.5 && h.card[2] <= h.w - INSETS.right + 0.5 && h.card[3] <= h.h - INSETS.bottom + 0.5, `${label}: the history card sits inside the insets`, `card ${h.card.map(Math.round).join(",")}`);
            } else {
              check(h.first && h.first[0] >= INSETS.left - 0.5 && h.first[1] >= INSETS.top - 0.5, `${label}: the phone's history starts inside the insets`, `first button at ${h.first}`);
            }
            const hist = await inBands(page, INSETS);
            check(hist.length === 0, `${label}: nothing pressable in the open history sits under the status bar or the side cut-outs`, hist.slice(0, 4).join(" | "));
          }
          await page.keyboard.press("Escape");
        }
      }
      if (shots) await page.screenshot({ path: join(shots, `${vp.id}-${screen}.png`) });
    }
    check(errors.length === 0, `${vp.id}: the page raised no errors`, errors[0] ?? "");
    await context.close();
  }
} finally {
  await browser.close();
  await site.close?.();
}
if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
