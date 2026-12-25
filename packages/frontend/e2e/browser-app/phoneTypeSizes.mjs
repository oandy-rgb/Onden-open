// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/phoneTypeSizes.mjs [--shots <dir> --prefix <name>]
// A phone's text sizes (styles/global.css `.phone-*`, docs/agents/appearance-rules.md §4.2), measured in real Chromium (Pixel 5 at 390×844):
//   title    every page in PAGES names itself at one size (16, semibold)
//   list     note and tag rows are 15 and regular weight, with or without rows under them, and keep their 44px height
//   arrow    ▸ and ▾ are drawn at the 16px icon size in the text colour, and keep their 44px reach
//   selected the selected row still stands out
//   label    a space's name is 13, in the person's own capitals
//   members  「成員與權限」 is its icon alone: a 44px square nothing else overlaps, the space's long name giving way on one line
//   large    at the largest 介面字級 all of the above scales with the setting
//   widths   360, 390 and 768 (a tablet held upright, where a title is 17), light and dark
//   wide     a computer's sidebar is as before (1280, and 1204 by touch)
// Not measured: the Settings page and the Tasks / day pages. Exit code 1 when a check fails.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";
import { IDS } from "../layout-audit/seed.mjs";

/** The pages that must name themselves alike. `heading`: a title the page also draws itself. A new page is one more row. */
const PAGES = [
  { view: "capture" },
  { view: "graph", heading: ".node-lens-title" },
  { view: "timeline" },
  { view: "review", heading: ".panel-header-title" },
  { view: "rss" },
  { view: "website" },
  { view: "map" },
];
const TITLES = ".app-page-name, .phone-page-title, .panel-header-title, .node-lens-title";
const LONG_SPACE = "資工系專題研究與期末報告共用的空間 Final Project";

const arg = (name) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null;
const shots = arg("--shots");
const prefix = arg("--prefix") ?? "after";
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const site = await startSite();
const phone = { ...VIEWPORTS.find((v) => v.id === "pixel5"), width: 390, height: 844 };

const addData = async (page) => {
  const post = (path, body, method = "POST") => page.evaluate(async ({ path, body, method }) => {
    const r = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.status >= 300 && r.status !== 409) throw new Error(`${method} ${path} → ${r.status}`);
    return r.json().catch(() => null);
  }, { path, body, method });
  for (const module of ["review", "rss", "website", "map"]) await post("/api/workspace/modules", { module, imported: true }, "PATCH");
  const space = await post("/api/spaces", { name: LONG_SPACE });
  await post("/api/nodes", { title: "另一個空間裡標題很長的筆記：期末報告的分工與時程表草稿", markdown: "內文。", space_id: space.id });
  const course = await post("/api/tags", { name: "課程" });
  await post("/api/tags", { name: "作業系統", parent_id: course.id });
};

/** Text of every element the selector finds on screen, with what it is drawn at. */
const styles = (page, selector) => page.evaluate((selector) => [...document.querySelectorAll(selector)]
  .filter((e) => e.getClientRects().length && e.textContent.trim())
  .map((e) => { const s = getComputedStyle(e); return { text: e.textContent.trim().slice(0, 20), size: Math.round(parseFloat(s.fontSize) * 100) / 100, weight: s.fontWeight, transform: s.textTransform }; }), selector);
const shot = (page, name) => shots ? page.screenshot({ path: join(shots, `${prefix}-${name}.png`) }) : Promise.resolve();
const settle = (page) => page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));

/** The note list with every branch open, reached as a person does (from a note, back to the list). */
const openList = async (page) => {
  // By address, not by tapping a row on the start page: the app may still be opening a note over that list.
  await page.goto(`${site.base}?view=notes&node=${IDS.long}`);
  await page.locator(".obsidian-title-input").waitFor();
  await page.getByRole("button", { name: "筆記列表" }).tap();
  await page.locator(".obsidian-sidebar .obsidian-page-button").first().waitFor();
  const closed = page.locator(".obsidian-sidebar .obsidian-group-toggle", { hasText: "▸" });
  for (let i = 0; i < 10 && await closed.count(); i++) await closed.first().tap();
  await page.locator(".obsidian-sidebar .sb-item-title", { hasText: "孫筆記" }).waitFor();
  await page.locator(".obsidian-sidebar .sb-item-title", { hasText: "另一個空間裡" }).waitFor();
  await settle(page);
};

