#!/usr/bin/env node
// 嵌入裡的字可以選: in the note editor, the text of a `[[…]]` section embed (browser app, real Chromium):
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/embedSelect.mjs [chromium|mobile-chrome]
// With a mouse and nobody typing: dragging over the text selects it (and Ctrl+C copies it), without opening the editor of
// the source and without turning the embed back into `![[…]]`; a plain click still opens that editor.
// While the note's editor has the caret a press on the embed never takes it: the lines do not move under the pointer,
// and typing goes on in the note after the source's editor is closed. With touch (mobile-chrome is an
// emulation, not a phone): a tap opens it and the note's editor is never focused, so no keyboard for the note.

import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appApi, until } from "./lib/pageNote.mjs";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] ?? "chromium";
const touch = engine === "mobile-chrome";

const site = await serve(resolve(here, "../..", "dist-browser"));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

const browser = await playwright.chromium.launch();
const context = await browser.newContext({
  ...playwright.devices[touch ? "Pixel 5" : "Desktop Chrome"],
  ...(touch ? {} : { viewport: { width: 1280, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] }),
  locale: "zh-TW",
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const { call } = appApi(page);
  const make = async (title, markdown) => (await call("POST", "/api/nodes", { title, markdown })).id;
  await make("嵌入來源", "## 小節\n\n第一行可以選取的文字甲乙丙丁戊己庚辛。\n\n第二行壬癸子丑寅卯。\n\n## 下一節\n\n不嵌入。\n\n## 短\n\n短節的一行。");
  const host = await make("嵌入的筆記", "前面一段。\n\n![[嵌入來源#小節]]\n\n後面一段文字。");
  const two = await make("兩個嵌入", "開頭。\n\n![[嵌入來源#小節]]\n\n![[嵌入來源#短]]\n\n結尾。");
  await until(page, async () => { const st = await call("GET", "/api/browser-app/state"); return !st.unsaved && st.lastSavedAt !== null; });
  const text = page.locator(".cm-embed .md-transclusion-body p").first();
  const load = async (id = host) => {
    await page.goto(`${site.base}?view=notes&node=${id}`);
    await text.waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
  };
  const state = () => page.evaluate(() => ({
    selected: String(window.getSelection()),
    noteFocused: !!document.activeElement?.matches(".cm-content"),
    embeds: document.querySelectorAll(".cm-embed .md-transclusion").length,
  }));
  const editorOpen = () => page.getByRole("textbox", { name: "來源內容" }).isVisible();
  /** The box of `locator` once it is on screen: the page redraws the note now and then while it starts. */
  const boxOf = async (locator) => {
    for (let i = 0; i < 50; i++) {
      await locator.waitFor({ timeout: 30_000 });
      const box = await locator.boundingBox();
      if (box) return box;
      await page.waitForTimeout(200);
    }
    throw new Error("never on screen");
  };
  /** Press at the start of the first line and release on `to` (a locator), `dx` from its left. */
  const drag = async (to, dx) => {
    const a = await boxOf(text);
    const b = await boxOf(to);
    await page.mouse.move(a.x + 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + dx, b.y + b.height / 2, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(800);
  };

  if (!touch) {
    // 1. The note's editor has no caret yet.
    await load();
    await drag(text, 200);
    const s = await state();
    check("a drag over the embed's text selects it", s.selected.startsWith("第一行可以") && !s.selected.includes("\n"), JSON.stringify(s));
    check("the drag did not open the source's editor", !(await editorOpen()));
    check("the embed is still an embed", s.embeds === 1);
    await page.keyboard.press("Control+c");
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    check("Ctrl+C copies the selected words", copied === s.selected && copied.length > 4, copied);

    const at = await boxOf(text);
    await page.mouse.click(at.x + 30, at.y + at.height / 2);
    await page.waitForTimeout(800);
    check("a plain click on the selected words then opens the source's editor", await editorOpen());

    // 2. The caret is in the note. A click on the embed, the source's editor closed again: typing goes on in the note.
    await load();
    const last = page.locator(".md-editor-cm .cm-line", { hasText: "後面一段" });
    // The page may still move the focus to the note's pane while it starts: click until the editor really has it.
    await until(page, async () => {
      await last.click();
      await page.waitForTimeout(500);
      return (await state()).noteFocused;
    });
    await page.keyboard.press("End");
    await (await boxOf(text), text.click());
    await page.getByRole("textbox", { name: "來源內容" }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("textbox", { name: "來源內容" }).waitFor({ state: "hidden" });
    await page.waitForTimeout(800);
    await page.keyboard.type("ZZ");
    check("with a caret in the note: typing after closing the source's editor lands in the note",
      await until(page, async () => (await last.textContent()).endsWith("ZZ"), 5_000), await last.textContent());
    // Out of the note's text (the top bar's empty room), then the words can be selected again.
    await page.mouse.click(700, 24);
    await drag(text, 200);
    const t = await state();
    check("after a click outside the note's text a drag selects again", t.selected.startsWith("第一行可以") && t.embeds === 1, JSON.stringify(t));

    // 3. The caret is on another embed's line, shown as text: a press below it moves nothing and opens the editor.
    await load(two);
    await until(page, async () => {
      if (await page.locator(".cm-embed-end").count() === 2) await page.locator(".cm-embed-end").first().click();
      await page.waitForTimeout(500);
      return (await state()).noteFocused;
    });
    const short = page.locator(".cm-embed .md-transclusion-body p", { hasText: "短節" });
    const was = await boxOf(short);
    await page.mouse.move(was.x + 20, was.y + was.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(200);
    const held = await boxOf(short);
    await page.mouse.up();
    await page.waitForTimeout(800);
    check("caret on another embed's line: the press does not move the text", Math.abs(held.y - was.y) < 2, `${was.y} -> ${held.y}`);
    check("caret on another embed's line: the click opens the source's editor", await editorOpen());

    // 4. Dragging on out of the embed keeps the embed drawn.
    await load();
    await drag(page.locator(".md-editor-cm .cm-line", { hasText: "後面一段" }), 80);
    const u = await state();
    check("a drag that leaves the embed keeps it drawn", u.embeds === 1 && u.selected.includes("第二行"), JSON.stringify(u));
  }

  // 5. A tap / plain click opens the source's editor, as before, and never focuses the note's text.
  await load();
  if (touch) await text.tap();
  else await text.click();
  await page.getByRole("textbox", { name: "來源內容" }).waitFor();
  const v = await state();
  check("a tap on the text opens the source's editor", await editorOpen());
  check("the note's editor is not focused by it", !v.noteFocused);
  check("no page errors", errors.length === 0, errors.join("; "));
} finally {
  await browser.close();
  site.close();
}
console.log(`${engine}: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
