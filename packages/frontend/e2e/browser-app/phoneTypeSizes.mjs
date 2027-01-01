// ONDEN_PEER_TRANSPORT=0 npm run build:browser (repo root), then: node e2e/browser-app/phoneTypeSizes.mjs [--shots <dir> --prefix <name> --dir <dist>]
// A phone's text sizes (styles/global.css `.phone-*`, docs/agents/appearance-rules.md §4.2), measured in real Chromium (Pixel 5 at 390×844):
//   title    every page in phoneScreens.json names itself at one size (16, semibold); a head of tabs, by the chosen tab
//   unread   article titles are regular, read or not (the ink tells them apart)
//   screens  its list rows are 15 regular, dates／sources／group headings 13, tabs and secondary buttons 14; the same
//            for search, the command palette, backlinks, the info panel, a tag page, 更多 and the settings list
//   search   a long title among the results ends in 「…」; the first matched word in every result line, sidebar and
//            command palette, Chinese and English, is wholly in view
//   list     note and tag rows are 15 and regular weight, with or without rows under them, and keep their 44px height
//   arrow    ▸ and ▾ are drawn at the 16px icon size in the text colour, and keep their 44px reach
//   selected the selected row still stands out
//   label    a space's name is 13 semibold, in the person's own capitals
//   members  「成員與權限」 is its icon alone: a 44px square nothing else overlaps, the space's long name giving way on one line
//   large    at the largest 介面字級 all of the above scales with the setting
//   widths   360, 390 and 768 (a tablet held upright, where a title is 17), light and dark
//   wide     a computer's sidebar is as before (1280, and 1204 by touch)
// Not measured: the Tasks / day pages, a review card, cards, tables and note text. Exit code 1 when a check fails.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, startSite, openApp, waitSaved, VIEWPORTS } from "../layout-audit/env.mjs";
import { IDS } from "../layout-audit/seed.mjs";
import { enableModules, fakeAiWork } from "./helpers/aiWork.mjs";
import { accountRow, accountSettings, listHead, listMore, moreTab } from "./helpers/phoneShell.mjs";

/** Every page of the app, with what it lists (test/guards/phoneScreens.guard.test.ts: none is left out). */
const SCREENS = JSON.parse(readFileSync(new URL("./phoneScreens.json", import.meta.url), "utf8"));
const FEED = { title: "範例來源", etag: null, lastModified: null, notModified: false, items: [
  { guid: "1", title: "作業系統的排程器是怎麼決定下一個行程的", url: "https://feed.example.test/1", publishedAt: "2026-12-24T01:00:00Z", contentHtml: "<p>固定的摘要。</p>", author: null },
  { guid: "2", title: "讀過的一則：虛擬記憶體與分頁置換", url: "https://feed.example.test/2", publishedAt: "2026-12-23T01:00:00Z", contentHtml: "<p>固定的摘要。</p>", author: null },
] };
const TITLES = ".app-page-name, .phone-page-title, .panel-header-title, .node-lens-title";
/** A phone's History tabs are in the page's head. */
const HISTORY_TABS = ".history-lens-pane .phone-page-head [role=tab]";
const LONG_SPACE = "資工系專題研究與期末報告共用的空間 Final Project 2027 春季班";