/** Each members button: its size, what answers a tap across it, and which other controls' reach (their ::after
 *  included) runs into it. */
const members = (page) => page.evaluate(() => {
  const reach = (e) => {
    const r = e.getBoundingClientRect();
    const after = getComputedStyle(e, "::after");
    const drawn = after.content !== "none" && after.position === "absolute";
    const w = Math.max(r.width, drawn ? parseFloat(after.width) || 0 : 0);
    const h = Math.max(r.height, drawn ? parseFloat(after.height) || 0 : 0);
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 };
  };
  const controls = [...document.querySelectorAll(".obsidian-sidebar button, .obsidian-sidebar [role=button], .mobile-bottom-nav button, .app-topbar button")]
    .filter((e) => e.getClientRects().length);
  return [...document.querySelectorAll(".sb-space-members")].map((button) => {
    button.scrollIntoView({ block: "center" });
    const r = button.getBoundingClientRect();
    const points = [];
    for (const fx of [0.03, 0.5, 0.97]) for (const fy of [0.03, 0.5, 0.97]) points.push([r.left + r.width * fx, r.top + r.height * fy]);
    const missed = points.filter(([x, y]) => !button.contains(document.elementFromPoint(x, y))).length;
    const crossing = controls.filter((e) => e !== button).filter((e) => {
      const o = reach(e);
      return Math.min(o.right, r.right) - Math.max(o.left, r.left) > 0.5 && Math.min(o.bottom, r.bottom) - Math.max(o.top, r.top) > 0.5;
    }).map((e) => `${e.className} ${e.textContent.trim().slice(0, 12)}`);
    const heading = button.closest(".sb-space-heading");
    const label = heading.querySelector(".sb-space-heading__label");
    const probe = document.body.appendChild(Object.assign(document.createElement("span"), { style: "color: var(--ac-accent)" }));
    const accent = getComputedStyle(probe).color;
    probe.remove();
    const text = button.querySelector(".sb-space-members__text");
    return {
      width: r.width, height: r.height, missed, crossing,
      shrink: getComputedStyle(button).flexShrink,
      accent: getComputedStyle(button).color === accent,
      words: !!text.getClientRects().length,
      name: button.getAttribute("aria-label"), title: button.getAttribute("title"),
      space: label.textContent,
      labelCut: label.scrollWidth > label.clientWidth,
      labelEllipsis: getComputedStyle(label).textOverflow,
      labelOneLine: label.getBoundingClientRect().height < parseFloat(getComputedStyle(label).fontSize) * 2,
      besideLabel: label.getBoundingClientRect().right <= r.left + 0.5,
    };
  });
});

const same = (a, b) => Math.abs(a - b) < 0.05;

/** The ▸／▾ buttons on screen: glyph, size, whether drawn in the text colour, and the box a finger reaches. */
const arrows = (page) => page.evaluate(() => {
  const probe = document.body.appendChild(Object.assign(document.createElement("span"), { style: "color: var(--ac-ink)" }));
  const ink = getComputedStyle(probe).color;
  probe.remove();
  return [...document.querySelectorAll(".obsidian-sidebar button.obsidian-group-toggle")].filter((e) => e.getClientRects().length).map((e) => {
    const s = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    const after = getComputedStyle(e, "::after");
    return {
      glyph: e.textContent.trim(), size: parseFloat(s.fontSize), ink: s.color === ink,
      width: Math.max(r.width, parseFloat(after.width) || 0), height: Math.max(r.height, parseFloat(after.height) || 0),
    };
  });
});

function checkArrows(found, what) {
  check(found.every((a) => a.size === 16 && a.ink), `${what}: ▸／▾ are 16px in the text colour`, JSON.stringify([...new Set(found.map((a) => `${a.glyph} ${a.size} ${a.ink}`))]));
  check(found.every((a) => a.width >= 43.9 && a.height >= 43.9), `${what}: ▸／▾ keep a 44px reach`, JSON.stringify([...new Set(found.map((a) => `${a.width}×${a.height}`))]));
}

/** Titles, list, labels and members on a phone at one 介面字級; `scale` is that setting's base over the default 14.
 *  `pages`: also walk PAGES. `title`: what a page's name is drawn at, at the default size. */
