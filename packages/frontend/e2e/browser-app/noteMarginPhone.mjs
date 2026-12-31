#!/usr/bin/env node
// 「有關」 measured in a real engine (Chromium): a phone window, 390×844, and for long titles a 1440 desktop window too.
//   1. under the note's text there is only the list of sub-notes; the header's 「資訊」 pulls up a bottom sheet at
//      half height, with its ＋ in reach; opening, raising and closing it (×, drag, Back) leave the note where it
//      was read, and Back leaves the sheet before the note;
//   1b. typing in the note while the sheet is at half (keyboard emulated by a shorter window) closes the sheet, and
//      the line typed is in sight;
//   2. on a PDF note and a handwriting note the sheet is over the page, which keeps its size;
//   3. the tag card's name in it sits on its row's centre line;
//   3b. a link in it opens that note with the sheet gone, and Back returns to the place read; a full-screen board's
//      「資訊」 opens the same sheet;
//   4. long titles in its sentences wrap inside the column, and 「、」「。」 stay on the line their name ends on (390 and 1440);
//   5. the desktop panel scrolled down, its ＋ still shows the list it opens, whose second lines read as secondary (1440);
//   6. with AI on, 「有關」 and 「AI」 are two separate tabs, not one word (1440, and a touch tablet where they share the row).
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/noteMarginPhone.mjs [--dir dist-browser]
// Back is measured on the history path (CloseWatcher removed). Emulation, not a device: a finger, the on-screen keyboard and a real phone's bars are not tested here.
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";
import { IDS } from "../layout-audit/seed.mjs";
import { uploadPdf } from "./lib/pdfNote.mjs";

const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `  (${detail})` : ""}`); if (!ok) failures.push(what); };
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TARGET = id(951), INK = id(952), PDF = id(953);

/** A PDF of `pages` blank pages, 300 × 400 points. */
function smallPdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i} 0 R`).join(" ")}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>")];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}
const flag = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);

const LONG = id(954);
/** Titles of 20, 28 and 44 characters: each is longer than what is left of a line, the last longer than a line. */
const LONG_TITLES = [20, 28, 44].map((n) => "很長的標題".repeat(9).slice(0, n));

