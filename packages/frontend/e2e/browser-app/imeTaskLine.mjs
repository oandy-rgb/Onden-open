#!/usr/bin/env node
// An input method writing at the end of a task line, in Chromium emulating a Pixel 5: there CodeMirror reads input
// through an EditContext, whose composition events never reach the editor's DOM. The `{task}` must still be whole and
// at the end of its line once the candidate is chosen, and a composition started on a selection from the task line
// into the next paragraph keeps the task and a line break.
//   node e2e/browser-app/imeTaskLine.mjs [--dir dist-browser] [--no-edit-context]
// Emulation with the DevTools protocol's IME commands, not a phone and not a real keyboard (Gboard, Samsung).
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const flag = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const site = await serve(resolve(here, "../..", flag("--dir", "dist-browser")));
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...playwright.devices["Pixel 5"], locale: "zh-TW", timezoneId: "Asia/Taipei" });
if (process.argv.includes("--no-edit-context")) await context.addInitScript(() => { delete window.EditContext; });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const LINE = "- [ ] 交作業 {task}";
const cdp = await context.newCDPSession(page);
const compose = (text) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
const commit = (text) => cdp.send("Input.insertText", { text });
const doc = () => page.evaluate(() => document.querySelector(".md-editor-cm .cm-content")?.cmTile?.root?.view.state.doc.toString());
const settle = async () => { let last = null; for (let i = 0; i < 20; i++) { const now = await doc(); if (now === last) return now; last = now; await page.waitForTimeout(150); } return last; };

async function openNote(markdown, select) {
  const id = await page.evaluate(async (md) => {
    const r = await fetch("/api/nodes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "任務行", markdown: md }) });
    return (await r.json()).id;
  }, markdown);
  await page.goto(`${site.base}?view=notes&node=${id}`);
  await page.locator(".md-editor-cm .cm-line", { hasText: "交作業" }).first().waitFor({ timeout: 60_000 });
  await page.locator(".md-editor-cm .cm-line", { hasText: "交作業" }).first().click();
  await page.evaluate(([from, to]) => {
    const view = document.querySelector(".md-editor-cm .cm-content").cmTile.root.view;
    view.focus();
    view.dispatch({ selection: { anchor: from, head: to } });
  }, select);
  await page.waitForTimeout(200);
}

try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  const editContext = await page.evaluate(() => typeof window.EditContext === "function");
  console.log(`EditContext in this browser: ${editContext}`);

  for (const [steps, picked] of [[["ㄇ", "ㄇㄧ", "ㄇㄧㄥˊ"], "明"], [["ㄇ", "ㄇㄧ", "ㄇㄧㄥˊ", "明天"], "明天"], [["t", "to", "tom", "tomo"], "tomo"]]) {
    await openNote(LINE, [LINE.length, LINE.length]);
    for (const s of steps) { await compose(s); await page.waitForTimeout(60); }
    await commit(picked);
    const text = await settle();
    check(`typed ${picked} at the line's end`, text === `- [ ] 交作業${picked} {task}`, JSON.stringify(text));
  }

  const two = `${LINE}\n\n附上封面`;
  await openNote(two, [LINE.length, LINE.length + 2]);
  for (const s of ["ㄇ", "ㄇㄧ", "ㄇㄧㄥˊ"]) { await compose(s); await page.waitForTimeout(60); }
  await commit("明");
  const text = await settle();
  // Where the chosen word lands differs (through an EditContext it replaces the selection; through DOM events the
  // editor first refuses to join the lines, and the word goes at the task line's end); either way nothing is garbled.
  const [first, ...rest] = (text ?? "").split("\n");
  const kept = first.endsWith(" {task}") && rest.length > 0 && /附上封面$/.test(text) && (text.match(/明/g) ?? []).length === 1 && !/[ㄇㄧㄥˊ]/.test(text);
  check("a composition over the line break keeps the task, a line break and the words", kept, JSON.stringify(text));
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  console.log("FAIL  script error:", String(error).split("\n")[0]);
  results.push(false);
}
await browser.close(); site.close();
process.exit(results.every(Boolean) ? 0 : 1);
