#!/usr/bin/env node
// Every panel of a phone that slides, unfolds or follows the keyboard, sampled frame by frame (browser app, real engine):
//   node e2e/browser-app/phoneEveryPanel.mjs [--dir dist-browser] [--only quick,more] [--cpu 4] [--json out.json]
// For each panel: open, tap its field, keyboard up and down (the three ways a phone brings it), change height, move the focus to
// its other field, turn the screen, close. The rules: one action is one move (an edge never travels more than 2px further than
// from where it started to where it stops, and does not stop and set off again), edges that move start in the same frame, and
// with reduced motion nothing is animated. --cpu slows the processor and counts the long frames (reported, not a rule).
// 400×800 touch window, not a phone: the keyboard is simulated (only the visual viewport shrinks, or the window does).
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";
import { IDS, seedInkNote } from "../layout-audit/seed.mjs";
import { AI_STAND_IN } from "./helpers/aiStandIn.mjs";
import { accountRow, listMore, moreTab } from "./helpers/phoneShell.mjs";
import { showSpan } from "./helpers/schedulePhone.mjs";
import { keyboard, sampleFrames, windowKeyboard } from "./helpers/panelMotion.mjs";

const flag = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const only = flag("--only")?.split(",");
const cpu = Number(flag("--cpu") ?? 1);
const SIZE = { width: 400, height: 800 };
const KEYBOARDS = {
  "only the view shrinks": (page, up) => keyboard(page, up),
  "the window shrinks at once": (page, up) => windowKeyboard(page, up),
  "the window shrinks in steps": (page, up) => windowKeyboard(page, up, 300, 5),
};
// Run whole, it goes as three processes side by side (each with its own browser and database): one took four minutes.
const GROUPS = ["todo,quick,quickadd,account,more", "create,place,task,board,editor,confirm", "note-menu,location,date,search,ink,toast,ai"];
if (!only && cpu === 1 && !flag("--json")) {
  const failed = await Promise.all(GROUPS.map((group) => new Promise((done) => {
    const run = spawn(process.execPath, [fileURLToPath(import.meta.url), ...process.argv.slice(2), "--only", group]);
    let out = "";
    for (const stream of [run.stdout, run.stderr]) stream.on("data", (chunk) => { out += chunk; });
    run.on("close", (code) => { process.stdout.write(out); done(code !== 0); });
  })));
  process.exit(failed.some(Boolean) ? 1 : 0);
}
const results = [];
const records = [];
const check = (name, ok, detail = "") => { results.push(ok); if (!ok) console.log(`FAIL  ${name}  (${detail})`); };

/** One edge's path: how far it travels beyond the straight way, how many separate moves it makes, and when it first moves. */
function path(values, times) {
  const first = values.findIndex((v) => v !== null);
  if (first < 0) return null;
  // Under a pixel is drawing noise (a fraction of a pixel either way), not movement: hold the last place until it is left by more.
  let held = null;
  values = values.map((v) => (v === null ? null : held === null || Math.abs(v - held) >= 1 ? (held = v) : held));
  const last = values.findLastIndex((v) => v !== null);
  let travel = 0, moves = 0, still = 0, start = null, moving = false;
  for (let i = first + 1; i <= last; i++) {
    if (values[i] === null || values[i - 1] === null) continue;
    const step = Math.abs(values[i] - values[i - 1]);
    travel += step;
    if (step > 0) {
      // A new move: after standing still for longer than a dropped frame or two (60ms).
      if (!moving || times[i - 1] - still > 60) moves++;
      moving = true;
      still = times[i];
      start ??= i;
    }
  }
  const seen = values.slice(first, last + 1).filter((v) => v !== null);
  const net = Math.abs(seen.at(-1) - seen[0]);
  const distinct = seen.map(Math.round).filter((v, i, a) => v !== a[i - 1]);
  return { extra: travel - net, travel, net, moves, start, distinct };
}

