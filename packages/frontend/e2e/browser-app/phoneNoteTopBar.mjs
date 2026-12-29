#!/usr/bin/env node
// The phone note's top bar is ONE row: back, the note's place (or, once the title has scrolled away, path + title) and the buttons share
// one centre line, the row keeps one height in both states, the right-most icon stops at the same edge as the last control of the
// list page's head, and nothing overlaps. Every note kind, four windows, the largest UI size and a window with safe-area insets.
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/phoneNoteTopBar.mjs [--dir dist-browser] [--shots <dir>]
// Chromium emulation with a touch screen, not a phone. Insets cannot be made real there, so the test sets --onden-safe-* (chrome-heights.css).
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";
import { IDS, CENSUS_IDS, seedCensusData } from "../layout-audit/seed.mjs";
import { listHead } from "./helpers/phoneShell.mjs";

const flag = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const shots = flag("--shots");
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { if (!ok) failures.push(what); if (!ok || process.env.VERBOSE) console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); };

const LONG_PATH = ["很長的最上層筆記名稱一二三四五六七八九十", "很長的中間筆記名稱一二三四五六七八九十", "很長的上一層筆記名稱一二三四五六七八九十"];
const DEEP = "00000000-0000-4000-8000-000000000911";
const DATABASE = "00000000-0000-4000-8000-000000000912";
const BODY = Array.from({ length: 60 }, (_, i) => `第 ${i + 1} 段內文。`).join("\n\n");

const INSETS = ":root{--onden-safe-top:36px!important;--onden-safe-right:20px!important;--onden-safe-left:44px!important;--onden-safe-bottom:28px!important}";
const WINDOWS = [
  { id: "360", width: 360, height: 800 },
  { id: "390", width: 390, height: 844 },
  { id: "768", width: 768, height: 1024 },
  { id: "844x390", width: 844, height: 390 },
  { id: "390-large", width: 390, height: 844, large: true },
  { id: "844x390-insets", width: 844, height: 390, insets: true },
  { id: "390-large-insets", width: 390, height: 844, large: true, insets: true },
];

/** Everything measured in the top bar, in CSS px of the window. */
const measure = (page) => page.evaluate(() => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height, cy: r.top + r.height / 2, cx: r.left + r.width / 2 }; };
  /** The drawn strokes of an icon, not its 24×24 canvas. */
  const ink = (svg) => {
    const m = svg.getScreenCTM(); const half = (parseFloat(getComputedStyle(svg).strokeWidth) || 0) / 2 * m.a;
    const boxes = [...svg.children].map((child) => { const b = child.getBBox(); return { x: m.e + b.x * m.a - half, right: m.e + (b.x + b.width) * m.a + half }; });
    return { x: Math.min(...boxes.map((b) => b.x)), right: Math.max(...boxes.map((b) => b.right)) };
  };
  const bar = document.querySelector(".overview-mobile-tabs");
  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const buttons = [...document.querySelectorAll(".note-actions button")].filter(shown);
  const path = document.querySelector(".pnl-parent, .pnl-put span");
  const lines = [...document.querySelectorAll(".pnl-small, .pnl-title")];
  const text = path ? box(path) : lines.length ? (() => { const a = box(lines[0]); const b = box(lines[lines.length - 1]); return { ...a, bottom: b.bottom, cy: (a.y + b.bottom) / 2 }; })() : null;
  const block = document.querySelector(".pnl");
  const caret = document.querySelector(".pnl-caret, .pnl-put svg");
  return {
    bar: box(bar),
    back: box(bar.querySelector(".omt-back svg")),
    text, scrolled: lines.length > 0,
    clipped: [...lines, ...(path ? [path] : [])].filter((el) => { const r = box(el); const b = box(bar); return el.scrollHeight > el.clientHeight + 1 || r.y < b.y - 0.5 || r.bottom > b.bottom + 0.5; }).map((el) => el.className),
    caret: caret ? box(caret) : null,
    block: block ? box(block) : null,
    buttons: buttons.map((el) => { const b = box(el); const hit = document.elementFromPoint(b.cx, b.cy); return { label: el.getAttribute("aria-label"), box: b, icon: box(el.querySelector("svg")), ink: ink(el.querySelector("svg")), hit: el === hit || el.contains(hit) }; }),
    scrollWidth: document.documentElement.scrollWidth, width: innerWidth,
  };
});

/** Where the list page's last control (its head's ⋯) draws its right-most stroke: the line every phone page ends at. */
async function brandEdge(page, base) {
  await page.goto(`${base}?view=notes`);
  // A phone comes back to the note last open: ‹ leads to the list, where the page's head is.
  const head = listHead(page);
  const back = page.locator(".overview-mobile-tabs .omt-back");
  await head.or(back).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
  if (!await head.isVisible()) await back.click();
  await head.waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForTimeout(400);
}

