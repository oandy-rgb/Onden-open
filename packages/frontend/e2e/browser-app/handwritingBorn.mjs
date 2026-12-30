// npm run build:browser (repo root), then: node e2e/browser-app/handwritingBorn.mjs [--shots <dir>]
// A handwritten note is born with a 「手寫」 tab (lib/createKinds NOTE_STARTS, @onden/markdown pagedNoteShape), from both doors
// that start a note — the sidebar ＋ sheet's 「筆記 · 手寫」 and the empty note pane's (components/NewNoteChoices) — on a desktop
// window (1280×800), the owner's tablet profile (layout-audit/env.mjs TABLET_PROFILES "tablet-1204": 1204×714, touch) and a phone
// (Pixel 5): it opens on 「手寫」 with no 「內容」 tab, has `note_pages` and no `ink_data`; one stroke is drawn, a picture inserted
// and a text box typed; the page is reloaded, and all three are still there with 「手寫」 still the tab shown. Emulated windows,
// not real devices. Offline creation needs a server: fullstack/offlineHandwriting.spec.ts.
// Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved, VIEWPORTS, TABLET_PROFILES } from "../layout-audit/env.mjs";
import { smallPng } from "./lib/pageNote.mjs";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite();
const RUNS = [
  { name: "desktop", vp: VIEWPORTS.find((v) => v.id === "1280") },
  { name: "tablet", vp: TABLET_PROFILES.find((v) => v.id === "tablet-1204") },
  { name: "phone", vp: VIEWPORTS.find((v) => v.id === "pixel5") },
];
const DOORS = ["create-sheet", "empty-pane"];

