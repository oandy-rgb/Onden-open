// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/courseSlots.mjs [--shots <dir>]
// A course note's weekly class times in real Chromium, on a desktop (1280×800), a touch tablet (1204×714, side panes
// open) and a phone window (Pixel 5): a folder note shows 「＋ 上課時間」 in the grey line under its title (not in ⋯) → choose 週二 08:00–20:00 → the
// line says 「每週二 08:00–20:00」 → during that time 「開今天的課堂筆記」 makes 「12/8 課堂筆記」 under the course and opens
// it → renamed, the same button opens the same note again and makes no second one → change the time, then delete it.
// The clock is set to Tuesday 2026-12-08 10:30 UTC (still Tuesday, inside 08:00–20:00, in UTC and in Asia/Taipei).
// Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved, VIEWPORTS, TABLET_PROFILES } from "../layout-audit/env.mjs";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite();
const RUNS = [
  { name: "desktop", vp: VIEWPORTS.find((v) => v.id === "1280") },
  { name: "tablet", vp: TABLET_PROFILES.find((v) => v.id === "tablet-1204") },
  // The phone width too (screenshots of the line and the editor; the same checks).
  { name: "phone", vp: VIEWPORTS.find((v) => v.id === "pixel5") },
];
const NOW = new Date("2026-12-08T10:30:00Z");

for (const { name, vp } of RUNS) {
  console.log(`\n== ${name}`);
  const { page, errors } = await openApp(browser, site, vp, { seed: false, beforeLoad: (context) => context.clock.setSystemTime(NOW) });
  const COURSE = "00000000-0000-4000-8000-0000000c0001";
  const call = (method, path, body) => page.evaluate(async ({ method, path, body }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`${method} ${path} → ${r.status}`);
    return r.status === 204 ? null : r.json();
  }, { method, path, body });
  await call("POST", "/api/nodes", { id: COURSE, title: "微積分", markdown: "這門課的總覽" });
  await call("POST", "/api/nodes", { title: "第一週講義", markdown: "極限", parent_id: COURSE });
  await waitSaved(page);
  const shot = (label) => shots ? page.screenshot({ path: join(shots, `${name}-${label}.png`) }) : Promise.resolve();
  const until = async (probe, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(300); } return false; };
  const open = async (id) => {
    await page.goto(`${site.base}?view=notes&node=${id}&lens=editor`);
    await page.waitForSelector(".obsidian-title-input", { timeout: 60_000 });
    await page.waitForTimeout(800);
  };
  const metaLine = () => page.locator(".note-meta-line").first();
  const title = () => page.locator(".obsidian-title-input").first().inputValue();
  // Notes found by a word of their title (the server's search; the class note's mark is not shown anywhere).
  const titled = async (word) => (await page.evaluate(async (q) => {
    const rows = await (await fetch(`/api/nodes/search?q=${encodeURIComponent(q)}`)).json().catch(() => []);
    return Array.isArray(rows) ? rows.map((r) => r.title) : [];
  }, word)).filter((t) => typeof t === "string" && t.includes(word));

  await open(COURSE);
  const add = metaLine().getByTestId("course-slot-add");
  check(await add.isVisible(), "a folder note shows 「＋ 上課時間」 in the grey line under its title", await add.textContent().catch(() => ""));
  await shot("1-entry");

  // Add one class time: 週二, 08:00–20:00.
  await add.click();
  const dialog = page.getByTestId("course-slot-editor");
  await dialog.waitFor();
  await dialog.getByTestId("course-slot-new").click();
  const selects = dialog.locator(".course-slot-row").first().locator("select");
  await selects.nth(0).selectOption("2");
  await selects.nth(1).selectOption("08");
  await selects.nth(3).selectOption("20");
  await shot("2-editor");
  await dialog.getByRole("button", { name: "儲存" }).click();
  check(await until(async () => (await dialog.count()) === 0), "the editor closes once the save is confirmed");
  const line = metaLine().getByTestId("course-slot-line");
  check(await until(async () => ((await line.textContent().catch(() => "")) ?? "").includes("每週二 08:00–20:00")), "the line says 「每週二 08:00–20:00」", await line.textContent().catch(() => ""));
  const words = (await metaLine().textContent()) ?? "";
  check(!/[{}"]|slots|weekday/.test(words), "no JSON or ids in the line", words);
  const today = metaLine().getByTestId("course-slot-today");
  check(await today.isVisible(), "during class the line offers 「開今天的課堂筆記」");
  await shot("3-line");

  // The first press makes 「12/8 課堂筆記」 under the course and opens it.
  await today.click();
  check(await until(async () => (await title().catch(() => "")) === "12/8 課堂筆記"), "the day's class note opens, titled 「12/8 課堂筆記」", await title().catch(() => ""));
  await shot("4-class-note");
  // No tap on the body first: what is typed next goes into the note.
  await page.keyboard.type("今天講極限");
  check(await until(async () => ((await page.locator(".cm-content").first().textContent()) ?? "").includes("今天講極限")), "typing right after opening it writes in the note");
  // Renamed: the button still finds it by its mark.
  const titleInput = page.locator(".obsidian-title-input").first();
  await titleInput.fill("極限的定義");
  await page.keyboard.press("Tab");
  await waitSaved(page);
  await open(COURSE);
  await metaLine().getByTestId("course-slot-today").click();
  check(await until(async () => (await title().catch(() => "")) === "極限的定義"), "the same day again opens the same note, renamed", await title().catch(() => ""));
  // Opening a note that exists writes nothing, so this freshly loaded page may have no save for waitSaved to see: only
  // "nothing unsaved" is asked. That a second note was not made is the two checks around this line.
  check(await until(async () => !(await page.evaluate(async () => (await (await fetch("/api/browser-app/state")).json()).unsaved))), "nothing is left unsaved after opening it again");
  const renamed = await titled("極限的定義"), fresh = await titled("課堂筆記");
  check(renamed.length === 1 && fresh.length === 0, "only one class note was made", `${renamed.join(", ")} / ${fresh.join(", ")}`);

  // Change the time, then delete it.
  await open(COURSE);
  await metaLine().getByTestId("course-slot-line").click();
  await dialog.waitFor();
  await dialog.locator(".course-slot-row").first().locator("select").nth(3).selectOption("19");
  await dialog.getByRole("button", { name: "儲存" }).click();
  check(await until(async () => ((await metaLine().getByTestId("course-slot-line").textContent().catch(() => "")) ?? "").includes("每週二 08:00–19:00")), "a changed time shows in the line");
  await metaLine().getByTestId("course-slot-line").click();
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "刪除這個時段" }).click();
  await dialog.getByRole("button", { name: "儲存" }).click();
  check(await until(async () => (await metaLine().getByTestId("course-slot-add").count()) === 1), "after deleting the last time, the line offers 「＋ 上課時間」 again");
  await shot("5-deleted");
  check(errors.length === 0, "no page errors", errors.join(" | "));
  await page.context().close();
}

await browser.close();
await site.close?.();
if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
