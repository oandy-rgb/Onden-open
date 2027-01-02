#!/usr/bin/env node
// A paragraph of several lines made a task (browser app, a real engine, the page's worker is the backend): type the task
// tag at the end of a three-line paragraph → every line becomes its own task line in the note, the Tasks page lists
// three tasks, each ticks on its own and ticks the matching line in the note, and a reload still shows three.
//   node e2e/browser-app/multilineTask.mjs [chromium|mobile-chrome] [--dir dist-browser] [--shots <dir>]
// "mobile-chrome" is Chromium emulating a Pixel 5 at 390×844, not a phone.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const engine = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "chromium";
const flag = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const phone = engine === "mobile-chrome";
const shots = flag("--shots", null);
/** 待辦 on the Tasks page: unfolded (a phone), every group's 「看全部」 opened. */
const openTodo = async () => {
  const todo = page.getByRole("region", { name: "待辦", exact: true });
  await todo.waitFor({ timeout: 30_000 });
  const fold = todo.locator(".cal-todo-bar");
  if (await fold.isVisible()) await fold.click();
  // `all()` does not wait: the groups come after the panel does, and a 「看全部」 not there yet would never be opened.
  await todo.locator(".tk-row").first().waitFor({ timeout: 30_000 });
  for (const more of await todo.locator(".tk-group-all[aria-expanded=false]").all()) await more.click();
};
if (shots) mkdirSync(shots, { recursive: true });
const site = await serve(resolve(here, "../..", flag("--dir", "dist-browser")));
const browser = await playwright.chromium.launch();
const context = await browser.newContext({ ...(phone ? { ...playwright.devices["Pixel 5"], viewport: { width: 390, height: 844 } } : { viewport: { width: 1440, height: 900 } }), locale: "zh-TW", timezoneId: "Asia/Taipei" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const shot = (name) => shots ? page.screenshot({ path: join(shots, `multiline-${engine}-${name}.png`) }) : Promise.resolve();
const call = (method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) };
}, [method, path, body]);
const NOTE = "00000000-0000-4000-8000-0000000d1e02";
const LINES = ["讀第九章虛擬記憶體", "做習題三", "交報告"];
const noteBody = async () => (await call("GET", `/api/nodes/${NOTE}`)).body.markdown;
const myTasks = async () => ((await call("GET", "/api/bootstrap")).body.tasks ?? []).filter((t) => LINES.includes(t.title));
const until = async (fn, tries = 40) => { let v; for (let i = 0; i < tries; i++) { v = await fn(); if (v) return v; await page.waitForTimeout(300); } return v; };