/** The right edge of an icon's drawn strokes in the head's last button. */
const headInkRight = (page) => listHead(page).locator("button").last().locator("svg").first().evaluate((svg) => {
  const m = svg.getScreenCTM(); const half = (parseFloat(getComputedStyle(svg).strokeWidth) || 0) / 2 * m.a;
  return Math.max(...[...svg.children].map((child) => { const b = child.getBBox(); return m.e + (b.x + b.width) * m.a + half; }));
});

function checkRow(label, m, { expectButtons, edge }) {
  const line = m.back.cy;
  const centres = [["path text", m.text], ["path caret", m.caret], ...m.buttons.map((b) => [b.label, b.icon])].filter(([, v]) => v);
  for (const [name, v] of centres) check(Math.abs(v.cy - line) <= 0.5, `${label}: ${name} is on the back arrow's centre line`, `${v.cy.toFixed(2)} vs ${line.toFixed(2)}`);
  check(m.buttons.length === expectButtons, `${label}: ${expectButtons} buttons`, m.buttons.map((b) => b.label).join(", "));
  check(m.buttons.every((b) => b.box.w >= 44 && b.box.h >= 44 && b.hit), `${label}: every button keeps its 44px reach`, m.buttons.map((b) => `${b.box.w}x${b.box.h}${b.hit ? "" : " covered"}`).join(" "));
  check(m.buttons.every((b) => b.box.y >= m.bar.y - 0.5 && b.box.bottom <= m.bar.bottom + 0.5), `${label}: the buttons are inside the row`);
  const gaps = m.buttons.slice(1).map((b, i) => b.icon.cx - m.buttons[i].icon.cx);
  check(gaps.every((g) => Math.abs(g - gaps[0]) <= 0.5), `${label}: the buttons are evenly spaced`, gaps.join(" "));
  const last = m.buttons[m.buttons.length - 1];
  if (last) check(Math.abs(last.ink.right - edge) <= 0.5, `${label}: the right-most icon ends where the list head's last one ends`, `${last.ink.right.toFixed(2)} vs ${edge.toFixed(2)}`);
  if (m.block && m.buttons.length) check(m.block.right <= m.buttons[0].box.x + 0.5, `${label}: the path does not run under the buttons`, `${m.block.right.toFixed(1)} vs ${m.buttons[0].box.x.toFixed(1)}`);
  check(m.clipped.length === 0, `${label}: no line of text is cut`, m.clipped.join(" "));
  check(m.scrollWidth <= m.width, `${label}: no sideways scroll`, `${m.scrollWidth} > ${m.width}`);
}