// `ownPace`: the editor. Its bar follows the keyboard while the note takes its short-screen layout at the first step
// (styles/global.css data-typing-short), so the two are not one move and do not start together.
async function measure(page, label, targets, action, ownPace = false) {
  const names = Object.keys(targets);
  // A keyboard that comes in steps moves the panel as often as it steps (a slow runner sees the pauses between): only going
  // back is wrong there.
  const stepped = label.includes("shrinks in steps");
  const frames = await sampleFrames(page, names.map((n) => targets[n]), action);
  const times = frames.map((f) => f.t);
  const gaps = times.slice(1).map((t, i) => t - times[i]);
  const record = { label, long: gaps.filter((g) => g > 34).length, worst: Math.round(Math.max(0, ...gaps)), edges: {} };
  const starts = [];
  for (const [i, name] of names.entries()) {
    for (const [edge, side] of [["top", 0], ["bottom", 1]]) {
      const p = path(frames.map((f) => f.boxes[i]?.[side] ?? null), times);
      if (!p) continue;
      const end = frames.findLast((f) => f.boxes[i])?.boxes[i][side];
      record.edges[`${name} ${edge}`] = { extra: +p.extra.toFixed(1), moves: p.moves, end: Math.round(end), path: p.distinct.join(" → ") };
      if (p.travel > 2) {
        check(`${label}: ${name} ${edge} moves once`, p.extra <= 2 && (stepped || p.moves <= 1), `extra ${p.extra.toFixed(1)}px, ${p.moves} moves: ${p.distinct.join(" → ")}`);
        // A field's far edge can be pushed by its own text; the card's edges and each field's top are what must set off together.
        if (name === "card" || edge === "top") starts.push({ name: `${name} ${edge}`, start: p.start });
      }
    }
  }
  // A docked panel under a keyboard that rises in steps keeps its top until the keyboard has come far enough to move it
  // (ui/SheetDock useKeyboardRise): its edges are not one move then, only each goes one way.
  const held = targets.card === ".ui-sheet-dock" && stepped;
  if (starts.length > 1 && !ownPace && !held) {
    const frameOf = starts.map((s) => s.start);
    check(`${label}: the edges set off in the same frame`, Math.max(...frameOf) === Math.min(...frameOf), starts.map((s) => `${s.name} @${s.start}`).join(", "));
  }
  records.push(record);
}

const site = await startSite(flag("--dir") ?? "dist-browser");
const browser = await launch();
const started = Date.now();
const { context, page, errors } = await openApp(browser, site, { id: "phone", ...SIZE, touch: true, motion: "no-preference" });
await seedInkNote(page);

const note = (id, lens) => `?view=notes&node=${id}${lens ? `&lens=${lens}` : ""}`;
async function go(query) {
  await page.setViewportSize(SIZE);
  // What the device remembers about a panel (the 待辦 panel stays open) must not carry from one panel to the next.
  await page.evaluate(() => Object.keys(localStorage).filter((k) => /todoUnfolded/.test(k)).forEach((k) => localStorage.removeItem(k))).catch(() => {});
  await page.goto(site.base + query);
  await page.getByRole("button", { name: /^(筆記|任務)$/, includeHidden: true }).first().waitFor({ state: "attached", timeout: 60_000 });
  await page.locator(".toast--info", { hasText: "正在開啟" }).waitFor({ state: "detached", timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(700);
}
const tap = (locator) => locator.first().tap({ timeout: 10_000 });
const button = (name, root = page) => root.getByRole("button", { name, exact: true });
// The date choices of the task sheet are folded into its 「截止」 row: opening the row is what gives the sheet another height.
const deadlineRow = () => page.locator("dialog[open] .tk-sheet-rows").getByRole("button", { name: /^截止/ });
const settled = () => page.waitForTimeout(450);
const list = async () => { await tap(page.getByRole("button", { name: "筆記列表" })); await settled(); };
const tasksDay = async () => { await go("?view=tasks"); await showSpan(page, "天"); await settled(); };
const todoRow = async () => { await tasksDay(); await tap(page.getByRole("button", { name: /^待辦/ })); await page.locator(".cal-todo .tk-row").first().waitFor(); await settled(); };
let aiReady = false;
async function aiNote() {
  if (!aiReady) {
    await context.addInitScript(AI_STAND_IN);
    await page.evaluate(() => fetch("/api/workspace/modules", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ module: "ai", imported: true }) }));
    await waitSaved(page);
    aiReady = true;
  }
  await go(note(IDS.long));
}
let focusStarted = false; // a running focus outlives a reload
async function focusRunning() {
  await todoRow();
  if (focusStarted) return;
  focusStarted = true;
  await tap(page.locator(".cal-todo").getByRole("button", { name: /^開始專注/ }));
  await tap(page.locator(sheet("focus-sheet")).getByRole("button", { name: /^開始/ }));
  await settled();
  await todoRow();
}
const sheet = (cls) => `dialog[open] > .${cls}`;
const escape = () => page.keyboard.press("Escape");