try {
  await page.goto(site.base);
  await page.getByText("歡迎來到 Onden 本機版").first().waitFor({ state: "attached", timeout: 90_000 });
  check("the note is made", (await call("POST", "/api/nodes", { id: NOTE, title: "作業系統 W9 待辦", markdown: `# 作業系統 W9\n\n${LINES.join("\n")}\n` })).status === 201);
  check("no task yet", (await myTasks()).length === 0);
  await until(async () => { const st = (await call("GET", "/api/browser-app/state")).body; return !st.unsaved && st.lastSavedAt !== null; }, 60);
  await page.goto(`${site.base}?view=notes&node=${NOTE}`);
  // The note can be on screen read-only until the workspace grants editing; what is typed then goes nowhere.
  const editor = page.locator(".cm-content[contenteditable='true']").first();
  await editor.waitFor({ timeout: 60_000 });
  await page.getByText("交報告").first().waitFor({ timeout: 30_000 });
  await shot("1-note");

  // Caret at the end of the last line, then type the tag as a person would.
  await page.getByText("交報告").first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" {task}");
  const lines = await until(async () => { const b = await noteBody(); return b.includes("- [ ] 讀第九章虛擬記憶體") && b.includes("- [ ] 交報告") ? b : null; });
  check("each of the three lines is its own task line in the note", !!lines && LINES.every((l) => new RegExp(`^- \\[ \\] ${l}.*\\{task\\}`, "m").test(lines)), JSON.stringify(lines));
  await shot("2-typed");
  const made = await until(async () => { const t = await myTasks(); return t.length === 3 ? t : null; });
  check("the server has three tasks, one per line", !!made && made.length === 3, `got ${made?.length ?? (await myTasks()).length}`);

  // New tasks have no day: they sit in 待辦 › 隨時 (a group shows three until 「看全部」).
  await page.goto(`${site.base}?view=tasks`);
  await page.locator(".tasks-page").waitFor({ timeout: 30_000 });
  await openTodo();
  for (const l of LINES) await page.locator(".tk-row", { hasText: l }).first().waitFor({ timeout: 20_000 });
  check("the Tasks page lists three rows", (await page.locator(".tk-row", { hasText: new RegExp(LINES.join("|")) }).count()) === 3);
  await shot("3-tasks");

  // Tick the middle one: only that one is done, and only its line in the note is ticked.
  const mid = page.locator(".tk-row", { hasText: LINES[1] }).first();
  await mid.getByRole("checkbox").click();
  const ticked = await until(async () => { const b = await noteBody(); return /^- \[x\] 做習題三/mi.test(b) ? b : null; });
  check("the note's middle line is ticked", !!ticked, JSON.stringify(ticked));
  check("the other two lines stay open", !!ticked && /^- \[ \] 讀第九章虛擬記憶體/m.test(ticked) && /^- \[ \] 交報告/m.test(ticked), JSON.stringify(ticked));
  const after = await myTasks();
  check("only the middle task is done", after.length === 3 && after.filter((t) => t.status === "done" || t.done || t.completed_at).map((t) => t.title).join() === LINES[1], JSON.stringify(after.map((t) => [t.title, t.status])));
  await shot("4-ticked");

  // Reload: still three, the middle one still done.
  await page.goto(`${site.base}?view=notes&node=${NOTE}`);
  await page.getByText("交報告").first().waitFor({ timeout: 30_000 });
  await page.goto(`${site.base}?view=tasks`);
  await page.locator(".tasks-page").waitFor({ timeout: 30_000 });
  await openTodo();
  await page.locator(".tk-row", { hasText: LINES[0] }).first().waitFor({ timeout: 20_000 });
  // The ticked one has left the open list; the two others are still there.
  check("after a reload the open list has the two unticked rows", (await page.locator(".tk-row", { hasText: new RegExp(LINES.join("|")) }).count()) === 2 && (await page.locator(".tk-row", { hasText: LINES[1] }).count()) === 0);
  check("after a reload there are still three tasks", (await myTasks()).length === 3);
  check("and the note still has the tick on the middle line", /^- \[x\] 做習題三/mi.test(await noteBody()));
  await shot("5-reloaded");

  // The other way round: the word picked on an empty line first, the title typed after it.
  const FIRST = "00000000-0000-4000-8000-0000000d1e03";
  check("a second note is made", (await call("POST", "/api/nodes", { id: FIRST, title: "先選再打", markdown: "開頭\n\n" })).status === 201);
  await page.goto(`${site.base}?view=notes&node=${FIRST}`);
  await editor.waitFor({ timeout: 60_000 });
  await page.getByText("開頭").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("{{");
  await page.locator(".slash-menu-source").first().waitFor({ timeout: 20_000 });
  await page.keyboard.press("Enter");
  await page.locator(".cm-content", { hasText: "{{task}}" }).waitFor({ timeout: 20_000 });
  await page.keyboard.type("買牛奶");
  const first = await until(async () => { const b = (await call("GET", `/api/nodes/${FIRST}`)).body.markdown; return b.includes("買牛奶") ? b : null; });
  check("the title sits between the box and the word", !!first && /^- \[ \] 買牛奶 \{\{task\}\}$/m.test(first), JSON.stringify(first));
  const titled = await until(async () => (await call("GET", "/api/bootstrap")).body.tasks?.find((t) => t.title === "買牛奶"));
  check("and it is a task", !!titled);
  await shot("6-word-first");
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (error) {
  console.log("FAIL  script error:", String(error).split("\n").slice(0, 6).join(" / "));
  results.push(false);
  await shot("failed").catch(() => {});
}
await browser.close(); site.close();
process.exit(results.every(Boolean) ? 0 : 1);
