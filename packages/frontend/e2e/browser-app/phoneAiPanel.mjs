#!/usr/bin/env node
// The AI conversation in its two frames (browser app, real engine):
//   node e2e/browser-app/phoneAiPanel.mjs [--dir dist-browser] [--shots <folder>]
// 400px wide (touch): open a note, open the AI from the top bar's ✦, ask with a starter, collapse to the bar, type in the
// note, tap the bar, and the turn is still there; full ↔ half ↔ bar by the header, by Esc and by dragging; the Info screen has no AI tab.
// 1280px: the AI is the right panel's tab, the composer at its bottom, the same conversation.
// The AI service is a stand-in: the page's /api/ai/panel-chat* calls are answered here (the browser app has no AI role),
// as an AI that connects by itself (no streaming): the question waits, then the test answers it. Nothing else is faked.
// 400×800 touch window, not a phone. The keyboard is simulated both ways: only the visual viewport shrinks, or the window does (Android).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { AI_STAND_IN } from "./helpers/aiStandIn.mjs";
import { keyboard, measurePanelMotion, windowKeyboard } from "./helpers/panelMotion.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const flag = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const site = await serve(resolve(here, "../..", flag("--dir") ?? "dist-browser"));
const shots = flag("--shots");
if (shots) mkdirSync(shots, { recursive: true });
const browser = await playwright.chromium.launch();
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

async function open(viewport, label, mobile) {
  const context = await browser.newContext({ viewport, locale: "zh-TW", deviceScaleFactor: 2, ...(mobile ? { isMobile: true, hasTouch: true } : {}) });
  await context.addInitScript(AI_STAND_IN);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
    const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [path, method, body]);
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const note = (await api("/api/nodes", "POST", { title: `AI 面板 ${label}`, markdown: "這是一則用來試問 AI 的筆記。" })).json;
  await api("/api/workspace/modules", "PATCH", { module: "ai", imported: true });
  for (let i = 0; i < 60; i++) { const st = await api("/api/browser-app/state"); if (!st.json.unsaved && st.json.lastSavedAt !== null) break; await page.waitForTimeout(400); }
  await page.goto(`${site.base}?view=notes&node=${note.id}`);
  await page.locator(".obsidian-title-input").first().waitFor({ state: "visible", timeout: 60_000 });
  await page.waitForTimeout(800);
  const shot = (name) => shots ? page.screenshot({ path: join(shots, `${label}-${name}.png`) }) : null;
  return { page, context, errors, shot, note };
}
const LONG = "## 標題小錯\n\n**重點**：" + "這是一段很長的回答，用來確認對話只在自己的區域裡捲動。".repeat(6) + "\n\n" + Array.from({ length: 14 }, (_, i) => `- 第 ${i + 1} 項建議`).join("\n") + "\n\n最後一行：成建議，讓你逐項審核。";
// The conversation scrolls inside its own area: between what is above it (the tab row / the panel's header) and the box,
// never under either, and a long answer makes that area scroll instead of the page or the box.
async function checkThreadArea(page, name, aboveSelector) {
  const m = await page.evaluate((above) => {
    const r = (sel) => { const el = document.querySelector(sel); return el ? el.getBoundingClientRect() : null; };
    const thread = document.querySelector(".note-ai-thread");
    return { thread: r(".note-ai-thread"), composer: r(".note-ai-composer"), above: r(above), scrolls: thread.scrollHeight > thread.clientHeight + 4, turn: r(".note-ai-turn:last-of-type") };
  }, aboveSelector);
  check(`${name}: the conversation sits between the top row and the box, not under either`,
    m.thread && m.composer && m.above && m.thread.top >= m.above.bottom - 1 && m.thread.bottom <= m.composer.top + 1,
    `above ${Math.round(m.above?.bottom)}, thread ${Math.round(m.thread?.top)}–${Math.round(m.thread?.bottom)}, box ${Math.round(m.composer?.top)}`);
  check(`${name}: a long answer scrolls inside the conversation area and starts at its question`, m.scrolls && m.turn.top >= m.thread.top - 2 && m.turn.top < m.thread.top + 40);
}
const dock = (page) => page.locator(".ui-sheet-dock");
const height = (page) => dock(page).getAttribute("data-height").catch(() => null);

// A correct final position can hide a round trip. Sample from before the tap through settling.
function measureMotion(page, label, action, appears = false) {
  return measurePanelMotion(page, check, label, {
    note: { selector: '.md-editor-cm .cm-line', fixed: true },
    panel: { selector: '.ui-sheet-dock', appears },
    input: { selector: '.note-ai-input', appears },
  }, action);
}

