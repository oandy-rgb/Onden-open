// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/captureLinkBookmark.mjs [--shots <dir>]
// Quick capture with nothing but one web address, in real Chromium on a desktop window (1280×800) and a tablet window
// (820×1180, touch): open 記一筆 → paste a link → 儲存 → exactly one note holds the link and the box says where it went;
// the sidebar's 建立 menu has no 書籤. The browser app's server (a worker in the page) refuses POST /api/bookmark (a
// browser may not read other sites' pages: backend/src/browser/unavailable.ts), so here the capture must fall back to
// an ordinary note with the link: the "the server did not make the bookmark" path, end to end. What the worker
// answered is printed. Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved } from "../layout-audit/env.mjs";

const shots = process.argv.includes("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite();
const RUNS = [
  { name: "desktop-1280", vp: { id: "1280", width: 1280, height: 800 } },
  { name: "tablet-820", vp: { id: "tablet-820", width: 820, height: 1180, touch: true } },
];
const LINK = "https://example.com/onden-capture-test";

for (const { name, vp } of RUNS) {
  console.log(`\n== ${name}`);
  const { page, context, errors } = await openApp(browser, site, vp, { seed: false });
  const shot = (label) => shots ? page.screenshot({ path: join(shots, `${name}-${label}.png`) }) : Promise.resolve();
  // The page's requests to /api go to the worker without touching the network, so the answers are counted in the page.
  await page.evaluate(() => {
    window.__bookmarkAnswers = [];
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await original(input, init);
      const url = typeof input === "string" ? input : input.url;
      const method = (init?.method ?? (typeof input === "string" ? "GET" : input.method) ?? "GET").toUpperCase();
      if (new URL(url, location.href).pathname === "/api/bookmark" && method === "POST") window.__bookmarkAnswers.push(response.status);
      return response;
    };
  });

  // The 建立 menu (the sidebar's ＋): no 書籤 any more.
  const createButton = page.locator('.sb-bar-btn[aria-haspopup="dialog"]').first();
  // A narrow window has no sidebar on screen: there the full menu is 記一筆's 「更多…」 (what the bottom ＋ opens).
  const wide = await createButton.isVisible().catch(() => false);
  if (!wide) {
    await page.keyboard.press("Control+Shift+N");
    await page.locator(".quick-capture-more").click({ timeout: 15_000 }).catch(() => {});
    await page.locator(".create-sheet-popover, .create-sheet-layer").first().waitFor({ timeout: 15_000 }).catch(() => {});
    await shot("0-more");
  }
  if (wide || await page.locator(".create-sheet-popover, .create-sheet-layer").count()) {
    if (wide) await createButton.click();
    await page.waitForTimeout(600);
    const menu = page.locator(".create-sheet-popover, .create-sheet-layer").last();
    const labels = (await menu.innerText().catch(() => "")).replace(/\s+/g, " ");
    console.log(`     建立 menu: ${labels}`);
    check(labels.length > 0, "the 建立 menu opens");
    check(!labels.includes("書籤"), "the 建立 menu has no 書籤");
    await shot("1-create-menu");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  } else {
    check(false, "the 建立 menu is on screen (sidebar ＋, or 記一筆 › 更多…)");
  }

  // 記一筆: Ctrl+Shift+N opens the box (the same event the phone's ＋ and the palette send).
  await page.keyboard.press("Control+Shift+N");
  const box = page.locator(".quick-capture-textarea");
  await box.waitFor({ timeout: 15_000 });
  check((await page.locator(".quick-capture-kind[aria-label='書籤']").count()) === 0, "no 書籤 icon beside the box");
  await box.fill(`  ${LINK}  `);
  await shot("2-capture-filled");
  await page.locator(".quick-capture-save").click();
  const saved = page.locator(".quick-capture-saved");
  const savedShown = await saved.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  check(savedShown, "the box says the capture was saved", savedShown ? await saved.innerText() : "");
  check((await box.inputValue()) === "", "the box is empty for the next capture");
  await shot("3-capture-saved");
  await waitSaved(page).catch(() => {});

  const answers = await page.evaluate(() => window.__bookmarkAnswers);
  console.log(`     POST /api/bookmark answered: ${answers.length ? answers.join(", ") : "not sent"}`);
  const made = await page.evaluate(async (link) => {
    const rows = (await (await fetch("/api/bootstrap")).json()).nodes ?? [];
    const found = [];
    for (const row of rows) {
      const node = await (await fetch(`/api/nodes/${row.id}`)).json();
      const attrs = await (await fetch(`/api/nodes/${row.id}/attributes?keys=bookmark_url`)).json();
      const bookmark = (Array.isArray(attrs) ? attrs : []).find((a) => a.key === "bookmark_url")?.value ?? null;
      if ((node.markdown ?? "").includes(link) || bookmark === link) found.push({ title: node.title, markdown: (node.markdown ?? "").slice(0, 200), bookmark });
    }
    return found;
  }, LINK).catch((e) => { console.log(`     reading notes failed: ${String(e).slice(0, 160)}`); return []; });
  for (const n of made) console.log(`     note: title=${JSON.stringify(n.title)} bookmark_url=${n.bookmark ?? "-"} body=${JSON.stringify(n.markdown)}`);
  check(made.length === 1, "exactly one note holds the link", `${made.length} found`);
  if (answers.length && answers.every((s) => s >= 400)) {
    check(made[0]?.bookmark === null && made[0]?.markdown === LINK, "refused bookmark: an ordinary note whose text is the link");
  }

  // The note in the 收件匣 list.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await page.getByText("收件匣", { exact: false }).first().click().catch(() => {});
  await page.waitForTimeout(800);
  await shot("4-inbox");
  check(errors.length === 0, "no page errors", errors.join(" | "));
  await context.close();
}

await browser.close();
await site.close?.();
if (failures.length) { console.log(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall checks passed");