async function onPhone(uiSize, scale, tag, { width = 390, dark = false, title = 16, pages = false } = {}) {
  const vp = { ...phone, width, dark, ...(uiSize ? { storage: { "theme.ui_size": uiSize } } : {}) };
  const { page, context } = await openApp(browser, site, vp, { extraSeed: addData });
  const want = (px) => Math.round(px * scale * 100) / 100;
  const isRow = (r) => same(r.size, want(15)) && r.weight === "400";
  const drawn = (found) => JSON.stringify([...new Set(found.map((r) => `${r.size} ${r.weight}`))]);

  for (const { view, heading } of pages ? PAGES : []) {
    await page.goto(`${site.base}?view=${view}`);
    await page.locator(".app-topbar .app-page-name").waitFor();
    if (heading) await page.locator(heading).first().waitFor();
    await settle(page);
    const titles = await styles(page, TITLES);
    check(titles.length >= (heading ? 2 : 1) && titles.every((t) => same(t.size, want(16)) && t.weight === "600"),
      `${tag}title: ${view} is ${want(16)}px semibold`, JSON.stringify(titles));
    await shot(page, `${tag}page-${view}`);
  }

  await openList(page);
  const names = await styles(page, ".app-topbar .app-page-name");
  check(names.length === 1 && same(names[0].size, want(title)) && names[0].weight === "600", `${tag}title: the list is named at ${want(title)}px semibold`, JSON.stringify(names));
  // Both states of the arrow, in the picture and in the measure: one group closed, the others open.
  const open = page.locator(".obsidian-sidebar button.obsidian-group-toggle", { hasText: "▾" });
  await open.last().tap();
  await settle(page);
  await shot(page, `${tag}list`);
  const rows = await styles(page, ".obsidian-sidebar .obsidian-page-button .sb-item-title");
  check(rows.length >= 10 && rows.every(isRow), `${tag}list: note rows are ${want(15)}px regular`, drawn(rows));
  const parents = await styles(page, ".obsidian-sidebar .obsidian-group-title .sb-item-title");
  check(parents.length >= 2 && parents.every(isRow), `${tag}list: rows with notes under them are regular too`, drawn(parents));
  const found2 = await arrows(page);
  check(["▸", "▾"].every((g) => found2.some((a) => a.glyph === g)), `${tag}arrow: a closed and an open row are on screen`);
  checkArrows(found2, `${tag}arrow`);
  const heights = await page.evaluate(() => [...document.querySelectorAll(".obsidian-sidebar .obsidian-page-button")].map((e) => Math.round(e.closest(".obsidian-page-row, .obsidian-group-header").getBoundingClientRect().height)));
  check(heights.every((h) => h === 46), `${tag}list: rows keep their height (44px button, 1px border)`, JSON.stringify([...new Set(heights)]));
  // The phone's list marks no row after a note is closed: the selected look is put on the first row for the picture.
  const first = page.locator(".obsidian-sidebar .obsidian-page-button").first();
  const background = () => first.evaluate((e) => getComputedStyle(e.closest(".obsidian-page-row, .obsidian-group-header")).backgroundColor);
  const unselected = await background();
  await first.evaluate((e) => e.classList.add("active"));
  await settle(page); // the row's background has a transition: read it after a frame
  const selected = await background();
  check(selected !== unselected && selected !== "rgba(0, 0, 0, 0)", `${tag}selected: the selected row stands out`, `${unselected} → ${selected}`);
  await shot(page, `${tag}list-first-selected`);
  await first.evaluate((e) => e.classList.remove("active"));
  const labels = await styles(page, ".obsidian-sidebar .sb-space-heading__label");
  check(labels.length >= 3 && labels.every((l) => same(l.size, want(13)) && l.transform === "none"), `${tag}label: space names are ${want(13)}px as written`, JSON.stringify(labels));

  const found = await members(page);
  check(found.length >= 2, `${tag}members: shared spaces have the button`, `${found.length}`);
  for (const m of found) {
    const what = `${tag}members (${m.space.slice(0, 8)})`;
    check(m.width >= 43.9 && m.height >= 43.9 && m.shrink === "0" && m.missed === 0, `${what}: a 44px square that answers taps and does not shrink`, `${m.width}×${m.height}, shrink ${m.shrink}, missed ${m.missed}/9`);
    check(m.crossing.length === 0, `${what}: no other control's reach runs into it`, JSON.stringify(m.crossing));
    check(!m.words && !m.accent && m.name.includes(m.space) && !!m.title, `${what}: the icon alone, named, not in the accent colour`, JSON.stringify({ words: m.words, accent: m.accent, name: m.name, title: m.title }));
    check(m.labelOneLine && m.labelEllipsis === "ellipsis" && m.besideLabel && (m.space !== LONG_SPACE || width >= 768 || m.labelCut), `${what}: the name stays on one line beside it`, JSON.stringify({ cut: m.labelCut, oneLine: m.labelOneLine, beside: m.besideLabel }));
  }
  await page.locator(".sb-space-members").last().evaluate((e) => e.scrollIntoView({ block: "center" }));
  await shot(page, `${tag}list-spaces`);

  await page.locator(".obsidian-sidebar").getByRole("tab", { name: "標籤" }).or(page.locator(".obsidian-sidebar").getByRole("button", { name: "標籤", exact: true })).first().tap();
  await page.locator(".sb-tagtree-label").first().waitFor();
  const tags = await styles(page, ".sb-tagtree-label");
  check(tags.length >= 3 && tags.every(isRow), `${tag}list: tag rows are ${want(15)}px regular`, drawn(tags));
  checkArrows(await arrows(page), `${tag}tag arrow`);
  await shot(page, `${tag}tags`);
  await page.locator(".obsidian-sidebar button.obsidian-group-toggle", { hasText: "▸" }).first().tap();
  await page.locator(".sb-tagtree-label", { hasText: "作業系統" }).waitFor();
  const inside = await styles(page, ".sb-tagtree-label");
  check(inside.every(isRow), `${tag}list: tag rows inside an open tag are ${want(15)}px regular`, drawn(inside));
  checkArrows(await arrows(page), `${tag}open tag arrow`);
  await shot(page, `${tag}tags-open`);

  await page.goto(`${site.base}?view=notes&node=${IDS.long}`);
  await page.locator(".cm-content").first().waitFor();
  await settle(page);
  await shot(page, `${tag}note`);
  await context.close();
}

