#!/usr/bin/env node
// 移動區塊 in the browser app (the real backend runs in the page's worker):
//   ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/moveBlocks.mjs [chromium|mobile-chrome] [--shots <dir>]
// Chromium: the handle drags a picture past a paragraph, a table past a heading and a heading with its section, each
// undone and redone; a paragraph another note links to is still that paragraph after a move and a reload.
// mobile-chrome (an emulation, not a phone): a tap on the picture offers the two arrows, and they move it.

import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const shots = process.argv.includes("--shots") ? resolve(process.argv[process.argv.indexOf("--shots") + 1]) : null;
if (shots) mkdirSync(shots, { recursive: true });
const device = playwright.devices[engine === "mobile-chrome" ? "Pixel 5" : "Desktop Chrome"];
const site = await serve(resolve(here, "../..", "dist-browser"));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...device, ...(engine === "chromium" ? { viewport: { width: 1280, height: 900 } } : {}), locale: "zh-TW" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const shot = async (name) => { if (shots) await page.screenshot({ path: join(shots, `${engine}-${name}.png`) }); };
try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
    const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [path, method, body]);
  const until = async (probe, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(300); } return false; };
  const saved = () => until(async () => { const st = await api("/api/browser-app/state"); return !st.json.unsaved && st.json.lastSavedAt !== null; });
  const open = async (id) => {
    await saved();
    await page.goto(`${site.base}?view=notes&node=${id}`);
    await page.locator(".md-editor-cm .cm-content").first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(1500);
  };
  // A small picture, so the whole note fits the window.
  const upload = await page.evaluate(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 240, height: 120 });
    const g = canvas.getContext("2d");
    g.fillStyle = "#789"; g.fillRect(0, 0, 240, 120);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
    const form = new FormData(); form.append("file", new File([blob], "photo.png", { type: "image/png" }));
    const r = await fetch("/api/media", { method: "POST", body: form });
    return r.json();
  });
  const picture = `![照片](${upload.url})`;
  const table = "| 菜 | 價 |\n| - | - |\n| 麵 | 80 |";
  const intro = "開場段落。";
  const quoted = "被引用的段落，別的筆記指著它。";
  const body = `${picture}\n\n${intro}\n\n${table}\n\n## 第一節\n\n第一節的內文。\n\n## 第二節\n\n${quoted}`;
  const title = `移動區塊 ${Date.now()}`;
  const note = (await api("/api/nodes", "POST", { title, markdown: body })).json;
  const source = (await api("/api/nodes", "POST", { title: `引用者 ${Date.now()}`, markdown: "看 " })).json;
  const bodyNow = async () => (await api(`/api/nodes/${note.id}`)).json.markdown;
  const text = (markdown) => until(async () => (await bodyNow()) === markdown, 20_000);
  /** The anchors of the note, as the words each one covers. */
  const anchored = async () => {
    const boot = (await api("/api/bootstrap")).json;
    const now = await bodyNow();
    return (boot.note_anchors ?? []).filter((a) => a.note_id === note.id && a.status !== "lost").map((a) => now.slice(a.from, a.to));
  };
  // The other note links to the paragraph the way a person does it (`((` in the editor): that is what anchors it.
  await open(source.id);
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("((被引用");
  const pick = page.locator(".slash-menu-item", { hasText: "別的筆記指著它" }).first();
  await pick.waitFor({ timeout: 20_000 });
  await pick.dispatchEvent("mousedown");
  const linked = async () => ((await api("/api/bootstrap")).json.note_link_bindings ?? []).some((b) => b.note_id === source.id);
  check("the other note is linked to the paragraph", await until(linked));
  check("the linked paragraph has an anchor", await until(async () => (await anchored()).includes(quoted)), JSON.stringify(await anchored()));
  await open(note.id);

  const img = page.locator(".cm-embed img.cm-md-image").first();
  await img.waitFor({ timeout: 30_000 });
  const lineOf = (words) => page.locator(".md-editor-cm .cm-line", { hasText: words }).first();
  const handle = page.locator(".md-paragraph-handle");
  const centre = async (locator) => { const box = await locator.boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }; };

  if (engine === "mobile-chrome") {
    const at = await centre(img);
    await page.touchscreen.tap(at.x, at.y);
    const down = page.locator(".cm-block-nudge button[aria-label='下移']");
    check("a tap on the picture offers 上移／下移", await down.waitFor({ timeout: 10_000 }).then(() => true).catch(() => false));
    // One frame (the picture's own selection, no second box around its line), and the arrows beside the picture, not on it.
    const framing = () => page.evaluate(() => {
      const img = document.querySelector(".cm-md-image-selected")?.getBoundingClientRect();
      const arrows = document.querySelector(".cm-block-nudge:not([hidden]) button")?.getBoundingClientRect();
      return JSON.stringify({ selected: document.querySelectorAll(".cm-md-image-selected").length, marks: document.querySelectorAll(".cm-block-mark:not([hidden])").length,
        below: !!img && !!arrows && arrows.top >= img.bottom });
    });
    const oneFrame = () => until(async () => (await framing()) === JSON.stringify({ selected: 1, marks: 0, below: true }), 5_000);
    check("a tapped picture has one frame, and the arrows cover none of it", await oneFrame(), await framing());
    const size = await down.boundingBox();
    check("the arrows are 44px", size.width >= 44 && size.height >= 44, `${size.width}x${size.height}`);
    await shot("tap-picture");
    await down.tap();
    check("下移 puts the picture after the paragraph", await text(body.replace(`${picture}\n\n${intro}`, `${intro}\n\n${picture}`)), (await bodyNow()).slice(0, 80));
    check("after moving it still has one frame, and the arrows cover none of it", await oneFrame(), await framing());
    await page.locator(".cm-block-nudge button[aria-label='上移']").tap();
    check("上移 puts it back", await text(body), (await bodyNow()).slice(0, 80));
    // A picture that is not a block by itself: text on the next line, two on one line, text on the line above.
    const other = async (markdown) => {
      const made = (await api("/api/nodes", "POST", { title: `緊貼 ${Date.now()}`, markdown })).json;
      await open(made.id);
      await img.waitFor({ timeout: 30_000 });
      return made.id;
    };
    const tapPicture = async () => { await img.tap(); await page.locator(".cm-block-nudge button").first().waitFor({ timeout: 5_000 }).catch(() => {}); await page.waitForTimeout(400); };
    /** What is framed, and how many letters the arrows lie over. */
    const look = () => page.evaluate(() => {
      const buttons = [...document.querySelectorAll(".cm-block-nudge:not([hidden]) button")].map((b) => b.getBoundingClientRect());
      let covered = 0;
      const walk = document.createTreeWalker(document.querySelector(".md-editor-cm .cm-content"), NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        for (let i = 0; i < node.length; i++) {
          if (!node.data[i].trim()) continue;
          const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 1);
          const r = range.getBoundingClientRect();
          if (buttons.some((b) => r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top)) covered++;
        }
      }
      const mark = document.querySelector(".cm-block-mark:not([hidden])")?.getBoundingClientRect();
      const inMark = (words) => { const el = [...document.querySelectorAll(".md-editor-cm .cm-line")].find((l) => l.textContent.includes(words)); const r = el?.getBoundingClientRect(); return !!mark && !!r && r.top >= mark.top - 3 && r.bottom <= mark.bottom + 3; };
      const inside = !!mark && buttons.every((b) => b.top >= mark.top && b.bottom <= mark.bottom + 1);
      return { arrows: buttons.length, inside, covered, selected: document.querySelectorAll(".cm-md-image-selected").length, marked: !!mark, after: inMark("緊接著的字"), before: inMark("前面的字") };
    });
    const two = `![甲](${upload.url})`;
    await other(`${two}\n${"緊接著的字，會一直寫下去。".repeat(8)}\n\n結尾。`);
    await tapPicture();
    let seen = await look();
    await shot("text-after");
    check("text on the next line: the arrows cover no letter", seen.arrows === 2 && seen.covered === 0, JSON.stringify(seen));
    check("text on the next line: the frame holds the text that moves along", seen.marked && seen.after && seen.selected === 0, JSON.stringify(seen));
    await other(`${two} ![乙](${upload.url})\n\n結尾。`);
    await tapPicture();
    seen = await look();
    check("two pictures on one line: one frame", seen.arrows === 2 && seen.marked && seen.selected === 0, JSON.stringify(seen));
    check("two pictures on one line: the arrows stand inside that frame, over no letter", seen.inside && seen.covered === 0, JSON.stringify(seen));
    await page.getByText("結尾。").tap();
    await page.waitForTimeout(400);
    seen = await look();
    check("a tap elsewhere leaves no frame", seen.arrows === 0 && !seen.marked && seen.selected === 0, JSON.stringify(seen));
    const above = await other(`前面的字。\n${two}\n\n結尾。`);
    await tapPicture();
    seen = await look();
    check("text on the line above: the arrows are there and the frame holds that line", seen.arrows === 2 && seen.covered === 0 && seen.before, JSON.stringify(seen));
    if (seen.arrows) await page.locator(".cm-block-nudge button[aria-label='下移']").tap();
    const moved = await until(async () => (await api(`/api/nodes/${above}`)).json.markdown === `結尾。\n\n前面的字。\n${two}`, 8_000);
    check("下移 takes the paragraph with its picture", moved, JSON.stringify((await api(`/api/nodes/${above}`)).json.markdown).slice(0, 80));
    check("no sideways scroll", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  } else {
    /** Hover `over`, then drag the handle to height `toY`. `before`: called while the drag is held. */
    const drag = async (over, toY, before = async () => {}) => {
      await page.mouse.move(5, 5);
      await handle.waitFor({ state: "detached", timeout: 10_000 });
      const from = await centre(over);
      await page.mouse.move(from.x, from.y, { steps: 4 });
      await handle.waitFor({ timeout: 10_000 });
      const grip = await centre(handle);
      await page.mouse.move(grip.x, grip.y, { steps: 4 });
      await page.mouse.down();
      // A function: the height is read again while dragging. The room that opens where the block would land pushes what
      // is below it down, and the pointer is meant to follow what it sees.
      const aim = async () => (typeof toY === "function" ? toY() : toY);
      await page.mouse.move(grip.x + 40, await aim(), { steps: 8 });
      if (typeof toY === "function") for (let i = 0; i < 3; i++) { await page.waitForTimeout(300); await page.mouse.move(grip.x + 40, await aim()); }
      await before();
      await page.mouse.up();
      await page.waitForTimeout(500);
    };
    // Undo puts the caret back where it was before the drag (the picture's line, which then shows its source), so the
    // caret is taken off it again before the next drag looks for the picture.
    const undo = async () => { await lineOf(intro).click(); await page.keyboard.press("Control+z"); await page.waitForTimeout(300); await lineOf(intro).click();
      // the picture is drawn again before the next drag measures where things are (it pushes everything below it down)
      await img.waitFor({ timeout: 10_000 }); await page.waitForFunction(() => document.querySelector(".cm-embed img.cm-md-image")?.complete); await page.waitForTimeout(300); };

    // 1. The picture past the paragraph.
    const introBox = (await centre(lineOf(intro))).box;
    await drag(img, introBox.y + introBox.height + 2, async () => {
      check("while dragging the block is marked and room opens where it lands", await page.locator(".cm-block-mark").isVisible() && await page.locator(".cm-block-slot").isVisible());
      await shot("drag-picture");
    });
    check("the picture is after the paragraph", await text(body.replace(`${picture}\n\n${intro}`, `${intro}\n\n${picture}`)), JSON.stringify((await bodyNow()).slice(0, 80)));
    check("the click that ends a drag opens no menu", await page.getByRole("menu").count() === 0);
    await undo();
    check("one undo puts the picture back", await text(body));

    // 2. Escape gives a drag up.
    const tableBox = (await centre(page.locator(".cm-table").first())).box;
    await drag(img, tableBox.y + tableBox.height, async () => { await page.keyboard.press("Escape"); });
    await page.waitForTimeout(800);
    check("Escape cancels: nothing moved", (await bodyNow()) === body);

    // 3. The table past a heading.
    await drag(page.locator(".cm-table").first(), async () => (await lineOf("第二節").boundingBox()).y - 4, () => shot("drag-table"));
    const tableMoved = `${picture}\n\n${intro}\n\n## 第一節\n\n第一節的內文。\n\n${table}\n\n## 第二節\n\n${quoted}`;
    check("the table is under the first heading", await text(tableMoved), JSON.stringify(await bodyNow()));
    await undo();
    check("one undo puts the table back", await text(body));

    // 4. The second heading, with its section, above the first.
    const first = (await centre(lineOf("第一節"))).box;
    await drag(lineOf("第二節"), first.y + 2, () => shot("drag-section"));
    const sectionMoved = `${picture}\n\n${intro}\n\n${table}\n\n## 第二節\n\n${quoted}\n\n## 第一節\n\n第一節的內文。`;
    check("the heading moved with its section", await text(sectionMoved), JSON.stringify(await bodyNow()));
    check("the linked paragraph is still the anchored one", await until(async () => (await anchored()).includes(quoted)), JSON.stringify(await anchored()));
    await open(note.id);
    check("after a reload it is still anchored", (await anchored()).includes(quoted), JSON.stringify(await anchored()));
    await open(source.id);
    const shown = await until(async () => (await page.locator(".cm-content").first().innerText()).includes("被引用的段落"));
    check("the other note's link still reads that paragraph", shown && await linked());
  }
  check("no script errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  check(`run to the end (${String(error.message).split("\n")[0]})`, false);
  await shot("failed").catch(() => {});
}
await browser.close();
site.close();
console.log(`${engine}: ${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