// ── 400px ─────────────────────────────────────────────────────────────────────
try {
  const { page, context, errors, shot } = await open({ width: 400, height: 800 }, "phone", true);
  const aiButton = page.getByRole("button", { name: "問 AI 這則筆記" });
  check("the ✦ button is in the note's top bar, not in a menu", await aiButton.isVisible() && await page.locator(".note-actions").getByRole("button", { name: "問 AI 這則筆記" }).count() === 1);
  check("no panel yet: the bar exists only after it was opened", await dock(page).count() === 0);
  await shot("0-note");
  await measureMotion(page, 'tap AI', async () => {
    await aiButton.tap();
    await dock(page).waitFor({ timeout: 30_000 });
  }, true);
  check("it opens at half height", (await height(page)) === "half");
  const box = await dock(page).boundingBox();
  const title = await page.locator(".obsidian-title-input").first().boundingBox();
  check("the note stays visible above the panel", !!title && title.y + title.height < box.y, `title bottom ${Math.round(title?.y + title?.height)}, panel top ${Math.round(box.y)}`);
  check("empty state: three starters, no MCP anywhere", (await dock(page).getByRole("list", { name: "可以這樣開始" }).getByRole("button").count()) === 3
    && !(await dock(page).innerText()).includes("MCP"));
  await shot("1-half-empty");
  await dock(page).getByRole("button", { name: "摘要這則筆記" }).tap();
  await dock(page).getByText("等你的電腦來接這個問題…").waitFor({ timeout: 15_000 });
  check("waiting says what it waits for, with a Cancel button", await dock(page).getByRole("button", { name: "取消" }).isVisible());
  await shot("2-waiting");
  await dock(page).getByRole("button", { name: "收起" }).or(dock(page).locator(".ui-sheet-header__actions button").last()).last().tap();
  await page.waitForFunction(() => document.querySelector(".ui-sheet-dock")?.getAttribute("data-height") === "bar");
  check("collapsing shows the bar with the short state", (await dock(page).innerText()).includes("等你的電腦"));
  await shot("3-bar-waiting");
  await page.evaluate(() => window.__answer("這則筆記很短：它是用來試問 AI 的。"));
  await dock(page).locator(".phone-ai-bar-text", { hasText: "這則筆記很短" }).waitFor({ timeout: 15_000 });
  check("the bar shows the first words of the answer", true);

  // The note above is still editable while the bar shows.
  const editor = page.locator(".md-editor-cm .cm-content").first();
  await editor.tap();
  await page.keyboard.type("，邊問邊寫");
  check("the note is editable while the bar shows", (await editor.innerText()).includes("邊問邊寫"));
  await shot("4-bar-editing");
  // With the editor focused its formatting row rides the keyboard and the bottom navigation is hidden: the bar sits on that row.
  const barBox = await dock(page).boundingBox();
  const row = await page.locator("[data-keyboard-bar]").first().boundingBox();
  check("with the editor focused the bar sits right above its formatting row", !!row && Math.abs(barBox.y + barBox.height - row.y) <= 2, `bar bottom ${Math.round(barBox.y + barBox.height)}, row top ${Math.round(row?.y)}`);
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(400);
  const barBox2 = await dock(page).boundingBox();
  const nav = await page.locator(".mobile-bottom-nav").boundingBox();
  check("with nothing focused the bar sits right above the bottom navigation", !!nav && Math.abs(barBox2.y + barBox2.height - nav.y) <= 2, `bar bottom ${Math.round(barBox2.y + barBox2.height)}, nav top ${Math.round(nav?.y)}`);

  await dock(page).locator(".phone-ai-bar-open").tap();
  await page.waitForTimeout(400);
  const composer = dock(page).getByRole("textbox", { name: "問 AI" });
  await measureMotion(page, 'tap AI input', async () => {
    await composer.tap();
    await keyboard(page, true);
  });
  const raised = await dock(page).boundingBox();
  const line = await page.locator('.md-editor-cm .cm-line').first().boundingBox();
  check('the first note line stays visible above the composer', raised.y >= line.y + line.height && Math.abs(raised.y + raised.height - 500) <= 2, `panel ${raised.y}, line bottom ${line.y + line.height}`);
  await shot('keyboard-up');
  await measureMotion(page, 'hide keyboard', () => keyboard(page, false));
  check('the half panel returns to its original position', Math.abs((await dock(page).boundingBox()).y - box.y) <= 2);
  // Android shortens the window for the keyboard. The panel goes straight to its place: it used to be pushed to the top by the
  // shorter window, ease down, and then take a second height once the keyboard was reported (the owner's phone, 2026-12-25).
  for (const [name, up] of [['window shortened by the keyboard', true], ['window back without the keyboard', false]]) {
    if (up) await composer.tap();
    await measurePanelMotion(page, check, name, {
      panel: { selector: '.ui-sheet-dock' },
      input: { selector: '.note-ai-input', leap: true },
    }, () => windowKeyboard(page, up));
  }
  check('the half panel is back in its place after the window', Math.abs((await dock(page).boundingBox()).y - box.y) <= 2);
  // A split screen shortens the window with no keyboard, and is taken for one. The panel must still come back above the navigation
  // when the person is done typing, whether a keyboard goes down then or there is none.
  const onNavigation = async (name) => {
    const panel = await dock(page).boundingBox(), bar = await page.locator('.mobile-bottom-nav').boundingBox();
    check(name, !!bar && Math.abs(panel.y + panel.height - bar.y) <= 2, `panel bottom ${Math.round(panel.y + panel.height)}, nav top ${Math.round(bar?.y)}`);
  };
  await windowKeyboard(page, true, 244);
  await composer.tap();
  await windowKeyboard(page, true, 200);
  await page.waitForTimeout(300); // typing
  await page.evaluate(() => document.activeElement?.blur());
  await windowKeyboard(page, false, 200);
  await page.waitForTimeout(400);
  await onNavigation('split screen: the panel is above the navigation once the keyboard is down');
  await composer.tap();
  await page.waitForTimeout(300);
  await page.evaluate(() => document.activeElement?.blur());
  await page.waitForTimeout(900);
  await onNavigation('split screen, no on-screen keyboard: the panel is above the navigation after typing');
  await windowKeyboard(page, false, 244);
  await page.waitForTimeout(400);
  check('the half panel is back in its place after the split', Math.abs((await dock(page).boundingBox()).y - box.y) <= 2);
  await composer.fill('草稿');
  await editor.tap();
  check('moving focus alone preserves the half panel', await height(page) === 'half');
  await page.keyboard.insertText('續寫');
  await page.waitForFunction(() => document.querySelector('.ui-sheet-dock')?.dataset.height === 'bar', null, { timeout: 3000 });
  check('editing keeps the note focused and puts the draft in the bar', await editor.evaluate(el => el === document.activeElement) && await composer.inputValue() === '草稿');
  await dock(page).evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  await composer.tap();
  await page.waitForFunction(() => !document.querySelector('[data-keyboard-bar]'));
  await composer.fill('草稿續寫');
  check('one tap edits the question in place', await height(page) === 'bar' && await composer.evaluate(el => el === document.activeElement));
  await shot('bar-draft');
  await dock(page).evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  await dock(page).locator('.phone-ai-bar-open').tap();
  check('editing yields to the note and reopening preserves the draft', await composer.inputValue() === '草稿續寫');
  await composer.fill("給我完整建議");
  await dock(page).getByRole("button", { name: "送出問題" }).tap();
  await dock(page).getByText("等你的電腦來接這個問題…").waitFor({ timeout: 15_000 });
  await page.evaluate((reply) => window.__answer(reply), LONG);
  check('a successful question releases the input', await composer.evaluate(el => el !== document.activeElement));
  await dock(page).getByText("成建議，讓你逐項審核").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(300);
  await checkThreadArea(page, "phone half", ".ui-sheet-header");
  await shot("5a-half-long-answer");
  check("tapping the bar opens half height with the turn still there", (await height(page)) === "half" && await dock(page).locator(".note-ai-text", { hasText: "這則筆記很短" }).count() > 0 && await dock(page).getByText("請幫我摘要這則筆記。").count() > 0);
  await shot("5-half-short-conversation");
  await dock(page).getByRole("button", { name: "全螢幕" }).tap();
  check("full screen on request", (await height(page)) === "full");
  await page.waitForTimeout(300);
  await checkThreadArea(page, "phone full", ".ui-sheet-header");
  await shot("6-full");
  await page.keyboard.press("Escape");
  check("Esc: full → half", (await height(page)) === "half");
  await page.keyboard.press("Escape");
  check("Esc: half → bar", (await height(page)) === "bar");
  await page.keyboard.press("Escape");
  check("Esc at the bar leaves it", (await height(page)) === "bar");

  // Drag the handle: up from the bar to half, to full, and back down.
  const drag = async (dy) => {
    // Esc updates data-height before the handle reaches its new hit target.
    await dock(page).evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    const handle = await dock(page).locator(".ui-sheet-handle").boundingBox();
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + dy, { steps: 6 }); await page.mouse.up();
  };
  await drag(-80); check("dragging the handle up: bar → half", (await height(page)) === "half");
  await drag(-80); check("dragging up again: half → full", (await height(page)) === "full");
  await drag(80); await drag(80); check("dragging down twice: back to the bar", (await height(page)) === "bar");
  await dock(page).evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  await measureMotion(page, 'type in bar', async () => {
    await composer.tap();
    await keyboard(page, true);
  });
  await composer.fill('1/2 https://example.org');
  check('fractions and links do not open commands', !await page.locator('.note-ai-commands').count());
  const unmatched = '保留這句 /zzzz9999';
  await composer.fill(unmatched);
  const plus = page.getByRole('button', { name: '資料來源與指令' });
  await plus.tap();
  check('plus ignores an unmatched slash query and preserves the draft',
    await page.getByRole('option', { name: '加入圖片' }).isVisible() && await composer.inputValue() === unmatched);
  await plus.tap();
  await composer.fill('直接從底部提問 /角色');
  await page.getByRole('option', { name: /數學助教/ }).waitFor({ timeout: 5000 });
  await shot('bar-commands');
  await page.getByRole('option', { name: /小助手/ }).tap();
  check('phone command keeps the question', (await composer.inputValue()).trim() === '直接從底部提問');
  await dock(page).getByRole('button', { name: '送出問題' }).tap();
  await page.waitForFunction(() => window.__ai.turns.at(-1)?.text === '直接從底部提問', null, {timeout: 5000});
  await keyboard(page, false);
  check('the bar sends without expanding', await height(page) === 'bar' && await composer.inputValue() === '');

  // System Back (the browser's close request, which Playwright cannot send) is covered in src/test/phoneAiPanel.test.tsx.

  // The Info button opens the column 「有關」 from the right edge, over the AI bar. The AI has one way in on the phone: its own button.
  await page.getByRole("button", { name: "資訊" }).first().tap();
  await page.locator(".ui-drawer").waitFor({ timeout: 15_000 });
  check("the info column has no AI in it", (await page.locator(".ui-drawer").getByRole("tab").count()) === 0 && (await page.locator(".ui-drawer").getByRole("textbox", { name: "問 AI" }).count()) === 0);
  await shot("7-info");
  check("no page errors (400px)", errors.length === 0, errors.join(" | "));
  await context.close();
} catch (error) { check("the 400px run finished", false, String(error).slice(0, 300)); }

