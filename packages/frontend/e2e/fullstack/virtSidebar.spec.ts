// \u2463 sidebar virtualization: past 300 rows the tree renders through a scroll
// window \u2014 the DOM holds a slice, not the workspace. Pinned: window size,
// scroll-to-bottom materializes the tail, and a windowed row still opens.
//
// The 350 rows live UNDER ONE CONTAINER note: collapsed (the default) they
// never enter other specs' sidebar trees \u2014 the first version of this spec
// flooded the global tree and every concurrently-running spec that clicks a
// sidebar row by text lost its target to the scroll window.
import { test, expect } from "@playwright/test";
import { ready, openSidebarSearch, createSpace, phoneNotesHome, seedNodes, H } from "./helpers";


test("350 notes: windowed DOM, tail reachable and clickable", async ({ page }) => {
  test.setTimeout(180_000);
  const stamp = Date.now();
  const container = await (await page.request.post("/api/nodes", { ...H, data: { title: `vs-container ${stamp}`, markdown: "virt flood container" } })).json();
  const WANT = 350;
  const CONC = 25;
  for (let i = 0; i < WANT; i += CONC) {
    await Promise.all(Array.from({ length: Math.min(CONC, WANT - i) }, (_, j) =>
      page.request.post("/api/nodes", { ...H, data: { title: `vs ${stamp}-${String(i + j).padStart(3, "0")}`, markdown: "b", parent_id: container.id } })));
  }
  const last = await (await page.request.post("/api/nodes", { ...H, data: { title: `vs-LAST ${stamp}`, markdown: "tail body", parent_id: container.id } })).json();

  // Seed the persisted expansion state so the tree MOUNTS with the container
  // open (expandedGroups lives in localStorage) — hunting the container row
  // through a churning windowed tree mid-suite proved unreliable; what this
  // spec pins is the WINDOWING, not group-toggle clicking.
  // The pref is per account (lib/prefs: `onden.expandedGroups:account-v1:…`);
  // the unscoped key is only adopted when the account has none yet, so seed
  // the account copies a signed-in browser already holds as well.
  await page.addInitScript((id) => {
    const open = JSON.stringify([id]);
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith("onden.expandedGroups:account-v1:")) window.localStorage.setItem(key, open);
    }
    window.localStorage.setItem("onden.expandedGroups", open);
  }, container.id);
  await ready(page);
  await page.locator("[data-sb-id]").first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1500); // bootstrap settle

  const list = page.locator(".obsidian-page-list");

  const rendered = await page.locator(".obsidian-page-list [data-sb-id]").count();
  console.log(`rows children=${WANT + 1} rendered=${rendered}`);
  expect(rendered).toBeLessThan(WANT / 2); // windowed, not materialized

  // From the top, wherever the note that opened put the list (the person's wheel also ends the bringing of its row into view).
  await list.hover();
  await expect.poll(async () => {
    await page.mouse.wheel(0, -100_000);
    return list.evaluate((el) => el.scrollTop);
  }).toBe(0);

  // Scrolling moves the WINDOW: jump to the bottom and pin that new rows
  // materialized (the set of rendered ids changed). Asserting a SPECIFIC row
  // lands in the window is hopeless mid-suite — 14 parallel workers refresh
  // the tree (and reset scroll) constantly — but "the window follows the
  // scroll" is the mechanic, and it holds under churn.
  const idsBefore = await page.locator(".obsidian-page-list [data-sb-id]").evaluateAll(
    (els) => els.map((e) => e.getAttribute("data-sb-id")));
  await expect.poll(async () => {
    await list.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(150);
    const ids = await page.locator(".obsidian-page-list [data-sb-id]").evaluateAll(
      (els) => els.map((e) => e.getAttribute("data-sb-id")));
    return ids.some((id) => !idsBefore.includes(id));
  }, { timeout: 20_000 }).toBe(true);

  // A row that was NEVER materialized still opens — reach it the way a person
  // does in a big workspace: the sidebar search (windowing must not make deep
  // rows unreachable).
  await (await openSidebarSearch(page)).fill(`vs-LAST ${stamp}`);
  const lastRow = page.locator(".obsidian-page-button", { hasText: `vs-LAST ${stamp}` }).first();
  await lastRow.click();
  await expect(page.locator('.cm-content:has-text("tail body")')).toBeVisible({ timeout: 15_000 });

  // Opened by its address on a fresh load, the open note's row is brought into view although the window starts at the top
  // and the first jump only estimates where the row is (OverviewSidebar: the reveal stays owed until the row is inside the
  // list's box). It stays in view once what loads below the list later (the tag tidy bar) has shortened it.
  await ready(page, `/?view=notes&node=${last.id}`);
  const openRow = page.locator(".obsidian-page-button.active", { hasText: `vs-LAST ${stamp}` });
  await expect(openRow).toBeInViewport({ ratio: 0.9 }); // 0.9: the list box ends on a fraction of a pixel
  await page.waitForTimeout(1500); // a stability check: the late content below the list has loaded by now
  await expect(openRow).toBeInViewport({ ratio: 0.9 }); // 0.9: the list box ends on a fraction of a pixel
});