// card: the panel. field / other: its text fields. change: what gives it another height. keep: it is not closed by Esc.
const PANELS = [
  { id: "todo", name: "待辦停靠面板", card: ".ui-sheet-dock", base: tasksDay,
    open: () => tap(page.getByRole("button", { name: /^待辦/ })),
    change: () => tap(button("全螢幕")), back: () => tap(button("半版")),
    close: () => tap(page.locator(".ui-sheet-dock .ui-sheet-header__actions button").last()) },
  { id: "quick", name: "記一筆", card: sheet("quick-capture-sheet"), base: () => go(note(IDS.long)),
    open: () => tap(button("捕捉")), field: ".quick-capture-textarea",
    change: () => tap(page.locator(".quick-capture-place")), changedField: sheet("quick-capture-sheet") + " .ui-search__input",
    back: () => tap(button("返回", page.locator("dialog[open]"))) },
  { id: "create", name: "建立（含選位置）", card: sheet("create-sheet"), base: async () => { await go(note(IDS.long)); await list(); await tap(listMore(page)); },
    open: () => tap(page.getByRole("menuitem", { name: "建立", exact: true })),
    change: () => tap(page.locator(".create-sheet-place")), changedField: sheet("create-sheet") + " .ui-search__input",
    back: () => tap(button("返回", page.locator("dialog[open]"))) },
  { id: "place", name: "放到…（選位置）", card: sheet("move-to-dialog"), base: () => go(note(IDS.long)),
    open: () => tap(button("放到…")), field: sheet("move-to-dialog") + " .ui-search__input" },
  { id: "quickadd", name: "新增任務", card: sheet("quick-add-sheet"), base: tasksDay,
    open: () => tap(button("新增任務")), field: ".quick-add-input" },
  { id: "task", name: "任務面板", card: sheet("tk-sheet"), base: todoRow,
    open: () => tap(page.locator(".cal-todo .tk-row .tk-main, .cal-todo .tk-row")), field: ".tk-sheet-title",
    change: () => tap(deadlineRow()) },
  // A question that must be answered, as a sheet: a second focus while one runs.
  { id: "confirm", name: "確認框（先結束目前的專注？）", card: sheet("focus-sheet"), base: focusRunning,
    open: () => tap(page.locator(".cal-todo").getByRole("button", { name: /^開始專注/ }).nth(1)) },
  { id: "account", name: "帳號面板", card: sheet("account-dialog"), base: async () => { await go(note(IDS.long)); await list(); await tap(moreTab(page)); await settled(); },
    open: () => tap(accountRow(page)) },
  { id: "more", name: "更多", card: sheet("mobile-more-sheet"), base: () => go(note(IDS.long)),
    open: () => tap(page.locator(".mobile-bottom-nav").getByRole("button", { name: "更多" })) },
  { id: "board", name: "白板手機導覽", card: sheet("board-note-sheet"), base: () => go(note(IDS.parent, "canvas")),
    open: () => tap(page.locator(".board-note-title")) },
  // The lines at its top are loaded on first use: held back past the tap, so a sheet that grows when they arrive is caught.
  { id: "note-menu", name: "筆記 ⋯ 底部面板", card: ".ui-menu--sheet", base: async () => {
      await context.route("**/NoteStatsBlock*.js", async (route) => { await new Promise((done) => setTimeout(done, 400)); await route.continue(); });
      await go(note(IDS.long));
    },
    open: () => tap(button("更多動作")), change: () => tap(page.getByRole("menuitem", { name: "匯出" })) },
  { id: "location", name: "位置列底部面板", card: ".ui-menu--sheet", base: () => go(note(IDS.childB)),
    open: () => tap(page.getByRole("button", { name: /^此筆記的位置/ })) },
  { id: "date", name: "選日期底部面板", card: ".ui-menu--sheet", base: tasksDay,
    open: () => tap(page.locator(".cal-date")), field: ".ui-menu--sheet .ui-datepicker-input" },
  { id: "search", name: "搜尋（指令面板）", card: ".palette-modal", base: async () => { await go(note(IDS.long)); await list(); },
    open: () => tap(button("搜尋")), field: ".palette-input-wrap input",
    change: () => page.locator(".palette-input-wrap input").fill("版面") },
  { id: "editor", name: "編輯器格式列與筆記", card: "[data-keyboard-bar]", base: () => go(note(IDS.long)),
    field: ".md-editor-cm .cm-content", inPage: { "first line": ".md-editor-cm .cm-line" }, noOpen: true, ownPace: true },
  { id: "ink", name: "手寫工具列", card: ".ink-note-toolbar", noOpen: true,
    base: async () => { await go(note(IDS.inkNote)); await tap(page.getByRole("tab", { name: "手寫" })); await page.locator(".ink-note-toolbar").waitFor(); await settled(); } },
  { id: "toast", name: "通知提示", card: ".toast-stack > .toast", base: async () => { await go(note(IDS.long)); await tap(button("更多動作")); await settled(); },
    open: () => tap(page.getByRole("menuitem", { name: "複製一份" })), close: () => tap(page.locator(".toast-dismiss")) },
  // Last: it installs a stand-in for the AI service for the rest of the run. phoneAiPanel.mjs checks what the panel does.
  { id: "ai", name: "AI 停靠面板", card: ".ui-sheet-dock", base: aiNote, open: () => tap(button("問 AI 這則筆記")), field: ".ui-sheet-dock__body .note-ai-input",
    change: () => tap(button("全螢幕")), back: () => tap(button("半版")), close: () => tap(page.locator(".ui-sheet-dock .ui-sheet-header__actions button").last()) },
];