const browser = await launch();
const site = await startSite(flag("--dir") ?? "dist-browser");
try {
  for (const win of WINDOWS.filter((w) => !flag("--only") || w.id === flag("--only"))) {
    let context;
    try {
    const vp = { ...win, touch: true };
    const opened = await openApp(browser, site, vp, {
      extraSeed: async (p) => {
        await seedCensusData(p);
        await p.evaluate(async ({ LONG_PATH, DEEP, DATABASE, BODY }) => {
          const call = async (path, method, body) => { const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); if (r.status >= 300 && r.status !== 409) throw new Error(`${method} ${path} → ${r.status}`); };
          let parent = null;
          for (const [i, title] of LONG_PATH.entries()) { const id = `00000000-0000-4000-8000-00000000090${i + 1}`; await call("/api/nodes", "POST", { id, title, markdown: "內文。", ...(parent ? { parent_id: parent } : {}) }); parent = id; }
          await call("/api/nodes", "POST", { id: DEEP, parent_id: parent, title: "標題很長很長很長很長很長很長很長很長很長很長很長的筆記", markdown: BODY });
          await call("/api/nodes", "POST", { id: DATABASE, parent_id: parent, title: "資料庫檢視的筆記", markdown: BODY });
          await call(`/api/nodes/${DATABASE}/views`, "POST", { name: "表格", layout: "table", visible_fields: ["title"] });
        }, { LONG_PATH, DEEP, DATABASE, BODY });
      },
    });
    context = opened.context;
    const { page } = opened;
    const dress = async () => {
      if (win.insets) await page.addStyleTag({ content: INSETS });
      if (win.large) await page.addStyleTag({ content: ":root{--onden-ui-font-size-base:16px!important}" });
      // The browser app's own pill and floating cards cover corners the real app leaves free.
      await page.addStyleTag({ content: ".trial-notice,[class*='trial-notice'],.device-notices--whats-new,.toast-stack{display:none!important}" });
      if (win.large) await page.evaluate(() => document.documentElement.setAttribute("data-density", "spacious"));
      await page.waitForTimeout(500);
    };
    const open = async (id, lens = "editor") => {
      await page.goto(`${site.base}?view=notes&node=${id}&lens=${lens}`);
      await page.locator(".overview-mobile-tabs").waitFor({ state: "visible", timeout: 60_000 });
      await page.locator(".note-actions").first().waitFor({ state: "visible", timeout: 60_000 });
      await page.waitForTimeout(900);
      await dress();
    };
    await brandEdge(page, site.base);
    await dress();
    // Where the note's ⋯ ends: on the line the list head's ⋯ ends at, or, beside a right inset, as far out as its 44px box
    // can stand clear of it (its drawn strokes are 14.5px inside that box: (44 - 20) / 2 + 20 / 8).
    const brand = await headInkRight(page);
    const edge = win.insets ? Math.min(brand, win.width - 20 - 14.5) : brand;
    console.log(`${win.id}: list head ends at ${brand}, ⋯ expected at ${edge}`);

    for (const [kind, id] of [["plain note", IDS.childA], ["long path", DEEP], ["PDF", CENSUS_IDS.pdf], ["handwriting", CENSUS_IDS.ink]]) {
      await open(id);
      const label = `${win.id} ${kind}`;
      const top = await measure(page);
      checkRow(label, top, { expectButtons: 3, edge });
      if (shots && kind === "plain note") await page.screenshot({ path: join(shots, `${win.id}-top.png`) });
      if (kind !== "long path") continue;
      // Scrolled: path + title. The row and its buttons stay where they are, and the page under it does not move.
      const at = () => page.evaluate(() => { const t = document.querySelector(".obsidian-title-input"); return t.getBoundingClientRect().top + scrollY; });
      const contentBefore = await at();
      await page.evaluate(() => scrollTo(0, 600));
      await page.locator(".pnl-title").waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
      await page.waitForTimeout(400);
      const down = await measure(page);
      check(down.scrolled, `${label}: scrolling down puts the title in the bar`);
      checkRow(`${label}, scrolled`, down, { expectButtons: 3, edge });
      check(Math.abs(down.bar.h - top.bar.h) <= 0.5, `${label}: the row is as tall with the title as without`, `${top.bar.h} → ${down.bar.h}`);
      check(down.buttons.length === top.buttons.length && down.buttons.every((b, i) => Math.abs(b.icon.cy - top.buttons[i].icon.cy) <= 0.5 && Math.abs(b.icon.cx - top.buttons[i].icon.cx) <= 0.5), `${label}: the buttons do not jump`);
      check(Math.abs(await at() - contentBefore) <= 0.5, `${label}: the page under the row does not move`, `${contentBefore} → ${await at()}`);
      if (shots) await page.screenshot({ path: join(shots, `${win.id}-scrolled.png`) });
    }

    // A database view tab of the note (the buttons come from NoteTabActions, not the editor).
    await open(DATABASE);
    await page.locator(".phone-view-tabs").getByRole("tab", { name: "表格", exact: true }).click();
    await page.waitForTimeout(1200);
    check(await page.locator(".phone-view-tabs").getByRole("tab", { name: "表格", exact: true }).getAttribute("aria-selected") === "true", `${win.id}: the database view is open`);
    checkRow(`${win.id} database view`, await measure(page), { expectButtons: 3, edge });

    // A whiteboard is full screen: the top bar is hidden with its buttons (none left floating), and the title's sheet has them.
    await page.goto(`${site.base}?view=notes&node=${IDS.childA}&lens=canvas`);
    await page.locator(".react-flow__pane").waitFor({ state: "visible", timeout: 60_000 });
    await page.waitForTimeout(1500);
    await dress();
    const barShown = await page.locator(".overview-mobile-tabs").isVisible();
    const floating = await page.locator(".note-actions button").filter({ visible: true }).count();
    check(!barShown && floating === 0, `${win.id} whiteboard: no top bar and no buttons left over the board`, `bar ${barShown}, buttons ${floating}`);
    await page.getByRole("button", { name: "子筆記甲", exact: true }).click();
    const inSheet = await page.getByRole("dialog").locator(".note-actions button").filter({ visible: true }).count();
    check(inSheet === 3, `${win.id} whiteboard: the title sheet has the three buttons`, String(inSheet));

    // The pressed look of an open AI panel.
    await open(IDS.childA);
    const ai = page.getByRole("button", { name: "問 AI 這則筆記" });
    await ai.click();
    await page.waitForTimeout(700);
    const pressed = await ai.evaluate((el) => ({ pressed: el.getAttribute("aria-pressed"), background: getComputedStyle(el).backgroundColor }));
    check(pressed.pressed === "true" && !/rgba\(0, 0, 0, 0\)|transparent/.test(pressed.background), `${win.id}: the AI button shows it is open`, JSON.stringify(pressed));

    // Without the AI module: two buttons.
    await page.evaluate(async () => { await fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "ai", imported: false }) }); });
    await waitSaved(page);
    await open(IDS.childA);
    checkRow(`${win.id} without AI`, await measure(page), { expectButtons: 2, edge });

    console.log(`measured ${win.id}`);
    } catch (error) {
      check(false, `${win.id}: the run stopped`, String(error).split("\n").slice(0, 3).join(" | "));
    } finally {
      await context?.close();
    }
  }
} finally {
  await browser.close();
  await site.close();
}
console.log(failures.length ? `phoneNoteTopBar: ${failures.length} failed` : "phoneNoteTopBar: all passed");
process.exit(failures.length ? 1 : 0);