// ── 1280px ────────────────────────────────────────────────────────────────────
try {
  const { page, context, errors, shot } = await open({ width: 1280, height: 800 }, "desktop", false);
  await page.getByRole("tab", { name: "AI" }).first().click();
  await page.getByRole("textbox", { name: "問 AI" }).waitFor({ timeout: 30_000 });
  check("the AI is the info panel's tab; no bottom panel", (await dock(page).count()) === 0 && (await page.getByRole("button", { name: "問 AI 這則筆記" }).count()) === 0);
  const composer = await page.getByRole("textbox", { name: "問 AI" }).boundingBox();
  check("the composer sits at the bottom of the panel", composer.y > 800 * 0.7, `y ${Math.round(composer.y)}`);
  await shot("0-empty");
  await page.getByRole("button", { name: "找相關筆記" }).click();
  await page.getByText("等你的電腦來接這個問題…").waitFor({ timeout: 15_000 });
  await page.evaluate(() => window.__answer("沒有找到相關的筆記。"));
  await page.getByText("沒有找到相關的筆記。").waitFor({ timeout: 15_000 });
  await shot("1-answered");
  await page.getByRole("textbox", { name: "問 AI" }).fill("為什麼這組方程有解，卻不唯一？");
  await page.keyboard.press("Enter");
  await page.getByText("等你的電腦來接這個問題…").waitFor({ timeout: 15_000 });
  const lesson = `## 先看主元的位置\n\n矩陣有 **兩個主元**，所以 $\\operatorname{rank}(A)=2$。第三欄沒有主元，對應一個自由變數。\n\n$$\nA x = b, \\qquad x = (1,0,1)^T\n$$\n\n### 為什麼解不唯一？\n\n- **有解**：$b$ 在 $A$ 的行空間（column space）裡。\n- **不唯一**：三個未知數，只有兩個主元。\n\n`;
  await page.evaluate((reply) => window.__answer(reply), lesson + LONG);
  await page.getByText("成建議，讓你逐項審核").waitFor({ timeout: 15_000 });
  await page.waitForTimeout(300);
  const width = (await page.locator(".info-panel").boundingBox()).width;
  check("the side panel is about 380px wide", width < 460, `${Math.round(width)}px`);
  await checkThreadArea(page, "desktop side panel", ".info-panel-tabs");
  check("the answer is drawn as Markdown (heading, bold, list), not as typed", await page.locator(".note-ai-text h2").count() > 0 && await page.locator(".note-ai-text strong").count() > 0 && await page.locator(".note-ai-text li").count() >= 14 && !(await page.locator(".note-ai-text").last().innerText()).includes("**"));
  await shot("2-long-answer");
  const field = page.getByRole("textbox", { name: "問 AI" });
  const draft = '主元告訴你秩和自由變數，自由變數告訴你維度，座標只是用哪組基底描述。';
  await field.fill(draft);
  await shot('3-math-draft');
  await field.fill('請看 /image');
  await page.keyboard.press('Enter');
  check('plain Enter closes suggestions without choosing or sending', await field.inputValue() === '請看 /image' && !await page.locator('.note-ai-commands').count() && await page.evaluate(() => window.__ai.n === 2));
  await field.fill('請看 /note');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  check('cancel note selection restores the slash draft', await field.inputValue() === '請看 /note');
  await field.fill(draft);
  const png = await page.locator('.note-ai-text').last().locator('h2').first().screenshot();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '資料來源與指令' }).click();
  await shot('sources');
  await page.getByRole('option', { name: '加入圖片' }).click();
  await (await choosing).setFiles({ name: 'question.png', mimeType: 'image/png', buffer: png });
  const thumbnail = page.getByRole('img', { name: '已加入的圖片' });
  await thumbnail.waitFor({ timeout: 5000 });
  await shot('4-image');
  await page.getByRole('button', { name: '移除圖片' }).click();
  check('removing an attachment preserves the unsent question', await thumbnail.count() === 0 && await field.inputValue() === draft);
  await field.focus();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const before = await metrics();
  for (let i = 0; i < 24; i++) await page.keyboard.press('Backspace');
  const after = await metrics();
  check('continuous deletion keeps the expected prefix and caret', await field.inputValue() === draft.slice(0, -24) &&
    await field.evaluate(el => document.activeElement === el && el.selectionStart === el.value.length && el.selectionEnd === el.value.length));
  const layouts = after.LayoutCount - before.LayoutCount;
  check('deleting does not force a second layout per key', layouts < 48, `${layouts} layouts, ${Math.round((after.ScriptDuration - before.ScriptDuration) * 1000)}ms script for 24 deletions`);
  await page.getByRole("textbox", { name: "問 AI" }).fill("再問一個");
  await field.evaluate(async (el, data) => {
    const clipboardData = new DataTransfer();
    const blob = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: 'image/png' });
    clipboardData.items.add(new File([blob], 'pasted.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, png.toString('base64'));
  await thumbnail.waitFor({ timeout: 5000 });
  await field.fill('再問一個 /model');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  check('switching the role keeps the draft and image without sending', (await field.inputValue()).trim() === '再問一個' && await thumbnail.count() === 1 && await page.evaluate(() => window.__ai.n === 2));
  check('the empty box says who answers', (await field.getAttribute('placeholder')).startsWith('問 數學助教'));
  await field.focus();
  await page.keyboard.press("Enter");
  await page.locator('.note-ai-question').filter({ hasText: '再問一個' }).waitFor({ timeout: 15_000 });
  check("Enter sends on a keyboard device", await page.getByText("再問一個").count() > 0);
  check('question uses selected role', await page.evaluate(() => window.__ai.lastRole === 'r2'));
  check('pasted screenshot reaches the question as JPEG and clears after sending', await page.evaluate(() => window.__ai.lastImage?.startsWith('/9j/')) && await thumbnail.count() === 0);
  check("no engine name is shown next to the hint (no MCP)", !(await page.locator(".info-panel").innerText()).includes("MCP"));
  check("no page errors (1280px)", errors.length === 0, errors.join(" | "));
  await context.close();
} catch (error) { check("the 1280px run finished", false, String(error).slice(0, 300)); }

await browser.close();
site.close();
const failed = results.filter((ok) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed === 0 ? 0 : 1);