async function runPanel(panel) {
  const step = (name, of, action) => measure(page, name, of, action, panel.ownPace);
  const targets = (field) => ({ card: panel.card, ...(field && !panel.inPage ? { field } : {}), ...panel.inPage });
  const label = (what) => `${panel.id} · ${what}`;
  await panel.base();
  if (panel.open) {
    await step(label("open"), targets(panel.field), panel.open);
    await page.locator(panel.card).first().waitFor({ timeout: 10_000 });
    await settled();
    // Nothing else touched yet: a change of height or a tap in between would refresh what the panel remembers of its place.
    await step(label("turn right after opening"), targets(panel.field), () => page.setViewportSize({ width: SIZE.height, height: SIZE.width }));
    await step(label("turn back right after opening"), targets(panel.field), () => page.setViewportSize(SIZE));
  }
  if (panel.field) {
    const field = page.locator(panel.field).first();
    for (const [kind, bring] of Object.entries(KEYBOARDS)) {
      await field.evaluate((el) => el.blur());
      await settled();
      await step(label(`tap the field, keyboard up, ${kind}`), targets(panel.field), async () => { await field.tap(); await bring(page, true); });
      check(label(`the field is above the keyboard, ${kind}`), await field.evaluate((el) => el.getBoundingClientRect().top < visualViewport.offsetTop + visualViewport.height), "covered");
      await step(label(`keyboard down, ${kind}`), targets(panel.field), () => bring(page, false));
    }
    // The field still has the focus: the screen turns under it.
    await step(label("turn with the field focused"), targets(panel.field), () => page.setViewportSize({ width: SIZE.height, height: SIZE.width }));
    await step(label("turn back with the field focused"), targets(panel.field), () => page.setViewportSize(SIZE));
  }
  if (panel.change) {
    await step(label("change height"), targets(panel.changedField ?? panel.field), panel.change);
    await settled();
    if (panel.changedField) {
      const other = page.locator(panel.changedField).first();
      for (const [kind, bring] of Object.entries(KEYBOARDS)) {
        await other.evaluate((el) => el.blur());
        await settled();
        await step(label(`second field, keyboard up, ${kind}`), targets(panel.changedField), async () => { await other.tap(); await bring(page, true); });
        await step(label(`second field, keyboard down, ${kind}`), targets(panel.changedField), () => bring(page, false));
      }
    }
    if (panel.back) { await step(label("change height back"), targets(panel.field), panel.back); await settled(); }
  }
  // Turning the screen is the browser drawing a new window: one move at most, whatever the new layout is.
  await step(label("turn to landscape"), targets(panel.field), () => page.setViewportSize({ width: SIZE.height, height: SIZE.width }));
  await step(label("turn back"), targets(panel.field), () => page.setViewportSize(SIZE));
  if (!panel.noOpen) await step(label("close"), targets(panel.field), panel.close ?? escape);
}