await onPhone(null, 1, "", { pages: true });
await onPhone("large", 16 / 14, "large-", { pages: true });
await onPhone(null, 1, "dark-", { dark: true });
await onPhone("large", 16 / 14, "large-dark-", { dark: true });
for (const [width, title] of [[360, 16], [768, 17]]) {
  for (const dark of [false, true]) {
    const tag = `${width}${dark ? "-dark" : ""}-`;
    await onPhone(null, 1, tag, { width, dark, title });
    await onPhone("large", 16 / 14, `large-${tag}`, { width, dark, title });
  }
}

// ── a computer: the sidebar as before
for (const [id, arrowSize] of [["1280", 11], ["1204", 12.5]]) {
  // At 1204 the sidebar fits only with the right panel closed.
  const vp = { ...VIEWPORTS.find((v) => v.id === id), ...(id === "1204" ? { storage: { "onden.inspectorOpen": "0" } } : {}) };
  const { page, context } = await openApp(browser, site, vp, { extraSeed: addData });
  await page.locator(".obsidian-sidebar .sb-item-title").first().waitFor();
  const rows = await styles(page, ".obsidian-sidebar .sb-item-title");
  const parents = await styles(page, ".obsidian-sidebar .obsidian-group-title .sb-item-title");
  const labels = await styles(page, ".obsidian-sidebar .sb-space-heading__label");
  check(rows.every((r) => r.size === 13), `wide ${id}: note rows stay 13px`, JSON.stringify([...new Set(rows.map((r) => r.size))]));
  check(parents.length > 0 && parents.every((r) => r.weight === "600"), `wide ${id}: rows with notes under them stay semibold`, JSON.stringify([...new Set(parents.map((r) => r.weight))]));
  const found = await arrows(page);
  check(found.length > 0 && found.every((a) => same(a.size, arrowSize) && !a.ink), `wide ${id}: ▸ stays ${arrowSize}px and muted`, JSON.stringify([...new Set(found.map((a) => `${a.size} ${a.ink}`))]));
  check(labels.length > 0 && labels.every((l) => l.size === 11 && l.transform === "uppercase"), `wide ${id}: space names stay 11px capitals`, JSON.stringify(labels.slice(0, 2)));
  if (id === "1280") check(await page.locator(".sb-space-members__text").first().isVisible(), "wide: the members button keeps its words");
  await context.close();
}

await browser.close();
site.close?.();
if (failures.length) { console.log(`\n${failures.length} failed:\n- ${failures.join("\n- ")}`); process.exit(1); }
console.log("\nall passed");
