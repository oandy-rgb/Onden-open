#!/usr/bin/env node
// 手打表格、手打圖片、手打公式: on a computer, a person clicks into an empty note and types, one key at a time, a markdown table (and, in
// other notes, a picture line and a block formula with a pause in the middle). Every character must be saved where it was typed: the editor must know it has focus, so it
// does not draw a table or picture over the line being written (lib/editorTables, lib/editorEmbeds). The formula, saved
// unfinished during the pause, must add no tag (`{7}` is LaTeX, not a block's `{tag}`).
//   node e2e/browser-app/typeByHand.mjs [--dir dist-browser]
// The focus is the browser's own (a mouse click): a jsdom test that sends the focus effect itself cannot see it go missing.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const dir = process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : "dist-browser";
const TYPED = {
  table: "前面一段\n| 甲 | 乙 |\n| --- | --- |\n| 1 | 2 |\n後面",
  picture: "前面一段\n![圖](/api/media/none.png) 後面還要打",
  formula: "推導\n$$\n\\frac{a}{7}\n$$",
};
/** Typed up to here, then a pause long enough for a save. */
const PAUSE_AFTER = { formula: "\\frac{a}{7}" };
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const site = await serve(resolve(here, "../..", dir));
const browser = await playwright.chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-TW" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
    const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [path, method, body]);
  const saved = async () => {
    await page.waitForTimeout(1500);
    for (let i = 0; i < 60; i++) { const st = await api("/api/browser-app/state"); if (!st.json.unsaved && st.json.lastSavedAt !== null) return; await page.waitForTimeout(400); }
  };
  for (const [name, text] of Object.entries(TYPED)) {
    const note = await api("/api/nodes", "POST", { title: `手打 ${name} ${Date.now()}`, markdown: "" });
    await saved();
    await page.goto(`${site.base}?view=notes&node=${note.json.id}`);
    const content = page.locator(".md-editor-cm .cm-content[contenteditable='true']").first();
    await content.waitFor({ timeout: 60_000 });
    await page.waitForTimeout(800);
    await content.click();
    const head = PAUSE_AFTER[name] ? text.slice(0, text.indexOf(PAUSE_AFTER[name]) + PAUSE_AFTER[name].length) : text;
    await page.keyboard.type(head, { delay: 70 });
    if (head !== text) {
      await page.waitForTimeout(3000);
      await page.keyboard.type(text.slice(head.length), { delay: 70 });
    }
    // The editor saves after a pause: read until the saved text stops changing.
    let stored = null;
    for (let i = 0, same = 0; i < 40 && same < 4; i++) {
      await page.waitForTimeout(500);
      const next = (await api(`/api/nodes/${note.json.id}`)).json?.markdown;
      same = next === stored && next !== "" ? same + 1 : 0;
      stored = next;
    }
    check(`${name}: what is saved is what was typed`, stored === text, JSON.stringify(stored));
  }
  const tags = JSON.stringify((await api("/api/tags")).json);
  check("the formula made no tag", !/"(title|name)":"7"/.test(tags), tags.slice(0, 200));
  check("no script errors", errors.length === 0, errors.join(" | "));
} finally {
  await browser.close();
  site.close();
}
console.log(failures === 0 ? "all passed" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
