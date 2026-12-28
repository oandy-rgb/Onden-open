#!/usr/bin/env node
// 日記：點「寫點什麼…」就能打字、不留空筆記，預覽的勾選框能勾 (browser app, real Chromium, touch):
//   node e2e/browser-app/journalWrite.mjs [tablet|phone] [--shots <dir>]
// 1. Tapping 「寫點什麼…」 on an empty day opens the note with the caret in its text (a touch device raises its keyboard).
// 2. Leaving without a word takes the empty day note back (it is not on the server; the day shows 「寫點什麼…」 again);
//    leaving after a word keeps it, and the day shows the word.
// 3. A tap on a task box in the day's preview ticks that one box and does not open the note; a tap on its words opens it.
// 4. The preview keeps its list marks (a bullet or a number).
// The day is the 日程 page's 日記 (?view=daily opens it there while the tasks module is on).
// NOT a tablet: no real IME or keyboard. The owner checks Samsung Internet on the Tab S9 by hand.
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { serve } from "./serve.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const playwright = (() => { try { return require("playwright"); } catch { return require(join(process.env.PLAYWRIGHT_LIB ?? "/opt/node-tools/node_modules", "playwright")); } })();
const profile = process.argv[2] === "phone" ? "phone" : "tablet";
const viewport = profile === "phone" ? { width: 390, height: 800 } : { width: 1204, height: 714 };
const shotsAt = process.argv.indexOf("--shots");
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const site = await serve(resolve(here, "../..", "dist-browser"));
const results = [];
const check = (ok, name, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

const browser = await playwright.chromium.launch();
const context = await browser.newContext({ viewport, hasTouch: true, isMobile: profile === "phone", deviceScaleFactor: 1, locale: "zh-TW" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
const shot = (name) => (shots ? page.screenshot({ path: join(shots, `${profile}-${name}.png`) }) : null);
try {
  await page.goto(`${site.base}?view=daily`);
  await page.locator(".cal-journal").first().waitFor({ timeout: 90_000 });
  const api = (path, method = "GET", body) => page.evaluate(async ([p, m, b]) => {
    const r = await fetch(p, { method: m, headers: { "content-type": "application/json" }, ...(b ? { body: JSON.stringify(b) } : {}) });
    return { status: r.status, json: await r.json().catch(() => null) };
  }, [path, method, body]);
  const today = await page.evaluate(() => document.querySelector(".cal-journal")?.getAttribute("data-date"));
  const dayNotes = async () => {
    const body = (await api("/api/bootstrap")).json;
    const rows = Array.isArray(body) ? body : body?.nodes;
    if (!Array.isArray(rows)) throw new Error("notes list shape: " + JSON.stringify(body).slice(0, 200));
    return rows.filter((n) => n.title === today && !n.deleted_at);
  };
  const placeholder = page.locator(".journal-placeholder");
  await placeholder.first().waitFor({ timeout: 30_000 });
  check((await dayNotes()).length === 0, "the empty day has no note yet", today);
  await shot("1-empty-day");

  // 1 + 2a. Start the day, write nothing, go back.
  await placeholder.first().tap();
  const content = page.locator(".md-editor-cm .cm-content").first();
  await content.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  const focused = await page.evaluate(() => !!document.activeElement?.closest?.(".cm-content"));
  check(focused, "the caret is in the note's text right after the tap");
  await shot("2-opened");
  await page.goBack();
  await page.locator(".cal-journal").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  check((await dayNotes()).length === 0, "leaving without a word leaves no empty note on the server");
  check(await placeholder.count() === 1, "the day shows 「寫點什麼…」 again");
  await shot("3-left-empty");

  // 2b. Start again (the same day), type a word, go back: it stays.
  await placeholder.first().tap();
  await content.waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1200);
  await page.keyboard.type("今天的一句話");
  await page.waitForTimeout(1500);
  await page.goBack();
  await page.locator(".cal-journal").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(2500);
  check((await dayNotes()).length === 1, "leaving after a word keeps the note", String((await dayNotes()).length));
  check((await page.locator(".cal-journal .day-page-body").innerText()).includes("今天的一句話"), "the day shows that word");

  // 3 + 4. A list with task boxes in the day's note.
  const day = (await dayNotes())[0];
  await api(`/api/nodes/${day.id}`, "PATCH", { markdown: "- [ ] 買牛奶\n- [x] 交作業\n- 一般項目\n1. 第一步" });
  await page.waitForTimeout(1500);
  const boxes = page.locator(".cal-journal .day-page-body .md-checkbox--interactive");
  check(await boxes.count() === 2, "the preview draws two task boxes", String(await boxes.count()));
  await shot("4-list");
  const marks = await page.evaluate(() => [...document.querySelectorAll(".cal-journal .day-page-body li")].map((li) => {
    const style = getComputedStyle(li);
    const list = getComputedStyle(li.parentElement);
    return { text: li.textContent.trim(), type: style.listStyleType, listType: list.listStyleType, pad: parseFloat(list.paddingInlineStart) };
  }));
  const plain = marks.find((m) => m.text.includes("一般項目"));
  const numbered = marks.find((m) => m.text.includes("第一步"));
  check(!!plain && (plain.type !== "none" || plain.pad > 0) && plain.type !== "none", "a bullet item keeps its mark", JSON.stringify(plain));
  check(!!numbered && numbered.type === "decimal", "a numbered item keeps its number", JSON.stringify(numbered));
  await boxes.first().tap();
  await page.waitForTimeout(1500);
  const stillDay = await page.locator(".cal-journal").first().isVisible();
  const saved = (await api(`/api/nodes/${day.id}`)).json?.markdown ?? "";
  check(stillDay && /^- \[x\] 買牛奶\n- \[x\] 交作業/.test(saved), "tapping a box ticks only that box and stays on the day", JSON.stringify(saved.slice(0, 40)));
  await boxes.nth(1).tap();
  await page.waitForTimeout(1500);
  check(/- \[x\] 買牛奶\n- \[ \] 交作業/.test((await api(`/api/nodes/${day.id}`)).json?.markdown ?? ""), "tapping a ticked box clears it");
  await shot("5-ticked");
  await page.locator(".cal-journal .day-page-body li", { hasText: "一般項目" }).tap();
  await page.waitForTimeout(1500);
  check(await page.locator(".md-editor-cm .cm-content").count() > 0, "tapping the words opens the note");
  check(errors.length === 0, "no page errors", errors.join(" | "));
} catch (error) {
  check(false, "the walk ran to the end", String(error).slice(0, 300));
}
await browser.close();
site.close();
console.log(results.every(Boolean) ? "ALL PASS" : "SOME FAILED");
process.exit(results.every(Boolean) ? 0 : 1);