/** Wait for 「有關」 to name the long titles, then measure each name and the mark after it. */
async function longTitles(page, call, root, where, reveal = async () => {}) {
  for (const [i, title] of LONG_TITLES.entries()) await call("POST", "/api/nodes", { id: id(980 + i), title, markdown: "" });
  await call("POST", "/api/nodes", { id: LONG, title: "長標題", markdown: `見 ${LONG_TITLES.map((t) => `[[${t}]]`).join("、")}。` });
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${LONG}&lens=editor`);
  await reveal();
  await page.locator(`${root} .note-margin-name`).nth(LONG_TITLES.length - 1).waitFor({ state: "attached", timeout: 60_000 });
  await page.waitForTimeout(800);
  const fit = await page.evaluate((root) => {
    const margin = document.querySelector(`${root} .note-margin`);
    const rects = (node) => { const range = document.createRange(); range.selectNodeContents(node); return [...range.getClientRects()].filter((r) => r.width > 0); };
    const texts = (el) => { const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const out = []; while (walker.nextNode()) out.push(walker.currentNode); return out; };
    // Every character of the sentences in reading order, with where it was drawn.
    const chars = texts(margin.querySelector(".note-margin-prose")).flatMap((node) => [...node.data].map((char, at) => {
      const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1);
      return { char, box: range.getClientRects()[0] };
    })).filter((c) => c.box?.width > 0);
    const lineStarts = chars.filter((c, i) => i > 0 && "、。".includes(c.char) && c.box.top - chars[i - 1].box.top > 4).map((c) => c.char);
    return {
      edge: Math.round(margin.getBoundingClientRect().right),
      right: Math.round(Math.max(...[...margin.querySelectorAll(".note-margin-name")].flatMap(rects).map((r) => r.right))),
      marks: chars.filter((c) => "、。".includes(c.char)).length,
      lineStarts,
    };
  }, root);
  check(fit.right <= fit.edge + 1, `${where}: long titles stay inside 「有關」`, JSON.stringify(fit));
  check(fit.marks >= 2 && fit.lineStarts.length === 0, `${where}: no 「、」 or 「。」 starts a line`, JSON.stringify(fit));
}

/** The desktop's side panel scrolled to its foot, then its ＋ pressed: the list it opens must be on the screen. */
async function addAfterScrolling(page, call) {
  const node = id(990);
  await call("POST", "/api/nodes", { id: node, title: "捲下去再按", markdown: "內容。", tag_ids: [IDS.projectTag] });
  for (let n = 1; n <= 9; n++) await call("POST", "/api/nodes", { id: id(990 + n), title: `捲動 ${n}`, markdown: `第 ${n} 次複習 [[捲下去再按]]，這一句寫得長一點，讓右側面板排成好幾行，好讓它可以往下捲。` });
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${node}&lens=editor`);
  await page.locator(".info-panel .note-margin-quote").nth(4).waitFor({ timeout: 60_000 });
  await page.locator(".info-panel .note-margin-more").click();
  await page.waitForTimeout(800);
  const scrolled = await page.evaluate(() => { const panel = document.querySelector(".info-panel"); panel.scrollTop = panel.scrollHeight; return Math.round(panel.scrollTop); });
  check(scrolled >= 150, "1440: the side panel scrolls far enough for the check", `scrollTop ${scrolled}`);
  await page.locator(".info-panel .note-margin-add").click();
  await page.locator(".info-panel .note-margin-actions").waitFor({ state: "attached" });
  await page.waitForTimeout(300);
  const seen = await page.evaluate(() => {
    const list = document.querySelector(".info-panel .note-margin-actions");
    const buttons = [...list.querySelectorAll("button")];
    const first = buttons[0].getBoundingClientRect();
    const hit = document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2);
    const box = list.getBoundingClientRect();
    return { top: Math.round(box.top), bottom: Math.round(box.bottom), reached: !!hit && buttons[0].contains(hit) };
  });
  check(seen.top >= 0 && seen.bottom <= 900 && seen.reached, "1440: ＋ pressed after scrolling down shows its list on the screen", JSON.stringify(seen));
  // The grey line under 「播放簡報」 (and its like) reads as secondary text, not as a second title.
  const weights = await page.evaluate(() => [...document.querySelectorAll(".info-panel .note-margin-action-name")].map((line) => {
    const label = getComputedStyle(line.parentElement), own = getComputedStyle(line);
    return { line: line.textContent, weight: Number(own.fontWeight), color: own.color, labelColor: label.color };
  }));
  check(weights.length > 0 && weights.every((w) => w.weight <= 400 && w.color !== w.labelColor), "1440: an action's second line is secondary text", JSON.stringify(weights));
  if (flag("--shot")) await page.screenshot({ path: flag("--shot") });
}

/** AI switched on: the two tabs of the panel's top row keep apart, and on touch each is a finger wide. */
async function aiTabs(page, call, where, touch) {
  await call("PATCH", "/api/workspace/modules", { module: "ai", imported: true });
  await call("POST", "/api/nodes", { id: id(975), title: "兩個分頁", markdown: "內容。" });
  await waitSaved(page);
  await page.goto(`${site.base}?view=notes&node=${id(975)}&lens=editor`);
  await page.locator(".info-panel #info-tab-ai").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(800);
  const row = await page.evaluate(() => {
    const panel = document.querySelector(".info-panel").getBoundingClientRect();
    const tabs = ["related", "ai"].map((t) => document.getElementById(`info-tab-${t}`));
    const [a, b] = tabs.map((el) => el.getBoundingClientRect());
    // The drawn words, not the buttons: a full-width cell may touch its neighbour, its word may not.
    const word = (el) => { const range = document.createRange(); range.selectNodeContents(el.lastChild); return range.getBoundingClientRect(); };
    const [wa, wb] = tabs.map(word);
    return { between: Math.round(wb.left - wa.right), widths: [Math.round(a.width), Math.round(b.width)], inset: Math.round(wa.left - panel.left) };
  });
  check(row.between >= 16, `${where}: 「有關」 and 「AI」 are apart`, JSON.stringify(row));
  if (touch) check(Math.min(...row.widths) >= 44 && row.inset >= 16, `${where}: each tab is a finger wide and off the panel's edge`, JSON.stringify(row));
}