test.describe("phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  // The page is the scroller on a phone, and a space heading is taller than a row: a row pitch that depended on the
  // headings among the rendered rows moved the window back and forth for ever, with nobody touching the screen. Most of
  // the spaces here hold few notes or none, so that headings are often next to one another; the steps there are small,
  // because which heights moved for ever depended on where between two rows the scroll stood.
  test("a windowed list stands still wherever it is scrolled, across a space heading", async ({ page }) => {
    test.setTimeout(180_000);
    const stamp = Date.now();
    await seedNodes(page, 350, { title: (i) => `vsm ${stamp}-${String(i).padStart(3, "0")}` });
    for (let k = 0; k < 14; k++) {
      const space = await createSpace(page.request, `vsm ${stamp}-${k}`);
      for (let i = 0; i < k % 4; i++) {
        await page.request.post("/api/nodes", { ...H, data: { title: `vsm2 ${stamp}-${k}-${i}`, markdown: "b", space_id: space } });
      }
    }
    await phoneNotesHome(page);
    await expect(page.locator(".sb-virt-spacer").first()).toBeAttached();

    const moving = await page.evaluate(async () => {
      const frames = async (n: number) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); };
      const height = () => document.scrollingElement!.scrollHeight;
      const found: string[] = [];
      const small = height() - 3000;
      for (let y = 0; y < height() - innerHeight; y += y < small ? 400 : 41) {
        scrollTo(0, y);
        await frames(12); // the window and the pitch follow the scroll
        const seen = new Set<number>();
        for (let i = 0; i < 8; i++) { seen.add(height()); await frames(1); }
        if (seen.size > 1) found.push(`at ${y}: ${[...seen].join(" / ")}`);
      }
      return found;
    });
    expect(moving, "scroll positions where the list kept changing height").toEqual([]);

    // One jump far past the rows that are drawn (a dragged scrollbar, a restored position) stays where it went: the
    // browser must not hold on to the empty space below the window and carry the page on to the end.
    const landed = await page.evaluate(async () => {
      const found: string[] = [];
      for (const [from, to] of [[0, 6000], [0, 3000], [0, 9000], [8000, 1000]]) {
        for (const y of [from!, to!]) {
          scrollTo(0, y);
          for (let i = 0; i < 40; i++) await new Promise((r) => requestAnimationFrame(r));
        }
        found.push(`${from} -> ${to}: ${Math.abs(scrollY - to!) < 200 ? "stays" : `ends at ${Math.round(scrollY)}`}`); // 200: rows of another height than guessed may shift it a little
      }
      return found;
    });
    expect(landed).toEqual(["0 -> 6000: stays", "0 -> 3000: stays", "0 -> 9000: stays", "8000 -> 1000: stays"]);
  });
});