// Two fields with the keyboard already up: the panel must not move because the focus did.
async function focusSwitch() {
  await todoRow();
  await tap(page.locator(".cal-todo .tk-row .tk-main, .cal-todo .tk-row"));
  await page.locator(".tk-sheet-title").waitFor();
  await settled();
  await tap(deadlineRow());
  await settled();
  await tap(button("選日期…", page.locator("dialog[open]")));
  const date = page.locator("dialog[open] .ui-datepicker-input").first();
  if (!(await date.count())) { check("task · the date field is there", false, "no .ui-datepicker-input"); return; }
  await date.scrollIntoViewIfNeeded();
  await settled();
  for (const [kind, bring] of Object.entries(KEYBOARDS)) {
    const title = page.locator(".tk-sheet-title");
    await title.tap(); await bring(page, true); await settled();
    await date.scrollIntoViewIfNeeded(); await settled();
    await measure(page, `task · from one field to the other, keyboard up, ${kind}`, { card: sheet("tk-sheet") }, () => date.tap());
    await bring(page, false); await date.evaluate((el) => el.blur()); await settled();
  }
}

// The window itself changing (Android's keyboard, a turned screen): with reduced motion not even one frame at a wrong place.
async function reducedWindow(panel) {
  await panel.base();
  if (panel.open) { await panel.open(); await page.locator(panel.card).first().waitFor({ timeout: 10_000 }); await settled(); }
  const field = page.locator(panel.field).first();
  for (const [what, action] of [
    ["keyboard up", async () => { await field.tap(); await windowKeyboard(page, true); }], ["keyboard down", () => windowKeyboard(page, false)],
    ["turn", () => page.setViewportSize({ width: SIZE.height, height: SIZE.width })], ["turn back", () => page.setViewportSize(SIZE)],
  ]) {
    const frames = await sampleFrames(page, [panel.card], action);
    for (const [edge, side] of [["top", 0], ["bottom", 1]]) {
      const seen = frames.map((f) => f.boxes[0]?.[side]).filter((v) => v !== undefined).map(Math.round).filter((v, i, a) => i === 0 || Math.abs(v - a[i - 1]) > 2);
      check(`reduced motion: ${panel.id} · ${what}: ${edge} goes straight there`, seen.length <= 2, seen.join(" → "));
    }
  }
}

// Reduced motion: the panel is at its place at once. No animation or transition runs on it or around it.
async function reducedMotion(panel) {
  await panel.base();
  for (const [what, action] of [["open", panel.open], ["change height", panel.change], ["close", panel.noOpen ? null : panel.close ?? escape]]) {
    if (!action) continue;
    const frames = await sampleFrames(page, [panel.card], action);
    for (const [edge, side] of [["top", 0], ["bottom", 1]]) {
      const seen = frames.map((f) => f.boxes[0]?.[side]).filter((v) => v !== undefined).map(Math.round).filter((v, i, a) => i === 0 || Math.abs(v - a[i - 1]) > 2);
      check(`reduced motion: ${panel.id} · ${what}: ${edge} is not animated`, seen.length <= (what === "change height" ? 3 : 2), seen.join(" → "));
    }
  }
}

const chosen = PANELS.filter((p) => !only || only.includes(p.id));
const session = cpu > 1 ? await context.newCDPSession(page) : null;
await session?.send("Emulation.setCPUThrottlingRate", { rate: cpu });
for (const panel of chosen) {
  try { await runPanel(panel); }
  catch (error) { check(`${panel.id}: the run finished`, false, String(error).split("\n").slice(0, 4).join(" ")); }
}
if (!only || only.includes("task")) await focusSwitch().catch((error) => check("focus switch: the run finished", false, String(error).slice(0, 300)));
if (cpu === 1) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const panel of chosen.filter((p) => !p.noOpen)) {
    try { await reducedMotion(panel); }
    catch (error) { check(`reduced motion: ${panel.id}: the run finished`, false, String(error).split("\n")[0]); }
  }
  for (const panel of chosen.filter((p) => ["place", "ai"].includes(p.id))) {
    try { await reducedWindow(panel); }
    catch (error) { check(`reduced motion, window: ${panel.id}: the run finished`, false, String(error).split("\n")[0]); }
  }
}
check("no page errors", errors.length === 0, errors.join(" | "));
if (flag("--json")) writeFileSync(flag("--json"), JSON.stringify(records, null, 1));
if (cpu > 1) for (const panel of chosen) {
  const mine = records.filter((r) => r.label.startsWith(`${panel.id} · `));
  if (mine.length) console.log(`frames ${panel.id}: ${mine.reduce((n, r) => n + r.long, 0)} over 34ms, longest ${Math.max(...mine.map((r) => r.worst))}ms (${mine.length} actions)`);
}
await browser.close();
site.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed in ${Math.round((Date.now() - started) / 1000)}s`);
process.exit(failed === 0 ? 0 : 1);