const arg = (name) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null;
const shots = arg("--shots");
const prefix = arg("--prefix") ?? "after";
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (ok, what, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? ` — ${detail}` : ""}`); if (!ok) failures.push(what); };

const browser = await launch();
const dir = arg("--dir") ?? "dist-browser";
// The browser edition reads no feed (no parser in its build), so a copy of the build answers for one host where the
// feed is read: the reader then has a row to measure.
const copy = mkdtempSync(join(tmpdir(), "onden-phone-type-"));
cpSync(resolve(fileURLToPath(new URL("../..", import.meta.url)), dir), copy, { recursive: true });
const worker = readFileSync(join(copy, "worker.js"), "utf8");
const readFeed = /async function [\w$]+\(([\w$]+),([\w$]+)=\{\}\)\{(?=if\([\w$]+\)return [\w$]+\(\1,\2\);let [\w$]+=\{"User-Agent":"Onden\/1\.0 \(rss reader\)")/;
if (!readFeed.test(worker)) throw new Error("worker.js: where a feed is read was not found");
writeFileSync(join(copy, "worker.js"), worker.replace(readFeed, (head, url) => `${head}if(String(${url}).includes("feed.example.test"))return ${JSON.stringify(FEED)};`));
const site = await startSite(copy);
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
  const inbox = await post("/api/capture/inbox", {});
  await post("/api/nodes", { title: "收件匣裡標題很長很長很長很長的一則捕捉內容，手機上一定放不下一行", markdown: "內文。", tag_ids: [inbox.tag_id] });
  const gone = await post("/api/nodes", { title: "被刪掉的筆記：標題很長很長很長很長很長很長很長很長，一定放不下", markdown: "內文。" });
  await post(`/api/nodes/${gone.id ?? gone.node.id}`, {}, "DELETE");
  await post("/api/nodes", { title: "English note", markdown: "This fairly long English sentence keeps going for a while before the deadline and a few words after it." });
  await post("/api/pointers", { target_id: IDS.childA, parent_id: IDS.long, order_key: "a0" });
  await post("/api/rss/subscribe", { url: "https://feed.example.test/rss.xml", title: "範例來源" });
  // One row read and one not: the two are told apart by weight.
  const read = await page.evaluate(async () => (await (await fetch("/api/rss/items")).json()).items.find((i) => i.title.startsWith("讀過的一則")).id);
  await post(`/api/rss/items/${read}/seen`, {});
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
  const closed = page.locator(".obsidian-sidebar .obsidian-group-toggle[aria-expanded=false]");
  // A note that only has a pointer under it gets its arrow when the pointers arrive, after the others.
  const pointer = page.locator(".obsidian-sidebar .obsidian-page-row--pointer").first();
  for (let i = 0; i < 30 && (await closed.count() || !await pointer.isVisible()); i++) {
    if (await closed.count()) await closed.first().tap();
    else await page.waitForTimeout(200);
  }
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
  const controls = [...document.querySelectorAll(".obsidian-sidebar button, .obsidian-sidebar [role=button], .mobile-bottom-nav button, .phone-page-head button")]
    .filter((e) => e.getClientRects().length);
  return [...document.querySelectorAll(".sb-space-members")].map((button) => {
    button.scrollIntoView({ block: "center" });
    const r = button.getBoundingClientRect();
    const points = [];
    // 6% in: past the button's rounded corner, which hit testing rightly leaves to what is under it.
    for (const fx of [0.06, 0.5, 0.94]) for (const fy of [0.06, 0.5, 0.94]) points.push([r.left + r.width * fx, r.top + r.height * fy]);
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
      // The name is a 44px button: its text is measured, not its box.
      labelOneLine: (() => { const text = document.createRange(); text.selectNodeContents(label); return text.getBoundingClientRect().height < parseFloat(getComputedStyle(label).fontSize) * 2; })(),
      besideLabel: label.getBoundingClientRect().right <= r.left + 0.5,
    };
  });
});

const same = (a, b) => Math.abs(a - b) < 0.05;

/** Each one-line snippet on screen: its first marked word, whether all of it is inside the line, and whether a space
 *  written just before it is drawn just before it. */
const firstHits = (page, selector) => page.evaluate((selector) => [...document.querySelectorAll(selector)]
  .filter((e) => e.getClientRects().length && e.querySelector("mark"))
  .map((e) => {
    const line = e.getBoundingClientRect();
    const mark = e.querySelector("mark");
    const r = mark.getBoundingClientRect();
    const before = e.querySelector(".snippet-line-lead > span");
    const last = before?.lastChild;
    const space = document.createRange();
    if (last?.textContent.endsWith(" ")) { space.setStart(last, last.textContent.length - 1); space.setEnd(last, last.textContent.length); }
    const spaced = space.collapsed || Math.abs(space.getBoundingClientRect().right - r.left) < 1;
    return { word: mark.textContent, seen: r.width > 0 && r.left >= line.left - 0.5 && r.right <= line.right + 0.5, spaced, text: e.textContent.slice(0, 40) };
  }), selector);

/** The ▸／▾ buttons on screen: glyph, size, whether drawn in the text colour, and the box a finger reaches. */
const arrows = (page) => page.evaluate(() => {
  const probe = document.body.appendChild(Object.assign(document.createElement("span"), { style: "color: var(--ac-ink)" }));
  const ink = getComputedStyle(probe).color;
  probe.remove();
  return [...document.querySelectorAll(".obsidian-sidebar button.obsidian-group-toggle")].filter((e) => e.getClientRects().length).map((e) => {
    const s = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    const after = getComputedStyle(e, "::after");
    // The note list draws an icon, the tag tree the character.
    const icon = e.querySelector("svg");
    return {
      glyph: e.getAttribute("aria-expanded") === "true" ? "▾" : "▸", size: icon ? icon.getBoundingClientRect().width : parseFloat(s.fontSize), ink: s.color === ink,
      width: Math.max(r.width, parseFloat(after.width) || 0), height: Math.max(r.height, parseFloat(after.height) || 0),
    };
  });
});

function checkArrows(found, what) {
  check(found.every((a) => a.size === 16 && a.ink), `${what}: ▸／▾ are 16px in the text colour`, JSON.stringify([...new Set(found.map((a) => `${a.glyph} ${a.size} ${a.ink}`))]));
  check(found.every((a) => a.width >= 43.9 && a.height >= 43.9), `${what}: ▸／▾ keep a 44px reach`, JSON.stringify([...new Set(found.map((a) => `${a.width}×${a.height}`))]));
}

/** The note and tag lists on a phone at one 介面字級; `scale` is that setting's base over the default 14. */
async function onPhone(uiSize, scale, tag, { width = 390, dark = false } = {}) {
  const vp = { ...phone, width, dark, ...(uiSize ? { storage: { "theme.ui_size": uiSize } } : {}) };
  const { page, context } = await openApp(browser, site, vp, { extraSeed: addData });
  const want = (px) => Math.round(px * scale * 100) / 100;
  const isRow = (r) => same(r.size, want(15)) && r.weight === "400";
  const drawn = (found) => JSON.stringify([...new Set(found.map((r) => `${r.size} ${r.weight}`))]);

  await openList(page);
  // The list's head is its tabs: the chosen one is the page's name, at the tab's size.
  const names = await styles(page, ".obsidian-sidebar > .phone-page-head [role=tab][aria-selected=true]");
  check(names.length === 1 && same(names[0].size, want(15)) && names[0].weight === "600", `${tag}title: the list is named at ${want(15)}px semibold`, JSON.stringify(names));
  // Both states of the arrow, in the picture and in the measure: one group closed, the others open.
  const open = page.locator(".obsidian-sidebar button.obsidian-group-toggle[aria-expanded=true]");
  await open.last().tap();
  await settle(page);
  await shot(page, `${tag}list`);
  const rows = await styles(page, ".obsidian-sidebar .obsidian-page-button .sb-item-title");
  // Folders are told from notes by light, not weight (test/phoneListShade.test.ts).
  const notes = await styles(page, ".obsidian-sidebar .obsidian-page-row .obsidian-page-button .sb-item-title");
  check(rows.length >= 10 && notes.length >= 5 && notes.every(isRow), `${tag}list: note rows are ${want(15)}px regular`, drawn(notes));
  const parents = await styles(page, ".obsidian-sidebar .obsidian-group-title .sb-item-title");
  check(parents.length >= 2 && parents.every(isRow), `${tag}list: rows with notes under them are ${want(15)}px regular`, drawn(parents));
  const found2 = await arrows(page);
  check(["▸", "▾"].every((g) => found2.some((a) => a.glyph === g)), `${tag}arrow: a closed and an open row are on screen`);
  checkArrows(found2, `${tag}arrow`);
  const heights = await page.evaluate(() => [...document.querySelectorAll(".obsidian-sidebar .obsidian-page-button")].map((e) => Math.round(e.closest(".obsidian-page-row, .obsidian-group-header").getBoundingClientRect().height)));
  check(heights.every((h) => h === 44), `${tag}list: rows are 44px from one to the next`, JSON.stringify([...new Set(heights)]));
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
  check(labels.length >= 3 && labels.every((l) => same(l.size, want(13)) && l.weight === "600" && l.transform === "none"), `${tag}label: space names are ${want(13)}px semibold as written`, JSON.stringify(labels));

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
  await page.locator(".obsidian-sidebar button.obsidian-group-toggle[aria-expanded=false]").first().tap();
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

await onPhone(null, 1, "");
await onPhone("large", 16 / 14, "large-");
await onPhone(null, 1, "dark-", { dark: true });
await onPhone("large", 16 / 14, "large-dark-", { dark: true });
for (const width of [360, 768]) {
  for (const dark of [false, true]) {
    const tag = `${width}${dark ? "-dark" : ""}-`;
    await onPhone(null, 1, tag, { width, dark });
    await onPhone("large", 16 / 14, `large-${tag}`, { width, dark });
  }
}

// ── every screen's list
const ROLES = {
  title: { px: 16, weight: "600" },
  tabs: { px: 15, weight: "600" }, // a head of tabs names the page with the chosen one
  spaces: { px: 13, weight: "600" }, // a space's name over its notes
  rows: { px: 15, weight: "400" },
  unread: { px: 15, weight: "400" }, // an article not yet read
  labels: { px: 13 },
  controls: { px: 14 },
};

async function inventory(uiSize, scale, tag, { width = 390, dark = false, title = 16 } = {}) {
  const vp = { ...phone, width, dark, ...(uiSize ? { storage: { "theme.ui_size": uiSize } } : {}) };
  const { page, context } = await openApp(browser, site, vp, { extraSeed: addData });
  const tap = async (locator) => { await locator.first().tap({ timeout: 10_000 }); await settle(page); };
  const button = (name) => page.getByRole("button", { name });
  const measure = async (name, roles) => {
    for (const [role, selectors] of Object.entries(roles)) {
      const want = ROLES[role];
      if (!want) continue;
      const px = Math.round((role === "title" ? title : want.px) * scale * 100) / 100;
      for (const selector of selectors) {
        await page.locator(selector).first().waitFor({ timeout: 10_000 }).catch(() => {});
        const found = await styles(page, selector);
        check(found.length > 0 && found.every((f) => same(f.size, px) && (!want.weight || f.weight === want.weight)),
          `${tag}${name}: ${role} ${selector} is ${px}px${want.weight ? ` ${want.weight}` : ""}`,
          found.length ? JSON.stringify([...new Set(found.map((f) => `${f.size} ${f.weight}`))]) : "nothing on screen");
      }
    }
    await shot(page, `${tag}${name}`);
  };
  const hitsInView = async (name, selector, word) => {
    await page.locator(`${selector} mark`, { hasText: word }).first().waitFor({ timeout: 10_000 }).catch(() => {});
    const hits = await firstHits(page, selector);
    check(hits.some((h) => h.word === word) && hits.every((h) => h.seen && h.spaced), `${tag}${name}: the first 「${word}」 of every result line is in view, its space before it`,
      hits.length ? JSON.stringify(hits.filter((h) => !h.seen || !h.spaced)) : "no result line with a mark");
    await shot(page, `${tag}${name}-${word}`);
  };
  /** The current choice at the right of a settings row reads at the row's size; a native list stays at 16px or more
   *  (below that iOS zooms the page on focus). */
  const values = async (name, some) => {
    const found = await page.evaluate(() => [...document.querySelectorAll(".settings-data-row-action :is(select, .settings-row-select-shown, .settings-choice)")]
      .filter((e) => e.getClientRects().length)
      .map((e) => { const s = getComputedStyle(e); return { list: e.tagName === "SELECT", size: Math.round(parseFloat(s.fontSize) * 100) / 100, seen: s.color !== "rgba(0, 0, 0, 0)" }; }));
    if (!found.length && !some) return;
    const px = Math.round(ROLES.rows.px * scale * 100) / 100;
    const seen = found.filter((f) => f.seen);
    check(seen.length > 0 && seen.every((f) => same(f.size, px)), `${tag}${name}: a row's value is ${px}px`, JSON.stringify([...new Set(seen.map((f) => f.size))]));
    check(found.every((f) => !f.list || f.size >= 16), `${tag}${name}: native lists keep 16px or more`, JSON.stringify([...new Set(found.filter((f) => f.list).map((f) => f.size))]));
  };
  /** A screen whose steps fail is one failure, not the end of the run. */
  const screen = async (name, steps) => {
    try { await steps(); } catch (error) { check(false, `${tag}${name}: the screen could not be opened`, String(error).split("\n")[0]); }
  };
  const open = async (query) => { await page.goto(`${site.base}?${query}`); await page.locator(".mobile-bottom-nav").waitFor({ state: "attached" }); await settle(page); await page.waitForTimeout(800); };
  const note = `view=notes&node=${IDS.long}`;
  const toList = async () => { await open(note); await tap(button("筆記列表")); };

  for (const [view, roles] of Object.entries(SCREENS.views)) {
    if (roles.exempt || view === "ai") continue; // AI: last, below
    await screen(view, async () => {
      if (view === "notes") await openList(page);
      else await open(`view=${view}`);
      await measure(view, roles);
    });
  }
  await screen("trash", async () => {
    await open("view=timeline");
    await tap(page.locator(HISTORY_TABS).nth(1));
    await measure("trash", { rows: [".wh-note-title"], labels: [".wh-note-meta"], controls: [".wh-deleted-actions .ui-btn"] });
  });
  await screen("search", async () => {
    await toList();
    await tap(listMore(page));
    await tap(page.getByRole("menuitem", { name: "搜尋筆記" }));
    await page.keyboard.type("標題");
    await page.locator(".obsidian-search-row").first().waitFor();
    await measure("search", { rows: [".obsidian-search-row .sb-item-title"], labels: [".search-result-path", ".obsidian-search-snippet"] });
    const cut = await page.locator(".obsidian-search-row .sb-item-title", { hasText: "非常非常長的筆記" }).evaluate((e) => {
      const row = e.closest(".obsidian-page-button").getBoundingClientRect();
      return { ellipsis: getComputedStyle(e).textOverflow, over: e.scrollWidth > e.clientWidth, inside: e.getBoundingClientRect().right <= row.right + 0.5 };
    });
    check(cut.ellipsis === "ellipsis" && cut.over && cut.inside, `${tag}search: a long title ends in 「…」`, JSON.stringify(cut));
    await hitsInView("search", ".obsidian-search-snippet", "標題");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("deadline");
    await hitsInView("search", ".obsidian-search-snippet", "deadline");
  });
  await screen("palette", async () => {
    await toList();
    await tap(listHead(page).getByRole("button", { name: "搜尋", exact: true }));
    await page.keyboard.type("標題");
    await page.locator(".palette-item-label").first().waitFor();
    await measure("palette", { rows: [".palette-item-label"], labels: [".palette-group-header", ".palette-item-hint"] });
    // Words only in a note's text, so its result carries a line of it.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("中括號");
    await measure("palette-snippet", { labels: [".palette-item-snippet"] });
    for (const word of ["標題", "deadline"]) {
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(word);
      await hitsInView("palette", ".palette-item-snippet", word);
    }
  });
  await screen("relations", async () => {
    await open(note);
    await tap(button("資訊"));
    // (「有關」 is one tab, or two with AI on: alone it is the sheet's title. The quoted sentences are set as a note's text is;
    // the name under one is a label.)
    await measure("relations", { labels: [".note-margin-source-title"] });
  });
  await screen("sub-notes", async () => {
    await open(`view=notes&node=${IDS.parent}`);
    await page.locator(".note-relations").scrollIntoViewIfNeeded();
    await measure("sub-notes", { rows: [".note-relations-children .tag-member-title"] });
  });
  await screen("tag-page", async () => {
    await toList();
    await tap(listHead(page).getByRole("tab", { name: "標籤", exact: true }));
    await tap(button(/打開 #專案/));
    await measure("tag-page", { rows: [".tag-members-section .tag-member-title"] });
  });
  await screen("more", async () => {
    await toList();
    await tap(moreTab(page));
    await measure("more", { title: [".mobile-more-header .phone-page-title"], rows: [".mobile-more-item"], labels: [".mobile-more-group-title"], controls: [".mobile-more-header .ui-btn"] });
  });

  // Settings: the list, its search, then every page from it.
  await screen("settings", async () => {
    await toList();
    await tap(moreTab(page));
    await tap(accountRow(page));
    await tap(accountSettings(page));
    await measure("settings", { title: [".settings-title"], rows: [".settings-list-row:not(.settings-list-row--account) .settings-list-label"] });
    await page.locator(".settings-search input").fill("字");
    await measure("settings-search", { rows: [".settings-list-label"], labels: [".settings-list-detail"] });
    await page.locator(".settings-search input").fill("");
  });
  for (const [id, roles] of Object.entries(SCREENS.settings)) {
    if (roles.exempt) continue;
    await screen(`settings-${id}`, async () => {
      await tap(page.locator(`.settings-list-row[data-tab="${roles.via ?? id}"]`));
      if (roles.via) await tap(page.locator(".settings-content").getByRole("button", { name: roles.open }));
      await measure(`settings-${id}`, { title: [".settings-title"], ...roles });
      await values(`settings-${id}`, ["notes", "language"].includes(id));
      for (let i = 0; i < (roles.via ? 2 : 1); i++) await tap(page.locator(".settings-back"));
    });
  }
  await screen("settings-module", async () => {
    await tap(page.locator('.settings-list-row[data-tab="modules"]'));
    await tap(page.locator(".module-row-open", { hasText: "閱讀" }));
    await measure("settings-module", { title: [".settings-title", ".settings-module-title"], rows: [".settings-data-row-title", ".settings-row-title"] });
  });
  // AI is off until someone agrees to it, and on it adds controls to other screens: turned on after all of them.
  await screen("ai", async () => {
    await open("view=notes");
    await enableModules(page, ["ai"]);
    await fakeAiWork(page);
    await open("view=ai");
    await measure("ai", SCREENS.views.ai);
  });
  await context.close();
}

/** History rows with a long title: a short space name is whole, a long one ends in 「…」, the title gives way. */
async function spaceNames(uiSize, width) {
  const tag = `history-${width}${uiSize ? `-${uiSize}` : ""}`;
  const { page, context } = await openApp(browser, site, { ...phone, width, ...(uiSize ? { storage: { "theme.ui_size": uiSize } } : {}) }, { extraSeed: addData });
  await page.goto(`${site.base}?view=timeline`);
  for (const [name, tabAt] of [["changes", 0], ["deleted", 1]]) {
    await page.locator(HISTORY_TABS).nth(tabAt).tap();
    await page.locator(".wh-note-space").first().waitFor();
    await settle(page);
    const rows = await page.evaluate(() => [...document.querySelectorAll(".wh-note-space")].filter((e) => e.getClientRects().length).map((e) => {
      const title = e.parentElement.querySelector(".wh-note-title");
      return { space: e.textContent, cut: e.scrollWidth > e.clientWidth, ellipsis: getComputedStyle(e).textOverflow, title: title.clientWidth, titleCut: title.scrollWidth > title.clientWidth, font: parseFloat(getComputedStyle(title).fontSize) };
    }));
    const short = rows.filter((r) => r.space !== LONG_SPACE);
    check(short.length > 0 && short.every((r) => !r.cut), `${tag} ${name}: a short space name is whole`, JSON.stringify(short.filter((r) => r.cut)));
    check(rows.every((r) => !r.cut || r.ellipsis === "ellipsis"), `${tag} ${name}: a long space name ends in 「…」`, JSON.stringify(rows.filter((r) => r.cut)));
    check(rows.every((r) => !r.titleCut || r.title >= 3 * r.font), `${tag} ${name}: a squeezed title keeps at least three characters' room`, JSON.stringify(rows.filter((r) => r.titleCut).map((r) => r.title)));
    await shot(page, `${tag}-${name}`);
  }
  await context.close();
}

for (const width of [340, 360, 390, 430]) for (const uiSize of [null, "large"]) await spaceNames(uiSize, width);

await inventory(null, 1, "");
await inventory("large", 16 / 14, "large-");
await inventory(null, 1, "360-dark-", { width: 360, dark: true });
await inventory(null, 1, "768-", { width: 768, title: 17 });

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
  check(labels.length > 0 && labels.every((l) => l.size === 11 && l.transform === "none"), `wide ${id}: space names stay 11px, as written`, JSON.stringify(labels.slice(0, 2)));
  if (id === "1280") check(await page.locator(".sb-space-members__text").first().isVisible(), "wide: the members button keeps its words");
  await context.close();
}

await browser.close();
site.close?.();
rmSync(copy, { recursive: true, force: true });
if (failures.length) { console.log(`\n${failures.length} failed:\n- ${failures.join("\n- ")}`); process.exit(1); }
console.log("\nall passed");