const api = (page) => (method, path, body) => page.evaluate(async ({ method, path, body }) => {
  const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
  return r.status === 204 ? null : r.json();
}, { method, path, body });

const browser = await launch();
const site = await startSite(flag("--dir") ?? "dist-browser");
try {
  const { page, errors } = await openApp(browser, site, { id: "390", device: "Pixel 5", mobile: true, width: 390, height: 844 });
  const call = api(page);
  // Back as a test can press it: without CloseWatcher a surface takes Back through the history (hooks/useEscapeKey).
  // With it, Back is the system's close request, which Playwright cannot send.
  await page.addInitScript(() => { delete window.CloseWatcher; });
  const open = async (node, text) => {
    await page.goto(`${site.base}?view=notes&node=${node}&lens=editor`);
    if (text) await page.getByText(text).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
  };
  const sheet = page.locator(".note-info-sheet");
  const info = async () => {
    await page.getByRole("button", { name: "資訊", exact: true }).filter({ visible: true }).first().click();
    await sheet.waitFor({ state: "attached", timeout: 60_000 });
    await sheet.locator(".note-margin").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(600);
  };
  // Where the note is read: every box that scrolls in it, and the page.
  const place = () => page.evaluate(() => [document.scrollingElement, document.querySelector(".obsidian-main.note-document")].map((el) => Math.round(el?.scrollTop ?? -1)));

  // A note long enough to scroll, linked from nine notes, with a tag and a child note.
  const body = `見 [[第 1 週]]。\n\n${Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 段，二分搜尋的筆記。`).join("\n\n")}`;
  await call("POST", "/api/nodes", { id: TARGET, title: "二分搜尋", markdown: body, tag_ids: [IDS.projectTag] });
  for (let n = 1; n <= 9; n++) await call("POST", "/api/nodes", { id: id(960 + n), title: `第 ${n} 週`, markdown: `這週複習 [[二分搜尋]] 的第 ${n} 種寫法。` });
  await call("POST", "/api/nodes", { id: id(970), title: "子筆記甲", markdown: "", parent_id: TARGET });
  // A handwriting note (ink_data), nothing related.
  await call("POST", "/api/nodes", { id: INK, title: "沒有關聯的手寫", markdown: "" });
  await call("PUT", `/api/nodes/${INK}/attributes/ink_data`, { value: JSON.stringify({ version: 1, erased: {}, page: { width: 1000 }, strokes: [] }), value_type: "text" });
  // A PDF note (pdf_url), nothing related.
  const url = await uploadPdf(page, smallPdf(2), "lecture.pdf");
  await call("POST", "/api/nodes", { id: PDF, title: "沒有關聯的 PDF", markdown: "" });
  await call("PUT", `/api/nodes/${PDF}/attributes/pdf_url`, { value: url, value_type: "text" });
  await waitSaved(page);

  // 1 — nothing under the note but its sub-notes; the sheet, and the place read.
  await open(TARGET, "第 1 段");
  await page.getByText("子筆記甲").first().waitFor({ timeout: 60_000 });
  const under = await page.evaluate(() => {
    const column = document.querySelector(".obsidian-main.note-document");
    return { margin: column.querySelectorAll(".note-margin, .note-margin-add, .info-panel").length, none: column.textContent.includes("還沒有跟這篇有關的東西") };
  });
  check(under.margin === 0 && !under.none, "under the note there is no 「有關」, only its sub-notes", JSON.stringify(under));
  await page.evaluate(() => { for (const el of [document.scrollingElement, document.querySelector(".obsidian-main.note-document")]) el.scrollTop = 300; });
  await page.waitForTimeout(500);
  const read = await place();
  check(read.some((top) => top > 0), "the note is scrolled for the check", JSON.stringify(read));
  const same = async (what) => { const now = await place(); check(JSON.stringify(now) === JSON.stringify(read), `${what}: the note stays where it was read`, `${JSON.stringify(read)} → ${JSON.stringify(now)}`); };

  await info();
  const half = await page.evaluate(() => {
    const sheet = document.querySelector(".note-info-sheet"), add = sheet.querySelector(".note-margin-add");
    const box = add.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return { height: sheet.dataset.height, top: Math.round(sheet.getBoundingClientRect().top), reached: !!hit && add.contains(hit) };
  });
  check(half.height === "half" && half.top >= 844 * 0.3 && half.reached, "「資訊」 opens the sheet at half height with its ＋ in reach", JSON.stringify(half));
  await same("opened");
  const shortest = await page.evaluate(() => Math.min(...[...document.querySelectorAll(".note-info-sheet .note-margin-sentence")].map((el) => Math.round(el.getBoundingClientRect().height))));
  check(shortest >= 44, "each sentence that links here is a finger tall", `shortest ${shortest} px`);
  // The tag card's name on its row's centre line.
  const tagRow = await page.evaluate(() => {
    const name = document.querySelector(".note-info-sheet .tag-card-name");
    const row = name?.parentElement;
    if (!name || !row) return null;
    const label = [...name.querySelectorAll("*")].find((el) => el.textContent?.trim() === "專案" && !el.children.length) ?? name;
    const a = label.getBoundingClientRect(), b = row.getBoundingClientRect();
    return { off: Math.round(Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2)), label: Math.round(a.height), row: Math.round(b.height) };
  });
  check(!!tagRow && tagRow.off <= 2, "the tag card's name is on its row's centre line", JSON.stringify(tagRow));
  await sheet.getByRole("button", { name: "全螢幕" }).click();
  await page.waitForTimeout(500);
  const raised = Math.round((await sheet.boundingBox()).y);
  check(raised < 120, "the sheet is raised to nearly the whole screen", `top ${raised}`);
  await same("raised");
  await sheet.getByRole("button", { name: "關閉" }).click();
  await sheet.waitFor({ state: "detached" });
  await same("closed by ×");

  await info();
  const handle = await sheet.locator(".ui-sheet-handle").boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + 200, { steps: 5 });
  await page.mouse.up();
  check(await sheet.waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false), "dragged down, the sheet closes");
  await same("closed by a drag");

  await info();
  const address = page.url();
  await page.goBack();
  check(await sheet.waitFor({ state: "detached", timeout: 5_000 }).then(() => true, () => false) && page.url() === address, "Back closes the sheet and stays on the note", page.url());
  await page.waitForTimeout(500);
  await same("closed by Back");

  // 3b — a link in the sheet, and Back.
  await info();
  await sheet.locator(".note-margin-name", { hasText: "第 1 週" }).click();
  await page.waitForURL(new RegExp(id(961)));
  await page.waitForTimeout(800);
  check((await sheet.count()) === 0, "a followed link leaves no sheet over the next note");
  await page.goBack();
  await page.waitForURL(new RegExp(TARGET));
  await page.waitForTimeout(1500);
  check((await sheet.count()) === 0, "Back does not bring the sheet back");
  await same("after a link and Back");

  // A full-screen board has 「資訊」 in its title's sheet.
  await page.goto(`${site.base}?view=notes&node=${TARGET}&lens=canvas`);
  await page.locator(".board-note-title").click({ timeout: 60_000 });
  await page.locator(".board-note-sheet").getByRole("button", { name: "資訊", exact: true }).click();
  await sheet.locator(".note-margin").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(600);
  const overBoard = await page.evaluate(() => {
    const close = document.querySelector(".note-info-sheet [data-dismiss]").getBoundingClientRect();
    const hit = document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2);
    return { titleSheet: !!document.querySelector(".board-note-sheet"), reached: !!hit?.closest(".note-info-sheet [data-dismiss]") };
  });
  check(!overBoard.titleSheet && overBoard.reached, "a full-screen board's 「資訊」 opens the same sheet over the board", JSON.stringify(overBoard));

  // 2 — a PDF note and a handwriting note: the sheet is over the page, which keeps its size.
  for (const [what, node] of [["PDF", PDF], ["handwriting", INK]]) {
    await open(node);
    await page.locator(".obsidian-main.note-document .obsidian-tiptap-wrap--media").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(500);
    const size = () => page.evaluate(() => { const r = document.querySelector(".obsidian-main.note-document .obsidian-tiptap-wrap--media").getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; });
    const before = await size();
    await info();
    const during = await size();
    check(JSON.stringify(before) === JSON.stringify(during), `a ${what} note's page keeps its size under the sheet`, `${JSON.stringify(before)} → ${JSON.stringify(during)}`);
    await sheet.getByRole("button", { name: "關閉" }).click();
  }
  // 1b — the sheet open at half. Scrolling the note keeps it; a line above it tapped leaves it before anything is
  // typed, so the caret is in sight. Then the keyboard up (the window shrinks: emulated) and three lines typed.
  await open(TARGET, "第 1 段");
  await info();
  const tapAt = await page.evaluate(() => {
    const top = document.querySelector(".note-info-sheet").getBoundingClientRect().top;
    const line = [...document.querySelectorAll(".obsidian-main.note-document .cm-content .cm-line")]
      .map((el) => el.getBoundingClientRect()).find((r) => r.height > 0 && r.top > 120 && r.bottom < top - 10);
    return line ? { x: Math.round(line.left + 20), y: Math.round(line.top + line.height / 2) } : null;
  });
  check(!!tapAt, "a line of the note shows above the half sheet", JSON.stringify(tapAt));
  if (tapAt) {
    await page.mouse.move(tapAt.x, tapAt.y);
    await page.mouse.wheel(0, 60);
    await page.waitForTimeout(400);
    check((await sheet.count()) === 1, "scrolling the note keeps the sheet");
    await page.mouse.wheel(0, -60);
    await page.waitForTimeout(400);
    const gone = () => sheet.waitFor({ state: "detached", timeout: 3_000 }).then(() => true, () => false);
    await page.touchscreen.tap(tapAt.x, tapAt.y);
    check(await gone(), "a tap in the note's text leaves the sheet, before anything is typed");
    // Again, with the caret already in the note: 「資訊」, then the same tap.
    await info();
    await page.touchscreen.tap(tapAt.x, tapAt.y);
    check(await gone(), "「資訊」 opened again, the next tap in the text leaves it too");
    await info();
    await page.locator(".obsidian-title-input").tap();
    check(await gone(), "a tap in the title leaves the sheet");
    await info();
    await page.locator(".obsidian-main.note-document .cm-content .cm-line", { hasText: "第 1 週" }).tap();
    await gone();
    await page.waitForTimeout(400);
    await page.setViewportSize({ width: 390, height: 544 }); // a 300 px keyboard
    await page.waitForTimeout(400);
    await page.keyboard.press("End");
    for (const text of ["打字第一行", "打字第二行", "打字第三行"]) { await page.keyboard.press("Enter"); await page.keyboard.insertText(text); }
    await page.waitForTimeout(800);
    const typed = await page.evaluate(() => {
      const line = [...document.querySelectorAll(".cm-content .cm-line")].find((el) => el.textContent === "打字第三行");
      const r = line?.getBoundingClientRect();
      const hit = r && document.elementFromPoint(r.left + 10, (r.top + r.bottom) / 2);
      return { sheet: !!document.querySelector(".note-info-sheet"), top: r && Math.round(r.top), bottom: r && Math.round(r.bottom), height: innerHeight, seen: !!hit && line.contains(hit) };
    });
    check(!typed.sheet && typed.top >= 0 && typed.bottom <= typed.height && typed.seen, "typing in the note with the sheet at half: the sheet leaves and the line typed is in sight", JSON.stringify(typed));
    await page.setViewportSize({ width: 390, height: 844 });
  }

  // 4 — long titles, on the phone and in the desktop's side panel.
  await longTitles(page, call, ".note-info-sheet", "390", info);
  const desktop = await openApp(browser, site, { id: "1440", width: 1440, height: 900 });
  await longTitles(desktop.page, api(desktop.page), ".info-panel", "1440");
  await addAfterScrolling(desktop.page, api(desktop.page));
  await aiTabs(desktop.page, api(desktop.page), "1440", false);
  errors.push(...desktop.errors);
  const tablet = await openApp(browser, site, { id: "tablet", width: 1204, height: 714, touch: true });
  await aiTabs(tablet.page, api(tablet.page), "tablet", true);
  errors.push(...tablet.errors);
  check(errors.length === 0, "no page errors", errors.join(" | "));
} catch (error) {
  check(false, "the script ran to the end", String(error?.stack ?? error).slice(0, 400));
}
await browser.close();
await site.close?.();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