for (const { name, vp } of RUNS) {
  // A phone has no empty note pane: with nothing open it shows the list.
  for (const door of name === "phone" ? ["create-sheet"] : DOORS) {
    const label = `${name} / ${door}`;
    console.log(`\n== ${label}`);
    const { page, context, errors } = await openApp(browser, site, vp, { seed: false });
    const shot = (step) => shots ? page.screenshot({ path: join(shots, `${name}-${door}-${step}.png`) }) : Promise.resolve();
    const attr = (id, key) => page.evaluate(async ({ id, key }) => {
      const rows = await (await fetch(`/api/nodes/${id}/attributes?keys=${key}`)).json();
      return (Array.isArray(rows) ? rows : []).find((a) => a.key === key)?.value ?? null;
    }, { id, key });
    const strokes = async (id) => ((await attr(id, "note_ink")) ?? "").match(/"points"/g)?.length ?? 0;
    const until = async (probe, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await probe()) return true; await page.waitForTimeout(400); } return false; };
    const tabs = () => page.locator(".view-tabs, .phone-view-tabs").first();
    const openNoteId = () => new URL(page.url()).searchParams.get("node");
    const tabNames = async () => tabs().getByRole("tab").allTextContents();
    const selectedTab = async () => (await tabs().locator('[role="tab"][aria-selected="true"]').allTextContents()).map((s) => s.trim());
    const painted = () => page.evaluate(() => [...document.querySelectorAll(".page-ink-surface canvas")].some((c) => {
      const data = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
      if (!data) return false;
      for (let i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
      return false;
    }));

    if (door === "create-sheet") {
      await page.goto(`${site.base}?view=notes`);
      await page.waitForSelector(".obsidian-title-input", { timeout: 120_000 });
      // A phone makes things from the bar's 「＋」 (記一筆, then 「更多…」). The tablet keeps the list folded away
      // (「筆記列表」), and its 「建立」 is in the list.
      const capture = page.locator(".mobile-nav-capture");
      if (await capture.isVisible()) {
        await capture.click();
        await page.locator(".quick-capture-more").click();
      } else {
        const plus = page.getByRole("button", { name: "建立", exact: true }).first();
        if (!(await plus.isVisible())) await page.getByRole("button", { name: /^(返回)?筆記列表$/ }).first().click();
        await plus.click();
      }
      const sheet = page.locator(".create-sheet").first();
      await sheet.waitFor({ timeout: 30_000 });
      check(await sheet.getByRole("radio", { name: "筆記 · 文字" }).count() === 1 && await sheet.getByRole("radio", { name: "筆記 · 白板" }).count() === 1,
        "the ＋ sheet's note row has 文字 · 手寫 · 白板");
      check(await sheet.getByRole("radio", { name: "手寫", exact: true }).count() === 0, "handwriting is no kind of its own in the sheet");
      await sheet.getByRole("radio", { name: "筆記 · 手寫" }).click();
      await shot("1-sheet");
      await sheet.getByRole("button", { name: "建立", exact: true }).click();
    } else {
      // A note that is not there: the pane has nothing open (the notes list is shown with a line saying why).
      await page.goto(`${site.base}?view=notes&node=00000000-0000-4000-8000-000000000999`);
      const empty = page.locator(".obsidian-empty");
      await empty.waitFor({ timeout: 120_000 });
      // (not the notice's own 「關閉」, which this pane holds while the list is folded away, and is there before the choices)
      const starts = empty.locator("button:not(.missing-note-notice button)");
      await starts.first().waitFor({ timeout: 30_000 }); // the choices load with the pane, not the app
      const names = await starts.evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()));
      check(JSON.stringify(names) === JSON.stringify(["筆記 · 文字", "筆記 · 手寫", "筆記 · 白板", "上傳檔案"]), "the empty pane offers the create list's starts and 上傳檔案", names.join("、"));
      await shot("1-empty");
      await empty.getByRole("button", { name: "筆記 · 手寫" }).click();
    }

    await page.waitForSelector(".page-ink-surface", { timeout: 30_000 });
    await page.waitForTimeout(800);
    const id = openNoteId();
    check(!!id, "the new note is open", page.url());
    check(JSON.stringify(await selectedTab()) === JSON.stringify(["手寫"]), "it opens on its 「手寫」 tab", (await selectedTab()).join("、"));
    check(!(await tabNames()).some((t) => t.trim() === "內容"), "it has no 「內容」 tab", (await tabNames()).join("、"));
    check(await until(async () => (await attr(id, "note_pages")) !== null), "it has a page list (note_pages)");
    check((await attr(id, "ink_data")) === null, "it has no ink_data (the older notebook shape)");
    await shot("2-opened");

    const surface = page.locator(".page-ink-surface").first();
    const box = await surface.boundingBox();
    const x0 = box.x + box.width * 0.2, y0 = box.y + Math.min(box.height * 0.3, 200);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= 12; i++) await page.mouse.move(x0 + i * 14, y0 + Math.sin(i / 2) * 30, { steps: 2 });
    await page.mouse.up();
    check(await until(async () => (await strokes(id)) > 0), "the stroke is saved into note_ink");
    // A picture from 「插入」 and a typed text box on the same page.
    await page.locator('[data-ink-insert-input="library"]').setInputFiles(smallPng());
    check(await until(async () => ((await attr(id, "page_images")) ?? "").includes("/api/media/")), "an inserted picture is stored in page_images");
    await page.locator("[data-page-image]").first().waitFor({ timeout: 15_000 });
    await page.locator('[data-ink-tool="text"]').first().click();
    const at = await page.locator("[data-page-key]").first().boundingBox();
    await page.mouse.click(at.x + at.width * 0.25, at.y + Math.min(at.height, page.viewportSize().height - at.y) * 0.75);
    await page.locator(".page-text-input").first().waitFor({ timeout: 10_000 });
    await page.keyboard.type("第三週重點");
    check(await until(async () => ((await attr(id, "page_text")) ?? "").includes("第三週重點")), "a typed text box is stored in page_text");
    await page.locator('[data-ink-tool="hand"], [data-ink-tool="pen"]').first().click();
    await waitSaved(page);
    await shot("3-drawn");

    await page.goto(`${site.base}?view=notes&node=${id}`);
    await page.waitForSelector(".page-ink-surface", { timeout: 60_000 });
    await page.waitForTimeout(1500);
    check(JSON.stringify(await selectedTab()) === JSON.stringify(["手寫"]), "after a reload it still opens on 「手寫」", (await selectedTab()).join("、"));
    check((await strokes(id)) > 0, "after a reload the stroke is still in note_ink", String(await strokes(id)));
    check(await until(painted, 10_000), "after a reload the stroke is drawn on the page");
    check(await until(async () => (await page.locator("[data-page-image]").count()) === 1, 10_000), "after a reload the picture is on the page");
    check(await until(async () => (await page.locator("[data-page-text-box]").allInnerTexts()).some((t) => t.includes("第三週重點")), 10_000), "after a reload the text box is on the page");
    check((await attr(id, "ink_data")) === null, "after a reload there is still no ink_data");
    await shot("4-reloaded");
    check(errors.length === 0, "no page errors", errors.join(" | "));
    await context.close();
  }
}

await browser.close();
site.close?.();
console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nall checks passed");
process.exit(failures.length ? 1 : 0);
